import type { Transaction } from '@powersync/web';
import { annualEquivalent, normalizeMerchant, recurrences, validDay, type Recurrence } from './automation';
import type { Subscription } from './automationStore';
import { ledgerDayStart, PERSONAL_INCOME, PERSONAL_SPEND, readNote, SIGNED_SPEND } from './ledger';
import { csvCell } from './privateFiles';
import { groupKey, type HistoryRow } from './transactions';

export const reportRanges = ['this month', 'last month', '7 days', '30 days', 'year', 'custom', 'all'] as const;
export type ReportRange = typeof reportRanges[number];
export type Period = { start: string | null; end: string };
type ClosedPeriod = { start: string; end: string };
const dayMs = 86400000;
const dateFor = (day: string) => new Date(day + 'T00:00:00Z');
export const reportDay = (day: string, offset: number) => new Date(+dateFor(day) + offset * dayMs).toISOString().slice(0, 10);
const dayCount = (start: string, end: string) => (Number(dateFor(end)) - Number(dateFor(start))) / dayMs + 1;
export const reportMonth = (month: string, offset: number) => {
  const value = dateFor(month + '-01');
  value.setUTCMonth(value.getUTCMonth() + offset);
  return value.toISOString().slice(0, 7);
};
const monthEnd = (month: string) => reportDay(reportMonth(month, 1) + '-01', -1);
const earlier = (a: string, b: string) => a < b ? a : b;

export function reportPeriods(range: ReportRange, today: string, year: string, custom: ClosedPeriod): { period: Period; previous?: ClosedPeriod; comparison?: string } | null {
  const month = today.slice(0, 7);
  const prior = reportMonth(month, -1);
  if (range === 'all') return { period: { start: null, end: today } };
  if (range === 'this month') return { period: { start: month + '-01', end: today },
    previous: { start: prior + '-01', end: earlier(prior + today.slice(7), monthEnd(prior)) }, comparison: 'Previous month through the same calendar day, capped at month end' };
  if (range === 'last month') {
    const previous = reportMonth(month, -2);
    return { period: { start: prior + '-01', end: monthEnd(prior) }, previous: { start: previous + '-01', end: monthEnd(previous) }, comparison: 'Previous full calendar month' };
  }
  if (range === 'year') {
    if (!/^\d{4}$/.test(year) || Number(year) < 1900 || year > today.slice(0, 4)) return null;
    const end = earlier(today, year + '-12-31');
    const previousYear = String(Number(year) - 1).padStart(4, '0');
    const priorMonth = previousYear + end.slice(4, 7);
    return { period: { start: year + '-01-01', end }, previous: { start: previousYear + '-01-01', end: earlier(previousYear + end.slice(4), monthEnd(priorMonth)) }, comparison: 'Previous year through the same calendar date, capped at month end' };
  }
  const period = range === 'custom' ? custom : { start: reportDay(today, range === '7 days' ? -6 : -29), end: today };
  if (!validDay(period.start) || !validDay(period.end) || period.start > period.end || period.end > today) return null;
  return { period, previous: { start: reportDay(period.start, -dayCount(period.start, period.end)), end: reportDay(period.start, -1) }, comparison: 'Immediately preceding period with the same number of days' };
}

type ReportRow = HistoryRow & { day: string; spend: number; earned: number; source_note: string | null };
type Total = { spend: number; income: number; cashIn: number; cashOut: number; adjustments: number; transferIn: number; transferOut: number };
export const accountCashChange = (totals: Total) => totals.cashIn - totals.cashOut + totals.adjustments + totals.transferIn - totals.transferOut;
const zero = (): Total => ({ spend: 0, income: 0, cashIn: 0, cashOut: 0, adjustments: 0, transferIn: 0, transferOut: 0 });
const totalKeys = Object.keys(zero()) as (keyof Total)[];
type Breakdown = { id: string; name: string; total: number };
type Daily = Total & { day: string };
type Purchase = { id: string; title: string; amount: number; day: string };
const add = (map: Map<string, Breakdown>, id: string, name: string, value: number) => {
  const existing = map.get(id);
  if (existing) existing.total += value;
  else map.set(id, { id, name, total: value });
};
const ranked = (map: Map<string, Breakdown>) => [...map.values()].sort((a,b) => b.total-a.total || a.name.localeCompare(b.name));
const methodKey = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');
const sum = (target: Total, amounts: Total) => { for (const key of totalKeys) target[key] += amounts[key]; };
const symmetricRound = (value: number) => Math.sign(value) * Math.round(Math.abs(value));

