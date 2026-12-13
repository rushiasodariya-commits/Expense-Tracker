import { useState, type ReactElement } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, Search, Tag } from 'lucide-react';
import type { Database } from '../lib/powersync/schema';
import { EntryDialog } from './EntryDialog';
import { CategoryIcon } from './PhaseUI';

export default function CategoryPicker({ categories, value, onChange, allowNone = false, children }: {
  categories: Database['categories'][]; value: string; onChange: (id: string) => void;
  allowNone?: boolean; children: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const query = search.trim().toLocaleLowerCase();
  const matches = categories.filter(category => !query || category.name?.toLocaleLowerCase().includes(query));

  return <Dialog.Root open={open} onOpenChange={next => { setOpen(next); setSearch(''); }}>
    <Dialog.Trigger asChild>{children}</Dialog.Trigger>
    {open && <EntryDialog picker title="Choose category" description="Search by name or choose a category from the list.">
      <label className="entry-search">
        <Search aria-hidden size={18} />
        <input type="search" aria-label="Search categories" placeholder="Search categories" autoComplete="off"
          value={search} onChange={event => setSearch(event.target.value)} />
      </label>
      <div className="entry-scroll" key={query}>
        {allowNone && !query && <button type="button" className="entry-choice" aria-pressed={!value}
          onClick={() => { onChange(''); setOpen(false); }}>
          <Tag aria-hidden size={20} /><span>No category</span>{!value && <Check size={18} aria-hidden />}
        </button>}
        {!matches.length && <p className="phase-muted" role="status">No matching categories.</p>}
        {matches.map(category => <button type="button" key={category.id} className="entry-choice"
          aria-pressed={value === category.id} onClick={() => { onChange(category.id); setOpen(false); }}>
          <CategoryIcon {...category} /><span>{category.name}</span>{value === category.id && <Check size={18} aria-hidden />}
        </button>)}
      </div>
    </EntryDialog>}
  </Dialog.Root>;
}
