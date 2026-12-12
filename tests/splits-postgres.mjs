import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function exerciseSplits({ database, read, as, single, upload, alice, bob }) {
  const migration = await read('supabase/migrations/00015_split_expenses.sql');
  const countLedger = () => single(database, 'select coalesce(sum(amount_cents),0)::int as value from public.transactions');
  const original = await countLedger();
  await database.exec(migration);
  await database.exec(migration);
  assert.equal(await countLedger(), original);

  const friend = randomUUID(), another = randomUUID(), bank = randomUUID();
  const outBill = randomUUID(), inBill = randomUUID(), settlement = randomUUID(), sms = randomUUID();
  const day = '2026-11-01T11:00:00Z';
  const put = (table, id, data, user_id = alice) => ({ table, op: 'PUT', id, data: { user_id, ...data } });
  const patch = (table, id, data) => ({ table, op: 'PATCH', id, data });
  const createBill = (payer, amount, share) => ({ kind: 'bill', title: 'Synthetic Dinner',
    amount, account: payer === 'self' ? bank : null, category: null, event: null,
    paid: [{ person: payer, amount }], shares: [{ person: 'self', amount: share }, { person: friend, amount: amount - share }] });
  const journal = (id, entry, occurred_at = day) => put('shared_activity', id, { occurred_at, payload: JSON.stringify(entry) });
  const post = (id, amount_cents, note, type = 'expense', account_id = bank) => put('transactions', id,
    { occurred_at: day, created_at: day, amount_cents, account_id, type, note });
  const repay = (bill, from, to, amount, linkedPosting) => ({ kind: 'settlement', title: 'Synthetic repayment', category: null,
    account: bank, event: null, amount, paid: [{ person: from, amount }], shares: [{ person: to, amount }],
    allocations: [{ bill, amount }], linkedPosting });

  await upload(alice, 'split-fixture-accounts', [
    put('friends', friend, { name: 'Synthetic Split Friend', created_at: day }),
    put('accounts', bank, { name: 'Synthetic Split Bank', starting_balance_cents: 200000 }),
  ]);
  await upload(bob, 'split-isolation-friend', [put('friends', another, { name: 'Synthetic Split Friend', created_at: day }, bob)]);
  await assert.rejects(upload(alice, 'split-duplicate-friend', [put('friends', randomUUID(), { name: '  synthetic  split friend ', created_at: day })]), /already uses this name/);
  await assert.rejects(upload(bob, 'split-foreign-participant', [
    put('shared_activity', randomUUID(), { occurred_at: day, payload: JSON.stringify(createBill('self', 120000, 40000)) }, bob),
  ]), /participant is unavailable/);
  await upload(alice, 'split-out-and-in', [
    journal(outBill, createBill('self', 120000, 40000)),
    post(randomUUID(), 120000, '[shared-cash:' + outBill + ']'),
    post(randomUUID(), 40000, '[shared-personal:' + outBill + ']', 'expense', null),
    journal(inBill, createBill(friend, 90000, 30000)),
    post(randomUUID(), 30000, '[shared-personal:' + inBill + ']', 'expense', null),
    post(sms, 25000, 'Synthetic SMS [sms-import:1]', 'income'),
  ]);
  const smsNote = 'Synthetic SMS [sms-import:1] [shared-settlement:' + settlement + ']';
  await upload(alice, 'split-link-sms', [patch('transactions', sms, { note: smsNote }),
    journal(settlement, repay(outBill, friend, 'self', 25000, sms))]);
  const over = randomUUID();
  await assert.rejects(upload(alice, 'split-duplicate-sms', [
    journal(over, repay(outBill, friend, 'self', 25000, sms)),
  ]), /expense_linked_settlement_once/);
  await assert.rejects(upload(alice, 'split-reduce-partially-paid', [
    patch('shared_activity', outBill, { payload: JSON.stringify(createBill('self', 120000, 100000)) }),
  ]), /no longer matches/);
  await assert.rejects(upload(alice, 'split-delete-with-payment', [{ table: 'shared_activity', id: outBill, op: 'DELETE' }]), /no longer matches/);
  const full = randomUUID();
  await upload(alice, 'split-pay-inbound-bill', [
    journal(full, repay(inBill, 'self', friend, 30000)),
    post(randomUUID(), 30000, '[shared-settlement:' + full + ']'),
  ]);
  await assert.rejects(upload(alice, 'split-repeat-payment-full', [
    journal(randomUUID(), repay(inBill, 'self', friend, 1)),
  ]), /no longer matches/);
  assert.equal(await as(bob, tx => single(tx, 'select count(*)::int as value from shared_activity where id=$1', [outBill])), 0);
  assert.equal(await as(alice, tx => single(tx, 'select count(*)::int as value from transactions where id=$1', [sms])), 1);
  assert.equal(await as(alice, tx => single(tx,
    "select sum(case when type='income' then amount_cents else -amount_cents end)::int as value from transactions where account_id=$1", [bank])), -125000);
  await upload(alice, 'split-unlink-import', [
    patch('transactions', sms, { note: 'Synthetic SMS [sms-import:1]' }), { table: 'shared_activity', id: settlement, op: 'DELETE' },
  ]);
  assert.equal(await as(alice, tx => single(tx, 'select note as value from transactions where id=$1', [sms])), 'Synthetic SMS [sms-import:1]');
  console.log('Passed PostgreSQL split migration, distinct directions, atomic settlement guards, SMS reuse, and owner isolation.');
}
