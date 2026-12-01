import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');
const pglite = process.argv[2]
  ? new URL(pathToFileURL(resolve(process.argv[2]) + '/'))
  : ['../.multiuser-qa/', '../../../.multiuser-qa/']
      .map(path => new URL(path + 'node_modules/@electric-sql/pglite/dist/', import.meta.url))
      .find(path => existsSync(new URL('index.js', path)));
if (!pglite) throw new Error('Pass the local @electric-sql/pglite dist directory as the first argument.');
const { PGlite } = await import(new URL('index.js', pglite));
const { pgcrypto } = await import(new URL('contrib/pgcrypto.js', pglite));
const database = new PGlite({ extensions: { pgcrypto } });

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const alice = id(1);
const bob = id(2);
const anonSession = id(3);
const aliceCash = id(11);
const aliceBank = id(12);
const bobCash = id(13);
const oldExpense = '00000000-0000-4000-8000-000000000a21';
const oldRefund = id(22);
const expense = id(31);
const expense2 = id(32);
const reimbursement = id(41);
const reimbursement2 = id(42);
const editable = id(43);
const receipt = id(51);
const receiptPath = `${alice}/${receipt}.jpg`;
const batch = id(61);
const reference = 'a'.repeat(64);
const fingerprint = 'b'.repeat(64);
const postingDay = '2026-02-28T00:40:00+05:30';
const creditDay = '2026-03-02T00:40:00+05:30';
const field = (key, value) => `[${key}:${value}]`;
const link = source => field('refund', source);
const statement = (kind, extra = '') =>
  `Synthetic statement ${field('stmt-batch', batch)}${field('stmt-kind', kind)}${field('stmt-fingerprint', fingerprint)}${extra}`;
const posting = (id, account, amount, type, note, date, owner = alice) => ({
  table: 'transactions', op: 'PUT', id, data: {
    user_id: owner, account_id: account, amount_cents: amount, type, note, occurred_at: date, created_at: date,
  },
});

async function asRole(role, work, owner, claims) {
  return database.transaction(async tx => {
    if (owner) {
      await tx.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify(claims ?? { sub: owner, role: 'authenticated', is_anonymous: false }),
      ]);
    }
    await tx.exec(role === 'anon' ? 'set local role anon' : 'set local role authenticated');
    return work(tx);
  });
}
const as = (owner, work) => asRole('authenticated', work, owner);
async function single(tx, sql, parameters = []) {
  return (await tx.query(sql, parameters)).rows[0]?.value;
}
async function upload(owner, request, changes) {
  return as(owner, tx => tx.query('select public.apply_expense_changes($1,$2::jsonb)', [request, JSON.stringify(changes)]));
}
const rowNote = (tx, postingId) => single(tx, 'select note as value from transactions where id=$1', [postingId]);
const sourceAmount = (tx, postingId) => single(tx, 'select amount_cents::int as value from transactions where id=$1', [postingId]);
const getRefunds = tx => single(tx, "select sum(amount_cents)::int as value from transactions where note like '%[refund:%'");
const exists = (schema, table) =>
  single(database, 'select to_regclass($1) is not null as value', [`${schema}.${table}`]);
const settings = () => as(alice, tx => tx.query('select * from user_settings').then(query => query.rows));
const aliceLedger = () => as(alice, tx => tx.query('select * from transactions order by id').then(query => query.rows));
const publication = () =>
  database.query("select schemaname,tablename from pg_publication_tables where pubname='powersync' order by 1,2").then(query => query.rows);

