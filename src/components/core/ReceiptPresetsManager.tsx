import { useState } from 'react';
import { parseMinorUnits } from '../../lib/ledger';
import * as Dialog from '@radix-ui/react-dialog';
import { X, Receipt, Trash2 } from 'lucide-react';
import { useReceiptPresets, useCategories } from '../../lib/hooks/queries';
import { useMutations } from '../../lib/hooks/mutations';
import { useUIStore } from '../../stores/useUIStore';
import { formatCurrency } from '../../lib/utils';
import { useOwnerPreferences } from '../../lib/ownerPreferences';

export default function ReceiptPresetsManager({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: presets } = useReceiptPresets();
  const { data: categories } = useCategories();
  const { addPreset, updatePreset, deletePreset } = useMutations();
  const { currency } = useUIStore();
  const { masked } = useOwnerPreferences();
  
  // Create state
  const [vendor, setVendor] = useState('');
  const [amount, setAmount] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  // Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editVendor, setEditVendor] = useState('');
  const [editAmount, setEditAmount] = useState('');
  const [editCategoryId, setEditCategoryId] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [error, setError] = useState('');

  const handleAdd = async () => {
    if (!vendor || !note || saving) return;
    setSaving(true);
    try {
      setError('');
      const amountCents = amount.trim() ? parseMinorUnits(amount.trim()) : null;
      if (amount.trim() && amountCents === null) throw new Error('Enter a valid preset amount with up to two decimal places.');
      const catId = categoryId || null;
      await addPreset.mutateAsync({
        vendor,
        amountCents,
        categoryId: catId,
        note
      });
      setVendor(''); setAmount(''); setCategoryId(''); setNote('');
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not add the preset.'); }
    finally { setSaving(false); }
  };

  const handleDelete = async (id: string) => {
    try { await deletePreset.mutateAsync(id); } catch { setError('Could not remove the preset.'); }
  };

  const startEdit = (p: any) => {
    setEditingId(p.id);
    setEditVendor(p.vendor || '');
    setEditAmount(p.amount_cents ? (p.amount_cents / 100).toString() : '');
    setEditCategoryId(p.category_id || '');
    setEditNote(p.note || '');
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditVendor('');
    setEditAmount('');
    setEditCategoryId('');
    setEditNote('');
  };

  const handleSaveEdit = async () => {
    if (!editVendor || !editNote || !editingId || editSaving) return;
    setEditSaving(true);
    try {
      setError('');
      const amountCents = editAmount.trim() ? parseMinorUnits(editAmount.trim()) : null;
      if (editAmount.trim() && amountCents === null) throw new Error('Enter a valid preset amount with up to two decimal places.');
      const catId = editCategoryId || null;
      await updatePreset.mutateAsync({
        id: editingId,
        vendor: editVendor,
        amountCents,
        categoryId: catId,
        note: editNote
      });
      cancelEdit();
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not save the preset.'); }
    finally { setEditSaving(false); }
  };

  return (
    <Dialog.Root open={open} onOpenChange={v => !v && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm animate-in fade-in" />
        <Dialog.Content className="fixed bottom-0 left-0 right-0 z-50 p-sheet settings-manager overflow-y-auto animate-in slide-in-from-bottom duration-300">
          <Dialog.Description className="sr-only">Manage templates for scanned receipts.</Dialog.Description>
          <div className="settings-manager-title">
            <Dialog.Title className="text-lg font-bold flex items-center gap-2">
              <Receipt size={20} className="text-p-primary" /> Receipt Presets
            </Dialog.Title>
            <Dialog.Close aria-label="Close receipt presets" className="phase-icon-button">
              <X size={16} className="text-p-text-sub" />
            </Dialog.Close>
          </div>
          {error && <p role="alert" className="phase-negative">{error}</p>}

          <div className="flex flex-col gap-2 mb-6">
            {(!presets || presets.length === 0) && (
              <p className="text-sm text-p-text-sub text-center py-4">No presets yet.</p>
            )}
            {presets?.map((p: any) => {
              const isEditing = editingId === p.id;
              
              return (
                <div key={p.id}>
                  <div
                    className={`flex items-center justify-between gap-2 rounded-xl p-3 border transition-all ${
                      isEditing ? 'border-p-primary ring-1 ring-p-primary/50 bg-p-bg' : 'border-p-outline hover:border-p-primary-border/50 hover:bg-p-surface-high bg-p-bg'
                    }`}
                  >
                    <button type="button" aria-label={`Edit preset for ${p.vendor}`} className="text-left min-w-0 settings-manager-choice"
                      disabled={masked} onClick={() => startEdit(p)}>
                      <p className="font-semibold text-sm">{p.vendor}</p>
                      <p className="text-xs text-p-text-sub">
                        {p.amount_cents ? formatCurrency(p.amount_cents, currency) : 'Any Amount'} → "{p.note}"
                        {p.category_id && categories && ` (${((categories as any[]).find((c: any) => c.id === p.category_id) as any)?.name || 'Unknown'})`}
                      </p>
                    </button>
                    <button type="button" aria-label={`Remove preset for ${p.vendor}`} onClick={() => void handleDelete(p.id)} className="phase-icon-button text-p-rose">
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                  
                  {isEditing && (
                    <div className="mt-2 p-4 rounded-2xl bg-p-surface border border-p-primary-border flex flex-col gap-3 mb-2 animate-in slide-in-from-top-2">
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-semibold text-p-primary uppercase tracking-widest">Edit Preset</p>
                        <button type="button" aria-label="Cancel preset edit" onClick={cancelEdit} className="phase-icon-button"><X size={14} aria-hidden="true" /></button>
                      </div>
                      <input value={editVendor} onChange={e => setEditVendor(e.target.value)} placeholder="Vendor name (e.g. Starbucks)…" className="p-input" />
                      <input value={editAmount} onChange={e => setEditAmount(e.target.value)} type="number" placeholder={`Amount (${currency}) (optional)…`} className="p-input" />
                      <select value={editCategoryId} onChange={e => setEditCategoryId(e.target.value)} className="p-input bg-transparent">
                        <option value="">No Category (optional)</option>
                        {categories?.map((c: any) => (
                          <option key={c.id} value={c.id}>{c.name}</option>
                        ))}
                      </select>
                      <input value={editNote} onChange={e => setEditNote(e.target.value)} placeholder="Note to assign (e.g. Tea)…" className="p-input" />
                      
                      <button onClick={handleSaveEdit} disabled={editSaving || !editVendor || !editNote} className="p-btn-primary mt-1">
                        {editSaving ? 'Saving…' : 'Save Changes'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {!editingId && (
            <div className="border-t border-p-outline pt-5 flex flex-col gap-3">
              <p className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">New Preset</p>
              <input value={vendor} onChange={e => setVendor(e.target.value)} placeholder="Vendor name (e.g. Starbucks)…" className="p-input" />
              <input value={amount} onChange={e => setAmount(e.target.value)} type="number" placeholder={`Amount (${currency}) (optional)…`} className="p-input" />
              <select value={categoryId} onChange={e => setCategoryId(e.target.value)} className="p-input bg-transparent">
                <option value="">No Category (optional)</option>
                {categories?.map((c: any) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <input value={note} onChange={e => setNote(e.target.value)} placeholder="Note to assign (e.g. Tea)…" className="p-input" />
              <button onClick={handleAdd} disabled={saving || !vendor || !note} className="p-btn-primary mt-2">
                {saving ? 'Saving…' : 'Add Preset'}
              </button>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
