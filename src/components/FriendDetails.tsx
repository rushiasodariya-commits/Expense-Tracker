import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowDownLeft, ArrowUpRight, ArrowUpDown, ChevronDown, Search, X } from 'lucide-react';
import { useCategories } from '../lib/hooks/queries';
import { ledgerTimezone, readNote } from '../lib/ledger';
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

const historyDate = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: ledgerTimezone });

function historyTitle(title: string, type: string) {
  return type.startsWith('Repayment') && /^(Repayment|Settlement) (received|paid|made)$/i.test(title) ? type : title;
}

export default function FriendDetails({ owner, person, ledger, masked, onClose }: {
  owner: string; person: FriendLedger['balances'][number]; ledger: FriendLedger; masked: boolean; onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [oldest, setOldest] = useState(false);
  const [detail, setDetail] = useState<LogicalPosting>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [settle, setSettle] = useState<{ direction: Direction; legacy?: { id: string; outstanding: number } }>();
  const currency = useUIStore(state => state.currency);
  const categories = useCategories().data ?? [];
  const money = (cents: number) => masked ? '••••' : formatCurrency(cents, currency, true);
  const summary = [
    ['Originally owed to you', person.billedToReceive], ['Originally owed by you', person.billedToPay],
    ['Repayments received', person.received], ['Repayments made', person.paid],
  ] as const;
  const obligations = ledger.split.obligations.filter(row => row.friend === person.id);
  const debts = ledger.debts.filter(row => (row.friend_id ?? 'legacy:' + row.id) === person.id);
  const entries = new Map(ledger.activity.map(row => [row.id, row.entry]));
  const history = ledger.activity.filter(({ entry }) => [...entry.paid, ...entry.shares].some(row => row.person === person.id)).map(row => {
    const { entry } = row;
    const obligation = obligations.find(item => item.bill.id === row.id);
    const payment = entry.kind === 'settlement';
    const reversed = ledger.split.reversed.has(row.id) || !!entry.source && payment;
    const remaining = obligation ? obligation.amount - obligation.settled : 0;
    const direction = obligation?.direction ?? (payment ? settlementParty(entry).direction : 0);
    const type = payment ? direction > 0 ? 'Repayment received' : 'Repayment made' : entry.kind === 'bill' ? 'Shared expense' : 'Shared adjustment';
    return { id: row.id, date: row.occurred_at, title: historyTitle(entry.title, type), category: categories.find(item => item.id === entry.category)?.name,
      direction, remaining, type, amount: entry.amount, share: payment ? null : memberAmount(entry.shares, person.id),
      settled: obligation?.settled ?? null, status: reversed ? 'Reversed' : 'Settled',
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
      history.push({ id: row.id, title: historyTitle(text || type, type), category: row.category_name, direction, remaining, type,
        date: row.occurred_at, amount: row.amount_cents, share: split ? row.amount_cents : null, settled,
        status: 'Settled', notes: undefined,
        open: () => fields.split ? powerSync.getAll<HistoryRow>(postingSelect + ' WHERE t.user_id=? AND instr(t.note,?)>0', [owner, '[split:' + fields.split[0] + ']']) : Promise.resolve([row]) });
    }
  }
  const visible = history.filter(row => [row.title, row.category, row.notes, row.type].filter(Boolean).join(' ').toLowerCase().includes(query.trim().toLowerCase()) &&
    (filter === 'all' || (filter === 'open' ? row.remaining > 0 : filter === 'payments' ? row.type.startsWith('Repayment') :
      filter === 'loans' ? row.type.startsWith('Loan') : filter === 'receive' ? row.remaining > 0 && row.direction > 0 :
        filter === 'pay' ? row.remaining > 0 && row.direction < 0 : row.remaining === 0)))
    .sort((a, b) => (Date.parse(a.date) - Date.parse(b.date)) * (oldest ? 1 : -1));
  const pendingDebts = debts.filter(row => !row.settled_at && row.balance_remaining_cents);
  const directions = ([1, -1] as const).filter(direction => obligations.some(row => row.direction === direction && row.amount > row.settled));

  return <>
    <Dialog.Root open={!detail} onOpenChange={open => { if (!open && !detail) onClose(); }}>
      <Dialog.Portal><Dialog.Overlay className="phase-overlay" />
        <Dialog.Content className="phase-dialog split-friend-dialog" onEscapeKeyDown={event => {
          if (settle) { event.preventDefault(); setSettle(undefined); }
        }}>
          <div className="phase-header"><Dialog.Title className="phase-grow">{person.person}</Dialog.Title>
            <Dialog.Close className="phase-icon-button" aria-label="Close friend history"><X size={20} /></Dialog.Close></div>
          <Dialog.Description className="sr-only">Friend balances and transaction history</Dialog.Description>
          {settle ? <FriendSettlement key={settle.legacy?.id ?? settle.direction} owner={owner} friend={person.id} direction={settle.direction}
            legacy={settle.legacy} obligations={obligations.filter(row => row.amount > row.settled && row.direction === settle.direction)}
            onClose={saved => { setSettle(undefined); setNotice(saved ? 'Repayment recorded.' : ''); }} /> : <div className="friend-history">
          <dl className="friend-amounts">
            <div><dt>To receive</dt><dd className="phase-positive">{money(person.receivable)}</dd></div>
            <div><dt>To pay</dt><dd className="phase-negative">{money(person.payable)}</dd></div>
            <div><dt>Net balance</dt><dd>{money(person.outstanding)}</dd></div>
          </dl>
          <details className="friend-breakdown"><summary>Balance details <ChevronDown size={16} aria-hidden="true" /></summary>
            <dl className="split-summary">{summary.map(([label, amount]) => <div key={label}><dt>{label}</dt><dd>{money(amount)}</dd></div>)}</dl>
          </details>
          {!masked && !!(directions.length || pendingDebts.length) && <div className="friend-actions">
            {directions.map(direction => <button className="phase-chip" key={direction} type="button" onClick={() => setSettle({ direction })}>
              {direction > 0 ? <ArrowDownLeft className="phase-positive" size={16} /> : <ArrowUpRight className="phase-negative" size={16} />}
              {direction > 0 ? 'Receive repayment' : 'Make a repayment'}</button>)}
            {pendingDebts.map(row => <button className="phase-chip" key={row.id} type="button"
              onClick={() => setSettle({ direction: row.balance_remaining_cents > 0 ? 1 : -1, legacy: { id: row.id, outstanding: Math.abs(row.balance_remaining_cents) } })}>
              {row.balance_remaining_cents > 0 ? 'Receive' : 'Pay'} {money(Math.abs(row.balance_remaining_cents))} · {readNote(ledger.debtRows.get(row.id)?.[0]?.note).text || 'Balance'}
            </button>)}
          </div>}
          {notice && <p className="phase-positive" role="status">{notice}</p>}
          <div className="phase-between">
            <h3>History</h3>
            <button className="phase-link" type="button" onClick={() => setOldest(!oldest)}><ArrowUpDown size={14} />{oldest ? 'Oldest first' : 'Newest first'}</button>
          </div>
          <div className="friend-search">
            <label><Search size={17} aria-hidden="true" />
              <input type="search" className="phase-field" aria-label="Search friend history" placeholder="Search history" value={query} onChange={event => setQuery(event.target.value)} />
            </label>
            <select className="phase-field" aria-label="Filter friend history" value={filter} onChange={event => setFilter(event.target.value)}>
              <option value="all">All history</option><option value="open">Outstanding</option>
              <option value="receive">To receive</option><option value="pay">To pay</option>
              <option value="settled">Settled</option><option value="payments">Repayments</option><option value="loans">Loans</option>
            </select>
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
              <small>{[historyDate.format(new Date(row.date)), row.type === row.title ? null : row.type, row.category].filter(Boolean).join(' · ')}</small>
              {row.remaining ? <small>
                <span className={row.direction > 0 ? 'phase-positive' : 'phase-negative'}>
                  {row.direction > 0 ? 'Receive ' : 'Pay '}{money(row.remaining)}
                </span>{!!row.settled && ' · ' + money(row.settled) + ' settled'}
              </small> : <small>{row.status}{!!row.settled && ' · ' + money(row.settled)}</small>}
            </span>
            <span className="phase-money">{money(row.amount)}{row.share !== null && <small>Share {money(row.share)}</small>}</span>
          </button>)}
          </div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
    {detail && <TransactionDetail group={detail} onClose={() => setDetail(undefined)} onEdit={onClose} />}
  </>;
}
