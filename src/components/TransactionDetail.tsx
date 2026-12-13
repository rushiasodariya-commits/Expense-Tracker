import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { formatCurrency } from '../lib/utils';
import { localDate, parseMinorUnits, readNote } from '../lib/ledger';
import { postingTitle, isRefundablePosting, moveToTrash, recordRefund, refreshLedger, type LogicalPosting } from '../lib/transactions';
import { useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { useUIStore } from '../stores/useUIStore';
import { Link } from 'react-router-dom';
import ReceiptAttachments from './ReceiptAttachments';
import { statementImportEnabled } from '../lib/statements/availability';
import { useFriendLedger } from '../lib/hooks/useLedger';
import { deleteSplit, removeAllocatedSettlement, upgradeLegacySplit } from '../lib/planning/splits';
import { reverseSettlement, refundShared } from '../lib/planning/store';
import { memberAmount, SELF } from '../lib/sharedMath';
import './split-expenses.css';

export default function TransactionDetail({ group, onClose, onEdit }: { group: LogicalPosting; onClose: () => void; onEdit?: () => void }) {
  const owner = useOwnerStore(state => state.owner);
  const { masked } = useOwnerPreferences();
  const { currency, setEditingTransactionId, setExpenseModalOpen, openQuickEntry, openAdvanced, setNotice } = useUIStore();
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState('');
  const [refundAmount, setRefundAmount] = useState<string | null>(null);
  const client = useQueryClient();
  const row = group.representative;
  const { text, fields } = readNote(row.note);
  const ledger = useFriendLedger().data;
  const activityId = group.id.startsWith('planning') ? group.id.split(':')[1] : '';
  const activity = ledger?.activity.find(item => item.id === activityId);
  const bill = activity?.entry.kind === 'bill' ? activity.entry : undefined;
  const payment = activity?.entry.kind === 'settlement' ? activity.entry : undefined;
  const activePayment = payment && !payment.source && !ledger?.split.reversed.has(activityId);
  const legacy = group.id.startsWith('shared:') || !!fields['friend-paid'];
  const obligations = ledger?.split.obligations.filter(item => item.bill.id === activityId) ?? [];
  const names = new Map([[SELF, 'Me'], ...(ledger?.friends ?? []).map(friend => [friend.id, friend.name] as const)]);
  const money = (cents: number) => masked ? '••••' : formatCurrency(cents, currency, true);
  const canDuplicate = group.editable && (group.type === 'Transfer' || (group.legs.length === 1 && ['Expense', 'Income'].includes(group.type)));
  const canRefund = group.id.startsWith('row:') && isRefundablePosting(row) && !masked;
  const edit = (id = row.id) => {
    onClose();
    onEdit?.();
    setEditingTransactionId(id);
    setExpenseModalOpen(true);
  };

  async function changeShared(action: () => Promise<unknown>, message: string) {
    setDeleting(true);
    setError('');
    try {
      await action();
      await refreshLedger(client);
      setNotice({ text: message });
      onClose();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not update the shared ledger.');
    } finally { setDeleting(false); }
  }

  async function remove() {
    setDeleting(true);
    try {
      const batch = await moveToTrash(owner, [group.id]);
      setNotice({ text: 'Moved to Trash.', undoBatch: batch });
      onClose();
      void refreshLedger(client);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not move this transaction to Trash.');
    } finally {
      setDeleting(false);
    }
  }

  async function refund() {
    const amount = parseMinorUnits(refundAmount ?? '');
    if (!amount || deleting) return;
    setDeleting(true);
    setError('');
    try {
      await recordRefund(owner, row.id, amount);
      setNotice({ text: 'Refund recorded.' });
      onClose();
      await refreshLedger(client);
    } catch { setError('Could not record this refund. Check the remaining refundable amount and account.'); }
    finally { setDeleting(false); }
  }

  return (
    <Dialog.Root open onOpenChange={open => { if (!open && !deleting) onClose(); }}>
      <Dialog.Portal><Dialog.Overlay className="phase-overlay" />
        <Dialog.Content className="phase-dialog transaction-detail">
          <div className="phase-header"><Dialog.Title className="phase-grow">{postingTitle(group)}</Dialog.Title><Dialog.Close aria-label="Close details" className="phase-icon-button"><X size={19} /></Dialog.Close></div>
          <Dialog.Description className="phase-muted">{group.type} · {localDate(new Date(row.occurred_at))}</Dialog.Description>
          {fields['stmt-name'] && !!text && text !== group.title && <p className="phase-muted">{text}</p>}
          <p className="phase-money text-xl">{money(bill?.amount ?? group.amount)}</p>
          {bill && <>
            <p className="phase-muted">Paid by {bill.paid.filter(part => part.amount).map(part => names.get(part.person) ?? 'Friend').join(', ')}
              {group.legs.find(leg => leg.account_name)?.account_name && ' · ' + group.legs.find(leg => leg.account_name)?.account_name}</p>
            {bill.notes && <p>{bill.notes}</p>}
            <dl className="split-summary">
              <div><dt>My personal expense</dt><dd>{money(memberAmount(bill.shares, SELF))}</dd></div>
              <div><dt>Money to receive</dt><dd>{money(obligations.filter(item => item.direction > 0).reduce((sum, item) => sum + item.amount - item.settled, 0))}</dd></div>
              <div><dt>Money to pay</dt><dd>{money(obligations.filter(item => item.direction < 0).reduce((sum, item) => sum + item.amount - item.settled, 0))}</dd></div>
            </dl>
            <h3>Participants</h3>
            {[...new Set([...bill.paid, ...bill.shares].map(part => part.person))].map(person => {
              const item = obligations.find(item => item.friend === person);
              return <div className="phase-between phase-list-line" key={person}><span>{names.get(person) ?? 'Friend'}
                {item && <small className="phase-muted split-tx-share">{money(item.settled)} settled · {money(item.amount - item.settled)} {item.direction > 0 ? 'to receive' : 'to pay'}</small>}</span>
                <span className="phase-money">{money(memberAmount(bill.shares, person))}</span></div>;
            })}
            <details><summary>Settlement history</summary>
              {ledger?.activity.filter(item => item.entry.kind === 'settlement' &&
                (item.entry.allocations?.some(part => part.bill === activityId) ||
                  ledger.split.allocations.get(item.id)?.some(part => part.obligation.bill.id === activityId))).map(item =>
                <div className="phase-between phase-list-line" key={item.id}><span>{localDate(new Date(item.occurred_at))} · {item.entry.title}
                  {ledger.split.reversed.has(item.id) && ' · Reversed'}</span>
                  <span>{money(item.entry.allocations?.find(part => part.bill === activityId)?.amount ??
                    ledger.split.allocations.get(item.id)?.find(part => part.obligation.bill.id === activityId)?.amount ?? 0)}</span></div>)}
              {!obligations.some(item => item.settled) && <p className="phase-muted">No active repayments.</p>}
            </details>
          </>}
          {payment?.notes && <p>{payment.notes}</p>}
          {payment?.allocations && ledger && payment.allocations.map(part => <div className="phase-between phase-list-line" key={part.bill}>
            <span>{ledger.activity.find(item => item.id === part.bill)?.entry.title ?? 'Shared expense'}</span><span>{money(part.amount)}</span>
          </div>)}
          {!bill && group.legs.map(leg => <div className="phase-between phase-list-line" key={leg.id}>
            <span>{[leg.account_name ?? (group.id.startsWith('planning:') ? 'Personal share' : 'Account'), leg.category_name, leg.friend].filter(Boolean).join(' · ')}</span>
            <span className="phase-money">{money(leg.amount_cents)}</span>
          </div>)}
          {!!fields.merchant?.[0] && fields.merchant[0] !== postingTitle(group) && <p className="phase-muted">Merchant · {fields.merchant[0]}</p>}
          {fields.method?.length ? <p className="phase-muted">Payment method · {fields.method.join(', ')}</p> : null}
          {fields.tag?.length ? <p className="phase-muted">Tags · {fields.tag.join(', ')}</p> : null}
          <div className="phase-actions">
            {!masked && !legacy && !fields['stmt-batch'] && (group.editable || bill || group.type === 'Loan') && <button className="phase-chip" onClick={() => edit()}>Edit</button>}
            {!masked && legacy && <button className="phase-chip" onClick={() => setConfirmDelete(true)}>Convert historical split for editing</button>}
            {!masked && bill && <button className="phase-chip phase-negative" onClick={() => setConfirmDelete(true)}>Delete split expense</button>}
            {!masked && activePayment && (!fields['payment-ref'] || payment?.linkedPosting) &&
              <button className="phase-chip phase-negative" onClick={() => setConfirmDelete(true)}>{payment.allocations ? 'Remove repayment' : 'Reverse repayment'}</button>}
            {!masked && fields['stmt-batch'] && statementImportEnabled && <Link className="phase-chip" to="/statements?view=inbox" onClick={onClose}>Review statement entries</Link>}
            {group.id.startsWith('planning') && <Link className="phase-chip" to="/friends" onClick={onClose}>Open Friends ledger</Link>}
            {fields['saving-transfer'] && <Link className="phase-chip" to="/savings" onClick={onClose}>Open savings timeline</Link>}
            {canDuplicate && <button className="phase-chip" onClick={() => {
              const draft = { id: crypto.randomUUID(), amount: (row.amount_cents / 100).toFixed(2), categoryId: row.category_id ?? '',
                accountId: row.account_id ?? '', note: text, method: fields.method?.[0] ?? '' };
              if (group.type === 'Income') openAdvanced({ ...draft, type: 'income' });
              else if (group.type === 'Transfer') openAdvanced({ ...draft, type: 'transfer', toAccount: group.legs.find(leg => leg.type === 'transfer_in')?.account_id ?? '' });
              else openQuickEntry(draft);
              onClose();
            }}>Duplicate for today</button>}
            {(canRefund || !masked && bill && !fields['payment-ref']) && <button className="phase-chip" onClick={() => setRefundAmount('')}>Record refund</button>}
            {!masked && group.editable && !legacy && <button className="phase-chip phase-negative" onClick={() => setConfirmDelete(true)}>Move to Trash</button>}
          </div>
          {refundAmount !== null && <form className="phase-card" onSubmit={event => {
            event.preventDefault();
            const amount = parseMinorUnits(refundAmount);
            if (bill && amount) void changeShared(() => refundShared(owner, crypto.randomUUID(), { source: activityId, amount, day: localDate(), reason: 'Shared expense refund' }), 'Shared refund recorded.');
            else void refund();
          }}>
            <label>Refund to {row.account_name ?? 'original account'}<input className="phase-field mt-2" value={refundAmount} inputMode="decimal"
              onChange={event => setRefundAmount(event.target.value)} /></label>
            <div className="phase-actions"><button type="button" className="phase-chip" onClick={() => setRefundAmount(null)}>Cancel</button>
              <button className="phase-chip" disabled={deleting || !parseMinorUnits(refundAmount)}>Confirm refund</button></div>
          </form>}
          {confirmDelete && <div className="phase-card"><p>{legacy ? 'Confirm conversion after linking each historical balance to the correct friend in Friends.' :
            bill ? 'Remove the expense and its account movement? Expenses with linked history require correction first.' :
            activePayment ? payment.linkedPosting ? 'Unlink this payment and reopen its balances? The imported bank movement will remain.' :
              'Correct this repayment and reopen its outstanding balances?' : 'Move the selected transaction to Trash?'}</p>
            <div className="phase-actions"><button className="phase-chip" onClick={() => setConfirmDelete(false)}>Cancel</button>
              <button className="phase-chip phase-negative" disabled={deleting} onClick={() => {
                if (legacy) {
                  setDeleting(true);
                  void upgradeLegacySplit(owner, fields['friend-paid'] ? row.id : group.id.split(':')[1], !!fields['friend-paid'])
                    .then(async id => { await refreshLedger(client); edit(id); })
                    .catch(error => setError(error instanceof Error ? error.message : 'Historical conversion failed.'))
                    .finally(() => setDeleting(false));
                } else if (bill) void changeShared(() => deleteSplit(owner, activityId), 'Split expense deleted.');
                else if (activePayment) void changeShared(() => payment.allocations ? removeAllocatedSettlement(owner, activityId) :
                  reverseSettlement(owner, activityId), 'Repayment corrected.');
                else void remove();
              }}>Confirm</button></div></div>}
          {error && <p role="alert" className="phase-negative">{error}</p>}
          {!masked && <ReceiptAttachments transaction={row.id} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
