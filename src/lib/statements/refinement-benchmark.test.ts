import { expect, it } from 'vitest';
import { detectStatementMapping, parseStatement } from './parser';
import { createStatementCategorizer } from './suggestions';

const cases = [
  ['UPI-ZOMATO MEDIA PRIVATE-******** PAYMENT', 'food'],
  ['UPI/ZOMATO MEDIA PRIVATE LIMITED/PAYMENT', 'food'],
  ['UPI-AUTOPAY-JIOHOTSTAR-********', 'fun'],
  ['UPI/BLACK PEPPER FOODWORKS/PAYMENT', 'food'],
  ['UPI-MAPLE FOODS-******', 'food'],
  ['UPI/RIVERSTONE CAFE/DEBIT', 'food'],
  ['UPI-BANYAN FOOD MANAGEMENT-******', 'food'],
  ['UPI/ORCHID PANCAKE HOUSE', 'food'],
  ['POS / BLUEBIRD BOOKSTORE', 'education'],
  ['UPI/BANYAN STATIONERY', 'education'],
  ['POS / JASMINE PRINTING', 'education'],
  ['UPI/LAUREL PHARMACY', 'health'],
  ['POS / JASMINE SUPERMARKET', 'grocery'],
  ['UPI/SHANTHI GROCERY', 'grocery'],
  ['UPI/LAKEVIEW TAXI', 'travel'],
  ['CARD / WEST COAST BUS TRANSPORT', 'travel'],
  ['UPI/KAAVERI TELECOM', 'bills'],
  ['CARD / Spotify India', 'fun'],
  ['POS/DOMINOS PIZZA/PAYMENT', 'food'],
  ['CARD / AMAZON / shoe order', 'shopping'],
  ['CARD / AMAZON / grocery order', 'grocery'],
  ['CARD / AMAZON'],
  ['UPI / P2P / BINA FOOD / ROOMMATE'],
  ['UPI / GOOGLE PAY / MIRA PAID FOR NETFLIX'],
  ['UPI / RAVI SERVICES'],
  ['UPI-FOODKING HOSPITALITY-******'],
  ['UPI / MEDICAL ENTERPRISES'],
  ['UPI / JASMINE ENTERPRISES'],
  ['UPI / NEHA PATEL'],
  ['UPI / NEHA PATIL'],
  ['FD CREATION SWEEP'],
  ['MUTUAL FUND SIP PURCHASE'],
  ['OWN ACCOUNT TRANSFER'],
  ['MANDATE VERIFICATION'],
  ['FD MATURITY PROCEEDS', null, 'credit'],
  ['SB INTEREST CREDIT', null, 'credit'],
  ['TAXI REFUND', null, 'credit'],
  ['Riya reimbursement for movie tickets', null, 'credit'],
] as const;

it('measures synthetic statement category suggestions and high-confidence eligibility', () => {
  const categories = [
    ['food', 'Food'], ['fun', 'Fun'], ['travel', 'Travel'], ['grocery', 'Grocery'],
    ['education', 'Education'], ['health', 'Health'], ['bills', 'Utilities'], ['shopping', 'Shopping'],
  ].map(([id, name]) => ({ id, name }));
  const sheet = { name: 'synthetic', rows: [['Date', 'Description', 'Debit', 'Credit'], ...cases.map(
    ([description, , direction]) => ['2020-01-01', description, direction ? '' : '100.00', direction ? '100.00' : ''],
  )] };
  const parsed = parseStatement(sheet, detectStatementMapping(sheet)!);
  expect(parsed.issues).toEqual([]);
  expect(parsed.rows).toHaveLength(cases.length);
  const classify = createStatementCategorizer({ ownerId: 'synthetic-owner', categories });
  const stats = { evaluated: cases.length, suggested: 0, correct: 0, wrong: [] as string[], unresolved: 0, high: 0 };
  parsed.rows.forEach((row, index) => {
    const suggestion = classify(row);
    if (suggestion.categoryId) {
      stats.suggested++;
      if (suggestion.categoryId === cases[index][1]) stats.correct++;
      else stats.wrong.push(row.description);
    } else stats.unresolved++;
    if (suggestion.categoryId && suggestion.flowHint === 'expense' && suggestion.confidence === 'high') stats.high++;
  });
  expect(stats).toEqual({ evaluated: 38, suggested: 21, correct: 21, wrong: [], unresolved: 17, high: 15 });
});

it('keeps readable aliases, distinct payees, and owner-specific category preferences', () => {
  const categories = [{ id: 'food', name: 'Food' }, { id: 'retail', name: 'Shopping' }, { id: 'fun', name: 'Fun' }];
  const row = (description: string) => ({ direction: 'debit' as const, description });
  const rules = [{ id: '1', ownerId: 'a', merchantKey: 'zomato', categoryId: 'retail', blocked: false }];
  const first = createStatementCategorizer({ ownerId: 'a', categories, rules });
  const second = createStatementCategorizer({ ownerId: 'b', categories, rules });
  expect(first(row('UPI-ZOMATO MEDIA PRIVATE-******** PAYMENT'))).toMatchObject({ merchantName: 'Zomato', categoryId: 'retail' });
  expect(second(row('UPI/ZOMATO MEDIA PRIVATE LIMITED/PAYMENT'))).toMatchObject({ merchantName: 'Zomato', categoryId: 'food' });
  expect(second(row('UPI-AUTOPAY-JIOHOTSTAR-********'))).toMatchObject({ merchantName: 'JioHotstar', categoryId: 'fun' });
  expect(second(row('UPI-FOODKING HOSPITALITY-******'))).toMatchObject({ merchantName: 'Foodking Hospitality', categoryId: null });
  expect(second(row('UPI / LAUREL PHARMACY'))).toMatchObject({ categoryLabel: 'Health', categoryId: null });
  expect(second(row('UPI / NEHA PATEL')).merchantKey).not.toBe(second(row('UPI / NEHA PATIL')).merchantKey);
  expect(second({ description: 'SB Interest Credit', direction: 'credit' }).flowHint).toBe('income');
  expect(second({ description: 'FD maturity proceeds', direction: 'credit' }).flowHint).toBe('investment');
  expect(second(row('Own account transfer')).flowHint).toBe('transfer');
});
