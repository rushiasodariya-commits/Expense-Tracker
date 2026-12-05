import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Bell, ChevronRight } from 'lucide-react';
import { bankSmsApps, expenseNative, hdfcCaptureSource, paymentApps,
  type CapturePreferences, type CaptureState, type NotificationSelfTestStatus } from '../lib/native';
import { useOwnerStore } from '../lib/ownerPreferences';
import { captureAvailable, captureKey, inboxAction, inboxKey, preferencesKey, setSmartSuggestions, smartSuggestionsEnabled,
  useCaptureState, useCaptureSyncStatus, useInbox, useQueuedPayments, type CaptureSyncStatus } from '../lib/upi/inbox';
import { paymentStatusLabels } from '../lib/upi/model';

const captureReasons: Record<string, string> = {
  no_text: 'Android supplied no notification text.',
  text_too_long: 'The notification exceeded the supported length.',
  private_content: 'The notification contains a security or sign-in message.',
  non_payment: 'No supported payment format was found.',
  missing_details: 'No amount or payment reference was found.',
  conflicting_amounts: 'More than one payment amount was found.',
  conflicting_directions: 'The notification includes both debit and credit evidence.',
  unrecognized_status: 'No recognized payment status was found.',
  group_summary: 'Android posted a group summary. Individual payment notifications are tracked.',
  multiple_lines: 'The expanded notification contains multiple items.',
  unreadable_notification: 'Android did not supply readable notification text.',
  bank_alert_incomplete: 'The HDFC alert did not include a recognizable amount and masked account.',
  session_expired: 'Sign-in must be refreshed before capture can resume.',
  access_revoked: 'Android notification access was turned off.',
  direction_disabled: 'Tracking is off for this payment direction.',
  tracking_changed: 'Tracking settings changed before the payment could be saved.',
  queue_full: 'The device queue is full. Open Expense Tracker online to sync it.',
  storage_unavailable: 'The encrypted device queue could not save this payment.',
};

const syncLabels: Record<CaptureSyncStatus, string> = {
  idle: 'Waiting for a queued payment',
  offline: 'Offline. The device queue will retry when connected.',
  sign_in_required: 'Waiting for a valid sign-in',
  syncing: 'Uploading queued payments',
  synced: 'Supabase accepted the queued payments',
  queue_error: 'The encrypted queue could not be read or updated',
  invalid_queue_event: 'A queued payment could not be validated',
  access_denied: 'Supabase denied the upload',
  network_error: 'The connection to Supabase failed',
  server_validation: 'Some details could not sync and are still on this device.',
  server_error: 'The upload did not complete. Expense Tracker will retry.',
  missing_acknowledgement: 'Supabase did not acknowledge every queued payment',
};

const queueLabels = {
  queued: 'Saved in the encrypted queue',
  duplicate: 'Already in the device queue',
  synced: 'Synced to Supabase',
  skipped: 'Skipped',
};

const listenerTestLabels: Record<NotificationSelfTestStatus, string> = {
  delivered: 'Android delivered the test notification to the listener.',
  listener_off: 'The tracking listener is disconnected. Check Android notification access.',
  notifications_off: 'Android blocked the test notification. You can allow Expense Tracker to post notifications in Android settings.',
  timed_out: 'The test notification did not reach the listener.',
  busy: 'A listener test is already running.',
};

function TrackingDiagnostics({ last, sync, inboxError }: {
  last: CaptureState['lastNotification']; sync: CaptureSyncStatus; inboxError: boolean;
}) {
  const direction = last?.direction === 'outgoing' ? 'Outgoing' : last?.direction === 'incoming' ? 'Incoming' : 'Unknown direction';
  const smsApp = last && bankSmsApps[last.packageName as keyof typeof bankSmsApps];
  return <details className="phase-list-line mt-3">
    <summary className="phase-link">Tracking diagnostics</summary>
    <dl className="phase-muted grid gap-2 mt-2">
      <div>
        <dt>Last notification</dt>
        <dd>{last ? <>{smsApp ? 'HDFC bank alert via ' + smsApp : paymentApps[last.source]} · {new Date(last.receivedAt).toLocaleString()} <span className="break-all">({last.packageName})</span></>
          : 'Waiting for a notification from a selected app'}</dd>
      </div>
      {last && <>
        <div>
          <dt>Parser result</dt>
          <dd>{last.parsedStatus ? [paymentStatusLabels[last.parsedStatus], direction].join(' · ') : last.reason === 'session_expired' ? 'Paused' : 'Skipped'}</dd>
        </div>
        <div>
          <dt>Device queue</dt>
          <dd>{queueLabels[last.queueState]}</dd>
          {last.reason && <dd>{Object.hasOwn(captureReasons, last.reason) ? captureReasons[last.reason] : 'The notification was skipped.'}</dd>}
        </div>
      </>}
      <div>
        <dt>Sync</dt>
        <dd>{sync === 'idle' && last?.queueState === 'synced' ? syncLabels.synced : syncLabels[sync]}</dd>
        {inboxError && <dd>The Inbox could not refresh.</dd>}
      </div>
    </dl>
  </details>;
}

