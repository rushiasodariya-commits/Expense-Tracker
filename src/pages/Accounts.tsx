import { useState, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Plus, Trash2, BarChart3, Wallet, Tag, Settings, LogOut, ChevronRight, Database, FileSpreadsheet, Receipt, Sparkles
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
import BackupPanel from '../components/BackupPanel';
import PhaseSettings from '../components/PhaseSettings';

import { CATEGORY_ICONS, CAT_COLORS } from '../lib/constants';

// ─── Section header ───────────────────────────────────────────────────────────
function SectionHeader({ icon: Icon, title, count, onAdd }: { icon: any; title: string; count?: number; onAdd: () => void }) {
  return (
    <div className="flex items-center justify-between mb-4">
      <div className="flex items-center gap-2.5">
        <Icon size={17} className="text-p-primary" />
        <span className="font-semibold text-[15px] tracking-tight">{title}</span>
        {count !== undefined && (
          <span className="text-[10px] font-bold text-p-text-sub bg-white/[0.06] border border-p-outline px-2 py-0.5 rounded-full">
            {count}
          </span>
        )}
      </div>
      <button
        aria-label={`Manage ${title.toLowerCase()}`}
        onClick={onAdd}
        className="w-8 h-8 rounded-full bg-p-primary-dim border border-p-primary-border text-p-primary flex items-center justify-center hover:brightness-110 transition-all"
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
    <div className="app-page settings pt-safe">
      {/* Header */}
      <div className="page-heading">
        <div>
          <h1 className="page-title">Accounts &amp; Settings</h1>
          {userName && (
            <p className="text-lg font-semibold text-p-primary mt-1">{userName}</p>
          )}
          <p className="text-sm text-p-text-sub mt-0.5">Accounts, budgets, and preferences</p>
        </div>
        {!isDemo && <button
          onClick={() => useUIStore.getState().setHasSeenTutorial(false)}
          className="flex items-center gap-1.5 px-3 py-1.5 mt-1 rounded-full bg-p-surface border border-p-outline text-xs font-semibold text-p-text-sub hover:text-p-primary hover:border-p-primary/30 transition-all"
        >
          <Sparkles size={13} /> App tour
        </button>}
      </div>

      <div className="settings-grid">
        <nav className="p-card p-5" aria-label="Payment tools">
          <h2 className="font-semibold">Payment tools</h2>
          <div className="phase-actions">
            <Link className="phase-chip" to="/automation">Payment import</Link>
            <Link className="phase-chip" to="/reconciliation">Balance reconciliation</Link>
            <Link className="phase-chip" to="/subscriptions">Subscriptions</Link>
            <Link className="phase-chip" to="/friends">Friends</Link>
            <Link className="phase-chip" to="/trips">Trips and events</Link>
            <Link className="phase-chip" to="/savings">Savings goals</Link>
            <Link className="phase-chip" to="/calendar">Expense calendar</Link>
          </div>
        </nav>
        {panel === 'balances' && <section className="p-card p-5">
          <h2 className="font-semibold">Account breakdown</h2>
          <p className="phase-muted">Hidden accounts are excluded from available balance and included in spending insights.</p>
          {allAccounts?.map(account => <AccountTotal key={account.id} id={account.id} name={account.name ?? 'Account'} hidden={!!account.is_hidden} currency={currency} />)}
          {!allAccounts?.length && <p className="phase-muted">No accounts yet.</p>}
          <Link to="/" className="phase-link">Back to Home</Link>
        </section>}

        {/* Budgets */}
        <div className="p-card p-5">
          <SectionHeader icon={BarChart3} title="Budgets" count={budgets?.length ?? 0} onAdd={() => setBudgetOpen(true)} />
          {(!budgets || budgets.length === 0) ? (
            <button onClick={() => setBudgetOpen(true)} className="w-full py-4 rounded-2xl border border-dashed border-p-outline text-sm text-p-text-sub hover:border-p-primary-border hover:text-p-primary transition-all flex items-center justify-center gap-2">
              <Plus size={15} /> Create your first budget
            </button>
          ) : (
            <div className="flex flex-col">
              {budgets.slice(0, 3).map((b: any) => (
                <div key={b.id} className="flex items-center justify-between py-3 border-b border-p-outline last:border-0">
                  <span className="text-sm font-medium">{b.name}</span>
                  <div className="flex items-center gap-2">
                    {b.is_primary === 1 && <span className="text-[10px] font-bold text-p-primary bg-p-primary-dim border border-p-primary-border px-2 py-0.5 rounded-full">PRIMARY</span>}
                    <span className="mono-num text-p-text-sub">{formatCurrency(b.target_amount_cents, currency).replace('.00', '')}</span>
                  </div>
                </div>
              ))}
              {(budgets.length ?? 0) > 3 && (
                <button onClick={() => setBudgetOpen(true)} className="text-xs text-p-primary flex items-center gap-1 pt-3">
                  View all {budgets.length} <ChevronRight size={12} />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Accounts */}
        <div className="p-card p-5">
          <SectionHeader icon={Wallet} title="Accounts" count={accounts?.length ?? 0} onAdd={() => setAccountOpen(true)} />
          {(!accounts || accounts.length === 0) ? (
            <button onClick={() => setAccountOpen(true)} className="w-full py-4 rounded-2xl border border-dashed border-p-outline text-sm text-p-text-sub hover:border-p-primary-border hover:text-p-primary transition-all flex items-center justify-center gap-2">
              <Plus size={15} /> Link your first account
            </button>
          ) : (
            <div className="flex flex-col">
              {accounts.slice(0, 3).map((a: any) => (
                <div key={a.id} className="flex items-center justify-between py-3 border-b border-p-outline last:border-0">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-full bg-p-primary-dim border border-p-primary-border flex items-center justify-center">
                      <Wallet size={14} className="text-p-primary" />
                    </div>
                    <span className="text-sm font-medium">{a.name}</span>
                  </div>
                  <span className="mono-num text-p-text-sub">{formatCurrency(a.starting_balance_cents, currency)}</span>
                </div>
              ))}
              {(accounts.length ?? 0) > 3 && (
                <button onClick={() => setAccountOpen(true)} className="text-xs text-p-primary flex items-center gap-1 pt-3">
                  View all {accounts.length} <ChevronRight size={12} />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Categories */}
        <div className="p-card p-5">
          <SectionHeader icon={Tag} title="Categories" count={categories?.length ?? 0} onAdd={() => setCategoryOpen(true)} />
          {(!categories || categories.length === 0) ? (
            <button onClick={() => setCategoryOpen(true)} className="w-full py-4 rounded-2xl border border-dashed border-p-outline text-sm text-p-text-sub hover:border-p-primary-border hover:text-p-primary transition-all flex items-center justify-center gap-2">
              <Plus size={15} /> Add your first category
            </button>
          ) : (
            <div className="flex flex-wrap gap-2">
              {categories.slice(0, 8).map((c: any, idx: number) => {
                const col = CAT_COLORS[idx % CAT_COLORS.length];
                const IconEntry = CATEGORY_ICONS.find(i => i.name === c.icon);
                const IconEl = IconEntry?.Icon;
                return (
                  <span key={c.id} className="flex items-center gap-1.5 text-[12px] font-semibold px-3 py-1.5 rounded-full" style={{ background: col.bg, color: col.text, border: `1px solid ${col.border}` }}>
                    {IconEl && <IconEl size={12} />}
                    {c.name}
                  </span>
                );
              })}
              {(categories.length ?? 0) > 8 && (
                <button onClick={() => setCategoryOpen(true)} className="text-[12px] text-p-primary px-3 py-1.5 rounded-full bg-p-primary-dim border border-p-primary-border">
                  +{(categories.length ?? 0) - 8} more
                </button>
              )}
            </div>
          )}
        </div>

        {/* System settings */}
        <div className="settings-actions p-card overflow-hidden">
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
        </div>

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
        <div><PhaseSettings /></div>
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
