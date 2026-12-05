import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

const digest = text => createHash('sha256').update(text).digest('hex');
const tag = (key, value) => '[' + key + ':' + value + ']';
const sourceA = 'com.google.android.apps.nbu.paisa.user';
const sourceB = 'com.snapwork.hdfc';

function paymentToken(owner, type, reference) {
  const bytes = createHash('sha256').update([owner, type, reference].join('|')).digest().subarray(0, 16);
  bytes[6] = bytes[6] & 15 | 128;
  bytes[8] = bytes[8] & 63 | 128;
  const hex = bytes.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export async function exerciseUpi({ database, read, as, asRole, single, upload, alice, bob }) {
  for (const file of ['00011_upi_inbox.sql', '00012_confirm_upi_payment.sql']) {
    await database.exec(await read('supabase/migrations/' + file));
  }
  const bank = randomUUID();
  const wallet = randomUUID();
  const food = await as(alice, tx => single(tx, "select id as value from categories where name='Food'"));
  const friends = [randomUUID(), randomUUID(), randomUUID()];
  const started = Date.now() - 3 * 3600_000;
  const at = steps => new Date(started + steps * 60_000).toISOString();
  let sequence = 0;
  function event(reference, patch = {}) {
    const n = ++sequence;
    return {
      id: digest('observation-' + n), capture_key: digest('notice-' + n),
      source: sourceA, posted_at: at(n), detected_at: at(n),
      direction: 'outgoing', kind: 'payment', status: 'successful',
      debit: false, confidence: 95, amount_cents: 50_000, party: 'Synthetic Store',
      account_suffix: null, reference, original_reference: null, occurred_on: null, occurred_at: null, ...patch,
    };
  }
  const push = (events, owner = alice, declared = owner) => as(owner, tx =>
    single(tx, 'select public.ingest_upi_notifications($1,$2::jsonb) as value', [declared, JSON.stringify(events)]));
  const payment = (ref, options = {}) => as(options.owner ?? alice, tx =>
    single(tx, 'select to_jsonb(p) as value from upi_payments p where p.reference=$1 and p.kind=$2 and p.direction=$3',
      [ref, options.kind ?? 'payment', options.direction ?? 'outgoing']));
  const review = (items, owner = alice) => as(owner, tx =>
    single(tx, 'select public.confirm_upi_payments($1,$2::jsonb) as value', [owner, JSON.stringify(items)]));
  const action = (pay, type) => as(alice, tx => tx.query('select public.review_upi_payment($1,$2,$3,$4)', [alice, pay.id, pay.version, type]));
  const ownedLedger = () => as(alice, tx => tx.query('select * from transactions where account_id in ($1,$2) order by id', [bank, wallet]).then(result => result.rows));
  const balance = account => as(alice, tx => single(tx,
    "select (a.starting_balance_cents+coalesce(sum(case when t.type in ('income','transfer_in') then t.amount_cents else -t.amount_cents end),0))::int as value " +
    'from accounts a left join transactions t on a.id=t.account_id and a.user_id=t.user_id where a.id=$1 group by a.id', [account]));
  function plan(row, classification, patch = {}) {
    const requestId = randomUUID();
    const amount = patch.amount_cents ?? row.amount_cents;
    const account = patch.account_id ?? bank;
    const category = classification === 'expense' ? food : null;
    const type = row.direction === 'incoming' ? 'income' : 'expense';
    const ref = row.reference ? tag('payment-ref', paymentToken(alice, type, row.reference)) : '';
    return {
      payment_id: row.id, request_id: requestId, version: row.version, classification, direction: row.direction, amount_cents: amount,
      account_id: account, category_id: category, occurred_at: at(sequence), verified: false, distinct: false,
      postings: [{ id: requestId, account_id: account, category_id: category, amount_cents: amount, type, note: 'Synthetic review ' + ref }],
      ...patch,
    };
  }
  await upload(alice, 'upi-test-accounts', [bank, wallet].map((id, i) => ({
    table: 'accounts', op: 'PUT', id, data: { user_id: alice, name: 'UPI synthetic account ' + i, starting_balance_cents: 200_000 },
  })));
  await upload(alice, 'upi-test-friends', friends.map((id, i) => ({
    table: 'friends', op: 'PUT', id, data: { user_id: alice, name: 'UPI synthetic friend ' + i, created_at: at(0) },
  })));

  const failed = event('121212121201', { status: 'failed' });
  const cancelled = event('121212121202', { status: 'cancelled' });
  const pending = event('121212121203', { status: 'pending' });
  const unknown = event('121212121212', { status: 'unknown', direction: 'unknown', amount_cents: null });
  assert.deepEqual(await push([failed, cancelled, pending, unknown]), [failed.id, cancelled.id, pending.id, unknown.id]);
  assert.equal((await payment(failed.reference)).payment_status, 'failed');
  assert.equal((await payment(failed.reference)).party, null);
  assert.equal((await payment(cancelled.reference)).payment_status, 'cancelled');
  assert.equal((await payment(pending.reference)).payment_status, 'pending');
  assert.equal((await payment(unknown.reference, { direction: 'unknown' })).payment_status, 'unknown');
  assert.equal(await balance(bank), 200_000);
  assert.equal((await ownedLedger()).length, 0);
  await assert.rejects(review([plan(await payment(failed.reference), 'expense')]), /available evidence/);
  await assert.rejects(review([plan(await payment(pending.reference), 'expense')]), /available evidence/);
  await assert.rejects(push([event('121212121209', { party: 'OTP example' })]), /structured detection/);
  const validBeforeRejected = event('121212121270');
  const brokenDate = event('121212121271', { occurred_on: '2099-01-05' });
  await assert.rejects(push([validBeforeRejected, brokenDate]), /structured detection/);
  assert.equal(await payment(validBeforeRejected.reference), undefined);
  assert.deepEqual(await push([validBeforeRejected]), [validBeforeRejected.id]);
  await assert.rejects(push([failed], bob, alice), /access denied/);
  await assert.rejects(asRole('anon', tx => tx.query('select * from public.upi_payments')), /permission denied/);
  await assert.rejects(as(alice, tx => tx.query('select * from expense_private.upi_observations')), /permission denied/);
  assert.equal(await as(bob, tx => single(tx, 'select count(*)::int as value from upi_payments')), 0);
  await assert.rejects(review([plan(await payment(pending.reference), 'expense')], bob), /unavailable/);

  const beforeBankEvidence = await payment(failed.reference);
  const bankEvidenceMigration = await read('supabase/migrations/00013_preserve_upi_bank_evidence.sql');
  await database.exec(bankEvidenceMigration.replace(/commit;\s*$/i, 'rollback;'));
  assert.deepEqual(await payment(failed.reference), beforeBankEvidence);
  await database.exec(bankEvidenceMigration);
  assert.deepEqual(await payment(failed.reference), { ...beforeBankEvidence, unverified_bank_alert: false });
  await assert.rejects(asRole('anon', tx => tx.query("select public.ingest_upi_notifications(null, '[]'::jsonb)")), /permission denied/);

  // Both notification paths report the same payment reference. A bank SMS alone
  // stays unverified, including after a lost acknowledgement and replay.
  for (const [reference, direction, classification] of [
    ['121212121280', 'outgoing', 'expense'],
    ['121212121281', 'incoming', 'income'],
  ]) {
    const sms = event(reference, { source: sourceB, direction, status: 'unknown', confidence: 65,
      amount_cents: 25_000, party: 'Synthetic Peer', account_suffix: '1234' });
    const app = event(reference, { direction, amount_cents: sms.amount_cents, party: sms.party });
    if (direction === 'outgoing') {
      assert.deepEqual(await push([sms, sms]), [sms.id, sms.id]);
      const unverified = await payment(reference, { direction });
      assert.equal(unverified.payment_status, 'unknown');
      assert.equal(unverified.debit_observed, false);
      assert.equal(unverified.review_status, 'unreviewed');
      await assert.rejects(review([plan(unverified, classification)]), /available evidence/);
    } else {
      await push([app]);
    }
    const ordered = direction === 'outgoing' ? [app, sms] : [sms, app];
    assert.deepEqual(await push(ordered), ordered.map(item => item.id));
    const combined = await payment(reference, { direction });
    assert.equal(combined.payment_status, 'successful');
    assert.equal(combined.account_suffix, '1234');
    assert.deepEqual(new Set(combined.sources), new Set([sourceA, sourceB]));
    assert.equal(await as(alice, tx => single(tx, 'select count(*)::int as value from upi_payments where reference=$1', [reference])), 1);
    assert.equal(await payment(reference, { direction, owner: bob }), undefined);
  }
  assert.equal((await ownedLedger()).length, 0);

  // A conflicting app status cannot hide an independently reported bank movement.
  // It stays unverified and no ledger entry is created by either notification.
  for (const [reference, direction, classification] of [
    ['121212121282', 'outgoing', 'expense'],
    ['121212121283', 'incoming', 'income'],
  ]) {
    const amount_cents = 25_000;
    const failure = event(reference, { direction, amount_cents, status: 'failed', party: null });
    const bank = event(reference, { source: sourceB, direction, amount_cents, status: 'unknown',
      party: 'Synthetic Peer', account_suffix: '1234', confidence: 65 });
    const ordered = direction === 'outgoing' ? [failure, bank] : [bank, failure];
    for (const item of ordered) await push([item]);
    const candidate = await payment(reference, { direction });
    assert.equal(candidate.payment_status, 'unknown', 'A masked HDFC alert must remain reviewable when a payment app reports failure');
    assert.equal(candidate.temporary_until, null);
    assert.equal(candidate.unverified_bank_alert, true);
    assert.equal(candidate.debit_observed, false);
    assert.equal(candidate.party, bank.party);
    await assert.rejects(review([plan(candidate, classification)]), /available evidence/);
    assert.equal(await as(alice, tx => single(tx, 'select count(*)::int as value from upi_payments where reference=$1', [reference])), 1);
  }

  const dateOnly = event('121212121284', { source: sourceB, status: 'unknown', direction: 'incoming',
    occurred_on: '2026-02-27', account_suffix: '1234' });
  const otherDay = event(dateOnly.reference, { direction: dateOnly.direction,
    occurred_on: '2026-02-28', occurred_at: '2026-02-27T19:30:00.000Z' });
  await push([dateOnly, otherDay]);
  const combinedDates = await payment(dateOnly.reference, { direction: 'incoming' });
  assert.equal(combinedDates.occurred_on, dateOnly.occurred_on);
  assert.equal(combinedDates.occurred_at, null);

  const failedOnly = event('121212121285', { status: 'cancelled' });
  const ambiguousBankEvidence = event(failedOnly.reference, { source: sourceB, status: 'unknown', account_suffix: null });
  await push([failedOnly, ambiguousBankEvidence]);
  assert.equal((await payment(failedOnly.reference)).payment_status, 'cancelled');

  const posted = event(pending.reference, { capture_key: pending.capture_key });
  const bankEvidence = event(pending.reference, { source: sourceB, status: 'debited_unresolved', debit: true, account_suffix: '1234' });
  await push([bankEvidence, posted, pending, posted]);
  const successful = await payment(pending.reference);
  assert.equal(successful.payment_status, 'successful');
  assert.equal(successful.sources.length, 2);
  assert.equal(await as(alice, tx => single(tx, 'select count(*)::int as value from upi_payments where reference=$1', [posted.reference])), 1);
  assert.equal(await balance(bank), 200_000);
  const confirmed = plan(successful, 'expense');
  const replays = await Promise.all([review([confirmed]), review([{ ...confirmed, request_id: randomUUID() }])]);
  assert.deepEqual(replays.flat().map(row => row.status).sort(), ['already_confirmed','confirmed']);
  assert.equal((await ownedLedger()).length, 1);
  assert.equal(await balance(bank), 150_000);
  await assert.rejects(action(successful, 'dismiss'), /payment changed/i);

  await upload(alice, 'upi-statement-retry', [{
    table: 'transactions', op: 'PUT', id: randomUUID(), data: {
      user_id: alice, account_id: bank, amount_cents: 50_000, type: 'expense', occurred_at: at(sequence), created_at: at(sequence),
      note: 'Synthetic statement ' + tag('stmt-batch', randomUUID()) + tag('stmt-kind', 'expense') + tag('stmt-fingerprint', digest('upi')) +
        tag('stmt-token', paymentToken(alice, 'expense', pending.reference)),
    },
  }]);
  assert.equal((await ownedLedger()).length, 1);

  const splitEvent = event('121212121204', { amount_cents: 120_000, party: 'Synthetic Shared Meal' });
  await push([splitEvent]);
  const split = plan(await payment(splitEvent.reference), 'split', { category_id: food });
  const sharePayload = { kind: 'bill', title: 'Synthetic Shared Meal', amount: 120_000,
    paid: [{ person: 'self', amount: 120_000 }], shares: [
      { person: 'self', amount: 35_000 }, ...[25_000, 40_000, 20_000].map((amount, i) => ({ person: friends[i], amount })),
    ], account: bank, category: food, event: null };
  split.shared_id = split.request_id;
  split.shared_payload = JSON.stringify(sharePayload);
  split.postings[0].note += tag('shared-cash', split.shared_id);
  split.postings.push({ id: randomUUID(), account_id: null, category_id: food, type: 'expense', amount_cents: 35_000,
    note: tag('shared-personal', split.shared_id) });
  await assert.rejects(review([{ ...split, postings: [split.postings[0], { ...split.postings[1], amount_cents: 34_999 }] }]), /personal share/i);
  assert.equal(await balance(bank), 150_000);
  await review([split]);
  assert.equal(await balance(bank), 30_000);
  assert.deepEqual(await as(alice, tx => single(tx, 'select payload::jsonb as value from shared_activity where id=$1', [split.shared_id])), sharePayload);
  const categorySpend = () => as(alice, tx => single(tx,
    "select sum(case when t.type='expense' then t.amount_cents else -t.amount_cents end)::int as value " +
    "from transactions t where category_id=$1 and (account_id=$2 or note like '%[shared-personal:%') and coalesce(note,'') not like '%[reconcile:%'", [food, bank]));
  assert.equal(await categorySpend(), 85_000);

  const credit = event('121212121205', { amount_cents: 25_000, direction: 'incoming', party: 'Synthetic Friend' });
  await push([credit]);
  const repayment = plan(await payment(credit.reference, { direction: 'incoming' }), 'friend-in');
  repayment.shared_id = repayment.request_id;
  repayment.shared_version = digest(split.shared_id + ':' + split.shared_payload);
  repayment.shared_payload = JSON.stringify({ kind: 'settlement', title: 'Friend repayment', amount: 25_000,
    paid: [{ person: friends[0], amount: 25_000 }], shares: [{ person: 'self', amount: 25_000 }],
    account: bank, category: null, event: null });
  repayment.postings[0].note += tag('shared-settlement', repayment.shared_id);
  await assert.rejects(review([{ ...repayment, shared_version: digest('stale') }]), /shared ledger changed/i);
  await review([repayment]);
  assert.equal(await balance(bank), 55_000);
  assert.equal(await categorySpend(), 85_000);
  assert.ok((await ownedLedger()).some(row => row.note.includes('[shared-settlement:')));

  const reverse = event('121212121206', { kind: 'reversal', direction: 'incoming', status: 'reversed',
    original_reference: pending.reference, amount_cents: 50_000 });
  await push([reverse]);
  const reversed = await payment(reverse.reference, { kind: 'reversal', direction: 'incoming' });
  assert.equal(reversed.related_payment_id, successful.id);
  const reversePlan = plan(reversed, 'reversal', { source_payment_id: successful.id, neutralize_id: confirmed.postings[0].id });
  reversePlan.postings[0].note += tag('reconcile','UPI reversal') + tag('reversal-of', confirmed.postings[0].id);
  await review([reversePlan]);
  assert.equal(await balance(bank), 105_000);
  assert.equal(await categorySpend(), 35_000);
  assert.equal((await payment(pending.reference)).payment_status, 'reversed');

  const early = event('121212121207', { kind: 'reversal', direction: 'incoming', status: 'reversed', original_reference: '121212121208' });
  await push([early]);
  await push([event(early.original_reference, { status: 'failed', posted_at: at(1), detected_at: at(2) }),
    event(early.original_reference, { status: 'debited_unresolved', debit: true, posted_at: at(2), detected_at: at(3), source: sourceB })]);
  assert.equal((await payment(early.original_reference)).review_status, 'reconciled');
  assert.equal((await payment(early.reference, { kind: 'reversal', direction: 'incoming' })).review_status, 'reconciled');
  assert.equal(await balance(bank), 105_000);

  const noRef = event(null, { amount_cents: 111, status: 'pending' });
  const updated = event(null, { amount_cents: 111, capture_key: noRef.capture_key });
  await push([noRef, updated, updated]);
  const updateRow = await as(alice, tx => single(tx, 'select to_jsonb(p) as value from upi_payments p where p.amount_cents=111'));
  assert.equal(updateRow.payment_status, 'successful');
  assert.equal(await as(alice, tx => single(tx, 'select count(*)::int as value from upi_payments where amount_cents=111')), 1);
  await action(updateRow, 'later');
  const snoozed = await as(alice, tx => single(tx, 'select to_jsonb(p) as value from upi_payments p where p.id=$1', [updateRow.id]));
  assert.equal(snoozed.review_status, 'later');
  assert.ok(snoozed.review_after);
  await action(snoozed, 'dismiss');
  await push([updated]);
  assert.equal(await as(alice, tx => single(tx, 'select review_status as value from upi_payments where id=$1', [updateRow.id])), 'dismissed');
  assert.equal(await balance(bank), 105_000);

  const bankDebit = event('121212121220', { source: sourceB, status: 'debited_unresolved', debit: true, amount_cents: 777 });
  await push([bankDebit]);
  const adjustment = plan(await payment(bankDebit.reference), 'unresolved', { verified: true });
  adjustment.postings[0].note += tag('reconcile', 'unresolved debit');
  await review([adjustment]);
  assert.equal(await balance(bank), 104_223);
  assert.equal(await categorySpend(), 35_000);
  await push([event(bankDebit.reference, { amount_cents: 777 })]);
  const resolved = await payment(bankDebit.reference);
  assert.equal(resolved.review_status, 'unreviewed');
  assert.equal(resolved.payment_status, 'successful');
  await review([plan(resolved, 'expense')]);
  assert.equal((await payment(bankDebit.reference)).posting_id, adjustment.request_id);
  assert.equal(await balance(bank), 104_223);
  assert.equal(await categorySpend(), 35_777);

  for (const amount of [222, 555, 1]) {
    const refund = event(String(121212121230 + amount), { kind: 'refund', status: 'refunded', direction: 'incoming', amount_cents: amount });
    await push([refund]);
    const draft = plan(await payment(refund.reference, { kind: 'refund', direction: 'incoming' }), 'refund', { category_id: food });
    draft.postings[0].category_id = food;
    draft.postings[0].note += tag('refund', adjustment.request_id);
    if (amount === 1) await assert.rejects(review([draft]), /remaining refundable amount/);
    else await review([draft]);
  }
  assert.equal(await balance(bank), 105_000);
  assert.equal(await categorySpend(), 35_000);

  const transferOut = event('121212121240', { amount_cents: 2_500 });
  const transferIn = event(transferOut.reference, { direction: 'incoming', amount_cents: 2_500 });
  await push([transferIn, transferOut]);
  const transfer = plan(await payment(transferOut.reference), 'transfer');
  transfer.postings[0].type = 'transfer_out';
  transfer.postings[0].note += tag('transfer', transfer.request_id);
  transfer.postings.push({ id: randomUUID(), type: 'transfer_in', amount_cents: 2_500, account_id: wallet,
    note: 'Synthetic transfer ' + tag('transfer', transfer.request_id) });
  await review([transfer]);
  assert.equal(await balance(bank), 102_500);
  assert.equal(await balance(wallet), 202_500);
  assert.equal((await payment(transferIn.reference, { direction: 'incoming' })).posting_id, transfer.postings[1].id);

  const loan = event('121212121241', { amount_cents: 9_500 });
  await push([loan]);
  const loanPlan = plan(await payment(loan.reference), 'lent');
  const debt = randomUUID();
  loanPlan.debt_change = { id: debt, name: 'Synthetic Borrower', remaining: 9_500, friend_id: friends[0] };
  loanPlan.postings[0].debt_id = debt;
  await review([loanPlan]);
  const recovery = event('121212121242', { amount_cents: 5_000, direction: 'incoming' });
  await push([recovery]);
  const recoveryPlan = plan(await payment(recovery.reference, { direction: 'incoming' }), 'loan-in');
  recoveryPlan.debt_change = { id: debt, expected: 9_500, remaining: 4_500 };
  recoveryPlan.postings[0].debt_id = debt;
  await review([recoveryPlan]);
  assert.equal(await balance(bank), 98_000);
  assert.equal(await as(alice, tx => single(tx, 'select balance_remaining_cents::int as value from debts where id=$1', [debt])), 4_500);
  assert.equal(await categorySpend(), 35_000);

  const sharedVersion = () => as(alice, tx => single(tx,
    "select coalesce(string_agg(id::text || ':' || payload,chr(10) order by id),'') as value from shared_activity")).then(digest);
  const friendBill = { kind: 'bill', title: 'Friend paid a bill', amount: 11_321, paid: [{ person: friends[0], amount: 11_321 }],
    shares: [{ person: 'self', amount: 11_321 }], account: null, category: null, event: null };
  await upload(alice, 'upi-friend-paid-example', [{
    table: 'shared_activity', op: 'PUT', id: randomUUID(),
    data: { user_id: alice, occurred_at: at(sequence), payload: JSON.stringify(friendBill) },
  }]);
  const paidFriend = event('121212121243', { amount_cents: 11_321, party: 'Synthetic Friend' });
  await push([paidFriend]);
  const paidPlan = plan(await payment(paidFriend.reference), 'friend-out', { account_id: wallet });
  paidPlan.shared_id = paidPlan.request_id;
  paidPlan.shared_version = await sharedVersion();
  paidPlan.shared_payload = JSON.stringify({ kind: 'settlement', title: 'Paid outstanding friend',
    amount: 11_321, paid: [{ person: 'self', amount: 11_321 }], shares: [{ person: friends[0], amount: 11_321 }],
    account: wallet, category: null, event: null });
  paidPlan.postings[0].note += tag('shared-settlement', paidPlan.shared_id);
  assert.equal((await review([paidPlan]))[0].status, 'confirmed');
  assert.equal((await review([paidPlan]))[0].status, 'already_confirmed');
  assert.equal(await balance(wallet), 191_179);
  assert.equal(await categorySpend(), 35_000);

  const splitCredit = event('121212121244', { kind: 'refund', status: 'refunded', direction: 'incoming', amount_cents: 12_000 });
  await push([splitCredit]);
  const splitReturn = plan(await payment(splitCredit.reference, { direction: 'incoming', kind: 'refund' }), 'split-refund', { category_id: food });
  splitReturn.shared_id = splitReturn.request_id;
  splitReturn.shared_version = await sharedVersion();
  splitReturn.shared_payload = JSON.stringify({ ...sharePayload, kind: 'refund', title: 'Partial shared refund',
    source: split.shared_id, amount: 12_000, paid: [{ person: 'self', amount: 12_000 }],
    shares: sharePayload.shares.map(row => ({ ...row, amount: row.amount / 10 })) });
  splitReturn.postings[0].note += tag('shared-cash', splitReturn.shared_id);
  splitReturn.postings.push({ id: randomUUID(), account_id: null, category_id: food, type: 'income',
    amount_cents: 3_500, note: tag('shared-refund', splitReturn.shared_id) });
  await assert.rejects(review([{ ...splitReturn, postings: [splitReturn.postings[0], { ...splitReturn.postings[1], amount_cents: 3_501 }] }]), /personal share/i);
  assert.equal(await balance(bank), 98_000);
  await review([splitReturn]);
  assert.equal(await balance(bank), 110_000);
  assert.equal(await as(alice, tx => single(tx, 'select amount_cents::int as value from transactions where id=$1',
    [splitReturn.postings[1].id])), 3_500);

  const manualDebit = event('121212121246', { amount_cents: 2_171 });
  await push([manualDebit]);
  const originalDebit = await payment(manualDebit.reference);
  const originalPlan = plan(originalDebit, 'expense');
  await review([originalPlan]);
  const manualCredit = event('121212121247', { source: sourceB, direction: 'incoming', status: 'unknown',
    account_suffix: '1234', amount_cents: manualDebit.amount_cents });
  await push([manualCredit]);
  const creditRow = await payment(manualCredit.reference, { direction: 'incoming' });
  const correction = plan(creditRow, 'reversal', { source_payment_id: originalDebit.id, neutralize_id: originalPlan.request_id });
  correction.postings[0].note += tag('reconcile', 'UPI reversal') + tag('reversal-of', originalPlan.request_id);
  await assert.rejects(review([correction]), /available evidence/);
  await assert.rejects(review([{ ...correction, verified: true, source_payment_id: randomUUID() }]), /original debit is unavailable/i);
  assert.equal((await review([{ ...correction, verified: true }]))[0].status, 'confirmed');
  assert.equal((await review([{ ...correction, verified: true }]))[0].status, 'already_confirmed');
  assert.equal((await payment(manualDebit.reference)).payment_status, 'reversed');
  assert.equal(await balance(bank), 110_000);
  console.log('Passed PostgreSQL UPI lifecycle, atomic ingest and confirmation, owner isolation, exact split, both friend settlement directions, refunds, reversals, transfer, loan and duplicate checks.');
}