export default function AutomaticTracking({ accounts }: { accounts: { id: string; name: string | null }[] }) {
  const owner = useOwnerStore(state => state.owner);
  const client = useQueryClient();
  const tracking = useCaptureState();
  const synced = useInbox();
  const queued = useQueuedPayments();
  const captureSync = useCaptureSyncStatus();
  const [suggestions, setSuggestions] = useState(() => smartSuggestionsEnabled(owner));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [listenerTest, setListenerTest] = useState<NotificationSelfTestStatus | 'testing' | 'error' | null>(null);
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
    const { enabled, incoming, outgoing, suggestions, bankSms, sources, accounts } = state;
    const next = { enabled, incoming, outgoing, suggestions, bankSms, sources, accounts, ...patch };
    if (next.enabled && ((!next.sources.length && !next.bankSms) || (!next.incoming && !next.outgoing))) {
      setNotice('Choose a tracking source and at least one payment direction.');
      return;
    }
    void run(async () => {
      const data = await expenseNative.configureCapture({ owner, ...next });
      client.setQueryData([...captureKey, owner], data);
    });
  }

  async function testListener() {
    setListenerTest('testing');
    try {
      setListenerTest((await expenseNative.notificationSelfTest()).status);
    } catch {
      setListenerTest('error');
    }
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
      {state && <TrackingDiagnostics last={state.lastNotification} sync={captureSync} inboxError={synced.isError} />}
      <button type="button" className="phase-chip" disabled={busy} onClick={() => void run(() => expenseNative.notificationSettings())}>Manage Android notification access</button>
      <div className="mt-3">
        <button type="button" className="phase-chip" disabled={listenerTest === 'testing'} onClick={() => void testListener()}>Run listener self-test</button>
        {listenerTest && <p className="phase-muted" role="status">{listenerTest === 'testing' ? 'Waiting for Android to deliver the test notification…'
          : listenerTest === 'error' ? 'The Android notification test could not start.' : listenerTestLabels[listenerTest]}</p>}
      </div>
      {state && <fieldset className="grid gap-3 mt-3" disabled={busy}>
        <label className="flex gap-2"><input type="checkbox" checked={state.enabled} onChange={event => update({ enabled: event.target.checked })} /> Enable automatic tracking</label>
        <label className="flex gap-2"><input type="checkbox" checked={state.incoming} onChange={event => update({ incoming: event.target.checked })} /> Track incoming payments</label>
        <label className="flex gap-2"><input type="checkbox" checked={state.outgoing} onChange={event => update({ outgoing: event.target.checked })} /> Track outgoing payments</label>
        <h3>Payment apps</h3>
        {Object.entries(paymentApps).map(([source, label]) => <div key={source} className="grid gap-2">
          <label className="flex gap-2"><input type="checkbox" checked={state.sources.includes(source)} onChange={event => update({
            sources: event.target.checked ? [...state.sources, source] : state.sources.filter(value => value !== source),
          })} /> {label}</label>
          {(state.sources.includes(source) || source === hdfcCaptureSource && state.bankSms) && ['', ...new Set([...(suffixes.get(source) ?? []),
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
        <div className="grid gap-2">
          <label className="flex gap-2"><input type="checkbox" checked={state.bankSms}
            disabled={!state.bankSmsApp && !state.bankSms} aria-describedby="bank-sms-details"
            onChange={event => update({ bankSms: event.target.checked })} /> Bank Transaction SMS Alerts</label>
          <p className="phase-muted" id="bank-sms-details">Opt in to check alerts from your default Messages app on this device.
            Only structured HDFC payment details sync to your Inbox. Verify the movement in your bank records before confirming it.
            Android may hide notification details.</p>
          <p className="phase-muted">{state.bankSmsApp ? bankSmsApps[state.bankSmsApp] + ' is the default Messages app.'
            : state.defaultSmsAppDetected ? 'Choose Google Messages or Samsung Messages as the default SMS app in Android settings.'
              : 'Android could not identify the default SMS app. Check Settings → Apps → Default apps → SMS app.'}</p>
        </div>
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
