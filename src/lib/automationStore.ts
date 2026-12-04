import type { Transaction } from '@powersync/web';
import { powerSync } from './powersync/db';
import { insertPosting, resolveRefundSource, validatePostingReferences, type Posting } from './transactions';
import { containsVerification, datedPosting, findDuplicate, nextOccurrence, paymentToken, recurrences, stableId, validDay, type Recurrence } from './automation';
import { CASH_MOVEMENT, ledgerDayStart, localDate, MAX_POSTING, readNote, writeNote } from './ledger';
import type { Database } from './powersync/schema';
import { statementDirection } from './statements/accounting';

export async function duplicateFor(tx: Pick<Transaction, 'getAll'>, posting: Posting) {
  const reference = readNote(posting.note).fields['payment-ref']?.[0];
  const candidates = await tx.getAll<Posting>(
    'SELECT * FROM transactions WHERE user_id=? AND (instr(note,?)>0 OR (account_id=? AND amount_cents=? AND abs(julianday(occurred_at)-julianday(?))<=3))',
    [posting.user_id, reference ? '[payment-ref:' + reference + ']' : '[no-reference]', posting.account_id, posting.amount_cents, posting.occurred_at]);
  const archived = await tx.getAll<{ payload: string }>('SELECT payload FROM transaction_trash WHERE user_id=?', [posting.user_id]);
  const possible = [...candidates, ...archived.flatMap(row => JSON.parse(row.payload) as Posting[])];
  const date = localDate(new Date(posting.occurred_at));
  const statementMatch = possible.find(row => row.account_id === posting.account_id && row.amount_cents === posting.amount_cents &&
    statementDirection(row.type) === statementDirection(posting.type) && localDate(new Date(row.occurred_at)) === date &&
    readNote(row.note).fields['stmt-batch']);
  if (reference && statementMatch && possible.some(row => row.account_id === posting.account_id && row.amount_cents === posting.amount_cents &&
      localDate(new Date(row.occurred_at)) === date && readNote(row.note).fields['stmt-token']?.includes(reference))) return 'reference';
  return findDuplicate(posting, possible) || (statementMatch ? 'possible' : null);
}

export async function confirmImports(postings: Posting[], accepted: Set<string>, initialize?: (tx: Transaction) => Promise<void>,
  complete?: (tx: Transaction) => Promise<void>) {
  await powerSync.writeTransaction(async tx => {
    await initialize?.(tx);
    for (const original of postings) {
      let row = original;
      if (await tx.getOptional('SELECT id FROM transactions WHERE id=? AND user_id=?', [row.id, row.user_id])) throw new Error('This payment was already recorded.');
      if (await tx.getOptional("SELECT trash.id FROM transaction_trash trash, json_each(trash.payload) leg WHERE trash.user_id=? AND json_extract(leg.value,'$.id')=? LIMIT 1", [row.user_id, row.id])) {
        throw new Error('This payment is already in Trash.');
      }
      const duplicate = await duplicateFor(tx, row);
      if (duplicate === 'reference' || (duplicate && !accepted.has(row.id))) throw new Error(duplicate === 'reference' ? 'This payment reference was already imported.' : 'Review and confirm the possible duplicate.');
      const note = readNote(row.note);
      const sourceId = note.fields.refund?.[0];
      if (sourceId) {
        if (row.type !== 'income' || row.debt_id) throw new Error('A refund must be a credit.');
        const source = await resolveRefundSource(tx, row.user_id, sourceId, row.amount_cents, row.occurred_at, row.account_id);
        row = { ...row, category_id: source.category_id };
      }
      await validatePostingReferences(tx, row);
      await insertPosting(tx, row);
    }
    await complete?.(tx);
  });
}

