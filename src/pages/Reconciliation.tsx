import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAccounts } from '../lib/hooks/queries';
import { localDate, parseMinorUnits, readNote } from '../lib/ledger';
import { postAdjustment, reconciliationPreview, reverseAdjustment } from '../lib/automationStore';
import { useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { useUIStore } from '../stores/useUIStore';
import { formatCurrency } from '../lib/utils';
import { powerSync } from '../lib/powersync/db';
import { refreshLedger, type Posting } from '../lib/transactions';

function signedAmount(text: string) {
  const clean = text.trim();
  if (/^-?0(?:\.0{1,2})?$/.test(clean)) return 0;
  const minor = parseMinorUnits(clean.replace(/^-/, ''));
  return minor === null ? null : clean.startsWith('-') ? -minor : minor;
}
export default function Reconciliation() {
  const owner = useOwnerStore(state => state.owner);
  const { masked } = useOwnerPreferences();
  const currency = useUIStore(state => state.currency);
  const { data: accounts = [] } = useAccounts(true);
  const [account, setAccount] = useState('');
  const [day, setDay] = useState(localDate);
  const [actual, setActual] = useState('');
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof reconciliationPreview>>>();
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [reversing, setReversing] = useState('');
  const operation = useRef(false);
  const client = useQueryClient();
  const history = useQuery({
    queryKey: ['reconciliation', 'history', owner, account],
    queryFn: () => powerSync.getAll<Posting>("SELECT * FROM transactions WHERE user_id=? AND (?='' OR account_id=?) AND note LIKE '%[reconcile:%' ORDER BY occurred_at DESC", [owner, account, account]),
  });
  const cents = signedAmount(actual);
  const difference = preview && cents !== null ? cents - preview.balance : 0;
  function reset() { setPreview(undefined); setReason(''); setStatus(''); }
  async function run(task: () => Promise<void>) {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setStatus('');
    try { await task(); } catch (err) { setStatus(err instanceof Error ? err.message : 'Could not complete reconciliation.'); }
    finally { operation.current = false; setBusy(false); }
  }
  return <div className="phase-page">
    <header className="phase-between"><h1>Balance reconciliation</h1><Link className="phase-link" to="/accounts">Accounts</Link></header>
    {masked ? <p className="phase-card">Show amounts to reconcile an account.</p> : <>
      <form className="phase-card" onSubmit={e => {
        e.preventDefault(); if (!account || cents === null || day > localDate()) return;
        void run(async () => { setPreview(await reconciliationPreview(owner, account, day)); });
      }}>
        <div className="phase-form-grid">
          <label>Account<select className="phase-field" required disabled={busy} value={account} onChange={e => { setAccount(e.target.value); reset(); }}>
            <option value="">Choose account</option>{accounts.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
          <label>Statement date<input className="phase-field" required disabled={busy} type="date" max={localDate()} value={day} onChange={e => { setDay(e.target.value); reset(); }} /></label>
          <label className="phase-full-width">Actual closing balance<input className="phase-field" disabled={busy} required inputMode="decimal" value={actual} onChange={e => { setActual(e.target.value); reset(); }} /></label>
        </div>
        <button className="phase-save" disabled={busy || !account || cents === null || !day}>Compare balances</button>
      </form>
      {preview && cents !== null && <section className="phase-card">
        <h2>Closing balance on {day}</h2>
        <p className="phase-list-line">Ledger balance · {formatCurrency(preview.balance, currency)}</p>
        <p className="phase-list-line">Actual balance · {formatCurrency(cents, currency)}</p>
        <p className="phase-list-line">Difference · {formatCurrency(difference, currency)}</p>
        <details className="mt-2"><summary>Nearby entries to check</summary>
          <p className="phase-muted">Compare these entries with your statement for missing or repeated payments.</p>
          {preview.candidates.length ? preview.candidates.map(row => <div className="phase-between phase-list-line" key={row.id}>
            <span>{localDate(new Date(row.occurred_at))} · {readNote(row.note).text || row.type}</span>
            <span>{formatCurrency((row.type === 'income' || row.type === 'transfer_in' ? 1 : -1) * row.amount_cents, currency)}</span>
          </div>) : <p>No nearby ledger entries.</p>}</details>
        {difference ? <label className="block mt-3">Reason for adjustment<input className="phase-field" maxLength={300} disabled={busy} value={reason} onChange={e => setReason(e.target.value)} /></label> : <p className="mt-2">The closing balances match.</p>}
        {!!difference && <button className="phase-save" disabled={busy || !reason.trim()} onClick={() => void run(async () => {
          await postAdjustment(owner, { account, day, actual: cents, expected: preview.balance, note: reason });
          reset(); setStatus('Adjustment recorded locally.'); await refreshLedger(client);
        })}>Confirm adjustment</button>}
      </section>}
      <section className="phase-card"><h2>Adjustment history</h2>
        {!history.data?.length && <p className="phase-muted">{history.isPending ? 'Loading history…' : history.isError ? 'History could not be loaded.' : 'No adjustments for this selection.'}</p>}
        {history.data?.map(row => {
          const note = readNote(row.note);
          const alreadyReversed = history.data.some(other => readNote(other.note).fields['reversal-of']?.[0] === row.id);
          return <div className="phase-list-line" key={row.id}>
            <p>{localDate(new Date(row.occurred_at))} · {note.text}</p>
            <p className="phase-muted">{accounts.find(item => item.id === row.account_id)?.name} · {formatCurrency(row.type === 'income' ? row.amount_cents : -row.amount_cents, currency)}</p>
            {note.fields.reconcile?.length === 2 && <p className="phase-muted">Previous ledger {formatCurrency(Number(note.fields.reconcile[0]), currency)} · Statement balance {formatCurrency(Number(note.fields.reconcile[1]), currency)}</p>}
            {!note.fields['reversal-of'] && (alreadyReversed ? <p className="phase-muted">Reversed</p> :
              reversing === row.id ? <div className="phase-actions"><p className="phase-muted">The reversing entry posts today.</p><button className="phase-chip" disabled={busy} onClick={() => setReversing('')}>Cancel</button>
                <button className="phase-chip" disabled={busy} onClick={() => void run(async () => {
                  await reverseAdjustment(owner, row.id); setReversing(''); reset(); setStatus('Reversal recorded locally.'); await refreshLedger(client);
                })}>Confirm reversal</button></div> : <button className="phase-link" disabled={busy} onClick={() => setReversing(row.id)}>Reverse adjustment</button>)}
          </div>;
        })}
      </section>
    </>}
    {status && <p className="phase-card" role="status">{status}</p>}
  </div>;
}
