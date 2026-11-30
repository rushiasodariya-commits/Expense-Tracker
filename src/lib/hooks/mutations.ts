import { useMutation, useQueryClient } from '@tanstack/react-query';
import { powerSync } from '../powersync/db';
import { getExpenseOwner } from '../supabase/client';
import { insertPosting, refreshLedger, validatePostingReferences, type Posting } from '../transactions';
import { MAX_POSTING, readNote, writeNote } from '../ledger';
import { v4 as uuidv4 } from 'uuid';

export function useMutations() {
  const queryClient = useQueryClient();

  const getUserId = async () => {
    const owner = await getExpenseOwner();
    if (!owner) throw new Error('Sign in to edit this workspace.');
    return owner;
  };

  // -- ACCOUNTS --
  const addAccount = useMutation({
    mutationFn: async ({ name, balanceCents }: { name: string; balanceCents: number }) => {
      const userId = await getUserId();
      await powerSync.execute(
        'INSERT INTO accounts (id, user_id, name, starting_balance_cents, is_hidden, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [uuidv4(), userId, name, balanceCents, 0, new Date().toISOString()]
      );
    },
    onSuccess: () => Promise.all([queryClient.invalidateQueries({ queryKey: ['accounts'] }), refreshLedger(queryClient)]),
  });

  const updateAccount = useMutation({
    mutationFn: async ({ id, name, balanceCents, isHidden }: { id: string; name?: string; balanceCents?: number; isHidden?: number }) => {
      if (name !== undefined && balanceCents !== undefined) {
        await powerSync.execute('UPDATE accounts SET name=?, starting_balance_cents=? WHERE id=?', [name, balanceCents, id]);
      } else if (name !== undefined) {
        await powerSync.execute('UPDATE accounts SET name=? WHERE id=?', [name, id]);
      } else if (isHidden !== undefined) {
        await powerSync.execute('UPDATE accounts SET is_hidden=? WHERE id=?', [isHidden, id]);
      }
    },
    onSuccess: () => Promise.all([queryClient.invalidateQueries({ queryKey: ['accounts'] }), refreshLedger(queryClient)]),
  });

  const deleteAccount = useMutation({
    mutationFn: async (id: string) => {
      await powerSync.writeTransaction(async tx => {
        if (await tx.getOptional('SELECT id FROM transactions WHERE account_id=? LIMIT 1', [id])) {
          throw new Error('Hide this account to keep its transaction history.');
        }
        if (await tx.getOptional('SELECT id FROM subscriptions WHERE account_id=? LIMIT 1', [id])) {
          throw new Error('Change the payment account on its subscriptions before deleting.');
        }
        if (await tx.getOptional('SELECT id FROM savings_activity WHERE account_id=? OR other_account_id=? LIMIT 1', [id, id])) {
          throw new Error('Hide this account to keep its savings history.');
        }
        if (await tx.getOptional('SELECT id FROM savings_goals WHERE account_id=? LIMIT 1', [id])) {
          throw new Error('Change the linked account on its savings goals before deleting.');
        }
        if (await tx.getOptional("SELECT trash.id FROM transaction_trash trash, json_each(trash.payload) leg WHERE json_extract(leg.value,'$.account_id')=? LIMIT 1", [id])) {
          throw new Error('Restore or remove the account’s Trash entries before deleting it.');
        }
        await tx.execute('DELETE FROM accounts WHERE id=?', [id]);
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
      void refreshLedger(queryClient);
    },
  });

  // -- CATEGORIES --
  const addCategory = useMutation({
    mutationFn: async ({ name, icon }: { name: string; icon: string }) => {
      const userId = await getUserId();
      await powerSync.execute(
        'INSERT INTO categories (id, user_id, name, icon, is_default_uncategorized, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [uuidv4(), userId, name, icon, 0, new Date().toISOString()]
      );
    },
    onSuccess: () => Promise.all([queryClient.invalidateQueries({ queryKey: ['categories'] }), refreshLedger(queryClient)]),
  });

  const updateCategory = useMutation({
    mutationFn: async ({ id, name, icon }: { id: string; name: string; icon: string }) => {
      await powerSync.execute('UPDATE categories SET name=?, icon=? WHERE id=?', [name, icon, id]);
    },
    onSuccess: () => Promise.all([queryClient.invalidateQueries({ queryKey: ['categories'] }), refreshLedger(queryClient)]),
  });

  const deleteCategory = useMutation({
    mutationFn: async ({ id, fallbackId }: { id: string; fallbackId: string }) => {
      const owner = await getUserId();
      await powerSync.writeTransaction(async tx => {
        const row = await tx.getOptional<{ is_default_uncategorized: number }>('SELECT is_default_uncategorized FROM categories WHERE id=? AND user_id=?', [id, owner]);
        if (!row || row.is_default_uncategorized || id === fallbackId) throw new Error('The default category is protected.');
        if (!await tx.getOptional('SELECT id FROM categories WHERE id=? AND user_id=? AND is_default_uncategorized=1', [fallbackId, owner])) throw new Error('The default category is unavailable.');
        const archived = await tx.getAll<{ id: string; payload: string }>(
          "SELECT DISTINCT trash.id,trash.payload FROM transaction_trash trash, json_each(trash.payload) leg WHERE json_extract(leg.value,'$.category_id')=?", [id]);
        for (const item of archived) {
          const postings: Posting[] = JSON.parse(item.payload);
          const payload = postings.map(posting => posting.category_id === id ? { ...posting, category_id: fallbackId } : posting);
          await tx.execute('UPDATE transaction_trash SET payload=? WHERE id=?', [JSON.stringify(payload), item.id]);
        }
        await tx.execute('UPDATE transactions SET category_id=? WHERE category_id=?', [fallbackId, id]);
        await tx.execute('UPDATE subscriptions SET category_id=? WHERE category_id=?', [fallbackId, id]);
        await tx.execute('UPDATE receipt_presets SET category_id=? WHERE category_id=?', [fallbackId, id]);
        await tx.execute("UPDATE shared_activity SET payload=json_set(payload,'$.category',?) WHERE json_extract(payload,'$.category')=?", [fallbackId, id]);
        await tx.execute("UPDATE events SET categories=(SELECT json_group_array(DISTINCT CASE WHEN value=? THEN ? ELSE value END) FROM json_each(events.categories)) WHERE EXISTS(SELECT 1 FROM json_each(events.categories) WHERE value=?)", [id, fallbackId, id]);
        await tx.execute(`UPDATE budget_categories SET category_id=? WHERE category_id=? AND NOT EXISTS (
          SELECT 1 FROM budget_categories other WHERE other.budget_id=budget_categories.budget_id AND other.category_id=?)`, [fallbackId, id, fallbackId]);
        await tx.execute('DELETE FROM budget_categories WHERE category_id=?', [id]);
        await tx.execute('DELETE FROM categories WHERE id=?', [id]);
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['categories'] });
      void queryClient.invalidateQueries({ queryKey: ['budgets'] });
      void queryClient.invalidateQueries({ queryKey: ['receipt_presets'] });
      void refreshLedger(queryClient);
    },
  });

  // -- BUDGETS --
  const addBudget = useMutation({
    mutationFn: async ({ name, targetCents, isPrimary, categoryIds }: { name: string; targetCents: number; isPrimary: boolean; categoryIds: string[] }) => {
      if (!name.trim() || !Number.isSafeInteger(targetCents) || targetCents <= 0 || targetCents > MAX_POSTING) throw new Error('Enter a name and a valid budget target.');
      const userId = await getUserId();
      const budgetId = uuidv4();
      await powerSync.writeTransaction(async tx => {
        if (isPrimary) await tx.execute('UPDATE budgets SET is_primary=0 WHERE user_id=? AND is_primary=1', [userId]);
        await tx.execute('INSERT INTO budgets (id,user_id,name,target_amount_cents,is_primary,created_at) VALUES (?,?,?,?,?,?)',
          [budgetId, userId, name.trim(), targetCents, isPrimary ? 1 : 0, new Date().toISOString()]);
        for (const catId of new Set(categoryIds)) {
          if (!await tx.getOptional('SELECT id FROM categories WHERE id=? AND user_id=?', [catId, userId])) throw new Error('A selected category is unavailable.');
          await tx.execute('INSERT INTO budget_categories (id,budget_id,category_id,modifier) VALUES (?,?,?,?)', [uuidv4(), budgetId, catId, 1.0]);
        }
      });
    },
    onSuccess: () => Promise.all([queryClient.invalidateQueries({ queryKey: ['budgets'] }), refreshLedger(queryClient)]),
  });

  const deleteBudget = useMutation({
    mutationFn: async (id: string) => {
      await powerSync.writeTransaction(async tx => {
        await tx.execute('DELETE FROM budget_categories WHERE budget_id=?', [id]);
        await tx.execute('DELETE FROM budgets WHERE id=?', [id]);
      });
    },
    onSuccess: () => Promise.all([queryClient.invalidateQueries({ queryKey: ['budgets'] }), refreshLedger(queryClient)]),
  });

  // -- PRESETS --
  const addPreset = useMutation({
    mutationFn: async ({ vendor, amountCents, categoryId, note }: { vendor: string; amountCents: number | null; categoryId: string | null; note: string }) => {
      const userId = await getUserId();
      await powerSync.execute(
        'INSERT INTO receipt_presets (id, user_id, vendor, amount_cents, category_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [uuidv4(), userId, vendor, amountCents, categoryId, note, new Date().toISOString()]
      );
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['receipt_presets'] }),
  });

  const updatePreset = useMutation({
    mutationFn: async ({ id, vendor, amountCents, categoryId, note }: { id: string; vendor: string; amountCents: number | null; categoryId: string | null; note: string }) => {
      await powerSync.execute(
        'UPDATE receipt_presets SET vendor=?, amount_cents=?, category_id=?, note=? WHERE id=?',
        [vendor, amountCents, categoryId, note, id]
      );
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['receipt_presets'] }),
  });

  const deletePreset = useMutation({
    mutationFn: async (id: string) => {
      await powerSync.execute('DELETE FROM receipt_presets WHERE id=?', [id]);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['receipt_presets'] }),
  });

  // -- DEBTS --
  const settleDebt = useMutation({
    mutationFn: async (debtId: string) => {
      const owner = await getUserId();
      await powerSync.writeTransaction(async tx => {
        const debt = await tx.getOptional<{ balance_remaining_cents: number }>('SELECT balance_remaining_cents FROM debts WHERE id=? AND user_id=? AND settled_at IS NULL', [debtId, owner]);
        const source = await tx.getOptional<Posting>("SELECT * FROM transactions WHERE debt_id=? AND user_id=? AND type='expense' ORDER BY created_at LIMIT 1", [debtId, owner]);
        if (!debt || !source || debt.balance_remaining_cents <= 0) throw new Error('There is no remaining loan to write off.');
        const now = new Date().toISOString();
        const note = readNote(source.note);
        note.fields['write-off'] = [now + ',' + debt.balance_remaining_cents];
        await tx.execute('UPDATE transactions SET note=? WHERE id=? AND user_id=?', [writeNote(note.text, note.fields), source.id, owner]);
        await tx.execute('UPDATE debts SET settled_at=?,balance_remaining_cents=0 WHERE id=? AND user_id=?', [now, debtId, owner]);
      });
    },
    onSuccess: () => refreshLedger(queryClient),
  });

  const recordRepayment = useMutation({
    mutationFn: async ({
      debtId, amountCents, accountId, userId, note,
    }: { debtId: string; amountCents: number; accountId: string; userId: string; note?: string }) => {
      if (userId !== await getUserId()) throw new Error('The workspace changed.');
      await powerSync.writeTransaction(async tx => {
        const debt = await tx.getOptional<{ borrower_name: string; balance_remaining_cents: number }>(
          'SELECT borrower_name,balance_remaining_cents FROM debts WHERE id=? AND user_id=? AND settled_at IS NULL', [debtId, userId]);
        if (!debt || amountCents > debt.balance_remaining_cents) throw new Error('Repayment exceeds the outstanding amount.');
        const now = new Date().toISOString();
        const posting: Posting = { id: uuidv4(), user_id: userId, amount_cents: amountCents, type: 'income', occurred_at: now,
          created_at: now, account_id: accountId, category_id: null, debt_id: debtId, note: note?.trim() || 'Loan repayment from ' + debt.borrower_name };
        await validatePostingReferences(tx, posting, true);
        await insertPosting(tx, posting);
        const remaining = debt.balance_remaining_cents - amountCents;
        await tx.execute('UPDATE debts SET balance_remaining_cents=?,settled_at=? WHERE id=? AND user_id=?',
          [remaining, remaining === 0 ? now : null, debtId, userId]);
      });
    },
    onSuccess: () => {
      void refreshLedger(queryClient);
    },
  });

  // -- DANGER ZONE --
  const wipeData = useMutation({
    mutationFn: async (scope: 'transactions' | 'all') => {
      const owner = await getUserId();
      await powerSync.writeTransaction(async tx => {
        const linked = await tx.getOptional('SELECT id FROM shared_activity WHERE user_id=? UNION ALL SELECT id FROM savings_activity WHERE user_id=? UNION ALL SELECT id FROM event_links WHERE user_id=? UNION ALL SELECT id FROM receipts WHERE user_id=? AND (removed=0 OR uploaded<>0) LIMIT 1', [owner, owner, owner, owner]);
        if (linked) throw new Error('Bulk deletion is unavailable for workspaces with linked records. Manage individual entries from their ledger, event or receipt view.');
        if (scope === 'transactions' && await tx.getOptional(`SELECT id FROM transactions WHERE user_id=? AND
          (debt_id IS NOT NULL OR instr(note,'[subscription:')>0 OR instr(note,'[reconcile:')>0) LIMIT 1`, [owner])) {
          throw new Error('Transaction-only deletion would break repayment, reconciliation or subscription history.');
        }
        if (scope === 'all' && await tx.getOptional('SELECT id FROM transaction_trash WHERE user_id=? UNION ALL SELECT id FROM receipt_presets WHERE user_id=? LIMIT 1', [owner, owner])) {
          throw new Error('Review your Trash and receipt presets before removing their accounts and categories.');
        }
        if (scope === 'all' && await tx.getOptional('SELECT id FROM savings_goals WHERE user_id=? UNION ALL SELECT id FROM events WHERE user_id=? UNION ALL SELECT id FROM friend_legacy_links WHERE user_id=? LIMIT 1', [owner, owner, owner])) {
          throw new Error('Bulk deletion would break existing savings, events or friend links.');
        }
        await tx.execute('DELETE FROM transactions WHERE user_id=?', [owner]);
        if (scope === 'all') {
          await tx.execute('DELETE FROM budget_categories WHERE budget_id IN (SELECT id FROM budgets WHERE user_id=?)', [owner]);
          for (const table of ['budgets', 'subscriptions', 'debts', 'accounts']) await tx.execute('DELETE FROM ' + table + ' WHERE user_id=?', [owner]);
          await tx.execute('DELETE FROM categories WHERE user_id=? AND is_default_uncategorized=0', [owner]);
        }
      });
    },
    onSuccess: () => queryClient.invalidateQueries(),
  });

  return {
    addAccount, updateAccount, deleteAccount,
    addCategory, updateCategory, deleteCategory,
    addBudget, deleteBudget,
    addPreset, updatePreset, deletePreset,
    settleDebt, recordRepayment,
    wipeData
  };
}
