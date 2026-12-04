import { useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { HandCoins } from 'lucide-react';
import { useAccounts, useCategories, useDebts } from '../lib/hooks/queries';
import { parseMinorUnits } from '../lib/ledger';
import { recordFriendPaid, refreshLedger, repayFriend } from '../lib/transactions';
import { useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { useUIStore } from '../stores/useUIStore';
import { formatCurrency } from '../lib/utils';

export default function FriendPayments() {
  const owner = useOwnerStore(state => state.owner);
  const { masked } = useOwnerPreferences();
  const currency = useUIStore(state => state.currency);
  const { data: accounts = [] } = useAccounts();
  const { data: categories = [] } = useCategories();
  const { data: debts = [] } = useDebts();
  const [mode, setMode] = useState<'paid' | 'repay' | null>(null);
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [categoryId, setCategory] = useState('');
  const [accountId, setAccount] = useState('');
  const [debtId, setDebt] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const postingId = useRef('');
  const writing = useRef(false);
  const client = useQueryClient();
  const outstanding = debts.filter(debt => !debt.settled_at && debt.balance_remaining_cents < 0);

  function open(next: 'paid' | 'repay') {
    postingId.current = crypto.randomUUID();
    setName('');
    setNote('');
    setAmount('');
    setDebt('');
    setMessage('');
    setMode(next);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (writing.current || !mode) return;
    const cents = parseMinorUnits(amount);
    if (!cents) { setMessage('Enter a positive amount with up to two decimals.'); return; }
    writing.current = true;
    setBusy(true);
    try {
      if (mode === 'paid') await recordFriendPaid(owner, { id: postingId.current, amount: cents, name, note, categoryId });
      else await repayFriend(owner, { id: postingId.current, amount: cents, accountId, debtId });
      setMessage(mode === 'paid' ? 'Shared expense recorded.' : 'Repayment recorded.');
      setMode(null);
      await refreshLedger(client);
    } catch { setMessage('Could not record this entry. Check the amount and linked records.'); }
    finally { writing.current = false; setBusy(false); }
  }

  if (masked) return null;
  return <section className="phase-card friend-payment-card">
    <div className="friend-card-heading"><span className="ledger-heading-icon"><HandCoins size={18} aria-hidden="true" /></span><h2>Record a friend payment</h2></div>
    <div className="phase-actions"><button type="button" className="phase-chip" aria-pressed={mode === 'paid'} disabled={busy} onClick={() => { if (mode !== 'paid') open('paid'); }}>A friend paid my share</button>
      {!!outstanding.length && <button type="button" className="phase-chip" aria-pressed={mode === 'repay'} disabled={busy} onClick={() => { if (mode !== 'repay') open('repay'); }}>Repay a friend</button>}</div>
    {mode && <form className="phase-form-grid mt-3" onSubmit={event => void submit(event)}>
      {mode === 'paid' ? <>
        <label>Friend<input className="phase-field" required maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
        <label>Category<select className="phase-field" required value={categoryId} onChange={event => setCategory(event.target.value)}>
          <option value="">Choose category</option>{categories.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
        <label className="phase-full-width">Note (optional)<input className="phase-field" maxLength={512} value={note} onChange={event => setNote(event.target.value)} /></label>
      </> : <>
        <label>Amount owed<select className="phase-field" required value={debtId} onChange={event => setDebt(event.target.value)}>
          <option value="">Choose an outstanding expense</option>{outstanding.map(debt => <option key={debt.id} value={debt.id}>{debt.borrower_name} · {formatCurrency(-debt.balance_remaining_cents, currency)}</option>)}</select></label>
        <label>Pay from<select className="phase-field" required value={accountId} onChange={event => setAccount(event.target.value)}>
          <option value="">Choose payment account</option>{accounts.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
      </>}
      <label className="phase-full-width">{mode === 'paid' ? 'Your share' : 'Repayment amount'}<input className="phase-field" required inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} /></label>
      <button type="button" className="phase-chip" disabled={busy} onClick={() => setMode(null)}>Cancel</button>
      <button className="phase-chip" disabled={busy}>Confirm</button>
    </form>}
    {message && <p className="mt-2" role="status">{message}</p>}
  </section>;
}
