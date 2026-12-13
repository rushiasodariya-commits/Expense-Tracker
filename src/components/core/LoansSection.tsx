import { useState } from 'react';
import { HandCoins, ChevronDown, ChevronRight } from 'lucide-react';
import { useAccounts, useDebts } from '../../lib/hooks/queries';
import { useMutations } from '../../lib/hooks/mutations';
import { useUIStore } from '../../stores/useUIStore';
import { formatCurrency, formatTransactionNote } from '../../lib/utils';
import { getExpenseOwner } from '../../lib/supabase/client';
import { parseMinorUnits } from '../../lib/ledger';
import { useOwnerPreferences } from '../../lib/ownerPreferences';

type Loan = {
  id: string;
  borrower_name: string;
  note: string | null;
  lent_at: string | null;
  balance_remaining_cents: number;
  original_amount_cents: number;
  settled_at: string | null;
  direction: number;
};

function RepayForm({
  debt,
  onDone,
}: {
  debt: Loan;
  onDone: () => void;
}) {
  const { data: accounts } = useAccounts();
  const { recordRepayment } = useMutations();
  const { currency } = useUIStore();

  const [amount, setAmount] = useState('');
  const [accountId, setAccountId] = useState('');
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const maxCents = debt.balance_remaining_cents;

  const handleSubmit = async () => {
    if (loading) return;
    const cents = parseMinorUnits(amount);
    if (!cents || cents <= 0 || !accountId) {
      setError('Enter a positive amount with up to two decimals and select an account.');
      return;
    }
    if (cents > maxCents) {
      setError(`Amount cannot exceed the remaining balance of ${formatCurrency(maxCents, currency)}`);
      return;
    }
    setLoading(true);
    try {
      const owner = await getExpenseOwner();
      if (!owner) throw new Error('Not authenticated');
      await recordRepayment.mutateAsync({
        debtId: debt.id,
        amountCents: cents,
        accountId,
        userId: owner,
        note,
      });
      onDone();
    } catch {
      setError('Could not record this repayment. Check the amount and payment account.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <form className="split-fields" onSubmit={event => { event.preventDefault(); void handleSubmit(); }}>
      <label>Receiving account
        <select className="phase-field" required value={accountId} onChange={e => setAccountId(e.target.value)}>
          <option value="">Choose an account</option>
          {accounts?.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
        </select>
      </label>
      <label>Repayment amount ({currency})
        <input className="phase-field" required inputMode="decimal" placeholder={(maxCents / 100).toFixed(2)}
          value={amount} onChange={e => setAmount(e.target.value)} />
      </label>
      <label>Repayment note (optional)
        <input className="phase-field" value={note} onChange={e => setNote(e.target.value)} />
      </label>
      {error && <p className="phase-negative" role="alert">{error}</p>}
      <div className="phase-actions">
        <button type="button" onClick={onDone} disabled={loading} className="phase-chip">Cancel</button>
        <button type="submit" className="phase-save" disabled={loading || !amount || !accountId}>
          {loading ? 'Saving…' : 'Log repayment'}
        </button>
      </div>
    </form>
  );
}

function LoanRow({ debt, onOpen }: { debt: Loan; onOpen: (id: string) => void }) {
  const currency = useUIStore(state => state.currency);
  const { masked } = useOwnerPreferences();
  const [showRepay, setShowRepay] = useState(false);
  const paid = debt.original_amount_cents - debt.balance_remaining_cents;
  const pct = debt.original_amount_cents > 0 ? Math.min(100, Math.round((paid / debt.original_amount_cents) * 100)) : 0;
  const note = formatTransactionNote(debt.note, debt.borrower_name);
  const date = debt.lent_at && new Date(debt.lent_at).toLocaleDateString('en-IN', { dateStyle: 'medium' });

  return <li className="loan-row">
    <button type="button" onClick={() => onOpen(debt.id)} className="split-history-row">
      <span className="phase-grow">
        <strong>{debt.borrower_name}</strong>
        <small>{[note, date].filter(Boolean).join(' · ')}</small>
      </span>
      {debt.settled_at ? <span className="phase-muted">Settled</span> :
        <span className="phase-money">{formatCurrency(debt.balance_remaining_cents, currency, true)}
          <small>of {formatCurrency(debt.original_amount_cents, currency, true)}</small>
        </span>}
      <ChevronRight size={16} aria-hidden="true" />
    </button>
    {!debt.settled_at && !masked && <>
      <div className="phase-between">
        <progress max="100" value={pct} aria-label={debt.borrower_name + ' repayment progress'} />
        <button type="button" aria-expanded={showRepay} className="phase-link" onClick={() => setShowRepay(value => !value)}>
          {showRepay ? 'Close form' : 'Log repayment'}
        </button>
      </div>
      {showRepay && <RepayForm debt={debt} onDone={() => setShowRepay(false)} />}
    </>}
  </li>;
}

export default function LoansSection({ onOpen }: { onOpen: (debt: string) => void }) {
  const { data = [], isLoading } = useDebts();
  const currency = useUIStore(state => state.currency);
  const debts: Loan[] = data;
  if (isLoading) return null;

  const outstanding = debts.filter(d => d.direction > 0 && !d.settled_at && d.balance_remaining_cents > 0);
  const settled = debts.filter(d => d.direction > 0 && !!d.settled_at);
  const incoming = debts.filter(d => d.direction < 0);
  const totalOutstanding = outstanding.reduce((sum, debt) => sum + debt.balance_remaining_cents, 0);

  return <>
    {!!incoming.length && <details>
      <summary>Loans received <ChevronDown size={16} aria-hidden="true" /></summary>
      {incoming.map(debt => <button type="button" key={debt.id} className="split-history-row" onClick={() => onOpen(debt.id)}>
        <span>{debt.borrower_name}</span>
        <span>{debt.settled_at ? 'Settled' : formatCurrency(Math.abs(debt.balance_remaining_cents), currency, true)}</span>
      </button>)}
    </details>}
    {!!(outstanding.length || settled.length) && <section className="loans-panel">
      <div className="phase-header">
        <HandCoins size={18} className="text-p-primary" aria-hidden="true" />
        <h2 className="phase-grow">Loans given</h2>
        {!!outstanding.length && <span className="phase-positive phase-money">{formatCurrency(totalOutstanding, currency, true)}</span>}
      </div>
      {outstanding.length ?
        <ul>{outstanding.map(debt => <LoanRow key={debt.id} debt={debt} onOpen={onOpen} />)}</ul> :
        <p className="phase-muted">All loans settled</p>}
      {!!settled.length && <details>
        <summary>Settled loans ({settled.length})</summary>
        <ul>{settled.map(debt => <LoanRow key={debt.id} debt={debt} onOpen={onOpen} />)}</ul>
      </details>}
    </section>}
  </>;
}
