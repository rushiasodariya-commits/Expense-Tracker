import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { powerSync } from '../lib/powersync/db';
import { formatCurrency } from '../lib/utils';
import { memberAmount, ownerNet, SELF, type SharedEntry } from '../lib/sharedMath';
import { saveFriend, sharedActivity, type Friend } from '../lib/planning/store';
import { splitEntry, type SplitDraft } from '../lib/planning/splitDraft';

export default function SplitFields({ owner, amount, currency, draft, change }: {
  owner: string; amount: number | null; currency: string; draft: SplitDraft; change: (draft: SplitDraft) => void;
}) {
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const client = useQueryClient();
  const directory = useQuery({
    queryKey: ['planning', 'split-friends', owner], enabled: !!owner,
    queryFn: () => powerSync.readTransaction(async tx => {
      const friends = await tx.getAll<Friend>('SELECT id,name FROM friends WHERE user_id=? ORDER BY name,id', [owner]);
      const recent = new Map<string, number>();
      for (const row of await sharedActivity(tx, owner)) for (const part of [...row.entry.paid, ...row.entry.shares]) {
        recent.set(part.person, Math.max(recent.get(part.person) ?? 0, Date.parse(row.occurred_at)));
      }
      return friends.sort((a, b) => (recent.get(b.id) ?? 0) - (recent.get(a.id) ?? 0));
    }),
  });
  const friends = directory.data ?? [];
  const names = new Map([[SELF, 'Me'], ...friends.map(friend => [friend.id, friend.name] as const)]);
  const selected = new Set(draft.people.map(row => row.person));
  const visible = friends.filter(friend => selected.has(friend.id) || friend.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const toggle = (id: string) => {
    if (selected.has(id)) {
      change({ ...draft, payer: draft.payer === id ? SELF : draft.payer, people: draft.people.filter(row => row.person !== id) });
    } else change({ ...draft, people: [...draft.people, { person: id, value: '0.00' }] });
  };
  async function add() {
    if (adding) return;
    setAdding(true); setError('');
    try {
      const friend = await saveFriend(owner, crypto.randomUUID(), search, true);
      client.setQueryData<Friend[]>(['planning', 'split-friends', owner], rows =>
        [friend, ...(rows ?? []).filter(row => row.id !== friend.id)]);
      if (!selected.has(friend.id)) toggle(friend.id);
      setSearch('');
      void client.invalidateQueries({ queryKey: ['planning'] });
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not add the friend.'); }
    finally { setAdding(false); }
  }
  let preview: SharedEntry | undefined;
  let validation = '';
  if (amount && draft.people.length > 1) {
    try { preview = splitEntry(amount, draft, 'Preview', '', ''); }
    catch (err) { validation = err instanceof Error ? err.message : 'Check the shares.'; }
  }
  const positions = preview ? ownerNet(preview) : [];
  const money = (cents: number) => formatCurrency(cents, currency);
  return <div className="split-fields">
    <label>Search friends<input className="p-input" type="search" value={search} onChange={event => setSearch(event.target.value)} maxLength={80} /></label>
    {directory.isPending && <p role="status" className="phase-muted">Loading friends…</p>}
    {directory.isError && <p role="alert">Could not load friends. <button type="button" className="phase-chip" onClick={() => void directory.refetch()}>Retry</button></p>}
    {!directory.isPending && !visible.length && <p className="phase-muted">{search ? 'No matching friends.' : 'Add a friend to split this expense.'}</p>}
    {!!visible.length && <div className="split-picker" role="group" aria-label="Friends on this expense">
      {visible.map(friend => <label key={friend.id}><input type="checkbox" checked={selected.has(friend.id)} onChange={() => toggle(friend.id)} />{friend.name}</label>)}
    </div>}
    {!!search.trim() && !friends.some(row => row.name.trim().toLowerCase() === search.trim().toLowerCase()) &&
      <button className="phase-chip" type="button" disabled={adding || directory.isPending} onClick={() => void add()}>Add {search.trim()}</button>}
    {error && <p className="phase-negative" role="alert">{error}</p>}
    <label>Originally paid by<select className="p-input" value={draft.payer} onChange={event => change({ ...draft, payer: event.target.value })}>
      {!draft.payer && <option value="">Original multiple payers</option>}
      {draft.people.map(row => <option value={row.person} key={row.person}>{row.person === SELF ? 'I paid' : names.get(row.person) ?? 'Friend'}</option>)}
    </select></label>
    <label>Split method<select className="p-input" value={draft.mode} onChange={event => change({ ...draft, mode: event.target.value as SplitDraft['mode'],
      people: preview ? draft.people.map(row => ({ ...row, value: (memberAmount(preview!.shares, row.person) / 100).toFixed(2) })) : draft.people })}>
      <option value="equal">Equally</option><option value="exact">Custom amounts</option>
    </select></label>
    {draft.people.map(row => <label className="split-share" key={row.person}><span>{row.person === SELF ? 'My share' : names.get(row.person) ?? 'Friend'}</span>
      {draft.mode === 'exact' ? <input inputMode="decimal" className="p-input" value={row.value}
        onChange={event => change({ ...draft, people: draft.people.map(part => part.person === row.person ? { ...part, value: event.target.value } : part) })} />
        : <span className="phase-money">{preview ? money(memberAmount(preview.shares, row.person)) : '—'}</span>}</label>)}
    <label>Split notes (optional)<textarea className="p-input" value={draft.notes} maxLength={500}
      onChange={event => change({ ...draft, notes: event.target.value })} /></label>
    {validation && <p className="phase-negative" role="status">{validation}</p>}
    {preview && <dl className="split-summary">
      <div><dt>Total expense</dt><dd>{money(preview.amount)}</dd></div>
      <div><dt>Paid by me</dt><dd>{money(memberAmount(preview.paid, SELF))}</dd></div>
      <div><dt>My personal expense</dt><dd>{money(memberAmount(preview.shares, SELF))}</dd></div>
      <div><dt>Money to receive</dt><dd>{money(positions.reduce((sum, row) => sum + Math.max(0, row.amount), 0))}</dd></div>
      <div><dt>Money to pay</dt><dd>{money(positions.reduce((sum, row) => sum + Math.max(0, -row.amount), 0))}</dd></div>
    </dl>}
  </div>;
}
