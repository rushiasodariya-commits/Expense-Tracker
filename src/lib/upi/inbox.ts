import { useEffect } from 'react';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useOwnerStore } from '../ownerPreferences';
import { isDemo, isMultiuser } from '../owner';
import { backendConfigured, supabase } from '../supabase/client';
import { expenseNative, nativeAndroid, paymentApps } from '../native';
import { observation, type InboxPayment, type Observation } from './model';
import { uploadQueuedObservations, type CaptureUploadProblem } from './upload';

export const inboxAvailable = isMultiuser && backendConfigured && !isDemo;
export const captureAvailable = inboxAvailable && nativeAndroid;
export const inboxKey = ['upi-inbox'] as const;
export const captureKey = ['upi-capture'] as const;
export const preferencesKey = ['upi-preferences'] as const;
const captureSyncKey = ['upi-capture-sync'] as const;
const capturePageSize = 100;
const capturePageLimit = 20;

export type CaptureSyncStatus = 'idle' | 'offline' | 'sign_in_required' | 'syncing' | 'synced' | 'queue_error' |
  'invalid_queue_event' | 'server_validation' | CaptureUploadProblem;

const suggestionsStorageKey = (owner: string) => 'expense-upi-suggestions-' + owner;
export const smartSuggestionsEnabled = (owner: string) => localStorage.getItem(suggestionsStorageKey(owner)) !== 'off';
export const setSmartSuggestions = (owner: string, enabled: boolean) =>
  localStorage.setItem(suggestionsStorageKey(owner), enabled ? 'on' : 'off');

export async function inboxSession(owner: string) {
  const { data, error } = await supabase.auth.getSession();
  if (error || !owner || data.session?.user.id !== owner || useOwnerStore.getState().owner !== owner ||
    !data.session.expires_at || data.session.expires_at * 1000 <= Date.now()) {
    throw new Error('Sign in to this workspace to sync the inbox.');
  }
  return { Authorization: 'Bearer ' + data.session.access_token };
}

async function fetchInbox(owner: string) {
  const auth = await inboxSession(owner);
  const payments: InboxPayment[] = [];
  const pageSize = 200;
  let offset = 0;
  for (;;) {
    const { data, error } = await supabase.from('upi_payments').select('*')
      .eq('user_id', owner)
      .in('review_status', ['unreviewed', 'later'])
      .not('payment_status', 'in', '(failed,cancelled)')
      .order('last_posted_at', { ascending: false }).order('id').range(offset, offset + pageSize - 1)
      .setHeader('Authorization', auth.Authorization);
    if (error) throw new Error('The transaction inbox is unavailable. Try again after reconnecting.');
    payments.push(...data as InboxPayment[]);
    if (data.length < pageSize) return payments;
    offset += pageSize;
  }
}

export function useInbox() {
  const owner = useOwnerStore(state => state.owner);
  return useQuery({
    queryKey: [...inboxKey, owner], queryFn: () => fetchInbox(owner),
    enabled: inboxAvailable && !!owner, refetchInterval: 40_000, refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always', refetchOnMount: 'always',
  });
}

export function useSmsPostingIds(enabled = true) {
  const owner = useOwnerStore(state => state.owner);
  return useQuery({
    queryKey: [...inboxKey, 'sms-postings', owner],
    enabled: enabled && inboxAvailable && !!owner,
    staleTime: 60_000,
    queryFn: async () => {
      const auth = await inboxSession(owner);
      const ids = new Set<string>();
      const pageSize = 200;
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase.from('upi_payments').select('posting_id')
          .eq('user_id', owner).eq('review_status', 'confirmed').not('posting_id', 'is', null).not('sms_method', 'is', null)
          .order('reviewed_at', { ascending: false }).order('id').range(offset, offset + pageSize - 1)
          .setHeader('Authorization', auth.Authorization);
        if (error) throw new Error('Confirmed SMS links are unavailable.');
        for (const row of data) if (typeof row.posting_id === 'string') ids.add(row.posting_id);
        if (data.length < pageSize) return ids;
      }
    },
  });
}

export function useCaptureState() {
  const owner = useOwnerStore(state => state.owner);
  return useQuery({
    queryKey: [...captureKey, owner], queryFn: () => expenseNative.captureState({ owner }),
    enabled: captureAvailable && !!owner, refetchOnMount: 'always', refetchOnWindowFocus: 'always', refetchInterval: 30_000,
  });
}

async function readCaptureQueue(owner: string, offset = 0) {
  const { events } = await expenseNative.queuedPayments({ owner, offset });
  const valid = events.flatMap(raw => {
    const parsed = observation.safeParse(raw);
    return parsed.success && Object.hasOwn(paymentApps, parsed.data.source) ? [parsed.data] : [];
  });
  return { events: valid, totalRead: events.length };
}