export async function buildPayment(owner: string, data: {
  id: string; amount: number; type: 'expense' | 'income' | 'refund'; merchant: string; note: string; ref: string;
  account: string; category: string; day: string; time: string; method: string; refundId: string;
}): Promise<Posting> {
  if (containsVerification([data.merchant, data.note, data.method].join(' '))) throw new Error('Verification details cannot be imported.');
  const fields: Record<string, string[]> = { merchant: [data.merchant.trim()], method: [data.method.trim()] };
  const reference = await paymentToken(owner, data.type, data.ref);
  if (reference) fields['payment-ref'] = [reference];
  if (data.type === 'refund') {
    if (!data.refundId) throw new Error('Choose the original expense for this refund.');
    fields.refund = [data.refundId];
  }
  return {
    id: fields['payment-ref']?.[0] ?? data.id, user_id: owner, amount_cents: data.amount,
    type: data.type === 'expense' ? 'expense' : 'income', account_id: data.account, category_id: data.category || null,
    note: writeNote(data.note || data.merchant, fields), debt_id: null, occurred_at: datedPosting(data.day, data.time), created_at: new Date().toISOString(),
  };
}

async function balanceAt(tx: Pick<Transaction, 'getOptional' | 'get'>, owner: string, account: string, day: string) {
  if (!validDay(day) || day > localDate()) throw new Error('Choose a valid statement date through today.');
  const end = new Date(+ledgerDayStart(day) + 86400000).toISOString();
  const result = await tx.getOptional<{ balance: number }>(
    `SELECT COALESCE(starting_balance_cents,0) + COALESCE((SELECT SUM(${CASH_MOVEMENT}) FROM transactions t WHERE user_id=? AND account_id=? AND julianday(occurred_at)<julianday(?)),0) AS balance FROM accounts WHERE user_id=? AND id=?`,
    [owner, account, end, owner, account]);
  if (!result) throw new Error('Choose an existing account.');
  if (!Number.isSafeInteger(result.balance)) throw new Error('The ledger balance is outside the supported range.');
  return result.balance;
}
export async function reconciliationPreview(owner: string, account: string, day: string) {
  return powerSync.readTransaction(async tx => ({
    balance: await balanceAt(tx, owner, account, day),
    candidates: await tx.getAll<Posting>(
      "SELECT * FROM transactions WHERE user_id=? AND account_id=? AND abs(julianday(occurred_at)-julianday(?))<=7 AND COALESCE(note,'') NOT LIKE '%[reconcile:%' ORDER BY occurred_at DESC LIMIT 30",
      [owner, account, datedPosting(day)]),
  }));
}
export async function postAdjustment(owner: string, input: { account: string; day: string; actual: number; expected: number; note: string }) {
  if (!Number.isSafeInteger(input.actual) || !Number.isSafeInteger(input.expected)) throw new Error('Enter a valid closing balance.');
  const id = await stableId(JSON.stringify(['reconcile', owner, input.account, input.day, input.expected, input.actual]));
  await powerSync.writeTransaction(async tx => {
    const previous = await tx.getOptional('SELECT id FROM transactions WHERE id=? AND user_id=?', [id, owner]);
    if (previous) throw new Error('This balance adjustment already exists. Review adjustment history.');
    const balance = await balanceAt(tx, owner, input.account, input.day);
    if (balance !== input.expected) throw new Error('The ledger changed. Review the balance again.');
    const delta = input.actual - balance;
    if (!delta || !input.note.trim()) throw new Error('Enter a reason and a nonzero difference.');
    const now = new Date();
    const closing = new Date(+ledgerDayStart(input.day) + 86400000 - 1);
    const posting: Posting = { id, user_id: owner, account_id: input.account, amount_cents: Math.abs(delta),
      occurred_at: (input.day === localDate(now) ? now : closing).toISOString(), created_at: now.toISOString(), type: delta > 0 ? 'income' : 'expense',
      category_id: null, debt_id: null, note: writeNote(input.note, { reconcile: [String(balance), String(input.actual)] }) };
    await validatePostingReferences(tx, posting);
    await insertPosting(tx, posting);
  });
}
export async function reverseAdjustment(owner: string, id: string) {
  const reversalId = await stableId(owner + '|reconciliation-reversal|' + id);
  await powerSync.writeTransaction(async tx => {
    if (await tx.getOptional('SELECT id FROM transactions WHERE id=? AND user_id=?', [reversalId, owner])) return;
    const source = await tx.getOptional<Posting>(
      "SELECT * FROM transactions WHERE id=? AND user_id=? AND note LIKE '%[reconcile:%' AND note NOT LIKE '%[reversal-of:%'", [id, owner]);
    if (!source) throw new Error('This adjustment is unavailable.');
    const posting: Posting = { ...source, id: reversalId, type: source.type === 'income' ? 'expense' : 'income', occurred_at: new Date().toISOString(),
      created_at: new Date().toISOString(), note: writeNote('Reversal · ' + readNote(source.note).text, { reconcile: ['reversal'], 'reversal-of': [id] }) };
    await validatePostingReferences(tx, posting);
    await insertPosting(tx, posting);
  });
}

