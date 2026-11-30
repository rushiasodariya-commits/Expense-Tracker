import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '../.multiuser-qa/node_modules/@electric-sql/pglite/dist/index.js';
import { pgcrypto } from '../.multiuser-qa/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';
import { StaticSchema, validateSyncConfig } from '../.multiuser-sync-qa/node_modules/@powersync/service-sync-rules/dist/index.js';
import { guardPilotMigration } from '../supabase/inplace/prepare-pilot-batch.mjs';

const prepared = new URL('../.multiuser-prepared/', import.meta.url);
const personal = new URL('../.phase5d-prepared/', import.meta.url);
const inplace = process.argv.includes('--inplace');
const schema = await readFile(new URL('01-multiuser-schema.sql', prepared), 'utf8');
const stream = await readFile(new URL('sync-streams.yaml', prepared), 'utf8');
const publication = await readFile(new URL('02-powersync-publication.sql', prepared), 'utf8');
const preflight = await readFile(new URL('../supabase/multiuser/preflight.sql', import.meta.url), 'utf8');
const provisionCheck = await readFile(new URL('../supabase/multiuser/verify-provisioning.sql', import.meta.url), 'utf8');
const database = new PGlite({ extensions: { pgcrypto } });
const alice = '00000000-0000-4000-8000-000000000001';
const bob = '00000000-0000-4000-8000-000000000002';
const guest = '00000000-0000-4000-8000-000000000003';
const secondPilot = '00000000-0000-4000-8000-000000000004';
const applicant = '00000000-0000-4000-8000-000000000005';
const otherProvider = '00000000-0000-4000-8000-000000000006';
const expense = '10000000-0000-4000-8000-000000000001';
const budget = '20000000-0000-4000-8000-000000000001';
const link = '30000000-0000-4000-8000-000000000001';
const receipt = '40000000-0000-4000-8000-000000000001';
const receiptPath = `${alice}/${receipt}.jpg`;

const queries = [...stream.matchAll(/^\s*- (SELECT .+)$/gm)].map(match => match[1]);
const tables = queries.map(query => / FROM (\w+)/.exec(query)[1]);
assert.equal(new Set(tables).size, 17);
assert.ok(queries.every(query => query.includes('= auth.user_id()') &&
  query.includes("auth.parameter('role') = 'authenticated'") && query.includes("auth.parameter('is_anonymous') = false")));

function asUser(id, work, claims = { sub: id, role: 'authenticated', is_anonymous: false }) {
  return database.transaction(async tx => {
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    await tx.exec('set local role authenticated');
    return work(tx);
  });
}

function asAnon(work) {
  return database.transaction(async tx => {
    await tx.exec('set local role anon');
    return work(tx);
  });
}

async function value(tx, sql, args = []) {
  return (await tx.query(sql, args)).rows[0]?.value;
}

async function upload(tx, id, changes) {
  await tx.query('select public.apply_expense_changes($1, $2::jsonb)', [id, JSON.stringify(changes)]);
}

