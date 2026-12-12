import { useQuery } from '@tanstack/react-query';
import { powerSync } from '../powersync/db';
import type { Database } from '../powersync/schema';
import { analyticsDateFilter, type RangeWindow } from '../analyticsRange';

export function useBudgets() {
  return useQuery({
    queryKey: ['budgets'],
    queryFn: async () => {
      return powerSync.getAll<Database['budgets']>('SELECT * FROM budgets ORDER BY is_primary DESC, created_at ASC');
    },
  });
}

export function useAccounts(includeHidden = false) {
  return useQuery({
    queryKey: ['accounts', includeHidden],
    queryFn: async () => {
      const q = includeHidden 
        ? 'SELECT * FROM accounts ORDER BY created_at ASC'
        : 'SELECT * FROM accounts WHERE is_hidden = 0 ORDER BY created_at ASC';
      return powerSync.getAll<Database['accounts']>(q);
    },
  });
}

export function useCategories() {
  return useQuery({
    queryKey: ['categories'],
    queryFn: async () => {
      return powerSync.getAll<Database['categories']>('SELECT * FROM categories ORDER BY name ASC');
    },
  });
}

export function useRecentTransactions(limit = 5) {
  return useQuery({
    queryKey: ['transactions', 'recent', limit],
    queryFn: async () => {
      return powerSync.getAll<Database['transactions'] & { category_name?: string; category_icon?: string; account_name?: string }>(
        `SELECT t.*, c.name as category_name, c.icon as category_icon, a.name as account_name 
         FROM transactions t 
         LEFT JOIN categories c ON t.category_id = c.id
         LEFT JOIN accounts a ON t.account_id = a.id
         ORDER BY t.occurred_at DESC LIMIT ?`,
        [limit]
      );
    },
  });
}

export function useTransactions(window: RangeWindow) {
  const dates = analyticsDateFilter(window);
  return useQuery({
    queryKey: ['transactions', 'analytics', window.startUtc, window.endUtc],
    queryFn: async () => {
      return powerSync.getAll<Database['transactions'] & { category_name?: string; category_icon?: string; account_name?: string }>(
        `SELECT t.*, c.name as category_name, c.icon as category_icon, a.name as account_name
         FROM transactions t
         LEFT JOIN categories c ON t.category_id = c.id
         LEFT JOIN accounts a ON t.account_id = a.id
         WHERE ${dates.sql}
         ORDER BY julianday(t.occurred_at) DESC, t.id`, dates.values
      );
    },
  });
}

export function useReceiptPresets() {
  return useQuery({
    queryKey: ['receipt_presets'],
    queryFn: async () => {
      return powerSync.getAll<Database['receipt_presets']>('SELECT * FROM receipt_presets ORDER BY created_at DESC');
    },
  });
}

export function useDebts() {
  return useQuery({
    queryKey: ['debts'],
    queryFn: async () => {
      return powerSync.getAll<any>(
        `SELECT d.*, t.account_id, t.occurred_at as lent_at, t.note,
          CASE WHEN d.balance_remaining_cents<0 OR d.original_amount_cents<0 OR t.type='income' THEN -1 ELSE 1 END AS direction
         FROM debts d
         LEFT JOIN transactions t ON t.id = (SELECT first.id FROM transactions first
           WHERE first.debt_id = d.id AND first.user_id = d.user_id
           ORDER BY julianday(first.occurred_at), julianday(first.created_at), first.id LIMIT 1)
         WHERE NOT EXISTS (SELECT 1 FROM transactions split WHERE split.user_id=d.user_id AND split.debt_id=d.id
           AND (instr(split.note,'[split:')>0 OR instr(split.note,'[friend-paid:' || d.id || ']')>0))
         ORDER BY d.settled_at ASC, d.created_at DESC`
      );
    },
  });
}
