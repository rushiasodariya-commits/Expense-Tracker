import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Download, List } from 'lucide-react';
import { useOwnerPreferences } from '../lib/ownerPreferences';
import { useUIStore } from '../stores/useUIStore';
import { useLedgerToday } from '../lib/hooks/useAnalyticsData';
import { useReport } from '../lib/hooks/useReports';
import { formatRangeWindow, getRangeWindow, type DateRange } from '../lib/analyticsRange';
import { localDate } from '../lib/ledger';
import { reportCsv, reportDay, reportPeriods, type ReportRange } from '../lib/reporting';
import { downloadFile } from '../lib/privateFiles';
import FinancialReports from '../components/FinancialReports';
import './insights.css';

const views = ['Overview', 'Categories', 'Trends'] as const;
export type ReportView = typeof views[number] | 'Transactions';
type Range = ReportRange | '3m' | '6m';
const options: Record<Range, string> = {
  'this month': 'This month', 'last month': 'Last month', '7 days': 'Last 7 days', '30 days': 'Last 30 days',
  '3m': '3 months', '6m': '6 months', year: 'Year', custom: 'Custom dates', all: 'All time',
};
const calendarRanges: Partial<Record<Range, DateRange>> = {
  'this month': 'month', '7 days': '7d', '3m': '3m', '6m': '6m',
};
const dateLabel = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

function periodFor(range: Range, date: Date, offset: number, year: string, custom: { start: string; end: string }) {
  const today = localDate(date);
  if (range === 'this month' && offset === 1) return reportPeriods('last month', today, year, custom);
  if (range === '30 days') {
    const end = reportDay(today, -offset * 30);
    return reportPeriods('custom', today, year, { start: reportDay(end, -29), end });
  }
  if (range === '3m' || range === '6m' || offset) {
    const calendar = calendarRanges[range]!;
    const { startDay, endDay } = getRangeWindow(calendar, offset, date);
    if (calendar === 'month') {
      const previous = getRangeWindow(calendar, offset + 1, date);
      return { period: { start: startDay!, end: endDay }, previous: { start: previous.startDay!, end: previous.endDay },
        comparison: 'Previous full calendar month' };
    }
    return reportPeriods('custom', today, year, { start: startDay!, end: endDay });
  }
  return reportPeriods(range, today, year, custom);
}

export default function Analytics() {
  const { masked } = useOwnerPreferences();
  const currency = useUIStore(state => state.currency);
  const date = useLedgerToday();
  const today = localDate(date);
  const [view, setView] = useState<ReportView>('Overview');
  const [cash, setCash] = useState(false);
  const [range, setRange] = useState<Range>('this month');
  const [offset, setOffset] = useState(0);
  const [year, setYear] = useState(today.slice(0, 4));
  const [custom, setCustom] = useState({ start: today.slice(0, 7) + '-01', end: today });
  const [exported, setExported] = useState(false);
  const periods = periodFor(range, date, offset, year, custom);
  const query = useReport(periods?.period, periods?.previous, !masked);
  const report = query.data?.current;
  const prior = query.data?.prior;
  const start = report?.start || periods?.period.start;
  const calendar = calendarRanges[range];
  const canPage = calendar || range === '30 days';
  const title = calendar ? formatRangeWindow(calendar, getRangeWindow(calendar, offset, date))
    : range === '30 days' && offset ? '30 days' : options[range];
  const rangeLabel = periods && start ? dateLabel.formatRange(new Date(start), new Date(periods.period.end)) : null;

  function changeView(next: ReportView) {
    setView(next);
    setCash(false);
    setExported(false);
  }
  function exportReport() {
    if (!report || !periods) return;
    const mode = cash ? 'cash' : 'personal';
    const name = `expense-report-${mode}-${report.start ?? 'all'}-to-${periods.period.end}.csv`;
    downloadFile(name, reportCsv(report, periods.period, currency, prior, mode), 'text/csv;charset=utf-8');
    setExported(true);
  }

  if (masked) return <div className="phase-page"><h1>Insights</h1><section className="phase-card"><h2>Amounts hidden</h2>
    <p className="phase-muted">Show amounts in display settings to open reports and downloads.</p>
    <Link className="phase-link" to="/accounts?panel=preferences">Display settings</Link></section></div>;

  return <div className="phase-page insights">
    <header className="phase-between">
      <h1>Insights</h1>
      <div className="insight-tools">
        <Link className="insight-action" to="/history">History <ArrowUpRight size={16} aria-hidden="true" /></Link>
        <button className="phase-icon-button" aria-label="Export report CSV" title="Export report CSV" disabled={!report?.days.length} onClick={exportReport}>
          <Download size={19} aria-hidden="true" />
        </button>
      </div>
    </header>
    <nav className="insight-links" aria-label="Insights views">
      {views.map(item => <button key={item} aria-pressed={view === item} onClick={() => changeView(item)}>{item}</button>)}
      <button aria-label="All transactions" title="Transactions in this period" aria-pressed={view === 'Transactions'} onClick={() => changeView('Transactions')}>
        <List aria-hidden="true" size={19} /><span>Transactions</span>
      </button>
    </nav>
    <div className="period-strip">
      <div className="period-switch">
        {canPage && <button type="button" aria-label="Previous period" className="phase-icon-button" onClick={() => { setOffset(offset + 1); setExported(false); }}><ChevronLeft size={18} /></button>}
        <label className="period-select">
          <CalendarDays size={16} aria-hidden="true" />
          <span role="status">{title}</span>
          <ChevronDown size={16} aria-hidden="true" />
          <select aria-label="Report period" value={offset === 1 && range === 'this month' ? 'last month' : offset ? 'past' : range}
            onChange={e => {
              const selected = e.target.value as Range;
              setRange(selected === 'last month' ? 'this month' : selected);
              setOffset(selected === 'last month' ? 1 : 0);
              setExported(false);
            }}>
            {offset > 0 && !(offset === 1 && range === 'this month') && <option value="past" disabled>{title}</option>}
            {Object.entries(options).map(([id, name]) => <option value={id} key={id}>{name}</option>)}
          </select>
        </label>
        {canPage && <button type="button" aria-label="Next period" className="phase-icon-button" disabled={!offset} onClick={() => { setOffset(offset - 1); setExported(false); }}><ChevronRight size={18} /></button>}
      </div>
      {range === 'year' && <label>Report year<input className="phase-field" type="number" min="1900" max={today.slice(0, 4)} value={year}
        onChange={e => { setYear(e.target.value); setExported(false); }} /></label>}
      {range === 'custom' && <div className="custom-dates">
        <label>From date<input className="phase-field" type="date" max={today} value={custom.start} onChange={e => { setCustom({ ...custom, start: e.target.value }); setExported(false); }} /></label>
        <label>Through date<input className="phase-field" type="date" max={today} value={custom.end} onChange={e => { setCustom({ ...custom, end: e.target.value }); setExported(false); }} /></label>
      </div>}
      {rangeLabel && <p className="phase-muted">{rangeLabel} · Kolkata</p>}
    </div>
    {exported && <p role="status" className="phase-muted">CSV download started.</p>}
    {!periods ? <p role="alert">Enter a valid period ending today or earlier.</p>
      : query.isPending ? <p role="status">Loading report…</p>
      : query.isError ? <p role="alert">Could not load the report. <button className="phase-link" onClick={() => void query.refetch()}>Retry report</button></p>
      : <FinancialReports view={view} periods={periods} report={query.data.current} prior={query.data.prior}
        currentMonth={range === 'this month' && !offset} cash={cash} setCash={value => { setCash(value); setExported(false); }} />}
  </div>;
}
