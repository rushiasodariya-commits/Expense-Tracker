import * as Dialog from '@radix-ui/react-dialog';
import { Link } from 'react-router-dom';
import { ArrowUpRight, X } from 'lucide-react';
import { useBudgetMetrics, useMonthlyCashflow } from '../lib/hooks/useMetrics';
import { useReport } from '../lib/hooks/useReports';
import { useCategories } from '../lib/hooks/queries';
import { localDate } from '../lib/ledger';
import { formatCurrency } from '../lib/utils';
import { useUIStore } from '../stores/useUIStore';

export default function MonthBreakdown({ budgetId, now, close }: { budgetId: string | null; now: Date; close: () => void }) {
  const currency = useUIStore(state => state.currency);
  const today = localDate(now);
  const report = useReport({ start: today.slice(0, 7) + '-01', end: today });
  const month = useMonthlyCashflow();
  const { data: categories } = useCategories();
  const budget = useBudgetMetrics(budgetId);
  const money = (value?: number) => value == null ? '—' : formatCurrency(value, currency, true);
  const adjustments = budget.data?.contributions.filter(row => row.amount !== row.counted);
  const current = report.data?.current.totals;
  return <Dialog.Root open onOpenChange={open => { if (!open) close(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="phase-overlay" />
      <Dialog.Content className="phase-dialog month-breakdown">
        <div className="phase-between">
          <Dialog.Title>Monthly totals</Dialog.Title>
          <Dialog.Close className="phase-icon-button" aria-label="Close monthly totals"><X size={20} /></Dialog.Close>
        </div>
        <Dialog.Description className="phase-muted">
          Home includes all entries dated this month. Insights counts entries through today in Kolkata.
          Both count your share of splits and deduct refunds. Transfers and repayments are excluded.
        </Dialog.Description>
        <div className="month-figures">
          <span /><span>Income</span><span>Spending</span>
          <span>Through today</span><strong>{money(current?.income)}</strong><strong>{money(current?.spend)}</strong>
          <span>Full month</span><strong>{money(month.data?.income)}</strong><strong>{money(month.data?.expense)}</strong>
        </div>
        {report.isError || month.isError ? <p role="alert">Could not load the comparison.</p> : null}
        {budgetId && <>
          <div className="phase-between"><h3>Counted in budget</h3><strong>{money(budget.data?.spent)}</strong></div>
          {budget.isError ? <p role="alert">Could not load the budget.</p> : budget.data && (
            adjustments?.length ? <>
              <p className="phase-muted">These categories count differently toward the full month’s budget.</p>
              {adjustments.map(row => <div className="phase-list-line phase-between" key={row.category_id ?? ''}>
                <span>{categories?.find(c => c.id === row.category_id)?.name ?? 'Uncategorized'}
                  <small className="phase-muted block">{money(row.amount)} × {Math.round(row.weight * 100)}%</small>
                </span><strong>{money(row.counted)}</strong>
              </div>)}
            </> : <p className="phase-muted">Your budget includes all recorded spending this month.</p>
          )}
        </>}
        <Link to="/analytics" className="phase-link">Open Insights <ArrowUpRight size={16} /></Link>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
