import type { Transaction } from '@powersync/web';
import type { QueryClient } from '@tanstack/react-query';
import type { Database } from './powersync/schema';
import { powerSync } from './powersync/db';
import { isTransfer, localDate, MAX_POSTING, readNote, writeNote } from './ledger';
import { memberAmount, SELF, type SharedEntry } from './sharedMath';
import type { outstandingByBill } from './splitObligations';

export type Posting = Database['transactions'] & { user_id: string; type: string; amount_cents: number; occurred_at: string };
export type HistoryRow = Posting & {
  category_name?: string;
  category_icon?: string;
  account_name?: string;
  friend?: string;
  has_refund?: number;
  personal_spend?: number;
  personal_income?: number;
  debt_source?: string;
};

export const postingSelect = `SELECT t.*, c.name AS category_name, c.icon AS category_icon,
  a.name AS account_name, d.borrower_name AS friend,
  (SELECT source.id FROM transactions source WHERE d.id IS NOT NULL AND source.user_id=t.user_id AND source.debt_id=d.id
    ORDER BY CASE WHEN instr(source.note,'[friend-paid:')>0 THEN 0 ELSE 1 END,
      julianday(source.occurred_at),julianday(source.created_at),source.id LIMIT 1) AS debt_source,
  EXISTS (SELECT 1 FROM transactions refund WHERE refund.user_id=t.user_id AND refund.type='income'
    AND instr(refund.note,'[refund:' || t.id || ']') > 0) AS has_refund
  FROM transactions t LEFT JOIN categories c ON c.id = t.category_id AND c.user_id=t.user_id
  LEFT JOIN accounts a ON a.id = t.account_id AND a.user_id=t.user_id LEFT JOIN debts d ON d.id = t.debt_id AND d.user_id=t.user_id`;

export async function insertPosting(tx: Transaction, posting: Posting) {
  await tx.execute(
    'INSERT INTO transactions (id,user_id,amount_cents,type,occurred_at,account_id,category_id,debt_id,note,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [posting.id, posting.user_id, posting.amount_cents, posting.type, posting.occurred_at, posting.account_id, posting.category_id, posting.debt_id, posting.note, posting.created_at],
  );
}

export async function validatePostingReferences(tx: Transaction, posting: Posting, visibleAccount = false) {
  if (!Number.isSafeInteger(posting.amount_cents) || posting.amount_cents <= 0 || posting.amount_cents > MAX_POSTING) {
    throw new Error('Enter a valid positive amount.');
  }
  if (!await tx.getOptional(`SELECT id FROM accounts WHERE id = ? AND user_id = ? ${visibleAccount ? 'AND COALESCE(is_hidden,0) = 0' : ''}`,
    [posting.account_id, posting.user_id])) throw new Error('Choose an available payment account.');
  if (posting.category_id && !await tx.getOptional('SELECT id FROM categories WHERE id = ? AND user_id = ?', [posting.category_id, posting.user_id])) {
    throw new Error('Choose an available category.');
  }
}

export function refreshLedger(client: QueryClient) {
  return Promise.all(['transactions', 'metrics', 'analytics', 'debts', 'trash', 'subscriptions', 'reconciliation', 'planning', 'receipts'].map(key =>
    client.invalidateQueries({ queryKey: [key] })));
}

export async function savePosting(posting: Posting, visibleAccount = false) {
  await powerSync.writeTransaction(async tx => {
    const previous = await tx.getOptional<Posting>('SELECT * FROM transactions WHERE id = ?', [posting.id]);
    if (previous) {
      if (previous.user_id === posting.user_id && previous.type === posting.type && previous.amount_cents === posting.amount_cents &&
          previous.account_id === posting.account_id && previous.category_id === posting.category_id && previous.note === posting.note && !previous.debt_id) return;
      throw new Error('This draft was already saved. Open History to view it.');
    }
    await validatePostingReferences(tx, posting, visibleAccount);
    await insertPosting(tx, posting);
  });
}

