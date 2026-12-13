import { lazy, Suspense, useEffect, useState } from 'react';
import { HashRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { backendConfigured, supabase } from './lib/supabase/client';
import { SupabaseConnector } from './lib/powersync/connector';
import Navigation from './components/Navigation';
import { powerSync } from './lib/powersync/db';
import { authorizeWorkspaceIn, workspaceAccessMode } from './lib/powersync/workspaceAccess';
import { useUIStore } from './stores/useUIStore';
import { useOwnerPreferences, useOwnerStore } from './lib/ownerPreferences';
import { browserWorkspaceOwner, demoOwnerId, isDemo, isMultiuser, uiSettingsKey } from './lib/owner';
import { moveToTrash, refreshLedger, restoreTrash } from './lib/transactions';
import { setSharedInbox, sharedInboxOwner } from './lib/shareInbox';
import { statementImportEnabled } from './lib/statements/availability';
import { expenseNative, nativeAndroid, bindAndroidWorkspace } from './lib/native';
import { inboxAvailable, useNativeCaptureSync } from './lib/upi/inbox';
import QuickEntry from './components/QuickEntry';
import PrivacyLock from './components/PrivacyLock';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const Analytics = lazy(() => import('./pages/Analytics'));
const Auth = lazy(() => import('./pages/Auth'));
const Accounts = lazy(() => import('./pages/Accounts'));
const AutomaticTracking = lazy(() => import('./components/AutomaticTracking'));
const History = lazy(() => import('./pages/History'));
const Friends = lazy(() => import('./pages/Friends'));
const Automation = lazy(() => import('./pages/Automation'));
const StatementImport = statementImportEnabled ? lazy(() => import('./pages/StatementImport')) : null;
const Reconciliation = lazy(() => import('./pages/Reconciliation'));
const TransactionInbox = lazy(() => import('./pages/TransactionInbox'));
const Subscriptions = lazy(() => import('./pages/Subscriptions'));
const Trips = lazy(() => import('./pages/Trips'));
const Savings = lazy(() => import('./pages/Savings'));
const ExpenseCalendar = lazy(() => import('./pages/ExpenseCalendar'));
const TutorialModal = lazy(() => import('./components/core/TutorialModal'));
const AddExpenseModal = lazy(() => import('./components/AddExpenseModal'));

function RouteScroll() {
  const { pathname, search } = useLocation();
  const scrollParams = new URLSearchParams(search);
  scrollParams.delete('manage');
  const pageSearch = scrollParams.toString();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname, pageSearch]);
  return null;
}

function Feedback() {
  const { notice, setNotice } = useUIStore();
  const owner = useOwnerStore(state => state.owner);
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  if (!notice) return null;
  const undo = async () => {
    if (!notice.undoBatch || busy) return;
    setBusy(true);
    try {
      if (notice.undoKind === 'expense') await moveToTrash(owner, ['row:' + notice.undoBatch]);
      else await restoreTrash(owner, notice.undoBatch, true);
      setNotice({ text: 'Action undone.' });
      await refreshLedger(client);
    } catch {
      setNotice({ text: 'Could not undo this action. Check History or Trash.' });
    } finally {
      setBusy(false);
    }
  };
  return <div className="phase-toast">
    <span role="status">{notice.text}</span>
    {!!notice.undoBatch && <button className="phase-link" onClick={() => void undo()} disabled={busy}>Undo</button>}
    <button className="phase-link" onClick={() => setNotice(null)} aria-label="Dismiss message">Dismiss</button>
  </div>;
}

