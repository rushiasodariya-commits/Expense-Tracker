import { createElement, useState } from 'react';
import { useCategorySpend, useSpendTrends, useLedgerToday } from '../lib/hooks/useAnalyticsData';
import { defaultDateRange, formatRangeWindow, getRangeWindow, type DateRange } from '../lib/analyticsRange';
import { useTransactions } from '../lib/hooks/queries';
import AnnotatedDonutChart from '../components/charts/AnnotatedDonutChart';
import DetailedAreaChart from '../components/charts/DetailedAreaChart';
import BarGroupChart from '../components/charts/BarGroupChart';
import TreemapChart from '../components/charts/TreemapChart';
import { useUIStore } from '../stores/useUIStore';
import { formatCurrency, cleanTransactionNote } from '../lib/utils';
import { ledgerTimezone, readNote } from '../lib/ledger';
import { Link } from 'react-router-dom';
import { ArrowDownRight, ArrowUpRight, ChevronLeft, ChevronRight, ArrowLeftRight, ReceiptText } from 'lucide-react';
import { getCategoryIcon } from '../lib/constants';

const RANGES: { label: string; value: DateRange }[] = [
  { label: '7D', value: '7d' },
  { label: 'This Month', value: 'month' },
  { label: '3M', value: '3m' },
  { label: '6M', value: '6m' },
  { label: 'All', value: 'all' },
];

function RangePicker({ value, onChange }: { value: DateRange; onChange: (r: DateRange) => void }) {
  return (
    <div className="flex flex-wrap gap-1 bg-p-surface rounded-2xl p-1 border border-p-outline" role="group" aria-label="Date range">
      {RANGES.map(r => (
        <button
          key={r.value}
          aria-pressed={value === r.value}
          onClick={() => onChange(r.value)}
          className={`flex-1 py-1.5 rounded-xl text-xs font-bold transition-all ${
            value === r.value
              ? 'bg-p-primary text-[#1e1040] shadow-sm'
              : 'text-p-text-sub hover:text-p-text'
          }`}
        >
          {r.label}
        </button>
      ))}
    </div>
  );
}

type AnalyticTransaction = NonNullable<ReturnType<typeof useTransactions>['data']>[number];

