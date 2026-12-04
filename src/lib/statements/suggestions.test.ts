import { describe, expect, it } from 'vitest';
import {
  createStatementCategorizer, suggestReimbursements, suggestStatementCategory,
  type StatementCategoryInput, type StatementReimbursementCandidate, type StatementSuggestionRow,
} from './suggestions';

const categories = [
  { id: 'food-a', name: 'Food', user_id: 'a' },
  { id: 'groceries-a', name: 'Groceries', user_id: 'a' },
  { id: 'fun-a', name: 'Entertainment', user_id: 'a' },
  { id: 'college-a', name: 'College', user_id: 'a' },
  { id: 'travel-a', name: 'Travel', user_id: 'a' },
  { id: 'shopping-a', name: 'Shopping', user_id: 'a' },
  { id: 'food-b', name: 'Food', user_id: 'b' },
  { id: 'other-b', name: 'Other', user_id: 'b' },
];
const base = { ownerId: 'a', categories };
const debit = (description: string, merchant?: string): StatementSuggestionRow => ({ description, merchant, direction: 'debit' });
const credit = (description: string, merchant?: string): StatementSuggestionRow => ({ description, merchant, direction: 'credit' });
const labeledNarrations = [
    ['UPI/DR/123456789012/SWIGGY INSTAMART', undefined, 'groceries-a', 'swiggy instamart', 'expense'],
    ['POS Zomato Online Pvt Ltd', 'POS Zomato Online Pvt Ltd', 'food-a', 'zomato', 'expense'],
    ['CARD KFC', undefined, 'food-a', 'kfc', 'expense'],
    ['DR/BOOK MY SHOW/123455273781', 'Bigtree Entertainment', 'fun-a', 'bookmyshow', 'expense'],
    ['CARD 1234 mYnTRa', undefined, 'shopping-a', 'myntra', 'expense'],
    ['UPI/DR/123456789012/Anaya Rai/Tuition fees', 'Anaya Rai', 'college-a', 'anaya rai', 'unresolved'],
    ['Razorpay / metro recharge', 'Razor Pay', 'travel-a', 'razorpay', 'unresolved'],
    ['NEFT/IRENA BISHT/45678912300', 'Irena Bisht', null, 'irena bisht', 'unresolved'],
    ['UPI PAUL FOR ZOMATO FOOD', 'UPI PAUL FOR ZOMATO FOOD', null, 'paul for zomato food', 'unresolved'],
    ['UPI/DR/123456789012/UPI', '', null, '', 'unresolved'],
    ['UPI/DR/123456789012/Paytm', 'Paytm', null, 'paytm', 'unresolved'],
    ['Amazon Seller Services', 'Amazon', null, 'amazon', 'unresolved'],
    ['CARD FLIPKART', 'Flipkart', null, 'flipkart', 'unresolved'],
    ['Swiggy', 'Swiggy', null, 'swiggy', 'unresolved'],
    ['Zomato Grocery order', 'Zomato', null, 'zomato', 'expense'],
    ['Zomato and IRCTC', undefined, null, '', 'unresolved'],
] as const;

