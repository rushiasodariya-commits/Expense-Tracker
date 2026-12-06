import { useEffect } from 'react';
import { useOwnerStore } from '../ownerPreferences';
import { captureAvailable, useCaptureState, useInbox, useQueuedPayments } from './inbox';
import { needsAttention } from './model';

export function useInboxSummary() {
  const inbox = useInbox();
  const queue = useQueuedPayments();
  const synced = inbox.data ?? [];
  const local = (queue.data ?? []).filter(row => row.status !== 'failed' && row.status !== 'cancelled');
  const count = synced.length + local.length;
  const attention = synced.filter(row => needsAttention(row)).length + local.length;
  return { inbox, synced, local, count, attention, queued: queue.data ?? [] };
}

export function useTrackingStatus() {
  const tracking = useCaptureState();
  const owner = useOwnerStore(state => state.owner);
  const state = tracking.data;
  const permissionKey = 'expense-notification-access-seen-' + owner;
  let previouslyGranted = false;
  try { previouslyGranted = sessionStorage.getItem(permissionKey) === 'yes'; } catch { /* Storage is optional. */ }
  useEffect(() => {
    if (!state?.permission) return;
    try { sessionStorage.setItem(permissionKey, 'yes'); } catch { /* Storage is optional. */ }
  }, [permissionKey, state?.permission]);

  let status = { label: 'Checking tracking…', description: 'Checking Android notification access.', active: false };
  if (!captureAvailable) {
    status = { label: 'Tracking unavailable on this device', description: 'Set up tracking in the Android app. Synced payments can be reviewed here.', active: false };
  } else if (tracking.isError) {
    status = { label: 'Tracking status unavailable', description: 'Refresh the status to check the Android listener.', active: false };
  } else if (state) {
    if (!state.permission) {
      const revoked = previouslyGranted || state.lastNotification?.reason === 'access_revoked';
      status = { label: revoked ? 'Notification access revoked' : 'Notification access required', description: 'Allow Expense Tracker in Android notification access to detect payments here.', active: false };
    } else if (!state.enabled) {
      status = { label: 'Tracking paused', description: 'Android access is granted. Turn on tracking when you are ready.', active: false };
    } else if (state.storageProblem) {
      status = { label: 'Device storage needs attention', description: 'The device queue may be unavailable. Check Advanced settings.', active: false };
    } else if (!state.signedIn) {
      status = { label: 'Tracking paused', description: 'Open Expense Tracker online to refresh your sign-in.', active: false };
    } else if (!state.connected) {
      status = { label: 'Listener disconnected', description: 'Android access is granted. Refresh to check whether the listener has reconnected.', active: false };
    } else if ((!state.sources.length && !(state.bankSms && state.bankSmsApp)) || (!state.incoming && !state.outgoing)) {
      status = { label: 'Tracking needs setup', description: 'Choose an available payment source and at least one payment direction.', active: false };
    } else {
      status = { label: 'Tracking active', description: 'Listening for selected payments on this device.', active: true };
    }
  }
  return { tracking, status };
}
