import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronDown, ChevronRight, Plus, Search, UserRound, UserRoundPlus } from 'lucide-react';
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
import './friends.css';

const filters = [['all', 'All friends'], ['receivable', 'To receive'], ['payable', 'To pay'], ['settled', 'Settled']];

export default function Friends() {
  const [params, setParams] = useSearchParams();
  const side = params.get('side') || 'all';
  const owner = useOwnerStore(state => state.owner);
  const { data, isPending, isError, refetch } = useFriendLedger();
  const { currency, openAdvanced } = useUIStore();
  const { masked } = useOwnerPreferences();
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const manager = useRef<HTMLDetailsElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const [edit, setEdit] = useState('');
  const [keep, setKeep] = useState('');
  const [duplicate, setDuplicate] = useState('');
  const [transferConfirmed, setTransferConfirmed] = useState(false);
  const [detail, setDetail] = useState('');
  const action = usePlanningAction();
  const balances = data?.balances ?? [];
  const people = balances.filter(row => row.person.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()) &&
    (side === 'all' || (side === 'receivable' ? row.receivable > 0 : side === 'payable' ? row.payable > 0 : row.pending === 0)))
    .sort((a, b) => Number(!!b.pending) - Number(!!a.pending) || a.person.localeCompare(b.person));
  const person = balances.find(row => row.id === detail);
  const directory = data?.friends ?? [];
  const money = (cents: number) => masked ? '••••' : formatCurrency(cents, currency, true);
  const receive = balances.reduce((sum, row) => sum + row.receivable, 0);
  const pay = balances.reduce((sum, row) => sum + row.payable, 0);

  return <div className="phase-page friends-page">
    <header className="phase-header">
      <Link to="/" className="phase-icon-button" aria-label="Back to Home"><ArrowLeft size={21} /></Link>
      <h1 className="phase-grow">Friends</h1>
      {!masked && <>
        <button className="phase-icon-button" aria-label="Add a friend" onClick={() => {
          if (manager.current) manager.current.open = true;
          setEdit(''); setName('');
          nameField.current?.focus();
        }}><UserRoundPlus size={20} /></button>
        <button className="phase-chip friend-new" aria-label="New shared expense"
          onClick={() => openAdvanced({ id: crypto.randomUUID(), type: 'expense', openSplit: true })}><Plus size={17} />Split bill</button>
      </>}
    </header>
    <section aria-label="Friend balances" className="friend-directory">
      {data && <dl className="friend-amounts">
        <div><dt>To receive</dt><dd className="phase-positive">{money(receive)}</dd></div>
        <div><dt>To pay</dt><dd className="phase-negative">{money(pay)}</dd></div>
        <div><dt>Net balance</dt><dd>{money(receive - pay)}</dd></div>
      </dl>}
      <div className="friend-search">
        <label><Search size={17} aria-hidden="true" />
          <input type="search" className="phase-field" aria-label="Search friends" placeholder="Search friends" value={query}
            onChange={event => setQuery(event.target.value)} /></label>
        <select className="phase-field" value={side} aria-label="Friend balance filter"
          onChange={event => setParams(event.target.value === 'all' ? {} : { side: event.target.value }, { replace: true })}>
          {filters.map(([value, title]) => <option key={value} value={value}>{title}</option>)}
        </select>
      </div>
      {isPending ? <p role="status">Loading friend balances…</p> : isError ? <p role="alert">Could not load friends. <button className="phase-chip" onClick={() => void refetch()}>Retry</button></p>
        : !people.length ? <p className="phase-muted" role="status">{!balances.length ? 'Add a friend to start sharing expenses.' : 'No friends match this search or filter.'}</p>
        : <ul className="friend-balance-list">{people.map(row => <li key={row.id}>
          <button className="split-history-row split-person" type="button" onClick={() => setDetail(row.id)}>
            <span className="friend-person-icon" aria-hidden="true">{row.person.trim().split(/\s+/).slice(0, 2).map(word => word[0]?.toUpperCase()).join('') || <UserRound size={17} />}</span>
            <span className="phase-grow"><strong>{row.person}</strong>
              <small>{row.pending ? row.pending + (row.pending === 1 ? ' open item' : ' open items') : 'Settled'}</small>
            </span>
            {!!row.pending && <span className="phase-money friend-direction">
              {!!row.receivable && <span className="phase-positive">Receive {money(row.receivable)}</span>}
              {!!row.payable && <span className="phase-negative">Pay {money(row.payable)}</span>}
            </span>}
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </li>)}</ul>}
    </section>
    <aside className="friend-tools">
    {!masked && <details ref={manager}><summary>Manage friends and historical links <ChevronDown size={16} aria-hidden="true" /></summary>
      <form className="split-fields" onSubmit={event => {
        event.preventDefault();
        void action.run(async () => { await saveFriend(owner, edit || crypto.randomUUID(), name, true); setName(''); setEdit(''); }, 'Friend saved.');
      }}>
        <label>Friend<select className="phase-field" value={edit} onChange={event => {
          setEdit(event.target.value); setName(directory.find(row => row.id === event.target.value)?.name ?? '');
        }}><option value="">Add a friend</option>{directory.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}</select></label>
        <label>Name<input ref={nameField} className="phase-field" maxLength={80} required value={name} onChange={event => setName(event.target.value)} /></label>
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
    <LoansSection onOpen={id => setDetail(data?.debts.find(row => row.id === id)?.friend_id ?? 'legacy:' + id)} />
    </aside>
    {person && data && <FriendDetails key={person.id} owner={owner} person={person} ledger={data} masked={masked} onClose={() => setDetail('')} />}
  </div>;
}