function Workspace() {
  const preferences = useOwnerPreferences();
  const workspaceOwner = useOwnerStore(state => state.owner);
  useNativeCaptureSync(workspaceOwner);
  const { accentColor, isExpenseModalOpen, setExpenseModalOpen, quickRequest } = useUIStore();
  useEffect(() => {
    const system = window.matchMedia('(prefers-color-scheme: light)');
    const updateTheme = () => {
      const theme = preferences.theme === 'system' ? (system.matches ? 'light' : 'dark') : preferences.theme;
      document.documentElement.dataset.theme = theme;
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--color-p-bg').trim());
    };
    updateTheme();
    system.addEventListener('change', updateTheme);
    return () => system.removeEventListener('change', updateTheme);
  }, [preferences.theme]);
  useEffect(() => {
    if (accentColor) document.documentElement.style.setProperty('--custom-accent', accentColor);
    else document.documentElement.style.removeProperty('--custom-accent');
  }, [accentColor]);
  useEffect(() => {
    const owner = useOwnerStore.getState().owner;
    if (!owner) return;
    const cutoff = new Date(Date.now() - preferences.retentionDays * 86400000).toISOString();
    void powerSync.execute('DELETE FROM transaction_trash WHERE user_id = ? AND deleted_at < ?', [owner, cutoff]).catch(() => {});
  }, [preferences.retentionDays]);

  return <PrivacyLock>
    <HashRouter>
      <RouteScroll />
      <div className="expense-shell">
        <a className="workspace-skip" href="#workspace-content" onClick={event => {
          event.preventDefault();
          document.getElementById('workspace-content')?.focus();
        }}>Skip to content</a>
        <main id="workspace-content" className="expense-main" tabIndex={-1}>
          <Suspense fallback={<div className="phase-page"><p className="workspace-loading" role="status">Loading workspace…</p></div>}>
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/history" element={<History />} />
              <Route path="/analytics" element={<Analytics />} />
              <Route path="/accounts" element={<Accounts />} />
              {(inboxAvailable || nativeAndroid) && <Route path="/accounts/tracking" element={<AutomaticTracking />} />}
              <Route path="/friends" element={<Friends />} />
              <Route path="/automation" element={<Automation />} />
              {StatementImport && <Route path="/statements" element={<StatementImport />} />}
              <Route path="/reconciliation" element={<Reconciliation />} />
              {inboxAvailable && <Route path="/inbox" element={<TransactionInbox />} />}
              <Route path="/subscriptions" element={<Subscriptions />} />
              <Route path="/trips" element={<Trips />} />
              <Route path="/savings" element={<Savings />} />
              <Route path="/calendar" element={<ExpenseCalendar />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </main>
        <Navigation />
        <Suspense fallback={null}>
          {!isDemo && <TutorialModal />}
          {isExpenseModalOpen && <AddExpenseModal open onOpenChange={setExpenseModalOpen} />}
        </Suspense>
        {quickRequest && <QuickEntry request={quickRequest} />}
        <Feedback />
      </div>
    </HashRouter>
  </PrivacyLock>;
}

export default function App() {
  const [status, setStatus] = useState<'loading' | 'guest' | 'ready' | 'blocked'>(isDemo || backendConfigured ? 'loading' : 'guest');
  const owner = useOwnerStore(state => state.owner);
  const setOwner = useOwnerStore(state => state.setOwner);
  const queryClient = useQueryClient();

  useEffect(() => {
    let active = true;
    let generation = 0;
    let sessionOwner: string | null = null;
    let expiresAt = 0;
    let verifiedConnection = false;
    let switchingAccount = false;
    const connector = new SupabaseConnector();
    const hideWorkspace = () => {
      setOwner('');
      queryClient.clear();
      const ui = useUIStore.getState();
      ui.closeQuickEntry();
      ui.setExpenseModalOpen(false);
      ui.setNotice(null);
    };
    async function open(ownerId: string | null) {
      const attempt = ++generation;
      const oldOwner = useOwnerStore.getState().owner;
      if (oldOwner && oldOwner !== ownerId) {
        hideWorkspace();
        setStatus('loading');
        verifiedConnection = false;
        void powerSync.disconnect().catch(() => {});
      }
      let serverVerified = false;
      let allowed = isDemo && !!ownerId;
      if (!isDemo && ownerId) {
        const online = navigator.onLine;
        const result = online ? await supabase.rpc(isMultiuser ? 'has_expense_workspace' : 'is_expense_owner') : undefined;
        if (!active || attempt !== generation) return;
        const mode = workspaceAccessMode(online, result);
        serverVerified = mode === 'verified';
        allowed = await authorizeWorkspaceIn(powerSync, ownerId, mode);
      }
      if (!active || attempt !== generation) return;
      if (allowed && !isDemo) {
        try {
          const stored = JSON.parse(localStorage.getItem(uiSettingsKey()) ?? '{}').state;
          if (!stored?.currency || stored?.hasSeenTutorial === undefined) {
            const row = await powerSync.getOptional<{ base_currency: string; has_seen_tutorial: number }>(
              'SELECT base_currency,has_seen_tutorial FROM user_settings WHERE user_id=? LIMIT 1', [ownerId]);
            if (!active || attempt !== generation) return;
            const ui = useUIStore.getState();
            // Historic server-created USD defaults displayed INR in this app. Keep that choice
            // until the owner explicitly selects a display currency in Configuration.
            const legacySymbols: Record<string, string> = { USD: '₹', INR: '₹', EUR: '€', GBP: '£' };
            if (row?.base_currency && !stored?.currency) ui.setCurrency(legacySymbols[row.base_currency] ?? row.base_currency);
            if (stored?.hasSeenTutorial === undefined && row?.has_seen_tutorial === 1) ui.setHasSeenTutorial(true);
          }
        } catch { /* Keep the saved display preferences. */ }
      }
      if (nativeAndroid) {
        await bindAndroidWorkspace(allowed ? ownerId : null, expiresAt, isDemo).catch(() => {});
        if (!active || attempt !== generation) return;
      }
      setOwner(allowed ? ownerId ?? '' : '');
      if (!allowed) {
        hideWorkspace();
        verifiedConnection = false;
        if (!isDemo) void powerSync.disconnect().catch(() => {});
      } else if (serverVerified && !verifiedConnection) {
        verifiedConnection = true;
        void powerSync.connect(connector).catch(() => { verifiedConnection = false; });
      }
      setStatus(allowed ? 'ready' : ownerId ? 'blocked' : 'guest');
    }
    if (isDemo) {
      void open(demoOwnerId);
      return () => { active = false; };
    }
    if (!backendConfigured) return;
    const verify = () => {
      if (switchingAccount) return;
      const opened = open(sessionOwner);
      const attempt = generation;
      void opened.catch(() => {
        if (!active || attempt !== generation) return;
        if (nativeAndroid) void expenseNative.bindOwner({ owner: null, expiresAt: 0 }).catch(() => {});
        hideWorkspace();
        setStatus('blocked');
      });
    };
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (switchingAccount) return;
      const next = session?.user.id ?? null;
      expiresAt = (session?.expires_at ?? 0) * 1000;
      if (isMultiuser && next !== browserWorkspaceOwner) {
        switchingAccount = true;
        generation++;
        hideWorkspace();
        setStatus('loading');
        const oldWorkspace = browserWorkspaceOwner;
        const disableOldInbox = async () => {
          if (nativeAndroid) await expenseNative.bindOwner({ owner: null, expiresAt: 0 });
          if (oldWorkspace && 'caches' in window && await sharedInboxOwner() === oldWorkspace) {
            await setSharedInbox(oldWorkspace, false);
          }
        };
        void disableOldInbox().catch(() => {}).finally(() => window.location.reload());
        return;
      }
      if (event !== 'INITIAL_SESSION' && next === sessionOwner) {
        if (nativeAndroid && next && next === useOwnerStore.getState().owner) {
          void bindAndroidWorkspace(next, expiresAt, isDemo).catch(() => {});
        }
        return;
      }
      generation++;
      sessionOwner = next;
      const owner = useOwnerStore.getState().owner;
      if (owner && owner !== next) {
        hideWorkspace();
        setStatus('loading');
        verifiedConnection = false;
        void powerSync.disconnect().catch(() => {});
      }
      // Start asynchronous database and auth work outside the Supabase auth event lock.
      setTimeout(() => { if (active) verify(); }, 0);
    });
    window.addEventListener('online', verify);
    return () => { active = false; data.subscription.unsubscribe(); window.removeEventListener('online', verify); };
  }, [queryClient, setOwner]);

  if (status === 'loading') return <p className="phase-page" role="status">Opening Expense Tracker…</p>;
  if (status === 'blocked') return <div className="phase-page"><p>{isMultiuser ? 'Workspace access could not be verified. Reconnect and reload to try again.' : 'Workspace access could not be verified. Reconnect and reload if this device has not completed enrollment. Use a separate browser profile for a different workspace.'}</p>
    <button className="phase-link" onClick={() => void supabase.auth.signOut({ scope: 'local' })}>Sign out</button></div>;
  if (status === 'guest') return <Suspense fallback={null}><Auth /></Suspense>;
  return <Workspace key={owner} />;
}