export function groupKey(row: HistoryRow) {
  const { fields } = readNote(row.note);
  if (fields['shared-settlement']?.[0]) return 'planning-settlement:' + fields['shared-settlement'][0];
  const shared = fields['shared-personal']?.[0] ?? fields['shared-refund']?.[0] ?? fields['shared-cash']?.[0];
  if (shared) return 'planning:' + shared;
  const transfer = isTransfer(row.type) ? fields.transfer?.[0] ?? row.debt_id : null;
  if (transfer) return 'transfer:' + transfer;
  if (fields.split?.[0]) return 'shared:' + fields.split[0];
  const split = fields['payment-split']?.[0] ?? (row.type === 'expense' && !row.friend ? row.debt_id : null);
  return split ? 'payment:' + split : 'row:' + row.id;
}

export function groupPostings(rows: HistoryRow[], shared = new Map<string, SharedEntry>(), outstanding?: ReturnType<typeof outstandingByBill>) {
  const groups = new Map<string, HistoryRow[]>();
  for (const row of rows) {
    const key = groupKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  return [...groups].map(([id, legs]) => {
    const transfer = legs.some(row => isTransfer(row.type));
    const planned = id.startsWith('planning:');
    const entry = shared.get(id.split(':')[1]);
    const personal = planned ? legs.find(row => {
      const note = readNote(row.note).fields;
      return note['shared-personal'] || note['shared-refund'];
    }) : undefined;
    const representative = personal ?? legs.find(row => transfer ? row.type === 'transfer_out' : !row.debt_id) ?? legs[0];
    const fields = readNote(representative.note).fields;
    const statementKind = fields['stmt-kind']?.[0];
    const statementTitle = statementKind && ({
      unresolved: 'Unresolved', 'shared-expense': 'Shared expense', reimbursement: 'Reimbursement', reversal: 'Reversal',
      savings: 'Savings movement', investment: 'Investment movement', lent: 'Money lent', borrowed: 'Money borrowed',
      'loan-repayment': 'Loan repayment', verification: 'Verification', gift: 'Gift',
    } as Record<string, string>)[statementKind];
    const type = statementTitle || (transfer ? 'Transfer' : fields.refund || fields['shared-refund'] || (planned && representative.type === 'income') ? 'Refund'
      : id.startsWith('planning-settlement:') ? 'Settlement'
      : planned ? 'Shared expense'
      : fields.reconcile ? 'Adjustment'
      : fields['write-off'] ? 'Write-off'
      : fields['payable-repayment'] ? 'Settlement'
      : fields['friend-paid'] ? 'Shared expense'
      : id.startsWith('shared:') ? 'Shared expense'
      : representative.debt_id && representative.friend ? (representative.debt_source && representative.debt_source !== representative.id ? 'Settlement' : 'Loan')
      : representative.type === 'income' ? 'Income' : 'Expense');
    const amount = entry?.amount ?? (transfer || planned ? representative.amount_cents : legs.reduce((sum, row) => sum + row.amount_cents, 0));
    const complete = transfer ? legs.length === 2 : id.startsWith('payment:') ? legs.length > 1 : true;
    const editable = complete && !id.startsWith('planning') && !legs.some(row => {
      const metadata = readNote(row.note).fields;
      return row.friend || row.has_refund || metadata.refund || metadata['write-off'] || metadata.reconcile || metadata.subscription || metadata['saving-transfer'] || metadata['stmt-batch'];
    });
    const split = type === 'Shared expense';
    const personalShare = split ? entry ? memberAmount(entry.shares, SELF) : legs.filter(row => !row.debt_id || fields['friend-paid'])
      .reduce((sum, row) => sum + row.amount_cents, 0) : undefined;
    const badges = [
      split ? 'Split' : ['Transfer', 'Loan', 'Settlement'].includes(type) ? type : '',
      legs.some(row => readNote(row.note).fields['sms-import']) ? 'SMS' : '',
      fields.subscription ? 'Recurring' : '',
    ].filter(Boolean);
    return { id, legs, representative, amount, type, editable, badges, personalShare,
      outstanding: planned ? outstanding?.get(id.slice('planning:'.length)) : undefined,
      title: (fields['stmt-batch'] && fields['stmt-name']?.[0]) || readNote(representative.note).text || type };
  });
}

export type LogicalPosting = ReturnType<typeof groupPostings>[number];

export function postingTitle(group: LogicalPosting) {
  if (!/^expense$/i.test(group.title)) return group.title;
  const row = group.representative;
  return readNote(row.note).fields.merchant?.[0]?.trim() || row.category_name || group.title;
}

export function withSmsBadge(group: LogicalPosting, postingIds?: ReadonlySet<string>) {
  if (!postingIds || group.badges.includes('SMS') || !group.legs.some(row => postingIds.has(row.id))) return group;
  return { ...group, badges: [...group.badges, 'SMS'] };
}

export async function recordFriendPaid(owner: string, input: { id: string; name: string; amount: number; categoryId: string; note: string }) {
  if (!input.name.trim() || !Number.isSafeInteger(input.amount) || input.amount <= 0 || input.amount > MAX_POSTING) throw new Error('Enter a friend and a positive amount.');
  await powerSync.writeTransaction(async tx => {
    if (await tx.getOptional('SELECT id FROM transactions WHERE id=? AND user_id=?', [input.id, owner])) return;
    if (!await tx.getOptional('SELECT id FROM categories WHERE id=? AND user_id=?', [input.categoryId, owner])) throw new Error('Choose a category.');
    const debt = crypto.randomUUID();
    const now = new Date().toISOString();
    await tx.execute('INSERT INTO debts (id,user_id,borrower_name,original_amount_cents,balance_remaining_cents,created_at) VALUES (?,?,?,?,?,?)',
      [debt, owner, input.name.trim(), input.amount, -input.amount, now]);
    await insertPosting(tx, { id: input.id, user_id: owner, amount_cents: input.amount, type: 'expense', account_id: null,
      category_id: input.categoryId, debt_id: debt, note: writeNote(input.note.trim() || 'Friend paid my share', { 'friend-paid': [debt] }),
      created_at: now, occurred_at: now });
  });
}

export async function repayFriend(owner: string, input: { id: string; debtId: string; accountId: string; amount: number }) {
  await powerSync.writeTransaction(async tx => {
    if (await tx.getOptional('SELECT id FROM transactions WHERE id=? AND user_id=?', [input.id, owner])) return;
    const debt = await tx.getOptional<{ balance_remaining_cents: number }>(
      'SELECT balance_remaining_cents FROM debts WHERE id=? AND user_id=? AND balance_remaining_cents<0 AND settled_at IS NULL',
      [input.debtId, owner]);
    if (!debt || input.amount > -debt.balance_remaining_cents) throw new Error('Repayment exceeds the amount owed.');
    const now = new Date().toISOString();
    const posting: Posting = { id: input.id, user_id: owner, amount_cents: input.amount, type: 'expense', account_id: input.accountId,
      category_id: null, debt_id: input.debtId, note: writeNote('Repayment to friend', { 'payable-repayment': [input.debtId] }),
      created_at: now, occurred_at: now };
    await validatePostingReferences(tx, posting, true);
    await insertPosting(tx, posting);
    const remaining = debt.balance_remaining_cents + input.amount;
    await tx.execute('UPDATE debts SET balance_remaining_cents=?, settled_at=? WHERE id=? AND user_id=?',
      [remaining, remaining === 0 ? now : null, input.debtId, owner]);
  });
}

export function isRefundablePosting(row: Posting) {
  return row.type === 'expense' && !!row.account_id && !row.debt_id &&
    !['reconcile', 'split', 'payment-split', 'write-off', 'payable-repayment', 'shared-cash'].some(key => readNote(row.note).fields[key]);
}

export async function resolveRefundSource(tx: Transaction, owner: string, sourceId: string, amount: number, occurredAt: string, accountId?: string | null) {
  const source = await tx.getOptional<Posting>('SELECT * FROM transactions WHERE id=? AND user_id=?', [sourceId, owner]);
  if (!source || !isRefundablePosting(source) || (accountId !== undefined && source.account_id !== accountId)) {
    throw new Error('Choose an eligible original expense on the same account.');
  }
  if (localDate(new Date(occurredAt)) < localDate(new Date(source.occurred_at))) throw new Error('The refund date is before the original expense.');
  const existing = await tx.get<{ total: number }>(
    "SELECT COALESCE(SUM(amount_cents),0) AS total FROM transactions WHERE user_id=? AND type='income' AND instr(note,?)>0",
    [owner, '[refund:' + sourceId + ']']);
  if (amount > source.amount_cents - existing.total) throw new Error('Refund exceeds the remaining refundable amount.');
  return source;
}

export async function recordRefund(owner: string, sourceId: string, amount: number) {
  await powerSync.writeTransaction(async tx => {
    const now = new Date().toISOString();
    const source = await resolveRefundSource(tx, owner, sourceId, amount, now);
    const refund: Posting = { ...source, id: crypto.randomUUID(), amount_cents: amount, type: 'income',
      note: writeNote('Refund · ' + (readNote(source.note).text || 'Expense'), { refund: [sourceId] }), occurred_at: now, created_at: now };
    await validatePostingReferences(tx, refund);
    await insertPosting(tx, refund);
  });
}

async function selectedGroups(tx: Transaction, owner: string, ids: string[]) {
  const rows = await tx.getAll<HistoryRow>(postingSelect + ' WHERE t.user_id = ?', [owner]);
  const groups = groupPostings(rows).filter(group => ids.includes(group.id));
  if (groups.length !== new Set(ids).size || groups.some(group => !group.editable)) {
    throw new Error('One of these records is linked to a debt, refund or incomplete transfer, or has changed.');
  }
  return groups;
}

export async function moveToTrash(owner: string, ids: string[]) {
  const batch = crypto.randomUUID();
  await powerSync.writeTransaction(async tx => {
    const groups = await selectedGroups(tx, owner, ids);
    const deletedAt = new Date().toISOString();
    for (const group of groups) {
      for (const row of group.legs) {
        await assertPostingCanDetach(tx, owner, row.id);
      }
      await tx.execute('INSERT INTO transaction_trash (id,user_id,batch,deleted_at,payload) VALUES (?,?,?,?,?)',
        [crypto.randomUUID(), owner, batch, deletedAt, JSON.stringify(group.legs)]);
      for (const row of group.legs) {
        await tx.execute('DELETE FROM transactions WHERE id = ? AND user_id = ?', [row.id, owner]);
      }
    }
  });
  return batch;
}

export async function assertPostingCanDetach(tx: Transaction, owner: string, id: string) {
  if (await tx.getOptional('SELECT id FROM event_links WHERE user_id=? AND transaction_id=?', [owner, id])) {
    throw new Error('Unlink the expense from its event before removing this posting.');
  }
  if (await tx.getOptional('SELECT id FROM receipts WHERE user_id=? AND transaction_id=? AND (removed=0 OR uploaded<>0)', [owner, id])) {
    throw new Error('Remove the receipt and finish private cleanup before removing this posting.');
  }
}

export async function restoreTrash(owner: string, identifier: string, byBatch = false) {
  await powerSync.writeTransaction(async tx => {
    const rows = await tx.getAll<{ id: string; payload: string }>(
      `SELECT id,payload FROM transaction_trash WHERE user_id = ? AND ${byBatch ? 'batch' : 'id'} = ?`, [owner, identifier]);
    if (!rows.length) throw new Error('This transaction is no longer in Trash.');
    const payloads = rows.map(row => ({ ...row, postings: JSON.parse(row.payload) as Posting[] }));
    // A whole statement can contain both the original expense and credits linked to it.
    payloads.sort((a, b) => Number(a.postings.some(row => readNote(row.note).fields['stmt-batch'] && readNote(row.note).fields.refund)) -
      Number(b.postings.some(row => readNote(row.note).fields['stmt-batch'] && readNote(row.note).fields.refund)));
    for (const row of payloads) {
      for (const posting of row.postings) {
        if (posting.user_id !== owner) throw new Error('This record belongs to a different workspace.');
        await validatePostingReferences(tx, posting);
        await insertPosting(tx, posting);
      }
      await tx.execute('DELETE FROM transaction_trash WHERE id = ? AND user_id = ?', [row.id, owner]);
    }
  });
}

export async function bulkEdit(owner: string, ids: string[], categoryId: string, tag: string) {
  await powerSync.writeTransaction(async tx => {
    if (categoryId && !await tx.getOptional('SELECT id FROM categories WHERE id = ? AND user_id = ?', [categoryId, owner])) {
      throw new Error('Choose an available category.');
    }
    for (const group of await selectedGroups(tx, owner, ids)) {
      if (group.type === 'Transfer' && categoryId) throw new Error('Transfers do not have spending categories.');
      for (const row of group.legs) {
        const { text, fields } = readNote(row.note);
        if (tag) fields.tag = [...new Set([...(fields.tag ?? []), tag])];
        await tx.execute('UPDATE transactions SET category_id = ?, note = ? WHERE id = ? AND user_id = ?',
          [categoryId || row.category_id, writeNote(text, fields), row.id, owner]);
      }
    }
  });
}
