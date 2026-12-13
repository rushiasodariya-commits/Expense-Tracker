import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowLeft, ChevronDown, Inbox, MessageSquare } from 'lucide-react';
import { useAccounts } from '../lib/hooks/queries';
import { captureAvailable, captureKey, inboxAvailable, inboxKey, setSmartSuggestions, smartSuggestionsEnabled } from '../lib/upi/inbox';
import { smsStatusKey, useInboxSummary, useTrackingStatus } from '../lib/upi/presentation';
import { expenseNative, hdfcCaptureSource, nativeAndroid, smsSync, type CapturePreferences, type SmsStatus } from '../lib/native';
import { useOwnerStore } from '../lib/ownerPreferences';
import SettingsRow from './SettingsRow';
import SmsHistoryImport from './SmsHistoryImport';
import '../pages/settings-design.css';

const errors: Record<string, string> = {
  permission: 'Android blocked inbox access. Check SMS permission in App info.',
  connection: 'The server could not be reached. Your pending transactions are saved on this device.',
  sign_in: 'Open the app online to refresh your sign-in and upload pending transactions.',
  server_setup: 'The SMS synchronization service is unavailable on this workspace.',
  server: 'The server could not accept the batch. Pending transactions are saved on this device.',
  incomplete_acknowledgement: 'Some transactions are still pending because the server did not acknowledge them.',
  storage: 'The device could not finish saving the synchronization state.',
  inbox_or_storage: 'The device could not finish reading or saving the inbox. The next scan resumes at the saved checkpoint.',
};

const formatTime = (value: number) => value ? new Date(value).toLocaleString(undefined, {
  day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
}) : 'No completed scan';

