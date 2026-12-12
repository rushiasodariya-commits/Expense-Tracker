import { useState } from 'react';
import { HandCoins, ChevronDown, ChevronUp, CheckCircle2 } from 'lucide-react';
import { useDebts } from '../../lib/hooks/queries';
import { useMutations } from '../../lib/hooks/mutations';
import { useAccounts } from '../../lib/hooks/queries';
import { useUIStore } from '../../stores/useUIStore';
import { formatCurrency, formatTransactionNote } from '../../lib/utils';
import { getExpenseOwner } from '../../lib/supabase/client';
import { parseMinorUnits } from '../../lib/ledger';
import { useOwnerPreferences } from '../../lib/ownerPreferences';

// ── Repayment inline form ───────────────────────────────────────────────────

function RepayForm({
  debt,
  onDone,
}: {
  debt: any;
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
    const cents = parseMinorUnits(amount);
    if (!cents || cents <= 0 || !accountId) return;
    if (cents > maxCents) {
      alert(`Amount cannot exceed the remaining balance of ${formatCurrency(maxCents, currency)}`);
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
    <div className="mt-3 flex flex-col gap-2 border-t border-p-outline pt-3">
      <select
        className="p-input appearance-none text-sm"
        value={accountId}
        onChange={e => setAccountId(e.target.value)}
      >
        <option value="">Select account to receive repayment</option>
        {accounts?.map((a: any) => (
          <option key={a.id} value={a.id}>{a.name}</option>
        ))}
      </select>
      <input
        type="text"
        placeholder="Repayment note (optional)…"
        className="p-input text-sm"
        value={note}
        onChange={e => setNote(e.target.value)}
      />
      <div className="flex gap-2">
        <div className="flex items-center rounded-2xl bg-p-bg border border-p-outline px-3.5 py-3 focus-within:border-p-primary-border focus-within:shadow-[0_0_0_3px_rgba(196,181,253,0.08)] transition-all flex-1">
          <span className="text-sm font-medium text-p-text-dim mr-1.5 select-none shrink-0">
            {currency}
          </span>
          <input
            type="number"
            step="0.01"
            placeholder={(maxCents / 100).toFixed(2)}
            className="w-full bg-transparent text-sm text-p-text placeholder-p-text-dim outline-none mono-num p-0 border-none min-w-0"
            value={amount}
            onChange={e => setAmount(e.target.value)}
          />
        </div>
        <button
          onClick={handleSubmit}
          disabled={loading || !amount || !accountId}
          className="px-4 py-3 rounded-2xl bg-p-primary text-[#1e1040] text-sm font-semibold disabled:opacity-40 hover:brightness-110 transition-all"
        >
          {loading ? '…' : 'Log'}
        </button>
        <button
          onClick={onDone}
          className="px-4 py-3 rounded-2xl border border-p-outline text-sm text-p-text-sub hover:text-p-text transition-colors"
        >
          Cancel
        </button>
      </div>
      {error && <p className="phase-negative" role="alert">{error}</p>}
    </div>
  );
}

// ── Single debt card ────────────────────────────────────────────────────────

function DebtCard({ debt }: { debt: any }) {
  const { currency } = useUIStore();
  const { masked } = useOwnerPreferences();
  const [showRepay, setShowRepay] = useState(false);

  const paidCents = debt.original_amount_cents - debt.balance_remaining_cents;
  const pct = debt.original_amount_cents > 0
    ? Math.min(100, Math.round((paidCents / debt.original_amount_cents) * 100))
    : 0;
  const isSettled = !!debt.settled_at;
  const displayNote = formatTransactionNote(debt.note, debt.borrower_name);

  return (
    <div className={`rounded-2xl border p-4 flex flex-col gap-3 transition-all ${isSettled ? 'border-p-outline opacity-50' : 'border-p-outline bg-p-surface'}`}>
      {/* Row: name + amount */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold text-sm leading-tight truncate">{debt.borrower_name}</p>
          {displayNote && (
            <p className="text-xs text-p-text-sub mt-0.5 truncate">{displayNote}</p>
          )}
          {debt.lent_at && (
            <p className="text-xs text-p-text-dim mt-0.5">
              {new Date(debt.lent_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
            </p>
          )}
        </div>
        <div className="text-right flex-shrink-0">
          {isSettled ? (
            <span className="flex items-center gap-1 text-p-mint text-xs font-semibold">
              <CheckCircle2 size={13} /> Settled
            </span>
          ) : (
            <>
              <p className="font-bold text-p-primary mono-num text-sm">
                {formatCurrency(debt.balance_remaining_cents, currency)}
              </p>
              <p className="text-[10px] text-p-text-dim mono-num">
                of {formatCurrency(debt.original_amount_cents, currency)}
              </p>
            </>
          )}
        </div>
      </div>

      {/* Progress bar */}
      {!isSettled && !masked && (
        <div className="w-full h-1 rounded-full bg-p-outline overflow-hidden">
          <div
            className="h-full bg-p-primary rounded-full transition-all duration-500"
            style={{ width: `${pct}%` }}
          />
        </div>
      )}

      {/* Actions */}
      {!isSettled && !masked && (
        <div className="flex gap-2">
          <button
            onClick={() => setShowRepay(v => !v)}
            className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-2xl border border-p-outline text-xs font-semibold text-p-text-sub hover:text-p-text transition-colors"
          >
            {showRepay ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            Log Repayment
          </button>
        </div>
      )}

      {showRepay && !isSettled && !masked && (
        <RepayForm debt={debt} onDone={() => setShowRepay(false)} />
      )}
    </div>
  );
}

// ── Main exported section ───────────────────────────────────────────────────

export default function LoansSection({ onOpen }: { onOpen?: (debt: string) => void }) {
  const { data: debts, isLoading } = useDebts();
  const { currency } = useUIStore();
  useOwnerPreferences();
  const [showSettled, setShowSettled] = useState(false);

  if (isLoading) return null;

  const outstanding = debts?.filter((d: any) => d.direction > 0 && !d.settled_at && d.balance_remaining_cents > 0) ?? [];
  const settled = debts?.filter((d: any) => d.direction > 0 && !!d.settled_at) ?? [];
  const incoming = debts?.filter((d: any) => d.direction < 0) ?? [];

  // Hide the entire section when there are no debts at all
  if (!outstanding.length && !settled.length && !incoming.length) return null;

  const totalOutstanding = outstanding.reduce((s: number, d: any) => s + d.balance_remaining_cents, 0);

  return (<>
    {!!incoming.length && <details className="phase-card"><summary>Loans In</summary>
      {incoming.map(debt => <button type="button" key={debt.id} className="split-history-row" onClick={() => onOpen?.(debt.id)}>
        <span>{debt.borrower_name}</span><span>{debt.settled_at ? 'Settled' : formatCurrency(Math.abs(debt.balance_remaining_cents), currency)}</span>
      </button>)}</details>}
    {!!(outstanding.length || settled.length) && <div className="loans-panel p-card">
      {/* Section header */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <HandCoins size={16} className="text-p-primary" />
          <h2 className="text-base font-semibold text-p-text">Loans Out</h2>
          {outstanding.length > 0 && (
            <span className="text-[10px] font-bold text-p-primary bg-p-primary-dim border border-p-primary-border px-2 py-0.5 rounded-full">
              {formatCurrency(totalOutstanding, currency)}
            </span>
          )}
        </div>
        {settled.length > 0 && (
          <button
            onClick={() => setShowSettled(v => !v)}
            className="text-xs text-p-text-sub hover:text-p-primary font-semibold transition-colors"
          >
            {showSettled ? 'Hide settled' : `+${settled.length} settled`}
          </button>
        )}
      </div>

      {/* Outstanding loans */}
      {outstanding.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-p-outline py-5 text-center">
          <p className="text-sm text-p-text-sub">All loans settled 🎉</p>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {outstanding.map((d: any) => (
            <DebtCard key={d.id} debt={d} />
          ))}
        </div>
      )}

      {/* Settled loans (collapsed by default) */}
      {showSettled && settled.length > 0 && (
        <div className="mt-2.5 flex flex-col gap-2.5">
          {settled.map((d: any) => (
            <DebtCard key={d.id} debt={d} />
          ))}
        </div>
      )}
    </div>}
  </>);
}
