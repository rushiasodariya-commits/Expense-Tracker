import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useOwnerStore } from '../ownerPreferences';
import { isDemo, isMultiuser } from '../owner';
import { backendConfigured, supabase } from '../supabase/client';
import { expenseNative, nativeAndroid, paymentApps } from '../native';
import { observation, type InboxPayment } from './model';

export const inboxAvailable = isMultiuser && backendConfigured && !isDemo;
export const captureAvailable = inboxAvailable && nativeAndroid;
export const inboxKey = ['upi-inbox'] as const;
export const captureKey = ['upi-capture'] as const;
export const preferencesKey = ['upi-preferences'] as const;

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

export function useCaptureState() {
  const owner = useOwnerStore(state => state.owner);
  return useQuery({
    queryKey: [...captureKey, owner], queryFn: () => expenseNative.captureState({ owner }),
    enabled: captureAvailable && !!owner, refetchOnWindowFocus: 'always', refetchInterval: 30_000,
  });
}

export async function readQueuedPayments(owner: string) {
  const { events } = await expenseNative.queuedPayments({ owner });
  return events.flatMap(raw => {
    const parsed = observation.safeParse(raw);
    return parsed.success && Object.hasOwn(paymentApps, parsed.data.source) ? [parsed.data] : [];
  });
}

export function useQueuedPayments() {
  const owner = useOwnerStore(state => state.owner);
  return useQuery({
    queryKey: [...captureKey, 'queue', owner], queryFn: () => readQueuedPayments(owner),
    enabled: captureAvailable && !!owner, refetchOnWindowFocus: 'always',
  });
}

export async function inboxAction(owner: string, action: 'dismiss' | 'later' | 'clear', payment?: InboxPayment) {
  const auth = await inboxSession(owner);
  const { error } = await supabase.rpc('review_upi_payment', {
    expected_owner: owner, payment_id: payment?.id ?? null, expected_version: payment?.version ?? null, action,
  }).setHeader('Authorization', auth.Authorization);
  if (error) throw new Error('The inbox could not save this change. Refresh and try again.');
}

export async function confirmedPayments(owner: string) {
  const auth = await inboxSession(owner);
  const { data, error } = await supabase.from('upi_payments').select('*').eq('user_id', owner)
    .eq('review_status', 'confirmed').order('reviewed_at', { ascending: false }).limit(250)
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
    let listener: { remove(): Promise<void> } | undefined;
    async function sync() {
      if (!alive) return;
      void client.invalidateQueries({ queryKey: captureKey });
      if (!navigator.onLine || document.hidden) return;
      if (running) { waiting = true; return; }
      running = true;
      try {
        const auth = await inboxSession(owner);
        let sent = false;
        for (let batch = 0; alive && batch < 20; batch++) {
          const events = await readQueuedPayments(owner);
          if (!events.length || !alive || owner !== useOwnerStore.getState().owner) break;
          const { data, error } = await supabase.rpc('ingest_upi_notifications', { expected_owner: owner, observations: events })
            .setHeader('Authorization', auth.Authorization);
          if (error || !Array.isArray(data) || !data.length || !alive) break;
          const acknowledged = events.filter(event => data.includes(event.id)).map(event => event.id);
          if (!acknowledged.length) break;
          await expenseNative.acknowledgePayments({ owner, ids: acknowledged });
          sent = true;
          if (events.length < 100) break;
        }
        if (sent && alive) void client.invalidateQueries({ queryKey: inboxKey });
      } catch {
        // Keep the encrypted queue for the next authorized retry.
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
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    const retry = window.setInterval(sync, 30_000);
    return () => {
      alive = false;
      if (listener) void listener.remove();
      window.removeEventListener('online', sync);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
      window.clearInterval(retry);
    };
  }, [client, owner]);
}
