import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { formatCurrency } from '../lib/utils';
import { localDate, parseMinorUnits, readNote } from '../lib/ledger';
import { isRefundablePosting, moveToTrash, recordRefund, refreshLedger, type LogicalPosting } from '../lib/transactions';
import { useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { useUIStore } from '../stores/useUIStore';
import { Link } from 'react-router-dom';
import ReceiptAttachments from './ReceiptAttachments';
import { statementImportEnabled } from '../lib/statements/availability';

export default function TransactionDetail({ group, onClose }: { group: LogicalPosting; onClose: () => void }) {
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
  const canDuplicate = group.editable && (group.type === 'Transfer' || (group.legs.length === 1 && ['Expense', 'Income'].includes(group.type)));
  const canRefund = group.id.startsWith('row:') && isRefundablePosting(row) && !masked;
  const edit = () => {
    onClose();
    setEditingTransactionId(row.id);
    setExpenseModalOpen(true);
  };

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
        <Dialog.Content className="phase-dialog">
          <div className="phase-header"><Dialog.Title className="phase-grow">{group.title}</Dialog.Title><Dialog.Close aria-label="Close details" className="phase-icon-button"><X size={19} /></Dialog.Close></div>
          <Dialog.Description className="phase-muted">{group.type} · {localDate(new Date(row.occurred_at))}</Dialog.Description>
          {fields['stmt-name'] && !!text && text !== group.title && <p className="phase-muted">{text}</p>}
          <p className="phase-money text-xl">{formatCurrency(group.amount, currency)}</p>
          {group.legs.map(leg => <div className="phase-between phase-list-line" key={leg.id}>
            <span>{[leg.account_name ?? (group.id.startsWith('planning:') ? 'Personal share' : 'Account'), leg.category_name, leg.friend].filter(Boolean).join(' · ')}</span>
            <span className="phase-money">{formatCurrency(leg.amount_cents, currency)}</span>
          </div>)}
          {fields.method?.length ? <p className="phase-muted">Payment method · {fields.method.join(', ')}</p> : null}
          {fields.tag?.length ? <p className="phase-muted">Tags · {fields.tag.join(', ')}</p> : null}
          <div className="phase-actions">
            {!masked && !fields['stmt-batch'] && (group.editable || group.type === 'Loan' || (group.type === 'Shared expense' && !fields['friend-paid'] && !group.id.startsWith('planning:'))) && <button className="phase-chip" onClick={edit}>Edit</button>}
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
            {canRefund && <button className="phase-chip" onClick={() => setRefundAmount('')}>Record refund</button>}
            {group.editable && <button className="phase-chip phase-negative" onClick={() => setConfirmDelete(true)}>Move to Trash</button>}
          </div>
          {refundAmount !== null && <form className="phase-card" onSubmit={event => { event.preventDefault(); void refund(); }}>
            <label>Refund to {row.account_name ?? 'original account'}<input className="phase-field mt-2" value={refundAmount} inputMode="decimal"
              onChange={event => setRefundAmount(event.target.value)} /></label>
            <div className="phase-actions"><button type="button" className="phase-chip" onClick={() => setRefundAmount(null)}>Cancel</button>
              <button className="phase-chip" disabled={deleting || !parseMinorUnits(refundAmount)}>Confirm refund</button></div>
          </form>}
          {confirmDelete && <div className="phase-card"><p>Move {group.legs.length} {group.legs.length === 1 ? 'posting' : 'linked postings'} to Trash?</p>
            <div className="phase-actions"><button className="phase-chip" onClick={() => setConfirmDelete(false)}>Cancel</button>
              <button className="phase-chip phase-negative" disabled={deleting} onClick={() => void remove()}>Confirm</button></div></div>}
          {error && <p role="alert" className="phase-negative">{error}</p>}
          {!masked && <ReceiptAttachments transaction={row.id} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
