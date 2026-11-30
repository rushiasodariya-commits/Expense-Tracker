import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { powerSync } from './db';
import { isDemo } from '../owner';
import { useQueryClient } from '@tanstack/react-query';

export const PowerSyncProvider = ({ children }: { children: ReactNode }) => {
  const [powerSyncInitialized, setPowerSyncInitialized] = useState(false);
  const [initializationFailed, setInitializationFailed] = useState(false);
  const queryClient = useQueryClient();

  useEffect(() => {
    const unsubscribeSync = powerSync.registerListener({
      statusChanged: (status) => {
        if (status.hasSynced) {
          queryClient.invalidateQueries();
        }
      }
    });
    return () => unsubscribeSync?.();
  }, [queryClient]);

  useEffect(() => {
    let active = true;
    const initPowerSync = async () => {
      try {
        await powerSync.init();
        if (isDemo) {
          await (await import('../demo')).seedDemo();
        }
        if (active) setPowerSyncInitialized(true);
      } catch {
        if (active) setInitializationFailed(true);
      }
    };

    initPowerSync();

    return () => { active = false; };
  }, []);

  if (initializationFailed) return <p role="alert" className="p-6">The local workspace could not open. Reload to retry.</p>;

  if (!powerSyncInitialized) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-4 bg-p-bg text-p-text">
        <div className="w-8 h-8 rounded-full border-2 border-p-primary border-t-transparent animate-spin" />
        <p className="text-sm text-p-text-sub">Setting up your workspace…</p>
      </div>
    );
  }

  return <>{children}</>;
};
