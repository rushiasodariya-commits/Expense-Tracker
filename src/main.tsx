import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { z } from 'zod';
import { bindBrowserWorkspace, bindLegacyWorkspace, browserWorkspaceOwner, isInPlace, isMultiuser } from './lib/owner';
import PwaUpdate from './components/PwaUpdate';
import { expenseNative, nativeAndroid } from './lib/native';
import './index.css';

z.config({ jitless: true });

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      networkMode: 'always', // Queries read on-device SQLite, including while the browser is offline.
      retry: false, // We're using local SQLite, it's either there or not
      staleTime: Infinity, // local DB, no need to refetch unless changed
    },
    mutations: { networkMode: 'always' },
  },
});

const root = createRoot(document.getElementById('root')!);
function renderWorkspace(workspace?: ReactNode) {
  root.render(<StrictMode>{!nativeAndroid && <PwaUpdate />}{workspace}</StrictMode>);
}

async function start() {
  if (isMultiuser) {
    const { supabase, finishNativeSignIn } = await import('./lib/supabase/client');
    if (nativeAndroid) {
      const finish = () => finishNativeSignIn().catch(() => window.dispatchEvent(new Event('expense-auth-failed')));
      await expenseNative.addListener('authReturn', () => { void finish(); });
      await finish();
    }
    const { data } = await supabase.auth.getSession();
    bindBrowserWorkspace(data.session?.user.id);
    if (isInPlace && browserWorkspaceOwner) {
      const { matchesLegacyWorkspace } = await import('./lib/powersync/legacyWorkspace');
      bindLegacyWorkspace(await matchesLegacyWorkspace(browserWorkspaceOwner));
    }
  }
  const [{ PowerSyncProvider }, { default: App }] = await Promise.all([
    import('./lib/powersync/PowerSyncProvider'), import('./App'),
  ]);
  renderWorkspace(<QueryClientProvider client={queryClient}>
    <PowerSyncProvider><App /></PowerSyncProvider>
  </QueryClientProvider>);
}

renderWorkspace();
void start().catch(() => renderWorkspace(<p className="phase-page" role="alert">Expense Tracker could not start. Reload to retry.</p>));
