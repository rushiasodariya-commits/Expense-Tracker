import { useState, useRef } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X, Tag } from 'lucide-react';
import { useCategories } from '../../lib/hooks/queries';
import { useMutations } from '../../lib/hooks/mutations';
import { CATEGORY_ICONS, CAT_COLORS } from '../../lib/constants';

export default function CategoryManager({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: categories } = useCategories();
  const { addCategory, updateCategory, deleteCategory } = useMutations();
  const [error, setError] = useState('');

  // Add-new state
  const [name, setName] = useState('');
  const [iconIdx, setIconIdx] = useState(0);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  // Edit state — null means not editing
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editIconIdx, setEditIconIdx] = useState(0);
  const [editSaving, setEditSaving] = useState(false);

  const startEdit = (c: any) => {
    setEditingId(c.id);
    setEditName(c.name);
    const idx = CATEGORY_ICONS.findIndex(i => i.name === c.icon);
    setEditIconIdx(idx >= 0 ? idx : 0);
  };

  const cancelEdit = () => { setEditingId(null); setEditName(''); setEditIconIdx(0); };

  const handleSaveEdit = async () => {
    if (!editName || !editingId || editSaving) return;
    setEditSaving(true);
    try {
      await updateCategory.mutateAsync({
        id: editingId,
        name: editName,
        icon: CATEGORY_ICONS[editIconIdx].name
      });
      cancelEdit();
    } catch { setError('Could not save the category.'); }
    finally { setEditSaving(false); }
  };

  const handleAdd = async () => {
    if (!name || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await addCategory.mutateAsync({
        name,
        icon: CATEGORY_ICONS[iconIdx].name
      });
      setName('');
    } catch { setError('Could not add the category.'); }
    finally { savingRef.current = false; setSaving(false); }
  };

  const handleDelete = async (id: string, isDefault: number, e: any) => {
    e.stopPropagation();
    if (isDefault) return alert('Cannot delete the default uncategorized category.');
    if (!confirm('Delete this category? Transactions using it will become Uncategorized.')) return;
    
    // Find the default Uncategorized category ID
    const uncat = categories?.find((c: any) => Number(c.is_default_uncategorized) === 1);
    try {
      if (!uncat) throw new Error('The default category is unavailable.');
      await deleteCategory.mutateAsync({ id, fallbackId: uncat.id });
      if (editingId === id) cancelEdit();
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not delete the category.'); }
  };

  return (
    <Dialog.Root open={open} onOpenChange={v => !v && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm animate-in fade-in" />
        <Dialog.Content className="fixed bottom-0 left-0 right-0 z-50 p-sheet settings-manager overflow-y-auto animate-in slide-in-from-bottom duration-300">
          <Dialog.Description className="sr-only">Manage spending categories.</Dialog.Description>
          <div className="settings-manager-title">
            <Dialog.Title className="text-lg font-bold flex items-center gap-2">
              <Tag size={20} className="text-p-primary" /> Categories
            </Dialog.Title>
            <Dialog.Close aria-label="Close categories" className="phase-icon-button">
              <X size={16} className="text-p-text-sub" />
            </Dialog.Close>
          </div>
          {error && <p role="alert" className="phase-negative">{error}</p>}

          {/* Existing chips — tap to edit */}
          <div className="flex flex-wrap gap-2 mb-4">
            {(!categories || categories.length === 0) && <p className="text-sm text-p-text-sub py-2">No categories yet.</p>}
            {categories?.map((c: any, idx: number) => {
              const col = CAT_COLORS[idx % CAT_COLORS.length];
              const IconEntry = CATEGORY_ICONS.find(i => i.name === c.icon);
              const IconEl = IconEntry?.Icon;
              const isEditing = editingId === c.id;
              const isUncat = Number(c.is_default_uncategorized) === 1;
              return (
                <div key={c.id}
                  className={`flex items-center gap-1.5 pl-2.5 pr-2 py-1.5 rounded-full border text-sm font-medium transition-all ${
                    isEditing ? 'ring-2 ring-white/40 scale-105' : !isUncat ? 'cursor-pointer hover:brightness-125' : ''
                  }`}
                  style={{ background: col.bg, color: col.text, borderColor: isEditing ? 'white' : col.border }}
                >
                  {isUncat ? c.name : <button type="button" className="inline-flex min-h-11 items-center gap-1.5" aria-label={`Edit ${c.name} category`} onClick={() => startEdit(c)}>
                    {IconEl && <IconEl size={13} aria-hidden="true" />}{c.name}
                  </button>}
                  {!isUncat && (
                    <button aria-label={`Delete ${c.name} category`} onClick={(e) => void handleDelete(c.id, c.is_default_uncategorized, e)} className="inline-flex min-h-11 min-w-11 items-center justify-center hover:opacity-60 transition-opacity">
                      <X size={12} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {/* Edit panel — appears when a chip is tapped */}
          {editingId && (
            <div className="mb-4 p-4 rounded-2xl bg-p-surface border border-p-primary-border flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-p-primary uppercase tracking-widest">Edit Category</p>
                <button aria-label="Cancel category edit" onClick={cancelEdit} className="phase-icon-button"><X size={14} aria-hidden="true" /></button>
              </div>
              <input aria-label="Category name" value={editName} onChange={e => setEditName(e.target.value)} placeholder="Category name…" className="p-input" />
              <div>
                <p className="text-xs text-p-text-sub mb-2">Choose an icon</p>
                <div className="settings-manager-icons">
                  {CATEGORY_ICONS.map(({ name: n, Icon }, i) => (
                    <button key={n} aria-label={n} aria-pressed={editIconIdx === i} onClick={() => setEditIconIdx(i)}
                      className={`flex items-center justify-center h-10 w-10 rounded-2xl border transition-all ${
                        editIconIdx === i ? 'bg-p-primary-dim border-p-primary-border text-p-primary scale-110' : 'bg-p-bg border-p-outline text-p-text-sub hover:text-p-text'
                      }`}
                    >
                      <Icon size={18} />
                    </button>
                  ))}
                </div>
              </div>
              <button onClick={handleSaveEdit} disabled={editSaving || !editName} className="p-btn-primary">
                {editSaving ? 'Saving…' : 'Save Changes'}
              </button>
            </div>
          )}

          <div className="border-t border-p-outline pt-5 flex flex-col gap-4">
            <p className="text-xs font-semibold text-p-text-sub uppercase tracking-widest">New Category</p>
            <input aria-label="New category name" value={name} onChange={e => setName(e.target.value)} placeholder="Category name…" className="p-input" />

            {/* Icon picker grid */}
            <div>
              <p className="text-xs text-p-text-sub mb-2">Choose an icon</p>
              <div className="settings-manager-icons">
                {CATEGORY_ICONS.map(({ name: n, Icon }, i) => (
                  <button
                    key={n}
                    aria-label={n}
                    aria-pressed={iconIdx === i}
                    onClick={() => setIconIdx(i)}
                    className={`flex items-center justify-center h-10 w-10 rounded-2xl border transition-all ${
                      iconIdx === i
                        ? 'bg-p-primary-dim border-p-primary-border text-p-primary scale-110'
                        : 'bg-p-bg border-p-outline text-p-text-sub hover:text-p-text hover:border-p-outline-focus'
                    }`}
                  >
                    <Icon size={18} />
                  </button>
                ))}
              </div>
            </div>

            <button onClick={handleAdd} disabled={saving || !name} className="p-btn-primary">
              {saving ? 'Saving…' : 'Add Category'}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
