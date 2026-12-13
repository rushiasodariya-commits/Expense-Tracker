import { powerSync } from './powersync/db';
import { demoOwnerId } from './owner';

export async function seedDemo() {
  await powerSync.writeTransaction(async tx => {
    if (await tx.getOptional('SELECT id FROM user_settings WHERE id = ?', [demoOwnerId])) return;
    const now = new Date();
    const iso = now.toISOString();
    const categories = [
      ['food', 'Food', 'Utensils'], ['travel', 'Travel', 'Car'], ['snacks', 'Snacks', 'Coffee'],
      ['shopping', 'Shopping', 'ShoppingBag'], ['college', 'College', 'GraduationCap'],
      ['grocery', 'Grocery', 'ShoppingCart'], ['fun', 'Fun', 'Gamepad2'], ['other', 'Other', 'Ellipsis'],
    ];
    await tx.execute('INSERT INTO user_settings (id,user_id,base_currency,has_seen_tutorial,created_at) VALUES (?,?,?,?,?)', [demoOwnerId, demoOwnerId, 'INR', 1, iso]);
    for (const [id, name, balance] of [['upi', 'Bank', 1023000], ['cash', 'Cash', 450000], ['bank', 'Savings', 235000]]) {
      await tx.execute('INSERT INTO accounts (id,user_id,name,starting_balance_cents,is_hidden,created_at) VALUES (?,?,?,?,0,?)', [id, demoOwnerId, name, balance, iso]);
    }
    for (const [id, name, icon] of categories) {
      await tx.execute('INSERT INTO categories (id,user_id,name,icon,is_default_uncategorized,created_at) VALUES (?,?,?,?,?,?)', [id, demoOwnerId, name, icon, id === 'other' ? 1 : 0, iso]);
    }
    await tx.execute('INSERT INTO budgets (id,user_id,name,target_amount_cents,is_primary,created_at) VALUES (?,?,?,?,1,?)', ['monthly', demoOwnerId, 'Monthly budget', 1000000, iso]);
    for (const [id, name, amount] of [
      ['debt-a', 'Asha', 45000], ['debt-b', 'Dev', 39000], ['debt-c', 'Kiran', 23000], ['debt-d', 'Mira', 17000],
      ['pay-a', 'Dina', -15000], ['pay-b', 'Nikhil', -30000],
    ] as const) {
      const original = id === 'debt-a' ? amount + 50000 : Math.abs(amount);
      await tx.execute('INSERT INTO debts (id,user_id,borrower_name,original_amount_cents,balance_remaining_cents,created_at) VALUES (?,?,?,?,?,?)', [id, demoOwnerId, name, original, amount, iso]);
    }
    const rows = [
      ['lunch', 'expense', 12000, 'upi', 'food', null, 'Canteen [method:UPI]'],
      ['cab', 'expense', 35000, 'upi', 'travel', null, 'Cab to Panjim [method:UPI]'],
      ['repayment', 'income', 50000, 'bank', null, 'debt-a', 'Friend repayment [method:Bank]'],
      ['supplies', 'expense', 753000, 'bank', 'shopping', null, 'School supplies'],
      ['allowance', 'income', 1500000, 'bank', null, null, 'Monthly deposit'],
      ['friend-food', 'expense', 15000, null, 'food', 'pay-a', 'Lunch share [friend-paid:pay-a]'],
      ['friend-movie', 'expense', 30000, null, 'fun', 'pay-b', 'Movie share [friend-paid:pay-b]'],
      // Include the advance so the demo ledger can distinguish a repayment from borrowing.
      ['advance', 'expense', 95000, 'bank', null, 'debt-a', 'Advance to Asha'],
    ];
    for (const [index, row] of rows.entries()) {
      const [id, type, amount, account, category, debt, note] = row;
      const occurred = new Date(Math.max(new Date(now.getFullYear(), now.getMonth(), 1).getTime(), now.getTime() - 60000 * index)).toISOString();
      await tx.execute('INSERT INTO transactions (id,user_id,type,amount_cents,account_id,category_id,debt_id,note,occurred_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        [id, demoOwnerId, type, amount, account, category, debt, note, occurred, iso]);
    }
  });
}
