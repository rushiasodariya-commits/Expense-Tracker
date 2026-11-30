import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { annualEquivalent, recurrences, type Recurrence } from '../lib/automation';
import { paySubscription, saveSubscription, subscriptionPaymentCandidates, subscriptionStatus, type Subscription } from '../lib/automationStore';
import { useAccounts, useCategories } from '../lib/hooks/queries';
import { localDate, parseMinorUnits, readNote } from '../lib/ledger';
import { useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { powerSync } from '../lib/powersync/db';
import { refreshLedger } from '../lib/transactions';
import { formatCurrency } from '../lib/utils';
import { useUIStore } from '../stores/useUIStore';

const empty = { id: '', name: '', amount: '', account: '', category: '', recurrence: 'monthly' as Recurrence, day: '' };

export default function Subscriptions() {
  const owner = useOwnerStore(state => state.owner);
  const currency = useUIStore(state => state.currency);
  const { masked } = useOwnerPreferences();
  const { data: accounts = [] } = useAccounts(true);
  const { data: categories = [] } = useCategories();
  const [form, setForm] = useState<typeof empty>();
  const [editing, setEditing] = useState<Subscription>();
  const [paying, setPaying] = useState<Subscription>();
  const [paymentChoice, setPaymentChoice] = useState('');
  const [ending, setEnding] = useState('');
  const [paidDay, setPaidDay] = useState(localDate);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const operation = useRef(false);
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['subscriptions', owner], queryFn: () =>
    powerSync.getAll<Subscription>('SELECT * FROM subscriptions WHERE user_id=? ORDER BY CASE WHEN ended_at IS NOT NULL THEN 2 WHEN is_active=1 THEN 0 ELSE 1 END,next_due_date,name', [owner]) });
  const matches = useQuery({
    queryKey: ['transactions', 'subscription-matches', owner, paying?.id, paying?.account_id, paying?.amount_cents, paidDay],
    enabled: !!paying && !masked && !!paidDay,
    queryFn: () => paying ? subscriptionPaymentCandidates(powerSync, owner, paying, paidDay) : [],
  });
  const today = localDate();
  const active = query.data?.filter(row => row.is_active && !row.ended_at) ?? [];
  const annual = active.reduce((sum, row) => recurrences.includes(row.recurrence_interval as Recurrence) ? sum + annualEquivalent(row.amount_cents ?? 0, row.recurrence_interval as Recurrence) : sum, 0);
  const cents = form && parseMinorUnits(form.amount);
  async function run(task: () => Promise<string>) {
    if (operation.current) return;
    operation.current = true;
    setBusy(true); setStatus('');
    try { setStatus(await task()); await refreshLedger(client); }
    catch (err) { setStatus(err instanceof Error ? err.message : 'The subscription could not be updated.'); }
    finally { operation.current = false; setBusy(false); }
  }
  function field(key: keyof typeof empty, value: string) { if (form) setForm({ ...form, [key]: value }); }

  return <div className="phase-page">
    <header className="phase-between"><h1>Subscriptions</h1><Link className="phase-link" to="/accounts">Accounts</Link></header>
    <div className="phase-card">
      <h2>Projected recurring bills</h2>
      <div className="phase-two mt-2"><p>Monthly<br /><strong>{formatCurrency(Math.round(annual / 12), currency)}</strong></p>
        <p>Yearly<br /><strong>{formatCurrency(annual, currency)}</strong></p></div>
      <p className="phase-muted mt-2">Estimates use 365 daily or 52 weekly payments per year. Payments post only after confirmation. Due reminders appear here while the app is open.</p>
      <button className="phase-chip mt-3" disabled={busy || masked} onClick={() => { setEditing(undefined); setForm({ ...empty, id: crypto.randomUUID(), day: today }); setPaying(undefined); setEnding(''); }}>Add subscription</button>
    </div>
    {form && !masked && <form className="phase-card" onSubmit={e => {
      e.preventDefault(); if (!cents) return;
      void run(async () => { await saveSubscription(owner, { ...form, cents, expected: editing }); setForm(undefined); return 'Subscription saved locally.'; });
    }}>
      <h2>Subscription details</h2>
      <div className="phase-form-grid mt-2">
        <label>Name<input className="phase-field" required maxLength={100} value={form.name} onChange={e => field('name', e.target.value)} /></label>
        <label>Amount<input className="phase-field" required inputMode="decimal" value={form.amount} onChange={e => field('amount', e.target.value)} /></label>
        <label>Recurrence<select className="phase-field" value={form.recurrence} onChange={e => field('recurrence', e.target.value)}>
          {recurrences.map(item => <option key={item}>{item}</option>)}</select></label>
        <label>Next due date<input className="phase-field" required type="date" value={form.day} onChange={e => field('day', e.target.value)} /></label>
        <label>Payment account<select className="phase-field" required value={form.account} onChange={e => field('account', e.target.value)}>
          <option value="">Choose account</option>{accounts.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
        <label>Category<select className="phase-field" value={form.category} onChange={e => field('category', e.target.value)}>
          <option value="">Uncategorized</option>{categories.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
      </div>
      <div className="phase-actions"><button type="button" className="phase-chip" disabled={busy} onClick={() => setForm(undefined)}>Cancel</button>
        <button className="phase-chip" disabled={busy || !cents}>Save subscription</button></div>
    </form>}
    <section className="phase-card">
      <h2>Upcoming and scheduled</h2>
      {query.isPending ? <p>Loading subscriptions…</p> : query.isError ? <p>Subscriptions could not be loaded.</p> : !query.data.length ? <p className="phase-muted">No subscriptions yet.</p> : null}
      {query.data?.map(row => {
        const due = row.next_due_date ?? '';
        const isActive = row.is_active && !row.ended_at;
        const state = row.ended_at ? 'Ended' : !row.is_active ? 'Paused' : due < today ? 'Overdue' : due === today ? 'Due today' : 'Scheduled';
        return <div className="phase-list-line" key={row.id}>
          <div className="phase-between"><strong>{row.name}</strong><span>{formatCurrency(row.amount_cents ?? 0, currency)}</span></div>
          <p className="phase-muted">{state} · {row.recurrence_interval} · {row.ended_at ? 'Ended on ' + localDate(new Date(row.ended_at)) : due} · {accounts.find(item => item.id === row.account_id)?.name ?? 'Account needed'}{row.category_id && ' · ' + (categories.find(item => item.id === row.category_id)?.name ?? 'Uncategorized')}</p>
          {!row.ended_at && <div className="phase-actions">
            <button className="phase-chip" disabled={busy || masked} onClick={() => {
              setPaying(undefined); setEnding('');
              setEditing(row);
              setForm({ id: row.id, name: row.name ?? '', amount: ((row.amount_cents ?? 0) / 100).toFixed(2), account: row.account_id ?? '', category: row.category_id ?? '', recurrence: row.recurrence_interval as Recurrence, day: due });
            }}>Edit</button>
            <button className="phase-chip" disabled={busy} onClick={() => void run(async () => { await subscriptionStatus(owner, row.id, row.is_active ? 'pause' : 'resume'); return row.is_active ? 'Subscription paused.' : 'Subscription resumed.'; })}>{row.is_active ? 'Pause' : 'Resume'}</button>
            <button className="phase-chip" disabled={busy} onClick={() => { setEnding(row.id); setPaying(undefined); }}>End</button>
            {isActive && <button className="phase-chip" disabled={busy || masked} onClick={() => { setForm(undefined); setEnding(''); setPaidDay(today); setPaymentChoice(''); setPaying(row); }}>Record payment</button>}
          </div>}
          {ending === row.id && <div className="phase-actions"><button className="phase-chip" disabled={busy} onClick={() => setEnding('')}>Cancel</button>
            <button className="phase-chip" disabled={busy} onClick={() => void run(async () => { await subscriptionStatus(owner, row.id, 'end'); setEnding(''); return 'Subscription ended.'; })}>Confirm end</button></div>}
          {paying?.id === row.id && !masked && <form className="phase-card" onSubmit={e => {
            e.preventDefault(); void run(async () => {
              const posted = await paySubscription(owner, paying, paidDay,
                paymentChoice === 'separate' ? { separate: true } : { existingId: paymentChoice || undefined });
              setPaying(undefined);
              return posted ? 'Payment recorded and next due date advanced.' : 'This occurrence is already recorded.';
            });
          }}>
            <p>Record the {due} occurrence for {formatCurrency(paying.amount_cents ?? 0, currency)}.</p>
            <label>Payment date<input className="phase-field" required type="date" max={today} value={paidDay} onChange={e => { setPaidDay(e.target.value); setPaymentChoice(''); }} /></label>
            {matches.isError && <p role="alert">Existing payments could not be checked. Reopen this payment to retry.</p>}
            {!!matches.data?.length && <label>Possible matching payment<select className="phase-field" required value={paymentChoice} onChange={e => setPaymentChoice(e.target.value)}>
              <option value="">Review and choose</option>
              {matches.data.map(item => <option key={item.id} value={item.id}>{localDate(new Date(item.occurred_at))} · {readNote(item.note).text || 'Ledger expense'}</option>)}
              <option value="separate">Record as a separate expense</option>
            </select></label>}
            <div className="phase-actions"><button type="button" className="phase-chip" disabled={busy} onClick={() => setPaying(undefined)}>Cancel</button>
              <button className="phase-chip" disabled={busy || !matches.isSuccess || (!!matches.data.length && !paymentChoice)}>Confirm subscription payment</button></div>
          </form>}
        </div>;
      })}
    </section>
    {status && <p className="phase-card" role="status">{status}</p>}
  </div>;
}
