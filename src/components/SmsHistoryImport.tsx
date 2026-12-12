import { useState } from 'react';
import { subDays, subMonths } from 'date-fns';
import { localDate } from '../lib/ledger';
import { hdfcCaptureSource, smsSync, type SmsStatus } from '../lib/native';
import { supabase } from '../lib/supabase/client';
import { inboxAvailable, inboxSession } from '../lib/upi/inbox';
import { observation, paymentStatusLabels, type Observation } from '../lib/upi/model';

type PreviewStatus = 'existing' | 'new' | 'review';
type Row = Observation & { preview: PreviewStatus };
type Page = { range: { start: number; end: number }; rows: Row[]; next: number; more: boolean; verified: boolean };
const labels: Record<PreviewStatus, string> = { existing: 'Already detected or recorded', new: 'New', review: 'Needs review' };
const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

export default function SmsHistoryImport({ owner, permitted, accounts, onAccepted }: {
  owner: string; permitted: boolean; accounts: Record<string, string>; onAccepted: (status: SmsStatus) => void;
}) {
  const [range, setRange] = useState('30');
  const [start, setStart] = useState(() => localDate(subDays(new Date(), 29)));
  const [end, setEnd] = useState(() => localDate());
  const [page, setPage] = useState<Page | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  function selectedRange() {
    const today = new Date();
    const selectedStart = range === 'custom' ? start : localDate(range === '3m' || range === '6m'
      ? subMonths(today, range === '3m' ? 3 : 6) : subDays(today, Number(range) - 1));
    const selectedEnd = range === 'custom' ? end : localDate(today);
    const from = new Date(selectedStart + 'T00:00:00');
    const to = new Date(selectedEnd + 'T00:00:00');
    if (!Number.isFinite(+from) || !Number.isFinite(+to) || from > to || selectedEnd > localDate(today)) {
      throw new Error('Choose a valid date range through today.');
    }
    to.setDate(to.getDate() + 1);
    return { start: +from, end: +to };
  }

  async function preview(next = false) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const dates = next && page ? page.range : selectedRange();
      const response = await smsSync.preview({ owner, ...dates, checkpoint: next && page ? page.next : 0 });
      const events = response.rows.map(row => observation.parse(row));
      const outcomes: Record<string, PreviewStatus> = {};
      let verified = inboxAvailable && navigator.onLine;
      if (verified && events.length) {
        try {
          const auth = await inboxSession(owner);
          for (let base = 0; base < events.length; base += 80) {
            const observations = events.slice(base, base + 80).map(event => ({
              id: event.id, amount_cents: event.amount_cents, direction: event.direction, reference: event.reference,
              kind: event.kind, status: event.status, confidence: event.confidence, sms_method: event.sms_method,
              account_suffix: event.account_suffix, occurred_at: event.occurred_at, occurred_on: event.occurred_on, posted_at: event.posted_at,
              mapped_account: (event.account_suffix && accounts[hdfcCaptureSource + '/' + event.account_suffix])
                || accounts[hdfcCaptureSource] || null,
            }));
            const { data, error } = await supabase.rpc('preview_sms_observations', { expected_owner: owner, observations })
              .setHeader('Authorization', auth.Authorization);
            if (error || !data || typeof data !== 'object') throw new Error('Preview unavailable');
            Object.assign(outcomes, data);
          }
        } catch {
          verified = false;
        }
      }
      const rows = events.map(event => ({ ...event, preview: outcomes[event.id] ?? 'review' as const }));
      setPage({ range: dates, rows, next: response.checkpoint, more: response.more, verified });
      setSelection([]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The SMS preview could not be loaded.');
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    setBusy(true);
    setError('');
    try {
      const state = await smsSync.confirmPreview({ owner, ids: selection });
      onAccepted(state);
      setNotice(selection.length + (state.error || !inboxAvailable
        ? ' selected alerts saved to the device queue.' : ' selected alerts sent to the Transaction Inbox for review.'));
      setPage(value => value && { ...value, rows: value.rows.map(row =>
        selection.includes(row.id) ? { ...row, preview: 'existing' } : row) });
      setSelection([]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The selected alerts could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setPage(null);
    setSelection([]);
    setNotice('');
    setError('');
  }

  return <section className="phase-card tracking-panel" aria-labelledby="sms-history">
    <h2 id="sms-history">Historical SMS import</h2>
    <p className="phase-muted">Preview older HDFC alerts and select the ones to send to the Transaction Inbox.</p>
    <fieldset className="tracking-fields" disabled={!permitted || busy}>
      <label className="grid gap-1">Date range
        <select className="phase-field" value={range} onChange={event => { setRange(event.target.value); reset(); }}>
          <option value="7">Last 7 days</option><option value="30">Last 30 days</option>
          <option value="3m">Last 3 months</option><option value="6m">Last 6 months</option><option value="custom">Custom date range</option>
        </select>
      </label>
      {range === 'custom' && <div className="tracking-actions">
        <label className="grid gap-1">From<input className="phase-field" type="date" value={start}
          onChange={event => { setStart(event.target.value); reset(); }} /></label>
        <label className="grid gap-1">Through<input className="phase-field" type="date" value={end}
          onChange={event => { setEnd(event.target.value); reset(); }} /></label>
      </div>}
      <div className="tracking-actions"><button className="phase-chip" type="button" onClick={() => void preview()}>Preview SMS</button></div>
    </fieldset>
    {page && <div className="tracking-fields">
      <p className="phase-muted" role="status">
        {page.rows.filter(row => row.direction !== 'unknown' && row.amount_cents !== null).length} recognized on this page ·{' '}
        {page.rows.filter(row => row.preview === 'existing').length} existing or duplicate ·{' '}
        {page.rows.filter(row => row.preview === 'new').length} new ·{' '}
        {page.rows.filter(row => row.preview === 'review').length} need review
      </p>
      {!page.verified && <p className="phase-muted">Online duplicate checks are unavailable. Pending alerts will be checked when they sync.</p>}
      {!page.rows.length && <p className="phase-muted">No eligible alerts on this page.</p>}
      {page.rows.map(row => <label className="tracking-switch-row" key={row.id}>
        <span className="settings-link-copy">
          <strong>{row.direction === 'incoming' ? 'Credit' : row.direction === 'outgoing' ? 'Debit' : 'Bank alert'}
            {row.amount_cents !== null ? ' · ' + money.format(row.amount_cents / 100) : ''}</strong>
          <small>{row.occurred_on ?? row.posted_at.slice(0, 10)} · {labels[row.preview]}
            {row.account_suffix ? ' · Ending ' + row.account_suffix : ''}
            {row.status !== 'unknown' ? ' · ' + paymentStatusLabels[row.status] : ''}</small>
        </span>
        <input type="checkbox" aria-label={'Select ' + row.id.slice(0, 8)}
          disabled={busy || row.preview === 'existing'} checked={selection.includes(row.id)}
          onChange={event => setSelection(ids => event.target.checked ? [...ids, row.id] : ids.filter(id => id !== row.id))} />
      </label>)}
      <div className="tracking-actions">
        <button className="phase-save" type="button" disabled={busy || !selection.length} onClick={() => void confirm()}>
          Confirm selected{selection.length ? ' (' + selection.length + ')' : ''}
        </button>
        {page.more && <button className="phase-chip" type="button" disabled={busy || !!selection.length}
          onClick={() => void preview(true)}>Next messages</button>}
      </div>
    </div>}
    {notice && <p role="status">{notice}</p>}
    {error && <p className="phase-negative" role="alert">{error}</p>}
  </section>;
}
