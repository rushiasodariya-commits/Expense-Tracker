import { Link } from 'react-router-dom';
import { budgetStatus, localDate } from '../lib/ledger';
import { categoryChanges, monthEstimate, recurringSummary, reportPeriods } from '../lib/reporting';
import { useReport, useReportSubscriptions } from '../lib/hooks/useReports';
import { useBudgets } from '../lib/hooks/queries';
import { useBudgetMetrics } from '../lib/hooks/useMetrics';
import { formatCurrency } from '../lib/utils';
import { useUIStore } from '../stores/useUIStore';
import { useOwnerPreferences } from '../lib/ownerPreferences';
import './monthly.css';

export function ChangeList({ changes, showTotals }: { changes: ReturnType<typeof categoryChanges>; showTotals?: boolean }) {
  const currency = useUIStore(state => state.currency);
  const money = (amount: number) => formatCurrency(amount, currency, true);
  return <ul className="spending-changes">{changes.map(row => <li key={row.id}>
    <span>{row.name}{showTotals && <small className="phase-muted">{money(row.before)} → {money(row.after)}</small>}</span>
    <span className={row.delta > 0 ? 'phase-negative' : row.delta < 0 ? 'phase-positive' : ''}>
      {row.delta > 0 ? '+' : ''}{money(row.delta)}
    </span>
    <span className="phase-muted">{row.percent === null ? <span title="No positive spending in the comparison period">—<span className="sr-only"> No positive prior spending</span></span>
      : Number(Math.abs(row.percent).toFixed(1)) + '%'}</span>
  </li>)}</ul>;
}

export default function FinancialInsights({ compact = false, subscriptionsOnly = false }: { compact?: boolean; subscriptionsOnly?: boolean }) {
  const { masked } = useOwnerPreferences();
  const currency = useUIStore(state => state.currency);
  const today = localDate();
  const periods = reportPeriods('this month', today, '', { start: today, end: today })!;
  const report = useReport(periods.period, periods.previous, !masked && !subscriptionsOnly);
  const subscriptions = useReportSubscriptions(!masked);
  const budgets = useBudgets();
  const primaryId = !masked && !subscriptionsOnly ? budgets.data?.find(row => row.is_primary === 1)?.id ?? null : null;
  const { data: budget } = useBudgetMetrics(primaryId);
  const status = budget && budgetStatus(budget.spent, budget.target);
  const recurring = subscriptions.data && recurringSummary(subscriptions.data, today);
  const money = (value: number) => formatCurrency(value, currency, true);
  const reportData = report.data;
  const hasComparison = !!reportData?.current.categories.length && !!reportData.prior?.categories.length;
  const changes = hasComparison ? categoryChanges(reportData.current.categories, reportData.prior!.categories).filter(row => row.delta).slice(0, compact ? 1 : 3) : [];
  const estimate = reportData && monthEstimate(reportData.current, today);
  const heading = subscriptionsOnly ? 'Upcoming subscriptions' : 'Monthly insights';
  return <section className={compact ? 'phase-card report-insights' : 'report-insights'} aria-label={heading}>
    <div className="phase-between"><h2>{heading}</h2>{compact && <Link className="phase-link" to={subscriptionsOnly ? '/subscriptions' : '/analytics'}>{subscriptionsOnly ? 'Subscriptions' : 'Reports'}</Link>}</div>
    {masked ? <p className="phase-muted">Amounts are hidden.</p> : <>
      {!subscriptionsOnly && <>
        {report.isError ? <p role="alert">Insights could not be loaded. <button className="phase-link" onClick={() => void report.refetch()}>Retry insights</button></p>
          : report.isPending ? <p role="status">Loading insights…</p>
          : !hasComparison ? <p className="phase-muted">Comparisons need spending in both months to date.</p>
          : changes.length ? <>
            <p className="phase-muted">Largest changes vs. last month through the same day</p>
            <ChangeList changes={changes} />
          </> : <p className="phase-muted">Spending matches last month through the same day.</p>}
        {budget && status && budget.target > 0 && <>
          <Link className="phase-between monthly-line" to="/accounts?panel=budgets">
            <span>Monthly budget</span>
            <strong className={budget.safeToSpend < 0 ? 'phase-negative' : ''}>{money(Math.abs(budget.safeToSpend))} {budget.safeToSpend < 0 ? 'over' : 'left'}</strong>
          </Link>
          {!compact && <>
            <div className={'phase-progress ' + status.tone} aria-hidden="true"><span style={{ width: status.fill + '%' }} /></div>
            <p className="phase-muted">{money(budget.spent)} of {money(budget.target)} · budget category rules apply</p>
          </>}
        </>}
        {!compact && reportData && <details>
          <summary>Month-end estimate <strong>{estimate == null ? 'Pending' : money(estimate)}</strong></summary>
          <p className="phase-muted">{estimate == null ? 'Needs seven completed days, at least three with spending, and positive net spending.'
            : 'Based on net spending per completed calendar day, rounded to a whole currency unit and at least the amount spent to date.'}</p>
        </details>}
      </>}
      {(subscriptionsOnly || !compact) && (subscriptions.isPending ? <p role="status">Loading subscriptions…</p>
        : subscriptions.isError ? <p role="alert">Could not load recurring costs. <button className="phase-link" onClick={() => void subscriptions.refetch()}>Retry recurring costs</button></p>
        : recurring && <>
          {!compact && <Link className="phase-between monthly-line" to="/subscriptions"><span>Recurring costs</span><strong>{money(recurring.monthly)}/mo · {money(recurring.annual)}/yr</strong></Link>}
          {recurring.due.length ? <ul>{recurring.due.slice(0, compact ? 3 : 6).map(row => <li className="phase-between" key={row.id}>
            <span>{row.name}<small className="phase-muted block">{row.next_due_date! < today ? 'Overdue since ' : 'Due '}{row.next_due_date}</small></span>
            <strong>{money(row.amount_cents!)}</strong>
          </li>)}</ul>
            : <p className="phase-muted">No bills overdue or due in the next seven days.</p>}
        </>)}
    </>}
  </section>;
}
