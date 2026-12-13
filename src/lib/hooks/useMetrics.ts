import { useQuery } from '@tanstack/react-query';
import { powerSync } from '../powersync/db';
import { CASH_MOVEMENT, currentMonth, PERSONAL_INCOME, PERSONAL_SPEND, SIGNED_SPEND, weightedBudgetAmount } from '../ledger';

export function useAccountBalance(accountId: string | null) {
  return useQuery({
    queryKey: ['metrics', 'accountBalance', accountId],
    enabled: !!accountId,
    queryFn: async () => (await powerSync.getOptional<{ balance: number }>(
      `SELECT COALESCE(starting_balance_cents,0) + COALESCE(SUM(${CASH_MOVEMENT}),0) AS balance FROM accounts a
       LEFT JOIN transactions t ON a.id=t.account_id AND a.user_id=t.user_id WHERE a.id=? GROUP BY a.id`, [accountId]))?.balance ?? null,
  });
}

export function useTotalLiquid() {
  return useQuery({
    queryKey: ['metrics', 'totalLiquid'],
    queryFn: async () => (await powerSync.get<{ total: number }>(
      `SELECT COALESCE((SELECT SUM(starting_balance_cents) FROM accounts WHERE COALESCE(is_hidden,0)=0),0) +
       COALESCE((SELECT SUM(${CASH_MOVEMENT}) FROM transactions t
         JOIN accounts a ON a.id=t.account_id AND a.user_id=t.user_id WHERE COALESCE(a.is_hidden,0)=0),0) -
       COALESCE((SELECT SUM(s.delta_cents) FROM savings_activity s JOIN accounts a ON a.id=s.account_id AND a.user_id=s.user_id
         WHERE COALESCE(a.is_hidden,0)=0),0) AS total`)).total,
  });
}

export function useMonthlyCashflow() {
  const { start, end } = currentMonth();
  return useQuery({
    queryKey: ['metrics', 'monthly', start],
    queryFn: () => powerSync.get<{ income: number; expense: number }>(
      `SELECT COALESCE(SUM(CASE WHEN ${PERSONAL_INCOME} THEN t.amount_cents ELSE 0 END),0) AS income,
       COALESCE(SUM(CASE WHEN ${PERSONAL_SPEND} THEN ${SIGNED_SPEND} ELSE 0 END),0) AS expense
       FROM transactions t WHERE julianday(t.occurred_at) >= julianday(?) AND julianday(t.occurred_at) < julianday(?)`,
      [start, end]),
  });
}

export function useBudgetMetrics(budgetId: string | null) {
  const { start, end } = currentMonth();
  return useQuery({
    queryKey: ['metrics', 'budget', budgetId, start],
    enabled: !!budgetId,
    queryFn: async () => {
      const budget = await powerSync.getOptional<{ target_amount_cents: number }>('SELECT target_amount_cents FROM budgets WHERE id = ?', [budgetId]);
      const links = await powerSync.getAll<{ category_id: string; modifier: number }>(
        'SELECT category_id, modifier FROM budget_categories WHERE budget_id = ?', [budgetId]);
      const amounts = await powerSync.getAll<{ category_id: string | null; amount: number }>(
        `SELECT t.category_id, SUM(${SIGNED_SPEND}) AS amount
         FROM transactions t WHERE ${PERSONAL_SPEND}
         AND julianday(t.occurred_at) >= julianday(?) AND julianday(t.occurred_at) < julianday(?) GROUP BY t.category_id`, [start, end]);
      const modifiers = new Map(links.map(link => [link.category_id, link.modifier]));
      const contributions = amounts.map(row => {
        const weight = links.length ? modifiers.get(row.category_id ?? '') ?? 0 : 1;
        return { ...row, weight, counted: weightedBudgetAmount(row.amount, weight) };
      });
      const spent = contributions.reduce((sum, row) => sum + row.counted, 0);
      const target = budget?.target_amount_cents ?? 0;
      return { target, spent, safeToSpend: target - spent, contributions };
    },
  });
}