export function summarizeReport(rows: ReportRow[], period: Period) {
  const daily = new Map<string, Daily>();
  const months = new Map<string, Total>();
  const categories = new Map<string, Breakdown>();
  const merchants = new Map<string, Breakdown>();
  const methods = new Map<string, Breakdown>();
  const purchases = new Map<string, Purchase>();
  let unknownMerchant = 0, unknownMethod = 0, weekday = 0, weekend = 0;
  const totals = zero();
  const breakdown = { grossExpenses: 0, creditsAgainstExpenses: 0, reimbursements: 0,
    savingsAndInvestmentsIn: 0, savingsAndInvestmentsOut: 0, unresolvedIn: 0, unresolvedOut: 0 };
  for (const row of rows) {
    const { text, fields } = readNote(row.note);
    const amounts = { ...zero(), spend: row.spend, income: row.earned };
    if (row.spend > 0) breakdown.grossExpenses += row.spend;
    if (row.spend < 0) breakdown.creditsAgainstExpenses -= row.spend;
    const statementKind = fields['stmt-kind']?.[0];
    if (statementKind === 'reimbursement') breakdown.reimbursements -= row.spend;
    if (statementKind === 'savings' || statementKind === 'investment') {
      breakdown[row.type === 'transfer_in' ? 'savingsAndInvestmentsIn' : 'savingsAndInvestmentsOut'] += row.amount_cents;
    }
    if (statementKind === 'unresolved') {
      breakdown[row.type === 'transfer_in' ? 'unresolvedIn' : 'unresolvedOut'] += row.amount_cents;
    }
    if (row.account_id) {
      if (fields.reconcile) amounts.adjustments = row.type === 'income' ? row.amount_cents : -row.amount_cents;
      else if (row.type === 'transfer_in') amounts.transferIn = row.amount_cents;
      else if (row.type === 'transfer_out') amounts.transferOut = row.amount_cents;
      else if (row.type === 'income') amounts.cashIn = row.amount_cents;
      else if (row.type === 'expense') amounts.cashOut = row.amount_cents;
    }
    sum(totals, amounts);
    const day = daily.get(row.day) ?? { day: row.day, ...zero() };
    sum(day, amounts); daily.set(row.day, day);
    const month = row.day.slice(0, 7);
    const bucket = months.get(month) ?? zero();
    sum(bucket, amounts); months.set(month, bucket);
    if (!row.spend) continue;
    add(categories, row.category_id ?? '', row.category_name ?? 'Uncategorized', row.spend);
    const source = readNote(row.source_note).fields;
    const merchant = (source.merchant?.[0] || fields.merchant?.[0] || '').trim();
    const normalized = normalizeMerchant(merchant);
    if (normalized) add(merchants, normalized, merchant, row.spend);
    else unknownMerchant += row.spend;
    const method = (source.method?.[0] || fields.method?.[0] || '').trim();
    const key = methodKey(method);
    if (key) add(methods, key, key === 'upi' ? 'UPI' : key === 'cash' ? 'Cash' : method, row.spend);
    else unknownMethod += row.spend;
    const dayOfWeek = dateFor(row.day).getUTCDay();
    if (dayOfWeek === 0 || dayOfWeek === 6) weekend += row.spend;
    else weekday += row.spend;
    if (row.spend > 0) {
      const id = groupKey(row);
      const item = purchases.get(id) ?? { id, title: text || row.category_name || 'Expense', amount: 0, day: row.day };
      item.amount += row.spend;
      purchases.set(id, item);
    }
  }
  const days = [...daily.values()].sort((a,b) => a.day.localeCompare(b.day));
  const start = period.start ?? days[0]?.day ?? null;
  const numberOfDays = start ? dayCount(start, period.end) : 0;
  const weekendDays = start ? Math.floor(numberOfDays / 7) * 2 + Array.from({ length: numberOfDays % 7 }, (_, index) => (dateFor(start).getUTCDay() + index) % 7).filter(day => day === 0 || day === 6).length : 0;
  return { totals, breakdown, days, months: [...months].sort(([a],[b]) => a.localeCompare(b)).map(([month, value]) => ({ month, ...value })),
    categories: ranked(categories), merchants: ranked(merchants), methods: ranked(methods), unknownMerchant, unknownMethod,
    weekday, weekend, weekendDays, weekdays: numberOfDays - weekendDays, numberOfDays, start,
    dailyAverage: numberOfDays ? symmetricRound(totals.spend / numberOfDays) : null,
    purchases: [...purchases.values()].sort((a,b) => b.amount-a.amount || b.day.localeCompare(a.day) || a.id.localeCompare(b.id)).slice(0, 5) };
}

