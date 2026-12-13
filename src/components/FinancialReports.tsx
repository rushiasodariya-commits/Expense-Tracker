import { lazy, Suspense } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, CalendarDays } from 'lucide-react';
import { accountCashChange, categoryChanges, reportDay, type Report, type reportPeriods } from '../lib/reporting';
import { ledgerDayStart } from '../lib/ledger';
import { formatCurrency } from '../lib/utils';
import { useUIStore } from '../stores/useUIStore';
import type { ReportView } from '../pages/Analytics';
import FinancialInsights, { ChangeList } from './FinancialInsights';
import { Breakdown, MonthlyFlow, ReportHeatmap } from './ReportCharts';

const AnalyticsDetail = lazy(() => import('../pages/AnalyticsDetail'));

function MoneyLines({ rows, money }: { rows: [string, number][]; money: (value: number) => string }) {
  return <dl className="report-money-lines">{rows.map(([label, value]) => <div className="phase-list-line" key={label}>
    <dt>{label}</dt><dd className="phase-money">{money(value)}</dd>
  </div>)}</dl>;
}

function Summary({ report, cash, money, setCash }: {
  report: Report; cash: boolean; money: (value: number) => string; setCash: (value: boolean) => void;
}) {
  const { totals, breakdown } = report;
  const metrics = cash ? [
    { label: 'Cash received', value: totals.cashIn + totals.transferIn, icon: ArrowDownLeft },
    { label: 'Cash paid', value: totals.cashOut + totals.transferOut, icon: ArrowUpRight },
  ] : [
    { label: 'Earned income', value: totals.income, icon: ArrowDownLeft },
    { label: 'Daily average', value: report.dailyAverage ?? 0, icon: CalendarDays },
  ];
  return <section className="insight-summary">
    <div className="phase-between">
      <h2>{cash ? 'Account cash change' : 'Personal spending'}</h2>
      <button className="insight-action" onClick={() => setCash(!cash)}>
        <ArrowLeftRight size={15} aria-hidden="true" /> {cash ? 'Personal spending' : 'Cash flow'}
      </button>
    </div>
    <p className="insight-total phase-money">{money(cash ? accountCashChange(totals) : totals.spend)}</p>
    <dl className="insight-metrics">{metrics.map(({ label, value, icon: Icon }) => <div key={label}>
      <dt><Icon size={15} aria-hidden="true" />{label}</dt><dd className="phase-money">{money(value)}</dd>
    </div>)}</dl>
    {cash ? <>
      <p className="phase-muted">All money moving through your accounts, including transfers and settlements. Adjustments also affect the net change.</p>
      <MoneyLines money={money} rows={[
        ['Other cash received', totals.cashIn], ['Other cash paid', totals.cashOut],
        ['Transfers and neutral cash in', totals.transferIn], ['Transfers and neutral cash out', totals.transferOut],
        ['Adjustments', totals.adjustments],
      ]} />
      {!!(breakdown.savingsAndInvestmentsIn || breakdown.savingsAndInvestmentsOut ||
         breakdown.unresolvedIn || breakdown.unresolvedOut) && <details>
        <summary>Statement movements included above</summary>
        <MoneyLines money={money} rows={[
          ['Savings and investments in', breakdown.savingsAndInvestmentsIn],
          ['Savings and investments out', breakdown.savingsAndInvestmentsOut],
          ['Unresolved cash in', breakdown.unresolvedIn], ['Unresolved cash out', breakdown.unresolvedOut],
        ]} />
      </details>}
    </> : <details>
      <summary>How spending is calculated</summary>
      <p className="phase-muted">Your expenses and your share of splits, less refunds. Transfers, loans and repayments are excluded. Budgets can exclude or weight categories.</p>
      <MoneyLines money={money} rows={[
        ['Gross expenses', breakdown.grossExpenses], ['Expense credits', breakdown.creditsAgainstExpenses],
      ]} />
      {!!breakdown.reimbursements && <p className="phase-muted">Credits include {money(breakdown.reimbursements)} in reimbursements.</p>}
      <p className="phase-muted">The average includes all {report.numberOfDays} calendar days, including days without spending.</p>
    </details>}
  </section>;
}

