import { useId, useMemo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { localDate, parseMinorUnits } from '../lib/ledger';
import { validDay } from '../lib/automation';
import { suggestReimbursements, type StatementCategorySuggestion, type StatementRelationshipEvidence } from '../lib/statements/suggestions';
import type { DuplicateMatch, StatementClassification, StatementDraft } from '../lib/statements/ledger';
import type { StatementRow } from '../lib/statements/parser';
import { allowedClassifications, classificationLabels, isCategoryClassification, isLinkedClassification, relationshipKey, statementAmount } from '../lib/statements/review';

export type StatementCategory = { id: string; name: string };
export type ReviewDecision = Omit<StatementDraft, 'row'> & { included?: boolean; learn?: boolean | 'merchant' };
export type ReviewItem = {
  id: string;
  row: StatementRow;
  suggestion: StatementCategorySuggestion;
  decision: ReviewDecision;
  displayName?: string;
  partyKey?: string;
  duplicate?: DuplicateMatch;
  originalClassification?: StatementClassification;
};

export type LinkTarget = {
  id: string;
  ownerId: string;
  date: string;
  amountMinor: number;
  linkedMinor: number;
  accountId: string | null;
  description: string;
  merchant?: string;
  displayName?: string;
  categoryId?: string | null;
  kind: 'expense' | 'shared-expense' | 'provisional';
  reference?: string;
  direction: 'debit';
  link: NonNullable<StatementDraft['link']>;
};

export function CategoryField({ categories, value, onChange }: {
  categories: StatementCategory[];
  value: string;
  onChange: (value: string) => void;
}) {
  return <select className="phase-field" value={value} onChange={event => onChange(event.target.value)}>
    <option value="">Choose a category</option>
    {categories.map(category => <option value={category.id} key={category.id}>{category.name}</option>)}
  </select>;
}

function RelationshipEditor({ item, owner, targets, relationships, currency, onChange }: {
  item: ReviewItem;
  owner: string;
  targets: LinkTarget[];
  relationships: StatementRelationshipEvidence[];
  currency: string;
  onChange: (link: StatementDraft['link']) => void;
}) {
  const [search, setSearch] = useState('');
  const candidates = useMemo(() => targets.filter(target => target.id !== item.id &&
    target.date <= item.row.date && target.amountMinor - target.linkedMinor >= item.row.amountCents),
  [targets, item.id, item.row.date, item.row.amountCents]);
  const suggestions = useMemo(() => suggestReimbursements([{
    id: item.id, ownerId: owner, ...item.row, amountMinor: item.row.amountCents, kind: item.decision.classification,
  }], candidates, { ownerId: owner, relationships }), [candidates, item.id, item.row, item.decision.classification, owner, relationships]);
  const candidateById = useMemo(() => new Map(candidates.map(target => [target.id, target])), [candidates]);
  const normalized = search.trim().toLocaleLowerCase();
  const matched = (normalized ? candidates.filter(target =>
    `${target.date} ${target.displayName ?? ''} ${target.merchant ?? ''} ${target.description}`.toLocaleLowerCase().includes(normalized)) : candidates).slice(0, 30);
  const selection = relationshipKey(item.decision.link);
  const selected = candidates.find(target => relationshipKey(target.link) === selection);
  const targetLabel = (target: LinkTarget) => `${target.date} · ${target.displayName || target.merchant || target.description || 'Expense'} · ${statementAmount(target.amountMinor, currency)}`;
  return <div className="statement-links">
    <p className="phase-muted">Link to an earlier expense. Confirm the relationship before applying the credit.</p>
    {suggestions.filter(suggestion => suggestion.amountMinor === item.row.amountCents).map(suggestion => {
      const target = candidateById.get(suggestion.expenseId);
      return target && <button className="statement-link-option" key={target.id} type="button"
        aria-pressed={relationshipKey(target.link) === selection} onClick={() => onChange(target.link)}>
        {targetLabel(target)}<small className="phase-muted">{suggestion.evidence.join(' · ')}</small>
      </button>;
    })}
    <label>Find the original expense<input className="phase-field" type="search" maxLength={100} value={search} onChange={event => setSearch(event.target.value)} /></label>
    <label>Original expense<select className="phase-field" value={selection} onChange={event => {
      const match = candidateById.get(event.target.value);
      onChange(match?.link);
    }}>
      <option value="">Choose expense</option>
      {selected && !matched.some(target => target.id === selected.id) && <option value={selection}>{targetLabel(selected)}</option>}
      {matched.map(target => <option value={relationshipKey(target.link)} key={target.id}>{targetLabel(target)}</option>)}
    </select></label>
    {!matched.length && <p className="phase-muted">No matching expense has enough unallocated value to cover this credit.</p>}
  </div>;
}

function RowCorrections({ row, allowDetails, onCorrect }: {
  row: StatementRow;
  allowDetails: boolean;
  onCorrect: (row: StatementRow) => void;
}) {
  const [date, setDate] = useState(row.date);
  const [amount, setAmount] = useState((row.amountCents / 100).toFixed(2));
  const [direction, setDirection] = useState(row.direction);
  const [description, setDescription] = useState(row.description);
  const amountCents = parseMinorUnits(amount.trim());
  const today = localDate();
  const valid = validDay(date) && date <= today && amountCents !== null;
  const modified = row.date !== date || row.amountCents !== amountCents || row.direction !== direction || row.description !== description.trim();
  return <details className="statement-disclosure">
    <summary>Edit transaction details</summary>
    <div className="phase-form-grid">
      {allowDetails && <>
        <label>Date<input className="phase-field" type="date" max={today} value={date} onChange={event => setDate(event.target.value)} /></label>
        <label>Amount<input className="phase-field" inputMode="decimal" maxLength={13} value={amount} onChange={event => setAmount(event.target.value)} /></label>
        <label>Direction<select className="phase-field" value={direction} onChange={event => setDirection(event.target.value === 'credit' ? 'credit' : 'debit')}>
          <option value="debit">Money out</option><option value="credit">Money in</option>
        </select></label>
      </>}
      <label>Description<textarea className="phase-field" maxLength={160} rows={2} value={description} onChange={event => setDescription(event.target.value)} /></label>
    </div>
    <button type="button" className="phase-chip mt-2" disabled={!valid || !modified} onClick={() => {
      if (valid) onCorrect({ ...row, date, amountCents, direction, description: description.trim() });
    }}>Apply detail changes</button>
    {!valid && <p className="phase-negative">Enter a valid date on or before today and a positive amount with up to two decimal places.</p>}
  </details>;
}

function DisplayNameEditor({ name, canRemember, busy, onRename }: {
  name: string; canRemember: boolean; busy: boolean; onRename: (name: string, forFuture: boolean) => void;
}) {
  const [value, setValue] = useState(name);
  const [remember, setRemember] = useState(false);
  return <details className="statement-disclosure">
    <summary>Edit display name</summary>
    <label>Display name<textarea rows={2} className="phase-field statement-name-input" disabled={busy}
      value={value} onChange={event => setValue(event.target.value)} /></label>
    {canRemember ? <label className="statement-check">
      <input type="checkbox" checked={remember} disabled={busy} onChange={event => setRemember(event.target.checked)} />
      Remember for this payment address on this device
    </label> : <p className="phase-muted">This row has no verified payment address to match future names.</p>}
    <button className="phase-chip mt-2" type="button" disabled={busy || !value.trim() || (value.trim() === name && !remember)}
      onClick={() => onRename(value, remember)}>Save display name</button>
  </details>;
}

export function StatementReviewCard({ item, owner, categories, currency, busy, inbox, getTargets, relationships, proposals, onDecision, onCorrect, onSave, onRule, onRename }: {
  item: ReviewItem;
  owner: string;
  categories: StatementCategory[];
  currency: string;
  busy: boolean;
  inbox: boolean;
  getTargets: (item: ReviewItem) => LinkTarget[];
  relationships: StatementRelationshipEvidence[];
  proposals?: { target: LinkTarget; evidence: string }[];
  onDecision: (value: ReviewDecision) => void;
  onCorrect: (row: StatementRow) => void;
  onSave: () => void;
  onRule: (blocked: boolean, conditional: boolean) => void;
  onRename: (name: string, forFuture: boolean) => void;
}) {
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const [conditional, setConditional] = useState(false);
  const { row, suggestion, decision, duplicate } = item;
  const classification = decision.classification;
  const linked = isLinkedClassification(classification);
  const categoryName = categories.find(category => category.id === decision.categoryId)?.name;
  const suggestedCategory = categories.find(category => category.id === suggestion.categoryId)?.name;
  const suggestionApplies = row.direction === 'debit' && suggestion.flowHint === 'expense' && !!suggestedCategory;
  const suggestedTreatment = suggestion.flowHint !== 'expense' && suggestion.flowHint !== 'unresolved' &&
    allowedClassifications(row.direction).includes(suggestion.flowHint) ? suggestion.flowHint : null;
  const suggestionLabel = suggestedCategory || (suggestedTreatment ? classificationLabels[suggestedTreatment] : suggestion.categoryLabel);
  const name = item.displayName || suggestion.merchantName || row.merchant;
  const title = name || row.description || `Statement row ${row.sourceRow}`;
  const stateLabel = duplicate?.status === 'exact' ? 'Already in ledger or Trash' : duplicate?.status === 'possible' && !decision.allowPossibleDuplicate ? 'Possible duplicate' : classificationLabels[classification];
  const changeClass = (kind: StatementClassification) => onDecision({
    ...decision, classification: kind, link: undefined, categoryId: isCategoryClassification(kind) ? decision.categoryId : undefined,
  });

  return <article className="statement-row">
    <div className="statement-row-head">
      <button type="button" className="statement-row-title" aria-expanded={expanded} aria-controls={panelId} onClick={() => setExpanded(!expanded)}>
        <strong>{title}</strong><span className="phase-muted">{row.date} · {stateLabel}{categoryName ? ` · ${categoryName}` : ''}</span>
        {classification === 'unresolved' && duplicate?.status !== 'exact' && (suggestionLabel || proposals?.length) ?
          <span className="statement-inline-suggestion">{suggestionLabel ? 'Suggested: ' + suggestionLabel : 'Possible reimbursement'}</span> : null}
      </button>
      <div className="statement-amount">
        <span className={`phase-money ${row.direction === 'credit' ? 'phase-positive' : ''}`}>{row.direction === 'credit' ? '+' : '−'}{statementAmount(row.amountCents, currency)}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </div>
    </div>
    <div id={panelId} hidden={!expanded}>
      {expanded && <div className="statement-row-body">
        {duplicate?.status === 'exact' ? <p className="phase-muted">This row is excluded from the import. Correct its details only if the statement was mapped incorrectly.</p> : <>
          {!inbox && <label className="statement-check">
            <input type="checkbox" disabled={busy} checked={duplicate?.status === 'possible' ? !!decision.allowPossibleDuplicate : decision.included !== false}
              onChange={event => onDecision({ ...decision, included: event.target.checked, allowPossibleDuplicate: duplicate?.status === 'possible' && event.target.checked })} />
            <span>{duplicate?.status === 'possible' ? 'I checked that this is a separate payment' : 'Include this transaction'}</span>
          </label>}
          <div className="phase-form-grid">
            <label>Treatment<select className="phase-field" disabled={busy} value={classification}
              onChange={event => changeClass(event.target.value as StatementClassification)}>
              {allowedClassifications(row.direction).map(kind => <option key={kind} value={kind}>{classificationLabels[kind]}</option>)}
            </select></label>
            {isCategoryClassification(classification) && <label>Category<CategoryField categories={categories} value={decision.categoryId ?? ''}
              onChange={categoryId => onDecision({ ...decision, categoryId: categoryId || undefined })} /></label>}
          </div>
          <p className="phase-muted statement-subtext">{suggestedCategory ? `${suggestion.confidence === 'high' ? 'High-confidence suggestion' : 'Suggested category'} · ${suggestedCategory}. ` : ''}{suggestion.reason}</p>
          {suggestionApplies && (classification !== 'expense' || decision.categoryId !== suggestion.categoryId) && <button type="button" className="phase-chip mt-2" disabled={busy}
            onClick={() => onDecision({ ...decision, classification: 'expense', categoryId: suggestion.categoryId, link: undefined })}>Use {suggestedCategory} as personal expense</button>}
          {suggestedTreatment && classification === 'unresolved' && <button type="button" className="phase-chip mt-2" disabled={busy}
            onClick={() => changeClass(suggestedTreatment)}>Use {classificationLabels[suggestedTreatment]}</button>}
          {row.direction === 'credit' && classification === 'unresolved' && <button type="button" className="phase-chip mt-2" disabled={busy}
            onClick={() => changeClass('reimbursement')}>Look for an expense reimbursement</button>}
          {row.direction === 'credit' && classification === 'unresolved' && duplicate?.status !== 'possible' && proposals?.map(({ target, evidence }) => {
            const kind = suggestedTreatment === 'refund' || suggestedTreatment === 'reversal' ? suggestedTreatment : 'reimbursement';
            return <button type="button" className="statement-link-option" disabled={busy || target.kind === 'provisional'} key={target.id}
              onClick={() => onDecision({ ...decision, classification: kind, categoryId: undefined, link: target.link })}>
              {target.kind === 'provisional' ? 'Possible match · classify the original expense first' : 'Confirm link'} · {target.displayName || target.merchant || target.description} · {statementAmount(target.amountMinor, currency)}
              <small className="phase-muted">{evidence}</small>
            </button>;
          })}
          {linked && <RelationshipEditor item={item} owner={owner} targets={getTargets(item)} relationships={relationships}
            currency={currency} onChange={link => onDecision({ ...decision, link })} />}
          {suggestion.merchantKey && decision.categoryId && row.direction === 'debit' && <label className="statement-learning">
            Use this category
            <select className="phase-field" disabled={busy} value={decision.learn === 'merchant' ? 'merchant' : decision.learn ? 'similar' : 'once'}
              onChange={event => onDecision({ ...decision, learn: event.target.value === 'merchant' ? 'merchant' : event.target.value === 'similar' })}>
              <option value="once">Only this transaction</option>
              <option value="similar">Remember similar transactions</option>
              <option value="merchant">Remember this merchant on this device</option>
            </select>
          </label>}
          {suggestion.merchantKey && <details className="statement-disclosure">
            <summary>Merchant learning options</summary>
            <label className="statement-check"><input type="checkbox" checked={conditional} onChange={event => setConditional(event.target.checked)} /> Limit the rule to this description and direction</label>
            <div className="phase-actions">
              <button type="button" className="phase-chip" disabled={busy || !decision.categoryId || (conditional && !row.description.trim())} onClick={() => onRule(false, conditional)}>Save merchant rule</button>
              <button type="button" className="phase-chip" disabled={busy || (conditional && !row.description.trim())} onClick={() => onRule(true, conditional)}>Prevent suggestions</button>
            </div>
          </details>}
        </>}
        {duplicate?.status !== 'exact' && <DisplayNameEditor key={name} name={name} canRemember={!!item.partyKey} busy={busy} onRename={onRename} />}
        <RowCorrections key={`${row.date}:${row.amountCents}:${row.direction}:${row.description}`} row={row} allowDetails={!inbox} onCorrect={onCorrect} />
        {inbox && <button type="button" className="phase-save" disabled={busy || (linked && !decision.link)} onClick={onSave}>Save transaction review</button>}
      </div>}
    </div>
  </article>;
}
