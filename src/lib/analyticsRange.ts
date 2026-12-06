import { ledgerDayStart, ledgerTimezone, localDate } from './ledger';

export type DateRange = '7d' | 'month' | '3m' | '6m' | 'all';
export const defaultDateRange: DateRange = 'month';
export const dateRanges: { label: string; value: DateRange }[] = [
  { label: '7D', value: '7d' },
  { label: 'This Month', value: 'month' },
  { label: '3M', value: '3m' },
  { label: '6M', value: '6m' },
  { label: 'All', value: 'all' },
];

const monthCounts = { month: 1, '3m': 3, '6m': 6 };
const dayMilliseconds = 86_400_000;
const dayKey = (date: Date) => date.toISOString().slice(0, 10);

export interface RangeWindow {
  startDay: string | null;
  endDay: string;
  startUtc: string | null;
  endUtc: string;
}

export function shiftCalendarDay(day: string, offset: number) {
  return dayKey(new Date(Date.parse(day + 'T00:00:00Z') + offset * dayMilliseconds));
}

export function getRangeWindow(range: DateRange, offset = 0, date = new Date()): RangeWindow {
  const today = localDate(date);
  let startDay: string | null = null;
  let endDay = today;

  if (range === '7d') {
    endDay = shiftCalendarDay(today, -offset * 7);
    startDay = shiftCalendarDay(endDay, -6);
  } else if (range !== 'all') {
    const months = monthCounts[range];
    const [year, month] = today.split('-').map(Number);
    const endMonth = month - 1 - offset * months;
    startDay = dayKey(new Date(Date.UTC(year, endMonth - months + 1, 1)));
    if (offset > 0) endDay = dayKey(new Date(Date.UTC(year, endMonth + 1, 0)));
  }

  return {
    startDay,
    endDay,
    startUtc: startDay ? ledgerDayStart(startDay).toISOString() : null,
    endUtc: ledgerDayStart(shiftCalendarDay(endDay, 1)).toISOString(),
  };
}

const monthYear = new Intl.DateTimeFormat('en-US', { timeZone: ledgerTimezone, month: 'long', year: 'numeric' });
const shortMonth = new Intl.DateTimeFormat('en-US', { timeZone: ledgerTimezone, month: 'short' });
const shortMonthYear = new Intl.DateTimeFormat('en-US', { timeZone: ledgerTimezone, month: 'short', year: 'numeric' });
const shortDate = new Intl.DateTimeFormat('en-US', { timeZone: ledgerTimezone, month: 'short', day: 'numeric', year: 'numeric' });

export function formatRangeWindow(range: DateRange, { startDay, endDay }: RangeWindow) {
  if (!startDay) return 'All';
  const start = ledgerDayStart(startDay);
  const end = ledgerDayStart(endDay);
  if (range === 'month') return monthYear.format(start);
  if (range === '7d') return shortDate.formatRange(start, end);
  const firstMonth = startDay.slice(0, 4) === endDay.slice(0, 4) ? shortMonth : shortMonthYear;
  return `${firstMonth.format(start)} – ${shortMonthYear.format(end)}`;
}

export function analyticsDateFilter({ startUtc, endUtc }: RangeWindow) {
  const beforeEnd = 'julianday(t.occurred_at) < julianday(?)';
  return startUtc
    ? { sql: `julianday(t.occurred_at) >= julianday(?) AND ${beforeEnd}`, values: [startUtc, endUtc] }
    : { sql: beforeEnd, values: [endUtc] };
}
