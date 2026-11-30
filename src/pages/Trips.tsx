import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { assignBillEvent, eventCandidates, eventDetail, eventPeople, linkExistingExpense, ownerRows, saveEvent, setArchived, sharedActivity, type Event, type Friend } from '../lib/planning/store';
import { SharedBillForm, SharedDetails } from '../components/FriendWorkspace';
import { shareSummary, usePlanningAction } from '../lib/planning/usePlanningAction';
import { powerSync } from '../lib/powersync/db';
import { useCategories } from '../lib/hooks/queries';
import { localDate, parseMinorUnits } from '../lib/ledger';
import { useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { useUIStore } from '../stores/useUIStore';
import { formatCurrency } from '../lib/utils';
import { SELF } from '../lib/sharedMath';
import { downloadFile } from '../lib/privateFiles';

const list = (value: string) => JSON.parse(value) as string[];
const initial = () => ({ id: String(crypto.randomUUID()), name: '', start: localDate(), end: localDate(), budget: '', participants: [] as string[], categories: [] as string[], tags: '' });

export default function Trips() {
  const owner = useOwnerStore(state => state.owner);
  const { masked } = useOwnerPreferences();
  const currency = useUIStore(state => state.currency);
  const action = usePlanningAction();
  const [form, setForm] = useState<ReturnType<typeof initial>>();
  const [selected, setSelected] = useState('');
  const [posting, setPosting] = useState('');
  const [sharedPosting, setSharedPosting] = useState('');
  const [bill, setBill] = useState(false);
  const [preview, setPreview] = useState(false);
  const { data: friends = [] } = useQuery({ queryKey: ['planning','contacts',owner], queryFn: () => ownerRows<Friend>('friends', owner) });
  const events = useQuery({ queryKey: ['planning','events',owner], queryFn: () => ownerRows<Event>('events', owner) });
  const { data: categories = [] } = useCategories();
  const details = useQuery({ queryKey: ['planning','event-detail',owner,selected], queryFn: () => eventDetail(owner, selected), enabled: !!selected });
  const candidates = useQuery({ queryKey: ['planning','event-candidates',owner], queryFn: () => eventCandidates(owner), enabled: !!selected });
  const sharedCandidates = useQuery({ queryKey: ['planning','shared-candidates',owner], queryFn: () => sharedActivity(powerSync, owner), enabled: !!selected });
  const current = events.data?.find(row => row.id === selected);
  const names = new Map([[SELF,'Me'], ...friends.map(row => [row.id,row.name] as const)]);
  const money = (amount: number) => formatCurrency(amount, currency, true);
  const total = details.data?.totals;
  const summary = current && total && !masked ? [
    current.name, current.start_day + ' to ' + current.end_day,
    'Group total ' + money(total.total), 'My share ' + money(total.personal), 'I paid ' + money(total.paid),
    ...(details.data?.members ?? []).map(row => (names.get(row.person) ?? 'Friend') + ': paid ' + money(row.paid) + ', share ' + money(row.share) + ', net ' + money(row.net)),
  ].join('\n') : '';
  const switchEvent = (id: string) => { setSelected(id); setPosting(''); setSharedPosting(''); setPreview(false); setBill(false); };
  return <div className="phase-page">
    <header className="phase-between"><h1>Trips and events</h1><Link className="phase-link" to="/accounts">Accounts</Link></header>
    <div className="phase-actions"><button className="phase-chip" disabled={masked} onClick={() => setForm(initial())}>New event</button>
      <Link className="phase-chip" to="/friends">Manage friends</Link></div>
    {form && !masked && <form className="phase-card" onSubmit={e => {
      e.preventDefault();
      void action.run(async () => {
        const budget = form.budget.trim() ? parseMinorUnits(form.budget) : null;
        if (form.budget.trim() && budget === null) throw new Error('Enter a positive budget.');
        await saveEvent(owner, form.id, { name: form.name, start_day: form.start, end_day: form.end, budget_cents: budget,
          participants: JSON.stringify(form.participants), categories: JSON.stringify(form.categories),
          tags: JSON.stringify([...new Set(form.tags.split(',').map(value => value.trim()).filter(Boolean))]) });
        switchEvent(form.id); setForm(undefined);
      }, 'Event saved.');
    }}>
      <div className="phase-form-grid">
        <label>Event name<input className="phase-field" required maxLength={100} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
        <label>Group budget<input className="phase-field" inputMode="decimal" value={form.budget} onChange={e => setForm({ ...form, budget: e.target.value })} /></label>
        <label>Starts<input className="phase-field" required type="date" value={form.start} onChange={e => setForm({ ...form, start: e.target.value })} /></label>
        <label>Ends<input className="phase-field" required type="date" value={form.end} onChange={e => setForm({ ...form, end: e.target.value })} /></label>
        <label className="phase-full-width">Tags separated by commas<input className="phase-field" maxLength={180} value={form.tags} onChange={e => setForm({ ...form, tags: e.target.value })} /></label>
      </div>
      <fieldset className="phase-section"><legend>Participants</legend>{friends.map(row => <label className="block" key={row.id}>
        <input type="checkbox" checked={form.participants.includes(row.id)} onChange={e => setForm({ ...form, participants: e.target.checked ? [...form.participants,row.id] : form.participants.filter(id => id !== row.id) })} /> {row.name}
      </label>)}</fieldset>
      <fieldset className="phase-section"><legend>Categories</legend>{categories.map(row => <label className="block" key={row.id}>
        <input type="checkbox" checked={form.categories.includes(row.id)} onChange={e => setForm({ ...form, categories: e.target.checked ? [...form.categories,row.id] : form.categories.filter(id => id !== row.id) })} /> {row.name}
      </label>)}</fieldset>
      <div className="phase-actions"><button type="button" className="phase-chip" onClick={() => setForm(undefined)}>Cancel</button><button className="phase-chip" disabled={action.busy}>Save event</button></div>
    </form>}
    <div className="phase-card">
      <h2>Events</h2>
      {events.isError ? <p role="alert">Events could not be loaded.</p> : !events.data?.length && <p className="phase-muted">No events yet.</p>}
      {events.data?.map(row => <button key={row.id} className="phase-chip mr-2 mt-2" aria-pressed={selected === row.id} onClick={() => switchEvent(row.id)}>
        {row.name}{row.archived ? ' · Archived' : ''}</button>)}
    </div>
    {current && <div className="phase-card">
      <h2>{current.name}</h2>
      <p className="phase-muted">{current.start_day} to {current.end_day}{current.archived ? ' · Archived' : ''}</p>
      <p className="phase-muted">{eventPeople(current).map(id => names.get(id)).filter(Boolean).join(', ')}</p>
      <p className="phase-muted">{[...list(current.tags), ...list(current.categories).map(id => categories.find(row => row.id === id)?.name)].filter(Boolean).join(' · ')}</p>
      {total && <>
        <dl className="phase-section">
          {[['Group bill total',total.total],['My personal share',total.personal],['I paid for bills',total.paid], ...(current.budget_cents ? [['Group budget remaining',current.budget_cents - total.total]] : [])].map(([label,value]) =>
            <div className="phase-between phase-list-line" key={label}><dt>{label}</dt><dd>{money(Number(value))}</dd></div>)}
        </dl>
        <h2 className="mt-3">Member balances</h2>
        <p className="phase-muted">Positive net means the member paid more than their share. Member totals cover itemized bills and settlements.</p>
        {details.data?.members.map(row => <div className="phase-list-line" key={row.person}><strong>{names.get(row.person) ?? 'Friend'}</strong>
          <p className="phase-muted">Paid {money(row.paid)} · Share {money(row.share)} · Settlements sent less received {money(row.settled)} · Net {money(row.net)}</p></div>)}
      </>}
      {details.data?.activity.map(row => <details className="phase-list-line" key={row.id}>
        <summary>{row.entry.title} · {row.entry.kind} · {money(row.entry.amount)}</summary><SharedDetails entry={row.entry} names={names} currency={currency} />
        {row.entry.kind === 'bill' && !current.archived && !masked && <button className="phase-chip" disabled={action.busy} onClick={() => void action.run(
          () => assignBillEvent(owner, row.id, null), 'Shared bill removed from this event.')}>Unlink shared bill</button>}
      </details>)}
      {details.data?.legacy.map(row => <div className="phase-between phase-list-line" key={row.id}>
        <div>{row.title}<p className="phase-muted">Linked expense · Personal {money(row.personal)}</p></div>
        {!current.archived && <button className="phase-chip" disabled={action.busy} onClick={() => void action.run(
          () => powerSync.execute('DELETE FROM event_links WHERE id=? AND event_id=? AND user_id=?', [row.id,current.id,owner]), 'Expense removed from this event.')}>Unlink</button>}
      </div>)}
      <div className="phase-actions">
        <button className="phase-chip" disabled={masked || action.busy} onClick={() => setForm({ id: current.id, name: current.name, start: current.start_day, end: current.end_day,
          budget: current.budget_cents ? (current.budget_cents / 100).toFixed(2) : '', participants: eventPeople(current), categories: list(current.categories), tags: list(current.tags).join(', ') })}>Edit event</button>
        <button className="phase-chip" disabled={action.busy} onClick={() => void action.run(() => setArchived(owner, 'events', current.id, !current.archived),
          current.archived ? 'Event reopened.' : 'Event archived.')}>{current.archived ? 'Reopen event' : 'Archive event'}</button>
        {!current.archived && <button className="phase-chip" disabled={masked} onClick={() => setBill(!bill)}>Add shared bill</button>}
        {!!summary && <button className="phase-chip" onClick={() => setPreview(!preview)}>Review event summary</button>}
      </div>
      {!current.archived && !masked && <form className="phase-actions" onSubmit={e => {
        e.preventDefault();
        void action.run(async () => { await linkExistingExpense(owner,current.id,posting); setPosting(''); },'Expense linked.');
      }}>
        <label className="w-full">Existing expense<select className="phase-field" value={posting} onChange={e => setPosting(e.target.value)}>
          <option value="">Choose an expense to link</option>{candidates.data?.filter(row => !details.data?.legacy.some(link => link.transaction_id === row.representative.id)).map(row =>
            <option key={row.id} value={row.representative.id}>{row.title} · {money(row.amount)} · {localDate(new Date(row.representative.occurred_at))}</option>)}</select></label>
        <button className="phase-chip" disabled={!posting || action.busy}>Link existing expense</button>
      </form>}
      {!current.archived && !masked && sharedCandidates.data?.some(row => row.entry.kind === 'bill' && !row.entry.event) && <form className="phase-actions" onSubmit={e => {
        e.preventDefault();
        void action.run(async () => { await assignBillEvent(owner, sharedPosting, current.id); setSharedPosting(''); }, 'Shared bill linked.');
      }}>
        <label className="w-full">Existing shared bill<select className="phase-field" value={sharedPosting} onChange={e => setSharedPosting(e.target.value)}>
          <option value="">Choose a shared bill to link</option>{sharedCandidates.data.filter(row => row.entry.kind === 'bill' && !row.entry.event).map(row =>
            <option key={row.id} value={row.id}>{row.entry.title} · {money(row.entry.amount)}</option>)}</select></label>
        <button className="phase-chip" disabled={!sharedPosting || action.busy}>Link shared bill</button>
      </form>}
      {preview && summary && <div className="phase-list-line"><pre className="whitespace-pre-wrap text-xs">{summary}</pre>
        <div className="phase-actions"><button className="phase-chip" onClick={() => downloadFile('event-summary.txt',summary,'text/plain')}>Download summary</button>
          <button className="phase-chip" onClick={() => void action.run(() => shareSummary(summary),'Share action completed.')}>Share or copy summary</button></div>
      </div>}
      {details.isError && <p role="alert">Event details could not be loaded.</p>}
    </div>}
    {current && bill && !current.archived && !masked && <SharedBillForm owner={owner} friends={friends} events={events.data ?? []} fixedEvent={current.id} close={() => setBill(false)} />}
    {action.status && <p role="status" className="phase-card">{action.status}</p>}
  </div>;
}
