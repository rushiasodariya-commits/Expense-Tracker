import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { PGlite } from '../../.inplace-restore-qa/node_modules/@electric-sql/pglite/dist/index.js';
import { pgcrypto } from '../../.inplace-restore-qa/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';
import { ownerStreamTemplate, renderInplaceStreams } from './prepare-streams.mjs';
import { guardPilotEnrollment, guardPilotMigration } from './prepare-pilot-batch.mjs';

const [archive, restore, savedStream, liveDiagnostic] = process.argv.slice(2);
assert.ok(archive && restore, 'Supply the archive and pg_restore executable paths');
const expected = (await readFile(`${archive}.sha256`, 'utf8')).trim().split(/\s+/)[0];
const hash = createHash('sha256').update(await readFile(archive)).digest('hex');
assert.equal(hash, expected.toLowerCase(), 'Backup checksum mismatch');

function section(name) {
  const result = spawnSync(restore, [`--section=${name}`, '--no-owner', '--file=-', archive], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  assert.equal(result.status, 0, `pg_restore could not extract ${name}`);
  return result.stdout.replaceAll('\r\n', '\n').replace(/^\\(?:un)?restrict [A-Za-z0-9]+\n/gm, '');
}

const database = new PGlite({ extensions: { pgcrypto } });
const sql = (name) => readFile(new URL(name, import.meta.url), 'utf8');

async function ledgerSnapshot(copied) {
  const tables = [...copied].filter(table => /^(public\.|expense_private\.|auth\.(users|identities)$|storage\.(buckets|objects)$)/.test(table));
  const digest = createHash('sha256');
  for (const table of tables) {
    const result = await database.query(`select to_jsonb(t)::text as row from ${table} t order by to_jsonb(t)::text collate "C"`);
    digest.update(JSON.stringify([table, result.rows]));
  }
  const balances = await database.query(`
    select a.id, (a.starting_balance_cents + coalesce(sum(case
      when t.type in ('income','transfer_in') then t.amount_cents
      when t.type in ('expense','transfer_out') then -t.amount_cents else 0 end),0))::text as balance
    from public.accounts a left join public.transactions t on t.account_id=a.id and t.user_id=a.user_id
    group by a.id,a.starting_balance_cents order by a.id`);
  digest.update(JSON.stringify(balances.rows));
  return digest.digest('hex');
}

async function ownerCanReadLedger(count, upgraded) {
  await database.transaction(async tx => {
    const [{ claims }] = (await tx.query(`select jsonb_build_object('sub',user_id,'role','authenticated',
      'is_anonymous',false)::text as claims from expense_private.owner_account`)).rows;
    await tx.query("select set_config('request.jwt.claims',$1,true)", [claims]);
    await tx.exec('set local row_security = on; set local role authenticated');
    const gate = upgraded ? 'public.has_expense_workspace()' : 'public.is_expense_owner()';
    const [{ allowed, transactions }] = (await tx.query(`select ${gate} as allowed,
      (select count(*)::int from public.transactions) as transactions`)).rows;
    assert.ok(allowed);
    assert.equal(transactions, count);
  });
}

let phase = 'pre-data';
try {
  const [{ server_version }] = (await database.query('show server_version')).rows;
  assert.match(server_version, /^17\./, 'Use the matching PostgreSQL major version for this archive');
  for (const role of ['anon', 'authenticated', 'dashboard_user', 'powersync_role', 'service_role', 'supabase_admin', 'supabase_auth_admin', 'supabase_storage_admin']) {
    await database.exec(`CREATE ROLE ${role} NOLOGIN`);
  }
  // The scoped dump excludes platform extensions. Keep this local prerequisite
  // in the Supabase extensions schema so it cannot add application RPCs to public.
  await database.exec('CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions');
  const schema = section('pre-data').replace(/^CREATE SCHEMA public;$/m, 'CREATE SCHEMA IF NOT EXISTS public;');
  assert.ok(!/^CREATE (?:SUBSCRIPTION|FOREIGN DATA WRAPPER|SERVER|EVENT TRIGGER) /im.test(schema), 'External integrations in backup');
  await database.exec(schema);
  phase = 'data';
  const data = section('data');
  const copied = new Set();
  let offset = 0;
  for (const match of data.matchAll(/^COPY ([a-z_][a-z_0-9]*\.[a-z_][a-z_0-9]*) \(([^\n]+)\) FROM stdin;\n([\s\S]*?)^\\\.\n/gm)) {
    await database.exec(data.slice(offset, match.index));
    const [, table, columns, contents] = match;
    phase = `data (${table})`;
    await database.query(`COPY ${table} (${columns}) FROM '/dev/blob'`, [], { blob: new Blob([contents]) });
    const [{ count }] = (await database.query(`select count(*)::int as count from ${table}`)).rows;
    assert.equal(count, contents ? contents.split('\n').length - 1 : 0, 'Restored row count did not match COPY input');
    copied.add(table);
    offset = match.index + match[0].length;
    assert.ok(offset > 0);
  }
  phase = 'sequence restoration';
  await database.exec(data.slice(offset));
  assert.ok(['auth.users', 'auth.identities', 'public.transactions', 'public.user_settings', 'public.accounts', 'public.receipts',
    'expense_private.owner_account', 'expense_private.applied_change', 'storage.objects'].every(name => copied.has(name)), 'Required backup table data missing');
  phase = 'post-data';
  await database.exec(section('post-data'));

  phase = 'restored catalog';
  const [{ row_count, owner_matches, private_bucket, receipt_objects, rls_tables, anon_reads }] = (await database.query(`
    select (select count(*)::int from public.transactions) as row_count,
      (select count(*) from expense_private.owner_account) = 1
        and exists(select 1 from expense_private.owner_account o join auth.identities i on i.user_id=o.user_id where i.provider='google') as owner_matches,
      exists(select 1 from storage.buckets where id='expense-receipts' and not public and file_size_limit=2500000
        and allowed_mime_types=array['image/jpeg']) as private_bucket,
      (select count(*)::int from storage.objects where bucket_id='expense-receipts') as receipt_objects,
      (select count(*)::int from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and c.relrowsecurity) as rls_tables,
      (select count(*)::int from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and has_table_privilege('anon', c.oid,'SELECT')) as anon_reads`)).rows;
  assert.ok(owner_matches && private_bucket && rls_tables === 17 && anon_reads === 0, 'Restored workspace catalog violates the expected private baseline');
  const [{ user_id }] = (await database.query('select user_id from expense_private.owner_account')).rows;
  let pilotStreams;
  if (savedStream) {
    phase = 'saved PowerSync configuration comparison';
    const { parse, parseDocument } = await import('../../.multiuser-sync-qa/node_modules/yaml/dist/index.js');
    const ownerTemplate = await ownerStreamTemplate();
    const document = parseDocument(await readFile(savedStream, 'utf8'));
    assert.equal(document.errors.length, 0);
    const active = document.toJSON();
    assert.deepEqual(active, parse(ownerTemplate.replaceAll('<OWNER_AUTH_UUID>', user_id)));
    const { member_ledger } = parse(renderInplaceStreams(ownerTemplate, user_id)).streams;
    document.setIn(['streams', 'member_ledger'], member_ledger);
    pilotStreams = document.toString();
    const expectedPilot = { ...active, streams: { ...active.streams, member_ledger } };
    assert.deepEqual(parse(pilotStreams), expectedPilot);
  }

  phase = 'baseline functions';
  const normalizeBody = (body) => body.trim().split(/\r?\n/).map(line => line.trim()).join('\n');
  for (const [file, name, args] of [
    ['00004_phase_one_ledger.sql', 'is_expense_owner', ''],
    ['00008_production_guards.sql', 'apply_expense_changes', 'text,jsonb'],
  ]) {
    const migration = await sql(`../migrations/${file}`);
    const body = migration.split(`function public.${name}(`)[1]?.split('$$')[1];
    const [{ prosrc }] = (await database.query('select prosrc from pg_proc where oid=$1::regprocedure', [`public.${name}(${args})`])).rows;
    assert.ok(body && normalizeBody(prosrc) === normalizeBody(body), 'Unexpected restored function');
  }
  const catalogItems = (await sql('catalog-items.sql')).trim();
  const catalogSeal = `select encode(sha256(convert_to(jsonb_agg(to_jsonb(c) order by
    to_jsonb(c)::text collate "C")::text,'UTF8')), 'hex') as catalog_seal from catalog_items c`;
  const catalogSql = `${catalogItems}\n${catalogSeal}`;
  const safeFields = (await sql('catalog-safe-fields.sql')).trim();
  async function captureCatalog() {
    return database.transaction(async tx => {
      await tx.exec('set local search_path = pg_catalog');
      const [{ catalog_seal }] = (await tx.query(catalogSql)).rows;
      assert.match(catalog_seal, /^[a-f0-9]{64}$/);
      const [{ items }] = (await tx.query(`${catalogItems}
        select jsonb_agg(jsonb_build_array(kind,schema_name,object_name,detail_name,definition)
          order by kind collate "C", schema_name collate "C", object_name collate "C", detail_name collate "C") as items
        from (${safeFields}) safe`)).rows;
      assert.ok(items.length > 0 && new Set(items.map(item => JSON.stringify(item.slice(0,4)))).size === items.length);
      const archiveItems = JSON.stringify(items);
      assert.ok(!archiveItems.includes('$restored_catalog$'));
      return { seal: catalog_seal, archiveItems };
    });
  }
  const baselineCatalog = await captureCatalog();
  const preflight = (await sql('live-preflight-template.sql'))
    .replace('{{CATALOG_QUERY}}', catalogSql.trim())
    .replace('{{CATALOG_SEAL}}', baselineCatalog.seal)
    .replace('{{RECEIPT_COUNT}}', String(receipt_objects));
  const driftTemplate = await sql('catalog-drift-template.sql');
  function driftAgainst({ seal, archiveItems }, tail = 'from differences d') {
    return driftTemplate
      .replace('{{CATALOG_ITEMS}}', () => catalogItems)
      .replace('{{ARCHIVE_ITEMS}}', () => archiveItems)
      .replace('{{SAFE_CATALOG_FIELDS}}', () => safeFields)
      .replace('{{CATALOG_SEAL_SELECT}}', () => catalogSeal)
      .replace('{{ARCHIVE_SEAL}}', seal)
      .replace('{{DIAGNOSTIC_TAIL}}', () => tail);
  }
  const drift = driftAgainst(baselineCatalog);
  async function report(query) {
    return (await database.exec(query)).flatMap(result => result.rows)[0];
  }
  phase = 'read-only preflight on restored data';
  const baselineReport = await report(preflight);
  assert.equal(baselineReport?.backup_catalog_matches, true);
  assert.equal(baselineReport.owner_access_matches, true);
  assert.equal(baselineReport.private_storage_matches, true);
  assert.equal(Number(baselineReport.receipt_objects_now), receipt_objects);
  const baselineDrift = await report(drift);
  assert.equal(baselineDrift.original_catalog_matches, true);
  assert.equal(Number(baselineDrift.difference_count), 0);
  assert.deepEqual(baselineDrift.differences, []);

  let explainedDifferences;
  if (liveDiagnostic) {
    phase = 'exported live catalog diagnostic verification';
    const { default: csv } = await import('papaparse');
    const evidence = csv.parse(await readFile(liveDiagnostic, 'utf8'), { header: true, skipEmptyLines: 'greedy' });
    assert.equal(evidence.errors.length, 0);
    assert.equal(evidence.data.length, 1);
    const observed = evidence.data[0];
    assert.match(observed.postgres_version, /^17\./);
    assert.equal(observed.original_catalog_matches, 'false');

    // Reproduce the original local fixture, then compare its report against the corrected
    // fixture with the same archive, role assumptions and exact catalog equality checks.
    await database.exec('ALTER EXTENSION pgcrypto SET SCHEMA public');
    let legacyCatalog;
    let extensionFunctions;
    try {
      legacyCatalog = await captureCatalog();
      extensionFunctions = await database.transaction(async tx => {
        await tx.exec('set local search_path = pg_catalog');
        return (await tx.query(`
          select p.proname as object_name, pg_get_function_identity_arguments(p.oid) as detail_name
          from pg_depend d join pg_extension e on e.oid=d.refobjid
          join pg_proc p on p.oid=d.objid join pg_namespace n on n.oid=p.pronamespace
          where d.deptype='e' and d.classid='pg_proc'::regclass and d.refclassid='pg_extension'::regclass
            and e.extname='pgcrypto' and n.nspname='public'
          order by p.proname::text collate "C", pg_get_function_identity_arguments(p.oid) collate "C"
        `)).rows;
      });
    } finally {
      await database.exec('ALTER EXTENSION pgcrypto SET SCHEMA extensions');
    }
    const reconstructed = await report(driftAgainst(legacyCatalog));
    assert.equal(reconstructed.original_catalog_matches, false);
    assert.equal(Number(reconstructed.archive_catalog_items), Number(observed.archive_catalog_items));
    assert.equal(Number(reconstructed.live_catalog_items), Number(observed.live_catalog_items));
    assert.equal(Number(reconstructed.difference_count), Number(observed.difference_count));
    assert.ok(reconstructed.differences.length > 0 && reconstructed.differences.every(item =>
      item.kind === 'function' && item.schema_name === 'public' && item.difference === 'archive_only'));
    const signatures = reconstructed.differences.map(({ object_name, detail_name }) => ({ object_name, detail_name }));
    assert.deepEqual(signatures, extensionFunctions);
    assert.deepEqual(reconstructed.differences, JSON.parse(observed.differences));
    assert.equal((await report(drift)).original_catalog_matches, true);
    explainedDifferences = reconstructed.differences.length;
  }

  phase = 'catalog drift detection';
  await database.exec('alter table public.accounts force row level security');
  const changed = await report(drift);
  assert.equal(changed.original_catalog_matches, false);
  assert.equal(Number(changed.difference_count), 1);
  assert.deepEqual(changed.differences[0], {
    kind: 'table', schema_name: 'public', object_name: 'accounts', detail_name: '', difference: 'changed',
    fields: { rls_forced: { archive: false, live: true } },
  });
  await database.exec('alter table public.accounts no force row level security');

  phase = 'isolated migration rehearsal';
  const publication = await sql('../../.phase5d-prepared/04-fresh-powersync-publication.sql');
  const createPublication = publication.match(/^CREATE PUBLICATION powersync FOR TABLE\s+([a-z_.,\s]+);$/m)?.[0];
  const readGrants = publication.match(/^GRANT USAGE ON SCHEMA public TO powersync_role;\s*GRANT SELECT ON TABLE\s+[a-z_.,\s]+\s+TO powersync_role;$/m)?.[0];
  assert.ok(createPublication && readGrants && !await database.query("select 1 from pg_publication where pubname='powersync'").then(result => result.rows.length));
  // This schema-scoped database archive does not contain cluster roles or the publication.
  await database.exec(`alter role powersync_role login replication bypassrls;\n${readGrants}\n${createPublication}`);
  const before = await ledgerSnapshot(copied);
  phase = 'restored owner read before upgrade';
  await ownerCanReadLedger(row_count, false);
  phase = 'isolated migration rehearsal';
  const migration = await sql('prepare-upgrade.sql');
  await database.exec(migration);
  phase = 'restored owner read after upgrade';
  await ownerCanReadLedger(row_count, true);
  assert.equal(await ledgerSnapshot(copied), before, 'Migration changed stored data or balances');
  const ownerHash = createHash('sha256').update(user_id).digest('hex');
  const pilotCatalog = await captureCatalog();
  const pilotDefinitions = [...migration.matchAll(/^create (?:or replace )?function public\.(?:is_expense_owner|is_expense_pilot|has_expense_workspace)\(\)[\s\S]+?^\$\$;$/gm)]
    .map(match => match[0].replace(/^create function/, 'create or replace function'));
  assert.equal(pilotDefinitions.length, 3);
  await database.exec(pilotDefinitions.join('\n').replaceAll('\n', '\r\n'));
  const crlfCatalog = await captureCatalog();
  assert.notEqual(crlfCatalog.seal, pilotCatalog.seal);
  await database.exec(pilotDefinitions.join('\n'));
  const pilotState = (await sql('pilot-state-template.sql'))
    .replace('{{CATALOG_QUERY}}', () => catalogSql)
    .replace('{{OWNER_ONLY_SEAL}}', baselineCatalog.seal)
    .replace('{{PILOT_SEAL}}', pilotCatalog.seal)
    .replace('{{PILOT_CRLF_SEAL}}', crlfCatalog.seal)
    .replace('{{OWNER_HASH}}', ownerHash);
  phase = 'read-only initialized pilot diagnostic';
  const pilotReport = await report(pilotState);
  assert.equal(pilotReport.owner_only_catalog_matches, false);
  assert.equal(pilotReport.pilot_catalog_matches, true);
  assert.equal(pilotReport.pilot_catalog_crlf_matches, false);
  assert.equal(Number(pilotReport.published_tables), 18);
  assert.equal(pilotReport.membership_published, true);
  assert.equal(pilotReport.pilot_publication_matches, true);
  assert.equal(pilotReport.scoped_replication_role_matches, true);
  assert.equal(pilotReport.original_google_owner_matches, true);
  assert.equal(pilotReport.workspace_registration_closed, true);
  assert.equal(pilotReport.original_private_storage_matches, true);
  assert.deepEqual(pilotReport.membership, {
    total: 1, enabled: 1, owner_enabled: true, nonowner_enabled: 0, nonowner_enabled_without_google: 0,
  });
  assert.equal(pilotReport.pilot_database_verified, pilotReport.wal_is_logical);

  phase = 'pilot catalog formatting diagnostic';
  const { rows: pilotFunctions } = await database.query(`
    select p.proname as name, p.prosrc as body from pg_proc p
    join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.pronargs=0
      and p.proname in ('is_expense_owner','is_expense_pilot','has_expense_workspace')
  `);
  assert.equal(pilotFunctions.length, 3);
  const formatVariants = pilotFunctions.map(({ name, body }) => {
    assert.ok(body.includes('\n') && !body.includes('\r'));
    return { function_name: name, format: 'CRLF line endings', sha256: createHash('sha256')
      .update(JSON.stringify(body.replaceAll('\n', '\r\n'))).digest('hex') };
  });
  const formatTail = (await sql('pilot-format-diagnostics.sql')).trim()
    .replace('{{FORMAT_VARIANTS}}', () => JSON.stringify(formatVariants));
  const pilotDrift = driftAgainst(pilotCatalog, formatTail);
  assert.equal(Number((await report(pilotDrift)).difference_count), 0);

  // A Windows paste can change the stored bytes. Prove that the report recognizes
  // only the exact supported body variant and still flags a privilege change.
  const ownerFunction = pilotDefinitions.find(definition => definition.startsWith('create or replace function public.is_expense_owner()'));
  assert.ok(ownerFunction);
  await database.exec(ownerFunction.replaceAll('\n', '\r\n'));
  const formatDrift = await report(pilotDrift);
  assert.equal(formatDrift.original_catalog_matches, false);
  assert.equal(Number(formatDrift.difference_count), 1);
  assert.equal(Number(formatDrift.unexplained_differences), 0);
  assert.deepEqual(formatDrift.verified_format_differences, [{ function: 'is_expense_owner', format: 'CRLF line endings' }]);
  await database.exec('grant execute on function public.is_expense_owner() to anon');
  const accessDrift = await report(pilotDrift);
  assert.equal(Number(accessDrift.unexplained_differences), 1);
  assert.deepEqual(accessDrift.verified_format_differences, []);
  await database.exec(`${ownerFunction}\nrevoke execute on function public.is_expense_owner() from anon;`);
  assert.deepEqual(await report(pilotState), pilotReport);
  await database.exec(pilotDefinitions.join('\n').replaceAll('\n', '\r\n'));
  const crlfReport = await report(pilotState);
  assert.equal(crlfReport.pilot_catalog_matches, false);
  assert.equal(crlfReport.pilot_catalog_crlf_matches, true);
  assert.equal(crlfReport.pilot_database_verified, crlfReport.wal_is_logical);
  const crlfDrift = await report(pilotDrift);
  assert.equal(Number(crlfDrift.difference_count), 3);
  assert.equal(Number(crlfDrift.unexplained_differences), 0);
  await database.exec(pilotDefinitions.join('\n'));

  phase = 'rechecked pilot enrollment';
  const testerA = '00000000-0000-4000-8000-000000000001';
  const testerB = '00000000-0000-4000-8000-000000000002';
  const enrollment = guardPilotEnrollment(await sql('allow-pilot.sql'), pilotState)
    .replace('<TEST_USER_A>', testerA).replace('<TEST_USER_B>', testerB);
  // The local WASM server doesn't enable logical WAL. Substitute only in this fixture.
  const fixtureEnrollment = enrollment.replace("current_setting('wal_level')='logical'", 'true');
  await database.exec('grant execute on function public.is_expense_owner() to anon');
  await assert.rejects(database.exec(fixtureEnrollment), /Pilot enrollment stopped/);
  await database.exec('rollback');
  await database.exec('revoke execute on function public.is_expense_owner() from anon');
  await assert.rejects(database.exec(fixtureEnrollment), /Pilot account A was not found as a non-anonymous user/);
  await database.exec('rollback');
  await assert.rejects(database.exec(fixtureEnrollment.replace(testerA, user_id)), /Pilot account A is the original owner/);
  await database.exec('rollback');
  await assert.rejects(database.exec(fixtureEnrollment.replace(testerA, testerB)), /Pilot accounts A and B are the same Google account/);
  await database.exec('rollback');
  assert.deepEqual(await report(pilotState), pilotReport);
  await database.exec(pilotDefinitions.join('\n').replaceAll('\n', '\r\n'));
  const withSyntheticAccounts = (batch) => batch.replace('do $inspect_pilot$', () => `
    insert into auth.users(id,email,is_anonymous) values
      ('${testerA}', 'pilot-a@example.invalid',false), ('${testerB}', 'pilot-b@example.invalid',false);
    insert into auth.identities(provider_id,user_id,identity_data,provider) values
      ('fixture-a','${testerA}','{}','google'), ('fixture-b','${testerB}','{}','google');
    do $inspect_pilot$`).replace(/^commit;$/m, `
    select count(*)::int as enabled_members from expense_private.workspace_members where enabled;
    rollback;`);
  const results = (await database.exec(withSyntheticAccounts(fixtureEnrollment))).flatMap(result => result.rows);
  assert.deepEqual(results, [{ enabled_members: 3 }, { pilot_accounts_enrolled: true, workspace_registration_closed: true }]);
  const ownerEnrollment = guardPilotEnrollment(await sql('allow-pilot.sql'), pilotState, { ownerAndTester: true })
    .replace('<OWNER_USER_A>', user_id).replace('<TEST_USER_B>', testerB)
    .replace("current_setting('wal_level')='logical'", 'true');
  await assert.rejects(database.exec(withSyntheticAccounts(ownerEnrollment.replace(user_id, testerA))), /Slot A must be the original owner/);
  await database.exec('rollback');
  const ownerPilotResults = (await database.exec(withSyntheticAccounts(ownerEnrollment))).flatMap(result => result.rows);
  assert.deepEqual(ownerPilotResults, [{ enabled_members: 2 }, { pilot_accounts_enrolled: true, workspace_registration_closed: true }]);
  await database.exec(pilotDefinitions.join('\n'));
  assert.deepEqual(await report(pilotState), pilotReport);

  phase = 'initialized pilot rerun guard';
  const guardedQuery = preflight.match(/^with archived_catalog as \([\s\S]+?^from archived_catalog;$/m)[0].slice(0, -1);
  const guardedMigration = guardPilotMigration(migration, guardedQuery, ownerHash);
  await assert.rejects(database.exec(guardedMigration), error => error.code === 'P0001' &&
    error.message === 'Pilot stopped before migration. Preflight failed: catalog, publication, replication role, original owner');
  await database.exec('rollback');
  assert.equal(await ledgerSnapshot(copied), before, 'The stopped rerun altered stored data or balances');
  assert.deepEqual(await report(pilotState), pilotReport);
  if (pilotStreams) {
    phase = 'pilot sync verification against restored schema';
    const { StaticSchema, validateSyncConfig } = await import('../../.multiuser-sync-qa/node_modules/@powersync/service-sync-rules/dist/index.js');
    const { rows } = await database.query(`
      select c.table_schema, c.table_name, c.column_name, c.data_type from information_schema.columns c
      join pg_publication_tables p on p.schemaname=c.table_schema and p.tablename=c.table_name where p.pubname='powersync'
    `);
    const schemas = ['public', 'expense_private'].map(name => {
      const columns = rows.filter(row => row.table_schema === name);
      const tables = [...new Set(columns.map(row => row.table_name))].map(table => ({
        name: table,
        columns: columns.filter(row => row.table_name === table)
          .map(row => ({ name: row.column_name, pg_type: row.data_type })),
      }));
      return { name, tables };
    });
    const source = new StaticSchema([{ tag: 'default', schemas }]);
    assert.deepEqual(validateSyncConfig(pilotStreams, { defaultSchema: 'public', schema: source }).map(item => item.message), []);
  }
  phase = 'isolated rollback rehearsal';
  await database.exec(await sql('rollback.sql'));
  await ownerCanReadLedger(row_count, true);
  assert.equal(await ledgerSnapshot(copied), before, 'Rollback changed stored data or balances');

  // Exercise the generated report against the upgraded snapshot. The archived baseline must differ.
  phase = 'read-only preflight after upgrade';
  const upgradedReport = await report(preflight);
  assert.equal(upgradedReport?.backup_catalog_matches, false);
  assert.equal(Number(upgradedReport?.receipt_objects_now), receipt_objects);
  const upgradeDrift = await report(drift);
  assert.equal(upgradeDrift.original_catalog_matches, false);
  assert.ok(upgradeDrift.differences.some(item => item.object_name === 'workspace_members' && item.difference === 'live_only'));
  assert.ok(upgradeDrift.differences.some(item => item.object_name === 'is_expense_owner' && item.fields.body_sha256));
  const output = new URL('../../.inplace-prepared/', import.meta.url);
  await mkdir(output, { recursive: true });
  await writeFile(new URL('live-preflight.sql', output), preflight);
  await writeFile(new URL('catalog-drift.sql', output), drift);
  await writeFile(new URL('pilot-state.sql', output), pilotState);
  await writeFile(new URL('pilot-catalog-drift.sql', output), pilotDrift);
  if (pilotStreams) await writeFile(new URL('pilot-sync-streams.yaml', output), pilotStreams);
  await writeFile(new URL('receipt-owner.sha256', output), ownerHash);
  console.log(JSON.stringify({ restorePassed: true, postgresMajor: 17, tablesRestored: copied.size, transactionsRestored: row_count,
    receiptObjectsInSnapshot: receipt_objects, anonymousTableReads: anon_reads, ownerMatches: owner_matches,
    rowLevelSecurityTables: rls_tables, migrationAndRollbackPreservedLedger: true, preflightPrepared: true, catalogDriftPrepared: true,
    initializedPilotDiagnosticPrepared: true,
    liveCatalogItemsVerified: liveDiagnostic ? Number(baselineDrift.archive_catalog_items) : undefined,
    explainedDifferences, savedStreamMatches: savedStream ? true : undefined,
    pilotStreamsValidated: pilotStreams ? true : undefined }));
} catch (error) {
  // Production values, credentials and SQL error details never go to tool logs.
  const denied = /^permission denied for (schema|table|function) (auth|expense_private|public|storage|transactions|is_expense_owner|has_expense_workspace|uid|jwt)$/.exec(error.message);
  const hint = denied ? ` Missing grant on ${denied[1]} ${denied[2]}.` : '';
  console.error(`Restore verification stopped in ${phase}. Error code ${error.code ?? error.name}.${hint}`);
  process.exitCode = 1;
} finally {
  await database.close();
}
