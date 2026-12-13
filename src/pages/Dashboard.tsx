import { ArrowDownLeft, ArrowRight, ArrowUpRight, Eye, EyeOff, Inbox, Settings, ChevronRight, Info } from 'lucide-react';
import { useLedgerToday } from '../lib/hooks/useAnalyticsData';
import './home.css';
import { Link } from 'react-router-dom';
import { useAccounts, useBudgets, useCategories } from '../lib/hooks/queries';
import { useAccountBalance, useBudgetMetrics, useMonthlyCashflow, useTotalLiquid } from '../lib/hooks/useMetrics';
import { useUIStore } from '../stores/useUIStore';
import { homeWidgets, useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { formatCurrency } from '../lib/utils';
import { budgetStatus, ledgerTimezone } from '../lib/ledger';
import { CategoryIcon, PostingRow } from '../components/PhaseUI';
import { rankCategories } from '../lib/quickCategories';
import { useFriends, useRecentGroups } from '../lib/hooks/useLedger';
import SyncStatusBadge from '../components/core/SyncStatusBadge';
import { lazy, Suspense, useState } from 'react';
import TransactionDetail from '../components/TransactionDetail';
import { withSmsBadge, type LogicalPosting } from '../lib/transactions';
import { useQuery } from '@tanstack/react-query';
import { powerSync } from '../lib/powersync/db';
import { statementImportEnabled } from '../lib/statements/availability';
import { inboxAvailable, useSmsPostingIds } from '../lib/upi/inbox';
import { useInboxSummary } from '../lib/upi/presentation';

const MonthBreakdown = lazy(() => import('../components/MonthBreakdown'));
const FinancialInsights = lazy(() => import('../components/FinancialInsights'));
const SavingsWidget = lazy(() => import('../components/SavingsWidget'));

function BudgetCard({ id, title }: { id: string | null; title: string }) {
  const metrics = useBudgetMetrics(id);
  const currency = useUIStore(state => state.currency);
  const { target, spent, safeToSpend } = metrics.data ?? { target: 0, spent: 0, safeToSpend: 0 };
  const { percent, fill, tone } = budgetStatus(spent, target);
  return (
    <Link to="/accounts?panel=budgets" className="phase-budget">
      <div className="phase-between"><h2>{title}</h2>
        {metrics.data && <span className={`phase-money phase-budget-amount ${tone === 'over' ? 'phase-negative' : ''}`}>
          {formatCurrency(Math.abs(safeToSpend), currency, true)} <span className="phase-muted">{safeToSpend < 0 ? 'over' : 'left'}</span>
        </span>}
      </div>
      {!id ? <p className="phase-muted">Set a monthly budget</p> : metrics.isPending ? <p className="phase-muted">Loading budget…</p>
        : metrics.isError ? <p className="phase-muted">Could not load budget</p> : <>
          <div className={`phase-progress ${tone}`} role="meter" aria-label="Budget used" aria-valuenow={fill} aria-valuemin={0} aria-valuemax={100}><span style={{ width: fill + '%' }} /></div>
          <div className="phase-between phase-muted"><span>{formatCurrency(spent, currency, true)} of {formatCurrency(target, currency, true)}</span>
            <span>{percent !== null ? Number(percent.toFixed(1)) + '% used' : 'Set a positive target'}</span>
          </div>
        </>}
    </Link>
  );
}

function AccountLine({ id, name }: { id: string; name: string }) {
  const currency = useUIStore(state => state.currency);
  const balance = useAccountBalance(id);
  return <div className="phase-between phase-list-line"><span>{name}</span><span className="phase-money">{balance.data == null ? '—' : formatCurrency(balance.data, currency)}</span></div>;
}

export default function Dashboard() {
  const accounts = useAccounts();
  const budgets = useBudgets();
  const categories = useCategories();
  const recent = useRecentGroups();
  const { data: smsPostingIds } = useSmsPostingIds();
  const balance = useTotalLiquid();
  const month = useMonthlyCashflow();
  const friends = useFriends();
  const { attention: inboxCount } = useInboxSummary();
  const preferences = useOwnerPreferences();
  const widgets = homeWidgets(preferences);
  const owner = useOwnerStore(state => state.owner);
  const pendingReviews = useQuery({
    queryKey: ['transactions', 'statement-review-count', owner],
    enabled: statementImportEnabled && !!owner,
    queryFn: () => powerSync.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM transactions WHERE user_id=? AND note LIKE '%[stmt-batch:%' AND note LIKE '%[stmt-kind:unresolved]%'", [owner]),
  });
  const { currency, openQuickEntry } = useUIStore();
  const [showBalance, setShowBalance] = useState(false);
  const [detail, setDetail] = useState<LogicalPosting | null>(null);
  const now = useLedgerToday();
  const [totalsOpen, setTotalsOpen] = useState(false);
  const amount = (value: number | undefined, compact = true) => value === undefined ? '—' : formatCurrency(value, currency, compact);
  const primary = budgets.data?.find(budget => budget.is_primary === 1);
  const quickCategories = rankCategories(categories.data ?? [], preferences.pinnedCategories, recent.data?.categories ?? []).slice(0, 4);

  return (
    <div className="phase-page phase-home">
      <header className="phase-header">
        <div className="phase-grow">
          <h1><span className="mobile-title">Expense Tracker</span><span className="desktop-title">Overview</span></h1>
          <div className="workspace-heading-meta">
            <p className="phase-muted">{now.toLocaleDateString('en-GB', { timeZone: ledgerTimezone, weekday: 'long', day: 'numeric', month: 'long' }).replace(/^(\S+) /, '$1, ')}</p>
            <SyncStatusBadge showIcon compact />
          </div>
        </div>
        <div className="dashboard-header-actions">
          {inboxAvailable && <Link className="phase-icon-button dashboard-inbox" to="/inbox"
            aria-label={inboxCount ? `Transaction Inbox, ${inboxCount} ${inboxCount === 1 ? 'payment needs' : 'payments need'} attention` : 'Transaction Inbox'}>
            <Inbox size={21} aria-hidden="true" />
            {inboxCount > 0 && <span aria-hidden="true" className="dashboard-inbox-badge">{inboxCount > 99 ? '99+' : inboxCount}</span>}
          </Link>}
          <Link className="phase-icon-button" to="/accounts" aria-label="Settings"><Settings size={21} aria-hidden="true" /></Link>
        </div>
      </header>
      <div className="phase-dashboard-grid">
        <div className="home-ledger">
          <div className="phase-hero">
            <svg className="balance-lines" viewBox="0 0 180 92" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth=".85">
              {Array.from({ length: 16 }, (_, i) => <path key={i}
                d={`M ${i * 4} -5 C 80 ${34 + i * 5}, 115 ${-48 + i * 6}, 189 ${40 + i * 4}`} />)}
            </svg>
            <Link className="phase-between phase-hero-link" to="/accounts?panel=balances" aria-label="View account balances">
              <span className="balance-label">Total available balance</span><ArrowRight size={18} aria-hidden="true" />
            </Link>
            <div className="phase-total-row">
              <p id="total-balance" className="phase-money phase-total">{showBalance ? amount(balance.data, false) : currency + '••••••'}</p>
              <button type="button" className="phase-balance-toggle" aria-label={showBalance ? 'Hide total balance' : 'Show total balance'} aria-controls="total-balance" onClick={() => setShowBalance(visible => !visible)}>
                {showBalance ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
              </button>
            </div>
            <button type="button" className="phase-two home-month" onClick={() => setTotalsOpen(true)} aria-haspopup="dialog">
              <span><span className="phase-muted"><ArrowDownLeft size={15} aria-hidden="true" /> Monthly income</span><span className="phase-money phase-positive">{amount(month.data?.income)}</span></span>
              <span><span className="phase-muted"><ArrowUpRight size={15} aria-hidden="true" /> Monthly expenses</span><span className="phase-money">{amount(month.data?.expense)}</span></span>
              <Info size={15} aria-hidden="true" /><span className="sr-only">Compare Home, Insights and budget totals</span>
            </button>
            {(balance.isError || month.isError) && <p className="phase-muted">Could not load totals</p>}
          </div>
          <BudgetCard id={primary?.id ?? null} title={now.toLocaleDateString('en-GB', { timeZone: ledgerTimezone, month: 'long' }) + ' budget'} />
          <section className="home-friends" aria-label="Friends balances">
            <Link to="/friends" className="phase-between">
              <h2>Friends</h2>
              <span className="home-net">Net <strong className="phase-money">{amount(friends.data?.reduce((total, person) => total + person.outstanding, 0))}</strong><ChevronRight size={16} aria-hidden="true" /></span>
            </Link>
            <div className="phase-two">
            {[true, false].map(receivable => {
              const people = friends.data?.filter(friend => receivable ? friend.receivable > 0 : friend.payable > 0);
              const Icon = receivable ? ArrowDownLeft : ArrowUpRight;
              const tone = receivable ? 'phase-positive' : 'phase-negative';
              return <Link key={String(receivable)} to={`/friends?side=${receivable ? 'receivable' : 'payable'}`} className="home-direction">
                <span className="phase-muted"><Icon size={15} className={tone} aria-hidden="true" />{receivable ? 'Owed to you' : 'You owe'}</span>
                <span className={`phase-money ${tone}`}>{amount(people?.reduce((sum, friend) => sum + (receivable ? friend.receivable : friend.payable), 0))}</span>
                <span className="phase-muted">{people ? `${people.length} ${people.length === 1 ? 'friend' : 'friends'}` : friends.isError ? 'Could not load' : 'Loading…'}</span>
              </Link>;
            })}
            </div>
          </section>
        </div>
        <div className="home-activity">
          <section className="phase-section phase-quick-section">
            <h2>Quick expense</h2>
            {quickCategories.length ? <div className="phase-four">{quickCategories.map(category =>
              <button key={category.id} type="button" className="phase-tile" title={category.name ?? undefined} onClick={() => openQuickEntry({ categoryId: category.id })}>
                <CategoryIcon name={category.name} icon={category.icon} id={category.id} /><span>{category.name}</span>
              </button>)}</div>
              : <p className="phase-muted">{categories.isPending ? 'Loading categories…' : <Link className="phase-link" to="/accounts?manage=categories">Manage categories</Link>}</p>}
            {!!preferences.favorites.length && <div className="phase-favorite-row">{preferences.favorites.slice(0, 4).map(favorite =>
              <button key={favorite.id} className="phase-chip" type="button" onClick={() => openQuickEntry({ ...favorite, id: crypto.randomUUID() })}>{favorite.label}</button>)}</div>}
          </section>
          {!!pendingReviews.data?.count && <Link to="/statements?view=inbox" className="home-inbox">
            <Inbox size={20} aria-hidden="true" />
            <span><strong>Review imported transactions</strong><small>{pendingReviews.data.count} waiting for review</small></span>
            <ArrowRight size={17} aria-hidden="true" />
          </Link>}
          <section className="phase-section phase-recent">
            <div className="phase-between"><h2>Recent transactions</h2><Link className="phase-link" to="/history">View all</Link></div>
            {recent.isPending ? <p className="phase-muted">Loading transactions…</p> : recent.isError ? <p className="phase-muted">Could not load transactions. <button className="phase-link" onClick={() => void recent.refetch()}>Retry</button></p>
              : recent.data.groups.length === 0 ? <div className="workspace-empty"><p>No transactions yet</p><button type="button" className="phase-link" onClick={() => openQuickEntry()}>Add an expense</button></div>
              : recent.data.groups.map(group => {
                const posting = withSmsBadge(group, smsPostingIds);
                return <PostingRow key={group.id} group={posting} currency={currency} onOpen={() => setDetail(posting)} />;
              })}
          </section>
        </div>
      </div>
      <div className="phase-dashboard-footer">
        {widgets.order.filter(widget => !widgets.hidden.includes(widget)).map(widget => widget === 'Monthly insights' || widget === 'Upcoming subscriptions'
          ? <Suspense key={widget} fallback={<p role="status" className="phase-card">Loading {widget.toLowerCase()}…</p>}><FinancialInsights compact subscriptionsOnly={widget === 'Upcoming subscriptions'} /></Suspense>
          : widget === 'Savings goals' ? <Suspense key={widget} fallback={<p role="status">Loading savings goals…</p>}><SavingsWidget /></Suspense>
          : widget === 'Account breakdown' && accounts.data?.length
          ? <details className="phase-card" key={widget}><summary>Account breakdown</summary>
              {accounts.data.map(account => <AccountLine key={account.id} id={account.id} name={account.name ?? 'Account'} />)}
              <p className="phase-muted">Hidden accounts are excluded from available balance and included in spending insights.</p>
            </details>
          : widget === 'Secondary budgets' && budgets.data?.some(budget => budget.id !== primary?.id)
            ? <details className="phase-card" key={widget}><summary>Secondary budgets</summary>
                {budgets.data.filter(budget => budget.id !== primary?.id).map(budget => <BudgetCard key={budget.id} id={budget.id} title={budget.name ?? 'Budget'} />)}
              </details> : null)}
      </div>
      {totalsOpen && <Suspense fallback={<p className="phase-toast" role="status">Loading totals…</p>}>
        <MonthBreakdown budgetId={primary?.id ?? null} now={now} close={() => setTotalsOpen(false)} />
      </Suspense>}
      {detail && <TransactionDetail group={detail} onClose={() => setDetail(null)} />}
    </div>
  );
}
