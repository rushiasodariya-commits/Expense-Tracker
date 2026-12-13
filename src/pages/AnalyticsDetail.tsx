import { createElement, useState } from 'react';
import { useSpendTrends } from '../lib/hooks/useAnalyticsData';
import type { RangeWindow } from '../lib/analyticsRange';
import type { Report } from '../lib/reporting';
import { useCategories, useTransactions } from '../lib/hooks/queries';
import AnnotatedDonutChart from '../components/charts/AnnotatedDonutChart';
import DetailedAreaChart from '../components/charts/DetailedAreaChart';
import BarGroupChart from '../components/charts/BarGroupChart';
import { categoryPalette, type ChartCategory } from '../components/charts/categoryColors';
import { useUIStore } from '../stores/useUIStore';
import { useOwnerPreferences } from '../lib/ownerPreferences';
import { formatCurrency, cleanTransactionNote } from '../lib/utils';
import { ledgerTimezone, readNote } from '../lib/ledger';
import { Link } from 'react-router-dom';
import { ArrowDownRight, ArrowUpRight, ArrowLeftRight } from 'lucide-react';
import type { ReportView } from './Analytics';
import { getCategoryIcon } from '../lib/constants';

type AnalyticTransaction = NonNullable<ReturnType<typeof useTransactions>['data']>[number];

function TransactionRow({ tx, currency }: { tx: AnalyticTransaction; currency: string }) {
  const { setEditingTransactionId, setExpenseModalOpen } = useUIStore();
  const fields = readNote(tx.note).fields;
  const planningRoute = fields['saving-transfer'] ? '/savings'
    : fields['shared-personal'] || fields['shared-refund'] || fields['shared-settlement'] ? '/friends' : null;
  const badge = fields['shared-settlement'] ? 'Settlement' : fields['shared-refund'] ? 'Refund' : fields['shared-personal'] ? 'Personal share' : fields['saving-transfer'] ? 'Savings transfer' : null;
  const Icon = getCategoryIcon(tx.category_icon);
  const isTransfer = tx.type === 'transfer_out' || tx.type === 'transfer_in';
  const className = 'insight-tx';
  const contents = <>
      <div className="insights-transaction-copy flex items-center gap-3">
        <div className={tx.type === 'expense' ? 'p-expense-icon' : isTransfer ? 'p-transfer-icon' : 'p-income-icon'}>
          {isTransfer ? <ArrowLeftRight size={16} /> : Icon ? createElement(Icon, { size: 16 }) : tx.type === 'expense' ? <ArrowDownRight size={16} /> : <ArrowUpRight size={16} />}
        </div>
        <div className="min-w-0 break-words">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-semibold text-sm leading-tight line-clamp-1">
              {cleanTransactionNote(tx.note) || fields.merchant?.[0] || tx.category_name || (tx.type === 'expense' ? 'Expense' : isTransfer ? 'Transfer' : 'Income')}
            </span>
            {badge && <span className="text-xs text-p-text-sub">{badge}</span>}
            {tx.debt_id && tx.type === 'expense' && (
              <span className="text-[10px] font-bold text-amber-400 bg-amber-400/10 px-1.5 py-0.2 rounded-full border border-amber-400/20 leading-tight">
                Lent
              </span>
            )}
            {!tx.debt_id && tx.note?.includes('[split:') && (
              <span className="text-[10px] font-bold text-p-primary bg-p-primary-dim px-1.5 py-0.2 rounded-full border border-p-primary-border leading-tight">
                Split
              </span>
            )}
          </div>
          <div className="text-xs text-p-text-dim mt-0.5">
            {new Date(tx.occurred_at ?? '').toLocaleDateString('en-US', { timeZone: ledgerTimezone, month: 'short', day: 'numeric', year: 'numeric' })}
            {tx.category_name && <> · {tx.category_name}</>}
            {tx.account_name && <> · {tx.account_name}</>}
          </div>
        </div>
      </div>
      <span className={`font-semibold text-sm mono-num ${
        tx.type === 'expense' ? 'text-p-text' : isTransfer ? 'text-p-text-sub' : 'text-p-mint'
      }`}>
        {tx.type === 'expense' ? '−' : isTransfer ? '⇄' : '+'}{formatCurrency(tx.amount_cents ?? 0, currency).replace('-', '')}
      </span>
  </>;
  return planningRoute ? <Link className={className} to={planningRoute}>{contents}</Link>
    : <button type="button" className={className} onClick={() => { setEditingTransactionId(tx.id); setExpenseModalOpen(true); }}>{contents}</button>;
}