export async function readReport(tx: Pick<Transaction, 'getAll'>, owner: string, period: Period, previous?: Period) {
  const start = previous?.start ?? period.start;
  const rows = await tx.getAll<ReportRow>(`SELECT t.id,t.type,t.note,t.amount_cents,t.account_id,t.category_id,t.debt_id,
    c.name AS category_name,d.borrower_name AS friend,date(t.occurred_at,'+330 minutes') AS day,
    CASE WHEN ${PERSONAL_SPEND} THEN ${SIGNED_SPEND} ELSE 0 END AS spend,
    CASE WHEN ${PERSONAL_INCOME} THEN t.amount_cents ELSE 0 END AS earned,
    (SELECT source.note FROM transactions source WHERE source.user_id=t.user_id AND source.id=
      substr(t.note,instr(t.note,'[refund:')+8,instr(substr(t.note,instr(t.note,'[refund:')+8),']')-1) AND instr(t.note,'[refund:')>0) AS source_note
    FROM transactions t LEFT JOIN categories c ON c.id=t.category_id AND c.user_id=t.user_id
    LEFT JOIN debts d ON d.id=t.debt_id AND d.user_id=t.user_id` +
    ' WHERE t.user_id=? AND julianday(t.occurred_at)<julianday(?)' + (start ? ' AND julianday(t.occurred_at)>=julianday(?)' : '') +
    ' ORDER BY julianday(t.occurred_at),t.id',
    [owner, ledgerDayStart(reportDay(period.end, 1)).toISOString(), ...(start ? [ledgerDayStart(start).toISOString()] : [])]);
  return { current: summarizeReport(rows.filter(row => !period.start || row.day >= period.start), period),
    prior: previous ? summarizeReport(rows.filter(row => row.day <= previous.end && (!previous.start || row.day >= previous.start)), previous) : null };
}

export type Report = ReturnType<typeof summarizeReport>;

export function categoryChanges(current: Breakdown[], previous: Breakdown[]) {
  const prior = new Map(previous.map(row => [row.id, row]));
  const latest = new Map(current.map(row => [row.id, row]));
  return [...new Set([...latest.keys(), ...prior.keys()])].map(id => {
    const before = prior.get(id)?.total ?? 0;
    const after = latest.get(id)?.total ?? 0;
    return { id, name: latest.get(id)?.name ?? prior.get(id)!.name, before, after, delta: after-before, percent: before > 0 ? (after-before)/before*100 : null };
  }).sort((a,b) => Math.abs(b.delta)-Math.abs(a.delta) || a.name.localeCompare(b.name));
}

export function monthEstimate(report: Report, today: string) {
  const month = today.slice(0, 7);
  const elapsed = Number(today.slice(8)) - 1;
  const completed = report.days.filter(row => row.day.startsWith(month) && row.day < today);
  if (elapsed < 7 || completed.filter(row => row.spend > 0).length < 3) return null;
  const spent = completed.reduce((total, row) => total + row.spend, 0);
  const daysLeft = Number(monthEnd(month).slice(8)) - elapsed;
  const todaySpend = report.days.find(row => row.day === today)?.spend ?? 0;
  if (spent <= 0) return null;
  const estimate = spent + Math.max(todaySpend, Math.round(spent / elapsed * daysLeft));
  // Round the forecast to whole currency units and retain today's recorded amount as a floor.
  return Math.max(Math.ceil((spent + todaySpend) / 100) * 100, Math.round(estimate / 100) * 100);
}

