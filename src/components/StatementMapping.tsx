import { useId } from 'react';
import type { StatementIssue, StatementMapping, StatementSheet } from '../lib/statements/parser';

const columns = [
  ['date', 'Transaction date'], ['description', 'Description'], ['debit', 'Debit amount'],
  ['credit', 'Credit amount'], ['amount', 'Combined amount'], ['direction', 'Debit or credit indicator'],
  ['reference', 'Transaction reference'], ['balance', 'Running balance'],
] as const;

function columnName(index: number) {
  let result = '';
  for (let number = index + 1; number > 0; number = Math.floor((number - 1) / 26)) {
    result = String.fromCharCode(65 + (number - 1) % 26) + result;
  }
  return result;
}

export function StatementMappingFields({ sheet, mapping, onChange, disabled }: {
  sheet: StatementSheet;
  mapping: StatementMapping;
  onChange: (mapping: StatementMapping) => void;
  disabled?: boolean;
}) {
  const directionsId = useId();
  const header = sheet.rows[mapping.headerRow] ?? [];
  const width = Math.max(header.length, ...sheet.rows.slice(0, 40).map(row => row.length));
  const titles = Array.from({ length: width }, (_, index) => {
    const heading = header[index]?.trim() ?? '';
    const safeHeading = /^[\p{L}\p{M}][\p{L}\p{M} ._()/&-]{0,49}$/u.test(heading) ? heading : '';
    return `Column ${columnName(index)}${safeHeading ? ` · ${safeHeading}` : ''}`;
  });

  return <fieldset className="statement-mapping" disabled={disabled}>
    <legend>Match the statement columns</legend>
    <p className="phase-muted" id={directionsId}>Map either separate debit and credit columns or a combined amount column. For a combined amount, select a direction column or explain what a positive amount means.</p>
    <div className="phase-form-grid">
      <label>Heading row<input className="phase-field" type="number" min="0" max={sheet.rows.length}
        value={mapping.headerRow + 1} onChange={event => onChange({ ...mapping, headerRow: Math.max(0, Number(event.target.value || 0)) - 1 })} /></label>
      <label>Date order<select className="phase-field" value={mapping.dateOrder ?? ''}
        onChange={event => onChange({ ...mapping, dateOrder: event.target.value === 'MDY' ? 'MDY' : event.target.value === 'DMY' ? 'DMY' : undefined })}>
        <option value="">Automatic when unambiguous</option><option value="DMY">Day first (31/12/2025)</option><option value="MDY">Month first (12/31/2025)</option>
      </select></label>
      {columns.map(([key, label]) => <label key={key}>{label}
        <select className="phase-field" aria-describedby={key === 'amount' ? directionsId : undefined} value={mapping[key] ?? -1}
          onChange={event => {
            const number = Number(event.target.value);
            if (!Number.isInteger(number)) return;
            onChange({ ...mapping, [key]: number < 0 && key !== 'date' ? undefined : number });
          }}>
          <option value={-1}>{key === 'date' ? 'Choose column' : 'No column'}</option>
          {titles.map((title, index) => <option value={index} key={index}>{title}</option>)}
        </select>
      </label>)}
      {mapping.amount !== undefined && mapping.direction === undefined && <label>Positive combined amounts are
        <select className="phase-field" value={mapping.positiveAmount ?? ''}
          onChange={event => onChange({ ...mapping, positiveAmount: event.target.value === 'credit' ? 'credit' : event.target.value === 'debit' ? 'debit' : undefined })}>
          <option value="">Use indicators in the amount</option><option value="credit">Credits</option><option value="debit">Debits</option>
        </select>
      </label>}
    </div>
    <p className="phase-muted">Use 0 for the heading row when your file has no headings.</p>
  </fieldset>;
}

export function StatementIssues({ issues }: { issues: StatementIssue[] }) {
  if (!issues.length) return null;
  return <details className="statement-disclosure" open={issues.length <= 3 || undefined}>
    <summary>{issues.length} validation {issues.length === 1 ? 'finding' : 'findings'}</summary>
    <ul className="statement-issues">
      {issues.slice(0, 20).map((item, index) => <li key={index} className={item.severity === 'error' ? 'phase-negative' : 'phase-muted'}>
        {item.sourceRow > 0 ? `Row ${item.sourceRow} · ` : ''}{item.message}
      </li>)}
    </ul>
    {issues.length > 20 && <p className="phase-muted">Showing the first 20 findings.</p>}
  </details>;
}