function Transactions({ period }: { period: RangeWindow }) {
  const currency = useUIStore(state => state.currency);
  const [txFilter, setTxFilter] = useState<'all' | 'expense' | 'income'>('all');
  const { data: allTxs, isPending, isError } = useTransactions(period);
  const visibleTxs = allTxs?.filter(tx => !readNote(tx.note).fields['shared-cash']) ?? [];
  const filteredTxs = visibleTxs.filter(tx => {
    const fields = readNote(tx.note).fields;
    if (txFilter === 'all') return true;
    if (fields['shared-settlement']) return false;
    return (fields['shared-refund'] ? 'expense' : tx.type) === txFilter;
  });

  return <section className="insight-transactions">
    <div className="phase-between">
      <h2>All Transactions {allTxs ? `(${visibleTxs.length})` : ''}</h2>
      <div role="group" aria-label="Transaction type">
        {(['all', 'expense', 'income'] as const).map(f => (
          <button key={f} onClick={() => setTxFilter(f)} aria-pressed={txFilter === f}>
            {f === 'all' ? 'All' : f === 'expense' ? 'Expenses' : 'Income'}
          </button>
        ))}
      </div>
    </div>
    {isError ? <p role="alert">Could not load transactions.</p> : isPending ? <p role="status">Loading transactions…</p>
      : !filteredTxs.length ? <p className="phase-muted">No transactions found</p>
      : filteredTxs.map(tx => <TransactionRow key={tx.id} tx={tx} currency={currency} />)}
  </section>;
}

function Trends({ period, data }: { period: RangeWindow; data: ChartCategory[] }) {
  const trends = useSpendTrends(period);
  const [selected, setSelected] = useState<string[]>([]);
  const compare = data.filter(row => selected.includes(row.id));
  if (trends.isPending) return <p role="status">Loading spending trends…</p>;
  if (trends.isError) return <p role="alert">Could not load trends. <button className="phase-link" onClick={() => void trends.refetch()}>Retry</button></p>;
  if (!data.length) return <p className="phase-muted">No personal spending in this period.</p>;
  return <>
    <section>
      <div className="trend-heading">
        <h2>Daily spending</h2>
        <details className="trend-compare">
          <summary>Compare categories</summary>
          <fieldset>
            <legend className="sr-only">Daily and weekly categories</legend>
            {data.map(row => <label key={row.id}>
              <input type="checkbox" checked={selected.includes(row.id)} onChange={e => setSelected(
                e.target.checked ? [...selected, row.id] : selected.filter(item => item !== row.id)
              )} />
              <i className="report-dot" aria-hidden="true" style={{ background: row.color }} />{row.name}
            </label>)}
          </fieldset>
        </details>
      </div>
      {compare.length > 0 && <button className="insight-action" onClick={() => setSelected([])}>Show total spending</button>}
      <DetailedAreaChart data={trends.data.daily} compare={compare} />
    </section>
    <section><h2>Weekly breakdown</h2>
      <BarGroupChart data={trends.data.weekly} categories={data} compare={compare} />
    </section>
  </>;
}

export default function AnalyticsDetail({ view, period, categories }: {
  view: ReportView; period: RangeWindow; categories: Report['categories'];
}) {
  const { categoryColors } = useOwnerPreferences();
  const { data: directory } = useCategories();
  const color = categoryPalette(directory?.map(item => item.id) ?? [], categoryColors);
  const data = categories.map(row => ({ ...row, color: color(row.id) }));
  if (view === 'Categories') return <AnnotatedDonutChart data={data} />;
  if (view === 'Trends') return <Trends period={period} data={data} />;
  return <Transactions period={period} />;
}