function TransactionRow({ tx, currency }: { tx: AnalyticTransaction; currency: string }) {
  const { setEditingTransactionId, setExpenseModalOpen } = useUIStore();
  const fields = readNote(tx.note).fields;
  const planningRoute = fields['saving-transfer'] ? '/savings'
    : fields['shared-personal'] || fields['shared-refund'] || fields['shared-settlement'] ? '/friends' : null;
  const badge = fields['shared-settlement'] ? 'Settlement' : fields['shared-refund'] ? 'Refund' : fields['shared-personal'] ? 'Personal share' : fields['saving-transfer'] ? 'Savings transfer' : null;
  const Icon = getCategoryIcon(tx.category_icon);
  const isTransfer = tx.type === 'transfer_out' || tx.type === 'transfer_in';
  const className = 'w-full text-left flex items-center justify-between py-3 border-b border-p-outline last:border-0 hover:bg-p-surface-high cursor-pointer transition-colors px-2 -mx-2 rounded-xl';
  const contents = <>
      <div className="flex items-center gap-3">
        <div className={tx.type === 'expense' ? 'p-expense-icon' : isTransfer ? 'p-transfer-icon' : 'p-income-icon'}>
          {isTransfer ? <ArrowLeftRight size={16} /> : Icon ? createElement(Icon, { size: 16 }) : tx.type === 'expense' ? <ArrowDownRight size={16} /> : <ArrowUpRight size={16} />}
        </div>
        <div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-semibold text-sm leading-tight line-clamp-1">
              {cleanTransactionNote(tx.note) || (tx.type === 'expense' ? 'Expense' : isTransfer ? 'Transfer' : 'Income')}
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

export default function AnalyticsDetail() {
  const [range, setRange] = useState<DateRange>(defaultDateRange);
  const [tab, setTab] = useState<'charts' | 'transactions'>('charts');
  const [txFilter, setTxFilter] = useState<'all' | 'expense' | 'income'>('all');
  const [offset, setOffset] = useState(0);
  const today = useLedgerToday();
  const period = getRangeWindow(range, offset, today);

  const handleRangeChange = (r: DateRange) => {
    setRange(r);
    setOffset(0);
  };

  const { currency } = useUIStore();
  const { data: categoryData, isLoading: catLoading } = useCategorySpend(period, tab === 'charts');
  const positiveCategories = categoryData?.filter(category => category.total > 0) ?? [];
  const refundsExceedingSpending = categoryData?.filter(category => category.total < 0) ?? [];
  const { data: trends, isLoading: trendsLoading } = useSpendTrends(period, tab === 'charts');
  const { data: allTxs, isLoading: txsLoading } = useTransactions(period);

  const visibleTxs = allTxs?.filter(tx => !readNote(tx.note).fields['shared-cash']) ?? [];
  const filteredTxs = visibleTxs.filter(tx => {
    const fields = readNote(tx.note).fields;
    if (txFilter === 'all') return true;
    if (fields['shared-settlement']) return false;
    return (fields['shared-refund'] ? 'expense' : tx.type) === txFilter;
  });

  return (
    <div className="app-page analytics pt-safe">
      {/* Header */}

      {/* Tab switcher */}
      <div className="chart-tabs flex gap-1 bg-p-surface rounded-2xl p-1 border border-p-outline mb-4">
        <button
          onClick={() => setTab('charts')}
          className={`flex-1 py-2 rounded-xl text-sm font-semibold transition-all ${
            tab === 'charts' ? 'bg-p-primary text-[#1e1040]' : 'text-p-text-sub hover:text-p-text'
          }`}
        >
          Charts
        </button>
        <button
          onClick={() => setTab('transactions')}
          className={`flex-1 py-2 rounded-xl text-sm font-semibold transition-all ${
            tab === 'transactions' ? 'bg-p-primary text-[#1e1040]' : 'text-p-text-sub hover:text-p-text'
          }`}
        >
          All Transactions {allTxs ? `(${visibleTxs.length})` : ''}
        </button>
      </div>

      <div className="chart-controls mb-4">
        <RangePicker value={range} onChange={handleRangeChange} />
        {range !== 'all' && (
          <div className="flex items-center justify-between bg-p-surface rounded-2xl p-2 border border-p-outline">
            <button
              type="button" aria-label="Previous period"
              onClick={() => setOffset(o => o + 1)}
              className="p-2 rounded-xl text-p-text-sub hover:text-p-text hover:bg-p-surface-high transition-colors"
            >
              <ChevronLeft size={20} aria-hidden="true" />
            </button>
            <span role="status" className="text-sm font-semibold tracking-wide text-p-text-sub text-center">
              {formatRangeWindow(range, period)}
            </span>
            <button
              type="button" aria-label="Next period"
              onClick={() => setOffset(o => Math.max(0, o - 1))}
              disabled={offset === 0}
              className={`p-2 rounded-xl transition-colors ${offset === 0 ? 'text-p-outline cursor-not-allowed' : 'text-p-text-sub hover:text-p-text hover:bg-p-surface-high'}`}
            >
              <ChevronRight size={20} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {tab === 'charts' ? (
        <div className="chart-grid">
          {/* Annotated Donut */}
          <div className="p-card p-6 border border-p-outline">
            <p className="chart-title">By Category</p>
            {catLoading ? <div className="h-80 animate-pulse bg-p-surface-high rounded-2xl" /> : <AnnotatedDonutChart data={positiveCategories} />}
            {refundsExceedingSpending.map(category => <p className="phase-muted" key={category.category}>
              {category.category} · Net refund {formatCurrency(-category.total, currency)}</p>)}
          </div>

          {/* Detailed Area Chart */}
          <div className="p-card p-6 border border-p-outline">
            <p className="chart-title">Daily Trend</p>
            {trendsLoading
              ? <div className="h-72 animate-pulse bg-p-surface-high rounded-2xl mt-2" />
              : <DetailedAreaChart data={trends?.daily ?? []} keys={trends?.categories ?? []} />}
          </div>

          {/* Grouped Bar Chart */}
          <div className="p-card p-6 border border-p-outline">
            <p className="chart-title">Weekly Breakdown</p>
            {trendsLoading
              ? <div className="h-64 animate-pulse bg-p-surface-high rounded-2xl mt-2" />
              : <BarGroupChart data={trends?.weekly ?? []} keys={trends?.categories ?? []} />}
          </div>

          {/* Treemap Breakdown */}
          <div className="p-card p-6 border border-p-outline">
            <p className="chart-title">Spend Map</p>
            {catLoading ? <div className="h-64 animate-pulse bg-p-surface-high rounded-2xl" /> : <TreemapChart data={positiveCategories} />}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {/* Type filter */}
          <div className="flex gap-1 bg-p-surface rounded-2xl p-1 border border-p-outline" role="group" aria-label="Transaction type">
            {(['all', 'expense', 'income'] as const).map(f => (
              <button
                key={f}
                aria-pressed={txFilter === f}
                onClick={() => setTxFilter(f)}
                className={`flex-1 py-1.5 rounded-xl text-xs font-bold transition-all capitalize ${
                  txFilter === f ? 'bg-p-primary text-[#1e1040]' : 'text-p-text-sub hover:text-p-text'
                }`}
              >
                {f === 'all' ? 'All' : f === 'expense' ? 'Expenses' : 'Income'}
              </button>
            ))}
          </div>

          {/* Transaction list */}
          <div className="p-card px-5 py-2">
            {txsLoading ? (
              [...Array(6)].map((_, i) => <div key={i} className="h-16 my-2 rounded-2xl bg-p-surface animate-pulse" />)
            ) : filteredTxs.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 gap-2 text-p-text-sub">
                <ReceiptText size={36} strokeWidth={1.4} className="empty-receipt" />
                <p className="text-sm">No transactions found</p>
              </div>
            ) : (
              filteredTxs.map(tx => (
                <TransactionRow key={tx.id} tx={tx} currency={currency} />
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
