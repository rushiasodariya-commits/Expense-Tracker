import type { StatementRow } from './parser';
import { ledgerDayStart, localDate, MAX_POSTING, readNote } from '../ledger';
import type { Posting } from '../transactions';

export const statementClassifications = [
  'unresolved', 'expense', 'shared-expense', 'income', 'gift', 'transfer', 'savings', 'investment',
  'lent', 'borrowed', 'loan-repayment', 'verification', 'refund', 'reversal', 'reimbursement',
] as const;
export type StatementClassification = typeof statementClassifications[number];
export type StatementDraft = {
  row: StatementRow;
  classification: StatementClassification;
  categoryId?: string | null;
  displayName?: string;
  link?: { id: string } | { sourceRow: number };
  allowPossibleDuplicate?: boolean;
  skip?: boolean;
};
type CashRow = Pick<StatementRow, 'direction' | 'amountCents'>;
export const isStatementCredit = (kind: StatementClassification) =>
  kind === 'refund' || kind === 'reversal' || kind === 'reimbursement';
const isStatementExpense = (kind: StatementClassification) => kind === 'expense' || kind === 'shared-expense';

export function statementPostingType(direction: CashRow['direction'], kind: StatementClassification) {
  if (!statementClassifications.includes(kind) || (direction !== 'credit' && direction !== 'debit') ||
      (direction !== 'debit' && (isStatementExpense(kind) || kind === 'lent')) ||
      (direction !== 'credit' && (kind === 'income' || kind === 'borrowed' || isStatementCredit(kind)))) {
    throw new Error('This classification is incompatible with the payment direction.');
  }
  if (isStatementExpense(kind) || (kind === 'gift' && direction === 'debit')) return 'expense';
  if (kind === 'income' || isStatementCredit(kind)) return 'income';
  return direction === 'credit' ? 'transfer_in' : 'transfer_out';
}

export function statementDate(day: string) {
  const date = ledgerDayStart(day);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(date.getTime()) ||
      localDate(date) !== day || day < '1900-01-01' || day > localDate()) {
    throw new Error('Choose a valid statement date on or before today.');
  }
  return date.toISOString();
}

export function validateStatementAmount(amountCents: number) {
  if (!Number.isSafeInteger(amountCents) || amountCents < 1 || amountCents > MAX_POSTING) {
    throw new Error('Statement amounts must be positive and precise to the paise.');
  }
}

export function summarizeStatementCash(rows: { row: CashRow; classification: StatementClassification }[]) {
  const total = { cashIn: 0, cashOut: 0, grossExpenses: 0, reimbursements: 0, netExpenses: 0,
    income: 0, savingsInvestmentIn: 0, savingsInvestmentOut: 0, unresolved: 0 };
  for (const { row, classification } of rows) {
    const amount = row.amountCents;
    const incoming = row.direction === 'credit';
    total[incoming ? 'cashIn' : 'cashOut'] += amount;
    if (isStatementExpense(classification) || (classification === 'gift' && !incoming)) total.grossExpenses += amount;
    if (isStatementCredit(classification)) total.reimbursements += amount;
    if (classification === 'income') total.income += amount;
    if (classification === 'savings' || classification === 'investment') {
      total[incoming ? 'savingsInvestmentIn' : 'savingsInvestmentOut'] += amount;
    }
    if (classification === 'unresolved') total.unresolved += amount;
  }
  total.netExpenses = total.grossExpenses - total.reimbursements;
  return total;
}

export function sanitizeStatementName(value?: string | null) {
  return (value ?? '').normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}[\]<>]/gu, ' ')
    .replace(/\b[\w.+-]+@[\w.-]+\b/gu, ' ')
    .replace(/\b(?:\+?91[ -]?)?[6-9]\d{4}[ -]?\d{5}\b/gu, ' ')
    .replace(/\b[A-Z]{4}0[A-Z0-9]{6}\b/giu, ' ')
    .replace(/\b(?:\d[ -]?){6,}\b/gu, ' ')
    .replace(/\b(?:[A-Z]*\d[A-Z0-9]*){10,}\b/giu, ' ')
    .replace(/\s+/gu, ' ').trim();
}

export function privateStatementText(value?: string | null) {
  return sanitizeStatementName(value).slice(0, 160);
}

export function readStatementPosting(row: Pick<Posting, 'note'>) {
  const { fields } = readNote(row.note);
  const batchId = fields['stmt-batch']?.[0];
  const classification = fields['stmt-kind']?.[0] as StatementClassification;
  if (!batchId || !statementClassifications.includes(classification)) return null;
  return { batchId, classification, link: fields.refund?.[0], edited: fields['stmt-edited']?.[0] === 'true',
    displayName: fields['stmt-name']?.[0], partyKey: fields['stmt-party']?.[0] };
}

export function statementDirection(type: string) {
  return type === 'income' || type === 'transfer_in' ? 'credit' : 'debit';
}
