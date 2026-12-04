import { expect, it } from 'vitest';
import type { StatementClassification } from './accounting';
import { bulkExpenseEligible, reviewAccounting } from './review';
import { suggestReimbursements } from './suggestions';

const date = '2025-05-02';
const target = { id: 'original', date, accountId: 'cash', amountMinor: 145_470, linkedMinor: 0 };
const item = (id: string, amountCents: number, classification: StatementClassification, link?: { id: string }) => ({
  id, row: { date, direction: (classification === 'expense' ? 'debit' : 'credit') as 'debit' | 'credit', amountCents },
  decision: { classification, link },
});

it('keeps an unlinked ₹480.67 reimbursement out of spending but in incoming cash', () => {
  const included = [item('purchase', 245_209, 'expense'), item('one', 48_490, 'reimbursement', { id: 'original' })];
  const incomplete = reviewAccounting([...included, item('two', 48_067, 'reimbursement')], [target], 'cash');
  expect([...incomplete.invalid]).toEqual(['two']);
  expect(incomplete.summary).toMatchObject({ reimbursements: 48_490, netExpenses: 196_719, cashIn: 96_557 });
  const valid = reviewAccounting([...included, item('two', 48_067, 'reimbursement', { id: 'original' })], [target], 'cash');
  expect(valid.invalid.size).toBe(0);
  expect(valid.summary).toMatchObject({ reimbursements: 96_557, netExpenses: 148_652, cashIn: 96_557, income: 0 });
});

it('excludes wrong-account refunds and reversals, and contested allocations', () => {
  const rows = ['refund', 'reversal', 'reimbursement', 'reimbursement'].map((kind, index) =>
    item(String(index), 48_490, kind as StatementClassification, { id: 'original' }));
  const result = reviewAccounting(rows, [{ ...target, linkedMinor: 70_000 }], 'another-account');
  expect(result.invalid.size).toBe(4);
  expect(result.summary).toMatchObject({ reimbursements: 0, cashIn: 193_960 });
});

it('bulk merchant decisions leave reviewed exceptions, duplicate holds and clear investments alone', () => {
  const debit = { row: { direction: 'debit' as const }, decision: { classification: 'unresolved' as const } };
  expect([debit, { ...debit, decision: { classification: 'investment' as const } },
    { ...debit, decision: { ...debit.decision, included: false } },
    { ...debit, duplicate: { status: 'possible' } },
    { ...debit, suggestion: { flowHint: 'investment' } }].map(bulkExpenseEligible)).toEqual([true, false, false, false, false]);
});

it('suggests exact and approximate one-third shares and requires support for a provisional original', () => {
  const expense = { ...target, ownerId: 'test', direction: 'debit' as const, description: 'BookMyShow movie tickets', kind: 'provisional' };
  const credit = { ownerId: 'test', date, direction: 'credit' as const, description: 'Reimbursement for movie tickets', kind: 'reimbursement' };
  const inputs = [{ ...credit, id: 'one', amountMinor: 48_490 }, { ...credit, id: 'two', amountMinor: 48_067 },
    { ...credit, id: 'loan', description: 'Loan repayment', amountMinor: 48_067 }];
  expect(suggestReimbursements(inputs, [expense], { ownerId: 'test' }).map(suggestion => [suggestion.creditId, suggestion.match]))
    .toEqual([['one', 'split'], ['two', 'split']]);
  expect(suggestReimbursements(inputs, [{ ...expense, linkedMinor: 145_470 }], { ownerId: 'test' })).toEqual([]);
});