export function useQueuedPayments() {
  const owner = useOwnerStore(state => state.owner);
  return useQuery({
    queryKey: [...captureKey, 'queue', owner], queryFn: async () => (await readCaptureQueue(owner)).events,
    enabled: captureAvailable && !!owner, refetchOnWindowFocus: 'always',
  });
}

export function useCaptureSyncStatus() {
  const owner = useOwnerStore(state => state.owner);
  return useQuery<CaptureSyncStatus>({
    queryKey: [...captureSyncKey, owner], queryFn: skipToken, initialData: 'idle',
  }).data ?? 'idle';
}

export async function inboxAction(owner: string, action: 'dismiss' | 'later' | 'clear', payment?: InboxPayment) {
  const auth = await inboxSession(owner);
  const { error } = await supabase.rpc('review_upi_payment', {
    expected_owner: owner, payment_id: payment?.id ?? null, expected_version: payment?.version ?? null, action,
  }).setHeader('Authorization', auth.Authorization);
  if (error) throw new Error('The inbox could not save this change. Refresh and try again.');
}

export async function reviewedPayments(owner: string, status: 'confirmed' | 'dismissed' = 'confirmed') {
  const auth = await inboxSession(owner);
  const { data, error } = await supabase.from('upi_payments').select('*').eq('user_id', owner)
    .eq('review_status', status).order('reviewed_at', { ascending: false }).order('id').limit(250)
    .setHeader('Authorization', auth.Authorization);
  if (error) throw new Error('Confirmed payments are unavailable.');
  return data as InboxPayment[];
}

export function useNativeCaptureSync(owner: string) {
  const client = useQueryClient();
  useEffect(() => {
    if (!captureAvailable || !owner) return;
    let alive = true;
    let running = false;
    let waiting = false;
    const rejected = new Set<string>();
    let listener: { remove(): Promise<void> } | undefined;
    const current = () => alive && owner === useOwnerStore.getState().owner;
    function report(status: CaptureSyncStatus) {
      if (current()) client.setQueryData([...captureSyncKey, owner], status);
    }
    async function sync() {
      if (!current()) return;
      void client.invalidateQueries({ queryKey: captureKey });
      if (!navigator.onLine) { report('offline'); return; }
      if (document.hidden) return;
      if (running) { waiting = true; return; }
      running = true;
      let onError: CaptureSyncStatus = 'queue_error';
      try {
        let auth: Awaited<ReturnType<typeof inboxSession>> | undefined;
        let offset = 0;
        let synced = false;
        let hasInvalid = false;
        let hasRejected = false;
        for (let batch = 0; current() && batch < capturePageLimit; batch++) {
          onError = 'queue_error';
          const { events, totalRead } = await readCaptureQueue(owner, offset);
          if (!current()) return;
          const upload = events.filter(event => !rejected.has(event.id));
          hasInvalid ||= totalRead > events.length;
          hasRejected ||= upload.length < events.length;
          // Only the retained rows occupy positions in the next page after acknowledgement.
          offset += totalRead - upload.length;
          if (upload.length) {
            onError = 'sign_in_required';
            auth ??= await inboxSession(owner);
            if (!current()) return;
            onError = 'server_error';
            report('syncing');
            const { Authorization } = auth;
            const result = await uploadQueuedObservations(upload, async observations => {
              if (!current()) throw new Error('The tracking workspace changed.');
              return supabase.rpc('ingest_upi_notifications', { expected_owner: owner, observations })
                .setHeader('Authorization', Authorization);
            });
            if (!current()) return;
            result.rejected.forEach(id => rejected.add(id));
            hasRejected ||= result.rejected.length > 0;
            offset += result.rejected.length;
            if (result.acknowledged.length) {
              onError = 'queue_error';
              await expenseNative.acknowledgePayments({ owner, ids: result.acknowledged });
              if (!current()) return;
              client.setQueryData<Observation[]>([...captureKey, 'queue', owner],
                rows => rows?.filter(event => !result.acknowledged.includes(event.id)));
              void client.invalidateQueries({ queryKey: [...inboxKey, owner] });
              synced = true;
            }
            if (result.problem) { report(result.problem); return; }
          }
          if (totalRead < capturePageSize) break;
        }
        if (!hasRejected) rejected.clear();
        report(hasRejected ? 'server_validation' : hasInvalid ? 'invalid_queue_event' : synced ? 'synced' : 'idle');
      } catch {
        report(onError);
      } finally {
        running = false;
        if (alive) {
          void client.invalidateQueries({ queryKey: captureKey });
          if (waiting) { waiting = false; void sync(); }
        }
      }
    }
    void expenseNative.addListener('captureChanged', () => { void sync(); }).then(result => {
      if (alive) listener = result;
      else void result.remove();
    }).catch(() => {});
    void sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    const retry = window.setInterval(sync, 30_000);
    return () => {
      alive = false;
      if (listener) void listener.remove();
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
      window.clearInterval(retry);
    };
  }, [client, owner]);
}
