import { useState, useRef } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X, BarChart3, Trash2 } from 'lucide-react';
import { useBudgets, useCategories } from '../../lib/hooks/queries';
import { useMutations } from '../../lib/hooks/mutations';
import { useUIStore } from '../../stores/useUIStore';
import { formatCurrency } from '../../lib/utils';
import { parseMinorUnits } from '../../lib/ledger';

export default function BudgetManager({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: budgets } = useBudgets();
  const { addBudget, deleteBudget } = useMutations();
  const { currency } = useUIStore();
  const { data: categories } = useCategories();
  const [name, setName] = useState('');
  const [target, setTarget] = useState('');
  const [isPrimary, setIsPrimary] = useState(false);
  const [selectedCats, setSelectedCats] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const targetCents = parseMinorUnits(target.trim());
  const savingRef = useRef(false);

  const handleAdd = async () => {
    if (!name.trim() || !targetCents || savingRef.current) return;
    setError('');
    savingRef.current = true;
    setSaving(true);
    try {
      await addBudget.mutateAsync({
        name,
        targetCents,
        isPrimary,
        categoryIds: selectedCats
      });

      setName(''); setTarget(''); setIsPrimary(false); setSelectedCats([]);
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not save the budget.'); }
    finally { savingRef.current = false; setSaving(false); }
  };

  const handleDelete = async (id: string) => {
    setError('');
    try { await deleteBudget.mutateAsync(id); } catch { setError('Could not delete the budget.'); }
  };

  return (
    <Dialog.Root open={open} onOpenChange={v => !v && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm animate-in fade-in" />
        <Dialog.Content className="fixed bottom-0 left-0 right-0 z-50 p-sheet p-6 pb-10 max-h-[85vh] overflow-y-auto animate-in slide-in-from-bottom duration-300">
          <Dialog.Description className="sr-only">Manage primary and category budgets.</Dialog.Description>
          <div className="flex items-center justify-between mb-6">
            <Dialog.Title className="text-lg font-bold flex items-center gap-2">
              <BarChart3 size={20} className="text-p-primary" /> Budgets
            </Dialog.Title>
            <Dialog.Close aria-label="Close budgets" className="phase-icon-button">
              <X size={16} className="text-p-text-sub" />
            </Dialog.Close>
          </div>
          {error && <p role="alert" className="phase-negative">{error}</p>}

          <div className="flex flex-col gap-2 mb-6">
            {(!budgets || budgets.length === 0) && (
              <p className="text-sm text-p-text-sub text-center py-4">No budgets yet.</p>
            )}
            {budgets?.map((b: any) => (
              <div key={b.id} className="flex items-center justify-between rounded-2xl bg-p-bg p-4 border border-p-outline">
                <div>
                  <p className="font-semibold text-sm">{b.name}</p>
                  <p className="mono-num text-p-text-sub">{formatCurrency(b.target_amount_cents, currency)} target</p>
                </div>
                <div className="flex items-center gap-2">
                  {b.is_primary === 1 && (
                    <span className="text-[10px] font-bold text-p-primary bg-p-primary-dim border border-p-primary-border px-2 py-0.5 rounded-full">PRIMARY</span>
                  )}
                  <button aria-label={`Delete ${b.name}`} onClick={() => void handleDelete(b.id)} className="phase-icon-button">
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="border-t border-p-outline pt-5 flex flex-col gap-3">
            <p className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">New Budget</p>
            <input aria-label="Budget name" value={name} onChange={e => setName(e.target.value)} placeholder="Budget name…" className="p-input" />
            <input aria-label="Target amount" value={target} onChange={e => setTarget(e.target.value)} inputMode="decimal" placeholder={`Target amount (${currency})…`} className="p-input" />
            <label className="flex items-center gap-3 px-1 cursor-pointer">
              <input type="checkbox" checked={isPrimary} onChange={e => setIsPrimary(e.currentTarget.checked)} />
              <span className="text-sm text-p-text-sub">Set as primary budget</span>
            </label>

            {categories && categories.length > 0 && (
              <div className="mt-2 flex flex-col gap-2 max-h-40 overflow-y-auto p-3 rounded-2xl border border-p-outline bg-p-surface">
                <p className="text-xs font-semibold text-p-text-sub uppercase tracking-widest mb-1">Track Specific Categories</p>
                <p className="text-[10px] text-p-text-dim leading-tight mb-2">If none selected, the budget will track ALL expenses.</p>
                {categories.map((c: any) => {
                  const isSel = selectedCats.includes(c.id);
                  return (
                    <label key={c.id} className="flex items-center gap-3 cursor-pointer py-1">
                      <input type="checkbox" checked={isSel} onChange={() => setSelectedCats(prev => isSel ? prev.filter(id => id !== c.id) : [...prev, c.id])} />
                      <span className="text-sm text-p-text-sub">{c.name}</span>
                    </label>
                  );
                })}
              </div>
            )}
            <button onClick={handleAdd} disabled={saving || !name.trim() || !targetCents} className="p-btn-primary">
              {saving ? 'Saving…' : 'Add Budget'}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
