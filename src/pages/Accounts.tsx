import { useState, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Plus, Trash2, BarChart3, Wallet, Tag, Settings, LogOut, ChevronRight, Database, FileSpreadsheet, Receipt, Sparkles,
  ArrowLeftRight, CalendarDays, HandCoins, Luggage, Repeat, Users, type LucideIcon,
} from 'lucide-react';
import { supabase } from '../lib/supabase/client';
import { useAccounts, useBudgets, useCategories } from '../lib/hooks/queries';
import { useAccountBalance } from '../lib/hooks/useMetrics';
import { useUIStore } from '../stores/useUIStore';
import ConfigurationModal from '../components/ConfigurationModal';
import ImportModal from '../components/ImportModal';
import { formatCurrency } from '../lib/utils';
import { isDemo } from '../lib/owner';
import { useOwnerPreferences } from '../lib/ownerPreferences';
import { expenseNative, nativeAndroid } from '../lib/native';
import AutomaticTracking from '../components/AutomaticTracking';
import { inboxAvailable } from '../lib/upi/inbox';
import BackupPanel from '../components/BackupPanel';
import PhaseSettings from '../components/PhaseSettings';

import { CATEGORY_ICONS } from '../lib/constants';
import { statementImportEnabled } from '../lib/statements/availability';
import './settings-design.css';

// ─── Section header ───────────────────────────────────────────────────────────
function SectionHeader({ icon: Icon, title, count, onAdd }: { icon: LucideIcon; title: string; count?: number; onAdd: () => void }) {
  return (
    <div className="settings-section-heading">
      <div className="flex items-center gap-2">
        <span className="settings-icon"><Icon size={17} aria-hidden="true" /></span>
        <h2>{title}</h2>
        {count !== undefined && (
          <span className="settings-section-summary">({count})</span>
        )}
      </div>
      <button
        aria-label={`Manage ${title.toLowerCase()}`}
        onClick={onAdd}
        className="phase-icon-button"
      >
        <Plus size={16} />
      </button>
    </div>
  );
}

import BudgetManager from '../components/core/BudgetManager';
import AccountManager from '../components/core/AccountManager';
import CategoryManager from '../components/core/CategoryManager';
import DangerZone from '../components/core/DangerZone';
import ReceiptPresetsManager from '../components/core/ReceiptPresetsManager';

import SyncStatusBadge from '../components/core/SyncStatusBadge';

const paymentTools = [
  ['/automation', 'Payment import', Receipt],
  ['/reconciliation', 'Balance reconciliation', ArrowLeftRight],
  ['/subscriptions', 'Subscriptions', Repeat],
  ['/friends', 'Friends', Users],
  ['/trips', 'Trips and events', Luggage],
  ['/savings', 'Savings goals', HandCoins],
  ['/calendar', 'Expense calendar', CalendarDays],
] as const;

function AccountTotal({ id, name, currency, hidden }: { id: string; name: string; currency: string; hidden: boolean }) {
  const { data } = useAccountBalance(id);
  return <div className="phase-between phase-list-line"><span>{name}{hidden ? ' · Hidden' : ''}</span>
    <span className="phase-money">{data == null ? '—' : formatCurrency(data, currency)}</span></div>;
}