interface Props {
  view: ReportView;
  periods: NonNullable<ReturnType<typeof reportPeriods>>;
  report: Report;
  prior: Report | null;
  currentMonth: boolean;
  cash: boolean;
  setCash: (value: boolean) => void;
}

export default function FinancialReports({ view, periods, report, prior, currentMonth, cash, setCash }: Props) {
  const currency = useUIStore(state => state.currency);
  const money = (amount: number) => formatCurrency(amount, currency, true);
  const { period, previous, comparison } = periods;
  const key = period.start + '/' + period.end;
  const detail = view !== 'Overview' && <Suspense fallback={<p role="status">Loading {view.toLowerCase()}…</p>}>
    <AnalyticsDetail view={view} categories={report.categories} period={{
      startDay: period.start, endDay: period.end,
      startUtc: period.start ? ledgerDayStart(period.start).toISOString() : null,
      endUtc: ledgerDayStart(reportDay(period.end, 1)).toISOString(),
    }} />
  </Suspense>;
  if (view === 'Transactions') return detail;
  if (!report.days.length) return <>
    <section className="insight-empty"><h2>No transactions in this period</h2>
      <p className="phase-muted">Choose another period or <Link className="phase-link" to="/history">open History</Link>.</p></section>
    {currentMonth && view === 'Overview' && <FinancialInsights />}
  </>;
  const changes = prior && categoryChanges(report.categories, prior.categories);
  const compare = previous && changes && <section>
    <h2>Category comparison</h2>
    <p className="phase-muted">{comparison} · {previous.start} to {previous.end}</p>
    {changes.length ? <ChangeList changes={changes} showTotals /> : <p className="phase-muted">No category spending in either period.</p>}
  </section>;
  const flow = <MonthlyFlow key={key} report={report} period={period} money={money} cash={cash} />;
  if (view === 'Categories') return <div className="insight-grid">
    {detail}
    <div>{compare}
      <Breakdown title="Merchant spending" items={report.merchants} missing={report.unknownMerchant} missingLabel="Unlabelled merchant spending" empty="Add merchant names to see totals here." money={money} />
      {!!report.methods.length && <Breakdown title="Recorded payment methods" items={report.methods} missing={report.unknownMethod} missingLabel="Method unrecorded" empty="" money={money} />}
    </div>
  </div>;
  if (view === 'Trends') return <div className="insight-grid">
    <div>{detail}
      <section><h2>Weekdays and weekends</h2><MoneyLines money={money} rows={[[`Weekdays (${report.weekdays} days)`, report.weekday], [`Weekends (${report.weekendDays} days)`, report.weekend]]} /></section>
    </div>
    <div><ReportHeatmap key={'heat' + key} report={report} period={period} money={money} />{flow}</div>
  </div>;
  return <div className="insight-grid">
    <div>
      <Summary report={report} cash={cash} money={money} setCash={setCash} />
      {!cash && (currentMonth ? <FinancialInsights /> : compare)}
    </div>
    <div>{cash || !currentMonth ? flow : null}
      {!cash && <section>
        <h2>Highest purchases</h2><p className="phase-muted">Your share before refunds</p>
        {report.purchases.length ? <ul>{report.purchases.map(item => <li key={item.id}>
          <Link className="phase-between purchase-line" to={'/history?day=' + item.day}>
            <span>{item.title}<small className="phase-muted">{item.day}</small></span><strong>{money(item.amount)}</strong>
          </Link>
        </li>)}</ul> : <p className="phase-muted">No personal purchases in this period.</p>}
      </section>}
    </div>
  </div>;
}
