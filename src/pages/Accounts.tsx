import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, ArrowLeftRight, Bell, CalendarDays, ChartNoAxesColumn, ChevronDown, Database, FileSpreadsheet,
  HandCoins, Inbox, LogOut, Luggage, Palette, Receipt, Repeat, Shield, Sparkles, Tag, Trash2, UserRound, Users, Wallet,
} from 'lucide-react';
import { supabase } from '../lib/supabase/client';
import { useAccounts, useBudgets, useCategories } from '../lib/hooks/queries';
import { useAccountBalance } from '../lib/hooks/useMetrics';
import { useUIStore } from '../stores/useUIStore';
import { formatCurrency } from '../lib/utils';
import { isDemo } from '../lib/owner';
import { useOwnerPreferences } from '../lib/ownerPreferences';
import { expenseNative, nativeAndroid, smsInboxTestAvailable } from '../lib/native';
import { inboxAvailable } from '../lib/upi/inbox';
import { useInboxSummary, useTrackingStatus } from '../lib/upi/presentation';
import { statementImportEnabled } from '../lib/statements/availability';
import BackupPanel from '../components/BackupPanel';
import PhaseSettings from '../components/PhaseSettings';
import SettingsRow from '../components/SettingsRow';
import ConfigurationModal from '../components/ConfigurationModal';
import ImportModal from '../components/ImportModal';
import BudgetManager from '../components/core/BudgetManager';
import AccountManager from '../components/core/AccountManager';
import CategoryManager from '../components/core/CategoryManager';
import DangerZone from '../components/core/DangerZone';
import ReceiptPresetsManager from '../components/core/ReceiptPresetsManager';
import SyncStatusBadge from '../components/core/SyncStatusBadge';
import './settings-design.css';

const tools = [
  ['/reconciliation', 'Balance reconciliation', ArrowLeftRight],
  ['/trips', 'Trips and events', Luggage],
  ['/savings', 'Savings goals', HandCoins],
  ['/calendar', 'Expense calendar', CalendarDays],
] as const;

function Group({ title, children }: { title: string; children: ReactNode }) {
  return <section className="settings-section">
    <h2>{title}</h2>
    <div className="settings-group">{children}</div>
  </section>;
}

function AccountTotal({ id, name, currency, hidden }: { id: string; name: string; currency: string; hidden: boolean }) {
  const { data } = useAccountBalance(id);
  return <div className="phase-between phase-list-line settings-account-total">
    <span>{name}{hidden ? ' · Hidden' : ''}</span>
    <span className="phase-money">{data == null ? '—' : formatCurrency(data, currency)}</span>
  </div>;
}

type Manager = 'accounts' | 'budgets' | 'categories' | 'configuration' | 'import' | 'delete' | 'receipts';

