import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { bindBrowserWorkspace, bindLegacyWorkspace, browserWorkspaceOwner, isInPlace, isMultiuser } from './lib/owner';
import './index.css';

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
async function start() {
  if (isMultiuser) {
    const { supabase } = await import('./lib/supabase/client');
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
  root.render(<StrictMode><QueryClientProvider client={queryClient}>
    <PowerSyncProvider><App /></PowerSyncProvider>
  </QueryClientProvider></StrictMode>);
}

void start().catch(() => root.render(<p className="phase-page" role="alert">Expense Tracker could not start. Reload to retry.</p>));
