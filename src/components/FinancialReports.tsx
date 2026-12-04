import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownLeft, ArrowUpRight, CalendarDays, Download, Wallet } from 'lucide-react';
import { useReport } from '../lib/hooks/useReports';
import { accountCashChange, categoryChanges, reportCsv, reportPeriods, reportRanges, type ReportRange } from '../lib/reporting';
import { localDate } from '../lib/ledger';
import { downloadFile } from '../lib/privateFiles';
import { formatCurrency } from '../lib/utils';
import { useUIStore } from '../stores/useUIStore';
import { useOwnerPreferences } from '../lib/ownerPreferences';
import FinancialInsights from './FinancialInsights';
import { Breakdown, MonthlyFlow, ReportHeatmap } from './ReportCharts';

const labels: Record<ReportRange, string> = { 'this month': 'This month', 'last month': 'Last month', '7 days': 'Last 7 days', '30 days': 'Last 30 days', year: 'Year', custom: 'Custom dates', all: 'All time' };

function MoneyLines({ rows, money }: { rows: [string, number][]; money: (value: number) => string }) {
  return <dl className="report-money-lines">{rows.map(([label, value]) => <div className="phase-list-line" key={label}>
    <dt>{label}</dt><dd className="phase-money">{money(value)}</dd>
  </div>)}</dl>;
}

function PeriodTotals({ report, cash, money }: { report: NonNullable<ReturnType<typeof useReport>['data']>['current']; cash: boolean; money: (value: number) => string }) {
  const metrics = cash ? [
    { label: 'Total incoming cash movements', value: report.totals.cashIn + report.totals.transferIn, icon: ArrowDownLeft },
    { label: 'Total outgoing cash movements', value: report.totals.cashOut + report.totals.transferOut, icon: ArrowUpRight },
    { label: 'Account cash change', value: accountCashChange(report.totals), icon: Wallet },
  ] : [
    { label: 'Personal spending', value: report.totals.spend, icon: Wallet },
    { label: 'Earned income', value: report.totals.income, icon: ArrowDownLeft },
    { label: 'Daily spending average', value: report.dailyAverage ?? 0, icon: CalendarDays },
  ];
  return <dl className="report-key-metrics">{metrics.map(({ label, value, icon: Icon }) => <div key={label}>
    <dt><Icon size={16} aria-hidden="true" />{label}</dt><dd className="phase-money">{money(value)}</dd>
  </div>)}</dl>;
}