export default function Accounts() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { state: locationState } = useLocation();
  const panel = params.get('panel');
  const manager = params.get('manage') ?? (panel === 'accounts' || panel === 'budgets' ? panel : null);
  const { data: budgets } = useBudgets();
  const { data: accounts } = useAccounts();
  const { data: allAccounts } = useAccounts(true);
  const { data: categories } = useCategories();
  const currency = useUIStore(state => state.currency);
  const { theme } = useOwnerPreferences();
  const { status } = useTrackingStatus();
  const { inbox, count } = useInboxSummary();
  const [logoutError, setLogoutError] = useState(false);
  const [userName, setUserName] = useState('');

  const handleLogout = async () => {
    try {
      if (nativeAndroid) await expenseNative.bindOwner({ owner: null, expiresAt: 0 });
      const { error } = await supabase.auth.signOut({ scope: 'local' });
      if (error) setLogoutError(true);
    } catch { setLogoutError(true); }
  };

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

  function openManager(name: Manager) {
    const next = new URLSearchParams(params);
    next.set('manage', name);
    setParams(next, { state: { openedManager: true } });
  }

  function closeManager() {
    if (locationState?.openedManager) {
      void navigate(-1);
      return;
    }
    const next = new URLSearchParams(params);
    next.delete('manage');
    if (panel === 'accounts' || panel === 'budgets') next.delete('panel');
    setParams(next, { replace: true });
  }

  const title = panel === 'balances' ? 'Accounts' : panel === 'preferences' ? 'Preferences'
    : panel === 'data' ? 'Data and storage' : 'Accounts & Settings';
  const subpage = title !== 'Accounts & Settings';

  return <div className="phase-page settings-page settings-hub">
    <header className="phase-header">
      {subpage && <Link to="/accounts" className="phase-icon-button" aria-label="Back to Accounts & Settings"><ArrowLeft size={20} aria-hidden="true" /></Link>}
      <h1>{title}</h1>
    </header>

    {panel === 'balances' ? <>
      <section className="phase-card">
        <h2>Account breakdown</h2>
        <p className="phase-muted">Hidden accounts are excluded from available balance and included in spending insights.</p>
        {allAccounts?.map(account => <AccountTotal key={account.id} id={account.id} name={account.name ?? 'Account'} hidden={!!account.is_hidden} currency={currency} />)}
        {!allAccounts?.length && <p className="phase-muted">No accounts yet.</p>}
        <Link to="/" className="phase-link">Back to Home</Link>
      </section>
      <Group title="Manage"><SettingsRow icon={Wallet} title="Manage accounts" onClick={() => openManager('accounts')} /></Group>
    </> : panel === 'preferences' ? <>
      <Group title="Personalization">
        <SettingsRow icon={Palette} title="Currency and accent" onClick={() => openManager('configuration')} />
        <SettingsRow icon={Tag} title="Manage categories" onClick={() => openManager('categories')} />
        <SettingsRow icon={Receipt} title="Receipt presets" onClick={() => openManager('receipts')} />
      </Group>
      <PhaseSettings />
    </> : panel === 'data' ? <>
      <Group title="Import and sync">
        {statementImportEnabled && <SettingsRow icon={FileSpreadsheet} to="/statements" title="Statement import" />}
        <SettingsRow icon={Receipt} to="/automation" title="Payment import" />
        <SettingsRow icon={FileSpreadsheet} title="Import Data" onClick={() => openManager('import')} />
        <div className="settings-sync">
          <span className="settings-icon"><Database size={18} aria-hidden="true" /></span>
          <strong>Sync status</strong><SyncStatusBadge />
        </div>
      </Group>
      <BackupPanel />
      <details className="phase-card settings-disclosure">
        <summary>Advanced data settings <ChevronDown size={17} aria-hidden="true" /></summary>
        <SettingsRow icon={Trash2} title="Delete Data" danger onClick={() => openManager('delete')} />
      </details>
    </> : <div className="settings-grid">
      <Group title="Finances">
        <SettingsRow icon={Wallet} title="Accounts" summary={accounts && accounts.length + ' configured'} onClick={() => openManager('accounts')} />
        <SettingsRow icon={ChartNoAxesColumn} title="Budgets" summary={budgets && budgets.length + ' configured'} onClick={() => openManager('budgets')} />
        <SettingsRow icon={Tag} title="Categories" summary={categories && categories.length + ' categories'} onClick={() => openManager('categories')} />
        <SettingsRow icon={Users} title="Friends and balances" to="/friends?side=receivable" />
        <details className="settings-disclosure settings-more">
          <summary>More finance tools <ChevronDown size={17} aria-hidden="true" /></summary>
          {tools.map(([to, title, icon]) => <SettingsRow key={to} to={to} title={title} icon={icon} />)}
        </details>
      </Group>
      <Group title="Automation">
        {(inboxAvailable || smsInboxTestAvailable) &&
          <SettingsRow icon={Bell} title="Automatic Tracking" summary={smsInboxTestAvailable ? 'SMS Synchronization Test' : status.label}
            to="/accounts/tracking" />}
        {inboxAvailable &&
          <SettingsRow icon={Inbox} title="Transaction Inbox" to="/inbox"
            summary={inbox.isError ? 'Open Inbox to retry sync' : inbox.isPending ? undefined : count + ' pending'} />}
        <SettingsRow icon={Repeat} title="Subscriptions" to="/subscriptions" />
      </Group>
      <Group title="Preferences and data">
        <SettingsRow icon={Palette} title="Preferences" summary={(theme === 'system' ? 'System' : theme === 'dark' ? 'Dark' : 'Light') + ' theme · Home and privacy'} to="/accounts?panel=preferences" />
        <SettingsRow icon={Shield} title="Data and storage" summary="Import, backup and sync" to="/accounts?panel=data" />
      </Group>
      {!isDemo && <Group title="Profile">
        {userName && <div className="settings-sync"><span className="settings-icon"><UserRound size={18} aria-hidden="true" /></span>
          <span className="settings-link-copy"><strong>{userName}</strong><small>Google account</small></span></div>}
        <SettingsRow icon={Sparkles} title="App tour" onClick={() => useUIStore.getState().setHasSeenTutorial(false)} />
        <SettingsRow icon={LogOut} title="Sign Out" onClick={() => void handleLogout()} />
        {logoutError && <p role="alert" className="phase-negative">Could not sign out. Try again.</p>}
      </Group>}
    </div>}

    <BudgetManager open={manager === 'budgets'} onClose={closeManager} />
    <AccountManager open={manager === 'accounts'} onClose={closeManager} />
    <CategoryManager open={manager === 'categories'} onClose={closeManager} />
    {manager === 'configuration' && <ConfigurationModal open onOpenChange={open => { if (!open) closeManager(); }} />}
    <ImportModal open={manager === 'import'} onClose={closeManager} />
    {manager === 'delete' && <DangerZone open onClose={closeManager} />}
    <ReceiptPresetsManager open={manager === 'receipts'} onClose={closeManager} />
  </div>;
}
