import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Bell, ChevronRight } from 'lucide-react';
import { expenseNative, paymentApps, type CapturePreferences } from '../lib/native';
import { useOwnerStore } from '../lib/ownerPreferences';
import { captureAvailable, captureKey, inboxAction, inboxKey, preferencesKey, setSmartSuggestions,
  smartSuggestionsEnabled, useCaptureState, useInbox, useQueuedPayments } from '../lib/upi/inbox';

export default function AutomaticTracking({ accounts }: { accounts: { id: string; name: string | null }[] }) {
  const owner = useOwnerStore(state => state.owner);
  const client = useQueryClient();
  const tracking = useCaptureState();
  const synced = useInbox();
  const queued = useQueuedPayments();
  const [suggestions, setSuggestions] = useState(() => smartSuggestionsEnabled(owner));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const state = tracking.data;

  async function run(action: () => Promise<unknown>, success = '') {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      await action();
      setNotice(success);
      await client.invalidateQueries({ queryKey: captureKey });
      await client.invalidateQueries({ queryKey: inboxKey });
      await client.invalidateQueries({ queryKey: preferencesKey });
    } catch {
      setNotice('Could not save this change. Check the connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  function update(patch: Partial<CapturePreferences>) {
    if (!state) return;
    const { enabled, incoming, outgoing, suggestions, sources, accounts } = state;
    const next = { enabled, incoming, outgoing, suggestions, sources, accounts, ...patch };
    if (next.enabled && (!next.sources.length || (!next.incoming && !next.outgoing))) {
      setNotice('Choose a payment app and at least one payment direction.');
      return;
    }
    void run(async () => {
      const data = await expenseNative.configureCapture({ owner, ...next });
      client.setQueryData([...captureKey, owner], data);
    });
  }

  function toggleSuggestions(checked: boolean) {
    if (captureAvailable) update({ suggestions: checked });
    else {
      setSmartSuggestions(owner, checked);
      setSuggestions(checked);
    }
  }

  const suffixes = new Map<string, Set<string>>();
  for (const payment of [...(synced.data ?? []), ...(queued.data ?? []).map(row => ({ ...row, sources: [row.source] }))]) {
    if (!payment.account_suffix) continue;
    for (const source of payment.sources) {
      const list = suffixes.get(source) ?? new Set();
      list.add(payment.account_suffix);
      suffixes.set(source, list);
    }
  }
  const health = state && (state.storageProblem ? 'Device storage needs attention' :
    !state.enabled ? 'Tracking is off' : !state.signedIn ? 'Paused until sign-in is refreshed' :
      !state.permission ? 'Notification access is off' : state.connected ? 'Listening for selected payments' : 'Waiting for Android to connect the listener');

  return <section className="p-card settings-card" aria-labelledby="automatic-tracking-title">
    <div className="settings-section-heading">
      <div className="flex items-center gap-2">
        <span className="settings-icon"><Bell size={17} aria-hidden="true" /></span>
        <h2 id="automatic-tracking-title">Automatic Tracking</h2>
      </div>
    </div>
    <Link className="phase-between phase-list-line" to="/inbox">Transaction Inbox <ChevronRight size={17} aria-hidden="true" /></Link>
    <p className="phase-muted">{captureAvailable
      ? 'Android notification access is a broad permission. Expense Tracker checks selected payment apps on this device and syncs structured payment details to your account. Android can pause the listener.'
      : 'Set up notification capture from Automatic Tracking in the Android app. Review synced payments here.'}</p>
    <label className="phase-list-line flex gap-2">
      <input type="checkbox" checked={state?.suggestions ?? suggestions} onChange={event => toggleSuggestions(event.target.checked)}
        disabled={busy || (captureAvailable && !state)} /> Smart suggestions
    </label>
    {captureAvailable && <>
      <p className="phase-muted" role="status">{health ?? (tracking.isError ? 'Tracking status is unavailable. Reopen the app or refresh sign-in.' : 'Checking Android tracking status…')}</p>
      {state && <p className="phase-muted">Notification access {state.permission ? 'granted' : 'off'} · {state.queued} queued on this device</p>}
      <button type="button" className="phase-chip" disabled={busy} onClick={() => void run(() => expenseNative.notificationSettings())}>Manage Android notification access</button>
      {state && <fieldset className="grid gap-3 mt-3" disabled={busy}>
        <label className="flex gap-2"><input type="checkbox" checked={state.enabled} onChange={event => update({ enabled: event.target.checked })} /> Enable automatic tracking</label>
        <label className="flex gap-2"><input type="checkbox" checked={state.incoming} onChange={event => update({ incoming: event.target.checked })} /> Track incoming payments</label>
        <label className="flex gap-2"><input type="checkbox" checked={state.outgoing} onChange={event => update({ outgoing: event.target.checked })} /> Track outgoing payments</label>
        <h3>Payment apps</h3>
        {Object.entries(paymentApps).map(([source, label]) => <div key={source} className="grid gap-2">
          <label className="flex gap-2"><input type="checkbox" checked={state.sources.includes(source)} onChange={event => update({
            sources: event.target.checked ? [...state.sources, source] : state.sources.filter(value => value !== source),
          })} /> {label}</label>
          {state.sources.includes(source) && ['', ...new Set([...(suffixes.get(source) ?? []),
            ...Object.keys(state.accounts).filter(key => key.startsWith(source + '/')).map(key => key.split('/')[1])])].map(suffix => {
            const key = suffix ? source + '/' + suffix : source;
            return <label className="grid gap-1 min-w-0" key={key}>
              <span>{label} {suffix ? 'account ending ' + suffix : 'default account'}</span>
              <select className="phase-field" value={state.accounts[key] ?? ''} onChange={event => {
                const mapped = { ...state.accounts };
                if (event.target.value) mapped[key] = event.target.value;
                else delete mapped[key];
                update({ accounts: mapped });
              }}>
                <option value="">Choose at review</option>
                {accounts.map(account => <option value={account.id} key={account.id}>{account.name}</option>)}
              </select>
            </label>;
          })}
        </div>)}
      </fieldset>}
      {state && <button type="button" className="phase-chip mt-3" disabled={busy} onClick={() => {
        if (window.confirm('Clear this device’s queued detections and tracking preferences?')) {
          void run(() => expenseNative.clearCapture({ owner }), 'Tracking is off and this device’s queue was cleared.');
        }
      }}>Clear this device’s tracking data</button>}
    </>}
    <button type="button" className="phase-link mt-3 block" disabled={busy || !synced.data?.length} onClick={() => {
      if (window.confirm('Delete all synced detections awaiting review from the inbox?')) {
        void run(() => inboxAction(owner, 'clear'), 'Pending synced detections were removed.');
      }
    }}>Delete pending synced detections</button>
    {notice && <p className="phase-muted" role="status">{notice}</p>}
  </section>;
}
