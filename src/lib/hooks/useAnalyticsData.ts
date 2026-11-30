import { useQuery } from '@tanstack/react-query';
import { powerSync } from '../powersync/db';
import { format, eachDayOfInterval, subDays, subMonths, startOfDay, endOfDay } from 'date-fns';
import { ledgerDayStart, localDate, PERSONAL_SPEND, SIGNED_SPEND } from '../ledger';

export type DateRange = '7d' | '30d' | '3m' | '6m' | 'all';

export function getRangeWindow(range: DateRange, offset = 0, date = new Date()): { startUtc: string; endUtc: string, start: Date, end: Date } {
  const now = new Date(localDate(date) + 'T12:00:00');
  let start: Date;
  let end: Date;

  switch (range) {
    case '7d':
      end = endOfDay(subDays(now, offset * 7));
      start = startOfDay(subDays(now, (offset + 1) * 7 - 1));
      break;
    case '30d':
      end = endOfDay(subDays(now, offset * 30));
      start = startOfDay(subDays(now, (offset + 1) * 30 - 1));
      break;
    case '3m':
      end = endOfDay(offset ? subDays(subMonths(now, offset * 3), 1) : now);
      start = startOfDay(subMonths(now, (offset + 1) * 3));
      break;
    case '6m':
      end = endOfDay(offset ? subDays(subMonths(now, offset * 6), 1) : now);
      start = startOfDay(subMonths(now, (offset + 1) * 6));
      break;
    case 'all':
      start = new Date('2000-01-01T00:00:00');
      end = endOfDay(now);
      break;
  }
  return {
    startUtc: ledgerDayStart(format(start, 'yyyy-MM-dd')).toISOString(),
    endUtc: new Date(ledgerDayStart(format(end, 'yyyy-MM-dd')).getTime() + 86_400_000 - 1).toISOString(),
    start,
    end,
  };
}

export function useCategorySpend(range: DateRange = '30d', offset: number = 0) {
  const { startUtc, endUtc } = getRangeWindow(range, offset);
  return useQuery({
    queryKey: ['analytics', 'categorySpend', range, startUtc, endUtc],
    queryFn: async () => {
      const result = await powerSync.getAll<any>(
        `SELECT COALESCE(c.name,'Uncategorized') as category, c.icon as icon, SUM(${SIGNED_SPEND}) as total
         FROM transactions t
         LEFT JOIN categories c ON t.category_id = c.id
         WHERE ${PERSONAL_SPEND} AND julianday(t.occurred_at) >= julianday(?) AND julianday(t.occurred_at) <= julianday(?)
         GROUP BY COALESCE(c.name,'Uncategorized')
         ORDER BY total DESC`,
        [startUtc, endUtc]
      );
      return result.map((r: any) => ({ ...r, total: r.total }));
    }
  });
}

export function useDailySpend(range: DateRange = '30d', offset: number = 0) {
  const { startUtc, endUtc, start, end } = getRangeWindow(range, offset);

  return useQuery({
    queryKey: ['analytics', 'dailySpend', range, startUtc, endUtc],
    queryFn: async () => {
      const txs = await powerSync.getAll<any>(
        `SELECT t.occurred_at, 'category:' || COALESCE(c.name,'Uncategorized') as category, ${SIGNED_SPEND} as amount_cents
         FROM transactions t
         LEFT JOIN categories c ON t.category_id = c.id
         WHERE ${PERSONAL_SPEND} AND julianday(t.occurred_at) >= julianday(?) AND julianday(t.occurred_at) <= julianday(?)`,
        [startUtc, endUtc]
      );

      let effectiveStart = start;
      if (range === 'all' && txs.length > 0) {
        const earliest = txs.reduce((min: string, t: any) => t.occurred_at < min ? t.occurred_at : min, txs[0].occurred_at);
        effectiveStart = new Date(localDate(new Date(earliest)) + 'T00:00:00');
      }

      const categories = [...new Set(txs.map((t: any) => t.category))] as string[];
      const days = eachDayOfInterval({ start: effectiveStart, end: end });

      const data = days.map((day: any) => {
        const dateStr = format(day, 'yyyy-MM-dd');
        const dayData: any = { date: dateStr };
        categories.forEach(c => { dayData[c] = 0; });
        txs.forEach((tx: any) => {
          const txDate = localDate(new Date(tx.occurred_at));
          if (txDate === dateStr) {
            dayData[tx.category] = (dayData[tx.category] || 0) + tx.amount_cents;
          }
        });
        return dayData;
      });

      return { data, categories };
    }
  });
}

export function useWeeklySpend(range: DateRange = '30d', offset: number = 0) {
  const { startUtc, endUtc, start, end } = getRangeWindow(range, offset);

  return useQuery({
    queryKey: ['analytics', 'weeklySpend', range, startUtc, endUtc],
    queryFn: async () => {
      const txs = await powerSync.getAll<any>(
        `SELECT t.occurred_at, 'category:' || COALESCE(c.name,'Uncategorized') as category, ${SIGNED_SPEND} as amount_cents
         FROM transactions t
         LEFT JOIN categories c ON t.category_id = c.id
         WHERE ${PERSONAL_SPEND} AND julianday(t.occurred_at) >= julianday(?) AND julianday(t.occurred_at) <= julianday(?)`,
        [startUtc, endUtc]
      );

      let effectiveStart = start;
      if (range === 'all' && txs.length > 0) {
        const earliest = txs.reduce((min: string, t: any) => t.occurred_at < min ? t.occurred_at : min, txs[0].occurred_at);
        effectiveStart = new Date(localDate(new Date(earliest)) + 'T00:00:00');
      }

      const categories = [...new Set(txs.map((t: any) => t.category))] as string[];
      const days = eachDayOfInterval({ start: effectiveStart, end: end });

      const weeks: any[] = [];
      const isMultiYear = effectiveStart.getFullYear() !== end.getFullYear();
      for (let i = 0; i < days.length; i += 7) {
        const weekDays = days.slice(i, i + 7);
        const startDay = format(weekDays[0], isMultiYear ? 'MMM d, yy' : 'MMM d');
        const endDay = format(weekDays[weekDays.length - 1], isMultiYear ? 'MMM d, yy' : 'MMM d');
        const weekLabel = startDay;
        const weekData: any = {
          week: format(weekDays[0], 'yyyy-MM-dd'),
          label: weekLabel,
          rangeLabel: `${startDay} - ${endDay}`,
        };
        categories.forEach(c => { weekData[c] = 0; });
        weekDays.forEach(day => {
          const dateStr = format(day, 'yyyy-MM-dd');
          txs.forEach((tx: any) => {
            if (localDate(new Date(tx.occurred_at)) === dateStr) {
              weekData[tx.category] = (weekData[tx.category] || 0) + tx.amount_cents;
            }
          });
        });
        weeks.push(weekData);
      }

      return { data: weeks, categories };
    }
  });
}
