import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { StatementIssues, StatementMappingFields } from '../components/StatementMapping';
import {
  CategoryField, StatementReviewCard,
  type LinkTarget, type ReviewDecision, type ReviewItem,
} from '../components/StatementReview';
import { useAccounts, useCategories } from '../lib/hooks/queries';
import { localDate, readNote } from '../lib/ledger';
import { useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import {
  commitStatementBatch, inspectStatementDuplicates, loadStatementDuplicateSources, loadStatementLedger, maxStatementBatchSize, readStatementPosting,
  summarizeStatementCash, undoStatementBatch, updateStatementPosting, updateStatementPostings,
} from '../lib/statements/ledger';
import { addStatementRule, readStatementMemory, writeStatementMemory, type StatementMemory } from '../lib/statements/memory';
import {
  detectStatementMapping, parseStatement, readStatement, sanitizeStatementDescription, StatementReadError,
  type StatementIssue, type StatementMapping, type StatementRow, type StatementSheet,
} from '../lib/statements/parser';
import { createStatementCategorizer, type StatementRelationshipEvidence, type StatementRule } from '../lib/statements/suggestions';
import { emptyStatementMapping, isLinkedClassification, relationshipKey, statementAmount } from '../lib/statements/review';
import { isRefundablePosting, refreshLedger, type Posting } from '../lib/transactions';
import { useUIStore } from '../stores/useUIStore';
import './statement-import.css';

const tabs = [['import', 'Import'], ['inbox', 'Inbox'], ['history', 'Import history'], ['rules', 'Merchant rules']] as const;
const filters = [['all', 'All rows'], ['unresolved', 'Unresolved'], ['categorized', 'Reviewed'], ['possible', 'Possible duplicates'], ['exact', 'Exact duplicates']] as const;
const defaultDecision: ReviewDecision = { classification: 'unresolved' };
const pageSize = 24;

function statementRow(posting: Posting): StatementRow {
  const note = readNote(posting.note);
  return {
    sourceRow: 0, date: localDate(new Date(posting.occurred_at)), amountCents: posting.amount_cents,
    direction: posting.type === 'income' || posting.type === 'transfer_in' ? 'credit' : 'debit',
    merchant: note.fields.merchant?.[0] ?? '', description: note.text, method: note.fields.method?.[0],
  };
}

function effectiveRow(item: ReviewItem) {
  return item.decision.included !== false && item.duplicate?.status !== 'exact' &&
    (item.duplicate?.status !== 'possible' || item.decision.allowPossibleDuplicate === true);
}

function creditTotals(postings: Posting[]) {
  const totals = new Map<string, number>();
  for (const posting of postings) {
    const source = readStatementPosting(posting)?.link ?? readNote(posting.note).fields.refund?.[0];
    if (source && posting.type === 'income') totals.set(source, (totals.get(source) ?? 0) + posting.amount_cents);
  }
  return totals;
}

function getImportHistory(postings: Posting[]) {
  const batches = new Map<string, { id: string; count: number; posted: string; first: string; last: string }>();
  for (const posting of postings) {
    const meta = readStatementPosting(posting);
    if (!meta) continue;
    const day = localDate(new Date(posting.occurred_at));
    const batch = batches.get(meta.batchId);
    if (!batch) batches.set(meta.batchId, { id: meta.batchId, count: 1, posted: posting.created_at ?? posting.occurred_at, first: day, last: day });
    else {
      batch.count++;
      if (day < batch.first) batch.first = day;
      if (day > batch.last) batch.last = day;
    }
  }
  return [...batches.values()].sort((first, second) => second.posted.localeCompare(first.posted));
}

function getExistingExpenseTargets(postings: Posting[], owner: string) {
  const existingCreditTotals = creditTotals(postings);
  return postings.flatMap((posting): LinkTarget[] => {
    if (!isRefundablePosting(posting) || readNote(posting.note).fields['shared-personal']?.length) return [];
    const meta = readStatementPosting(posting);
    if (meta && meta.classification !== 'expense' && meta.classification !== 'shared-expense') return [];
    const row = statementRow(posting);
    return [{
      id: posting.id, ownerId: owner, date: row.date, direction: 'debit', amountMinor: row.amountCents, accountId: posting.account_id,
      description: row.description, merchant: row.merchant, categoryId: posting.category_id,
      kind: meta?.classification === 'shared-expense' ? 'shared-expense' : 'expense',
      link: { id: posting.id }, linkedMinor: existingCreditTotals.get(posting.id) ?? 0,
    }];
  });
}

function getDraftExpenseTargets(included: ReviewItem[], owner: string, accountId: string) {
  return included.flatMap((expense): LinkTarget[] => {
    const { row, decision, id } = expense;
    if (row.direction !== 'debit' || (decision.classification !== 'expense' && decision.classification !== 'shared-expense')) return [];
    return [{
      id, ownerId: owner, date: row.date, amountMinor: row.amountCents, direction: 'debit', accountId,
      linkedMinor: 0, description: row.description, merchant: row.merchant || expense.suggestion.merchantName,
      categoryId: decision.categoryId, kind: decision.classification, link: { sourceRow: row.sourceRow },
    }];
  });
}

export default function StatementImport() {
  const owner = useOwnerStore(state => state.owner);
  const { masked } = useOwnerPreferences();
  const currency = useUIStore(state => state.currency);
  const client = useQueryClient();
  const { data: accountRows = [], isError: accountsError, isPending: accountsPending } = useAccounts();
  const { data: categoryRows = [] } = useCategories();
  const accounts = accountRows.filter(account => account.user_id === owner && !account.is_hidden);
  const [params, setParams] = useSearchParams();
  const tab = tabs.find(([value]) => value === params.get('view'))?.[0] ?? 'import';
  const ledger = useQuery({
    queryKey: ['transactions', 'statement-workspace', owner],
    queryFn: () => loadStatementLedger(owner),
    enabled: !!owner && !masked,
  });
  const postings = ledger.data;
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const operation = useRef(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [sheets, setSheets] = useState<StatementSheet[]>([]);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [mapping, setMapping] = useState<StatementMapping>(emptyStatementMapping);
  const [mappedManually, setMappedManually] = useState(false);
  const [result, setResult] = useState<ReturnType<typeof parseStatement>>();
  const [acceptIssues, setAcceptIssues] = useState(false);
  const [acceptCurrency, setAcceptCurrency] = useState(false);
  const [dateRange, setDateRange] = useState({ from: '', through: '' });
  const [account, setAccount] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (reviewing || tab === 'inbox') reviewHeading.current?.focus();
  }, [reviewing, tab]);
  const duplicateQuery = useQuery({
    queryKey: ['transactions', 'statement-duplicate-sources', owner],
    queryFn: () => loadStatementDuplicateSources(owner),
    enabled: !!owner && !masked && reviewing,
  });
  const duplicateSources = duplicateQuery.data;
  const [rows, setRows] = useState<StatementRow[]>([]);
  const [decisions, setDecisions] = useState<Record<string, ReviewDecision>>({});
  const [descriptions, setDescriptions] = useState<Record<string, string>>({});
  const [editingBatch, setEditingBatch] = useState('');
  const [memory, setMemory] = useState(() => readStatementMemory(owner));
  const [search, setSearch] = useState('');
  const [showReviewed, setShowReviewed] = useState(false);
  const searchText = useDeferredValue(search).trim().toLocaleLowerCase();
  const [filter, setFilter] = useState('all');
  const [merchant, setMerchant] = useState('');
  const [page, setPage] = useState(0);
  const [bulkCategory, setBulkCategory] = useState('');
  const [learnBulk, setLearnBulk] = useState(false);
  const sheet = sheets[sheetIndex];
  const accountId = accounts.some(row => row.id === account) ? account : accounts.length === 1 ? accounts[0].id : '';
  const alternateCurrency = currency !== '₹' && currency !== 'INR';
  const reviewCurrency = tab === 'import' ? '₹' : currency;
  const categories = useMemo(() => categoryRows.flatMap(row => row.name && row.user_id === owner ? [{ id: row.id, name: row.name }] : []), [categoryRows, owner]);
  const validatedRows = useMemo(() => (result?.rows ?? []).filter(row =>
    (!dateRange.from || row.date >= dateRange.from) && (!dateRange.through || row.date <= dateRange.through)), [result, dateRange]);
  const categorize = useMemo(() => createStatementCategorizer({ ownerId: owner, categories, ...memory }), [owner, categories, memory]);
  const [duplicateCheck, setDuplicateCheck] = useState<{
    rows: StatementRow[];
    account: string;
    postings: Posting[];
    matches?: Awaited<ReturnType<typeof inspectStatementDuplicates>>;
  }>();
  const duplicatesCurrent = duplicateCheck?.rows === rows && duplicateCheck.account === accountId && duplicateCheck.postings === duplicateSources;
  const matches = duplicatesCurrent ? duplicateCheck?.matches : undefined;
  const duplicatesFailed = duplicatesCurrent && matches === undefined;

  useEffect(() => {
    if (!reviewing || !accountId || !duplicateSources || masked) return;
    let current = true;
    void inspectStatementDuplicates(rows, duplicateSources, accountId, owner).then(found => {
      if (current) setDuplicateCheck({ rows, account: accountId, postings: duplicateSources, matches: found });
    }).catch(() => {
      if (current) setDuplicateCheck({ rows, account: accountId, postings: duplicateSources });
    });
    return () => { current = false; };
  }, [reviewing, accountId, duplicateSources, masked, owner, rows]);

  const draftItems = useMemo(() => rows.map((row, index): ReviewItem => {
    const id = `source:${row.sourceRow}`;
    return { id, row, suggestion: categorize(row), decision: decisions[id] ?? defaultDecision, duplicate: matches?.[index] };
  }), [categorize, rows, decisions, matches]);
  const importedItems = useMemo(() => (postings ?? []).flatMap((posting): ReviewItem[] => {
    const meta = readStatementPosting(posting);
    if (!meta) return [];
    const row = statementRow(posting);
    if (descriptions[posting.id] !== undefined) row.description = descriptions[posting.id];
    return [{
      id: posting.id, row, suggestion: categorize(row), originalClassification: meta.classification,
      decision: decisions[posting.id] ?? { classification: meta.classification, categoryId: posting.category_id, link: meta.link ? { id: meta.link } : undefined },
    }];
  }), [postings, categorize, decisions, descriptions]);
  const inboxItems = useMemo(() => importedItems.filter(item => item.originalClassification === 'unresolved'), [importedItems]);
  const items = tab === 'inbox' ? showReviewed ? importedItems : inboxItems : draftItems;
  const visible = useMemo(() => items.filter(item => {
    if (merchant && item.suggestion.merchantKey !== merchant) return false;
    if (filter === 'exact' || filter === 'possible') {
      if (item.duplicate?.status !== filter) return false;
    } else if (filter === 'categorized' || filter === 'unresolved') {
      if ((item.decision.classification === 'unresolved') !== (filter === 'unresolved')) return false;
    }
    return !searchText || `${item.row.date} ${item.suggestion.merchantName} ${item.row.description}`.toLocaleLowerCase().includes(searchText);
  }), [items, filter, merchant, searchText]);
  const groups = useMemo(() => {
    const values = new Map<string, { label: string; count: number }>();
    for (const { suggestion } of items) {
      if (!suggestion.merchantKey) continue;
      const group = values.get(suggestion.merchantKey);
      if (group) group.count++;
      else values.set(suggestion.merchantKey, { label: suggestion.merchantName || suggestion.merchantKey, count: 1 });
    }
    return [...values].sort((first, second) => second[1].count - first[1].count || first[1].label.localeCompare(second[1].label));
  }, [items]);
  const included = useMemo(() => draftItems.filter(effectiveRow), [draftItems]);
  const summary = useMemo(() => summarizeStatementCash(included.map(item => ({ row: item.row, classification: item.decision.classification }))), [included]);
  const history = useMemo(() => getImportHistory(postings ?? []), [postings]);
  const postingById = useMemo(() => new Map((postings ?? []).map(posting => [posting.id, posting])), [postings]);
  const relationships = useMemo(() => (postings ?? []).flatMap((credit): StatementRelationshipEvidence[] => {
    const metadata = readStatementPosting(credit);
    const source = metadata?.link && metadata.classification === 'reimbursement' ? postingById.get(metadata.link) : undefined;
    const counterpartyKey = source && readNote(credit.note).fields.merchant?.[0];
    if (!source || !counterpartyKey) return [];
    return [{ ownerId: owner, counterpartyKey, categoryId: source.category_id, merchantKey: categorize(statementRow(source)).merchantKey }];
  }), [postings, postingById, categorize, owner]);
  const existingExpenseTargets = useMemo(() => getExistingExpenseTargets(postings ?? [], owner), [postings, owner]);
  const draftExpenseTargets = getDraftExpenseTargets(included, owner, accountId);

  function changeView(view: typeof tab) {
    setParams(view === 'import' ? {} : { view });
    setSearch('');
    setFilter('all');
    setMerchant('');
    setPage(0);
    setBulkCategory('');
    setLearnBulk(false);
    setShowReviewed(false);
  }

  function applyMapping(nextSheet: StatementSheet, nextMapping: StatementMapping) {
    setAcceptIssues(false);
    const validated = parseStatement(nextSheet, nextMapping);
    const today = localDate();
    const dateIssues: StatementIssue[] = validated.rows.filter(row => row.date > today).map(row => ({
      sourceRow: row.sourceRow, severity: 'error', message: 'The transaction date is after today.',
    }));
    setResult(dateIssues.length ? {
      rows: validated.rows.filter(row => row.date <= today), issues: [...validated.issues, ...dateIssues],
    } : validated);
  }

  function initializeSheet(nextSheet: StatementSheet) {
    const detected = detectStatementMapping(nextSheet);
    setMapping(detected ?? emptyStatementMapping());
    setMappedManually(!detected);
    setResult(undefined);
    setAcceptIssues(false);
    setAcceptCurrency(false);
    setDateRange({ from: '', through: '' });
    if (detected) applyMapping(nextSheet, detected);
  }

  async function openFile(file: File) {
    if (operation.current) return;
    setReading(true);
    setMessage(undefined);
    setReviewing(false);
    setSheets([]);
    setRows([]);
    setDecisions({});
    setResult(undefined);
    operation.current = true;
    try {
      const extracted = await readStatement(file);
      if (!extracted.length) throw new Error();
      setSheets(extracted);
      setSheetIndex(0);
      initializeSheet(extracted[0]);
    } catch (error) {
      setMessage({ error: true, text: error instanceof StatementReadError ? error.message : /\.pdf$/i.test(file.name) ?
        'This PDF could not be read reliably. Try exporting CSV or Excel from your bank. Scanned and password-protected PDFs require a different export.' :
        'This file could not be read. Choose a valid CSV, XLS, XLSX or text PDF. Try a smaller CSV export if the file is unusually large.' });
    } finally {
      setReading(false);
      operation.current = false;
    }
  }

  function changeDecision(id: string, decision: ReviewDecision) {
    setDecisions(current => ({ ...current, [id]: decision }));
  }

  function correctRow(item: ReviewItem, changed: StatementRow) {
    const description = sanitizeStatementDescription(changed.description);
    if (tab === 'inbox') {
      setDescriptions(current => ({ ...current, [item.id]: description }));
      return;
    }
    const identityChanged = item.row.date !== changed.date || item.row.amountCents !== changed.amountCents || item.row.direction !== changed.direction;
    const merchantChanged = item.row.description !== description;
    setRows(current => current.map(row => row.sourceRow !== changed.sourceRow ? row : {
      ...changed, description,
      merchant: merchantChanged ? '' : changed.merchant,
      merchantId: merchantChanged ? undefined : changed.merchantId,
      reference: identityChanged ? undefined : changed.reference,
    }));
    changeDecision(item.id, {
      ...item.decision,
      ...(item.row.direction !== changed.direction ? { classification: 'unresolved', categoryId: undefined } : {}),
      allowPossibleDuplicate: false, link: undefined,
    });
  }

  function storeMemory(next: StatementMemory) {
    try {
      writeStatementMemory(owner, next);
      setMemory(next);
      return true;
    } catch {
      setMessage({ error: true, text: 'Merchant preferences could not be saved on this device.' });
      return false;
    }
  }

  function remember(items: ReviewItem[]) {
    const history = items.flatMap(({ row, decision, suggestion }) => decision.learn && decision.categoryId && suggestion.merchantKey ?
      [{ ownerId: owner, categoryId: decision.categoryId, merchantKey: suggestion.merchantKey, direction: row.direction, description: row.description.slice(0, 100) }] : []);
    return !history.length || storeMemory({ ...memory, history: [...history, ...memory.history].slice(0, 500) });
  }

  function saveRule(item: ReviewItem, blocked: boolean, conditional: boolean) {
    const { suggestion, decision, row } = item;
    if (!suggestion.merchantKey || (!blocked && !decision.categoryId)) return;
    const rule: StatementRule = {
      id: crypto.randomUUID(), ownerId: owner, merchantKey: suggestion.merchantKey,
      categoryId: blocked ? null : decision.categoryId ?? null, blocked,
      ...(conditional ? { descriptionContains: row.description.slice(0, 100), direction: row.direction } : {}),
    };
    if (storeMemory(addStatementRule(memory, rule))) setMessage({ text: 'Merchant rule saved on this device.' });
  }

  function getTargets(item: ReviewItem) {
    const reserved = creditTotalsForDrafts(item.id);
    const candidates = tab === 'inbox' ? existingExpenseTargets : [...existingExpenseTargets, ...draftExpenseTargets];
    const creditPosting = tab === 'inbox' ? postingById.get(item.id) : undefined;
    const originalLink = creditPosting && readStatementPosting(creditPosting)?.link;
    const creditAccount = creditPosting?.account_id ?? accountId;
    return candidates.filter(candidate => item.decision.classification === 'reimbursement' || candidate.accountId === creditAccount)
      .map(candidate => ({
        ...candidate, linkedMinor: candidate.linkedMinor + (reserved.get(candidate.id) ?? 0) -
          (candidate.id === originalLink ? creditPosting?.amount_cents ?? 0 : 0),
      }))
      .toSorted((first, second) => second.date.localeCompare(first.date));
  }

  function creditTotalsForDrafts(exclude: string) {
    const totals = new Map<string, number>();
    if (tab === 'inbox') return totals;
    for (const item of included) {
      const link = item.decision.link;
      if (!link || item.id === exclude || !isLinkedClassification(item.decision.classification)) continue;
      const id = relationshipKey(link);
      totals.set(id, (totals.get(id) ?? 0) + item.row.amountCents);
    }
    return totals;
  }

  async function runAction(task: () => Promise<void>, fallback: string) {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setMessage(undefined);
    try { await task(); }
    catch { setMessage({ error: true, text: fallback }); }
    finally { setBusy(false); operation.current = false; }
  }

  const refresh = () => void refreshLedger(client).catch(() => {});
  const allReservations = creditTotalsForDrafts('');
  const targetsById = new Map([...existingExpenseTargets, ...draftExpenseTargets].map(target => [target.id, target]));
  const invalidLink = included.some(item => {
    if (!isLinkedClassification(item.decision.classification)) return false;
    const link = item.decision.link;
    const target = targetsById.get(relationshipKey(link));
    return !target || target.date > item.row.date ||
      (item.decision.classification !== 'reimbursement' && target.accountId !== accountId) ||
      target.amountMinor - target.linkedMinor < (allReservations.get(target.id) ?? 0);
  });
  const possibleCount = draftItems.filter(item => item.duplicate?.status === 'possible' && !item.decision.allowPossibleDuplicate).length;
  const exactCount = draftItems.filter(item => item.duplicate?.status === 'exact').length;
  const visiblePage = Math.min(page, Math.max(0, Math.ceil(visible.length / pageSize) - 1));

  function commit() {
    void runAction(async () => {
      const saved = await commitStatementBatch({ ownerId: owner, accountId, drafts: draftItems.map(({ row, decision }) => ({
        row, classification: decision.classification, categoryId: decision.categoryId, link: decision.link,
        allowPossibleDuplicate: decision.allowPossibleDuplicate, skip: decision.included === false,
      })) });
      const retained = saved.imported === included.length ? remember(included) : true;
      setRows([]);
      setSheets([]);
      setResult(undefined);
      setReviewing(false);
      setDecisions({});
      // The commit is complete even if reloading the local query fails.
      refresh();
      setMessage({ text: `Imported ${saved.imported} ${saved.imported === 1 ? 'transaction' : 'transactions'}.${saved.skipped ? ` ${saved.skipped} skipped.` : ''} ${retained ? 'Review unresolved entries in Inbox.' : 'Merchant examples could not be saved on this device.'}` });
      changeView('inbox');
    }, 'The import could not be saved. Refresh the ledger and check selected reimbursements or duplicate payments before retrying.');
  }

  function saveInbox(item: ReviewItem) {
    void runAction(async () => {
      const { decision, id } = item;
      await updateStatementPosting(owner, id, {
        classification: decision.classification, categoryId: decision.categoryId,
        link: decision.link && 'id' in decision.link ? decision.link : undefined,
        description: descriptions[id],
      });
      const retained = remember([item]);
      refresh();
      setMessage({ text: retained ? 'Transaction review saved.' : 'Transaction review saved. The merchant example could not be saved on this device.' });
    }, 'The review could not be saved. Check the selected category and whether the original expense can cover the credit.');
  }

  function saveInboxBatch() {
    const staged = inboxItems.filter(item => item.decision.classification === 'expense' && item.decision.categoryId);
    if (!staged.length) return;
    const batch = staged.slice(0, maxStatementBatchSize);
    void runAction(async () => {
      await updateStatementPostings(owner, batch.map(({ id, decision }) => ({
        id, classification: decision.classification, categoryId: decision.categoryId, description: descriptions[id],
      })));
      const retained = remember(batch);
      refresh();
      setMessage({ text: `Saved ${batch.length} expense reviews.${staged.length > batch.length ? ' Confirm again to save the remaining staged reviews.' : ''}${retained ? '' : ' Merchant examples could not be saved on this device.'}` });
    }, 'The staged reviews could not be saved. Check the selected categories and retry.');
  }

  function bulkApply(highConfidence: boolean) {
    const selected = visible.filter(item => item.row.direction === 'debit' && item.duplicate?.status !== 'exact' &&
      item.duplicate?.status !== 'possible' && item.decision.included !== false &&
      (tab !== 'inbox' || item.originalClassification === 'unresolved') &&
      (!highConfidence || (item.decision.classification === 'unresolved' && item.suggestion.confidence === 'high' &&
        item.suggestion.flowHint === 'expense' && item.suggestion.categoryId)));
    if (!selected.length) { setMessage({ text: 'There are no eligible debit rows in this selection.' }); return; }
    const updated = selected.map(item => ({ ...item, decision: {
      ...item.decision, classification: 'expense' as const, categoryId: highConfidence ? item.suggestion.categoryId : bulkCategory,
      learn: learnBulk, link: undefined,
    } }));
    if (tab === 'inbox') {
      // Stage each review. The bulk confirmation uses a single transaction where available.
      setMessage({ text: `Prepared ${updated.length} expense reviews. Confirm the staged reviews below.` });
    } else setMessage({ text: `Updated ${updated.length} rows in the import preview.` });
    setDecisions(current => ({ ...current, ...Object.fromEntries(updated.map(item => [item.id, item.decision])) }));
  }

  return <div className="phase-page statement-page">
    <header className="phase-between"><div><h1>Statement import</h1><p className="phase-muted">Review bank activity before it reaches your ledger.</p></div>
      <Link to="/automation" className="phase-link">Payment import</Link></header>
    <nav className="statement-tabs" aria-label="Statement workspace">
      {tabs.map(([value, label]) => <button key={value} type="button" disabled={busy || reading} aria-current={tab === value ? 'page' : undefined} onClick={() => changeView(value)}>{label}{value === 'inbox' && inboxItems.length ? ` (${inboxItems.length})` : ''}</button>)}
    </nav>
    {masked ? <p className="phase-card">Show amounts to open statement import and review transactions.</p> : <>
      {message && <p className={`phase-card ${message.error ? 'phase-negative' : ''}`} role={message.error ? 'alert' : 'status'}>{message.text}</p>}
      {tab === 'import' && !reviewing && <section className="phase-card">
        <h2>Choose a bank statement</h2>
        <p className="phase-muted statement-subtext">CSV, XLS, XLSX or a text-based PDF. Your original file stays on this device.</p>
        <label className="phase-chip statement-file"><Upload size={16} aria-hidden="true" /><span>Choose statement</span>
          <input type="file" accept=".csv,.xls,.xlsx,.pdf,text/csv,application/pdf" disabled={reading || busy} onChange={event => {
            const file = event.target.files?.[0]; event.target.value = ''; if (file) void openFile(file);
          }} />
        </label>
        {reading && <p className="statement-attention" role="status">Reading the statement on this device…</p>}
        {sheet && <>
          <div className="phase-form-grid mt-3">
            <label>Account<select className="phase-field" value={accountId} onChange={event => { setAccount(event.target.value); setAcceptCurrency(false); }}>
              <option value="">Choose account</option>{accounts.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
            </select></label>
            {sheets.length > 1 && <label>Worksheet<select className="phase-field" value={sheetIndex} onChange={event => {
              const index = Number(event.target.value); setSheetIndex(index); initializeSheet(sheets[index]);
            }}>{sheets.map((_, index) => <option key={index} value={index}>Worksheet {index + 1}</option>)}</select></label>}
          </div>
          {accountsError ? <p className="phase-negative">Accounts could not be loaded.</p> : !accountsPending && !accounts.length ? <p><Link className="phase-link" to="/accounts">Create an account first</Link></p> : null}
          {alternateCurrency && <div className="statement-attention">
            <p>Statement import reads INR amounts. Your workspace displays a different currency. The app will save the numbers exactly as shown in your statement.</p>
            <label className="statement-check"><input type="checkbox" checked={acceptCurrency} onChange={event => setAcceptCurrency(event.target.checked)} />
              <span>I verified that this account tracks amounts in INR.</span></label>
          </div>}
          <details className="statement-disclosure" open={mappedManually || undefined} onToggle={event => setMappedManually(event.currentTarget.open)}>
            <summary>Column mapping</summary>
            <StatementMappingFields sheet={sheet} mapping={mapping} onChange={changed => { setMapping(changed); setResult(undefined); setAcceptIssues(false); }} />
            <button className="phase-chip mt-2" type="button" onClick={() => applyMapping(sheet, mapping)}>Validate columns</button>
          </details>
          {result && <>
            <p className="statement-subtext" role="status">{result.rows.length ? `${result.rows.length} valid ${result.rows.length === 1 ? 'transaction' : 'transactions'} found.` : 'No valid transactions found. Check the mapping and validate again.'}</p>
            <StatementIssues issues={result.issues} />
            {result.rows.length > maxStatementBatchSize && <>
              <p className="statement-attention">Choose a date range containing up to {maxStatementBatchSize} transactions. Import the remaining dates in separate batches.</p>
              <div className="phase-form-grid mt-2">
                <label>From date<input className="phase-field" type="date" value={dateRange.from} onChange={event => setDateRange({ ...dateRange, from: event.target.value })} /></label>
                <label>Through date<input className="phase-field" type="date" value={dateRange.through} onChange={event => setDateRange({ ...dateRange, through: event.target.value })} /></label>
              </div>
              <p className="phase-muted" role="status">{validatedRows.length} transactions in this range.</p>
            </>}
            {!!result.rows.length && !!result.issues.length && <label className="statement-check">
              <input type="checkbox" checked={acceptIssues} onChange={event => setAcceptIssues(event.target.checked)} />
              <span>I reviewed the validation findings and want to continue with the valid rows.</span>
            </label>}
            <button type="button" className="phase-save" disabled={!validatedRows.length || validatedRows.length > maxStatementBatchSize || !accountId || (!!result.issues.length && !acceptIssues) || (alternateCurrency && !acceptCurrency)} onClick={() => {
              setRows(validatedRows); setReviewing(true); setDecisions({}); setMessage(undefined);
            }}>Review transactions</button>
          </>}
        </>}
      </section>}
      {((tab === 'import' && reviewing) || tab === 'inbox') && <section className="phase-card statement-review">
        <div className="phase-between">
          <h2 ref={reviewHeading} tabIndex={-1}>{tab === 'inbox' ? 'Transaction inbox' : 'Review transactions'}</h2>
          {tab === 'import' && <button className="phase-link" type="button" disabled={busy} onClick={() => {
            setReviewing(false); setSearch(''); setMerchant(''); setFilter('all'); setPage(0);
          }}>Edit mapping</button>}
        </div>
        {tab === 'inbox' && importedItems.length > 0 && <label className="statement-check">
          <input type="checkbox" checked={showReviewed} onChange={event => {
            setShowReviewed(event.target.checked); setMerchant(''); setPage(0);
          }} /> Show all imported transactions
        </label>}
        {ledger.isError ? <p className="phase-negative" role="alert">The local ledger could not be opened. <button className="phase-link" onClick={() => void ledger.refetch()}>Retry</button></p>
          : ledger.isPending ? <p role="status">Opening the local ledger…</p>
          : tab === 'import' && !matches ? <p role={duplicatesFailed || duplicateQuery.isError ? 'alert' : 'status'} className={duplicatesFailed || duplicateQuery.isError ? 'phase-negative' : 'phase-muted'}>
            {duplicatesFailed || duplicateQuery.isError ? 'Duplicate checks could not be completed. Go back to the mapping and retry.' : 'Checking for matching transactions…'}</p>
          : tab === 'inbox' && !items.length ? <div className="statement-attention">
            <p>Your transaction inbox is clear.</p><button className="phase-link" type="button" onClick={() => changeView('import')}>Import a statement</button>
          </div> : <>
            <p className="phase-muted">{tab === 'inbox' ? 'Unresolved entries count toward your account balance. Their amounts stay out of spending and income until reviewed.' :
              'Confirm suggested categories or keep uncertain entries unresolved. Exact matches are excluded and possible matches need your confirmation.'}</p>
            {tab === 'import' && (exactCount > 0 || possibleCount > 0) && <p className="statement-attention">
              {exactCount} exact {exactCount === 1 ? 'match' : 'matches'} · {possibleCount} possible {possibleCount === 1 ? 'match' : 'matches'} awaiting confirmation
            </p>}
            <div className="phase-form-grid">
              <label>Search transactions<input className="phase-field" type="search" value={search} maxLength={120} onChange={event => { setSearch(event.target.value); setPage(0); }} /></label>
              <label>Review status<select className="phase-field" value={filter} onChange={event => { setFilter(event.target.value); setPage(0); }}>
                {filters.filter(([value]) => tab !== 'inbox' || (value !== 'possible' && value !== 'exact')).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select></label>
              {!!groups.length && <label>Merchant group<select className="phase-field" value={merchant} onChange={event => { setMerchant(event.target.value); setPage(0); }}>
                <option value="">All merchants</option>
                {groups.map(([key, group]) => <option key={key} value={key}>{group.label} ({group.count})</option>)}
              </select></label>}
            </div>
            <details className="statement-disclosure">
              <summary>Bulk categorization</summary>
              <p className="phase-muted">Actions apply to eligible debits in the current search and filters. Review credits and possible duplicates individually.</p>
              <div className="phase-form-grid mt-2"><label>Expense category<CategoryField categories={categories} value={bulkCategory} onChange={setBulkCategory} /></label></div>
              <label className="statement-check"><input type="checkbox" checked={learnBulk} onChange={event => setLearnBulk(event.target.checked)} /> Remember reviewed rows as examples</label>
              <div className="phase-actions">
                <button className="phase-chip" type="button" disabled={busy || !bulkCategory || !visible.length} onClick={() => bulkApply(false)}>Apply to matching debits</button>
                <button className="phase-chip" type="button" disabled={busy || !visible.length} onClick={() => bulkApply(true)}>Apply high-confidence expense suggestions</button>
              </div>
            </details>
            {tab === 'inbox' && inboxItems.some(item => item.decision.classification === 'expense' && item.decision.categoryId) && <button
              className="phase-chip justify-self-start" type="button" disabled={busy} onClick={saveInboxBatch}>Confirm staged expense reviews</button>}
            {!visible.length ? <p className="phase-muted">No transactions match these filters.</p> : <div className="statement-list">
              {visible.slice(visiblePage * pageSize, (visiblePage + 1) * pageSize).map(item => <StatementReviewCard key={item.id} item={item}
                owner={owner} categories={categories} currency={reviewCurrency} inbox={tab === 'inbox'} busy={busy}
                getTargets={getTargets} relationships={relationships}
                onDecision={decision => changeDecision(item.id, decision)} onCorrect={row => correctRow(item, row)}
                onSave={() => saveInbox(item)} onRule={(blocked, conditional) => saveRule(item, blocked, conditional)} />)}
            </div>}
            {visible.length > pageSize && <div className="phase-between">
              <button className="phase-chip" type="button" disabled={!visiblePage} onClick={() => setPage(visiblePage - 1)}>Previous</button>
              <span className="phase-muted" role="status">{visiblePage * pageSize + 1}–{Math.min((visiblePage + 1) * pageSize, visible.length)} of {visible.length}</span>
              <button className="phase-chip" type="button" disabled={(visiblePage + 1) * pageSize >= visible.length} onClick={() => setPage(visiblePage + 1)}>Next</button>
            </div>}
          </>}
      </section>}
      {tab === 'import' && reviewing && matches && <section className="phase-card">
        <h2>Accounting preview</h2>
        <p className="phase-muted statement-subtext">Amounts include {included.length} of {draftItems.length} valid rows. Unresolved rows affect cash flow and stay out of spending and income.</p>
        <dl className="statement-metrics">
          {([
            ['Cash in', summary.cashIn], ['Cash out', summary.cashOut], ['Actual income', summary.income],
            ['Gross expenses', summary.grossExpenses], ['Expense credits', summary.reimbursements], ['Net expenses', summary.netExpenses],
            ['Savings and investments in', summary.savingsInvestmentIn], ['Savings and investments out', summary.savingsInvestmentOut],
          ] as [string, number][]).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{statementAmount(value, reviewCurrency)}</dd></div>)}
        </dl>
        {!!summary.unresolved && <p className="statement-attention">{included.filter(item => item.decision.classification === 'unresolved').length} unresolved entries will be available in Inbox.</p>}
        {invalidLink && <p className="phase-negative" role="alert">Select an eligible expense with enough unallocated value for each refund, reimbursement or reversal.</p>}
        <button type="button" className="phase-save" disabled={busy || ledger.isError || !included.length || invalidLink} onClick={commit}>
          {busy ? 'Saving import…' : `Import ${included.length} ${included.length === 1 ? 'transaction' : 'transactions'}`}
        </button>
      </section>}
      {tab === 'history' && <section className="phase-card">
        <h2>Statement import history</h2>
        {ledger.isPending ? <p role="status">Opening the local ledger…</p> : ledger.isError ? <p className="phase-negative" role="alert">Import history is unavailable. <button type="button" className="phase-link" onClick={() => void ledger.refetch()}>Retry</button></p>
          : !history.length ? <p className="phase-muted statement-subtext">Your completed imports will appear here.</p> :
            history.map(batch => <article key={batch.id} className="statement-history-line">
              <h3>{batch.count} {batch.count === 1 ? 'transaction' : 'transactions'} · {batch.first}{batch.first === batch.last ? '' : ` through ${batch.last}`}</h3>
              <p className="phase-muted">Imported on {localDate(new Date(batch.posted))}</p>
              {editingBatch === batch.id ? <>
                <p className="statement-attention">Undo removes the transactions from this import. An import with later dependent changes may need individual review.</p>
                <div className="phase-actions">
                  <button className="phase-chip phase-negative" type="button" disabled={busy} onClick={() => void runAction(async () => {
                    const undone = await undoStatementBatch(owner, batch.id);
                    setEditingBatch('');
                    refresh();
                    setMessage({ text: `Import undone. ${undone} ${undone === 1 ? 'transaction' : 'transactions'} removed from the ledger.` });
                  }, 'This import could not be undone. Review linked transactions or receipts before retrying.')}>{busy ? 'Undoing import…' : 'Confirm undo'}</button>
                  <button className="phase-chip" type="button" disabled={busy} onClick={() => setEditingBatch('')}>Cancel</button>
                </div>
              </> : <button className="phase-link" type="button" disabled={busy} onClick={() => setEditingBatch(batch.id)}>Undo this import</button>}
            </article>)}
      </section>}
      {tab === 'rules' && <section className="phase-card">
        <h2>Merchant rules</h2>
        <p className="phase-muted statement-subtext">Rules are saved for this account on this device. Add a rule from a transaction review.</p>
        {!memory.rules.length && <p className="statement-attention">No merchant rules yet.</p>}
        {memory.rules.map(rule => <article className="statement-history-line" key={rule.id}>
          <h3>{rule.merchantKey}</h3>
          {rule.descriptionContains && <p className="phase-muted">{rule.direction === 'debit' ? 'Debit' : 'Credit'} · Description includes {rule.descriptionContains}</p>}
          <div className="phase-form-grid mt-2">
            <label>Rule action<select className="phase-field" value={rule.blocked ? '__blocked__' : rule.categoryId ?? ''}
              onChange={event => {
                const value = event.target.value;
                if (!value) return;
                const blocked = value === '__blocked__';
                const rules = memory.rules.map(item => item.id === rule.id ? { ...item, blocked, categoryId: blocked ? null : value } : item);
                if (storeMemory({ ...memory, rules })) setMessage({ text: 'Merchant rule updated.' });
              }}>
              <option value="">Choose a category</option><option value="__blocked__">Prevent suggestions</option>
              {categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
            </select></label>
          </div>
          <button className="phase-link" type="button" onClick={() => {
            if (storeMemory({ ...memory, rules: memory.rules.filter(item => item.id !== rule.id) })) setMessage({ text: 'Merchant rule removed.' });
          }}>Remove rule</button>
        </article>)}
      </section>}
    </>}
  </div>;
}