try {
  // Hosted Supabase provides these roles and objects. This fixture supplies only
  // the parts the application migrations use and runs their real SQL in Postgres.
  await database.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users (id uuid primary key, is_anonymous boolean not null default false);
    create table auth.identities (user_id uuid references auth.users(id), provider text not null);
    create function auth.jwt() returns jsonb language sql stable as $$
      select nullif(current_setting('request.jwt.claims', true), '')::jsonb
    $$;
    create function auth.uid() returns uuid language sql stable as $$
      select (auth.jwt()->>'sub')::uuid
    $$;
    grant usage on schema auth to anon, authenticated;
    create schema storage;
    create table storage.buckets (id text primary key, name text not null, public boolean, file_size_limit integer, allowed_mime_types text[]);
    create table storage.objects (bucket_id text not null, name text not null, metadata jsonb, primary key (bucket_id,name));
    create function storage.foldername(path text) returns text[] language sql immutable as $$
      select (string_to_array(path, '/'))[1:cardinality(string_to_array(path, '/'))-1]
    $$;
    alter table storage.objects enable row level security;
    grant usage on schema storage to anon, authenticated;
    grant select, insert, update, delete on storage.objects to anon, authenticated;
  `);
  const [, { rows: [fresh] }] = await database.exec(preflight);
  assert.equal(Number(fresh.public_tables), 0);
  assert.equal(Number(fresh.auth_users), 0);
  assert.equal(fresh.storage_available, true);
  assert.equal(fresh.expense_schema_exists, false);
  assert.equal(fresh.powersync_publication_exists, false);
  if (inplace) {
    await database.exec(await readFile(new URL('01-fresh-bootstrap.sql', personal), 'utf8'));
    await database.query('insert into auth.users (id) values ($1)', [alice]);
    await database.query("insert into auth.identities values ($1,'google')", [alice]);
    await database.exec((await readFile(new URL('02-owner-ledger.sql', personal), 'utf8')).replace('<OWNER_AUTH_UUID>', alice));
    await database.exec(await readFile(new URL('03-ledger-planning-and-grants.sql', personal), 'utf8'));
  } else await database.exec(schema);
  await database.exec(publication.replace('<POWERSYNC_ROLE_PASSWORD>', 'local-in-memory-test-fixture'));
  if (inplace) {
    const before = await asUser(alice, tx => value(tx, 'select public.is_expense_owner() as value'));
    assert.equal(before, true);
    const cash = await asUser(alice, tx => value(tx, "select id as value from accounts where name='Cash'"));
    await asUser(alice, tx => upload(tx, 'before-upgrade', [{ table: 'transactions', op: 'PUT', id: '60000000-0000-4000-8000-000000000001', data: {
      user_id: alice, account_id: cash, type: 'income', amount_cents: 9999, note: 'Original ledger before upgrade',
    } }]));
    const realBatch = await readFile(new URL('../.inplace-prepared/pilot-database.sql', import.meta.url), 'utf8');
    await assert.rejects(database.exec(realBatch), /Preflight failed: .*catalog/);
    await database.exec('rollback');
    assert.equal(await value(database, "select to_regclass('expense_private.workspace_members') is null as value"), true);
    const migration = await readFile(new URL('../supabase/inplace/prepare-upgrade.sql', import.meta.url), 'utf8');
    const checks = `select true as backup_catalog_matches, true as publication_matches, true as replication_role_matches,
      true as owner_access_matches, true as private_storage_matches, 0 as receipt_objects_now, 0 as receipt_objects_in_backup`;
    const ownerHash = createHash('sha256').update(alice).digest('hex');
    await assert.rejects(database.exec(guardPilotMigration(migration, checks, '0'.repeat(64))), /Preflight failed: original owner/);
    await database.exec('rollback');
    assert.equal(await value(database, "select to_regclass('expense_private.workspace_members') is null as value"), true);
    const ready = (await database.exec(guardPilotMigration(migration, checks, ownerHash))).flatMap(result => result.rows).at(-1);
    assert.deepEqual(ready, { pilot_database_ready: true, enrollment_closed: true, owner_only: true });
    await asUser(alice, async tx => {
      assert.equal(await value(tx, 'select public.is_expense_owner() as value'), true);
      await upload(tx, 'before-upgrade', []);
      assert.equal(await value(tx, 'select sum(amount_cents)::int as value from transactions'), 9999);
    });
    await database.query('insert into auth.users (id) values ($1),($2),($3),($4)', [bob, secondPilot, applicant, otherProvider]);
    await database.query("insert into auth.identities values ($1,'google'),($2,'google'),($3,'google'),($4,'email')", [bob, secondPilot, applicant, otherProvider]);
    assert.equal(await asUser(bob, tx => value(tx, 'select public.has_expense_workspace() as value')), false);
    const enrollPilot = (await readFile(new URL('../supabase/inplace/allow-pilot.sql', import.meta.url), 'utf8'))
      .replace('<TEST_USER_A>', bob).replace('<TEST_USER_B>', secondPilot);
    await assert.rejects(database.exec(enrollPilot.replace(bob, alice)), /account A is the original owner/);
    await database.exec('rollback');
    await assert.rejects(database.exec(enrollPilot.replace(bob, secondPilot)), /accounts A and B are the same/);
    await database.exec('rollback');
    await assert.rejects(database.exec(enrollPilot.replace(secondPilot, otherProvider)), /account B needs a Google sign-in/);
    await database.exec('rollback');
    await assert.rejects(database.exec(enrollPilot.replace(secondPilot, guest)), /account B was not found/);
    await database.exec('rollback');
    assert.equal(await value(database, 'select count(*)::int as value from expense_private.workspace_members'), 1);
    await database.query('insert into expense_private.workspace_members(user_id) values ($1)', [applicant]);
    await assert.rejects(database.exec(enrollPilot), /exactly the approved test accounts/);
    await database.exec('rollback');
    await database.query('delete from expense_private.workspace_members where user_id=$1', [applicant]);
    await database.exec(enrollPilot);
    assert.equal(await asUser(bob, tx => value(tx, 'select public.has_expense_workspace() as value')), true);
    assert.equal(await asUser(bob, tx => value(tx, 'select public.is_expense_pilot() as value')), true);
    assert.equal(await asUser(alice, tx => value(tx, 'select public.is_expense_pilot() as value')), false);
    assert.equal(await asUser(applicant, tx => value(tx, 'select public.has_expense_workspace() as value')), false);
    assert.equal(await value(database, "select has_table_privilege('authenticated','expense_private.workspace_members','SELECT') as value"), false);
    assert.equal(await value(database, "select has_table_privilege('powersync_role','expense_private.workspace_members','SELECT') as value"), true);

    const upgradedStream = (await readFile(new URL('../.inplace-prepared/sync-streams.yaml', import.meta.url), 'utf8')).replaceAll('<OWNER_AUTH_UUID>', alice);
    const publishedColumns = await database.query(`select c.table_schema, c.table_name, c.column_name, c.data_type from information_schema.columns c
       join pg_publication_tables p on p.schemaname=c.table_schema and p.tablename=c.table_name where p.pubname='powersync'`);
    const source = new StaticSchema([{ tag:'default', schemas: ['public', 'expense_private'].map(schema => ({ name: schema,
      tables: (schema === 'public' ? tables : ['workspace_members']).map(name => ({ name, columns: publishedColumns.rows
        .filter(row => row.table_schema === schema && row.table_name === name).map(row => ({ name: row.column_name, pg_type: row.data_type })) })),
    })) }]);
    assert.deepEqual(validateSyncConfig(upgradedStream, { defaultSchema: 'public', schema: source }).map(item => item.message), []);
    const memberQuery = [...upgradedStream.matchAll(/^\s*- (SELECT \* FROM transactions .+)$/gm)][1][1];
    const syncTransactionCount = id => value(database, 'select count(*)::int as value from (' + memberQuery.replaceAll('auth.user_id()', '$1::uuid')
      .replaceAll("auth.parameter('role')", "'authenticated'").replaceAll("auth.parameter('is_anonymous')", 'false') + ') entries', [id]);
    const bobCash = await asUser(bob, tx => value(tx, 'select id as value from accounts limit 1'));
    await asUser(bob, tx => upload(tx, 'pilot-expense', [{ table: 'transactions', op: 'PUT', id: '60000000-0000-4000-8000-000000000002', data: {
      user_id: bob, account_id: bobCash, type: 'expense', amount_cents: 345, note: 'Pilot expense',
    } }]));
    assert.equal(await syncTransactionCount(bob), 1);
    assert.equal(await syncTransactionCount(alice), 0);
    assert.equal(await syncTransactionCount(applicant), 0);
    assert.equal(await asUser(bob, tx => value(tx, "select count(*)::int as value from transactions where note='Original ledger before upgrade'")), 0);
    assert.equal(await asUser(secondPilot, tx => value(tx, 'select count(*)::int as value from transactions')), 0);
    const pilotExpense = '60000000-0000-4000-8000-000000000002';
    await assert.rejects(asUser(secondPilot, tx => upload(tx, 'foreign-patch', [{ table: 'transactions', op: 'PATCH', id: pilotExpense, data: { note: 'foreign' } }])), /no longer available/);
    await assert.rejects(asUser(bob, tx => upload(tx, 'reverse-foreign-patch', [{ table: 'transactions', op: 'PATCH', id: '60000000-0000-4000-8000-000000000001', data: { note: 'foreign' } }])), /no longer available/);
    const syntheticAccount = '70000000-0000-4000-8000-000000000001';
    const rollbackProbe = owner => [{ table: 'accounts', op: 'PUT', id: syntheticAccount, data: {
      user_id: owner, name: 'Synthetic blocked write', starting_balance_cents: 0,
    } }, { table: 'pilot_rollback_only', op: 'PUT', id: syntheticAccount, data: {} }];
    await assert.rejects(asUser(bob, tx => upload(tx, 'foreign-account', rollbackProbe(alice))),
      error => error.code === '42501' && /row-level security/.test(error.message));
    await assert.rejects(asUser(bob, tx => upload(tx, 'rollback-tripwire', rollbackProbe(bob))), /Unsupported workspace table/);
    assert.equal(await value(database, 'select count(*)::int as value from accounts where id=$1', [syntheticAccount]), 0);
    const pilotPath = `${bob}/pilot-receipt.jpg`;
    await asUser(bob, tx => tx.query("insert into storage.objects values ('expense-receipts',$1)", [pilotPath]));
    assert.equal(await asUser(bob, tx => value(tx, 'select count(*)::int as value from storage.objects where name=$1', [pilotPath])), 1);
    assert.equal(await asUser(secondPilot, tx => value(tx, 'select count(*)::int as value from storage.objects where name=$1', [pilotPath])), 0);
    await assert.rejects(asUser(secondPilot, tx => tx.query("insert into storage.objects values ('expense-receipts',$1)", [`${bob}/foreign.jpg`])), /row-level security/);
    await database.exec(await readFile(new URL('../supabase/inplace/open-registration.sql', import.meta.url), 'utf8'));
    await assert.rejects(database.exec(enrollPilot), /closed enrollment/);
    await database.exec('rollback');
    assert.equal(await asUser(bob, tx => value(tx, 'select public.is_expense_pilot() as value')), false);
    assert.equal(await asUser(otherProvider, tx => value(tx, 'select public.has_expense_workspace() as value')), false);
    assert.equal(await asUser(applicant, tx => value(tx, 'select public.has_expense_workspace() as value')), true);
    await database.exec(await readFile(new URL('../supabase/inplace/rollback.sql', import.meta.url), 'utf8'));
    assert.equal(await asUser(bob, tx => value(tx, 'select public.is_expense_owner() as value')), false);
    assert.equal(await syncTransactionCount(bob), 0);
    assert.equal(await asUser(bob, tx => value(tx, 'select count(*)::int as value from storage.objects where name=$1', [pilotPath])), 0);
    assert.equal(await value(database, 'select count(*)::int as value from storage.objects where name=$1', [pilotPath]), 1);
    assert.equal(await asUser(alice, tx => value(tx, 'select sum(amount_cents)::int as value from transactions')), 9999);
    assert.equal(await value(database, 'select sum(amount_cents)::int as value from transactions'), 10344);
    console.log('Passed the populated personal upgrade, legacy RPC and idempotency, gated Google rollout, stream validation and non-destructive rollback.');
    process.exitCode = 0;
  } else {
  const [, { rows: [provisioned] }] = await database.exec(provisionCheck);
  assert.equal(Object.keys(provisioned).length, 7);
  assert.ok(Object.values(provisioned).every(passed => passed === true), JSON.stringify(provisioned));
  const columns = await database.query("select table_name, column_name, data_type from information_schema.columns where table_schema='public'");
  const source = new StaticSchema([{ tag: 'default', schemas: [{ name: 'public', tables: tables.map(name => ({ name,
    columns: columns.rows.filter(row => row.table_name === name).map(row => ({ name: row.column_name, pg_type: row.data_type })),
  })) }] }]);
  const diagnostics = validateSyncConfig(stream, { defaultSchema: 'public', schema: source });
  assert.deepEqual(diagnostics.map(item => item.message), []);
  const published = await database.query("select tablename from pg_publication_tables where pubname='powersync'");
  assert.deepEqual(published.rows.map(row => row.tablename).sort(), [...tables].sort());
  assert.equal(await value(database, "select has_table_privilege('powersync_role','public.transactions','INSERT') as value"), false);
  assert.equal(await value(database, "select has_table_privilege('powersync_role','expense_private.applied_change','SELECT') as value"), false);
  assert.equal(await value(database, "select count(*)::int as value from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relrowsecurity"), 17);
  await database.query('insert into auth.users (id, is_anonymous) values ($1,false),($2,false),($3,true)', [alice, bob, guest]);
  const aliceCash = await asUser(alice, async tx => {
    assert.equal(await value(tx, 'select public.has_expense_workspace() as value'), true);
    assert.equal(await value(tx, 'select count(*)::int as value from categories'), 6);
    return value(tx, "select id as value from accounts where name='Cash'");
  });
  const bobCash = await asUser(bob, tx => value(tx, "select id as value from accounts where name='Cash'"));
  assert.ok(aliceCash && bobCash && aliceCash !== bobCash);

  const changes = [{ table: 'transactions', op: 'PUT', id: expense, data: {
    user_id: alice, account_id: aliceCash, type: 'expense', amount_cents: 1234, note: 'Synthetic A',
  } }];
  await asUser(alice, tx => upload(tx, 'shared-retry-id', changes));
  await asUser(alice, tx => upload(tx, 'shared-retry-id', changes));
  await asUser(alice, async tx => {
    assert.equal(await value(tx, 'select sum(amount_cents)::int as value from transactions'), 1234);
    const category = await value(tx, "select id as value from categories where name='Food'");
    await tx.query('insert into budgets (id,user_id,name,target_amount_cents) values ($1,$2,$3,10000)', [budget, alice, 'Synthetic budget']);
    await tx.query('insert into budget_categories (id,budget_id,category_id,modifier) values ($1,$2,$3,1)', [link, budget, category]);
    await tx.query(`insert into receipts (id,user_id,transaction_id,name,mime,size,uploaded,removed,created_at)
      values ($1,$2,$3,'fixture.jpg','image/jpeg',42,1,0,now())`, [receipt, alice, expense]);
    await tx.query("insert into storage.objects values ('expense-receipts',$1)", [receiptPath]);
  });
  await asUser(bob, async tx => {
    for (const [table, id] of [['accounts', aliceCash], ['transactions', expense], ['budgets', budget], ['budget_categories', link], ['receipts', receipt]]) {
      assert.equal(await value(tx, `select count(*)::int as value from ${table} where id=$1`, [id]), 0);
    }
    assert.equal(await value(tx, 'select count(*)::int as value from storage.objects where name=$1', [receiptPath]), 0);
    assert.equal((await tx.query('update transactions set note=$2 where id=$1', [expense, 'blocked'])).affectedRows, 0);
    assert.equal((await tx.query('delete from storage.objects where name=$1', [receiptPath])).affectedRows, 0);
    const ownExpense = '10000000-0000-4000-8000-000000000002';
    await upload(tx, 'shared-retry-id', [{ ...changes[0], id: ownExpense, data: { ...changes[0].data, user_id: bob, account_id: bobCash, amount_cents: 789 } }]);
    assert.equal(await value(tx, 'select sum(amount_cents)::int as value from transactions'), 789);
  });
  await assert.rejects(asUser(bob, tx => upload(tx, 'blocked-patch', [{ table: 'transactions', op: 'PATCH', id: expense, data: { note: 'blocked' } }])), /no longer available/);
  await assert.rejects(asUser(bob, tx => upload(tx, 'blocked-insert', [{ ...changes[0], id: '10000000-0000-4000-8000-000000000099' }])), /row-level security|does not belong/);
  await assert.rejects(asUser(bob, tx => tx.query("insert into storage.objects values ('expense-receipts',$1)", [`${alice}/unwanted.jpg`])), /row-level security/);
  await assert.rejects(asUser(bob, tx => tx.query('insert into budget_categories (budget_id,category_id,modifier) select $1,id,1 from categories limit 1', [budget])), /owner|row-level security/);
  await assert.rejects(asAnon(tx => tx.query('select * from transactions')), /permission denied/);
  await assert.rejects(asAnon(tx => tx.query('select public.has_expense_workspace()')), /permission denied/);
  assert.equal(await asAnon(tx => value(tx, 'select count(*)::int as value from storage.objects')), 0);
  for (const [id, claims] of [[guest, { sub: guest, role: 'authenticated', is_anonymous: true }], [alice, { sub: alice, role: 'authenticated' }]]) {
    await asUser(id, async tx => {
      assert.equal(await value(tx, 'select public.has_expense_workspace() as value'), false);
      assert.equal(await value(tx, 'select count(*)::int as value from accounts'), 0);
    }, claims);
  }
  // Evaluate the actual predicates against the unfiltered source, as replication bypasses RLS.
  for (const [id, role, anonymous] of [[alice, 'authenticated', false], [bob, 'authenticated', false], [alice, 'authenticated', true], [alice, 'anon', false]]) {
    for (const [index, query] of queries.entries()) {
      const sql = query.replaceAll('auth.user_id()', '$1::uuid')
        .replaceAll("auth.parameter('role')", '$2::text')
        .replaceAll("auth.parameter('is_anonymous')", '$3::boolean');
      const { rows } = await database.query(sql, [id, role, anonymous]);
      if (anonymous || role !== 'authenticated') assert.equal(rows.length, 0);
      else if (tables[index] === 'budget_categories') assert.deepEqual(rows.map(row => row.id), id === alice ? [link] : []);
      else assert.ok(rows.every(row => row.user_id === id));
    }
  }
  await assert.rejects(database.exec(schema), /new, empty project/);
  await database.exec('rollback');
  assert.equal(await value(database, 'select note as value from transactions where id=$1', [expense]), 'Synthetic A');
  console.log('Passed fresh schema guard, 17-table RLS and publication, two account seeds, isolated reads and writes, upload replay, private Storage SQL policies and PowerSync compiler and predicates.');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await database.close();
}
