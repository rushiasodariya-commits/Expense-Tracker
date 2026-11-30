import { Link } from 'react-router-dom';
import { localDate } from '../lib/ledger';
import { categoryChanges, monthEstimate, recurringSummary, reportPeriods } from '../lib/reporting';
import { useReport, useReportSubscriptions } from '../lib/hooks/useReports';
import { useBudgets } from '../lib/hooks/queries';
import { useBudgetMetrics } from '../lib/hooks/useMetrics';
import { formatCurrency } from '../lib/utils';
import { useUIStore } from '../stores/useUIStore';
import { useOwnerPreferences } from '../lib/ownerPreferences';

export default function FinancialInsights({ compact = false, subscriptionsOnly = false }: { compact?: boolean; subscriptionsOnly?: boolean }) {
  const { masked } = useOwnerPreferences();
  const currency = useUIStore(state => state.currency);
  const today = localDate();
  const periods = reportPeriods('this month', today, '', { start: today, end: today })!;
  const report = useReport(periods.period, periods.previous, !masked && !subscriptionsOnly);
  const subscriptions = useReportSubscriptions(!masked);
  const budgets = useBudgets();
  const primaryId = !masked && !subscriptionsOnly ? budgets.data?.find(row => row.is_primary === 1)?.id ?? null : null;
  const budget = useBudgetMetrics(primaryId);
  const recurring = subscriptions.data && recurringSummary(subscriptions.data, today);
  const money = (value: number) => formatCurrency(value, currency, true);
  const reportData = report.data;
  const hasComparison = !!reportData?.current.categories.length && !!reportData.prior?.categories.length;
  const changes = hasComparison ? categoryChanges(reportData.current.categories, reportData.prior!.categories).filter(row => row.delta).slice(0, compact ? 1 : 3) : [];
  const estimate = reportData && monthEstimate(reportData.current, today);
  return <section className="phase-card report-insights" aria-label={subscriptionsOnly ? 'Upcoming subscriptions' : 'Monthly insights'}>
    <div className="phase-between"><h2>{subscriptionsOnly ? 'Upcoming subscriptions' : 'Monthly insights'}</h2>{compact && <Link className="phase-link" to={subscriptionsOnly ? '/subscriptions' : '/analytics'}>{subscriptionsOnly ? 'Subscriptions' : 'Reports'}</Link>}</div>
    {masked ? <p className="phase-muted">Amounts are hidden.</p> : <>
      {!subscriptionsOnly && <>
        {report.isError ? <p role="alert">Insights could not be loaded. <button className="phase-link" onClick={() => void report.refetch()}>Retry insights</button></p>
          : report.isPending ? <p role="status">Loading insights…</p>
          : !hasComparison ? <p className="phase-muted">Category comparisons need spending data in both month-to-date periods.</p>
          : changes.length ? <ul className="report-insight-list">{changes.map(row => <li key={row.id}><strong>{row.name}</strong> spending {row.delta > 0 ? 'increased' : 'decreased'} by {money(Math.abs(row.delta))}
            {row.percent === null ? ' · No positive prior spending to calculate a percentage' : ` (${Number(Math.abs(row.percent).toFixed(1))}%)`}.</li>)}</ul>
          : <p className="phase-muted">Category totals match the previous month-to-date period.</p>}
        {hasComparison && <p className="phase-muted">Compared with the previous month through the same calendar day.</p>}
        {budget.data && budget.data.target > 0 && <p className="phase-list-line"><Link className="phase-link" to="/accounts?panel=budgets">Monthly budget</Link> · {money(Math.abs(budget.data.safeToSpend))} {budget.data.safeToSpend < 0 ? 'over budget' : 'remaining'}</p>}
        {!compact && reportData && <p className="phase-list-line">{estimate == null ? 'Month-end estimate needs seven completed days and spending on at least three of them.'
          : <>Estimated month-end spending <strong>{money(estimate)}</strong><span className="phase-muted block">Based on net spending per completed calendar day. Rounded to a whole currency unit.</span></>}</p>}
      </>}
      {(subscriptionsOnly || !compact) && (subscriptions.isPending ? <p role="status">Loading subscriptions…</p>
        : subscriptions.isError ? <p role="alert">Could not load recurring costs. <button className="phase-link" onClick={() => void subscriptions.refetch()}>Retry recurring costs</button></p>
        : recurring && <>
          {!compact && <p className="phase-list-line"><Link className="phase-link" to="/subscriptions">Recurring cost estimate</Link> · {money(recurring.monthly)} monthly · {money(recurring.annual)} annually</p>}
          {recurring.due.length ? <ul className="report-insight-list">{recurring.due.slice(0, compact ? 3 : 6).map(row => <li key={row.id}><strong>{row.name}</strong> · {money(row.amount_cents!)} · {row.next_due_date! < today ? 'Overdue since ' : 'Due '} {row.next_due_date}</li>)}</ul>
            : <p className="phase-muted">No active bills overdue or due in the next seven days.</p>}
        </>)}
    </>}
  </section>;
}
