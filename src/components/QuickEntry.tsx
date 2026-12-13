import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowLeft, ChevronDown, ChevronRight, Delete, Wallet, PencilLine } from 'lucide-react';
import './entry-design.css';
import { useEntryViewport } from '../lib/hooks/useEntryViewport';
import CategoryPicker from './CategoryPicker';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useAccounts, useCategories } from '../lib/hooks/queries';
import { enterAmount, parseMinorUnits, writeNote } from '../lib/ledger';
import { refreshLedger, savePosting } from '../lib/transactions';
import { useOwnerPreferences, useOwnerStore, type ExpenseDraft } from '../lib/ownerPreferences';
import { useUIStore } from '../stores/useUIStore';
import { useRecentGroups } from '../lib/hooks/useLedger';
import { CategoryIcon } from './PhaseUI';
import { rankCategories } from '../lib/quickCategories';
import { formatCurrency } from '../lib/utils';
import { isDemo } from '../lib/owner';

const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'Backspace'];

export default function QuickEntry({ request }: { request: Partial<ExpenseDraft> }) {
  const { data: accounts = [], isPending: accountsLoading } = useAccounts();
  const { data: categories = [], isPending: categoriesLoading } = useCategories();
  const recent = useRecentGroups();
  const { currency, defaultAccountId, closeQuickEntry, openAdvanced, setNotice } = useUIStore();
  const preferences = useOwnerPreferences();
  const update = useOwnerStore(state => state.update);
  const owner = useOwnerStore(state => state.owner);
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<ExpenseDraft>(() => ({
    id: crypto.randomUUID(), amount: '0', accountId: '', categoryId: '', note: '', method: '',
    ...preferences.draft, ...request,
  }));
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState('');
  const closeButton = useRef<HTMLButtonElement>(null);
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  useEntryViewport(panel);
  const focusReturn = useRef<HTMLElement | null>(null);

  const selectableAccounts = [...accounts].sort((a, b) => {
    const priority = [defaultAccountId, preferences.lastAccount];
    const rank = (id: string) => priority.includes(id) ? priority.indexOf(id) : priority.length;
    return rank(a.id) - rank(b.id);
  });
  const chosenAccount = accounts.find(account => account.id === draft.accountId);
  const accountId = chosenAccount?.id ?? selectableAccounts[0]?.id ?? '';
  const ranked = rankCategories(categories, preferences.pinnedCategories, recent.data?.categories ?? []);
  const knownCategory = categories.find(category => category.id === draft.categoryId);
  const recentCategory = recent.data?.categories.find(id => categories.some(category => category.id === id));
  const categoryId = knownCategory?.id ?? recentCategory ?? '';
  const selected = categories.find(category => category.id === categoryId);
  const categoryTiles = ranked.slice(0, 4);
  if (selected && !categoryTiles.includes(selected)) categoryTiles[categoryTiles.length - 1] = selected;

  const amount = parseMinorUnits(draft.amount);
  const visibleAmount = `${currency}${draft.amount}`;
  const saveLabel = amount ? formatCurrency(amount, currency, true) : visibleAmount;
  const merchants = new Map<string, number>();
  for (const note of recent.data?.merchantSuggestions ?? []) {
    if (note.length <= 80) {
      merchants.set(note, (merchants.get(note) ?? 0) + 1);
    }
  }
  const suggestedNotes = [...merchants].sort((a, b) => b[1] - a[1]).slice(0, 6);

  function updateDraft(changes: Partial<ExpenseDraft>) {
    setDraft(previous => ({ ...previous, ...changes }));
    setError('');
  }

  function keypress(key: string) {
    if (saving.current) return;
    if (preferences.haptics && 'vibrate' in navigator) navigator.vibrate(8);
    setDraft(previous => ({ ...previous, amount: enterAmount(previous.amount, key) }));
    setError('');
  }

  useEffect(() => {
    update({ draft });
  }, [draft, update]);

  async function save() {
    if (!amount || !accountId || !categoryId || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    const created = new Date().toISOString();
    try {
      await savePosting({
        id: draft.id, user_id: owner, amount_cents: amount, type: 'expense',
        occurred_at: created, created_at: created, account_id: accountId, category_id: categoryId,
        debt_id: null, note: writeNote(draft.note, { method: draft.method.trim() ? [draft.method.trim()] : [] }),
      }, true);
      update({ draft: undefined, lastAccount: accountId });
      setNotice({
        text: isDemo ? 'Expense saved on this device.' : 'Expense saved locally. Sync pending.',
        undoBatch: draft.id,
        undoKind: 'expense',
      });
      closeQuickEntry();
      void refreshLedger(queryClient);
    } catch {
      setError('Could not save. Check your account and category, then try again.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog.Root open onOpenChange={open => { if (!open && !saving.current) closeQuickEntry(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="phase-overlay quick-overlay" />
        <Dialog.Content className="phase-entry quick-entry" ref={setPanel}
          onOpenAutoFocus={event => {
            focusReturn.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            event.preventDefault();
            closeButton.current?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={event => { event.preventDefault(); focusReturn.current?.focus({ preventScroll: true }); }}
          onKeyDown={event => {
            if (!panel?.contains(event.target as Node) || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
            if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable]')) return;
            if (keys.includes(event.key)) { event.preventDefault(); keypress(event.key); }
          }}>
          <form className="phase-entry-shell quick-entry-form" onSubmit={event => { event.preventDefault(); void save(); }}>
            <header className="phase-header phase-entry-header">
              <button ref={closeButton} type="button" className="phase-icon-button" onClick={closeQuickEntry} disabled={busy} aria-label="Back"><ArrowLeft size={21} aria-hidden="true" /></button>
              <Dialog.Title className="phase-grow">Quick expense</Dialog.Title>
              <button className="phase-link" type="button" disabled={busy}
                onClick={() => openAdvanced({ ...draft, accountId, categoryId })}>Advanced</button>
            </header>
            <Dialog.Description className="sr-only">Use the keypad and choose a category and payment account.</Dialog.Description>
            <div className="quick-scroll">
              <div className="phase-entry-amount">
                <output className="phase-money" aria-label="Expense amount" aria-live="polite" data-long={visibleAmount.length > 9}>{visibleAmount}</output>
              </div>
              <section aria-labelledby="quick-category">
                <div className="phase-between">
                  <h2 id="quick-category">Category</h2>
                  {!!ranked.length && <CategoryPicker categories={ranked} value={categoryId} onChange={id => updateDraft({ categoryId: id })}>
                    <button type="button" className="phase-link" disabled={busy}>All categories <ChevronRight size={16} aria-hidden /></button>
                  </CategoryPicker>}
                </div>
                <div className="phase-four">
                  {categoryTiles.map(category => <button key={category.id} type="button" aria-pressed={category.id === categoryId} className="phase-tile"
                    title={category.name ?? undefined} onClick={() => updateDraft({ categoryId: category.id })}>
                    <CategoryIcon {...category} /><span>{category.name}</span>
                  </button>)}
                </div>
                {!ranked.length ? <p className="phase-muted">{categoriesLoading ? 'Loading categories…' : <Link to="/accounts?manage=categories" onClick={closeQuickEntry} className="phase-link">Set up categories</Link>}</p>
                  : !categoryId ? <p className="phase-muted">Choose a category to save.</p>
                  : (selected?.name?.length ?? 0) > 9 && <p className="quick-selected">{selected?.name}</p>}
              </section>
              {accounts.length ? <label className="quick-line">
                <Wallet size={18} aria-hidden /><span>Payment account</span>
                <select aria-label="Payment account" value={accountId} onChange={event => updateDraft({ accountId: event.target.value })}>
                  {selectableAccounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
                </select>
                <ChevronDown size={16} aria-hidden />
              </label> : <p className="phase-muted">{accountsLoading ? 'Loading accounts…' : <Link to="/accounts?panel=accounts" onClick={closeQuickEntry} className="phase-link">Set up an account</Link>}</p>}
              <label className="quick-line">
                <PencilLine size={18} aria-hidden />
                <input type="text" maxLength={512} list="quick-merchants" autoComplete="off" placeholder="Add note (optional)"
                  aria-label="Note" value={draft.note} onChange={event => updateDraft({ note: event.target.value })} />
              </label>
              <datalist id="quick-merchants">{suggestedNotes.map(([note]) => <option value={note} key={note} />)}</datalist>
              <div className="phase-entry-footer">
                <details className="quick-entry-details">
                  <summary className="phase-link">{draft.method ? 'Payment method · ' + draft.method : 'Add payment method'}</summary>
                  <input className="phase-field" maxLength={40} aria-label="Payment method" placeholder="e.g. UPI or card" value={draft.method}
                    onChange={event => updateDraft({ method: event.target.value })} />
                </details>
                <button type="button" className="phase-link" disabled={busy} onClick={() => { update({ draft: undefined }); closeQuickEntry(); }}>Discard draft</button>
              </div>
              <div className="phase-keypad" aria-label="Amount keypad">
                {keys.map(key => <button key={key} type="button" aria-label={key === '.' ? 'Decimal point' : key} disabled={busy} onClick={() => keypress(key)}>
                  {key === 'Backspace' ? <Delete size={26} strokeWidth={1.7} aria-hidden="true" /> : key}
                </button>)}
              </div>
            </div>
            <div className="quick-entry-actions">
              {error && <p className="phase-negative" role="alert">{error}</p>}
              <button className="phase-save" type="submit" disabled={!amount || !accountId || !categoryId || busy}>
                {busy ? 'Saving…' : `Save expense · ${saveLabel}`}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
