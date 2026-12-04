import { formatCurrency } from '../utils';
import { isStatementCredit, summarizeStatementCash, type StatementClassification, type StatementDraft } from './accounting';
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

type ReviewCredit = { id: string; row: Pick<StatementRow, 'date' | 'direction' | 'amountCents'>; decision: Pick<StatementDraft, 'classification' | 'link'> };
type CreditTarget = { id: string; date: string; amountMinor: number; linkedMinor: number; accountId: string | null };

export function reviewAccounting(items: readonly ReviewCredit[], targets: readonly CreditTarget[], accountId: string) {
  const invalid = new Set<string>();
  const targetsById = new Map(targets.map(target => [target.id, target]));
  const allocations = new Map<string, { total: number; ids: string[] }>();
  for (const { id, row, decision } of items) {
    if (!isLinkedClassification(decision.classification)) continue;
    const targetId = relationshipKey(decision.link);
    const target = targetsById.get(targetId);
    if (!target || id === targetId || row.direction !== 'credit' || target.date > row.date ||
      (decision.classification !== 'reimbursement' && target.accountId !== accountId)) {
      invalid.add(id);
      continue;
    }
    const allocation = allocations.get(targetId) ?? { total: 0, ids: [] };
    allocation.total += row.amountCents;
    allocation.ids.push(id);
    allocations.set(targetId, allocation);
  }
  const reserved = new Map<string, number>();
  for (const [targetId, allocation] of allocations) {
    const target = targetsById.get(targetId)!;
    if (allocation.total > target.amountMinor - target.linkedMinor) {
      for (const id of allocation.ids) invalid.add(id);
    } else reserved.set(targetId, allocation.total);
  }
  return {
    invalid,
    reserved,
    summary: summarizeStatementCash(items.map(({ id, row, decision }) => ({
      row, classification: invalid.has(id) ? 'unresolved' : decision.classification,
    }))),
  };
}

export function bulkExpenseEligible(item: {
  row: Pick<StatementRow, 'direction'>;
  duplicate?: { status: string };
  decision: { classification: StatementClassification; included?: boolean };
  suggestion?: { flowHint: string };
}) {
  return item.row.direction === 'debit' && item.decision.classification === 'unresolved' &&
    (!item.suggestion || ['expense', 'unresolved'].includes(item.suggestion.flowHint)) &&
    item.decision.included !== false && item.duplicate?.status !== 'exact' && item.duplicate?.status !== 'possible';
}
