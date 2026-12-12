import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { allocateEqual, budgetStatus, currentMonth, enterAmount, localDate, parseMinorUnits, PERSONAL_INCOME, PERSONAL_SPEND, readNote, SIGNED_SPEND, weightedBudgetAmount, writeNote } from './ledger';
import { csvCell, decryptBackup, encryptBackup, makePin, pinHash } from './privateFiles';
import { createBackup, ledgerCsv, previewRestore, restoreBackup, validateBackup } from './backup';
import { groupPostings, insertPosting, moveToTrash, postingSelect, recordFriendPaid, recordRefund, repayFriend, restoreTrash, savePosting, type HistoryRow, type Posting } from './transactions';
import { homeWidgets, preferenceDefaults, useOwnerStore } from './ownerPreferences';
import { annualEquivalent, findDuplicate, nextOccurrence, normalizeMerchant, parseCsvAmount, parseCsvDate, parseMessage, validDay } from './automation';
import { buildPayment, confirmImports, duplicateFor, paySubscription, postAdjustment, reconciliationPreview, reverseAdjustment, saveSubscription, subscriptionStatus, type Subscription } from './automationStore';
import { parseReceiptText } from './ocr/receiptScanner';
import { getRangeWindow } from './analyticsRange';
import { phaseThreeFields } from './phaseThreeSchema';
import { calculateShares, SELF } from './sharedMath';
import { adjustSavings, assignBillEvent, eventDetail, friendLedger, linkExistingExpense, linkLegacyDebt, refundShared, reverseSettlement, saveEvent, saveFriend, saveGoal, saveSharedBill, settleShared, undoSavings } from './planning/store';
import { insertReceipt, localReceipt, receiptsFor, removeReceipt } from './planning/receipts';
import { mergeFriends, removeAllocatedSettlement, saveSettlement, saveSplit } from './planning/splits';
import { calendarMonth, dailyLedgerTotals } from './planning/calendar';
import { categoryChanges, monthEstimate, readReport, recurringSummary, reportCsv, reportPeriods } from './reporting';
import { authorizeWorkspaceIn, workspaceAccessMode } from './powersync/workspaceAccess';
import { commitStatementBatch, inspectStatementDuplicates, loadStatementLedger, readStatementPosting, renameStatementPosting, undoStatementBatch,
  updateStatementPosting, type StatementDraft } from './statements/ledger';

const mock = vi.hoisted(() => ({ db: {} }));
vi.mock('./powersync/db', () => ({ powerSync: mock.db }));
const owner = 'mock-owner';
const now = '2026-11-30T12:30:00.000Z';
let db: DatabaseSync;
const sql = (statement: string, values: SQLInputValue[] = []) => db.prepare(statement).all(...values);
const execute = async (statement: string, values: SQLInputValue[] = []) => db.prepare(statement).run(...values);
const tx = {
  execute,
  getOptional: async (statement: string, values: SQLInputValue[] = []) => db.prepare(statement).get(...values) ?? null,
  get: async (statement: string, values: SQLInputValue[] = []) => db.prepare(statement).get(...values),
  getAll: async <T>(statement: string, values: SQLInputValue[] = []): Promise<T[]> => sql(statement, values) as T[],
};