export default function Accounts() {
  const [params, setParams] = useSearchParams();
  const panel = params.get('panel');
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [receiptOpen, setReceiptOpen] = useState(false);

  const { data: budgets } = useBudgets();
  const { data: accounts } = useAccounts();
  const { data: allAccounts } = useAccounts(true);
  const { data: categories } = useCategories();
  const { currency } = useUIStore();
  useOwnerPreferences();
  const [logoutError, setLogoutError] = useState(false);

  const handleLogout = async () => {
    try {
      if (nativeAndroid) await expenseNative.bindOwner({ owner: null, expiresAt: 0 });
      const { error } = await supabase.auth.signOut({ scope: 'local' });
      if (error) setLogoutError(true);
    } catch { setLogoutError(true); }
  };

  const [userName, setUserName] = useState<string>('');
  useEffect(() => {
    if (isDemo) return;
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.user) {
        const metadata = session.user.user_metadata;
        const name = metadata?.full_name || metadata?.name || session.user.email;
        if (name) setUserName(name);
      }
    });
  }, []);

  return (
    <div className="app-page settings settings-page pt-safe">
      {/* Header */}
      <div className="page-heading">
        <div>
          <h1 className="page-title">Accounts &amp; Settings</h1>
          {userName && (
            <p className="text-lg font-semibold text-p-primary mt-1">{userName}</p>
          )}
        </div>
        {!isDemo && <button
          onClick={() => useUIStore.getState().setHasSeenTutorial(false)}
          className="phase-chip shrink-0"
        >
          <Sparkles size={13} /> App tour
        </button>}
      </div>

      <div className="settings-grid">
        <nav className="p-card settings-card" aria-label="Payment tools">
          <h2>Payment tools</h2>
          <div className="settings-tools-grid">
            {statementImportEnabled && <Link className="settings-tool-link" to="/statements"><FileSpreadsheet size={16} aria-hidden="true" />Statement import</Link>}
            {paymentTools.map(([to, label, Icon]) => <Link key={to} className="settings-tool-link" to={to}><Icon size={16} aria-hidden="true" />{label}</Link>)}
          </div>
        </nav>
        {inboxAvailable && <AutomaticTracking accounts={accounts ?? []} />}
        {panel === 'balances' && <section className="p-card settings-card">
          <h2 className="font-semibold">Account breakdown</h2>
          <p className="phase-muted">Hidden accounts are excluded from available balance and included in spending insights.</p>
          {allAccounts?.map(account => <AccountTotal key={account.id} id={account.id} name={account.name ?? 'Account'} hidden={!!account.is_hidden} currency={currency} />)}
          {!allAccounts?.length && <p className="phase-muted">No accounts yet.</p>}
          <Link to="/" className="phase-link">Back to Home</Link>
        </section>}

        {/* Budgets */}
        <section className="p-card settings-card">
          <SectionHeader icon={BarChart3} title="Budgets" count={budgets?.length ?? 0} onAdd={() => setBudgetOpen(true)} />
          {(!budgets || budgets.length === 0) ? (
            <button onClick={() => setBudgetOpen(true)} className="w-full py-4 rounded-2xl border border-dashed border-p-outline text-sm text-p-text-sub hover:border-p-primary-border hover:text-p-primary transition-all flex items-center justify-center gap-2">
              <Plus size={15} /> Create your first budget
            </button>
          ) : (
            <>
              <ul>{budgets.slice(0, 3).map(b => (
                <li key={b.id} className="settings-row">
                  <span className="text-sm font-medium">{b.name}</span>
                  <div className="flex items-center gap-2">
                    {b.is_primary === 1 && <span className="settings-recency">Primary</span>}
                    <span className="mono-num text-p-text-sub">{formatCurrency(b.target_amount_cents ?? 0, currency, true)}</span>
                  </div>
                </li>
              ))}</ul>
              {(budgets.length ?? 0) > 3 && (
                <button onClick={() => setBudgetOpen(true)} className="phase-link gap-1">
                  View all {budgets.length} <ChevronRight size={12} />
                </button>
              )}
            </>
          )}
        </section>

        {/* Accounts */}
        <section className="p-card settings-card">
          <SectionHeader icon={Wallet} title="Accounts" count={accounts?.length ?? 0} onAdd={() => setAccountOpen(true)} />
          {(!accounts || accounts.length === 0) ? (
            <button onClick={() => setAccountOpen(true)} className="w-full py-4 rounded-2xl border border-dashed border-p-outline text-sm text-p-text-sub hover:border-p-primary-border hover:text-p-primary transition-all flex items-center justify-center gap-2">
              <Plus size={15} /> Link your first account
            </button>
          ) : (
            <>
              <ul>{accounts.slice(0, 3).map(a => (
                <li key={a.id} className="settings-row"><span className="text-sm font-medium">{a.name}</span>
                  <span className="mono-num text-p-text-sub">{formatCurrency(a.starting_balance_cents ?? 0, currency)}</span>
                </li>
              ))}</ul>
              {(accounts.length ?? 0) > 3 && (
                <button onClick={() => setAccountOpen(true)} className="phase-link gap-1">
                  View all {accounts.length} <ChevronRight size={12} />
                </button>
              )}
            </>
          )}
        </section>

        {/* Categories */}
        <section className="p-card settings-card">
          <SectionHeader icon={Tag} title="Categories" count={categories?.length ?? 0} onAdd={() => setCategoryOpen(true)} />
          {(!categories || categories.length === 0) ? (
            <button onClick={() => setCategoryOpen(true)} className="w-full py-4 rounded-2xl border border-dashed border-p-outline text-sm text-p-text-sub hover:border-p-primary-border hover:text-p-primary transition-all flex items-center justify-center gap-2">
              <Plus size={15} /> Add your first category
            </button>
          ) : (
            <div className="flex flex-wrap gap-2">
              {categories.slice(0, 8).map(c => {
                const IconEntry = CATEGORY_ICONS.find(i => i.name === c.icon);
                const IconEl = IconEntry?.Icon;
                return (
                  <span key={c.id} className="settings-category">
                    {IconEl && <IconEl size={14} aria-hidden="true" />}
                    {c.name}
                  </span>
                );
              })}
              {(categories.length ?? 0) > 8 && (
                <button onClick={() => setCategoryOpen(true)} className="phase-chip">
                  +{(categories.length ?? 0) - 8} more
                </button>
              )}
            </div>
          )}
        </section>

        {/* System settings */}
        <section className="settings-actions settings-card settings-action-list p-card overflow-hidden">
          <h2>Data and sync</h2>
          <button onClick={() => setImportOpen(true)} className="w-full flex items-center justify-between p-5 border-b border-p-outline hover:bg-p-surface-high transition-colors group">
            <div className="flex items-center gap-3">
              <FileSpreadsheet size={17} className="text-p-text-sub group-hover:text-p-primary transition-colors" />
              <span className="font-medium text-sm">Import Data</span>
            </div>
            <ChevronRight size={15} className="text-p-text-dim" />
          </button>
          <button onClick={() => setReceiptOpen(true)} className="w-full flex items-center justify-between p-5 border-b border-p-outline hover:bg-p-surface-high transition-colors group">
            <div className="flex items-center gap-3">
              <Receipt size={17} className="text-p-text-sub group-hover:text-p-primary transition-colors" />
              <span className="font-medium text-sm">Receipt Presets</span>
            </div>
            <ChevronRight size={15} className="text-p-text-dim" />
          </button>
          <button onClick={() => setConfigOpen(true)} className="w-full flex items-center justify-between p-5 border-b border-p-outline hover:bg-p-surface-high transition-colors group">
            <div className="flex items-center gap-3">
              <Settings size={17} className="text-p-text-sub group-hover:text-p-primary transition-colors" />
              <span className="font-medium text-sm">Configuration</span>
            </div>
            <ChevronRight size={15} className="text-p-text-dim" />
          </button>
          <div className="flex items-center justify-between p-5">
            <div className="flex items-center gap-3">
              <Database size={17} className="text-p-text-sub" />
              <span className="font-medium text-sm">Sync Status</span>
            </div>
            <SyncStatusBadge />
          </div>
          <button onClick={() => setDeleteOpen(true)} className="w-full flex items-center justify-between p-5 border-t border-p-outline hover:bg-p-rose-dim transition-colors group">
            <div className="flex items-center gap-3">
              <Trash2 size={17} className="text-p-rose" />
              <span className="font-medium text-sm text-p-rose">Delete Data</span>
            </div>
            <ChevronRight size={15} className="text-p-rose/50" />
          </button>
        </section>

        {/* Sign out */}
        {!isDemo && <button
          onClick={handleLogout}
          className="signout w-full flex items-center justify-center gap-2 py-4 rounded-full border border-p-rose/20 bg-p-rose-dim text-p-rose font-medium text-sm hover:brightness-110 active:scale-[0.98] transition-all"
        >
          <LogOut size={17} />
          Sign Out
        </button>}
        {logoutError && <p role="alert" className="phase-negative">Could not sign out. Try again.</p>}
      </div>

      <div className="settings-grid mt-4">
        <div className="grid gap-3"><PhaseSettings /></div>
        <div><BackupPanel /><Link className="phase-link" to="/friends?side=receivable">Friends balances</Link></div>
      </div>

      <BudgetManager open={budgetOpen || panel === 'budgets'} onClose={() => { setBudgetOpen(false); if (panel === 'budgets') setParams({}, { replace: true }); }} />
      <AccountManager open={accountOpen || panel === 'accounts'} onClose={() => { setAccountOpen(false); if (panel === 'accounts') setParams({}, { replace: true }); }} />
      <CategoryManager open={categoryOpen} onClose={() => setCategoryOpen(false)} />
      {configOpen && <ConfigurationModal open onOpenChange={setConfigOpen} />}
      <ImportModal open={importOpen} onClose={() => setImportOpen(false)} />
      {deleteOpen && <DangerZone open onClose={() => setDeleteOpen(false)} />}
      <ReceiptPresetsManager open={receiptOpen} onClose={() => setReceiptOpen(false)} />
    </div>
  );
}
