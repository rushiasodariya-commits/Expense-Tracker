import { useState, useRef } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X, Tag, Plus, Pencil, Trash2, ArrowLeft } from 'lucide-react';
import { useCategories } from '../../lib/hooks/queries';
import { useMutations } from '../../lib/hooks/mutations';
import { CATEGORY_ICONS } from '../../lib/constants';

export default function CategoryManager({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: categories } = useCategories();
  const { addCategory, updateCategory, deleteCategory } = useMutations();
  const [error, setError] = useState('');

  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState('');
  const query = search.trim().toLocaleLowerCase();
  const matches = categories?.filter(item => !query || item.name?.toLocaleLowerCase().includes(query));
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
    setError('');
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
      setSearch('');
      setAdding(false);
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

  const selecting = editingId !== null || adding;
  const selectedIcon = editingId ? editIconIdx : iconIdx;
  const busy = saving || editSaving;
  function back() {
    cancelEdit();
    setAdding(false);
    setError('');
  }

  return (
    <Dialog.Root open={open} onOpenChange={v => { if (!v) { back(); setSearch(''); onClose(); } }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Content className="fixed bottom-0 left-0 right-0 z-50 p-sheet settings-manager category-manager"
          onEscapeKeyDown={event => { if (selecting) { event.preventDefault(); back(); } }}>
          <Dialog.Description className="sr-only">Manage spending categories.</Dialog.Description>
          <div className="settings-manager-title">
            {selecting && <button className="phase-icon-button" aria-label="Back to categories" onClick={back}><ArrowLeft size={19} /></button>}
            <Dialog.Title className="text-lg font-bold flex items-center gap-2 phase-grow">
              {selecting ? (editingId ? 'Edit category' : 'New category') : 'Categories'}
            </Dialog.Title>
            <Dialog.Close aria-label="Close categories" className="phase-icon-button"><X size={18} /></Dialog.Close>
          </div>
          {error && <p role="alert" className="phase-negative">{error}</p>}
          {!selecting ? <>
            <div className="phase-between">
              <input type="search" aria-label="Search categories" placeholder="Search categories" className="phase-field" value={search}
                onChange={event => setSearch(event.target.value)} />
              <button type="button" className="phase-link gap-1" aria-label="Add category" onClick={() => { setAdding(true); setError(''); }}>
                <Plus size={17} /> Add
              </button>
            </div>
            <ul className="category-directory">
              {matches?.map(c => {
                const Icon = CATEGORY_ICONS.find(i => i.name === c.icon)?.Icon ?? Tag;
                const isDefault = Number(c.is_default_uncategorized) === 1;
                return <li key={c.id}>
                  {isDefault ? <span className="category-directory-name"><Icon size={18} />{c.name}<small>Default</small></span> : <>
                    <button type="button" className="category-directory-name" aria-label={`Edit ${c.name} category`} onClick={() => startEdit(c)}>
                      <Icon size={18} /><span>{c.name}</span><Pencil size={15} />
                    </button>
                    <button type="button" className="phase-icon-button" aria-label={`Delete ${c.name} category`}
                      onClick={event => void handleDelete(c.id, Number(c.is_default_uncategorized), event)}><Trash2 size={16} /></button>
                  </>}
                </li>;
              })}
            </ul>
            {!matches?.length && <p className="phase-muted py-3">{query ? 'No matching categories.' : 'No categories yet.'}</p>}
          </> : <form className="category-edit" onSubmit={event => {
            event.preventDefault();
            if (!busy) void (editingId ? handleSaveEdit() : handleAdd());
          }}>
            <label>Category name<input className="phase-field mt-1" aria-label={editingId ? 'Category name' : 'New category name'} required
              value={editingId ? editName : name} onChange={event => (editingId ? setEditName : setName)(event.target.value)} /></label>
            <fieldset>
              <legend className="phase-muted mb-2">Choose an icon</legend>
              <div className="settings-manager-icons">
                {CATEGORY_ICONS.map(({ name: n, Icon }, i) => (
                  <button type="button" key={n} aria-label={n} aria-pressed={selectedIcon === i}
                    onClick={() => (editingId ? setEditIconIdx : setIconIdx)(i)}>
                    <Icon size={19} />
                  </button>
                ))}
              </div>
            </fieldset>
            <button type="submit" disabled={busy || !(editingId ? editName : name).trim()} className="phase-save">
              {busy ? 'Saving…' : editingId ? 'Save Changes' : 'Add Category'}
            </button>
          </form>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
