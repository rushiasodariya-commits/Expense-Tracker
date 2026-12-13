import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ChevronRight, Search, StickyNote, UserPlus } from 'lucide-react';
import { EntryDialog } from './EntryDialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { powerSync } from '../lib/powersync/db';
import { formatCurrency } from '../lib/utils';
import { memberAmount, ownerNet, SELF, type SharedEntry } from '../lib/sharedMath';
import { saveFriend, sharedActivity, type Friend } from '../lib/planning/store';
import { splitEntry, type SplitDraft } from '../lib/planning/splitDraft';

const normalized = (name: string) => name.trim().replace(/\s+/g, ' ').normalize('NFKC').toLowerCase();

export default function SplitFields({ owner, amount, currency, draft, change }: {
  owner: string; amount: number | null; currency: string; draft: SplitDraft; change: (draft: SplitDraft) => void;
}) {
  const [picking, setPicking] = useState(false);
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
  const query = normalized(search);
  const visible = friends.filter(friend => normalized(friend.name).includes(query));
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
  const money = (cents: number) => formatCurrency(cents, currency, true);
  const receive = positions.reduce((sum, row) => sum + Math.max(0, row.amount), 0);
  const pay = positions.reduce((sum, row) => sum + Math.max(0, -row.amount), 0);
  const count = selected.size - 1;

  return <section className="entry-sharing" aria-label="Shared expense">
    <Dialog.Root open={picking} onOpenChange={next => { if (!adding) { setPicking(next); setSearch(''); setError(''); } }}>
      <Dialog.Trigger asChild>
        <button type="button" className="entry-choice entry-people">
          <UserPlus size={19} aria-hidden />
          <span>{count ? 'Change participants' : 'Choose friends'}</span>
          {count > 0 && <small>{count + 1} people</small>}
          <ChevronRight size={17} aria-hidden />
        </button>
      </Dialog.Trigger>
      {picking && <EntryDialog picker title="Choose friends" description="Select everyone sharing this expense. Your share is included automatically.">
        <label className="entry-search">
          <Search size={18} aria-hidden />
          <input type="search" aria-label="Search friends" placeholder="Search or add a friend" autoComplete="off"
            value={search} onChange={event => { setSearch(event.target.value); setError(''); }} maxLength={80} />
        </label>
        <div className="entry-scroll" key={query}>
          {directory.isPending && <p role="status" className="phase-muted">Loading friends…</p>}
          {directory.isError && <p role="alert">Could not load friends. <button type="button" className="phase-link" onClick={() => void directory.refetch()}>Retry</button></p>}
          {directory.isSuccess && !friends.length && !query && <p className="phase-muted">Type a name above to add your first friend.</p>}
          {directory.isSuccess && query && !friends.some(row => normalized(row.name) === query) &&
            <button className="entry-choice entry-people" type="button" disabled={adding} onClick={() => void add()}>
              <UserPlus size={19} aria-hidden /><span>Add {search.trim()}</span>
            </button>}
          {error && <p className="phase-negative" role="alert">{error}</p>}
          {!!visible.length && <div role="group" aria-label="Friends on this expense">
            <p className="entry-caption">{query ? 'Matches' : 'Friends · recently used first'}</p>
            {visible.map(friend => <label className="entry-choice" key={friend.id}>
              <span className="entry-initial" aria-hidden>{Array.from(friend.name)[0]?.toLocaleUpperCase()}</span>
              <span>{friend.name}</span>
              <input type="checkbox" checked={selected.has(friend.id)} disabled={adding} onChange={() => toggle(friend.id)} />
            </label>)}
          </div>}
        </div>
        <div className="entry-actions">
          <Dialog.Close type="button" className="phase-save" disabled={adding}>
            Done{count > 0 && <span aria-live="polite"> · {count} selected</span>}
          </Dialog.Close>
        </div>
      </EntryDialog>}
    </Dialog.Root>

    {count > 0 && <>
      <div className="entry-split-options">
        <label>Originally paid by<select value={draft.payer} onChange={event => change({ ...draft, payer: event.target.value })}>
          {!draft.payer && <option value="">Original multiple payers</option>}
          {draft.people.map(row => <option value={row.person} key={row.person}>{row.person === SELF ? 'I paid' : names.get(row.person) ?? 'Friend'}</option>)}
        </select></label>
        <label>Split method<select value={draft.mode} onChange={event => change({ ...draft, mode: event.target.value as SplitDraft['mode'],
          people: preview ? draft.people.map(row => ({ ...row, value: (memberAmount(preview!.shares, row.person) / 100).toFixed(2) })) : draft.people })}>
          <option value="equal">Equally</option><option value="exact">Custom amounts</option>
        </select></label>
      </div>
      {draft.people.map(row => <label className="entry-share" key={row.person}>
        <span>{row.person === SELF ? 'My share' : names.get(row.person) ?? 'Friend'}</span>
        {draft.mode === 'exact' ? <input inputMode="decimal" value={row.value}
          onChange={event => change({ ...draft, people: draft.people.map(part => part.person === row.person ? { ...part, value: event.target.value } : part) })} />
          : <span className="phase-money">{preview ? money(memberAmount(preview.shares, row.person)) : '—'}</span>}
      </label>)}
      {validation && <p className="phase-negative" role="status">{validation}</p>}
      {preview && <dl className="split-summary entry-totals" aria-live="polite">
        <div><dt>Total expense</dt><dd>{money(preview.amount)}</dd></div>
        <div><dt>Paid by me</dt><dd>{money(memberAmount(preview.paid, SELF))}</dd></div>
        <div><dt>My personal expense</dt><dd>{money(memberAmount(preview.shares, SELF))}</dd></div>
        {(receive > 0 || !pay) && <div className={receive ? 'phase-positive' : ''}><dt>Money to receive</dt><dd>{money(receive)}</dd></div>}
        {(pay > 0 || !receive) && <div className={pay ? 'phase-negative' : ''}><dt>Money to pay</dt><dd>{money(pay)}</dd></div>}
      </dl>}
      <label className="entry-row"><StickyNote size={18} aria-hidden />Split notes
        <textarea placeholder="Optional" rows={1} value={draft.notes} maxLength={500}
          onChange={event => change({ ...draft, notes: event.target.value })} />
      </label>
    </>}
  </section>;
}