export type Subscription = Database['subscriptions'];
type SubscriptionReader = Pick<Transaction, 'getAll' | 'getOptional'>;

function subscriptionOccurrence(subId: string, due: string) {
  return '[subscription:' + subId + '/' + due + ']';
}

async function recordedOccurrence(tx: SubscriptionReader, owner: string, subId: string, due: string) {
  return tx.getOptional<{ id: string }>(
    "SELECT id FROM transactions WHERE user_id=? AND type='expense' AND instr(note,?)>0 LIMIT 1",
    [owner, subscriptionOccurrence(subId, due)]);
}

export async function subscriptionPaymentCandidates(tx: SubscriptionReader, owner: string, sub: Subscription, paidDay: string) {
  if (!validDay(paidDay) || !sub.account_id || !sub.amount_cents) return [];
  const rows = await tx.getAll<Posting>(
    `SELECT * FROM transactions t WHERE user_id=? AND account_id=? AND amount_cents=? AND type='expense' AND debt_id IS NULL
     AND abs(julianday(occurred_at)-julianday(?))<=2
     AND NOT EXISTS (SELECT 1 FROM transactions r WHERE r.user_id=t.user_id AND r.type='income' AND instr(r.note,'[refund:' || t.id || ']')>0)
     ORDER BY julianday(occurred_at) DESC, id`,
    [owner, sub.account_id, sub.amount_cents, datedPosting(paidDay)]);
  return rows.filter(row => !['reconcile','split','payment-split','write-off','subscription','shared-cash','shared-settlement'].some(key => readNote(row.note).fields[key]));
}

