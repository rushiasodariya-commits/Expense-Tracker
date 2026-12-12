import { useQuery } from '@tanstack/react-query';
import { nativeAndroid, smsSync } from '../native';
import { useOwnerStore } from '../ownerPreferences';
import { useCaptureState, useInbox, useQueuedPayments } from './inbox';
import { needsAttention } from './model';

export const smsStatusKey = ['sms-sync'] as const;

export function useSmsStatus() {
  const owner = useOwnerStore(state => state.owner);
  return useQuery({
    queryKey: [...smsStatusKey, owner], enabled: nativeAndroid && !!owner,
    queryFn: () => smsSync.status({ owner }), refetchOnWindowFocus: 'always', refetchInterval: 15_000,
  });
}

export function useInboxSummary() {
  const inbox = useInbox();
  const queue = useQueuedPayments();
  const synced = inbox.data ?? [];
  const local = (queue.data ?? []).filter(row => row.status !== 'failed' && row.status !== 'cancelled');
  return { inbox, synced, local, count: synced.length + local.length,
    attention: synced.filter(row => needsAttention(row)).length + local.length, queued: queue.data ?? [] };
}

export function useTrackingStatus() {
  const tracking = useCaptureState();
  const sms = useSmsStatus();
  const status = !nativeAndroid
    ? { label: 'Available on Android', description: 'The Android app reads your SMS. Review synced transactions here.', active: false }
    : sms.isError
      ? { label: 'Status unavailable', description: 'Reopen the app to check SMS synchronization.', active: false }
      : !sms.data
        ? { label: 'Checking SMS access…', description: 'Checking Android SMS permission.', active: false }
        : !sms.data.permission
          ? { label: 'SMS permission required', description: 'Grant SMS access in the Android app to synchronize bank alerts.', active: false }
          : sms.data.enabled
            ? { label: 'Automatic sync on', description: 'Android schedules background scans about every 15 minutes when conditions allow.', active: true }
            : { label: 'Automatic sync off', description: 'You can run a scan or preview older messages at any time.', active: false };
  return { tracking, sms, status };
}