export default function AutomaticTracking() {
  const owner = useOwnerStore(state => state.owner);
  const client = useQueryClient();
  const { status, sms, tracking } = useTrackingStatus();
  const { attention, queued, synced, inbox } = useInboxSummary();
  const { data: accounts = [] } = useAccounts();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ending, setEnding] = useState('');
  const [mappedAccount, setMappedAccount] = useState('');
  const [browserSuggestions, setBrowserSuggestions] = useState(() => smartSuggestionsEnabled(owner));
  const state = sms.data;
  const preferences = tracking.data;

  function applyStatus(value: SmsStatus) {
    client.setQueryData([...smsStatusKey, owner], value);
    void client.invalidateQueries({ queryKey: [...inboxKey, owner] });
  }

  async function run(action: () => Promise<SmsStatus | void>) {
    setBusy(true);
    setError('');
    try {
      const result = await action();
      if (result) applyStatus(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'SMS synchronization could not complete.');
    } finally {
      setBusy(false);
    }
  }

  async function savePreferences(next: CapturePreferences) {
    await run(async () => {
      const result = await expenseNative.configureCapture({ owner, ...next });
      client.setQueryData([...captureKey, owner], result);
    });
  }

  const mappingKeys = [...new Set([
    hdfcCaptureSource,
    ...Object.keys(preferences?.accounts ?? {}).filter(key => key.startsWith(hdfcCaptureSource + '/')),
    ...synced.flatMap(row => row.account_suffix && row.sources.includes(hdfcCaptureSource)
      ? [hdfcCaptureSource + '/' + row.account_suffix] : []),
  ])];

  return <div className="phase-page settings-page tracking-page">
    <header className="phase-header">
      <Link to="/accounts" className="phase-icon-button" aria-label="Back to Accounts & Settings"><ArrowLeft size={20} /></Link>
      <h1>SMS Synchronization</h1>
    </header>
    <section className="tracking-status" aria-label="Synchronization status">
      <div className="tracking-status-line">
        <span className={status.active ? 'phase-positive' : 'phase-muted'}><MessageSquare size={20} aria-hidden="true" /></span>
        <div role="status"><h2>{status.label}</h2><p className="phase-muted">{status.description}</p></div>
      </div>
      {nativeAndroid && <>
        <label className="tracking-switch-row">
          <span className="settings-link-copy"><strong>Automatic synchronization</strong>
            <small>Read HDFC alerts on this device at launch and in the background. Send transaction details to your inbox for review.</small></span>
          <input type="checkbox" role="switch" aria-label="Automatic synchronization" className="tracking-switch"
            disabled={busy || !state || !state.permission && !state.enabled} checked={state?.enabled ?? false}
            onChange={event => void run(() => smsSync.configure({ owner, enabled: event.target.checked }))} />
        </label>
        <dl className="tracking-metrics">
          <div><dt>SMS permission</dt><dd className={state?.permission ? 'phase-positive' : ''}>{state ? state.permission ? 'Granted' : 'Not granted' : sms.isError ? 'Unavailable' : 'Checking'}</dd></div>
          <div><dt>Last successful sync</dt><dd>{state ? formatTime(Math.max(state.lastUpload, state.lastScan)) : '—'}</dd></div>
          <div><dt>Recently synced</dt><dd>{state?.uploaded ?? '—'}</dd></div>
          <div><dt>Waiting to sync</dt><dd>{state ? state.queued + queued.length : '—'}</dd></div>
        </dl>
        <div className="tracking-actions">
          {!state?.permission && <button type="button" className="phase-chip" disabled={busy || !state}
            onClick={() => void run(() => smsSync.grant({ owner }))}>Grant SMS Permission</button>}
          {!state?.permission && <button type="button" className="phase-chip" disabled={busy}
            onClick={() => void run(() => smsSync.settings())}>Android App Info</button>}
          <button type="button" className="phase-save" disabled={busy || !state?.permission}
            onClick={() => void run(() => smsSync.sync({ owner }))}>{busy ? 'Please wait…' : 'Sync Now'}</button>
        </div>
        {state && !state.permission && <p className="phase-muted">If Android blocks the request after sideloading, check the app’s permissions and restricted settings in App Info.</p>}
      </>}
      {(error || state?.error) && <p role="alert" className="phase-negative">{error || errors[state?.error ?? ''] || 'Synchronization needs attention.'}</p>}
      {!nativeAndroid && <label className="tracking-switch-row">
        <span className="settings-link-copy"><strong>Smart suggestions</strong>
          <small>Prefill details when you review a payment.</small></span>
        <input type="checkbox" role="switch" aria-label="Smart suggestions" className="tracking-switch"
          checked={browserSuggestions} onChange={event => {
            setSmartSuggestions(owner, event.target.checked);
            setBrowserSuggestions(event.target.checked);
          }} />
      </label>}
    </section>
    {inboxAvailable && <section className="settings-group" aria-label="Transactions requiring review">
      <SettingsRow icon={Inbox} to="/inbox" title="Transaction Inbox" summary={inbox.isError ? 'Open Inbox to retry sync' :
        inbox.isPending ? 'Checking payments…' : attention + ' awaiting review'} />
    </section>}
    {nativeAndroid && <SmsHistoryImport key={owner + ':' + !!state?.permission} owner={owner}
      permitted={!!state?.permission} accounts={preferences?.accounts ?? {}} onAccepted={applyStatus} />}
    {nativeAndroid && <details className="phase-card settings-disclosure tracking-panel">
      <summary>Advanced settings <ChevronDown size={17} aria-hidden="true" /></summary>
      <p className="phase-muted">{state?.uncertain ?? 0} alerts needed additional review during ongoing scans.</p>
      {captureAvailable && preferences && <fieldset className="tracking-fields" disabled={busy}>
        <label className="tracking-switch-row"><span className="settings-link-copy"><strong>Smart suggestions</strong></span>
          <input type="checkbox" role="switch" aria-label="Smart suggestions" className="tracking-switch" checked={preferences.suggestions}
            onChange={event => void savePreferences({ ...preferences, suggestions: event.target.checked })} /></label>
        <h3>HDFC account mapping</h3>
        {mappingKeys.map(key => <label className="grid gap-1" key={key}>
          {key === hdfcCaptureSource ? 'Default account' : 'Account ending ' + key.split('/')[1]}
          <select className="phase-field" value={preferences.accounts[key] ?? ''} onChange={event => {
            const mapping = { ...preferences.accounts };
            if (event.target.value) mapping[key] = event.target.value;
            else delete mapping[key];
            void savePreferences({ ...preferences, accounts: mapping });
          }}>
            <option value="">Choose during review</option>
            {accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
          </select>
        </label>)}
        <div className="tracking-fields">
          <label className="grid gap-1">Add an account or card ending
            <input className="phase-field" value={ending} inputMode="numeric" maxLength={4}
              onChange={event => setEnding(event.target.value.replace(/\D/g, ''))} />
          </label>
          <select className="phase-field" aria-label="Account for this ending" value={mappedAccount} onChange={event => setMappedAccount(event.target.value)}>
            <option value="">Choose an account</option>
            {accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
          </select>
          <button className="phase-chip" type="button" disabled={ending.length !== 4 || !mappedAccount}
            onClick={() => void savePreferences({ ...preferences, accounts: { ...preferences.accounts,
              [hdfcCaptureSource + '/' + ending]: mappedAccount } })}>Save mapping</button>
        </div>
      </fieldset>}
    </details>}
  </div>;
}
