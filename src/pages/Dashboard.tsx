import { ArrowDownLeft, ArrowRight, ArrowUpRight, Eye, EyeOff, Inbox, Settings, WalletCards } from 'lucide-react';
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

const FinancialInsights = lazy(() => import('../components/FinancialInsights'));
const SavingsWidget = lazy(() => import('../components/SavingsWidget'));

function BudgetCard({ id, title }: { id: string | null; title: string }) {
  const metrics = useBudgetMetrics(id);
  const currency = useUIStore(state => state.currency);
  const { target, spent, safeToSpend } = metrics.data ?? { target: 0, spent: 0, safeToSpend: 0 };
  const { percent, fill, tone } = budgetStatus(spent, target);
  return (
    <Link to="/accounts?panel=budgets" className="phase-card phase-budget">
      <div className="phase-between"><h2>{title}</h2>
        {percent !== null && <span className="phase-muted">{Number(percent.toFixed(1))}% used</span>}
      </div>
      {!id ? <p className="phase-muted">Set a monthly budget</p> : metrics.isPending ? <p className="phase-muted">Loading budget…</p>
        : metrics.isError ? <p className="phase-muted">Could not load budget</p> : <>
          <p className={`phase-money phase-budget-amount ${tone === 'over' ? 'phase-negative' : ''}`}>
            {formatCurrency(Math.abs(safeToSpend), currency, true)} <span className="phase-muted">{safeToSpend < 0 ? 'over budget' : 'remaining'}</span>
          </p>
          <div className={`phase-progress ${tone}`} role="meter" aria-label="Budget used" aria-valuenow={fill} aria-valuemin={0} aria-valuemax={100}><span style={{ width: fill + '%' }} /></div>
          <p className="phase-muted">{formatCurrency(spent, currency, true)} spent of {formatCurrency(target, currency, true)}{target <= 0 ? ' · Set a positive target' : tone === 'over' ? ' · Limit reached' : ''}</p>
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
  const now = new Date();
  const amount = (value: number | undefined, compact = true) => value === undefined ? '—' : formatCurrency(value, currency, compact);
  const primary = budgets.data?.find(budget => budget.is_primary === 1);
  const quickCategories = rankCategories(categories.data ?? [], preferences.pinnedCategories, recent.data?.categories ?? []).slice(0, 4);

  return (
    <div className="phase-page phase-home">
      <header className="phase-header">
        <div className="phase-grow">
          <div className="workspace-heading-meta">
            <p className="phase-muted">{now.toLocaleDateString('en-GB', { timeZone: ledgerTimezone, weekday: 'long', day: 'numeric', month: 'long' }).replace(/^(\S+) /, '$1, ')}</p>
            <SyncStatusBadge showIcon compact />
          </div>
          <h1>Expense Tracker</h1>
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
          <div className="phase-card phase-hero">
            <Link className="phase-between phase-hero-link" to="/accounts?panel=balances" aria-label="View account balances">
              <span className="balance-label"><WalletCards size={17} aria-hidden="true" /> Total available balance</span><ArrowRight size={18} aria-hidden="true" />
            </Link>
            <div className="phase-total-row">
              <p id="total-balance" className="phase-money phase-total">{showBalance ? amount(balance.data, false) : '₹••••••'}</p>
              <button type="button" className="phase-balance-toggle" aria-label={showBalance ? 'Hide total balance' : 'Show total balance'} aria-controls="total-balance" onClick={() => setShowBalance(visible => !visible)}>
                {showBalance ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
              </button>
            </div>
            <hr />
            <div className="phase-two">
              <div><p className="phase-muted"><ArrowDownLeft size={15} aria-hidden="true" /> Monthly income</p><p className="phase-money phase-positive">{amount(month.data?.income)}</p></div>
              <div><p className="phase-muted"><ArrowUpRight size={15} aria-hidden="true" /> Monthly expenses</p><p className="phase-money">{amount(month.data?.expense)}</p></div>
            </div>
            {(balance.isError || month.isError) && <p className="phase-muted">Could not load totals</p>}
          </div>
          <BudgetCard id={primary?.id ?? null} title={now.toLocaleDateString('en-GB', { timeZone: ledgerTimezone, month: 'long' }) + ' budget'} />
          <section className="phase-two phase-friend-cards" aria-label="Friends balances">
            {[true, false].map(receivable => {
              const people = friends.data?.filter(friend => receivable ? friend.receivable > 0 : friend.payable > 0);
              const Icon = receivable ? ArrowDownLeft : ArrowUpRight;
              const tone = receivable ? 'phase-positive' : 'phase-negative';
              return <Link key={String(receivable)} to={`/friends?side=${receivable ? 'receivable' : 'payable'}`} className="phase-card">
                <div className="phase-friend-label phase-muted"><Icon size={15} className={tone} aria-hidden="true" />{receivable ? 'Friends owe you' : 'You owe friends'}</div>
                <p className={`phase-money ${tone}`}>{amount(people?.reduce((sum, friend) => sum + (receivable ? friend.receivable : friend.payable), 0))}</p>
                <p className="phase-muted">{people ? `${people.length} ${people.length === 1 ? 'friend' : 'friends'}` : friends.isError ? 'Could not load' : 'Loading…'}</p>
              </Link>;
            })}
            <Link className="phase-card split-net" to="/friends"><p className="phase-muted">Net outstanding</p><p className="phase-money">{amount(friends.data?.reduce((sum, friend) => sum + friend.outstanding, 0))}</p></Link>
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
              : recent.data.groups.slice(0, 3).map(group => {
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
      {detail && <TransactionDetail group={detail} onClose={() => setDetail(null)} />}
    </div>
  );
}
