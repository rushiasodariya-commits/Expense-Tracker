import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CircleUserRound, List, Plus, UsersRound } from 'lucide-react';
import { useAccounts, useCategories } from '../lib/hooks/queries';
import { localDate, parseMinorUnits } from '../lib/ledger';
import { useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { powerSync } from '../lib/powersync/db';
import { activitySign, calculateShares, memberAmount, ownerNet, SELF, type SharedEntry } from '../lib/sharedMath';
import { eventPeople, friendLedger, linkLegacyDebt, ownerRows, refundShared, reverseSettlement, saveFriend, saveSharedBill, settleShared, type Event, type Friend } from '../lib/planning/store';
import { shareSummary, usePlanningAction } from '../lib/planning/usePlanningAction';
import { formatCurrency } from '../lib/utils';
import { useUIStore } from '../stores/useUIStore';

export function SharedBillForm({ owner, friends, events, fixedEvent, close }: { owner: string; friends: Friend[]; events: Event[]; fixedEvent?: string; close: (saved?: boolean) => void }) {
  const action = usePlanningAction();
  const { data: accounts = [] } = useAccounts(true);
  const { data: categories = [] } = useCategories();
  const [title, setTitle] = useState('');
  const [day, setDay] = useState(localDate);
  const [amount, setAmount] = useState('');
  const [account, setAccount] = useState('');
  const [category, setCategory] = useState('');
  const [event, setEvent] = useState(fixedEvent ?? '');
  const [mode, setMode] = useState<'equal' | 'exact' | 'percent'>('equal');
  const [selected, setSelected] = useState<string[]>([SELF, ...(events.find(row => row.id === fixedEvent) ? eventPeople(events.find(row => row.id === fixedEvent)!) : [])]);
  const [shares, setShares] = useState<Record<string, string>>({});
  const [payments, setPayments] = useState<Record<string, string>>({});
  const [payer, setPayer] = useState(SELF);
  const [several, setSeveral] = useState(false);
  const id = useRef(crypto.randomUUID());
  const people = [{ id: SELF, name: 'Me' }, ...friends];
  const cents = parseMinorUnits(amount);
  const ownerPays = several ? !!parseMinorUnits(payments[SELF] ?? '') : payer === SELF;
  return <form className="phase-card" onSubmit={e => {
    e.preventDefault();
    void action.run(async () => {
      if (!cents) throw new Error('Enter a total amount.');
      const paid = several ? Object.entries(payments).filter(([, value]) => value.trim() && !/^0(?:\.0{1,2})?$/.test(value)).map(([person, value]) => {
        const parsed = parseMinorUnits(value);
        if (parsed === null) throw new Error('Check the amounts paid.');
        return { person, amount: parsed };
      }) : [{ person: payer, amount: cents }];
      await saveSharedBill(owner, id.current, day, { title, amount: cents, paid,
        shares: calculateShares(cents, selected.map(person => ({ person, value: shares[person] ?? '' })), mode),
        account: account || null, category: category || null, event: event || null });
      close(true);
    }, 'Shared expense recorded.');
  }}>
    <h2>New shared expense</h2>
    <div className="phase-form-grid mt-2">
      <label>Description<input className="phase-field" required maxLength={160} value={title} onChange={e => setTitle(e.target.value)} /></label>
      <label>Bill total<input className="phase-field" required inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} /></label>
      <label>Expense date<input className="phase-field" required type="date" max={localDate()} value={day} onChange={e => setDay(e.target.value)} /></label>
      <label>Category<select className="phase-field" value={category} onChange={e => setCategory(e.target.value)}>
        <option value="">Uncategorized</option>{categories.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}</select></label>
      {!fixedEvent && <label>Event<select className="phase-field" value={event} onChange={e => setEvent(e.target.value)}><option value="">No event</option>
        {events.filter(row => !row.archived).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>}
      {!several && <label>Paid by<select className="phase-field" value={payer} onChange={e => setPayer(e.target.value)}>
        {people.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>}
      <label className="phase-full-width"><span><input type="checkbox" checked={several} onChange={e => setSeveral(e.target.checked)} /> Several people paid</span></label>
      {several && people.map(row => <label key={row.id}>{row.name} paid<input className="phase-field" inputMode="decimal" value={payments[row.id] ?? ''} onChange={e => setPayments({ ...payments, [row.id]: e.target.value })} /></label>)}
      {ownerPays && <label>My payment account<select className="phase-field" required value={account} onChange={e => setAccount(e.target.value)}>
        <option value="">Choose an account</option>{accounts.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}</select></label>}
      <label>Split method<select className="phase-field" value={mode} onChange={e => setMode(e.target.value as typeof mode)}>
        <option value="equal">Equal shares</option><option value="exact">Exact amounts</option><option value="percent">Percentages</option></select></label>
    </div>
    <fieldset className="mt-3"><legend className="phase-muted">Participants</legend>
      {people.map(row => <div className="phase-between phase-list-line" key={row.id}>
        <label><input type="checkbox" checked={selected.includes(row.id)} onChange={e => setSelected(e.target.checked ? [...selected, row.id] : selected.filter(person => person !== row.id))} /> {row.name}</label>
        {mode !== 'equal' && selected.includes(row.id) && <input className="phase-field max-w-32" inputMode="decimal" aria-label={row.name + (mode === 'percent' ? ' percentage' : ' share')}
          value={shares[row.id] ?? ''} onChange={e => setShares({ ...shares, [row.id]: e.target.value })} />}
      </div>)}
    </fieldset>
    <div className="phase-actions"><button type="button" className="phase-chip" disabled={action.busy} onClick={() => close()}>Cancel</button>
      <button className="phase-chip" disabled={!cents || action.busy}>Record shared expense</button></div>
    {action.status && <p role="status">{action.status}</p>}
  </form>;
}

export function SharedDetails({ entry, names, currency }: { entry: SharedEntry; names: Map<string, string>; currency: string }) {
  return <div className="phase-list-line">
    <p>{entry.kind === 'settlement' ? 'Sent by' : 'Paid by'} · {entry.paid.filter(row => row.amount).map(row => (names.get(row.person) ?? 'Friend') + ' ' + formatCurrency(row.amount, currency, true)).join(', ')}</p>
    <p>{entry.kind === 'settlement' ? 'Received by' : 'Shares'} · {entry.shares.filter(row => row.amount).map(row => (names.get(row.person) ?? 'Friend') + ' ' + formatCurrency(row.amount, currency, true)).join(', ')}</p>
  </div>;
}

export default function FriendWorkspace() {
  const owner = useOwnerStore(state => state.owner);
  const masked = useOwnerPreferences().masked;
  const currency = useUIStore(state => state.currency);
  const action = usePlanningAction();
  const [name, setName] = useState('');
  const [editing, setEditing] = useState('');
  const [bill, setBill] = useState(false);
  const [person, setPerson] = useState('');
  const [event, setEvent] = useState('');
  const [since, setSince] = useState('');
  const [until, setUntil] = useState('');
  const [settle, setSettle] = useState('');
  const [payment, setPayment] = useState('');
  const [account, setAccount] = useState('');
  const [day, setDay] = useState(localDate);
  const [correct, setCorrect] = useState<{ id: string; full: boolean }>();
  const [reversing, setReversing] = useState('');
  const [reason, setReason] = useState('');
  const [refund, setRefund] = useState('');
  const [share, setShare] = useState(false);
  const operationId = useRef('');
  const { data: accounts = [] } = useAccounts(true);
  const ledger = useQuery({ queryKey: ['planning', 'friends', owner], queryFn: () => powerSync.readTransaction(tx => friendLedger(tx, owner)) });
  const { data: events = [] } = useQuery({ queryKey: ['planning','events',owner], queryFn: () => ownerRows<Event>('events', owner) });
  const friends = ledger.data?.friends ?? [];
  const names = new Map([[SELF, 'Me'], ...friends.map(row => [row.id, row.name] as const)]);
  const entries = (ledger.data?.activity ?? []).filter(row => {
    const date = localDate(new Date(row.occurred_at));
    return (!person || [...row.entry.paid, ...row.entry.shares].some(member => member.person === person)) &&
      (!event || row.entry.event === event) && (!since || date >= since) && (!until || date <= until);
  });
  const settleBalance = (id: string) => ledger.data?.activity.filter(row => !event || row.entry.event === event)
    .reduce((sum, row) => sum + memberAmount(ownerNet(row.entry), id), 0) ?? 0;
  const shareText = person && !masked ? entries.map(row =>
    localDate(new Date(row.occurred_at)) + ' · ' + row.entry.title + ' · ' + formatCurrency(memberAmount(ownerNet(row.entry), person), currency, true)).join('\n') : '';
  return <section className="phase-section friend-workspace">
    <div className="friend-ledger-column">
    <div className="phase-card friend-directory">
      <div className="friend-card-heading"><span className="ledger-heading-icon"><UsersRound size={18} aria-hidden="true" /></span><h2>Friends ledger</h2></div>
      <form className="phase-actions" onSubmit={e => {
        e.preventDefault();
        void action.run(async () => { await saveFriend(owner, editing || crypto.randomUUID(), name); setName(''); setEditing(''); }, 'Friend saved.');
      }}>
        <input className="phase-field" required maxLength={80} placeholder="Display name" aria-label="Friend name" value={name} onChange={e => setName(e.target.value)} />
        <button className="phase-chip" disabled={action.busy}>{editing ? 'Save friend name' : 'Add friend'}</button>
        {editing && <button type="button" className="phase-chip" onClick={() => { setName(''); setEditing(''); }}>Cancel rename</button>}
      </form>
      {!!friends.length && <button type="button" disabled={masked || bill} className="phase-chip ledger-accent-button mt-3" onClick={() => setBill(true)}><Plus size={16} aria-hidden="true" /> New shared expense</button>}
      {ledger.isError && <p role="alert">Could not load the ledger.</p>}
      {ledger.isPending && <p role="status" className="phase-muted mt-2">Loading friends ledger…</p>}
      {ledger.data?.balances.filter(row => !row.id.startsWith('legacy:')).map(row => <div className="friend-balance-row" key={row.id}>
        <span className="friend-person-icon" aria-hidden="true"><CircleUserRound size={17} /></span>
        <span className="phase-grow">{row.person}<span className="phase-muted block">{!masked && (row.outstanding > 0 ? 'Owes you ' : row.outstanding < 0 ? 'You owe ' : 'Settled ')}{masked ? '••••' : formatCurrency(Math.abs(row.outstanding), currency, true)}
          {!!row.legacy && ' · Includes a linked legacy balance'}</span></span>
        <div className="friend-row-actions"><button className="phase-chip" onClick={() => { setEditing(row.id); setName(row.person); }}>Rename</button>
          {!!settleBalance(row.id) && !masked && <button className="phase-chip" onClick={() => { operationId.current = crypto.randomUUID(); setSettle(row.id); setPayment(''); setDay(localDate()); }}>Settle</button>}</div>
      </div>)}
    </div>
    {bill && !masked && <SharedBillForm owner={owner} friends={friends} events={events} close={saved => { setBill(false); if (saved) action.setStatus('Shared expense recorded.'); }} />}
    {settle && !masked && <form className="phase-card" onSubmit={e => {
      e.preventDefault();
      const amount = parseMinorUnits(payment), balance = settleBalance(settle);
      if (!amount || !balance) return;
      void action.run(async () => {
        await settleShared(owner, operationId.current, { friend: settle, amount, account, day, event: event || null, direction: Math.sign(balance) });
        setSettle('');
      }, 'Settlement recorded.');
    }}>
      <h2>{settleBalance(settle) > 0 ? 'Receive from ' : 'Pay '}{names.get(settle)}</h2>
      <p className="phase-muted">Shared balance {formatCurrency(Math.abs(settleBalance(settle)), currency)}{event ? ' in this event' : ''}. Linked legacy loans remain in the original repayment tools.</p>
      <div className="phase-form-grid mt-2">
        <label>Settlement amount<input className="phase-field" required inputMode="decimal" value={payment} onChange={e => setPayment(e.target.value)} /></label>
        <label>Settlement date<input className="phase-field" required type="date" max={localDate()} value={day} onChange={e => setDay(e.target.value)} /></label>
        <label className="phase-full-width">Settlement account<select className="phase-field" required value={account} onChange={e => setAccount(e.target.value)}>
          <option value="">Choose account</option>{accounts.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
      </div>
      <div className="phase-actions"><button type="button" className="phase-chip" onClick={() => setSettle('')}>Cancel</button><button className="phase-chip" disabled={action.busy}>Confirm settlement</button></div>
    </form>}
    {!!friends.length && !!ledger.data?.debts.length && <details className="phase-card">
      <summary>Review legacy loans and repayments</summary>
      <p className="phase-muted">Select a contact only when you know who this entry belongs to. Its original balance and repayments stay in place.</p>
      {ledger.data.debts.map(debt => <label className="phase-list-line block" key={debt.id}>
        {debt.borrower_name} · {debt.settled_at ? 'Settled' : formatCurrency(debt.balance_remaining_cents, currency, true)}
        <select className="phase-field" value={debt.friend_id ?? ''} disabled={action.busy} onChange={e => {
          const value = e.target.value;
          void action.run(() => linkLegacyDebt(owner, debt.id, value), value ? 'Legacy entry linked.' : 'Legacy entry unlinked.');
        }}><option value="">Leave unlinked</option>{friends.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select>
      </label>)}
    </details>}
    </div>
    <div className="phase-card friend-activity">
      <div className="friend-card-heading"><span className="ledger-heading-icon"><List size={18} aria-hidden="true" /></span><h2>Shared activity</h2></div>
      <div className="phase-form-grid mt-2">
        <label>Friend<select className="phase-field" value={person} onChange={e => { setPerson(e.target.value); setShare(false); }}>
          <option value="">All friends</option>{friends.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
        <label>Activity event<select className="phase-field" value={event} onChange={e => { setEvent(e.target.value); setSettle(''); setShare(false); }}>
          <option value="">All events</option>{events.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
        <label>From<input className="phase-field" type="date" value={since} onChange={e => { setSince(e.target.value); setShare(false); }} /></label>
        <label>Through<input className="phase-field" type="date" value={until} onChange={e => { setUntil(e.target.value); setShare(false); }} /></label>
      </div>
      {!!shareText && <button className="phase-link" onClick={() => setShare(!share)}>Review summary to share</button>}
      {share && shareText && <div className="phase-list-line"><pre className="whitespace-pre-wrap text-xs">{names.get(person) + '\n' + shareText}</pre>
        <button className="phase-chip" onClick={() => void action.run(() => shareSummary(names.get(person) + '\n' + shareText), 'Share action completed.')}>Share or copy summary</button></div>}
      {!entries.length && <p className="phase-muted mt-2">No shared activity in this selection.</p>}
      {entries.map(row => {
        const refunded = ledger.data?.activity.filter(item => item.entry.source === row.id)
          .reduce((sum, item) => sum + item.entry.amount, 0) ?? 0;
        return <details className="phase-list-line" key={row.id}>
          <summary>{row.entry.title} · {formatCurrency(row.entry.amount * activitySign(row.entry), currency, true)} <span className="phase-muted">{localDate(new Date(row.occurred_at))}</span></summary>
          {!!row.entry.event && <p className="phase-muted">{events.find(item => item.id === row.entry.event)?.name}</p>}
          <SharedDetails entry={row.entry} names={names} currency={currency} />
          {row.entry.kind === 'settlement' && !row.entry.source && (refunded ? <p className="phase-muted">Reversed</p> : !masked && (
            reversing === row.id ? <div className="phase-actions">
              <button className="phase-chip" onClick={() => setReversing('')}>Cancel</button>
              <button className="phase-chip" disabled={action.busy} onClick={() => void action.run(async () => {
                await reverseSettlement(owner, row.id); setReversing('');
              }, 'Settlement reversed.')}>Confirm settlement reversal</button>
            </div> : <button className="phase-chip" onClick={() => setReversing(row.id)}>Reverse settlement</button>
          ))}
          {row.entry.kind === 'bill' && refunded >= row.entry.amount && <p className="phase-muted">Fully reversed or refunded</p>}
          {row.entry.kind === 'bill' && refunded < row.entry.amount && !masked && <div className="phase-actions">
            <button className="phase-chip" onClick={() => { operationId.current = crypto.randomUUID(); setCorrect({ id: row.id, full: false }); setReason(''); setRefund(''); }}>Refund shared expense</button>
            <button className="phase-chip" onClick={() => { operationId.current = crypto.randomUUID(); setCorrect({ id: row.id, full: true }); setReason(''); }}>Reverse remaining bill</button>
          </div>}
          {correct?.id === row.id && !masked && <form className="phase-form-grid mt-2" onSubmit={e => {
            e.preventDefault();
            const amount = parseMinorUnits(refund);
            if (!correct.full && !amount) return;
            void action.run(async () => {
              await refundShared(owner, operationId.current, { source: row.id, amount: correct.full ? undefined : amount!, day: localDate(), reason });
              setCorrect(undefined);
            }, correct.full ? 'Bill reversal recorded. Enter a new bill if needed.' : 'Shared refund recorded.');
          }}>
            {!correct.full && <label>Refund amount<input className="phase-field" required inputMode="decimal" value={refund} onChange={e => setRefund(e.target.value)} /></label>}
            <label>Correction or refund reason<input className="phase-field" required maxLength={160} value={reason} onChange={e => setReason(e.target.value)} /></label>
            <button type="button" className="phase-chip" onClick={() => setCorrect(undefined)}>Cancel</button>
            <button className="phase-chip" disabled={action.busy}>Confirm {correct.full ? 'bill reversal' : 'shared refund'}</button>
          </form>}
        </details>;
      })}
    </div>
    {action.status && <p className="phase-card" role="status">{action.status}</p>}
  </section>;
}
