import { ledgerDayStart, PERSONAL_INCOME, PERSONAL_SPEND, SIGNED_SPEND } from '../ledger';
import { powerSync } from '../powersync/db';

export function calendarMonth(month: string) {
  const first = new Date(month + '-01T12:00:00Z');
  const year = first.getUTCFullYear();
  const index = first.getUTCMonth();
  return {
    first,
    shift: (offset: number) => new Date(Date.UTC(year, index + offset, 1, 12)).toISOString().slice(0, 7),
    count: new Date(Date.UTC(year, index + 1, 0, 12)).getUTCDate(),
    offset: (first.getUTCDay() + 6) % 7,
  };
}

export function dailyLedgerTotals(owner: string, month: string) {
  const next = calendarMonth(month).shift(1);
  return powerSync.getAll<{ day: string; spent: number; income: number }>(
    `SELECT date(t.occurred_at,'+330 minutes') AS day,
     SUM(CASE WHEN ${PERSONAL_SPEND} THEN ${SIGNED_SPEND} ELSE 0 END) AS spent,
     SUM(CASE WHEN ${PERSONAL_INCOME} THEN t.amount_cents ELSE 0 END) AS income
     FROM transactions t WHERE t.user_id=? AND julianday(t.occurred_at)>=julianday(?) AND julianday(t.occurred_at)<julianday(?) GROUP BY day`,
    [owner, ledgerDayStart(month + '-01').toISOString(), ledgerDayStart(next + '-01').toISOString()]);
}
