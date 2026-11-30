import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const root = new URL('../../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');
const multiuser = process.argv.includes('--multiuser');
const output = new URL(multiuser ? '.multiuser-prepared/' : '.phase5d-prepared/', root);
const path = 'supabase/migrations/';
const migrations = (await readdir(new URL(path, root))).filter(name => /^0000[1-9]_[\w]+\.sql$/.test(name)).sort();
assert.equal(migrations.length, 9);
const source = new Map(await Promise.all(migrations.map(async name => [name, (await read(path + name)).replaceAll('\r\n', '\n')])));
const [initial] = source.values();
const cronSection = '\n-- Soft delete + 10-day hard delete';
const cut = initial.indexOf(cronSection);
assert.ok(cut > 0 && initial.slice(0, cut).includes('create trigger before_category_delete'));
assert.deepEqual([...initial.slice(cut).matchAll(/select cron\.schedule\(\s*'([^']+)'/g)].map(match => match[1]), ['hard-delete-expired-accounts', 'process-subscriptions']);
const baseline = initial.slice(0, cut).replace(/^create extension if not exists pg_(?:cron|net);[^\n]*\n/gm, '');
const all = [...source.values()];
const sql = file => '-- ' + file;
const transaction = contents => `begin;\n\n${contents.join('\n\n').trim()}\n\ncommit;\n`;
const owner = await read('supabase/rehearsal/enroll-owner.sql');
const setup = await read('PRODUCTION_SETUP.md');
const stream = setup.match(/```yaml\r?\n([\s\S]+?)\r?\n```/)?.[1];
assert.ok(stream);
const yaml = stream.replaceAll('\r\n', '\n');
const tables = [...yaml.matchAll(/^\s*- SELECT .*? FROM ([a-z_]+) WHERE|^\s*- SELECT budget_categories\.\* FROM (budget_categories) JOIN/gm)].map(match => match[1] || match[2]);
assert.equal(new Set(tables).size, 17);
assert.equal((yaml.match(/auth\.user_id\(\)/g) || []).length, tables.length);
assert.equal((yaml.match(/<OWNER_AUTH_UUID>/g) || []).length, tables.length);
for (const name of ['workspace_owner', 'receipt_files', 'transaction_trash', 'expense_private']) assert.ok(!yaml.includes(name));
for (const table of tables) assert.ok(all[8].includes(`public.${table}`), `${table} is missing from the Data API grant migration`);
const relations = tables.map(name => 'public.' + name).join(',\n  ');
const publication = `-- Fresh independent project only. Run after explicit approval.
-- Replace <POWERSYNC_ROLE_PASSWORD> privately with a new dedicated password.
-- For an existing role or publication, inspect it before drafting changes.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'powersync_role')
    OR EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'powersync') THEN
    RAISE EXCEPTION 'PowerSync role or publication already exists. Review the project before continuing.';
  END IF;
END;
$$;
CREATE ROLE powersync_role WITH LOGIN REPLICATION BYPASSRLS PASSWORD '<POWERSYNC_ROLE_PASSWORD>';
GRANT USAGE ON SCHEMA public TO powersync_role;
GRANT SELECT ON TABLE
  ${relations}
TO powersync_role;
CREATE PUBLICATION powersync FOR TABLE
  ${relations};
COMMIT;
`;
const files = new Map([
  ['01-fresh-bootstrap.sql', transaction([sql(migrations[0]), baseline, sql(migrations[1]), all[1], sql(migrations[2]), all[2]])],
  ['02-owner-ledger.sql', transaction([sql(migrations[3]), all[3], owner])],
  ['03-ledger-planning-and-grants.sql', transaction(all.slice(4).flatMap((body, index) => [sql(migrations[index + 4]), body]))],
  ['04-fresh-powersync-publication.sql', publication],
  ['sync-streams.yaml', yaml + '\n'],
]);
assert.ok(!files.get('01-fresh-bootstrap.sql').includes('cron.schedule'));
assert.ok(!files.get('01-fresh-bootstrap.sql').includes('net.http_post'));
if (multiuser) {
  const multiuserAccess = await read('supabase/multiuser/account-access.sql');
  const multiuserStream = yaml.replace('owner_ledger:', 'personal_ledger:')
    .replace(/ AND (?:budgets\.)?user_id = '<OWNER_AUTH_UUID>'/g,
      " AND auth.parameter('role') = 'authenticated' AND auth.parameter('is_anonymous') = false");
  assert.ok(!multiuserStream.includes('<OWNER_AUTH_UUID>'));
  assert.equal((multiuserStream.match(/auth\.parameter\('is_anonymous'\) = false/g) || []).length, tables.length);
  files.clear();
  files.set('01-multiuser-schema.sql', transaction([
    await read('supabase/multiuser/fresh-project-guard.sql'),
    ...[baseline, ...all.slice(1)].flatMap((body, i) => [sql(migrations[i]), body]),
    multiuserAccess,
  ]));
  files.set('02-powersync-publication.sql', publication);
  files.set('sync-streams.yaml', multiuserStream + '\n');
}
await mkdir(output, { recursive: true });
for (const [file, data] of files) {
  await writeFile(new URL(file, output), data, 'utf8');
  console.log(`${file}  ${createHash('sha256').update(data).digest('hex')}`);
}

const local = new URL(multiuser ? '.multiuser-local/' : '.phase5d-local/', root);
await mkdir(local, { recursive: true });
await writeFile(new URL('.env.example', local), (multiuser ? [
  'VITE_MULTIUSER_PROJECT_REF=<NEW_PROJECT_REF>',
  'VITE_SUPABASE_URL=https://<NEW_PROJECT_REF>.supabase.co',
  'VITE_SUPABASE_ANON_KEY=<NEW_PROJECT_PUBLISHABLE_KEY>',
  'VITE_POWERSYNC_URL=<NEW_INSTANCE_URL>',
  '',
] : [
  'VITE_SUPABASE_URL=https://vwstkkuydxioacskwwdk.supabase.co',
  'VITE_SUPABASE_ANON_KEY=<REHEARSAL_SUPABASE_PUBLISHABLE_KEY>',
  'VITE_POWERSYNC_URL=<VERIFIED_DEVELOPMENT_INSTANCE_HTTPS_URL>',
  '',
]).join('\n'));
