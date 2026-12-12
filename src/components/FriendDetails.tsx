import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useCategories } from '../lib/hooks/queries';
import { localDate, readNote } from '../lib/ledger';
import { powerSync } from '../lib/powersync/db';
import { activityPostings, settlementParty } from '../lib/planning/splits';
import type { FriendLedger } from '../lib/planning/store';
import { memberAmount } from '../lib/sharedMath';
import type { Direction } from '../lib/splitObligations';
import { formatCurrency } from '../lib/utils';
import { groupPostings, postingSelect, type HistoryRow, type LogicalPosting } from '../lib/transactions';
import { useUIStore } from '../stores/useUIStore';
import FriendSettlement from './FriendSettlement';
import TransactionDetail from './TransactionDetail';

export default function FriendDetails({ owner, person, ledger, masked, onClose }: {
  owner: string; person: FriendLedger['balances'][number]; ledger: FriendLedger; masked: boolean; onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [oldest, setOldest] = useState(false);
  const [detail, setDetail] = useState<LogicalPosting>();
  const [error, setError] = useState('');
  const [settle, setSettle] = useState<{ direction: Direction; legacy?: { id: string; outstanding: number } }>();
  const currency = useUIStore(state => state.currency);
  const categories = useCategories().data ?? [];
  const money = (cents: number) => masked ? '••••' : formatCurrency(cents, currency, true);
  const summary = [
    ['Total owed to me', person.billedToReceive], ['Total I owe', person.billedToPay],
    ['Repayments received', person.received], ['Repayments made', person.paid],
    ['Remaining to receive', person.receivable], ['Remaining to pay', person.payable], ['Net outstanding', person.outstanding],
  ] as const;
  const obligations = ledger.split.obligations.filter(row => row.friend === person.id);
  const debts = ledger.debts.filter(row => (row.friend_id ?? 'legacy:' + row.id) === person.id);
  const entries = new Map(ledger.activity.map(row => [row.id, row.entry]));
  const status = (remaining: number, settled: number, direction: number) => remaining === 0 ? 'Settled' :
    settled > 0 ? 'Partially Settled' : direction > 0 ? 'To Receive' : 'To Pay';
  const history = ledger.activity.filter(({ entry }) => [...entry.paid, ...entry.shares].some(row => row.person === person.id)).map(row => {
    const { entry } = row;
    const obligation = obligations.find(item => item.bill.id === row.id);
    const payment = entry.kind === 'settlement';
    const reversed = ledger.split.reversed.has(row.id) || !!entry.source && payment;
    const remaining = obligation ? obligation.amount - obligation.settled : 0;
    const direction = obligation?.direction ?? (payment ? settlementParty(entry).direction : 0);
    const type = payment ? direction > 0 ? 'Repayment received' : 'Repayment made' : entry.kind === 'bill' ? 'Shared expense' : 'Shared adjustment';
    return { id: row.id, date: row.occurred_at, title: entry.title, category: categories.find(item => item.id === entry.category)?.name,
      direction, remaining, type, amount: entry.amount, share: payment ? null : memberAmount(entry.shares, person.id),
      settled: obligation?.settled ?? null, status: reversed ? 'Reversed' : status(remaining, obligation?.settled ?? 0, direction),
      notes: entry.notes, open: () => powerSync.readTransaction(tx => activityPostings(tx, owner, row.id)) };
  });
  for (const debt of debts) {
    for (const row of ledger.debtRows.get(debt.id) ?? []) {
      const { text, fields } = readNote(row.note);
      const source = fields['friend-paid'] || fields.split || row.debt_source === row.id;
      const direction = fields['friend-paid'] || debt.balance_remaining_cents < 0 || debt.original_amount_cents < 0 || source && row.type === 'income' ? -1 : 1;
      const split = !!(fields.split || fields['friend-paid']);
      const remaining = source ? debt.settled_at ? 0 : Math.abs(debt.balance_remaining_cents) : 0;
      const settled = source ? Math.abs(debt.original_amount_cents) - remaining : null;
      const type = !source ? (row.type === 'income' ? 'Repayment received' : 'Repayment made') :
        split ? 'Historical shared expense' : row.type === 'income' ? 'Loan received' : 'Loan given';
      history.push({ id: row.id, title: text || type, category: row.category_name, direction, remaining, type,
        date: row.occurred_at, amount: row.amount_cents, share: split ? row.amount_cents : null, settled,
        status: status(remaining, settled ?? 0, direction), notes: undefined,
        open: () => fields.split ? powerSync.getAll<HistoryRow>(postingSelect + ' WHERE t.user_id=? AND instr(t.note,?)>0', [owner, '[split:' + fields.split[0] + ']']) : Promise.resolve([row]) });
    }
  }
  const visible = history.filter(row => [row.title, row.category, row.notes, row.type].filter(Boolean).join(' ').toLowerCase().includes(query.trim().toLowerCase()) &&
    (filter === 'all' || (filter === 'open' ? row.remaining > 0 : filter === 'payments' ? row.type.startsWith('Repayment') : row.remaining === 0)))
    .sort((a, b) => (Date.parse(a.date) - Date.parse(b.date)) * (oldest ? 1 : -1));

  return <>
    <Dialog.Root open={!detail} onOpenChange={open => { if (!open && !detail) onClose(); }}>
      <Dialog.Portal><Dialog.Overlay className="phase-overlay" />
        <Dialog.Content className="phase-dialog split-friend-dialog">
          <div className="phase-header"><Dialog.Title className="phase-grow">{person.person}</Dialog.Title>
            <Dialog.Close className="phase-icon-button" aria-label="Close friend history"><X size={20} /></Dialog.Close></div>
          <Dialog.Description className="phase-muted">Friend balances and transaction history</Dialog.Description>
          <dl className="split-summary">{summary.map(([label, amount]) => <div key={label}><dt>{label}</dt><dd>{money(amount)}</dd></div>)}</dl>
          {!masked && <div className="phase-actions">
            {([1, -1] as const).filter(direction => obligations.some(row => row.direction === direction && row.amount > row.settled))
              .map(direction => <button className="phase-chip ledger-accent-button" key={direction} type="button"
                onClick={() => setSettle({ direction })}>{direction > 0 ? 'Receive repayment' : 'Make a repayment'}</button>)}
            {debts.filter(row => !row.settled_at && row.balance_remaining_cents).map(row => <button className="phase-chip" key={row.id} type="button"
              onClick={() => setSettle({ direction: row.balance_remaining_cents > 0 ? 1 : -1, legacy: { id: row.id, outstanding: Math.abs(row.balance_remaining_cents) } })}>
              {row.balance_remaining_cents > 0 ? 'Receive' : 'Pay'} {money(Math.abs(row.balance_remaining_cents))} · {readNote(ledger.debtRows.get(row.id)?.[0]?.note).text || 'Balance'}
            </button>)}
          </div>}
          {settle && <FriendSettlement key={settle.legacy?.id ?? settle.direction} owner={owner} friend={person.id} direction={settle.direction}
            legacy={settle.legacy} obligations={obligations.filter(row => row.amount > row.settled && row.direction === settle.direction)} onClose={() => setSettle(undefined)} />}
          <h3>History</h3>
          <div className="split-history-controls">
            <input type="search" className="phase-field" aria-label="Search friend history" placeholder="Search history" value={query} onChange={event => setQuery(event.target.value)} />
            <select className="phase-field" aria-label="Filter friend history" value={filter} onChange={event => setFilter(event.target.value)}>
              <option value="all">All history</option><option value="open">Outstanding</option><option value="settled">Settled</option><option value="payments">Repayments</option>
            </select>
            <button className="phase-chip" type="button" onClick={() => setOldest(!oldest)}>{oldest ? 'Oldest first' : 'Newest first'}</button>
          </div>
          {error && <p className="phase-negative" role="alert">{error}</p>}
          {!visible.length && <p className="phase-muted">No matching transactions.</p>}
          {visible.map(row => <button className="split-history-row" key={row.id} type="button" onClick={async () => {
            setError('');
            try {
              const group = groupPostings(await row.open(), entries)[0];
              if (!group) throw new Error();
              setDetail(group);
            } catch { setError('This transaction is not available on this device yet.'); }
          }}>
            <span><strong>{row.title}</strong>
              <small>{[localDate(new Date(row.date)), row.type, row.category].filter(Boolean).join(' · ')}</small>
              {row.direction !== 0 && <small>{row.direction > 0 ? 'To receive' : 'To pay'} · {row.status}</small>}
              {row.settled !== null && <small>{money(row.settled)} settled · {money(row.remaining)} outstanding</small>}
            </span>
            <span className="phase-money">{money(row.amount)}{row.share !== null && <small>Share {money(row.share)}</small>}</span>
          </button>)}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
    {detail && <TransactionDetail group={detail} onClose={() => setDetail(undefined)} onEdit={onClose} />}
  </>;
}
