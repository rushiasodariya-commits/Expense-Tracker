import { expect, it } from 'vitest';
import { parseStatement } from './parser';
import { createStatementCategorizer, type StatementCategorySuggestion } from './suggestions';

const names = {
  meal: 'Food', grocery: 'Groceries', ride: 'Transport', fuel: 'Fuel', movie: 'Entertainment',
  clothes: 'Shopping', school: 'Education', health: 'Healthcare', bill: 'Utilities',
};
type Category = keyof typeof names;
type Expected = Category | null;
type HoldoutCase = readonly [description: string, expected: Expected, flow?: StatementCategorySuggestion['flowHint'], direction?: 'credit'];

// These are separate from the regression narrations. Labels describe the synthetic
// payments' purpose, including purposes hidden from the engine by the bank memo.
const holdout: readonly HoldoutCase[] = [
  ['POS / DOMINO PIZZA / AUTH 228955', 'meal'],
  ['UPI/497123680306/BB DAILY/AXIS', 'grocery'],
  ['POS / RED BUS / 48910312', 'ride'],
  ['CARD/IOCL/1234/PUNE', 'fuel'],
  ['POS / INOX MOVIES / 7854908', 'movie'],
  ['POS / FSN E COMMERCE / 645239', 'clothes'],
  ['ECOM / BHARTI AIRTEL / 7204819', 'bill'],
  ['CARD / TATA ONE MG / POS', 'health'],
  ['CARD / COURSERA / Course fee', 'school'],
  ['UPI/531039842750/Saffron Junction/restaurant bill', 'meal', 'unresolved'],
  ['IMPS / NIMBA MEDICAL / hospital bill', 'health', 'unresolved'],
  ['UPI/541203884588/Arcadia Electric/electricity bill', 'bill', 'unresolved'],
  ['CARD / SWIGGY DINEOUT / 64129902', 'meal'],
  ['POS / Kaveri Arts / School fees', 'school'],
  ['POS / Old Mill Market / grocery store', 'grocery'],
  ['POS / Jade Theatre / cinema ticket', 'movie'],
  ['UPI/541557123994/Cedar Threads', 'clothes'],
  ['POS / Oakview Canteen / CUP TEA', 'meal'],
  ['POS / Sunny Minibus / LOCAL RIDE', 'ride'],
  ['POS / Orchard Drug Store / PURCHASE', 'health'],
  ['CARD / AMAZON INDIA / Order', null],
  ['UPI / Razorpay / ORDER', null, 'unresolved'],
  ['UPI / Paytm / gift received', null, 'unresolved', 'credit'],
  ['UPI / Google Pay / Mira paid for Netflix', null, 'unresolved'],
  ['UPI / AROHI DESAI / split bill', null, 'unresolved'],
  ['UPI / Samir Rao / return for cafe', null, 'unresolved', 'credit'],
  ['NEFT / S K TRADING / settlement', null, 'unresolved', 'credit'],
  ['CARD / Square Device / ambiguous order', null],
  ['CARD / TATA STARBUCKS / shoe order', null],
  ['UPI / PHONEPE / fixed deposit booking', null, 'investment'],
  ['NEFT / ACH RETURN / self transfer', null, 'transfer', 'credit'],
  ['NACH / ACH / mandate verification', null, 'verification'],
  ['CARD / RAPIDO / merchant refund', null, 'refund', 'credit'],
  ['CARD / SPOTIFY / CARD REVERSED', null, 'reversal', 'credit'],
];

it('scores independently labeled synthetic rows after statement normalization', () => {
  const parsed = parseStatement({
    name: 'Synthetic holdout',
    rows: [['Date', 'Narration', 'Debit', 'Credit'], ...holdout.map(([description, , , direction], index) =>
      ['2026-01-08', description, direction === 'credit' ? '' : String(210 + index), direction === 'credit' ? String(210 + index) : ''])],
  }, { headerRow: 0, date: 0, description: 1, debit: 2, credit: 3 });
  expect(parsed.issues).toEqual([]);
  expect(parsed.rows).toHaveLength(holdout.length);
  const categorize = createStatementCategorizer({ ownerId: 'synthetic', categories: Object.entries(names).map(([id, name]) =>
    ({ id, name, user_id: 'synthetic' })) });
  const stats = { expectedCategories: 0, suggestions: 0, correct: 0, wrong: [] as string[], unresolved: 0, checkedFlows: 0, flowErrors: [] as string[] };
  for (const [index, row] of parsed.rows.entries()) {
    const [description, label, flow] = holdout[index];
    const result = categorize(row);
    if (label) stats.expectedCategories++;
    if (result.categoryId === null) stats.unresolved++;
    else {
      stats.suggestions++;
      if (result.categoryId === label) stats.correct++;
      else stats.wrong.push(description);
    }
    if (flow) {
      stats.checkedFlows++;
      if (result.flowHint !== flow) stats.flowErrors.push(description);
    }
  }
  expect(stats).toEqual({ expectedCategories: 20, suggestions: 17, correct: 17, wrong: [], unresolved: 17, checkedFlows: 14, flowErrors: [] });
});
