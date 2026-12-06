import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowLeft, Bell, ChevronDown, CircleCheck, Inbox, Landmark, MessageSquare, Smartphone, type LucideIcon } from 'lucide-react';
import SettingsRow from './SettingsRow';
import SmsSynchronizationTest from './SmsSynchronizationTest';
import { useInboxSummary, useTrackingStatus } from '../lib/upi/presentation';
import '../pages/settings-design.css';
import { bankSmsApps, expenseNative, hdfcCaptureSource, paymentApps, smsInboxTestAvailable,
  type CapturePreferences, type CaptureState, type NotificationSelfTestStatus } from '../lib/native';
import { useOwnerStore } from '../lib/ownerPreferences';
import { captureAvailable, captureKey, inboxAction, inboxKey, preferencesKey, setSmartSuggestions, smartSuggestionsEnabled,
  useCaptureSyncStatus, type CaptureSyncStatus } from '../lib/upi/inbox';
import { useAccounts } from '../lib/hooks/queries';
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

function Switch({ label, summary, icon: Icon, checked, disabled, onChange }: {
  label: string; summary?: string; icon?: LucideIcon; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void;
}) {
  return <label className="tracking-switch-row">
    {Icon && <span className="settings-icon"><Icon size={17} aria-hidden="true" /></span>}
    <span className="settings-link-copy"><strong>{label}</strong>{summary && <small>{summary}</small>}</span>
    <input type="checkbox" role="switch" aria-label={label} className="tracking-switch" checked={checked}
      disabled={disabled} onChange={event => onChange(event.target.checked)} />
  </label>;
}