try {
  await database.exec(`
    create role anon;
    create role authenticated;
    create role powersync_role replication bypassrls;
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

  const directory = new URL('../supabase/migrations/', import.meta.url);
  const migrations = (await readdir(directory)).filter(name => /^0000[1-9]_[\w]+\.sql$/.test(name)).sort();
  assert.equal(migrations.length, 9);
  for (const name of migrations) {
    let sql = (await readFile(new URL(name, directory), 'utf8')).replaceAll('\r\n', '\n');
    if (name.startsWith('00001')) {
      const scheduler = sql.indexOf('\n-- Soft delete + 10-day hard delete');
      assert.ok(scheduler > 0);
      sql = sql.slice(0, scheduler).replace(/^create extension if not exists pg_(?:cron|net);[^\n]*\n/gm, '');
    }
    await database.exec(sql);
  }
  await database.query('insert into auth.users(id,is_anonymous) values ($1,false),($2,false),($3,true)', [alice, bob, anonSession]);
  await database.query("insert into auth.identities values ($1,'google'),($2,'google')", [alice, bob]);
  await database.exec((await read('supabase/rehearsal/enroll-owner.sql')).replace('<OWNER_AUTH_UUID>', alice));
  await database.exec(`create publication powersync for table
    public.user_settings, public.accounts, public.categories, public.debts, public.transactions,
    public.subscriptions, public.budgets, public.budget_categories, public.receipt_presets, public.friends,
    public.events, public.event_links, public.friend_legacy_links, public.shared_activity, public.savings_goals,
    public.savings_activity, public.receipts`);
  await database.exec(await read('supabase/inplace/prepare-upgrade.sql'));
  await database.exec(await read('supabase/inplace/open-registration.sql'));
  assert.equal(await as(bob, tx => single(tx, 'select public.has_expense_workspace() as value')), true);

  await upload(alice, 'original-accounts', [aliceCash, aliceBank].map((id, index) => ({
    table: 'accounts', op: 'PUT', id, data: { user_id: alice, name: `Synthetic account ${index}`, starting_balance_cents: 17300 },
  })));
  await upload(bob, 'original-accounts', [{
    table: 'accounts', op: 'PUT', id: bobCash, data: { user_id: bob, name: 'Synthetic Bob account', starting_balance_cents: 50000 },
  }]);
  await upload(alice, 'original-ledger', [
    posting(oldExpense, aliceCash, 50000, 'expense', 'Existing expense', postingDay),
    posting(oldRefund, aliceCash, 2000, 'income', 'Existing partial refund ' + link(oldExpense.toUpperCase()), creditDay),
  ]);
  await as(alice, async tx => {
    await tx.query(`insert into receipts (id,user_id,transaction_id,name,mime,size,uploaded,removed,created_at)
      values ($1,$2,$3,'synthetic-receipt.jpg','image/jpeg',42,1,0,now())`, [receipt, alice, oldExpense]);
    await tx.query("insert into storage.objects (bucket_id,name) values ('expense-receipts',$1)", [receiptPath]);
  });
  const before = await aliceLedger();
  const beforeSettings = await settings();
  const beforeMemberCount = await single(database, 'select count(*)::int as value from expense_private.workspace_members');
  const beforePublication = await publication();
  assert.equal(beforeMemberCount, 2);
  assert.equal(beforePublication.length, 18);
  const migration = await read('supabase/migrations/00010_statement_import_integrity.sql');
  const rollback = await read('supabase/statements/rollback-before-use.sql');
  assert.match(migration, /commit;\s*$/i);

  // Run the migration body in a transaction and roll it back before the apply pass.
  await database.exec(migration.replace(/commit;\s*$/i, 'rollback;'));
  assert.equal(await exists('public', 'expense_statement_reference'), false);
  assert.deepEqual(await aliceLedger(), before);

  await database.exec(migration);
  assert.equal(await exists('public', 'expense_statement_reference'), true);
  const readiness = (await database.exec(await read('supabase/statements/readiness.sql'))).flatMap(result => result.rows).at(0);
  assert.equal(Object.keys(readiness).length, 6);
  assert.ok(Object.values(readiness).every(value => value === true));
  await database.exec(rollback);
  assert.equal(await exists('public', 'expense_statement_reference'), false);
  assert.deepEqual(await aliceLedger(), before);
  assert.deepEqual(await publication(), beforePublication);

  await database.exec(migration);
  assert.equal(await exists('public', 'expense_statement_reference'), true);
  assert.equal(await single(database, 'select count(*)::int as value from expense_private.workspace_members'), beforeMemberCount);
  assert.deepEqual(await publication(), beforePublication);
  assert.deepEqual(await aliceLedger(), before);
  assert.deepEqual(await settings(), beforeSettings);

  await as(bob, async tx => {
    assert.equal(await single(tx, 'select count(*)::int as value from transactions'), 0);
    assert.equal(await single(tx, 'select count(*)::int as value from receipts'), 0);
    assert.equal(await single(tx, 'select count(*)::int as value from storage.objects'), 0);
  });
  assert.equal(await as(alice, tx => single(tx, 'select count(*)::int as value from storage.objects')), 1);
  await assert.rejects(asRole('anon', tx => tx.query('select * from transactions')), /permission denied/);
  await assert.rejects(asRole('anon', tx => tx.query("select public.apply_expense_changes('anon','[]'::jsonb)")), /permission denied/);
  await assert.rejects(asRole('authenticated', tx => tx.query("select public.apply_expense_changes('anon-auth','[]'::jsonb)"),
    anonSession, { sub: anonSession, role: 'authenticated', is_anonymous: true }), /access denied/);

  await upload(alice, 'legacy-retry', [posting(id(23), aliceCash, 5000, 'income', 'Legacy refund ' + link(oldExpense), creditDay)]);
  await upload(alice, 'legacy-retry', [posting(id(23), aliceCash, 5000, 'income', 'Legacy duplicate ' + link(oldExpense), creditDay)]);
  assert.equal(await as(alice, getRefunds), 7000);
  await assert.rejects(upload(alice, 'legacy-cross-account', [posting(id(24), aliceBank, 5000, 'income', 'Legacy foreign account ' + link(oldExpense), creditDay)]),
    /eligible original expense/);
  await assert.rejects(upload(alice, 'legacy-case-refund-cap', [posting(id(25), aliceCash, 44500, 'income',
    'Legacy excessive refund ' + link(oldExpense), creditDay)]), /remaining refundable amount/);

  const foodCategory = await as(alice, tx => single(tx, "select id as value from categories where name='Food'"));
  assert.ok(foodCategory);
  const original = posting(expense, aliceCash, 145470, 'expense', statement('expense', field('stmt-ref', reference)), postingDay);
  original.data.category_id = foodCategory;
  await upload(alice, 'statement-first', [original]);
  const modifiedRetry = { ...original, data: { ...original.data, note: 'Different preview ' + original.data.note } };
  await upload(alice, 'statement-cross-device-retry', [modifiedRetry]);
  await upload(alice, 'statement-cross-device-retry', [modifiedRetry]);
  assert.equal(await as(alice, tx => rowNote(tx, expense)), original.data.note);
  await assert.rejects(upload(alice, 'different-movement-same-id', [{
    ...original, data: { ...original.data, amount_cents: 24 },
  }]), /different posting already has this identity/);
  await assert.rejects(upload(alice, 'different-id-same-reference', [{ ...original, id: expense2 }]), /expense_statement_reference/);
  await upload(bob, 'statement-first', [posting(id(33), bobCash, 4500, 'expense',
    statement('expense', field('stmt-ref', reference)), postingDay, bob)]);
  assert.equal(await as(bob, tx => sourceAmount(tx, id(33))), 4500);
  assert.equal(await as(bob, tx => sourceAmount(tx, expense)), undefined);

  const share = posting(reimbursement, aliceBank, 48490, 'income', statement('reimbursement', link(expense)), creditDay);
  share.data.category_id = foodCategory;
  await upload(alice, 'cross-account-reimbursement', [share]);
  await upload(alice, 'second-partial-share', [{ ...share, id: reimbursement2 }]);
  assert.equal(await as(alice, getRefunds), 103980);
  await assert.rejects(upload(alice, 'wrong-credit-category', [{
    ...share, id: id(55), data: { ...share.data, category_id: null },
  }]), /must use the original expense category/);
  await assert.rejects(upload(alice, 'excess-share', [{
    ...share, id: id(44), data: { ...share.data, amount_cents: 48491 },
  }]), /remaining refundable amount/);
  await assert.rejects(upload(alice, 'invalid-source-credit', [posting(id(45), aliceBank, 1, 'income', statement('reimbursement', link(reimbursement)), creditDay)]),
    /eligible original expense/);
  await assert.rejects(upload(bob, 'foreign-reimbursement', [posting(id(46), bobCash, 75, 'income', statement('reimbursement', link(expense)), creditDay, bob)]),
    /eligible original expense/);
  await assert.rejects(upload(alice, 'disguised-cross-account-refund', [posting(id(47), aliceBank, 75, 'income',
    statement('refund', field('stmt-kind', 'reimbursement') + link(expense)), creditDay)]), /eligible original expense|Invalid statement posting/);
  await assert.rejects(upload(alice, 'delete-credited-source', [{
    table: 'transactions', op: 'DELETE', id: expense, statement_previous_note: original.data.note,
  }]), /would orphan a refund/);

  await upload(alice, 'editable-statement', [posting(editable, aliceCash, 3500, 'transfer_out', statement('unresolved'), postingDay)]);
  for (const [key, value] of [['amount_cents', 7777], ['occurred_at', creditDay], ['account_id', aliceBank], ['type', 'transfer_in'], ['note', 'No metadata']]) {
    await assert.rejects(upload(alice, 'immutable-' + key, [{
      table: 'transactions', op: 'PATCH', id: editable, data: { [key]: value },
    }]), /immutable/);
  }
  const edited = statement('expense', field('stmt-edited', 'true'));
  const patch = { table: 'transactions', op: 'PATCH', id: editable, data: { type: 'expense', note: edited } };
  await upload(alice, 'current-patch', [{ ...patch, statement_previous_note: statement('unresolved') }]);
  await upload(alice, 'current-patch', [{ ...patch, statement_previous_note: statement('unresolved') }]);
  assert.equal(await as(alice, tx => rowNote(tx, editable)), edited);
  for (const op of ['PATCH', 'DELETE']) {
    await assert.rejects(upload(alice, 'stale-' + op, [{ ...patch, op, statement_previous_note: statement('unresolved') }]),
      /changed on another device/);
  }
  await assert.rejects(upload(bob, 'foreign-patch', [{ ...patch, statement_previous_note: edited }]), /changed on another device/);
  await upload(alice, 'current-delete', [{ table: 'transactions', op: 'DELETE', id: editable, statement_previous_note: edited }]);
  assert.equal(await as(alice, tx => rowNote(tx, editable)), undefined);

  const rollbackRow = posting(id(48), aliceCash, 250, 'expense', statement('expense'), postingDay);
  await assert.rejects(upload(alice, 'rollback-invalid-batch', [rollbackRow, {
    ...share, id: id(49), data: { ...share.data, amount_cents: 200000 },
  }]), /remaining refundable amount/);
  assert.equal(await as(alice, tx => rowNote(tx, rollbackRow.id)), undefined);
  await upload(alice, 'rollback-invalid-batch', [rollbackRow]);
  assert.equal(await as(alice, tx => rowNote(tx, rollbackRow.id)), rollbackRow.data.note);
  // The previous frontend sends the original RPC payload without statement metadata.
  await upload(alice, 'legacy-client-after-use', [
    posting(id(26), aliceCash, 150, 'expense', 'Legacy frontend payment after new use', postingDay),
    { table: 'transactions', op: 'PATCH', id: id(26), data: { note: 'Legacy client edit' } },
  ]);
  assert.equal(await as(alice, tx => rowNote(tx, id(26))), 'Legacy client edit');
  assert.equal(await as(alice, tx => rowNote(tx, reimbursement)), share.data.note);

  const used = await aliceLedger();
  await assert.rejects(database.exec(rollback), /Keep statement integrity guards after importing records/);
  await database.exec('rollback');
  assert.equal(await exists('public', 'expense_statement_reference'), true);
  assert.deepEqual(await aliceLedger(), used);
  assert.deepEqual(await publication(), beforePublication);
  console.log('Passed PostgreSQL statement migration with a populated ledger, two-owner isolation, private receipt SQL, retry, balance caps, stale writes, immutability and guarded rollback.');
} catch (error) {
  console.error(error.message);
  if (error.where) console.error(error.where);
  if (error.position && error.query) {
    const index = Number(error.position) - 1;
    console.error(error.query.slice(Math.max(0, index - 120), index + 60));
  }
  if (error.stack && (!error.code || error.code === 'ERR_ASSERTION')) console.error(error.stack);
  process.exitCode = 1;
} finally {
  await database.close();
}
