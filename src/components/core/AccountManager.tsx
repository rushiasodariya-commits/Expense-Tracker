import { useState, useRef } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X, Wallet, Trash2 } from 'lucide-react';
import { useAccounts } from '../../lib/hooks/queries';
import { useMutations } from '../../lib/hooks/mutations';
import { useUIStore } from '../../stores/useUIStore';
import { formatCurrency } from '../../lib/utils';
import { useOwnerPreferences } from '../../lib/ownerPreferences';
import { parseMinorUnits } from '../../lib/ledger';

export default function AccountManager({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { currency } = useUIStore();
  const { masked } = useOwnerPreferences();
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const { data: accounts } = useAccounts(true);
  const { addAccount, updateAccount, deleteAccount } = useMutations();
  
  const [name, setName] = useState('');
  const [balance, setBalance] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editBalance, setEditBalance] = useState('');
  const [editSaving, setEditSaving] = useState(false);

  const startEdit = (a: any) => {
    setError(''); setStatus('');
    setEditingId(a.id);
    setEditName(a.name);
    setEditBalance(masked ? '' : (a.starting_balance_cents / 100).toString());
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditName('');
    setEditBalance('');
  };

  const handleSaveEdit = async () => {
    if (!editName.trim() || !editingId || editSaving) return;
    const cents = masked ? undefined : startingBalance(editBalance);
    if (cents === null) { setError('Enter a valid starting balance.'); return; }
    setError('');
    setEditSaving(true);
    try {
      await updateAccount.mutateAsync({
        id: editingId,
        name: editName.trim(),
        balanceCents: cents
      });
      cancelEdit();
      setStatus('Account updated.');
    } catch { setError('Could not update the account.'); }
    finally { setEditSaving(false); }
  };

  const handleAdd = async () => {
    if (!name.trim() || savingRef.current) return;
    const cents = startingBalance(balance);
    if (cents === null) { setError('Enter a valid starting balance.'); return; }
    setError('');
    savingRef.current = true;
    setSaving(true);
    try {
      await addAccount.mutateAsync({
        name: name.trim(),
        balanceCents: cents
      });
      setName(''); setBalance('');
      setStatus('Account added.');
    } catch { setError('Could not add the account.'); }
    finally { savingRef.current = false; setSaving(false); }
  };

  const handleToggleHide = async (id: string, isHidden: number, e: any) => {
    e.stopPropagation();
    try { await updateAccount.mutateAsync({ id, isHidden: isHidden ? 0 : 1 }); }
    catch { setError('Could not change account visibility.'); }
  };

  const handleDelete = async (id: string, accountName: string, e: any) => {
    e.stopPropagation();
    if (!confirm(`Delete "${accountName}" if it has no linked records?`)) return;
    try {
      await deleteAccount.mutateAsync(id);
      if (editingId === id) cancelEdit();
    } catch { setError('Could not delete this account. Hide it to keep linked financial records.'); }
  };

  return (
    <Dialog.Root open={open} onOpenChange={v => !v && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm animate-in fade-in" />
        <Dialog.Content className="fixed bottom-0 left-0 right-0 z-50 p-sheet p-6 pb-10 max-h-[85vh] overflow-y-auto animate-in slide-in-from-bottom duration-300">
          <div className="flex items-center justify-between mb-6">
            <Dialog.Title className="text-lg font-bold flex items-center gap-2">
              <Wallet size={20} className="text-p-primary" /> Accounts
            </Dialog.Title>
            <Dialog.Close aria-label="Close accounts" className="w-8 h-8 rounded-full bg-white/[0.05] flex items-center justify-center hover:bg-white/10 transition-colors">
              <X size={16} className="text-p-text-sub" />
            </Dialog.Close>
          </div>

          <Dialog.Description className="sr-only">Manage payment accounts and their visibility.</Dialog.Description>
          {error && <p role="alert" className="phase-negative">{error}</p>}
          {status && <p role="status" className="phase-positive">{status}</p>}
          <div className="flex flex-col gap-2 mb-6">
            {(!accounts || accounts.length === 0) && <p className="text-sm text-p-text-sub text-center py-4">No accounts yet.</p>}
            {accounts?.map((a: any) => {
              const isEditing = editingId === a.id;
              return (
                <div key={a.id}>
                  <div
                    className={`flex items-center justify-between rounded-2xl p-4 border transition-all cursor-pointer ${
                      isEditing ? 'border-p-primary ring-1 ring-p-primary/50 bg-p-bg' : 'border-p-outline hover:border-p-primary-border/50 hover:bg-p-surface-high bg-p-bg'
                    } ${a.is_hidden ? 'opacity-50 grayscale' : ''}`}
                  >
                    <button type="button" className="text-left min-w-0" aria-label={`Edit ${a.name}`} onClick={() => startEdit(a)}>
                      <p className="font-semibold text-sm">{a.name}</p>
                      <p className="mono-num text-p-text-sub">{formatCurrency(a.starting_balance_cents, currency)} starting</p>
                    </button>
                    <div className="flex items-center gap-2">
                      <button onClick={(e) => handleToggleHide(a.id, a.is_hidden, e)} className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-white/[0.04] border border-p-outline hover:border-p-primary-border text-p-text-sub transition-colors">
                        {a.is_hidden ? 'Show' : 'Hide'}
                      </button>
                      <button aria-label={`Delete ${a.name}`} onClick={(e) => handleDelete(a.id, a.name, e)} className="w-8 h-8 rounded-full hover:bg-p-rose-dim text-p-text-sub hover:text-p-rose flex items-center justify-center transition-colors">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                  
                  {isEditing && (
                    <div className="mt-2 p-4 rounded-2xl bg-p-surface border border-p-primary-border flex flex-col gap-3 mb-2 animate-in slide-in-from-top-2">
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-semibold text-p-primary uppercase tracking-widest">Edit Account</p>
                        <button aria-label="Cancel account edit" onClick={cancelEdit} className="text-p-text-sub hover:text-p-text"><X size={14} /></button>
                      </div>
                      <input aria-label="Account name" value={editName} onChange={e => setEditName(e.target.value)} placeholder="Account name…" className="p-input" />
                      {!masked && <input aria-label="Starting balance" value={editBalance} onChange={e => setEditBalance(e.target.value)} inputMode="decimal" placeholder={`Starting balance (${currency})`} className="p-input" />}
                      <button onClick={handleSaveEdit} disabled={editSaving || !editName.trim()} className="p-btn-primary mt-1">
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
              <p className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">New Account</p>
              <input value={name} onChange={e => setName(e.target.value)} placeholder="Account name…" className="p-input" />
              <input value={balance} onChange={e => setBalance(e.target.value)} type="number" placeholder={`Starting balance (${currency}) — optional`} className="p-input" />
              <button onClick={handleAdd} disabled={saving || !name} className="p-btn-primary">
                {saving ? 'Saving…' : 'Add Account'}
              </button>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function startingBalance(value: string) {
  const clean = value.trim();
  if (!clean || /^-?0+(?:\.0{0,2})?$/.test(clean)) return 0;
  const negative = clean.startsWith('-');
  const cents = parseMinorUnits(negative ? clean.slice(1) : clean);
  return cents === null ? null : negative ? -cents : cents;
}
