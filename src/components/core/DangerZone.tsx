import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X, AlertTriangle, Trash2 } from 'lucide-react';
import { useMutations } from '../../lib/hooks/mutations';

export default function DangerZone({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { wipeData } = useMutations();
  const [deleting, setDeleting] = useState(false);
  const [confirmStep, setConfirmStep] = useState<'none' | 'transactions' | 'all'>('none');
  const [finalConfirm, setFinalConfirm] = useState(false);

  const [error, setError] = useState('');

  const executeDelete = async (scope: 'transactions' | 'all') => {
    if (deleting) return;
    setError('');
    setDeleting(true);
    try {
      await wipeData.mutateAsync(scope);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete these records.');
    } finally {
      setDeleting(false);
    }
  };

  const handleActionClick = (scope: 'transactions' | 'all') => {
    if (confirmStep === 'none') {
      setConfirmStep(scope);
    } else if (confirmStep === scope && !finalConfirm) {
      setFinalConfirm(true);
    } else if (confirmStep === scope && finalConfirm) {
      executeDelete(scope);
    }
  };

  const getButtonText = (scope: 'transactions' | 'all', defaultText: string) => {
    if (confirmStep !== scope) return defaultText;
    if (!finalConfirm) return 'Are you sure? Tap again';
    return 'Confirm permanent delete';
  };

  return (
    <Dialog.Root open={open} onOpenChange={v => !v && !deleting && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm animate-in fade-in" />
        <Dialog.Content className="fixed bottom-0 left-0 right-0 z-50 p-sheet p-6 pb-10 animate-in slide-in-from-bottom duration-300">
          <Dialog.Description className="sr-only">Review which records a deletion would affect.</Dialog.Description>
          <div className="flex items-center justify-between mb-6">
            <Dialog.Title className="text-lg font-bold flex items-center gap-2 text-p-rose">
              <AlertTriangle size={20} /> Danger Zone
            </Dialog.Title>
            <Dialog.Close aria-label="Close deletion dialog" disabled={deleting} className="phase-icon-button">
              <X size={16} className="text-p-text-sub" />
            </Dialog.Close>
          </div>

          <p className="text-sm text-p-text-sub mb-6 leading-relaxed">
            These actions are permanent and cannot be undone. Your cloud data will also be deleted once synced.
          </p>
          {error && <p className="phase-negative mb-2" role="alert">{error}</p>}

          <div className="flex flex-col gap-3">
            <button
              onClick={() => handleActionClick('transactions')}
              disabled={deleting || (confirmStep !== 'none' && confirmStep !== 'transactions')}
              className={`w-full flex items-start gap-4 p-4 rounded-2xl border text-left transition-all active:scale-[0.98] ${
                confirmStep === 'transactions' 
                  ? (finalConfirm ? 'bg-p-rose border-p-rose text-white animate-pulse' : 'bg-p-rose/20 border-p-rose text-p-rose') 
                  : 'bg-p-rose-dim border-p-rose/20 text-p-rose hover:brightness-110'
              } ${confirmStep === 'all' ? 'opacity-30' : ''}`}
            >
              <Trash2 size={18} className={`mt-0.5 shrink-0 ${confirmStep === 'transactions' && finalConfirm ? 'text-white' : 'text-p-rose'}`} />
              <div>
                <p className={`font-semibold text-sm ${confirmStep === 'transactions' && finalConfirm ? 'text-white' : 'text-p-rose'}`}>
                  {getButtonText('transactions', 'Delete All Transactions')}
                </p>
                <p className={`text-xs mt-0.5 ${confirmStep === 'transactions' && finalConfirm ? 'text-white/80' : 'text-p-text-sub'}`}>
                  Removes all transaction history. Accounts and categories are kept.
                </p>
              </div>
            </button>

            <button
              onClick={() => handleActionClick('all')}
              disabled={deleting || (confirmStep !== 'none' && confirmStep !== 'all')}
              className={`w-full flex items-start gap-4 p-4 rounded-2xl border-2 text-left transition-all active:scale-[0.98] ${
                confirmStep === 'all' 
                  ? (finalConfirm ? 'bg-p-rose border-p-rose text-white animate-pulse' : 'bg-p-rose/20 border-p-rose text-p-rose') 
                  : 'bg-p-rose-dim border-p-rose/40 text-p-rose hover:brightness-110'
              } ${confirmStep === 'transactions' ? 'opacity-30' : ''}`}
            >
              <AlertTriangle size={18} className={`mt-0.5 shrink-0 ${confirmStep === 'all' && finalConfirm ? 'text-white' : 'text-p-rose'}`} />
              <div>
                <p className={`font-semibold text-sm ${confirmStep === 'all' && finalConfirm ? 'text-white' : 'text-p-rose'}`}>
                  {getButtonText('all', 'Delete All Data')}
                </p>
                <p className={`text-xs mt-0.5 ${confirmStep === 'all' && finalConfirm ? 'text-white/80' : 'text-p-text-sub'}`}>
                  Wipes everything — transactions, accounts, categories, and budgets.
                </p>
              </div>
            </button>
            
            {confirmStep !== 'none' && !deleting && (
              <button 
                onClick={() => { setConfirmStep('none'); setFinalConfirm(false); }} 
                className="mt-2 text-sm text-p-text-sub hover:text-p-text transition-colors"
              >
                Cancel
              </button>
            )}
          </div>

          {deleting && (
            <p className="text-center text-sm text-p-text-sub mt-4 animate-pulse">Deleting…</p>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
