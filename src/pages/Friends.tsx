import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, UserRound } from 'lucide-react';
import FriendDetails from '../components/FriendDetails';
import LoansSection from '../components/core/LoansSection';
import { useFriendLedger } from '../lib/hooks/useLedger';
import { useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { linkLegacyDebt, saveFriend } from '../lib/planning/store';
import { mergeFriends } from '../lib/planning/splits';
import { usePlanningAction } from '../lib/planning/usePlanningAction';
import { readNote } from '../lib/ledger';
import { formatCurrency } from '../lib/utils';
import { useUIStore } from '../stores/useUIStore';
import '../components/ledger-workspaces.css';
import '../components/split-expenses.css';

const filters = [['all', 'All friends'], ['receivable', 'To Receive'], ['payable', 'To Pay'], ['settled', 'Settled']];

export default function Friends() {
  const [params, setParams] = useSearchParams();
  const side = params.get('side') || 'all';
  const owner = useOwnerStore(state => state.owner);
  const { data, isPending, isError, refetch } = useFriendLedger();
  const { currency, openAdvanced } = useUIStore();
  const { masked } = useOwnerPreferences();
  const [name, setName] = useState('');
  const [edit, setEdit] = useState('');
  const [keep, setKeep] = useState('');
  const [duplicate, setDuplicate] = useState('');
  const [transferConfirmed, setTransferConfirmed] = useState(false);
  const [detail, setDetail] = useState('');
  const action = usePlanningAction();
  const balances = data?.balances ?? [];
  const people = balances.filter(row => side === 'all' || (side === 'receivable' ? row.receivable > 0 :
    side === 'payable' ? row.payable > 0 : row.pending === 0));
  const person = balances.find(row => row.id === detail);
  const directory = data?.friends ?? [];
  const money = (cents: number) => masked ? '••••' : formatCurrency(cents, currency, true);
  const receive = balances.reduce((sum, row) => sum + row.receivable, 0);
  const pay = balances.reduce((sum, row) => sum + row.payable, 0);

  return <div className="phase-page friends-page">
    <header className="phase-header ledger-workspace-header"><Link to="/" className="phase-icon-button" aria-label="Back to Home"><ArrowLeft size={21} /></Link>
      <h1>Friends</h1></header>
    <section className="phase-card">
      <dl className="split-summary split-totals">
        <div><dt>To receive</dt><dd className="phase-positive">{money(receive)}</dd></div>
        <div><dt>To pay</dt><dd className="phase-negative">{money(pay)}</dd></div>
        <div><dt>Net outstanding</dt><dd>{money(receive - pay)}</dd></div>
      </dl>
    </section>
    <nav className="split-filters" aria-label="Friend balance filters">{filters.map(([value, title]) =>
      <button className="phase-chip" type="button" aria-pressed={side === value} key={value}
        onClick={() => setParams(value === 'all' ? {} : { side: value }, { replace: true })}>{title}</button>)}</nav>
    <section className="phase-card">
      {isPending ? <p role="status">Loading friend balances…</p> : isError ? <p role="alert">Could not load friends. <button className="phase-chip" onClick={() => void refetch()}>Retry</button></p>
        : !people.length ? <p className="phase-muted">{side === 'all' ? 'Add a friend to start sharing expenses.' : 'No friends match this filter.'}</p>
        : <ul className="friend-balance-list">{people.map(row => <li key={row.id}>
          <button className="split-history-row split-person" type="button" onClick={() => setDetail(row.id)}>
            <span className="friend-person-icon" aria-hidden="true">{row.person.trim().split(/\s+/).slice(0, 2).map(word => word[0]?.toUpperCase()).join('') || <UserRound size={17} />}</span>
            <span className="phase-grow"><strong>{row.person}</strong><small>{row.pending ? row.pending + (row.pending === 1 ? ' pending transaction' : ' pending transactions') : 'Settled'}</small>
              <small>Receive {money(row.receivable)} · Pay {money(row.payable)}</small></span>
            <span className="phase-money">{money(row.outstanding)}<small>Net</small></span>
          </button>
        </li>)}</ul>}
    </section>
    {!masked && <details className="phase-card"><summary>Manage friends and historical links</summary>
      <form className="split-fields" onSubmit={event => {
        event.preventDefault();
        void action.run(async () => { await saveFriend(owner, edit || crypto.randomUUID(), name, true); setName(''); setEdit(''); }, 'Friend saved.');
      }}>
        <label>Friend<select className="phase-field" value={edit} onChange={event => {
          setEdit(event.target.value); setName(directory.find(row => row.id === event.target.value)?.name ?? '');
        }}><option value="">Add a friend</option>{directory.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}</select></label>
        <label>Name<input className="phase-field" maxLength={80} required value={name} onChange={event => setName(event.target.value)} /></label>
        <button className="phase-chip" disabled={action.busy}>{edit ? 'Save name' : 'Add friend'}</button>
      </form>
      {directory.length > 1 && <details className="split-fields"><summary>Merge duplicate friends</summary>
        <label>Keep<select className="phase-field" value={keep} onChange={event => { setKeep(event.target.value); setTransferConfirmed(false); }}>
          <option value="">Select a friend</option>{directory.filter(row => row.id !== duplicate).map(row => <option value={row.id} key={row.id}>{row.name}</option>)}</select></label>
        <label>Merge into the selected friend<select className="phase-field" value={duplicate} onChange={event => { setDuplicate(event.target.value); setTransferConfirmed(false); }}>
          <option value="">Select the duplicate</option>{directory.filter(row => row.id !== keep).map(row => <option value={row.id} key={row.id}>{row.name}</option>)}</select></label>
        {keep && duplicate && <label className="split-toggle"><input type="checkbox" checked={transferConfirmed}
          onChange={event => setTransferConfirmed(event.target.checked)} /> I confirm these are the same person. Move the duplicate’s full history.</label>}
        <button className="phase-chip" disabled={!transferConfirmed || action.busy} onClick={() => void action.run(async () => {
          await mergeFriends(owner, keep, duplicate); setKeep(''); setDuplicate(''); setTransferConfirmed(false);
        }, 'Friends merged.')}>Confirm merge</button>
      </details>}
      {!!data?.debts.length && !!directory.length && <details className="split-fields"><summary>Link older expenses and loans</summary>
        {data.debts.map(debt => <label key={debt.id}>{debt.borrower_name} · {readNote(data.debtRows.get(debt.id)?.[0]?.note).text || 'Historical balance'} · {money(Math.abs(debt.balance_remaining_cents))}
          <select className="phase-field" value={debt.friend_id ?? ''} disabled={action.busy}
            onChange={event => void action.run(() => linkLegacyDebt(owner, debt.id, event.target.value), 'Friend link updated.')}>
            <option value="">Unlinked</option>{directory.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select></label>)}
      </details>}
      {action.status && <p role="status">{action.status}</p>}
    </details>}
    {!masked && <div className="phase-actions"><button className="phase-chip ledger-accent-button"
      onClick={() => openAdvanced({ id: crypto.randomUUID(), type: 'expense', openSplit: true })}>New shared expense</button></div>}
    <LoansSection onOpen={id => setDetail(data?.debts.find(row => row.id === id)?.friend_id ?? 'legacy:' + id)} />
    {person && data && <FriendDetails key={person.id} owner={owner} person={person} ledger={data} masked={masked} onClose={() => setDetail('')} />}
  </div>;
}