export async function saveSubscription(owner: string, input: {
  id: string; name: string; cents: number; account: string; category: string; recurrence: Recurrence; day: string; expected?: Subscription;
}) {
  if (!input.name.trim() || !validDay(input.day) || !recurrences.includes(input.recurrence) ||
      !Number.isSafeInteger(input.cents) || input.cents <= 0 || input.cents > MAX_POSTING) throw new Error('Check the subscription details.');
  await powerSync.writeTransaction(async tx => {
    const old = await tx.getOptional<Subscription>('SELECT * FROM subscriptions WHERE id=? AND user_id=?', [input.id, owner]);
    if (old?.ended_at) throw new Error('This subscription has ended.');
    if (input.expected && (!old || ['name','amount_cents','account_id','category_id','recurrence_interval','next_due_date','anchor_date','is_active']
      .some(key => old[key as keyof Subscription] !== input.expected![key as keyof Subscription]))) {
      throw new Error('The subscription changed. Reopen Edit to review the current details.');
    }
    if (!await tx.getOptional('SELECT id FROM accounts WHERE id=? AND user_id=?', [input.account, owner]) ||
        input.category && !await tx.getOptional('SELECT id FROM categories WHERE id=? AND user_id=?', [input.category, owner])) {
      throw new Error('Choose an available account and category.');
    }
    if (old && await recordedOccurrence(tx, owner, old.id, input.day)) throw new Error('This due date already has a payment. Choose another date.');
    const preserveAnchor = old && old.next_due_date === input.day && old.recurrence_interval === input.recurrence;
    const anchor = preserveAnchor && old.anchor_date && validDay(old.anchor_date) ? old.anchor_date : input.day;
    const values = [input.name.trim(), input.cents, input.account, input.category || null, input.recurrence, input.day, anchor];
    if (old) await tx.execute('UPDATE subscriptions SET name=?,amount_cents=?,account_id=?,category_id=?,recurrence_interval=?,next_due_date=?,anchor_date=? WHERE id=? AND user_id=?', [...values, input.id, owner]);
    else await tx.execute('INSERT INTO subscriptions (name,amount_cents,account_id,category_id,recurrence_interval,next_due_date,anchor_date,id,user_id,is_active,created_at) VALUES (?,?,?,?,?,?,?,?,?,1,?)', [...values, input.id, owner, new Date().toISOString()]);
  });
}
export async function subscriptionStatus(owner: string, id: string, action: 'pause' | 'resume' | 'end') {
  await powerSync.execute('UPDATE subscriptions SET is_active=?, ended_at=? WHERE user_id=? AND id=? AND ended_at IS NULL',
    [action === 'resume' ? 1 : 0, action === 'end' ? new Date().toISOString() : null, owner, id]);
}
export async function paySubscription(owner: string, expected: Subscription, paidDay: string, choice: { existingId?: string; separate?: boolean } = {}) {
  const due = expected.next_due_date;
  if (!due || !validDay(due) || !validDay(paidDay) || paidDay > localDate()) throw new Error('Enter a valid payment date through today.');
  const id = await stableId(owner + '|subscription|' + expected.id + '|' + due);
  return powerSync.writeTransaction(async tx => {
    if (await tx.getOptional('SELECT id FROM transactions WHERE id=? AND user_id=?', [id, owner]) ||
        await recordedOccurrence(tx, owner, expected.id, due)) return false;
    const sub = await tx.getOptional<Subscription>('SELECT * FROM subscriptions WHERE id=? AND user_id=?', [expected.id, owner]);
    if (!sub || !sub.is_active || sub.ended_at || sub.next_due_date !== expected.next_due_date || sub.amount_cents !== expected.amount_cents ||
        sub.account_id !== expected.account_id || sub.category_id !== expected.category_id || sub.recurrence_interval !== expected.recurrence_interval ||
        !sub.amount_cents || !recurrences.includes(sub.recurrence_interval as Recurrence)) throw new Error('The subscription changed. Review it before recording payment.');
    const candidates = await subscriptionPaymentCandidates(tx, owner, sub, paidDay);
    const existing = candidates.find(row => row.id === choice.existingId);
    const occurrence = sub.id + '/' + due;
    if (choice.existingId && !existing) throw new Error('The selected ledger entry changed. Review the payment again.');
    if (!existing && candidates.length && !choice.separate) throw new Error('Review the existing payments before creating a separate expense.');
    if (existing) {
      const { text, fields } = readNote(existing.note);
      if (fields['stmt-batch']) fields['stmt-edited'] = ['true'];
      await tx.execute('UPDATE transactions SET note=? WHERE id=? AND user_id=?',
        [writeNote(text || sub.name || 'Subscription', { ...fields, merchant: fields.merchant ?? [sub.name ?? ''], subscription: [occurrence] }), existing.id, owner]);
    } else {
      const posting: Posting = { id, user_id: owner, amount_cents: sub.amount_cents, type: 'expense', occurred_at: datedPosting(paidDay),
        created_at: new Date().toISOString(), account_id: sub.account_id, category_id: sub.category_id, debt_id: null,
        note: writeNote('Subscription: ' + sub.name, { merchant: [sub.name ?? ''], subscription: [occurrence] }) };
      await validatePostingReferences(tx, posting);
      await insertPosting(tx, posting);
    }
    const anchor = sub.anchor_date && validDay(sub.anchor_date) ? sub.anchor_date : due;
    const interval = sub.recurrence_interval as Recurrence;
    let next = nextOccurrence(due, interval, anchor);
    while (await recordedOccurrence(tx, owner, sub.id, next)) next = nextOccurrence(next, interval, anchor);
    await tx.execute('UPDATE subscriptions SET next_due_date=?, anchor_date=? WHERE id=? AND user_id=?',
      [next, anchor, sub.id, owner]);
    return true;
  });
}
