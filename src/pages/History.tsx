import './history.css';
import * as Dialog from '@radix-ui/react-dialog';
import { useMemo, useState } from 'react';
import { CalendarDays, Ellipsis, FileSpreadsheet, ListChecks, Search, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { dateRanges, getRangeWindow, shiftCalendarDay, type DateRange } from '../lib/analyticsRange';
import { useLedgerToday } from '../lib/hooks/useAnalyticsData';
import DateRangePicker from '../components/DateRangePicker';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { powerSync } from '../lib/powersync/db';
import { useAccounts, useCategories } from '../lib/hooks/queries';
import { postingTitle, bulkEdit, groupPostings, moveToTrash, postingSelect, refreshLedger, withSmsBadge, type HistoryRow, type LogicalPosting } from '../lib/transactions';
import { localDate, parseMinorUnits, PERSONAL_INCOME, PERSONAL_SPEND, readNote, SIGNED_SPEND } from '../lib/ledger';
import { useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { useUIStore } from '../stores/useUIStore';
import { statementImportEnabled } from '../lib/statements/availability';
import { formatCurrency } from '../lib/utils';
import { PostingRow } from '../components/PhaseUI';
import TransactionDetail from '../components/TransactionDetail';
import TrashPanel from '../components/TrashPanel';
import { sharedActivity } from '../lib/planning/store';
import { useSmsPostingIds } from '../lib/upi/inbox';
import { outstandingByBill } from '../lib/splitObligations';

const noFilters = {
  note: '', min: '', max: '', account: '', category: '', friend: '', tag: '', from: '',
  to: '', type: '', group: '', method: '', sort: 'newest',
};
type Filters = typeof noFilters;
const groupFilters = ['Transfer', 'Payment split', 'Shared expense', 'Single'];
const types = ['Expense', 'Income', 'Transfer', 'Settlement', 'Refund', 'Shared expense', 'Loan', 'Write-off', 'Adjustment'];
const quickTypes = [['', 'All'], ['Expense', 'Expenses'], ['Income', 'Income'], ['Shared expense', 'Split']];
const filterLabels: Record<string, string> = { Transfer: 'Transfers', Loan: 'Loans', Settlement: 'Settlements', SMS: 'SMS Imported' };
const statementTypes = ['Unresolved', 'Reimbursement', 'Reversal', 'Savings movement', 'Investment movement',
  'Money lent', 'Money borrowed', 'Loan repayment', 'Verification', 'Gift'];
const PAGE_SIZE = 35;

function readFilters(owner: string): Filters {
  try {
    const saved: Partial<Filters> = JSON.parse(sessionStorage.getItem('expense-history-' + owner) ?? '{}');
    return { ...noFilters, ...Object.fromEntries(Object.entries(saved).filter(([key, value]) => key in noFilters && typeof value === 'string')) };
  } catch { return noFilters; }
}

async function loadHistory(owner: string) {
  return powerSync.readTransaction(async tx => {
    const rows = await tx.getAll<HistoryRow>(postingSelect.replace('SELECT t.*,',
    `SELECT t.*, CASE WHEN ${PERSONAL_SPEND} THEN ${SIGNED_SPEND} ELSE 0 END AS personal_spend,
    CASE WHEN ${PERSONAL_INCOME} THEN t.amount_cents ELSE 0 END AS personal_income,`) +
    ' WHERE t.user_id=? AND julianday(t.occurred_at) IS NOT NULL ORDER BY julianday(t.occurred_at) DESC,t.id', [owner]);
    const entries = await sharedActivity(tx, owner);
    const friends = new Map((await tx.getAll<{id: string; name: string}>('SELECT id,name FROM friends WHERE user_id=?', [owner]))
      .map(row => [row.id, row.name]));
    const people = new Map(entries.map(row => [row.id, [...new Set([...row.entry.paid, ...row.entry.shares].map(part => friends.get(part.person)).filter(Boolean))].join(' ')]));
    for (const row of rows) {
      const fields = readNote(row.note).fields;
      const id = fields['shared-personal']?.[0] ?? fields['shared-cash']?.[0] ?? fields['shared-settlement']?.[0];
      if (id && people.has(id)) row.friend = people.get(id);
    }
    return groupPostings(rows, new Map(entries.map(row => [row.id, row.entry])), outstandingByBill(entries));
  });
}

function compareText(haystack: string | undefined | null, needle: string) {
  return (haystack ?? '').toLocaleLowerCase().includes(needle.trim().toLocaleLowerCase());
}

function matches(group: LogicalPosting, filters: Filters) {
  const day = localDate(new Date(group.representative.occurred_at));
  const minimum = filters.min ? parseMinorUnits(filters.min) : 0;
  const maximum = filters.max ? parseMinorUnits(filters.max) : Infinity;
  if (minimum === null || maximum === null || group.amount < minimum || group.amount > maximum) return false;
  if (filters.type && (filters.type === 'SMS' ? !group.badges.includes('SMS') :
    filters.type === 'Expense' ? !['Expense', 'Shared expense'].includes(group.type) :
    filters.type === 'Loan' ? !['Loan', 'Money lent', 'Money borrowed'].includes(group.type) :
    filters.type === 'Settlement' ? !['Settlement', 'Loan repayment'].includes(group.type) : group.type !== filters.type)) return false;
  if (filters.from && day < filters.from || filters.to && day > filters.to) return false;
  const kind = group.id.startsWith('payment:') ? 'Payment split' : group.id.startsWith('shared:') || group.id.startsWith('planning:') ? 'Shared expense'
    : group.type === 'Transfer' ? 'Transfer' : 'Single';
  if (filters.group && kind !== filters.group) return false;
  return group.legs.some(row => {
    const { text, fields } = readNote(row.note);
    return compareText(text, filters.note) || compareText(fields.merchant?.join(' '), filters.note) ||
      compareText(fields['stmt-name']?.[0], filters.note) || compareText(row.category_name, filters.note);
  })
    && group.legs.some(row => !filters.account || row.account_id === filters.account)
    && group.legs.some(row => !filters.category || row.category_id === filters.category)
    && group.legs.some(row => compareText(row.friend, filters.friend))
    && group.legs.some(row => compareText(readNote(row.note).fields.tag?.join(' '), filters.tag))
    && group.legs.some(row => compareText(readNote(row.note).fields.method?.join(' '), filters.method));
}

function dayTotals(groups: LogicalPosting[]) {
  return groups.reduce((total, group) => {
    for (const row of group.legs) {
      total.income += row.personal_income ?? 0;
      total.expense += row.personal_spend ?? 0;
    }
    return total;
  }, { income: 0, expense: 0 });
}

export default function History() {
  const owner = useOwnerStore(state => state.owner);
  const [params, setParams] = useSearchParams();
  const day = params.get('day') ?? '';
  const { masked } = useOwnerPreferences();
  const { currency, setNotice } = useUIStore();
  const [storedFilters, setFilters] = useState(() => readFilters(owner));
  const filters = useMemo(() => day ? { ...noFilters, from: day, to: day } : storedFilters, [day, storedFilters]);
  const [count, setCount] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<string[]>([]);
  const [selectionMode, setSelectionMode] = useState(false);
  const [detail, setDetail] = useState<LogicalPosting | null>(null);
  const [action, setAction] = useState<'edit' | 'delete' | null>(null);
  const [category, setCategory] = useState('');
  const [tag, setTag] = useState('');
  const [showTrash, setShowTrash] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const { data: accounts = [] } = useAccounts(true);
  const { data: categories = [] } = useCategories();
  const history = useQuery({ queryKey: ['transactions', 'history', owner], queryFn: () => loadHistory(owner) });
  const { data: smsPostingIds } = useSmsPostingIds();
  const client = useQueryClient();

  function update(next: Filters) {
    if (day) setParams({}, { replace: true });
    setFilters(next);
    setCount(PAGE_SIZE);
    setSelected([]);
    try { sessionStorage.setItem('expense-history-' + owner, JSON.stringify({ ...next, min: '', max: '' })); } catch { /* Session storage is optional. */ }
  }

  const today = useLedgerToday();
  const period = dateRanges.find(({ value }) => {
    if (value === 'all' && !filters.from && !filters.to) return true;
    const window = getRangeWindow(value, 0, today);
    return (window.startDay ?? '') === filters.from && window.endDay === filters.to;
  })?.value;

  const extraType = !quickTypes.some(([type]) => type === filters.type);
  const constraints = Object.keys(noFilters).filter(key => !['note', 'from', 'to', 'type'].includes(key)
    && filters[key as keyof Filters] !== noFilters[key as keyof Filters]);
  const activeCount = constraints.length + Number(extraType) + Number(!period);
  const formattedDay = (value: string) => new Date(value + 'T12:00:00').toLocaleDateString('en-GB', { dateStyle: 'medium' });

  function changePeriod(value: DateRange) {
    const window = getRangeWindow(value, 0, today);
    update({ ...filters, from: window.startDay ?? '', to: value === 'all' ? '' : window.endDay });
  }

  function toggleSelection() {
    setSelectionMode(!selectionMode);
    setSelected([]);
    setAction(null);
    setActionsOpen(false);
  }

  const sorted = useMemo(() => {
    const filtered = (history.data ?? []).map(group => withSmsBadge(group, smsPostingIds))
      .filter(group => matches(group, masked ? { ...filters, min: '', max: '' } : filters));
    if (!masked && filters.sort === 'largest') return filtered.sort((a, b) => b.amount - a.amount);
    if (!masked && filters.sort === 'smallest') return filtered.sort((a, b) => a.amount - b.amount);
    return filters.sort === 'oldest' ? filtered.reverse() : filtered;
  }, [history.data, filters, masked, smsPostingIds]);
  const totals = new Map<string, LogicalPosting[]>();
  for (const group of sorted) {
    const key = localDate(new Date(group.representative.occurred_at));
    if (!totals.has(key)) totals.set(key, []);
    totals.get(key)!.push(group);
  }
  const chronological = masked || ['newest', 'oldest'].includes(filters.sort);
  const visibleDays = new Map<string, LogicalPosting[]>();
  for (const group of sorted.slice(0, count)) {
    const key = chronological ? localDate(new Date(group.representative.occurred_at)) : '';
    if (!visibleDays.has(key)) visibleDays.set(key, []);
    visibleDays.get(key)!.push(group);
  }

  const input = (key: keyof Filters, label: string, type = 'text') => <label>{label}<input className="phase-field" type={type}
    inputMode={key === 'min' || key === 'max' ? 'decimal' : undefined} value={filters[key]} onChange={event => update({ ...filters, [key]: event.target.value })} /></label>;
  const select = (key: keyof Filters, label: string, values: Array<[string, string]>) => <label>{label}<select className="phase-field"
    value={filters[key]} onChange={event => update({ ...filters, [key]: event.target.value })}>{values.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>;

  async function apply() {
    setError('');
    setWorking(true);
    try {
      if (action === 'delete') {
        const batch = await moveToTrash(owner, selected);
        setNotice({ text: `Moved ${selected.length} to Trash.`, undoBatch: batch });
      } else {
        await bulkEdit(owner, selected, category, tag.trim());
        setNotice({ text: 'Transactions updated.' });
      }
      setSelected([]);
      setAction(null);
      await refreshLedger(client);
    } catch {
      setError('Could not complete the action. Review the selection and try again.');
    } finally { setWorking(false); }
  }

  return <div className="phase-page phase-history">
    <header className="phase-header history-header">
      <h1 className="phase-grow">History</h1>
      {!showTrash && <DateRangePicker value={period} onChange={changePeriod} onCustom={() => setFiltersOpen(true)} />}
      <button type="button" className="phase-icon-button" aria-label="More transaction actions"
        aria-expanded={actionsOpen} aria-controls="history-actions" onClick={() => setActionsOpen(open => !open)}><Ellipsis size={20} aria-hidden="true" /></button>
    </header>
    <div id="history-actions" hidden={!actionsOpen} className="phase-card history-actions" aria-label="More transaction actions">
      <Link className="phase-chip" to="/calendar"><CalendarDays size={16} aria-hidden="true" /> Calendar</Link>
      {statementImportEnabled && <Link className="phase-chip" to="/statements?view=inbox"><FileSpreadsheet size={16} aria-hidden="true" /> Statement inbox</Link>}
      {!showTrash && <button type="button" className="phase-chip" onClick={toggleSelection}><ListChecks size={16} aria-hidden="true" />{selectionMode ? 'Done selecting' : 'Select transactions'}</button>}
      <button type="button" className="phase-chip" onClick={() => { setShowTrash(!showTrash); setActionsOpen(false); }}><Trash2 size={16} aria-hidden="true" />{showTrash ? 'Transactions' : 'Trash'}</button>
    </div>
    {showTrash ? <><button type="button" className="phase-chip" onClick={() => setShowTrash(false)}>Back to transactions</button><TrashPanel /></> : <>
      <div className="history-toolbar">
        <div className="history-search">
          <label className="history-search-field">
            <Search size={17} aria-hidden="true" /><span className="sr-only">Search notes, merchants or categories</span>
            <input className="phase-field" type="search" placeholder="Search transactions" value={filters.note}
              onChange={event => update({ ...filters, note: event.target.value })} />
          </label>
          <button type="button" id="history-filter-trigger" className="history-filter-button" aria-haspopup="dialog"
            onClick={() => setFiltersOpen(true)}><SlidersHorizontal size={18} aria-hidden /> Filters{activeCount ? ` (${activeCount})` : ''}</button>
        </div>
        <div className="history-types" role="group" aria-label="Transaction types">
          {quickTypes.map(([value, label]) => <button type="button" key={value} aria-pressed={filters.type === value}
            onClick={() => update({ ...filters, type: value })}>{label}</button>)}
        </div>
        {activeCount > 0 && <div className="history-constraints">
          <button type="button" onClick={() => setFiltersOpen(true)}>
            {[extraType && (filterLabels[filters.type] ?? filters.type), !period && (filters.from === filters.to ? formattedDay(filters.from)
              : [filters.from ? formattedDay(filters.from) : 'Start', filters.to ? formattedDay(filters.to) : 'Latest'].join(' – ')),
              constraints.length > 0 && constraints.map(key => key === 'sort' ? filters.sort + ' first' : key).join(', ')].filter(Boolean).join(' · ')}
          </button>
          <button type="button" className="phase-link" onClick={() => update({ ...noFilters, note: filters.note })}>Clear</button>
        </div>}
        <Dialog.Root open={filtersOpen} onOpenChange={setFiltersOpen}>
        <Dialog.Portal>
        <Dialog.Overlay className="phase-overlay" />
        <Dialog.Content className="phase-dialog history-filters" onCloseAutoFocus={event => {
          event.preventDefault();
          document.getElementById('history-filter-trigger')?.focus({ preventScroll: true });
        }}>
          <div className="phase-between">
            <Dialog.Title>Filters</Dialog.Title>
            <Dialog.Close className="phase-icon-button" aria-label="Close filters"><X size={19} /></Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">Filter and sort transactions. Results update as you make changes.</Dialog.Description>
          <div className="phase-form-grid history-filter-scroll">
            {select('type', 'Type', [['', 'Any type'], ...(statementImportEnabled ? [...types, ...statementTypes, 'SMS'] : [...types, 'SMS'])
              .map(type => [type, filterLabels[type] ?? type] as [string, string])])}
            {select('sort', 'Sort', [['newest', 'Newest'], ['oldest', 'Oldest'], ...(!masked ? [['largest', 'Largest'], ['smallest', 'Smallest']] as Array<[string, string]> : [])])}
            {!masked && <>{input('min', 'Minimum amount')}{input('max', 'Maximum amount')}</>}
            <label className="phase-full-width">Calendar month<input className="phase-field" type="month" aria-label="Calendar month"
              value={filters.from.endsWith('-01') && filters.to && shiftCalendarDay(filters.to, 1).endsWith('-01') && filters.from.slice(0,7) === filters.to.slice(0,7) ? filters.from.slice(0,7) : ''}
              onChange={event => {
                const key = event.target.value;
                const [year, month] = key.split('-').map(Number);
                const last = key ? new Date(Date.UTC(year, month, 0)).toISOString().slice(0,10) : '';
                update({ ...filters, from: key ? key + '-01' : '', to: last });
              }} /></label>
            {input('from', 'From date', 'date')}{input('to', 'Through date', 'date')}
            {select('category', 'Category', [['', 'Any category'], ...categories.map(row => [row.id, row.name] as [string, string])])}
            {select('account', 'Account', [['', 'Any account'], ...accounts.map(row => [row.id, row.name] as [string, string])])}
            {select('group', 'Group', [['', 'Any group'], ...groupFilters.map(type => [type, type] as [string, string])])}
            {input('friend', 'Friend')}{input('tag', 'Tag')}{input('method', 'Payment method')}
            {filters.from && filters.to && filters.from > filters.to && <p role="alert" className="phase-full-width phase-negative">The end date must be on or after the start date.</p>}
          </div>
          <div className="phase-between history-filter-actions">
            <button type="button" className="phase-link" onClick={() => update(noFilters)}>Clear filters</button>
            <Dialog.Close type="button" className="phase-save">Show results ({sorted.length})</Dialog.Close>
          </div>
        </Dialog.Content>
        </Dialog.Portal>
        </Dialog.Root>
        {selectionMode && <div className="phase-actions" aria-label="Selection actions">
          <span className="phase-muted" role="status">{selected.length} selected</span>
          <button type="button" className="phase-chip" onClick={toggleSelection}>Done selecting</button>
          {!!selected.length && <><button className="phase-chip" onClick={() => setAction('edit')}>Change category or tag</button>
            <button className="phase-chip phase-negative" onClick={() => setAction('delete')}>Move selected to Trash</button></>}
        </div>}
      </div>
      {action && <div className="phase-card">
        <h2>{action === 'delete' ? 'Confirm moving to Trash' : 'Confirm bulk change'}</h2>
        <p>{selected.length} selected transactions. Linked postings are handled together.</p>
        <ul className="phase-muted">{sorted.filter(group => selected.includes(group.id)).slice(0, 8).map(group => <li key={group.id}>{postingTitle(group)}</li>)}</ul>
        {action === 'edit' && <div className="phase-form-grid mt-2">
          <label>Category<select className="phase-field" value={category} onChange={event => setCategory(event.target.value)}>
            <option value="">Keep category</option>{categories.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}</select></label>
          <label>Add tag<input className="phase-field" maxLength={40} value={tag} onChange={event => setTag(event.target.value)} /></label>
        </div>}
        <div className="phase-actions"><button className="phase-chip" disabled={working} onClick={() => { setAction(null); setError(''); }}>Cancel</button>
          <button className="phase-chip" disabled={working || !selected.length || (action === 'edit' && !category && !tag.trim())} onClick={() => void apply()}>Confirm</button></div>
        {error && <p role="alert" className="phase-negative">{error}</p>}
      </div>}
      {history.isPending ? <p className="phase-section" role="status">Loading History…</p> : history.isError
        ? <p className="phase-section" role="alert">Could not load History. <button className="phase-link" onClick={() => void history.refetch()}>Retry</button></p>
        : !sorted.length ? <div className="phase-section workspace-empty"><h2>No matching transactions.</h2>
          {Object.keys(filters).some(key => filters[key as keyof Filters] !== noFilters[key as keyof Filters]) &&
            <button type="button" className="phase-link" onClick={() => update(noFilters)}>Reset search and filters</button>}
        </div> : null}
      {[...visibleDays].map(([day, groups]) => {
        const subtotal = dayTotals(totals.get(day) ?? []);
        return <section className="history-day" key={day || 'amount'}>
          {!!day && <div className="phase-between history-day-header"><h2>{day === localDate(today) ? 'Today' : day === shiftCalendarDay(localDate(today), -1) ? 'Yesterday' : formattedDay(day)}</h2>
            {!masked && <span className="phase-muted">{formatCurrency(subtotal.income, currency, true)} in · {formatCurrency(subtotal.expense, currency, true)} spent</span>}</div>}
          {groups.map(group => <div className="flex items-center gap-2" key={group.id}>
            {selectionMode && <label className="phase-icon-button"><input type="checkbox" disabled={!group.editable} checked={selected.includes(group.id)}
              aria-label={'Select ' + postingTitle(group)} onChange={event => setSelected(event.target.checked ? [...selected, group.id] : selected.filter(id => id !== group.id))} /></label>}
            <PostingRow group={group} currency={currency} onOpen={() => setDetail(group)} />
          </div>)}
        </section>;
      })}
      {sorted.length > count && <button className="phase-chip mt-3" onClick={() => setCount(count + PAGE_SIZE)}>Load more</button>}
    </>}
    {detail && <TransactionDetail group={detail} onClose={() => setDetail(null)} />}
  </div>;
}