describe('statement categorization with labeled synthetic narrations', () => {
  it.each(labeledNarrations)('handles %s', (description, merchant, categoryId, merchantKey, expectedFlow) => {
    expect(suggestStatementCategory(debit(description, merchant ?? undefined), base))
      .toMatchObject({ categoryId, merchantKey, flowHint: expectedFlow });
  });

  it('measures category precision, coverage and abstention on the fixed labeled corpus', () => {
    const categorize = createStatementCategorizer(base);
    const metrics = { rows: labeledNarrations.length, suggested: 0, correctSuggestions: 0, unresolved: 0 };
    for (const [description, merchant, categoryId] of labeledNarrations) {
      const suggestion = categorize(debit(description, merchant));
      if (suggestion.categoryId === null) {
        metrics.unresolved++;
      } else {
        metrics.suggested++;
        if (suggestion.categoryId === categoryId) metrics.correctSuggestions++;
      }
    }
    expect(metrics).toEqual({ rows: 16, suggested: 7, correctSuggestions: 7, unresolved: 9 });
  });

  it('normalizes known aliases across identifiers while leaving handle-only evidence for review', () => {
    const categorize = createStatementCategorizer(base);
    const a = categorize({ ...debit('UPI Grofers', 'Grofers'), merchantId: 'test-number@okaxis' });
    const b = categorize({ ...debit('UPI Blinkit', 'Blinkit'), merchantId: 'synthetic-store@okhdfcbank' });
    const c = categorize({ ...debit('UPI DR'), merchantId: 'blinkit@okhdfcbank' });
    const unknown = categorize({ ...debit('UPI DR'), merchantId: 'synthetic-name@okaxis' });
    expect(a).toMatchObject({ merchantKey: 'blinkit', categoryId: 'groceries-a', confidence: 'high' });
    expect(b.merchantKey).toBe(a.merchantKey);
    expect(c).toMatchObject({ merchantKey: 'blinkit', confidence: 'review', flowHint: 'unresolved' });
    expect(unknown).toMatchObject({ merchantKey: '', merchantName: '', categoryId: null });
  });

  it('uses human-authored rules and gives each account independent categorization', () => {
    const rules: StatementCategoryInput['rules'] = [
      { id: 'r-a', ownerId: 'a', merchantKey: 'zomato', categoryId: 'college-a', blocked: false },
      { id: 'r-b', ownerId: 'b', merchantKey: 'zomato', categoryId: 'other-b', blocked: false },
      { id: 'r-cross', ownerId: 'b', merchantKey: 'zomato', categoryId: 'college-a', blocked: false },
    ];
    const row = debit('UPI / ZOMATO ONLINE', 'Zomato Online');
    expect(suggestStatementCategory(row, { ...base, rules })).toMatchObject({ categoryId: 'college-a', confidence: 'high' });
    expect(suggestStatementCategory(row, { ...base, ownerId: 'b', rules })).toMatchObject({ categoryId: 'other-b', confidence: 'high' });
  });

  it('applies more specific rules and supports blocking only a matching transaction context', () => {
    const rules: StatementCategoryInput['rules'] = [
      { id: 'r-a', ownerId: 'a', merchantKey: 'amazon', categoryId: 'shopping-a', blocked: false },
      { id: 'r-b', ownerId: 'a', merchantKey: 'amazon', categoryId: 'college-a', blocked: false, descriptionContains: 'text book', direction: 'debit' },
      { id: 'r-c', ownerId: 'a', merchantKey: 'amazon', categoryId: null, blocked: true, descriptionContains: 'gift card' },
    ];
    const categorize = createStatementCategorizer({ ...base, rules });
    expect(categorize(debit('Amazon / order', 'Amazon')).categoryId).toBe('shopping-a');
    expect(categorize(debit('Amazon / text-book', 'Amazon')).categoryId).toBe('college-a');
    expect(categorize(credit('Amazon / text-book', 'Amazon')).categoryId).toBe('shopping-a');
    expect(categorize(debit('Amazon / gift card', 'Amazon'))).toMatchObject({ categoryId: null, confidence: 'unresolved' });
    expect(categorize(debit('Amazon / gift cards', 'Amazon')).categoryId).toBe('shopping-a');
  });

  it('leaves conflicting saved rules unresolved', () => {
    const rules: StatementCategoryInput['rules'] = [
      { id: 'r-a', ownerId: 'a', merchantKey: 'amazon', categoryId: 'shopping-a', blocked: false },
      { id: 'r-b', ownerId: 'a', merchantKey: 'amazon', categoryId: 'college-a', blocked: false },
    ];
    expect(suggestStatementCategory(debit('Amazon', 'Amazon'), { ...base, rules }).categoryId).toBeNull();
  });

  it('uses confirmed history with text context so the same merchant can have several categories', () => {
    const history: StatementCategoryInput['history'] = [
      { ownerId: 'a', merchantKey: 'amazon', categoryId: 'college-a', direction: 'debit', description: 'UPI DR / Amazon / synthetic book / 00000001' },
      { ownerId: 'a', merchantKey: 'amazon', categoryId: 'shopping-a', direction: 'debit', description: 'UPI DR / Amazon / new shirt / 00000002' },
      { ownerId: 'b', merchantKey: 'amazon', categoryId: 'college-a', direction: 'debit' },
    ];
    const categorize = createStatementCategorizer({ ...base, history });
    expect(categorize(debit('UPI DR / Amazon / synthetic book / 00000003', 'Amazon')))
      .toMatchObject({ categoryId: 'college-a', confidence: 'review' });
    expect(categorize(debit('UPI DR / Amazon / new shirt', 'Amazon')).categoryId).toBe('shopping-a');
    expect(categorize({ ...debit('Amazon order', 'Amazon'), date: '2026-01-01', amountMinor: 16899 })).toMatchObject({ categoryId: null });
    expect(suggestStatementCategory(debit('Amazon', 'Amazon'), { ...base, ownerId: 'b', history }).categoryId).toBeNull();
  });

  it('avoids a confident suggestion for duplicated category names', () => {
    const duplicate = [...categories, { id: 'food-a2', name: 'food', user_id: 'a' }];
    expect(suggestStatementCategory(debit('Zomato'), { ...base, categories: duplicate }).categoryId).toBeNull();
  });

  it.each([
    ['UPI / DEEPAK / received payment', 'unresolved'],
    ['P2P / ZOMATO / sent money', 'unresolved'],
    ['NEFT received from Priya', 'unresolved'],
    ['Bank salary credit', 'income'],
    ['UPI mandate verification', 'verification'],
    ['FD maturity', 'investment'],
    ['Savings transfer', 'transfer'],
    ['Merchant refund / Zomato', 'refund'],
    ['Card payment reversed / Netflix', 'reversal'],
    ['GPay loan repayment', 'unresolved'],
  ])('keeps incoming cash treatment distinct for %s', (description, hint) => {
    expect(suggestStatementCategory(credit(description), base)).toMatchObject({ categoryId: null, flowHint: hint });
  });
});