export function recurringSummary(rows: Subscription[], today: string) {
  const active = rows.filter(row => row.is_active && !row.ended_at && row.amount_cents && row.amount_cents > 0);
  const annual = active.reduce((sum, row) => recurrences.includes(row.recurrence_interval as Recurrence)
    ? sum + annualEquivalent(row.amount_cents!, row.recurrence_interval as Recurrence) : sum, 0);
  const due = active.filter(row => row.next_due_date && validDay(row.next_due_date) && row.next_due_date <= reportDay(today, 7))
    .sort((a,b) => a.next_due_date!.localeCompare(b.next_due_date!));
  return { annual, monthly: Math.round(annual/12), due };
}

export function reportCsv(report: Report, period: Period, currency: string, prior: Report | null = null, mode: 'personal' | 'cash' = 'personal') {
  const rows: unknown[][] = [['Section', 'Period or label', 'Measure', 'Amount in ' + currency],
    ['Period', report.start ?? '', 'Through', period.end], ['Summary', '', 'Calendar days', report.numberOfDays]];
  if (mode === 'cash') {
    rows.push(['Summary', '', 'Total incoming cash movements', (report.totals.cashIn + report.totals.transferIn)/100],
      ['Summary', '', 'Total outgoing cash movements', (report.totals.cashOut + report.totals.transferOut)/100],
      ['Summary', '', 'Cash received excluding transfers', report.totals.cashIn/100], ['Summary', '', 'Cash paid excluding transfers', report.totals.cashOut/100],
      ['Summary', '', 'Savings and investments in', report.breakdown.savingsAndInvestmentsIn/100],
      ['Summary', '', 'Savings and investments out', report.breakdown.savingsAndInvestmentsOut/100],
      ['Summary', '', 'Unresolved cash in', report.breakdown.unresolvedIn/100], ['Summary', '', 'Unresolved cash out', report.breakdown.unresolvedOut/100],
      ['Summary', '', 'Adjustments', report.totals.adjustments/100], ['Summary', '', 'Transfer in', report.totals.transferIn/100],
      ['Summary', '', 'Transfer out', report.totals.transferOut/100], ['Summary', '', 'Account cash change', accountCashChange(report.totals)/100]);
    for (const month of report.months) rows.push(['Month', month.month, 'Cash received', month.cashIn/100], ['Month', month.month, 'Cash paid', month.cashOut/100], ['Month', month.month, 'Account cash change', accountCashChange(month)/100]);
  } else {
    rows.push(['Summary', '', 'Personal spending', report.totals.spend/100], ['Summary', '', 'Earned income', report.totals.income/100],
      ['Summary', '', 'Gross expenses', report.breakdown.grossExpenses/100], ['Summary', '', 'Expense credits', report.breakdown.creditsAgainstExpenses/100],
      ['Summary', '', 'Reimbursements included in expense credits', report.breakdown.reimbursements/100],
      ['Summary', '', 'Daily spending average', report.dailyAverage === null ? '' : report.dailyAverage/100],
      ['Summary', '', 'Weekday spending', report.weekday/100], ['Summary', '', 'Weekend spending', report.weekend/100]);
    for (const month of report.months) rows.push(['Month', month.month, 'Spending', month.spend/100], ['Month', month.month, 'Earned income', month.income/100]);
    for (const [section, items] of [['Category', report.categories], ['Merchant', report.merchants], ['Payment method', report.methods]] as const) {
      for (const item of items) rows.push([section, item.name, 'Net spending', item.total/100]);
    }
    if (report.unknownMerchant) rows.push(['Merchant', 'Unlabelled', 'Net spending', report.unknownMerchant/100]);
    if (report.unknownMethod) rows.push(['Payment method', 'Unrecorded', 'Net spending', report.unknownMethod/100]);
    for (const day of report.days) rows.push(['Day', day.day, 'Personal spending', day.spend/100], ['Day', day.day, 'Earned income', day.income/100]);
    if (prior) for (const row of categoryChanges(report.categories, prior.categories)) rows.push(['Category comparison', row.name, 'Spending change', row.delta/100]);
  }
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n');
}