export default function FinancialReports() {
  const today = localDate();
  const currency = useUIStore(state => state.currency);
  const { categoryColors } = useOwnerPreferences();
  const [range, setRange] = useState<ReportRange>('this month');
  const [year, setYear] = useState(today.slice(0,4));
  const [custom, setCustom] = useState({ start: today.slice(0,7) + '-01', end: today });
  const [cash, setCash] = useState(false);
  const [exported, setExported] = useState('');
  const periods = reportPeriods(range, today, year, custom);
  const query = useReport(periods?.period, periods?.previous);
  const report = query.data?.current;
  const prior = query.data?.prior;
  const changes = !cash && report && prior ? categoryChanges(report.categories, prior.categories) : [];
  const money = (amount: number) => formatCurrency(amount, currency, true);

  return <>
    <section className="phase-card report-wide report-controls">
      <h2>{range === 'year' ? 'Annual report' : range === 'this month' || range === 'last month' ? 'Monthly report' : 'Period report'}</h2>
      <div className="phase-form-grid mt-2">
        <label>Report period<select className="phase-field" value={range} onChange={e => { setRange(e.target.value as ReportRange); setExported(''); }}>
          {reportRanges.map(item => <option value={item} key={item}>{labels[item]}</option>)}</select></label>
        {range === 'year' && <label>Report year<input className="phase-field" type="number" min="1900" max={today.slice(0,4)} value={year} onChange={e => { setYear(e.target.value); setExported(''); }} /></label>}
        {range === 'custom' && <><label>From date<input className="phase-field" type="date" max={today} value={custom.start} onChange={e => { setCustom({ ...custom, start: e.target.value }); setExported(''); }} /></label>
          <label>Through date<input className="phase-field" type="date" max={today} value={custom.end} onChange={e => { setCustom({ ...custom, end: e.target.value }); setExported(''); }} /></label></>}
      </div>
      <div className="report-control-actions">
        <div className="ledger-view-switch" role="group" aria-label="Report type">
          <button className="phase-chip" aria-pressed={!cash} onClick={() => { setCash(false); setExported(''); }}>Personal spending</button>
          <button className="phase-chip" aria-pressed={cash} onClick={() => { setCash(true); setExported(''); }}>Cash flow</button>
        </div>
        {periods && report && !!report.days.length && <button className="phase-chip ledger-header-link" onClick={() => {
          const mode = cash ? 'cash' : 'personal';
          const name = `expense-report-${mode}-${report.start ?? 'all'}-to-${periods.period.end}.csv`;
          downloadFile(name, reportCsv(report, periods.period, currency, prior, mode), 'text/csv;charset=utf-8'); setExported('CSV download started.');
        }}><Download size={16} aria-hidden="true" /> Export report CSV</button>}
      </div>
      {exported && <p role="status" className="phase-muted">{exported}</p>}
      {periods && <p className="phase-muted report-period"><CalendarDays size={15} aria-hidden="true" />{report?.start || periods.period.start || 'First ledger date'} through {periods.period.end} · Kolkata</p>}
      {!periods && <p role="alert">Enter a valid period ending today or earlier.</p>}
      {periods && (query.isPending ? <p role="status">Loading report…</p> : query.isError ? <p role="alert">Could not load the report. <button className="phase-link" onClick={() => void query.refetch()}>Retry report</button></p> : null)}
    </section>
    {report && periods && (!report.days.length ? <section className="phase-card"><h2>No transactions in this period</h2><p className="phase-muted">Choose another period or open History.</p></section> : <>
      <section className="phase-card report-wide report-totals">
        <h2>{cash ? 'Account cash movement' : 'Period totals'}</h2>
        <PeriodTotals report={report} cash={cash} money={money} />
        {cash ? <>
          <MoneyLines money={money} rows={[
            ['Other cash received', report.totals.cashIn], ['Other cash paid', report.totals.cashOut],
            ['Transfers and neutral cash in', report.totals.transferIn], ['Transfers and neutral cash out', report.totals.transferOut],
            ['Adjustments', report.totals.adjustments],
          ]} />
          {!!(report.breakdown.savingsAndInvestmentsIn || report.breakdown.savingsAndInvestmentsOut ||
             report.breakdown.unresolvedIn || report.breakdown.unresolvedOut) && <details className="mt-2">
            <summary>Statement movements included above</summary>
            <MoneyLines money={money} rows={[
              ['Savings and investments in', report.breakdown.savingsAndInvestmentsIn],
              ['Savings and investments out', report.breakdown.savingsAndInvestmentsOut],
              ['Unresolved cash in', report.breakdown.unresolvedIn], ['Unresolved cash out', report.breakdown.unresolvedOut],
            ]} />
          </details>}
        </> : <>
          <MoneyLines money={money} rows={[
            ['Gross expenses', report.breakdown.grossExpenses], ['Expense credits', report.breakdown.creditsAgainstExpenses],
          ]} />
          {!!report.breakdown.reimbursements && <p className="phase-muted mt-2">Expense credits include {money(report.breakdown.reimbursements)} in reimbursements.</p>}
          <p className="phase-muted mt-2">Average uses all {report.numberOfDays} calendar days in this period, including days with no spending.</p>
        </>}
      </section>
      <MonthlyFlow key={range + periods.period.end} report={report} period={periods.period} money={money} cash={cash} />
      {!cash && <>
        <ReportHeatmap report={report} period={periods.period} money={money} />
        <Breakdown title="Category breakdown" items={report.categories} empty="No personal spending in this period." money={money} colors={categoryColors} />
        {prior && periods.previous && <section className="phase-card">
          <h2>Category comparison</h2><p className="phase-muted">{periods.comparison} · {periods.previous.start} through {periods.previous.end}</p>
          {changes.length ? <ul>{changes.map(item => <li className="phase-list-line" key={item.id}>
            <div className="phase-between"><strong>{item.name}</strong><span>{item.delta > 0 ? '+' : ''}{money(item.delta)}</span></div>
            <p className="phase-muted">{money(item.before)} → {money(item.after)}{item.percent === null ? ' · No positive prior spending' : ` · ${Number(item.percent.toFixed(1))}%`}</p>
          </li>)}</ul> : <p className="phase-muted">No category spending in either period.</p>}
        </section>}
        <Breakdown title="Merchant spending" items={report.merchants} missing={report.unknownMerchant} missingLabel="Unlabelled merchant spending" empty="No merchant labels recorded. Add one in Advanced Entry or review a payment import." money={money} />
        {!!report.methods.length && <Breakdown title="Recorded payment methods" items={report.methods} missing={report.unknownMethod} missingLabel="Method unrecorded" empty="" money={money} />}
        <section className="phase-card">
          <h2>Weekdays and weekends</h2><MoneyLines money={money} rows={[[`Weekdays (${report.weekdays} days)`, report.weekday], [`Weekends (${report.weekendDays} days)`, report.weekend]]} />
        </section>
        <section className="phase-card">
          <h2>Highest purchases</h2><p className="phase-muted">Personal purchase amounts before refunds.</p>
          {report.purchases.length ? <ul>{report.purchases.map(item => <li className="phase-between phase-list-line" key={item.id}>
            <Link className="phase-link" to={'/history?day=' + item.day}>{item.title}<small className="phase-muted block">{item.day}</small></Link><span>{money(item.amount)}</span>
          </li>)}</ul> : <p className="phase-muted">No personal purchases in this period.</p>}
        </section>
      </>}
    </>)}
    {!cash && <FinancialInsights />}
  </>;
}