const expense = (id: string, date: string, amountMinor: number, overrides: Partial<StatementReimbursementCandidate> = {}):
StatementReimbursementCandidate => ({
  id, date, amountMinor, ownerId: 'a', direction: 'debit', description: 'BookMyShow / movie tickets', merchant: 'BookMyShow',
  categoryId: 'fun-a', kind: 'expense', ...overrides,
});
const payment = (id: string, date: string, amountMinor: number, overrides: Partial<StatementReimbursementCandidate> = {}):
StatementReimbursementCandidate => ({
  id, date, amountMinor, ownerId: 'a', direction: 'credit', description: 'UPI from Nisha / movie tickets split',
  counterparty: 'Nisha', ...overrides,
});

describe('reimbursement suggestions', () => {
  it('recognizes the ₹1,454.70 and ₹484.90 example across months using minor units', () => {
    const proposals = suggestReimbursements([payment('credit', '2026-03-02', 48490)], [expense('debit', '2026-02-28', 145470)], base);
    expect(proposals).toEqual([expect.objectContaining({
      creditId: 'credit', expenseId: 'debit', amountMinor: 48490, match: 'split', confidence: 'review', alternatives: 0,
    })]);
    expect(proposals[0].evidence).toContain('Close to a 1/3 split of the original expense.');
  });

  it('keeps exact and approximate matches visible as alternatives for review', () => {
    const amount = 10200;
    const proposals = suggestReimbursements([payment('credit', '2026-07-01', amount)], [
      expense('approximate', '2026-06-29', 10300), expense('exact', '2026-06-25', amount),
    ], base);
    expect(proposals.map(proposal => [proposal.expenseId, proposal.match, proposal.alternatives])).toEqual([
      ['exact', 'exact', 1], ['approximate', 'approximate', 1],
    ]);
  });

  it('allows several partial payments and caps each proposal at the remaining capacity of both legs', () => {
    const original = expense('debit', '2026-06-09', 145470, { kind: 'shared-expense' });
    const payments = [payment('c1', '2026-06-10', 48490), payment('c2', '2026-06-11', 48490)];
    expect(suggestReimbursements(payments, [original], base).map(p => p.creditId)).toEqual(['c1', 'c2']);
    const adjusted = suggestReimbursements([payment('c2', '2026-06-11', 49000, { linkedMinor: 100 })], [
      { ...original, linkedMinor: 97000 },
    ], base);
    expect(adjusted[0]).toMatchObject({ amountMinor: 48470, match: 'approximate' });
    expect(suggestReimbursements(payments, [{ ...original, linkedMinor: original.amountMinor }], base)).toEqual([]);
  });

  it('uses confirmed, owner-scoped counterparties for irregular cross-month installments', () => {
    const row = payment('credit', '2026-10-02', 44500, { description: 'UPI', counterparty: 'Nisha' });
    const old = expense('debit', '2026-08-13', 145470);
    expect(suggestReimbursements([row], [old], base)).toEqual([]);
    expect(suggestReimbursements([row], [old], { ...base, relationships: [
      { ownerId: 'b', counterpartyKey: 'Nisha', categoryId: 'fun-a' },
    ] })).toEqual([]);
    const matching = suggestReimbursements([row], [old], { ...base, relationships: [
      { ownerId: 'a', counterpartyKey: 'Nisha', merchantKey: 'bookmyshow' },
    ] });
    expect(matching[0]).toMatchObject({ amountMinor: 44500, match: 'context' });
    expect(matching[0].evidence).toContain('You previously confirmed a matching counterparty relationship.');
  });

  it('requires matching merchant or reference evidence for refunds and reversals', () => {
    const refund = payment('credit', '2026-07-01', 47900, { description: 'CARD REVERSAL', kind: 'reversal', reference: 'SYNTH123' });
    const wrong = expense('wrong', '2026-06-29', 47900);
    const right = expense('correct', '2026-06-29', 47900, { reference: 'SYNTH123' });
    expect(suggestReimbursements([refund], [wrong, right], base).map(p => p.expenseId)).toEqual(['correct']);
  });

  it('rejects unrelated accounts, future or wrong-direction rows, non-expense movements, and a self-link', () => {
    const row = payment('same-id', '2026-07-01', 50000);
    const right = expense('unlinked', '2026-06-30', 50000);
    const incompatible = [
      expense('a', '2026-06-30', 50000, { ownerId: 'b' }), expense('b', '2026-07-02', 50000),
      expense('c', '2026-06-30', 50000, { direction: 'credit' }), expense('same-id', '2026-06-30', 50000),
      expense('d', '2026-06-30', 50000, { kind: 'investment' }), expense('e', '2026-02-31', 50000),
      expense('f', '2026-06-29', 50000, { linkedMinor: -100 }),
    ];
    expect(suggestReimbursements([row], incompatible, base)).toEqual([]);
    expect(suggestReimbursements([row], [right, right], base)).toHaveLength(1);
    for (const description of ['UPI salary credit', 'UPI loan repayment', 'UPI cashback', 'UPI gift received', 'UPI fixed deposit']) {
      expect(suggestReimbursements([{ ...row, description }], [right], base)).toEqual([]);
    }
  });
});