export default function AutomaticTracking() {
  const owner = useOwnerStore(state => state.owner);
  const client = useQueryClient();
  const { tracking, status } = useTrackingStatus();
  const { inbox, synced, queued, count } = useInboxSummary();
  const { data: accounts = [] } = useAccounts();
  const [setupStep, setSetupStep] = useState(0);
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
  for (const payment of [...synced, ...queued.map(row => ({ ...row, sources: [row.source] }))]) {
    if (!payment.account_suffix) continue;
    for (const source of payment.sources) {
      const list = suffixes.get(source) ?? new Set();
      list.add(payment.account_suffix);
      suffixes.set(source, list);
    }
  }

  const directionsAvailable = state && (state.incoming || state.outgoing);
  const sourcesAvailable = state && (state.sources.length > 0 || state.bankSms);
  const Icon = status.active ? CircleCheck : Bell;
  const settingsButton = <button type="button" className="phase-chip" disabled={busy}
    onClick={() => void run(() => expenseNative.notificationSettings())}>Manage Android notification access</button>;

  const sources = state && <div className="tracking-source-list">
    {Object.entries(paymentApps).map(([source, label]) => {
      const enabled = state.sources.includes(source);
      const mapsSms = source === hdfcCaptureSource && state.bankSms;
      const canMap = enabled || mapsSms;
      const mappedName = accounts.find(account => account.id === state.accounts[source])?.name;
      const suffixMappings = Object.keys(state.accounts).filter(key => key.startsWith(source + '/'));
      const endings = [...new Set([...(suffixes.get(source) ?? []), ...suffixMappings.map(key => key.split('/')[1])])];
      return <div className="tracking-source" key={source}>
        <Switch icon={source === hdfcCaptureSource ? Landmark : Smartphone} label={label} summary={enabled ? 'Enabled' : 'Off'} checked={enabled}
          onChange={checked => update({ sources: checked ? [...state.sources, source] : state.sources.filter(value => value !== source) })} />
        {canMap && <details className="tracking-source-mapping">
          <summary><span>{mapsSms ? 'HDFC app and SMS mapping' : 'Account mapping'}<small>
            {mappedName ?? 'Choose at review'}{suffixMappings.length ? ' · ' + suffixMappings.length + ' account ending' + (suffixMappings.length === 1 ? '' : 's') : ''}
          </small></span><ChevronDown size={17} aria-hidden="true" /></summary>
          <div className="tracking-fields">
            {['', ...endings].map(suffix => {
              const key = suffix ? source + '/' + suffix : source;
              const missing = state.accounts[key] && !accounts.some(account => account.id === state.accounts[key]);
              return <label className="grid gap-1 min-w-0" key={key}>
                {suffix ? 'Account ending ' + suffix : 'Default account'}
                <select className="phase-field" value={state.accounts[key] ?? ''} onChange={event => {
                  const mapped = { ...state.accounts };
                  if (event.target.value) mapped[key] = event.target.value;
                  else delete mapped[key];
                  update({ accounts: mapped });
                }}>
                  <option value="">Choose at review</option>
                  {missing && <option value={state.accounts[key]}>Saved account unavailable</option>}
                  {accounts.map(account => <option value={account.id} key={account.id}>{account.name}</option>)}
                </select>
              </label>;
            })}
          </div>
        </details>}
      </div>;
    })}
    <div className="tracking-source">
      <Switch icon={MessageSquare} label="Bank Transaction SMS Alerts" checked={state.bankSms}
        summary={state.bankSms ? 'Enabled · HDFC Bank' : 'Off · HDFC Bank'}
        disabled={!state.bankSmsApp && !state.bankSms} onChange={checked => update({ bankSms: checked })} />
      <details className="tracking-source-mapping">
        <summary><span>SMS compatibility</span><ChevronDown size={17} aria-hidden="true" /></summary>
        <p className="phase-muted">Uses alerts from your default Messages app. Only structured HDFC payment details sync. Verify the movement against your bank records before confirming it.</p>
        <p className="phase-muted">{state.bankSmsApp ? bankSmsApps[state.bankSmsApp] + ' is your default Messages app.'
          : state.defaultSmsAppDetected ? 'Choose Google Messages or Samsung Messages in Android’s default SMS app settings.'
            : 'Android could not identify your default SMS app. Check Settings → Apps → Default apps → SMS app.'}</p>
      </details>
    </div>
  </div>;

  const header = <header className="phase-header">
    <Link to="/accounts" className="phase-icon-button" aria-label="Back to Accounts & Settings"><ArrowLeft size={20} aria-hidden="true" /></Link>
    <h1>Automatic Tracking</h1>
  </header>;

  if (smsInboxTestAvailable) return <div className="phase-page settings-page tracking-page">
    {header}
    <SmsSynchronizationTest key={owner} />
  </div>;

  return <div className="phase-page settings-page tracking-page">
    {header}
    <section className="phase-card tracking-status" aria-label="Tracking status">
      <div className="tracking-status-line">
        <span className={status.active ? 'settings-icon phase-positive' : 'settings-icon'}><Icon size={20} aria-hidden="true" /></span>
        <div role="status"><h2>{status.label}</h2><p className="phase-muted">{status.description}</p></div>
      </div>
      {state && <p className="phase-muted">Android notification access {state.permission ? 'granted' : 'off'}</p>}
      {state && <Switch label="Enable automatic tracking" summary="Detect payments from your selected sources." checked={state.enabled}
        disabled={busy || tracking.isError} onChange={checked => update({ enabled: checked })} />}
      {captureAvailable && setupStep === 0 && <div className="tracking-actions">
        {settingsButton}
        {state && !state.permission && <button type="button" className="phase-save" onClick={() => setSetupStep(1)}>Set up tracking</button>}
        {(tracking.isError || !!state?.permission && !state.connected) &&
          <button type="button" className="phase-chip" disabled={tracking.isFetching} onClick={() => void tracking.refetch()}>Refresh status</button>}
      </div>}
    </section>

    {captureAvailable && setupStep > 0 && <section className="phase-card tracking-guide" aria-labelledby="tracking-setup">
      <div className="phase-between">
        <h2 id="tracking-setup">Tracking setup</h2>
        <button type="button" className="phase-link tracking-text-button" onClick={() => setSetupStep(0)}>Finish later</button>
      </div>
      <p className="phase-muted" aria-live="polite">Step {setupStep} of 3</p>
      {setupStep === 1 && <>
        <h3>Give notification access</h3>
        <p className="phase-muted">Android gives the listener broad notification access. Expense Tracker checks selected sources on this device and syncs structured payment details to your account for review.</p>
        <div className="tracking-actions">{settingsButton}
          <button type="button" className="phase-chip" disabled={tracking.isFetching} onClick={() => void tracking.refetch()}>Check access</button>
          <button type="button" className="phase-save" disabled={!state?.permission || tracking.isError} onClick={() => setSetupStep(2)}>Continue</button>
        </div>
      </>}
      {setupStep === 2 && <>
        <h3>Choose payment sources</h3>
        <p className="phase-muted">Open an account mapping to prefill the account during review.</p>
        <fieldset className="tracking-fields" disabled={busy || tracking.isError}>{sources}</fieldset>
        <div className="tracking-actions">
          <button type="button" className="phase-chip" onClick={() => setSetupStep(1)}>Back</button>
          <button type="button" className="phase-save" disabled={!sourcesAvailable || busy} onClick={() => setSetupStep(3)}>Continue</button>
        </div>
      </>}
      {setupStep === 3 && <>
        <h3>Verify tracking</h3>
        <p className="phase-muted">Choose the payments you want to track, then enable tracking and check the status above.</p>
        <fieldset className="tracking-fields" disabled={busy || tracking.isError}>
          <Switch label="Track incoming payments" checked={state?.incoming ?? false} onChange={checked => update({ incoming: checked })} />
          <Switch label="Track outgoing payments" checked={state?.outgoing ?? false} onChange={checked => update({ outgoing: checked })} />
        </fieldset>
        <div className="tracking-actions">
          <button type="button" className="phase-chip" onClick={() => setSetupStep(2)}>Back</button>
          <button type="button" className="phase-chip" disabled={tracking.isFetching} onClick={() => void tracking.refetch()}>Check status</button>
          {!state?.enabled && <button type="button" className="phase-save" disabled={busy || !state?.permission || !directionsAvailable || !sourcesAvailable}
            onClick={() => update({ enabled: true })}>Enable tracking</button>}
          {status.active && <button type="button" className="phase-save" onClick={() => setSetupStep(0)}>Done</button>}
        </div>
      </>}
    </section>}

    {notice && <p className="phase-card" role="status">{notice}</p>}
    <section className="settings-group" aria-label="Transaction review">
      <SettingsRow icon={Inbox} to="/inbox" title="Transaction Inbox"
        summary={inbox.isError ? 'Open Inbox to retry sync' : inbox.isPending ? 'Loading payments…' : (count + ' pending · Review detected payments')} />
    </section>
    {setupStep === 0 && <>
      <section className="phase-card tracking-panel">
        <h2>Tracking preferences</h2>
        <fieldset className="tracking-fields" disabled={busy || captureAvailable && (!state || tracking.isError)}>
          {state && <>
            <Switch label="Track incoming payments" checked={state.incoming} onChange={checked => update({ incoming: checked })} />
            <Switch label="Track outgoing payments" checked={state.outgoing} onChange={checked => update({ outgoing: checked })} />
          </>}
          <Switch label="Smart suggestions" summary="Prefill details when you review a payment."
            checked={state?.suggestions ?? suggestions} onChange={toggleSuggestions} />
        </fieldset>
      </section>
      {state && <section className="phase-card tracking-panel">
        <h2>Payment sources</h2>
        <fieldset className="tracking-fields" disabled={busy || tracking.isError}>{sources}</fieldset>
      </section>}
    </>}
    <details className="phase-card settings-disclosure tracking-panel">
      <summary>Advanced settings <ChevronDown size={17} aria-hidden="true" /></summary>
      {captureAvailable && <>
        {state && <>
          <p className="phase-muted">{state.queued} queued on this device</p>
          <TrackingDiagnostics last={state.lastNotification} sync={captureSync} inboxError={inbox.isError} />
        </>}
        <div className="tracking-actions">
          <button type="button" className="phase-chip" disabled={listenerTest === 'testing'} onClick={() => void testListener()}>Run listener self-test</button>
        </div>
        {listenerTest && <p className="phase-muted" role="status">{listenerTest === 'testing' ? 'Waiting for Android to deliver the test notification…'
          : listenerTest === 'error' ? 'The Android notification test could not start.' : listenerTestLabels[listenerTest]}</p>}
        {state && <button type="button" className="phase-chip phase-negative mt-3" disabled={busy} onClick={() => {
          if (window.confirm('Clear this device’s queued detections and tracking preferences?')) {
            void run(() => expenseNative.clearCapture({ owner }), 'Tracking is off and this device’s queue was cleared.');
          }
        }}>Clear this device’s tracking data</button>}
      </>}
      <button type="button" className="phase-chip phase-negative mt-3 block" disabled={busy || !synced.length} onClick={() => {
        if (window.confirm('Delete all synced detections awaiting review from the Inbox?')) {
          void run(() => inboxAction(owner, 'clear'), 'Pending synced detections were removed.');
        }
      }}>Delete pending synced detections</button>
    </details>
  </div>;
}