beforeEach(() => {
  useOwnerStore.getState().setOwner(owner);
  db?.close();
  db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE transactions (id TEXT PRIMARY KEY, user_id TEXT, amount_cents INTEGER, type TEXT, occurred_at TEXT, account_id TEXT, category_id TEXT, debt_id TEXT, note TEXT, created_at TEXT);
    CREATE TABLE accounts (id TEXT PRIMARY KEY, user_id TEXT, name TEXT, starting_balance_cents INTEGER, is_hidden INTEGER, created_at TEXT);
    CREATE TABLE categories (id TEXT PRIMARY KEY, user_id TEXT, name TEXT, icon TEXT, is_default_uncategorized INTEGER, created_at TEXT);
    CREATE TABLE debts (id TEXT PRIMARY KEY, user_id TEXT, borrower_name TEXT, original_amount_cents INTEGER, balance_remaining_cents INTEGER, created_at TEXT, settled_at TEXT);
    CREATE TABLE transaction_trash (id TEXT PRIMARY KEY, user_id TEXT, batch TEXT, deleted_at TEXT, payload TEXT);
    CREATE TABLE budgets (id TEXT PRIMARY KEY, user_id TEXT, name TEXT, target_amount_cents INTEGER, is_primary INTEGER, created_at TEXT);
    CREATE TABLE budget_categories (id TEXT PRIMARY KEY, budget_id TEXT, category_id TEXT, modifier REAL);
    CREATE TABLE subscriptions (id TEXT PRIMARY KEY, user_id TEXT, name TEXT, amount_cents INTEGER, account_id TEXT, category_id TEXT, recurrence_interval TEXT, next_due_date TEXT, anchor_date TEXT, ended_at TEXT, is_active INTEGER, created_at TEXT);
    CREATE TABLE user_settings (id TEXT PRIMARY KEY, user_id TEXT);
    CREATE TABLE receipt_presets (id TEXT PRIMARY KEY, user_id TEXT);
    CREATE TABLE workspace_owner (id TEXT PRIMARY KEY, user_id TEXT);
    INSERT INTO accounts (id,user_id,name,starting_balance_cents,is_hidden) VALUES
      ('a','mock-owner','Account A',500000,0), ('b','mock-owner','Account B',200000,0), ('hidden','mock-owner','Hidden',50000,1), ('other','other-owner','Other',7000,0);
    INSERT INTO categories (id,user_id,name,icon,is_default_uncategorized) VALUES ('food','mock-owner','Food','Utensils',0);
  `);
  for (const [table, fields] of Object.entries(phaseThreeFields)) {
    const columns = Object.entries(fields).map(([name, type]) => `${name} ${type}`);
    db.exec(`CREATE TABLE ${table} (id TEXT PRIMARY KEY,${columns.join(',')})`);
  }
  Object.assign(mock.db, {
    ...tx,
    readTransaction: async (operation: (value: typeof tx) => Promise<unknown>) => operation(tx),
    writeTransaction: async (operation: (value: typeof tx) => Promise<unknown>) => {
      db.exec('BEGIN');
      try { const result = await operation(tx); db.exec('COMMIT'); return result; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  });
});

describe('Statement import and accounting', () => {
  const draft = (sourceRow: number, amountCents: number, classification: StatementDraft['classification'], overrides: Partial<StatementDraft['row']> = {}): StatementDraft => ({
    row: { sourceRow, date: '2024-03-31', amountCents, direction: 'debit', description: 'Tickets', merchant: 'Sample Theatre',
      method: 'UPI', ...overrides },
    classification,
  });
  const commit = (drafts: StatementDraft[], accountId = 'a') => commitStatementBatch({ ownerId: owner, accountId, drafts });

  it('renames an imported expense without changing its exact duplicate or linked credit', async () => {
    const name = 'Sample Theatre ' + 'Full Merchant Name '.repeat(15).trim();
    const expense = draft(101, 24_000, 'expense', { displayMerchant: name, merchantId: 'synthetic-theatre@okaxis' });
    const credit = draft(102, 12_000, 'reimbursement', { direction: 'credit' });
    credit.link = { sourceRow: 101 };
    await commit([expense, credit]);
    const records = await loadStatementLedger(owner);
    const original = records.find(row => row.type === 'expense')!;
    const linked = records.find(row => row.type === 'income')!;
    const metadata = readStatementPosting(original);
    expect(metadata).toMatchObject({ displayName: name, partyKey: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(original.note).not.toContain('synthetic-theatre@okaxis');

    await renameStatementPosting(owner, original.id, 'Edited ' + name + ' [refund:injection]');
    const updated = (await loadStatementLedger(owner)).find(row => row.id === original.id)!;
    expect(readStatementPosting(updated)).toMatchObject({ ...metadata, displayName: 'Edited ' + name + ' refund:injection' });
    expect({ ...updated, note: original.note }).toEqual(original);
    expect(readNote(updated.note).fields.refund).toBeUndefined();
    expect(readStatementPosting(linked)?.link).toBe(updated.id);
    expect(await commit([expense, credit])).toMatchObject({ imported: 0, skipped: 2 });
    await expect(renameStatementPosting('different-owner', original.id, name)).rejects.toThrow(/verified ledger/);
  });

  it('preserves a cross-month reimbursement, cash flows and same-day identical genuine payments', async () => {
    const source = draft(1, 145470, 'shared-expense', { reference: 'RRN000000013', description: 'Tickets 9812345678 [refund:forged] theatre@bank' });
    source.categoryId = 'food';
    const credit = draft(2, 48490, 'reimbursement', { date: '2024-04-01', direction: 'credit', description: 'Movie share' });
    const deposit = draft(3, 5_000_000, 'investment');
    const unknown = draft(4, 42_000, 'unresolved', { direction: 'credit' });
    const repeats = [draft(5, 250, 'expense'), draft(6, 250, 'expense')];
    const batch = await commit([source, deposit, unknown, ...repeats]);
    expect(batch.imported).toBe(5);
    expect(await commit([source, deposit, unknown, ...repeats])).toMatchObject({ imported: 0, skipped: 5 });
    const original = (await loadStatementLedger(owner)).find(row => row.amount_cents === 145470)!;
    expect(original.note).not.toMatch(/RRN000000013|9812345678|theatre@bank|\[refund:/);
    expect((await loadStatementLedger(owner)).filter(row => row.amount_cents === 250)).toHaveLength(2);
    credit.link = { id: original.id };
    const settlement = await commit([credit], 'b');
    const march = (await readReport(tx, owner, { start: '2024-03-01', end: '2024-03-31' })).current;
    const april = (await readReport(tx, owner, { start: '2024-04-01', end: '2024-04-30' })).current;
    expect(march.totals).toMatchObject({ spend: 145970, income: 0, transferIn: 42000, transferOut: 5000000 });
    expect(march.breakdown).toMatchObject({ savingsAndInvestmentsOut: 5000000, unresolvedIn: 42000 });
    expect(april.totals).toMatchObject({ spend: -48490, income: 0, cashIn: 48490 });
    expect(april.categories).toContainEqual({ id: 'food', name: 'Food', total: -48490 });
    await expect(undoStatementBatch(owner, batch.batchId)).rejects.toThrow(/linked credits/);
    const tooMuch = draft(7, 100_000, 'reimbursement', { date: '2024-04-01', direction: 'credit' });
    tooMuch.link = credit.link;
    await expect(commit([tooMuch, draft(8, 1234, 'expense')])).rejects.toThrow(/exceeds/);
    expect(await loadStatementLedger(owner)).toHaveLength(6);
    const backup = await createBackup(owner, preferenceDefaults, 'INR', '', null);
    expect(backup.tables.transactions.find(row => row.id === original.id)?.amount_cents).toBe(145470);
    await undoStatementBatch(owner, settlement.batchId);
    await undoStatementBatch(owner, batch.batchId);
    expect(await loadStatementLedger(owner)).toHaveLength(0);
    await restoreTrash(owner, batch.batchId, true);
    await restoreTrash(owner, settlement.batchId, true);
    expect(await loadStatementLedger(owner)).toHaveLength(6);
  });

  it('keeps possible matches explicit and rejects cross-owner IDs, hidden accounts and invalid drafts without a partial import', async () => {
    const first = draft(1, 500, 'expense');
    const second = draft(2, 100, 'unresolved');
    await savePosting(posting('manual', 500, { occurred_at: '2024-03-31T12:00:00.000Z' }));
    expect((await inspectStatementDuplicates([first.row], await loadStatementLedger(owner), 'a', owner))[0].status).toBe('possible');
    await expect(commit([first, second])).resolves.toMatchObject({ imported: 1, skipped: 1 });
    await expect(commit([{ ...first, allowPossibleDuplicate: true }, second])).resolves.toMatchObject({ imported: 1, skipped: 1 });
    await expect(commitStatementBatch({ ownerId: 'other-owner', accountId: 'other', drafts: [first] })).rejects.toThrow(/verified ledger/);
    await expect(commit([first], 'hidden')).rejects.toThrow(/available payment account/);
    await expect(commit([draft(3, 1000, 'expense'), draft(4, 9000, 'income')])).rejects.toThrow(/payment direction/);
    const unresolved = (await loadStatementLedger(owner)).find(row => readStatementPosting(row)?.classification === 'unresolved')!;
    const batch = readStatementPosting(unresolved)!.batchId;
    await expect(updateStatementPosting(owner, unresolved.id, { classification: 'expense', categoryId: 'other' })).rejects.toThrow(/available category/);
    await updateStatementPosting(owner, unresolved.id, { classification: 'expense', categoryId: 'food' });
    await expect(undoStatementBatch(owner, batch)).rejects.toThrow(/edited entries/);
  });
});

describe('Phase 2 payment parsing and imports', () => {
  it('ignores safety boilerplate and balances without accepting failed or truncated amounts', () => {
    expect(parseMessage('Credit card XX1234 debited Rs.23.45 to Corner Shop on 12 September 2025. RRN ABC-123456. Balance is Rs.9,999. Never share your OTP.'))
      .toMatchObject({ amount: 2345, type: 'expense', account: '1234', day: '2025-09-12', ref: 'ABC-123456' });
    expect(parseMessage('Rs.50 not debited from A/c XX1234. Balance is Rs.1000')).toMatchObject({ kind: 'incomplete' });
    expect(parseMessage('Rs.12.0.1 debited. Balance is INR 999')).toMatchObject({ kind: 'incomplete' });
    expect(parseMessage('Rs.1 200 debited. Balance is INR 999')).toMatchObject({ kind: 'incomplete' });
    expect(parseMessage('Debited 150.05 INR to Cafe on 21/07/25')).toMatchObject({ amount: 15005, type: 'expense' });
    expect(parseMessage('Do not share OTP 456789. INR 50 was requested.')).toMatchObject({ kind: 'verification' });
  });

  it('validates CSV dates, signs and amount grouping without changing transfer or adjustment rows into cash entries', () => {
    expect(parseCsvDate('03/04/2025', 'mdy')).toBe('2025-03-04T06:30:00.000Z');
    expect(parseCsvDate('03/04/2025', 'dmy')).toBe('2025-04-03T06:30:00.000Z');
    expect(parseCsvDate('31/11/2025', 'dmy')).toBeNull();
    expect(parseCsvDate('2025-02-30', 'mdy')).toBeNull();
    expect(parseCsvDate('2025-02-28T01:20:03+02:00', 'dmy')).toBe('2025-02-27T23:20:03.000Z');
    expect(parseCsvAmount('₹ -1,23,456.78', '')).toEqual({ cents: 12345678, type: 'expense' });
    expect(parseCsvAmount('(1,200.05)', 'income')).toEqual({ cents: 120005, type: 'expense' });
    expect(parseCsvAmount('1,2,30', 'debit')).toBeNull();
    expect(parseCsvAmount('100', 'transfer_in')).toBeNull();
    expect(parseCsvAmount('100', 'adjustment')).toBeNull();
  });

  it('reads explicitly labeled OCR totals, and leaves inconsistent totals and date-only text for review', () => {
    const presets = [{ vendor: 'Cafe Blue', amount_cents: 123005, note: 'Lunch', category_id: 'food' }];
    const receipt = 'Cafe Blue\n23/10/2025\nItem ₹900.00\nTax ₹330.05\nGrand total Rs.1,230.05';
    expect(parseReceiptText(receipt, presets)).toMatchObject({ amount: 1230.05, occurred_at: '2025-10-23', note: 'Lunch', category_id: 'food' });
    expect(parseReceiptText(receipt + '\nGrand total Rs.1,280.05', presets).amount).toBeNull();
    expect(parseReceiptText('Invoice 2025-10-23\nCounter 24', []).amount).toBeNull();
    expect(parseReceiptText('Verification code 123456\nTotal ₹500', []).amount).toBeNull();
  });

  it('reads INR debit, credit, refunds, amount/date ambiguity and OTP rejection', () => {
    expect(parseMessage('A/c XX1234 debited by Rs.1,230.05 to Cafe Blue on 30/11/26 at 9:55 PM via UPI. UTR 123456789012. Avl bal INR 11,000.00'))
      .toMatchObject({ amount: 123005, merchant: 'Cafe Blue', time: '21:55', account: '1234', day: '2026-11-30', method: 'UPI', type: 'expense', ref: '123456789012' });
    expect(parseMessage('INR 250 credited from Sample Store on 20-Nov-2026')).toMatchObject({ amount: 25000, type: 'income', day: '2026-11-20' });
    expect(parseMessage('Refund of ₹120 credited from Shop on 2026-11-23')).toMatchObject({ type: 'refund' });
    expect(parseMessage('Rs.20 debited and Rs.30 credited on 30/02/26')).toMatchObject({ amount: null, type: '', day: '' });
    expect(parseMessage('OTP 123456 for INR 500 payment')).toHaveProperty('error');
    expect(parseMessage('INR 500 debit declined')).toHaveProperty('error');
    expect(parseMessage('Rs.1,2,3 debited')).toHaveProperty('error');
    expect(normalizeMerchant('Blue Café Pvt. Ltd.')).toBe('blue cafe');
  });
  it('checks exact and fuzzy candidates, blocks reused references and accepts explicitly separate payments', async () => {
    const payment = { amount: 12000, type: 'expense' as const, merchant: 'Blue Cafe', note: '', account: 'a', category: 'food',
      day: '2026-11-30', time: '20:30', ref: '0012345678', method: 'UPI', refundId: '' };
    const original = await buildPayment(owner, { ...payment, id: 'draft-1' });
    await confirmImports([original], new Set());
    const repeated = await buildPayment(owner, { ...payment, id: 'draft-2', account: 'b' });
    expect(await duplicateFor(tx, repeated)).toBe('reference');
    await expect(confirmImports([repeated], new Set([repeated.id]))).rejects.toThrow();
    const separate = await buildPayment(owner, { ...payment, id: 'separate', ref: '' });
    expect(await duplicateFor(tx, separate)).toBe('exact');
    await expect(confirmImports([separate], new Set())).rejects.toThrow();
    await confirmImports([separate], new Set([separate.id]));
    expect(findDuplicate({ ...separate, id: 'fuzzy', note: 'Blue Cafe Downtown' }, [separate])).toBe('possible');
    await moveToTrash(owner, ['row:' + original.id]);
    expect(await duplicateFor(tx, repeated)).toBe('reference');
  });
  it('links a refund to the original category and rejects excess or cross-account credits', async () => {
    await savePosting(posting('paid', 12000));
    const refund = { amount: 5000, type: 'refund' as const, merchant: 'Cafe', note: '', account: 'a', category: '',
      day: '2026-11-30', time: '20:30', ref: '', method: 'UPI', refundId: 'paid' };
    const row = await buildPayment(owner, { ...refund, id: 'refund' });
    await confirmImports([row], new Set());
    expect(sql("SELECT category_id FROM transactions WHERE id='refund'")[0].category_id).toBe('food');
    expect(totals().spent).toBe(7000);
    await expect(confirmImports([await buildPayment(owner, { ...refund, id: 'large', amount: 7001 })], new Set())).rejects.toThrow();
    await expect(confirmImports([await buildPayment(owner, { ...refund, id: 'wrong', account: 'b' })], new Set())).rejects.toThrow();
  });
});

describe('Phase 2 reconciliation and recurring payments', () => {
  it('does not issue or export a reconciliation offset as a refund or ordinary credit', async () => {
    await postAdjustment(owner, { account: 'a', day: '2020-03-08', expected: 500000, actual: 498000, note: 'Bank closing adjustment' });
    const adjustment = String(sql("SELECT id FROM transactions WHERE note LIKE '%[reconcile:%'")[0].id);
    await expect(recordRefund(owner, adjustment, 500)).rejects.toThrow(/eligible/);
    expect(await duplicateFor(tx, posting('ordinary', 2000, { occurred_at: '2020-03-08T10:00:00Z' }))).toBeNull();
    expect(await ledgerCsv(owner)).toMatch(/"-20","adjustment"/);
    const today = localDate();
    await postAdjustment(owner, { account: 'b', day: today, expected: 200000, actual: 199000, note: 'Today closing' });
    const [row] = sql("SELECT occurred_at FROM transactions WHERE account_id='b'");
    expect(+new Date(String(row.occurred_at))).toBeLessThanOrEqual(Date.now());
  });

  it('links a previously imported subscription payment and rejects edits setting an already-paid date', async () => {
    const plan = { id: 'plan', name: 'Stream bill', cents: 5000, account: 'a', category: 'food', recurrence: 'monthly' as const, day: '2020-01-31' };
    await saveSubscription(owner, plan);
    const [first] = sql('SELECT * FROM subscriptions') as Subscription[];
    await savePosting(posting('imported-bill', 5000, { note: 'Stream bill [payment-ref:sample-ref]', occurred_at: '2020-01-31T12:00:00Z' }));
    await expect(paySubscription(owner, first, '2020-01-31')).rejects.toThrow(/existing payments/);
    expect(await paySubscription(owner, first, '2020-01-31', { existingId: 'imported-bill' })).toBe(true);
    expect(await paySubscription(owner, first, '2020-01-31')).toBe(false);
    const [row] = sql('SELECT id,note FROM transactions');
    expect(row.id).toBe('imported-bill');
    expect(readNote(String(row.note)).fields).toMatchObject({ 'payment-ref': ['sample-ref'], subscription: ['plan/2020-01-31'] });
    expect(totals().spent).toBe(5000);
    await expect(saveSubscription(owner, plan)).rejects.toThrow(/already has a payment/);
    await expect(saveSubscription(owner, { ...plan, day: '2020-03-31', expected: first })).rejects.toThrow(/changed/);
  });

  it('reconciles as of the closing date, preserves spending and supports one reversal', async () => {
    await savePosting(posting('ordinary', 12000, { occurred_at: '2020-03-08T17:00:00Z' }));
    await savePosting(posting('next-day', 1000, { occurred_at: '2020-03-08T18:30:00Z' }));
    const preview = await reconciliationPreview(owner, 'a', '2020-03-08');
    expect(preview.balance).toBe(488000);
    await expect(postAdjustment(owner, { account: 'a', day: '2020-03-08', expected: 490000, actual: 500000, note: 'Statement' })).rejects.toThrow();
    await postAdjustment(owner, { account: 'a', day: '2020-03-08', expected: 488000, actual: 490000, note: 'Statement' });
    expect((await reconciliationPreview(owner, 'a', '2020-03-08')).balance).toBe(490000);
    expect(totals()).toEqual({ available: 689000, income: 0, spent: 13000 });
    const adjustment = String(sql("SELECT id FROM transactions WHERE note LIKE '%[reconcile:%'")[0].id);
    await reverseAdjustment(owner, adjustment);
    await reverseAdjustment(owner, adjustment);
    expect(totals().available).toBe(687000);
    expect(totals().spent).toBe(13000);
  });
  it('handles month ends and leap years and posts one confirmed occurrence per ID', async () => {
    expect(validDay('2025-02-29')).toBe(false);
    expect(nextOccurrence('2020-01-31', 'monthly')).toBe('2020-02-29');
    expect(nextOccurrence('2020-02-29', 'monthly', '2020-01-31')).toBe('2020-03-31');
    expect(nextOccurrence('2023-02-28', 'yearly', '2020-02-29')).toBe('2024-02-29');
    expect(() => nextOccurrence('9999-12-31', 'daily')).toThrow(/calendar/);
    expect(annualEquivalent(100, 'weekly')).toBe(5200);
    await saveSubscription(owner, { id: 'monthly', name: 'Mock bill', cents: 5000, account: 'a', category: 'food', recurrence: 'monthly', day: '2020-01-31' });
    const [sub] = sql('SELECT * FROM subscriptions') as Subscription[];
    await subscriptionStatus(owner, sub.id, 'pause');
    await expect(paySubscription(owner, sub, '2020-01-31')).rejects.toThrow();
    await subscriptionStatus(owner, sub.id, 'resume');
    expect(await paySubscription(owner, sub, '2020-01-31')).toBe(true);
    expect(await paySubscription(owner, sub, '2020-01-31')).toBe(false);
    expect(sql('SELECT next_due_date FROM subscriptions')[0].next_due_date).toBe('2020-02-29');
    expect(totals().spent).toBe(5000);
    await subscriptionStatus(owner, sub.id, 'end');
    expect(sql('SELECT ended_at FROM subscriptions')[0].ended_at).toBeTruthy();
  });
});

function posting(id: string, amount: number, extra: Partial<Posting> = {}): Posting {
  return { id, user_id: owner, amount_cents: amount, occurred_at: now, created_at: now,
    type: 'expense', category_id: 'food', account_id: 'a', debt_id: null, note: null, ...extra };
}

function totals() {
  const [total] = sql(`SELECT
    (SELECT SUM(starting_balance_cents) FROM accounts WHERE user_id=? AND is_hidden=0)
     + COALESCE(SUM(CASE WHEN a.is_hidden=0 THEN (CASE WHEN t.type IN ('income','transfer_in') THEN t.amount_cents ELSE -t.amount_cents END) ELSE 0 END),0) AS available,
    COALESCE(SUM(CASE WHEN ${PERSONAL_INCOME} THEN t.amount_cents ELSE 0 END),0) AS income,
    COALESCE(SUM(CASE WHEN ${PERSONAL_SPEND} THEN ${SIGNED_SPEND} ELSE 0 END),0) AS spent
    FROM transactions t LEFT JOIN accounts a ON t.account_id=a.id WHERE t.user_id=?`, [owner, owner]);
  return { ...total };
}

describe('money, dates and metadata', () => {
  it('rounds budget weights symmetrically and keeps comparison periods disjoint', () => {
    expect(weightedBudgetAmount(-1, 0.5)).toBe(-1);
    expect(weightedBudgetAmount(1, 0.5)).toBe(1);
    expect(weightedBudgetAmount(1 + 1 - 2, 0.5)).toBe(0);
    const date = new Date('2025-08-31T16:00:00Z');
    for (const range of ['7d', 'month', '3m', '6m'] as const) {
      expect(getRangeWindow(range, 0, date).startUtc).toBe(getRangeWindow(range, 1, date).endUtc);
    }
  });
  it('accepts positive decimal paise and rejects invalid input and overflow', () => {
    expect(['120', '120.05', '.01', '1.', '0', '1.005', '1e3', '-1', 'NaN', '99999999999'].map(parseMinorUnits))
      .toEqual([12000, 12005, 1, 100, null, null, null, null, null, null]);
    expect(enterAmount('1.23', '4')).toBe('1.23');
    expect(enterAmount('0.', '0')).toBe('0.0');
    expect(enterAmount('1.2', 'Backspace')).toBe('1.');
  });

  it('allocates every paise, clamps meter fill and preserves true over-budget percentage', () => {
    expect(allocateEqual(101, 3)).toEqual([34,34,33]);
    expect(allocateEqual(60000, 3)).toEqual([20000,20000,20000]);
    expect(budgetStatus(84500, 100000)).toEqual({ percent: 84.5, fill: 84.5, tone: 'warning' });
    expect(budgetStatus(120, 100)).toEqual({ percent: 120, fill: 100, tone: 'over' });
    expect(budgetStatus(5, 0).percent).toBeNull();
  });

  it('uses Kolkata month boundaries and round-trips legacy split and encoded tags', () => {
    expect(currentMonth(new Date('2026-11-30T18:30:00Z'))).toEqual({ start: '2026-11-30T18:30:00.000Z', end: '2026-12-31T18:30:00.000Z' });
    expect(localDate(new Date('2026-11-30T18:29:59Z'))).toBe('2026-11-30');
    const value = writeNote('Cafe [split:old]', { split: ['old'], method: ['UPI'], tag: ['friends] trip'] });
    expect(readNote(value)).toEqual({ text: 'Cafe', fields: { split: ['old'], method: ['UPI'], tag: ['friends] trip'] } });
  });
});

describe('local ledger', () => {
  it('posts once, validates visible account and reconciles transfers, repayments, refunds and friend-paid shares', async () => {
    await savePosting(posting('lunch', 12000), true);
    await savePosting(posting('lunch', 12000), true);
    await expect(savePosting(posting('wrong-owner', 100, { account_id: 'other' }), true)).rejects.toThrow();
    await expect(savePosting(posting('hidden-wrong', 100, { account_id: 'hidden' }), true)).rejects.toThrow();
    expect(totals()).toEqual({ available: 688000, income: 0, spent: 12000 });
    const transfer = '[transfer:transfer-group]';
    await savePosting(posting('sent', 100000, { type: 'transfer_out', note: transfer }));
    await savePosting(posting('received', 100000, { type: 'transfer_in', account_id: 'b', note: transfer }));
    expect(totals()).toEqual({ available: 688000, income: 0, spent: 12000 });
    expect(groupPostings(sql(postingSelect) as HistoryRow[]).find(row => row.id === 'transfer:transfer-group')?.amount).toBe(100000);
    await execute('INSERT INTO debts (id,user_id,borrower_name,original_amount_cents,balance_remaining_cents) VALUES (?,?,?,?,?)', ['lent', owner, 'Friend', 40000, 25000]);
    await savePosting(posting('my-dinner', 20000, { note: '[split:shared]' }));
    await insertPosting(tx as never, posting('their-dinner', 40000, { debt_id: 'lent', note: '[split:shared]' }));
    await insertPosting(tx as never, posting('repayment', 15000, { debt_id: 'lent', type: 'income', account_id: 'b' }));
    expect(totals()).toEqual({ available: 643000, income: 0, spent: 32000 });
    await recordFriendPaid(owner, { id: 'friend-paid', name: 'Pal', amount: 10000, categoryId: 'food', note: 'Friend dinner' });
    expect(totals()).toEqual({ available: 643000, income: 0, spent: 42000 });
    const [{ id }] = sql("SELECT id FROM debts WHERE borrower_name='Pal'");
    await expect(repayFriend(owner, { id: 'too-much', debtId: String(id), accountId: 'a', amount: 10001 })).rejects.toThrow();
    await repayFriend(owner, { id: 'pay-back', debtId: String(id), accountId: 'a', amount: 10000 });
    expect(totals()).toEqual({ available: 633000, income: 0, spent: 42000 });
    await recordRefund(owner, 'lunch', 2000);
    await expect(recordRefund(owner, 'lunch', 10001)).rejects.toThrow();
    expect(totals()).toEqual({ available: 635000, income: 0, spent: 40000 });
    await expect(moveToTrash(owner, ['row:lunch'])).rejects.toThrow();
    await savePosting(posting('hidden-history', 3000, { account_id: 'hidden' }));
    expect(totals()).toEqual({ available: 635000, income: 0, spent: 43000 });
  });

  it('moves grouped transfer legs atomically and undoes them with original IDs', async () => {
    const note = '[transfer:group]';
    await savePosting(posting('first', 10000, { type: 'transfer_out', note }));
    await savePosting(posting('second', 10000, { type: 'transfer_in', account_id: 'b', note }));
    const batch = await moveToTrash(owner, ['transfer:group']);
    expect(sql('SELECT id FROM transactions')).toHaveLength(0);
    await restoreTrash(owner, batch, true);
    expect(sql('SELECT id FROM transactions ORDER BY id').map(row => row.id)).toEqual(['first', 'second']);
    expect(sql('SELECT * FROM transaction_trash')).toHaveLength(0);
  });

  it('recognizes historic payment splits using debt_id and excludes unresolved legacy singletons', async () => {
    await insertPosting(tx as never, posting('legacy-left', 10000, { debt_id: 'old' }));
    await insertPosting(tx as never, posting('legacy-right', 20000, { debt_id: 'old', account_id: 'b' }));
    await insertPosting(tx as never, posting('unknown', 5000, { debt_id: 'missing' }));
    expect(totals().spent).toBe(30000);
    expect(groupPostings(sql(postingSelect) as HistoryRow[]).find(row => row.id === 'payment:old')?.legs).toHaveLength(2);
  });
});

describe('backup and privacy', () => {
  it('exports scoped IDs, validates ownership and links, previews and safely merges without overwriting', async () => {
    await savePosting(posting('restore-me', 923));
    const original = await createBackup(owner, preferenceDefaults, '₹', '', null);
    expect(original.tables.accounts.every(row => row.user_id === owner)).toBe(true);
    await execute("DELETE FROM transactions WHERE id='restore-me'");
    const loaded = validateBackup(original, owner);
    const plan = await previewRestore(owner, loaded);
    expect(plan.balanceImpact).toBe(-923);
    await restoreBackup(owner, loaded, plan);
    expect(sql('SELECT id,amount_cents FROM transactions').map(row => ({ ...row }))).toEqual([{ id: 'restore-me', amount_cents: 923 }]);
    expect((await previewRestore(owner, loaded)).balanceImpact).toBe(0);
    expect(() => validateBackup(original, 'other-owner')).toThrow();
    expect(() => validateBackup({ ...original, version: 3 }, owner)).toThrow();
    const legacy = { ...original, version: 1, tables: Object.fromEntries(Object.entries(original.tables).filter(([key]) => !(key in phaseThreeFields))) };
    expect(validateBackup(legacy, owner).tables.shared_activity).toEqual([]);
    const bad = structuredClone(original);
    bad.tables.transactions[0].category_id = 'missing';
    expect(() => validateBackup(bad, owner)).toThrow();
    expect(csvCell(' =SUM(2,3)')).toBe('"\' =SUM(2,3)"');
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
  });

  it('authenticates encrypted backup bytes and hashes the local PIN with a salt', async () => {
    const password = 'long demo password';
    const encrypted = await encryptBackup('private test input ₹', password);
    expect(await decryptBackup(encrypted, password)).toBe('private test input ₹');
    await expect(decryptBackup(encrypted, password + 'x')).rejects.toThrow('Incorrect password');
    const pin = await makePin('123456');
    expect(await pinHash('123456', pin.salt)).toBe(pin.hash);
    expect((await makePin('123456')).hash).not.toBe(pin.hash);
  });
});

describe('Phase 3 planning and attachments', () => {
  const day = '2020-03-01';
  const event = { name: 'Demo trip', start_day: day, end_day: day, budget_cents: 20000, participants: '["alex","sam"]', categories: '["food"]', tags: '["weekend"]' };
  const bill = {
    title: 'Dinner', amount: 101, account: 'a', category: 'food', event: null,
    paid: [{ person: SELF, amount: 71 }, { person: 'alex', amount: 30 }],
    shares: [{ person: SELF, amount: 34 }, { person: 'alex', amount: 34 }, { person: 'sam', amount: 33 }],
  };
  const jpeg = { name: 'Demo.jpg', mime: 'image/jpeg', size: 4, content: '/9j/2Q==' };
  const friends = async () => {
    await saveFriend(owner, 'alex', 'Alex');
    await saveFriend(owner, 'sam', 'Sam');
  };

  it('allocates paise deterministically in equal, exact and percentage splits', () => {
    const people = ['sam', 'alex', SELF].map(person => ({ person, value: '' }));
    expect(calculateShares(101, people, 'equal').map(row => row.amount)).toEqual([34, 34, 33]);
    expect(calculateShares(101, [{ person: SELF, value: '25' }, { person: 'alex', value: '75' }], 'percent').map(row => row.amount)).toEqual([25, 76]);
    expect(calculateShares(101, [{ person: SELF, value: '0.01' }, { person: 'alex', value: '1' }], 'exact').map(row => row.amount)).toEqual([1, 100]);
    expect(() => calculateShares(101, [{ person: 'alex', value: '99.99' }], 'percent')).toThrow();
  });

  it('posts actual cash and personal share once and nets settlements and sequential refunds', async () => {
    await friends();
    await saveSharedBill(owner, 'bill', day, bill);
    await saveSharedBill(owner, 'bill', day, bill);
    expect(totals()).toEqual({ available: 699929, income: 0, spent: 34 });
    expect((await friendLedger(tx as never, owner)).balances.map(row => row.outstanding)).toEqual([4, 33]);
    const payment = { friend: 'sam', amount: 33, account: 'a', day, event: null, direction: 1 };
    await expect(settleShared(owner, 'before-bill', { ...payment, day: '2020-02-29' })).rejects.toThrow();
    await expect(settleShared(owner, 'wrong', { ...payment, amount: 34 })).rejects.toThrow();
    await settleShared(owner, 'settled', payment);
    expect(totals()).toEqual({ available: 699962, income: 0, spent: 34 });
    await expect(refundShared(owner, 'blocked', { source: 'bill', day, reason: 'Merchant refund' })).rejects.toThrow('recorded repayment');
    await reverseSettlement(owner, 'settled');
    await reverseSettlement(owner, 'settled');
    await refundShared(owner, 'partial', { source: 'bill', amount: 47, day, reason: 'Merchant refund' });
    await refundShared(owner, 'reversal', { source: 'bill', day, reason: 'Correct remainder' });
    await expect(refundShared(owner, 'extra', { source: 'bill', amount: 1, day, reason: 'Extra' })).rejects.toThrow();
    expect(totals()).toEqual({ available: 700000, income: 0, spent: 0 });
    expect((await friendLedger(tx as never, owner)).balances.map(row => row.outstanding)).toEqual([0, 0]);
  });

  it('links historical debts and event expenses without adding a fiscal posting', async () => {
    await friends();
    await execute("INSERT INTO debts (id,user_id,borrower_name,balance_remaining_cents) VALUES ('old',?,'Alex',550)", [owner]);
    await linkLegacyDebt(owner, 'old', 'alex');
    await saveEvent(owner, 'trip', event);
    await saveSharedBill(owner, 'bill', day, bill);
    await assignBillEvent(owner, 'bill', 'trip');
    await savePosting(posting('tickets', 600, { occurred_at: '2020-03-01T10:00:00.000Z' }));
    await linkExistingExpense(owner, 'trip', 'tickets');
    await expect(linkExistingExpense(owner, 'trip', 'tickets')).rejects.toThrow();
    await expect(moveToTrash(owner, ['row:tickets'])).rejects.toThrow();
    expect((await eventDetail(owner, 'trip')).totals).toEqual({ total: 701, personal: 634, paid: 671 });
    expect((await friendLedger(tx as never, owner)).balances.find(row => row.id === 'alex')?.outstanding).toBe(554);
    await assignBillEvent(owner, 'bill', null);
    expect((await eventDetail(owner, 'trip')).totals).toEqual({ total: 600, personal: 600, paid: 600 });
    expect(totals()).toEqual({ available: 699329, income: 0, spent: 634 });
  });

  it('converts an expense in place, preserves partially settled shares, and merges a friend without changing cash', async () => {
    await friends();
    await savePosting(posting('existing-expense', 120000, { account_id: 'a', category_id: 'food' }));
    const entry = { ...bill, kind: 'bill' as const, amount: 120000, paid: [{ person: SELF, amount: 120000 }],
      shares: [{ person: SELF, amount: 40000 }, { person: 'alex', amount: 40000 }, { person: 'sam', amount: 40000 }] };
    await saveSplit(owner, { id: 'safe-edit', day, entry, editing: false, originalId: 'existing-expense' });
    expect(totals()).toEqual({ available: 580000, income: 0, spent: 40000 });
    expect(sql("SELECT id FROM transactions WHERE account_id='a'")[0]?.id).toBe('existing-expense');
    await saveSettlement(owner, { id: 'partial', friend: 'sam', day, direction: 1, account: 'a',
      notes: 'Synthetic repayment', allocations: [{ bill: 'safe-edit', amount: 25000 }] });
    await expect(saveSplit(owner, { id: 'safe-edit', day, editing: true, entry: { ...entry,
      shares: [{ person: SELF, amount: 70000 }, { person: 'alex', amount: 40000 }, { person: 'sam', amount: 10000 }] },
    })).rejects.toThrow('recorded repayment');
    await mergeFriends(owner, 'alex', 'sam');
    expect((await friendLedger(tx as never, owner)).balances[0]).toMatchObject({ id: 'alex', receivable: 55000, received: 25000 });
    expect(totals()).toEqual({ available: 605000, income: 0, spent: 40000 });
    await removeAllocatedSettlement(owner, 'partial');
    await saveSplit(owner, { id: 'safe-edit', day, editing: true, ordinary: true, entry });
    expect(totals()).toEqual({ available: 580000, income: 0, spent: 120000 });
    expect(sql('SELECT id FROM transactions').map(row => row.id)).toEqual(['existing-expense']);
  });

  it('reserves funds across goals, records actual transfers once and reverses them atomically', async () => {
    const goal = { name: 'Demo goal', target_cents: 500000, target_day: null, account_id: 'b' };
    await saveGoal(owner, 'goal', goal);
    await saveGoal(owner, 'other-goal', goal);
    const earmark = { goal_id: 'goal', account_id: 'a', other_account_id: null, delta_cents: 499000, note: 'Budget' };
    await adjustSavings(owner, 'earmark', earmark);
    await expect(adjustSavings(owner, 'over', { ...earmark, goal_id: 'other-goal', delta_cents: 1001 })).rejects.toThrow();
    await expect(adjustSavings(owner, 'unfunded', { ...earmark, delta_cents: -499001 })).rejects.toThrow();
    expect(totals()).toEqual({ available: 700000, income: 0, spent: 0 });
    const moved = { ...earmark, account_id: 'b', other_account_id: 'a', delta_cents: 1000 };
    await adjustSavings(owner, 'transfer', moved);
    await adjustSavings(owner, 'transfer', moved);
    expect(sql('SELECT type,account_id,amount_cents FROM transactions ORDER BY type').map(row => ({ ...row }))).toEqual([
      { type: 'transfer_in', account_id: 'b', amount_cents: 1000 }, { type: 'transfer_out', account_id: 'a', amount_cents: 1000 },
    ]);
    await expect(undoSavings(owner, 'transfer', 1001)).rejects.toThrow();
    expect(sql('SELECT id FROM transactions')).toHaveLength(2);
    await undoSavings(owner, 'transfer', 700);
    await undoSavings(owner, 'transfer', 700);
    expect(sql('SELECT SUM(delta_cents) AS cents FROM savings_activity')[0].cents).toBe(499700);
    expect(totals()).toEqual({ available: 700000, income: 0, spent: 0 });
  });

  it('keeps local receipts owner-scoped, retains backup bytes and preserves a removal', async () => {
    await savePosting(posting('receipt-host', 500));
    await expect(insertReceipt(tx as never, 'other-owner', 'receipt-host', 'wrong', jpeg)).rejects.toThrow();
    await insertReceipt(tx as never, owner, 'receipt-host', 'receipt', jpeg);
    expect((await localReceipt(owner, 'receipt'))?.size).toBe(4);
    expect(await localReceipt('other-owner', 'receipt')).toBeNull();
    expect((await receiptsFor(owner, 'receipt-host'))[0].has_local).toBe(1);
    await expect(moveToTrash(owner, ['row:receipt-host'])).rejects.toThrow();
    const backup = validateBackup(await createBackup(owner, preferenceDefaults, '₹', '', null), owner);
    await execute('DELETE FROM receipt_files');
    await restoreBackup(owner, backup, await previewRestore(owner, backup));
    expect((await localReceipt(owner, 'receipt'))?.size).toBe(4);
    await removeReceipt(owner, 'receipt');
    await restoreBackup(owner, backup, await previewRestore(owner, backup));
    expect(await localReceipt(owner, 'receipt')).toBeNull();
    expect((await receiptsFor(owner, 'receipt-host'))[0].removed).toBe(1);
    await moveToTrash(owner, ['row:receipt-host']);
  });

  it('uses the Kolkata leap-day boundary and excludes shared cash from calendar spending', async () => {
    expect(calendarMonth('2024-02').count).toBe(29);
    expect(calendarMonth('2024-01').shift(-1)).toBe('2023-12');
    await friends();
    await saveSharedBill(owner, 'leap-dinner', '2024-02-29', bill);
    await savePosting(posting('leap-day', 4, { occurred_at: '2024-02-29T18:29:59.000Z' }));
    await savePosting(posting('march', 9, { occurred_at: '2024-02-29T18:30:00.000Z' }));
    await savePosting(posting('income', 15, { type: 'income', occurred_at: '2024-02-28T18:30:00.000Z' }));
    expect(await dailyLedgerTotals(owner, '2024-02')).toEqual([{ day: '2024-02-29', spent: 38, income: 15 }]);
    expect(await dailyLedgerTotals(owner, '2024-03')).toEqual([{ day: '2024-03-01', spent: 9, income: 0 }]);
    expect(await dailyLedgerTotals(owner, '2024-04')).toEqual([]);
  });

  it('rolls back a divergent savings backup that would reserve the same cash twice', async () => {
    const goal = { name: 'Demo goal', target_cents: 500000, target_day: null, account_id: 'a' };
    await saveGoal(owner, 'old-goal', goal);
    const allocation = { goal_id: 'old-goal', account_id: 'a', other_account_id: null, delta_cents: 350000, note: 'Reserve' };
    await adjustSavings(owner, 'earmark-from-backup', allocation);
    const backup = validateBackup(await createBackup(owner, preferenceDefaults, '₹', '', null), owner);
    await execute('DELETE FROM savings_activity');
    await saveGoal(owner, 'new-goal', goal);
    await adjustSavings(owner, 'earmark-local', { ...allocation, goal_id: 'new-goal' });
    await expect(restoreBackup(owner, backup, await previewRestore(owner, backup))).rejects.toThrow('available funds');
    expect(sql('SELECT id FROM savings_activity').map(row => row.id)).toEqual(['earmark-local']);
  });
});

describe('Phase 4 reporting', () => {
  const today = '2024-03-31';
  const custom = { start: '2024-03-01', end: today };
  const base = (id: string, amount: number, occurred_at = '2024-03-03T10:00:00.000Z', extra: Partial<Posting> = {}) => posting(id, amount, { occurred_at, ...extra });

  it('keeps leap months, rolling dates and comparable annual ranges disjoint', () => {
    expect(reportPeriods('this month', today, '2024', custom)?.previous).toEqual({ start: '2024-02-01', end: '2024-02-29' });
    expect(reportPeriods('last month', today, '2024', custom)?.period).toEqual({ start: '2024-02-01', end: '2024-02-29' });
    expect(reportPeriods('year', '2024-02-29', '2024', custom)?.previous?.end).toBe('2023-02-28');
    expect(reportPeriods('year', today, '2023', custom)?.period.end).toBe('2023-12-31');
    expect(reportPeriods('7 days', today, '2024', custom)?.previous).toEqual({ start: '2024-03-18', end: '2024-03-24' });
    expect(reportPeriods('30 days', today, '2024', custom)?.period.start).toBe('2024-03-02');
    expect(reportPeriods('custom', today, '2024', { ...custom, end: '2024-04-01' })).toBeNull();
    expect(reportPeriods('custom', today, '2024', { ...custom, start: '2024-02-30' })).toBeNull();
  });

  it('matches canonical ledgers at midnight across cash, shared bills, transfers, refunds and adjustments', async () => {
    await savePosting(base('prior', 100, '2024-02-29T18:29:59.000Z'));
    await savePosting(base('current', 1000, '2024-02-29T18:30:00.000Z', { note: '[merchant:Caf%C3%A9%20LTD] [method:UPI]' }));
    await savePosting(base('credit', 300, undefined, { type: 'income', note: '[refund:current]' }));
    await savePosting(base('friend-settlement', 100, undefined, { type: 'income', note: '[shared-settlement:test]' }));
    await savePosting(base('shared-payment', 500, undefined, { note: '[shared-cash:test]' }));
    await insertPosting(tx as never, base('shared-share', 200, undefined, { account_id: null, note: '[shared-personal:test]' }));
    await savePosting(base('real-income', 800, undefined, { type: 'income' }));
    await savePosting(base('adjust', 10, undefined, { type: 'income', note: '[reconcile:1]' }));
    await savePosting(base('transfer-out', 5000, undefined, { type: 'transfer_out', note: '[transfer:some]' }));
    await savePosting(base('transfer-in', 5000, undefined, { type: 'transfer_in', account_id: 'b', note: '[transfer:some]' }));
    await savePosting(base('outside', 9000, '2024-03-31T18:30:00.000Z'));
    const { current, prior } = await readReport(tx as never, owner, custom, { start: '2024-02-01', end: '2024-02-29' });
    expect(current.totals).toEqual({ spend: 900, income: 800, cashIn: 1200, cashOut: 1500, adjustments: 10, transferIn: 5000, transferOut: 5000 });
    expect(prior?.totals.spend).toBe(100);
    expect(current.days.map(row => row.day)).toEqual(['2024-03-01', '2024-03-03']);
    expect(current.dailyAverage).toBe(29);
    expect(current.weekdays + current.weekendDays).toBe(31);
    expect([current.weekday, current.weekend]).toEqual([1000, -100]);
    expect(current.merchants).toEqual([{ id: 'cafe', name: 'Café LTD', total: 700 }]);
    expect(current.methods).toEqual([{ id: 'upi', name: 'UPI', total: 700 }]);
    expect(current.unknownMerchant).toBe(200);
    expect(current.purchases.map(row => row.amount)).toEqual([1000, 200]);
    expect(categoryChanges(current.categories, prior!.categories)[0].percent).toBe(800);
    const csv = reportCsv(current, custom, 'INR', prior);
    expect(csv).toContain('"Merchant","Café LTD","Net spending","7"');
    expect(reportCsv(current, custom, 'INR', prior, 'cash')).toContain('"Account cash change","-2.9"');
  });

  it('groups payment split purchases, excludes free-text merchants and protects report CSV text', async () => {
    await savePosting(base('split-a', 200, undefined, { note: writeNote('Lunch', { 'payment-split': ['g'], merchant: ['=Sample Shop'], method: ['cash'] }) }));
    await savePosting(base('split-b', 300, undefined, { account_id: 'b', note: writeNote('Lunch', { 'payment-split': ['g'], merchant: ['=Sample Shop'], method: ['CASH'] }) }));
    await savePosting(base('memo', 250, undefined, { note: 'Personal memo' }));
    const { current } = await readReport(tx as never, owner, { start: null, end: today });
    expect(current.start).toBe('2024-03-03');
    expect(current.purchases.map(row => row.amount)).toEqual([500,250]);
    expect(current.merchants[0].total).toBe(500);
    expect(current.unknownMerchant).toBe(250);
    expect(current.methods[0].total).toBe(500);
    expect(reportCsv(current, custom, 'INR')).toContain(`"'=Sample Shop"`);
    expect(categoryChanges(current.categories, [])[0].percent).toBeNull();
  });

  it('gates month-end estimates on completed spending days and lists only active due bills', async () => {
    const end = '2024-03-11';
    const period = { start: '2024-03-01', end };
    await savePosting(base('one', 10000, '2024-03-01T10:00:00Z'));
    await savePosting(base('two', 10000, '2024-03-03T10:00:00Z'));
    expect(monthEstimate((await readReport(tx as never, owner, period)).current, end)).toBeNull();
    await savePosting(base('three', 10000, '2024-03-07T10:00:00Z'));
    expect(monthEstimate((await readReport(tx as never, owner, period)).current, end)).toBe(93000);
    await savePosting(base('today', 100000, '2024-03-11T10:00:00Z'));
    expect(monthEstimate((await readReport(tx as never, owner, period)).current, end)).toBe(130000);
    const subs = [
      { id: 'overdue', is_active: 1, amount_cents: 112, recurrence_interval: 'monthly', next_due_date: '2024-03-01' },
      { id: 'upcoming', is_active: 1, amount_cents: 150, recurrence_interval: 'yearly', next_due_date: '2024-03-18' },
      { id: 'paused', is_active: 0, amount_cents: 999, recurrence_interval: 'weekly', next_due_date: '2024-03-12' },
      { id: 'ended', is_active: 1, ended_at: end, amount_cents: 999, recurrence_interval: 'weekly', next_due_date: '2024-03-12' },
    ] as Subscription[];
    const recurring = recurringSummary(subs, end);
    expect(recurring.due.map(row => row.id)).toEqual(['overdue','upcoming']);
    expect(recurring.annual).toBe(1494);
  });

  it('preserves old dashboard widget choices and round-trips custom widget and color preferences', async () => {
    const old = { ...preferenceDefaults, widgets: ['Secondary budgets','Account breakdown'], hiddenWidgets: ['Account breakdown'] };
    expect(homeWidgets(old)).toEqual({ order: ['Secondary budgets','Account breakdown','Monthly insights','Upcoming subscriptions','Savings goals'], hidden: ['Account breakdown','Monthly insights','Upcoming subscriptions','Savings goals'] });
    const upgraded = { ...preferenceDefaults, widgets: ['Monthly insights','Secondary budgets','Upcoming subscriptions','Account breakdown'], hiddenWidgets: ['Secondary budgets'], categoryColors: { food: '#54e6a1' } };
    const backup = validateBackup(await createBackup(owner, upgraded, 'INR', '', null), owner);
    expect(backup.settings.categoryColors?.food).toBe('#54e6a1');
    expect(homeWidgets(backup.settings).order[0]).toBe('Monthly insights');
    expect(homeWidgets(backup.settings).hidden).toEqual(['Secondary budgets','Savings goals']);
  });
});

describe('Phase 5 production safeguards', () => {
  it('requires server proof to bind a device and retains offline access only for that owner', async () => {
    const store = mock.db as never;
    await execute("DELETE FROM accounts WHERE id='other'");
    expect(workspaceAccessMode(true, { data: false, error: null, status: 200 })).toBe('denied');
    expect(workspaceAccessMode(true, { data: null, error: {}, status: 404 })).toBe('denied');
    expect(workspaceAccessMode(true, { data: null, error: {}, status: 0 })).toBe('offline');
    await execute("INSERT INTO workspace_owner VALUES ('owner',?)", [owner]);
    expect(await authorizeWorkspaceIn(store, owner, 'denied')).toBe(false);
    expect(await authorizeWorkspaceIn(store, owner, 'offline')).toBe(false);
    await execute("INSERT INTO receipt_files (id,user_id) VALUES ('foreign-file','other-owner')");
    expect(await authorizeWorkspaceIn(store, owner, 'verified')).toBe(false);
    await execute("DELETE FROM receipt_files WHERE id='foreign-file'");
    expect(await authorizeWorkspaceIn(store, owner, 'verified')).toBe(true);
    expect(await authorizeWorkspaceIn(store, owner, 'offline')).toBe(true);
    expect(await authorizeWorkspaceIn(store, 'other-owner', 'offline')).toBe(false);
    expect(await authorizeWorkspaceIn(store, 'other-owner', 'verified')).toBe(false);
    expect(await authorizeWorkspaceIn(store, owner, 'denied')).toBe(false);
  });

  it('rejects active and Trash conflicts without moving the original record', async () => {
    await savePosting(posting('archive-check', 12000));
    const active = validateBackup(await createBackup(owner, preferenceDefaults, 'INR', '', null), owner);
    const batch = await moveToTrash(owner, ['row:archive-check']);
    const archive = validateBackup(await createBackup(owner, preferenceDefaults, 'INR', '', null), owner);
    const corrupt = structuredClone(active);
    corrupt.tables.transaction_trash = archive.tables.transaction_trash;
    expect(() => validateBackup(corrupt, owner)).toThrow('History and Trash');
    await expect(previewRestore(owner, active)).rejects.toThrow('already in Trash');
    expect(sql('SELECT id FROM transactions')).toHaveLength(0);
    await restoreTrash(owner, batch, true);
    await expect(previewRestore(owner, archive)).rejects.toThrow('duplicate');
    expect(sql('SELECT id FROM transactions')).toHaveLength(1);
  });

  it('exports separate cash and personal values and skips shared postings during CSV import', async () => {
    await saveFriend(owner, 'demo-friend', 'Sample friend');
    await saveSharedBill(owner, 'csv-bill', '2020-09-16', { title: 'Sample purchase', amount: 60000,
      paid: [{ person: SELF, amount: 60000 }], shares: [{ person: SELF, amount: 20000 }, { person: 'demo-friend', amount: 40000 }],
      account: 'a', category: 'food', event: null });
    const csv = await ledgerCsv(owner);
    expect(csv).toContain('"Personal spending","Earned income","Account cash change"');
    expect(csv.split('\r\n').slice(1).map(line => line.split(',').slice(-3).join(','))).toEqual(expect.arrayContaining(['"0","0","-600"','"200","0","0"']));
    expect(parseCsvAmount('-600', 'shared')).toBeNull();
    expect(parseCsvAmount('-600', 'loan')).toBeNull();
  });
});
