import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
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

interface CategorySpend {
  category: string;
  icon: string | null;
  total: number;
}

export function useCategorySpend(window: RangeWindow, enabled: boolean) {
  const dates = analyticsDateFilter(window);
  return useQuery({
    enabled,
    queryKey: ['analytics', 'categorySpend', window.startUtc, window.endUtc],
    queryFn: () => powerSync.getAll<CategorySpend>(
      `SELECT COALESCE(c.name,'Uncategorized') as category, c.icon as icon, SUM(${SIGNED_SPEND}) as total
       FROM transactions t
       LEFT JOIN categories c ON t.category_id = c.id
       WHERE ${PERSONAL_SPEND} AND ${dates.sql}
       GROUP BY COALESCE(c.name,'Uncategorized')
       ORDER BY total DESC`, dates.values
    ),
  });
}

interface SpendEntry {
  occurred_at: string;
  category: string;
  amount_cents: number;
}

const dayLabel = new Intl.DateTimeFormat('en-US', { timeZone: ledgerTimezone, month: 'short', day: 'numeric' });
const dayYearLabel = new Intl.DateTimeFormat('en-US', { timeZone: ledgerTimezone, month: 'short', day: 'numeric', year: '2-digit' });

export function useSpendTrends(window: RangeWindow, enabled: boolean) {
  const dates = analyticsDateFilter(window);
  return useQuery({
    enabled,
    queryKey: ['analytics', 'spendTrends', window.startUtc, window.endUtc],
    queryFn: async () => {
      const entries = await powerSync.getAll<SpendEntry>(
        `SELECT t.occurred_at, 'category:' || COALESCE(c.name,'Uncategorized') as category, ${SIGNED_SPEND} as amount_cents
         FROM transactions t
         LEFT JOIN categories c ON t.category_id = c.id
         WHERE ${PERSONAL_SPEND} AND ${dates.sql}`, dates.values
      );
      const categories = [...new Set(entries.map(entry => entry.category))];
      const amounts = new Map<string, Record<string, number>>();
      for (const entry of entries) {
        const day = localDate(new Date(entry.occurred_at));
        const totals = amounts.get(day) ?? {};
        totals[entry.category] = (totals[entry.category] ?? 0) + entry.amount_cents;
        amounts.set(day, totals);
      }
      const blank = Object.fromEntries(categories.map(category => [category, 0]));
      const firstDay = window.startDay ?? [...amounts.keys()].sort()[0];
      const daily = [];
      for (let day = firstDay; day && day <= window.endDay; day = shiftCalendarDay(day, 1)) {
        daily.push({ date: day, amounts: { ...blank, ...amounts.get(day) } });
      }

      const label = firstDay?.slice(0, 4) === window.endDay.slice(0, 4) ? dayLabel : dayYearLabel;
      const weekly = [];
      for (let index = 0; index < daily.length; index += 7) {
        const days = daily.slice(index, index + 7);
        const start = days[0].date;
        const end = days[days.length - 1].date;
        const totals = { ...blank };
        for (const day of days) {
          for (const category of categories) totals[category] += day.amounts[category];
        }
        const startLabel = label.format(ledgerDayStart(start));
        weekly.push({ week: start, label: startLabel, rangeLabel: `${startLabel} - ${label.format(ledgerDayStart(end))}`, ...totals });
      }
      return { categories, daily: daily.map(({ date, amounts }) => ({ date, ...amounts })), weekly };
    },
  });
}
