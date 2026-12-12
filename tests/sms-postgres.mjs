import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

export async function exerciseSms({ database, read, as, asRole, single, upload, alice, bob }) {
  await database.exec(await read('supabase/migrations/00014_sms_synchronization.sql'));
  const account = randomUUID();
  const time = new Date(Date.now() - 600_000).toISOString();
  await upload(alice, 'sms-fixture-account', [{ table: 'accounts', op: 'PUT', id: account,
    data: { user_id: alice, name: 'Synthetic SMS account', starting_balance_cents: 100_000 } }]);
  const digest = value => createHash('sha256').update(value).digest('hex');
  const message = (label, fields = {}) => ({
    id: digest(label), capture_key: digest(label), source: 'com.snapwork.hdfc',
    kind: 'payment', status: 'unknown', direction: 'outgoing', debit: false, confidence: 65,
    amount_cents: 24750, party: 'Synthetic Store', account_suffix: '1234', reference: null, original_reference: null,
    occurred_on: null, occurred_at: null, posted_at: time, detected_at: time, sms_method: 'upi', ...fields,
  });
  const send = (rows, caller = alice, owner = caller) => as(caller, tx =>
    single(tx, 'select public.ingest_sms_observations($1,$2::jsonb) as value', [owner, JSON.stringify(rows)]));
  const preview = (rows, caller = alice, owner = caller) => as(caller, tx =>
    single(tx, 'select public.preview_sms_observations($1,$2::jsonb) as value', [owner, JSON.stringify(rows)]));
  const count = (amount, owner = alice) => as(owner, tx =>
    single(tx, 'select count(*)::int as value from upi_payments where amount_cents=$1', [amount]));
  const first = message('same amount 1');
  const second = message('same amount 2');
  assert.equal((await preview([{ ...first, mapped_account: account }]))[first.id], 'new');
  assert.equal(await count(first.amount_cents), 0);
  assert.deepEqual(await send([first, second, first]), [first.id, second.id]);
  assert.deepEqual(await send([first, second]), [first.id, second.id]);
  assert.equal(await count(first.amount_cents), 2);
  assert.equal((await preview([first]))[first.id], 'existing');
  assert.equal(await single(database, "select count(*)::int as value from expense_private.upi_observations where id in ($1,$2) and expires_at='infinity'", [first.id, second.id]), 2);

  const old = message('old notification', { source: 'com.google.android.apps.nbu.paisa.user', reference: '922212340001', amount_cents: 24699 });
  delete old.sms_method;
  await as(alice, tx => single(tx, 'select public.ingest_upi_notifications($1,$2::jsonb) as value', [alice, JSON.stringify([old])]));
  const matching = message('SMS same reference', { reference: old.reference, amount_cents: old.amount_cents });
  assert.equal((await preview([matching]))[matching.id], 'existing');
  await send([matching, message('other device same reference', { reference: old.reference, amount_cents: old.amount_cents })]);
  assert.equal(await count(old.amount_cents), 1);

  const statementReferral = '922212340002';
  const token = await single(database, "select expense_private.upi_ref_token($1,'expense',$2)::text as value", [alice, statementReferral]);
  await upload(alice, 'sms-existing-statement-fixture', [{ table: 'transactions', op: 'PUT', id: randomUUID(), data: {
    user_id: alice, account_id: account, type: 'expense', amount_cents: 24751, occurred_at: time, created_at: time,
    note: 'Synthetic statement [stmt-token:' + token + ']',
  } }]);
  const existing = message('SMS matched to statement', { reference: statementReferral, amount_cents: 24751 });
  const possible = message('unreferenced possible match', { amount_cents: 24751 });
  assert.deepEqual(await preview([{ ...existing, mapped_account: account }, { ...possible, mapped_account: account }]),
    { [existing.id]: 'existing', [possible.id]: 'review' });
  assert.equal(await count(existing.amount_cents), 0);

  const uncertain = message('unknown structured evidence', { amount_cents: null, direction: 'unknown', party: null });
  assert.deepEqual(await send([uncertain]), [uncertain.id]);
  const historical = message('older stored SMS', { posted_at: '2026-06-20T07:10:00.000Z', detected_at: '2026-06-20T07:10:00.000Z', amount_cents: 24752 });
  assert.deepEqual(await send([historical]), [historical.id]);
  const rollbackA = message('transaction rollback fixture', { amount_cents: 24999 });
  await assert.rejects(send([rollbackA, { ...first, id: digest('private field'), raw_body: 'synthetic forbidden field' }]), /Invalid structured SMS/);
  assert.equal(await count(rollbackA.amount_cents), 0);
  await assert.rejects(send([first], bob, alice), /Workspace access denied/);
  await assert.rejects(preview([first], bob, alice), /Workspace access denied/);
  await assert.rejects(asRole('anon', tx => tx.query("select public.ingest_sms_observations(null,'[]'::jsonb)")), /permission denied/);
  assert.equal(await count(first.amount_cents, bob), 0);
  assert.equal(await single(database, 'select count(*)::int as value from transactions where user_id=$1 and account_id=$2', [alice, account]), 1);
  console.log('Passed SMS PostgreSQL preview, historical recovery, distinct equal amounts, legacy and statement matching, replay and owner isolation.');
}
