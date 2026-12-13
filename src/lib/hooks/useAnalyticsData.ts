import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useOwnerStore } from '../ownerPreferences';
import { powerSync } from '../powersync/db';
import { analyticsDateFilter, shiftCalendarDay, type RangeWindow } from '../analyticsRange';
import { ledgerDayStart, ledgerTimezone, localDate, PERSONAL_SPEND, SIGNED_SPEND } from '../ledger';

export function useLedgerToday() {
  const [today, setToday] = useState(() => localDate());

  useEffect(() => {
    let timer: number;
    function refresh() {
      window.clearTimeout(timer);
      const now = new Date();
      const day = localDate(now);
      setToday(day);
      const midnight = ledgerDayStart(shiftCalendarDay(day, 1));
      timer = window.setTimeout(refresh, midnight.getTime() - now.getTime());
    }
    refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);

  return ledgerDayStart(today);
}

interface SpendEntry {
  occurred_at: string;
  category: string;
  amount_cents: number;
}

const dayLabel = new Intl.DateTimeFormat('en-GB', { timeZone: ledgerTimezone, month: 'short', day: 'numeric' });
const dayYearLabel = new Intl.DateTimeFormat('en-GB', { timeZone: ledgerTimezone, month: 'short', day: 'numeric', year: '2-digit' });

export interface TrendPoint {
  date: string;
  label: string;
  amounts: Map<string, number>;
  total: number;
}

export function useSpendTrends(window: RangeWindow) {
  const dates = analyticsDateFilter(window);
  const owner = useOwnerStore(state => state.owner);
  return useQuery({
    enabled: !!owner,
    queryKey: ['analytics', 'spendTrends', owner, window.startUtc, window.endUtc],
    queryFn: async () => {
      // The same category IDs as the report keep renamed categories and user colors linked.
      const entries = await powerSync.getAll<SpendEntry>(
        `SELECT t.occurred_at, COALESCE(t.category_id,'') as category, ${SIGNED_SPEND} as amount_cents
         FROM transactions t
         WHERE t.user_id=? AND ${PERSONAL_SPEND} AND ${dates.sql}`, [owner, ...dates.values]
      );
      const amounts = new Map<string, Map<string, number>>();
      for (const entry of entries) {
        const day = localDate(new Date(entry.occurred_at));
        const totals = amounts.get(day) ?? new Map<string, number>();
        totals.set(entry.category, (totals.get(entry.category) ?? 0) + entry.amount_cents);
        amounts.set(day, totals);
      }
      const firstDay = window.startDay ?? [...amounts.keys()].sort()[0];
      const label = firstDay?.slice(0, 4) === window.endDay.slice(0, 4) ? dayLabel : dayYearLabel;
      const daily: TrendPoint[] = [];
      const weekly: TrendPoint[] = [];
      for (let date = firstDay; date && date <= window.endDay; date = shiftCalendarDay(date, 1)) {
        const today = amounts.get(date) ?? new Map<string, number>();
        const total = [...today.values()].reduce((sum, value) => sum + value, 0);
        if (daily.length % 7 === 0) {
          const end = shiftCalendarDay(date, 6);
          const range = label.formatRange(ledgerDayStart(date), ledgerDayStart(end > window.endDay ? window.endDay : end));
          weekly.push({ date, label: range, amounts: new Map(), total: 0 });
        }
        daily.push({ date, label: label.format(ledgerDayStart(date)), amounts: today, total });
        const week = weekly[weekly.length - 1];
        week.total += total;
        for (const [id, amount] of today) week.amounts.set(id, (week.amounts.get(id) ?? 0) + amount);
      }
      return { daily, weekly };
    },
  });
}
