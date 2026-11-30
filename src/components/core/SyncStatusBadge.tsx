import { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Cloud, CloudOff, RefreshCw } from 'lucide-react';
import { powerSync } from '../../lib/powersync/db';
import { SupabaseConnector } from '../../lib/powersync/connector';
import { useOwnerStore } from '../../lib/ownerPreferences';
import { isDemo } from '../../lib/owner';

export default function SyncStatusBadge({ showIcon = false, compact = false }: { showIcon?: boolean; compact?: boolean }) {
  const owner = useOwnerStore(state => state.owner);
  const [status, setStatus] = useState(powerSync.currentStatus);
  const [retrying, setRetrying] = useState(false);
  const [retryFailed, setRetryFailed] = useState(false);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => powerSync.registerListener({ statusChanged: setStatus }), []);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  }, []);
  const queue = useQuery({
    queryKey: ['syncQueue', owner],
    enabled: !isDemo && !!owner,
    queryFn: () => powerSync.getUploadQueueStats(false),
    refetchInterval: 3000,
    staleTime: 0,
  });
  const failed = !!status.uploadError || !!status.downloadError || retryFailed;
  const label = !online ? 'Offline · saved on this device' : isDemo ? 'Demo · local only' : failed ? 'Sync needs attention' : !status.connected ? 'Offline'
    : status.uploading || status.downloading ? 'Syncing' : queue.data?.count ? 'Sync pending'
    : status.hasSynced && queue.data ? 'Synced' : 'Connecting';
  const Icon = isDemo || !status.connected || failed ? CloudOff : status.uploading || status.downloading ? RefreshCw : Cloud;

  async function retry() {
    setRetrying(true);
    setRetryFailed(false);
    try {
      await powerSync.disconnect();
      await powerSync.connect(new SupabaseConnector());
    } catch { setRetryFailed(true); }
    finally { setRetrying(false); }
  }

  const detail = !isDemo && status.lastSyncedAt ? 'Last sync ' + status.lastSyncedAt.toLocaleString() : undefined;
  return <span className="items-center gap-2 text-p-text-sub text-xs" title={compact ? label : detail}>
    <span className="inline-flex items-center gap-1.5" role="status">
      {(showIcon || compact) && <Icon size={13} aria-hidden="true" />}
      <span className={compact ? 'sr-only' : undefined}>{label}</span>
    </span>
    {!showIcon && detail && <span className="block mt-1">{detail}</span>}
    {!showIcon && !isDemo && (failed || !status.connected) && <button className="phase-link ml-2" onClick={() => void retry()} disabled={retrying}>Retry sync</button>}
  </span>;
}
