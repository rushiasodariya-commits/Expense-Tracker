import { formatCurrency } from '../utils';
import { isStatementCredit, type StatementClassification, type StatementDraft } from './accounting';
import type { StatementMapping, StatementRow } from './parser';

export const emptyStatementMapping = (): StatementMapping => ({ headerRow: 0, date: -1 });
export const isLinkedClassification = isStatementCredit;
export const isCategoryClassification = (kind: StatementClassification) => ['expense', 'shared-expense', 'income', 'gift'].includes(kind);

export const classificationLabels: Record<StatementClassification, string> = {
  unresolved: 'Unresolved', expense: 'Personal expense', 'shared-expense': 'Shared expense', income: 'Income',
  gift: 'Gift', transfer: 'Own-account transfer', savings: 'Savings movement', investment: 'Investment or fixed deposit',
  lent: 'Money lent', borrowed: 'Money borrowed', 'loan-repayment': 'Loan repayment', verification: 'Mandate verification',
  refund: 'Refund', reversal: 'Reversal', reimbursement: 'Expense reimbursement',
};

export function allowedClassifications(direction: StatementRow['direction']) {
  const excluded: StatementClassification[] = direction === 'debit' ? ['income', 'borrowed', 'refund', 'reversal', 'reimbursement'] : ['expense', 'shared-expense', 'lent'];
  return (Object.keys(classificationLabels) as StatementClassification[]).filter(kind => !excluded.includes(kind));
}

export function statementAmount(minor: number, currency: string) {
  return formatCurrency(minor, currency, true);
}

export function relationshipKey(link: StatementDraft['link']) {
  return !link ? '' : 'id' in link ? link.id : `source:${link.sourceRow}`;
}
