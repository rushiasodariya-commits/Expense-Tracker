import { validDay } from '../automation';
import { categoryNames, merchantTrades, statementMerchants, transactionDescriptions } from './dictionary';

type Direction = 'debit' | 'credit';
type CategoryName = keyof typeof categoryNames;
type FlowHint = 'expense' | 'income' | 'refund' | 'reversal' | 'reimbursement' | 'transfer' | 'investment' | 'verification' | 'unresolved';

export interface StatementSuggestionRow {
  description: string;
  direction: Direction;
  merchant?: string | null;
  merchantId?: string | null;
  method?: string | null;
  counterparty?: string | null;
  reference?: string | null;
  amountMinor?: number;
  date?: string;
}

export interface StatementRule {
  id: string;
  ownerId: string;
  merchantKey: string;
  categoryId: string | null;
  blocked: boolean;
  descriptionContains?: string | null;
  direction?: Direction | null;
}

export interface ConfirmedCategory {
  ownerId: string;
  merchantKey: string;
  categoryId: string;
  description?: string | null;
  direction?: Direction | null;
}

export interface StatementCategoryInput {
  ownerId: string;
  categories: readonly { id: string; name: string | null; user_id?: string | null }[];
  rules?: readonly StatementRule[];
  history?: readonly ConfirmedCategory[];
}

export interface StatementCategorySuggestion {
  categoryId: string | null;
  confidence: 'high' | 'review' | 'unresolved';
  reason: string;
  merchantKey: string;
  merchantName: string;
  flowHint: FlowHint;
  categoryLabel?: string;
  identifiableBusiness?: boolean;
}

const normalize = (value: string) => value.slice(0, 2048).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[’']/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const hasPhrase = (text: string, phrase: string) => !!phrase && ` ${text} `.includes(` ${phrase} `);
const merchantIdentity = (value: string) => normalize(value)
  .replace(/\s+(?:(?:pvt|private)\s+)?(?:ltd|limited|llp)$/, '').slice(0, 120).trim();

const aliases = statementMerchants.flatMap(merchant => merchant.aliases.map(alias => ({ alias: merchantIdentity(alias), merchant })));
const exactAlias = new Map(aliases.map(({ alias, merchant }) => [alias, merchant]));
const vpaPattern = /\b([a-z0-9][a-z0-9._-]{1,63})@([a-z][a-z0-9]{1,31})\b/i;
const railPattern = /\b(?:upi|imps|neft|rtgs|p2p)\b/;
const genericNarration = new Set('upi imps neft rtgs p2p p2m pos ach nach ecs inb ecom card atm chq cheque cash debit credit dr cr payment pay sent to from transfer received unknown misc transaction purchase withdrawal deposit auth autopay'.split(' '));
const narrationPrefix = /^(?:(?:upi|imps|neft|rtgs|p2p|pos|ach|nach|ecs|inb|ecom|card|debit|credit|dr|cr|payment|pay|sent|to|from|transfer|received|purchase)\s+)+/;

function selectNamedMerchant(narration: string) {
  const matches = aliases.filter(({ alias }) => hasPhrase(narration, alias));
  const specific = matches.filter(({ alias }, _, list) => !list.some(candidate =>
    candidate.alias !== alias && hasPhrase(candidate.alias, alias)));
  const unique = [...new Set(specific.map(match => match.merchant))];
  const underlying = unique.filter(merchant => !merchant.intermediary);
  return underlying.length === 1 ? underlying[0] : unique.length === 1 ? unique[0] : undefined;
}

function counterpartKey(value: string) {
  const vpa = value.match(vpaPattern);
  const key = vpa ? normalize(`${vpa[1]}@${vpa[2]}`) : merchantIdentity(value);
  return /\p{L}/u.test(key) && key.split(' ').some(part => !genericNarration.has(part)) ? key : '';
}

function merchantMemo(value: string) {
  return normalize(value.slice(0, 2048).replace(/\b[a-z0-9._-]+@[a-z][a-z0-9]+\b/gi, ' '))
    .replace(/\b(?:\d+|upi|dr|cr|imps|neft|rtgs|pos|ach|nach)\b/g, ' ').replace(/\s+/g, ' ').trim();
}

function rowContext(row: StatementSuggestionRow) {
  const source = row.description.slice(0, 2048);
  const narration = normalize(source);
  const vpa = row.merchantId?.match(vpaPattern) ?? source.match(vpaPattern);
  const counterpart = row.counterparty || '';
  const plainCounterpart = row.counterparty && !row.counterparty.includes('@') ? row.counterparty : '';
  const supplied = row.merchant?.includes('@') ? plainCounterpart : row.merchant || plainCounterpart || '';
  const suppliedKey = counterpartKey(supplied);
  // Generic narrations and personal handles are useful for grouping only when they preserve an identity.
  const upiName = source.match(/\bUPI\s*[/-]\s*(?:(?:DR|CR)\s*[/-]\s*)?\d{6,25}\s*[/-]\s*([\p{L}][\p{L}\p{N}. &'’]{1,75})(?=[/-]|$)/iu)?.[1] ?? '';
  const posName = source.match(/^(?:pos|ecom|card purchase)\s*[:/*-]\s*([\p{L}][\p{L}\p{N}. &'’]{1,75})(?=[/*-]|$)/iu)?.[1] ?? '';
  const segments = source.split(/\s*[/|;]\s*|(?<=\b(?:UPI|POS|P2M|P2P|AUTOPAY))\s*-\s*|\s*-\s*(?=[*x•]{3,})/iu, 12);
  const structuredName = segments.length > 1 ? segments.find(part => !part.includes('@') && counterpartKey(part)) : undefined;
  const descriptor = (structuredName || upiName || posName || (suppliedKey ? supplied : '') || source)
    .replace(/(?:\s|-)*[*•x]{3,}.*$/iu, '').replace(/\s*-\s*(?:payment|debit|credit)\s*$/iu, '').trim();
  const descriptorKey = counterpartKey(descriptor).replace(narrationPrefix, '');
  const vpaMerchant = vpa && exactAlias.get(merchantIdentity(vpa[1]));
  const rail = railPattern.test(`${narration} ${normalize(row.method ?? '')}`);
  const explicit = exactAlias.get(descriptorKey || narration.replace(narrationPrefix, ''));
  const mentioned = selectNamedMerchant(narration);
  const processorMerchant = explicit?.intermediary && !rail && mentioned && !mentioned.intermediary
    && segments.some(part => exactAlias.get(merchantIdentity(part)) === mentioned);
  const dictionary = processorMerchant ? mentioned : explicit ?? vpaMerchant
    ?? (!rail && (!descriptorKey || descriptorKey === narration.replace(narrationPrefix, '')) ? mentioned : undefined);
  const key = dictionary ? merchantIdentity(dictionary.name) :
    structuredName || suppliedKey || upiName || posName ? descriptorKey : counterpartKey(plainCounterpart);
  const display = descriptor === descriptor.toUpperCase()
    ? descriptor.toLocaleLowerCase('en-IN').replace(/(^|[\s-])\p{L}/gu, letter => letter.toLocaleUpperCase('en-IN'))
    : descriptor;
  const name = dictionary?.name ?? (descriptorKey ? display.slice(0, 72) : '');
  const weakAlias = !!dictionary && dictionary === vpaMerchant && dictionary !== explicit && dictionary !== mentioned;
  const personToPerson = /\bp2p\b/.test(narration) || ((!dictionary?.category || weakAlias) && rail);
  const memo = merchantMemo(source);
  const identity = counterpartKey(plainCounterpart || upiName || descriptor || counterpart || vpa?.[0] || '');
  const trades = descriptorKey && !dictionary?.intermediary && !/\bp2p\b|\b(?:for|roommate|my share)\b/.test(narration)
    ? merchantTrades.filter(([, matcher]) => matcher.test(descriptorKey)).map(([category]) => category) : [];
  return { key, name, memo, narration, dictionary, personToPerson, identity, trades,
    legacyKey: suppliedKey.replace(narrationPrefix, ''),
    structured: !!structuredName || /\b(?:pos|p2m)\b/.test(narration) };
}

function flowHint(row: StatementSuggestionRow, context: ReturnType<typeof rowContext>, category?: CategoryName): FlowHint {
  const { narration, personToPerson } = context;
  if (/\b(?:mandate verification|test credit|verification deposit|penny drop|penny test)\b/.test(narration)) return 'verification';
  if (/\b(?:reversal|reversed|chargeback)\b/.test(narration)) return 'reversal';
  if (row.direction === 'credit' && /\b(?:refund|refunded)\b/.test(narration)) return 'refund';
  if (/\b(?:own account transfer|self transfer|transfer to self|transfer to my account|savings transfer|transfer to savings|transfer from savings|credit card payment|cc bill payment)\b/.test(narration)) return 'transfer';
  if (/\b(?:fixed deposit|fd (?:creation|booking|maturity|redemption|renewal|sweep)|mutual funds?|systematic investment plan|sip installment|investment (?:purchase|withdrawal|transfer|redemption))\b/.test(narration)) return 'investment';
  if (row.direction === 'credit' && /\b(?:salary credit|payroll credit|payroll deposit|interest credit|interest paid|sb interest|savings interest)\b/.test(narration)) return 'income';
  if (row.direction === 'credit' && /\b(?:reimbursement|reimburse|reimbursed|my share|bill split)\b/.test(narration)) return 'reimbursement';
  if (/\b(?:reimburs(?:e|ement|ed)|settlement|repay(?:ment|ing)?|borrow(?:ed|ing)?|lent|loan|gift|split bill)\b/.test(narration)) return 'unresolved';
  if ((personToPerson && !context.trades.length) || context.dictionary?.intermediary) return 'unresolved';
  if (row.direction === 'debit' && (context.dictionary?.category || category)) return 'expense';
  return 'unresolved';
}

function groupByMerchant<T extends { merchantKey: string }>(rows: readonly T[]) {
  const result = new Map<string, T[]>();
  for (const row of rows) {
    const key = merchantIdentity(row.merchantKey);
    if (!key) continue;
    const group = result.get(key);
    if (group) group.push(row);
    else result.set(key, [row]);
  }
  return result;
}

export function createStatementCategorizer(input: StatementCategoryInput) {
  const categories = input.categories.filter(row => row.user_id === undefined || row.user_id === input.ownerId);
  const categoryIds = new Set(categories.map(item => item.id));
  const categoriesByName = new Map<string, string | null>();
  for (const item of categories) {
    const name = normalize(item.name ?? '');
    categoriesByName.set(name, categoriesByName.has(name) ? null : item.id);
  }
  const rules = groupByMerchant((input.rules ?? []).filter(rule => rule.ownerId === input.ownerId
    && (rule.blocked || rule.categoryId !== null && categoryIds.has(rule.categoryId))));
  const history = groupByMerchant((input.history ?? []).filter(entry => entry.ownerId === input.ownerId && categoryIds.has(entry.categoryId))
    .map(entry => ({ ...entry, memo: merchantMemo(entry.description ?? '') })));
  const resolveCategory = (category: CategoryName) => {
    for (const name of categoryNames[category]) {
      const match = categoriesByName.get(normalize(name));
      if (match !== undefined) return match;
    }
    return null;
  };

  return (row: StatementSuggestionRow): StatementCategorySuggestion => {
    const context = rowContext(row);
    const { key, name, narration, dictionary } = context;
    const clues = [...new Set(transactionDescriptions.filter(([, matcher]) => matcher.test(narration)).map(([category]) => category))];
    const described = clues.length === 1 ? clues[0] : undefined;
    const trade = context.trades.length === 1 ? context.trades[0] : undefined;
    const hint = flowHint(row, context, described ?? trade);
    const identifiableBusiness = Boolean(dictionary && !dictionary.intermediary || trade);
    const response = (reason: string, categoryId: string | null = null, confidence: StatementCategorySuggestion['confidence'] = 'unresolved',
      categoryLabel?: string, treatment = hint): StatementCategorySuggestion =>
      ({ categoryId, confidence, reason, merchantKey: key, merchantName: name, flowHint: treatment, categoryLabel, identifiableBusiness });

    const savedFor = <T,>(map: Map<string, T[]>) => map.get(key) ?? map.get(context.legacyKey) ?? [];
    const eligibleRules = savedFor(rules).filter(rule => (!rule.direction || rule.direction === row.direction)
      && (!rule.descriptionContains || hasPhrase(narration, normalize(rule.descriptionContains))));
    if (eligibleRules.some(rule => rule.blocked)) return response('You disabled suggestions that match this merchant rule.');
    const specificity = (rule: StatementRule) => Number(!!rule.direction) + 2 * Number(!!rule.descriptionContains);
    const best = Math.max(0, ...eligibleRules.map(specificity));
    const ruleIds = [...new Set(eligibleRules.filter(rule => specificity(rule) === best).map(rule => rule.categoryId))];
    if (ruleIds.length > 1) return response('Several of your rules match. Choose the category for this transaction.');
    if (hint !== 'expense' && hint !== 'unresolved') return response('Review the cash movement and its accounting treatment.');
    if (ruleIds[0]) return response('Matches your saved merchant rule.', ruleIds[0], 'high', undefined, row.direction === 'debit' ? 'expense' : hint);
    if (row.direction !== 'debit') return response('Review this credit before assigning its accounting treatment.');
    const confirmations = savedFor(history).filter(entry => !entry.direction || entry.direction === row.direction);
    const memoMatches = confirmations.filter(entry => hasPhrase(context.memo, entry.memo));
    const decisions = memoMatches.length ? memoMatches : confirmations;
    const confirmedCategories = [...new Set(decisions.map(entry => entry.categoryId))];
    if (confirmedCategories.length > 1) return response('Your past confirmations use different categories for this merchant.');
    if (confirmedCategories[0]) return response('Based on your previously confirmed transactions.', confirmedCategories[0], 'review');

    if (clues.length > 1 || context.trades.length > 1 || (described && (dictionary?.category ?? trade) && described !== (dictionary?.category ?? trade))) {
      return response('The merchant and description suggest more than one category.');
    }
    const family = described ?? dictionary?.category ?? trade;
    if (!family) return response(dictionary ? 'The merchant has several possible spending purposes.' : 'Merchant or transaction purpose needs review.');
    const categoryId = resolveCategory(family);
    const label = categoryNames[family][0];
    if (!categoryId) return response('No matching category is available in your ledger. Choose an existing category or leave this unresolved.', null, 'review', label);
    const high = !described && (Boolean(dictionary?.category) && !context.personToPerson ||
      Boolean(trade && context.structured && !['education', 'utilities'].includes(trade)));
    return response(dictionary?.category ? 'Recognized merchant or merchant alias.' : trade ?
      'The named payee identifies a specific trade.' : 'Recognizable wording in the statement.',
    categoryId, high ? 'high' : 'review', label);
  };
}

export function suggestStatementCategory(row: StatementSuggestionRow, input: StatementCategoryInput) {
  return createStatementCategorizer(input)(row);
}

export interface StatementReimbursementCandidate extends StatementSuggestionRow {
  id: string;
  ownerId: string;
  date: string;
  amountMinor: number;
  linkedMinor?: number;
  accountId?: string | null;
  categoryId?: string | null;
  kind?: string | null;
}

export interface StatementRelationshipEvidence {
  ownerId: string;
  counterpartyKey: string;
  merchantKey?: string | null;
  categoryId?: string | null;
}

export interface StatementReimbursementSuggestion {
  creditId: string;
  expenseId: string;
  amountMinor: number;
  confidence: 'review';
  evidence: string[];
  match: 'exact' | 'approximate' | 'split' | 'context';
  alternatives: number;
}

const reimbursementClue = /\b(?:reimbursement|reimburse|reimbursed|my share|split|bill share|paid back|refund|refunded|reversal|reversed|chargeback)\b/;
const refundClue = /\b(?:refund|refunded|reversal|reversed|chargeback)\b/;
const nonExpenseCreditClue = /\b(?:loan(?: repayment| settlement)?|borrowed|lent|cashback|gift(?: received)?|account opening|salary credit|payroll credit|payroll deposit|interest credit|interest paid)\b/;
const dayNumber = (day: string) => Date.parse(day + 'T12:00:00Z') / 86_400_000;

function candidate(row: StatementReimbursementCandidate) {
  const used = row.linkedMinor ?? 0;
  if (!row.id || !validDay(row.date) || !Number.isSafeInteger(row.amountMinor)
    || !Number.isSafeInteger(used) || used < 0 || used >= row.amountMinor) return undefined;
  const context = rowContext(row);
  const purpose = new Set(transactionDescriptions.filter(([, pattern]) => pattern.test(context.narration)).map(([name]) => name));
  return { row, remaining: row.amountMinor - used, day: dayNumber(row.date), context, purpose };
}

function lowerBound<T extends { day: number }>(rows: T[], day: number) {
  let start = 0;
  let end = rows.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (rows[middle].day < day) start = middle + 1;
    else end = middle;
  }
  return start;
}

function splitLabel(credit: number, expense: number) {
  const ratios = [[1, 2], [1, 3], [2, 3], [1, 4], [3, 4], [1, 5], [2, 5], [3, 5], [4, 5]];
  for (const [numerator, denominator] of ratios) {
    const exactMinor = Math.floor(expense / denominator) * numerator
      + Math.round((expense % denominator) * numerator / denominator);
    if (Math.abs(credit - exactMinor) <= Math.min(500, Math.floor(exactMinor / 100))) {
      return `Close to a ${numerator}/${denominator} split of the original expense.`;
    }
  }
}

export function suggestReimbursements(
  credits: readonly StatementReimbursementCandidate[],
  expenses: readonly StatementReimbursementCandidate[],
  input: { ownerId: string; relationships?: readonly StatementRelationshipEvidence[]; fullCreditOnly?: boolean },
): StatementReimbursementSuggestion[] {
  const prepared = expenses.filter(row => row.ownerId === input.ownerId && row.direction === 'debit'
    && (!row.kind || row.kind === 'expense' || row.kind === 'shared-expense' || row.kind === 'provisional'))
    .map(candidate).filter(entry => entry !== undefined).sort((a, b) => a.day - b.day);
  const relationships = new Map<string, StatementRelationshipEvidence[]>();
  for (const row of input.relationships ?? []) {
    if (row.ownerId !== input.ownerId || !row.counterpartyKey || (!row.merchantKey && !row.categoryId)) continue;
    const key = counterpartKey(row.counterpartyKey);
    const group = relationships.get(key);
    if (group) group.push(row);
    else if (key) relationships.set(key, [row]);
  }
  const output: StatementReimbursementSuggestion[] = [];
  const seenCredits = new Set<string>();
  for (const row of credits) {
    if (row.ownerId !== input.ownerId || row.direction !== 'credit' || seenCredits.has(row.id)
      || (row.kind && !['unresolved', 'reimbursement', 'refund', 'reversal'].includes(row.kind))) continue;
    seenCredits.add(row.id);
    const credit = candidate(row);
    if (!credit) continue;
    const creditHint = flowHint(row, credit.context);
    if (creditHint === 'income' || creditHint === 'transfer' || creditHint === 'investment' || creditHint === 'verification'
      || nonExpenseCreditClue.test(credit.context.narration)) continue;
    const explicit = reimbursementClue.test(credit.context.narration);
    const isRefund = row.kind === 'refund' || row.kind === 'reversal' || refundClue.test(credit.context.narration);
    if (!credit.context.identity && !explicit && !isRefund) continue;
    const options: (StatementReimbursementSuggestion & { score: number; days: number })[] = [];
    const seenExpenses = new Set<string>();
    for (let index = lowerBound(prepared, credit.day - 60); index < prepared.length && prepared[index].day <= credit.day; index++) {
      const expense = prepared[index];
      if (input.fullCreditOnly && credit.remaining > expense.remaining) continue;
      if (isRefund && row.accountId !== undefined && expense.row.accountId !== undefined && row.accountId !== expense.row.accountId) continue;
      if (expense.row.id === row.id || seenExpenses.has(expense.row.id)) continue;
      seenExpenses.add(expense.row.id);
      const days = credit.day - expense.day;
      const sameMerchant = !!credit.context.key && credit.context.key === expense.context.key;
      const referenceMatch = !!row.reference && row.reference === expense.row.reference;
      const knownRelationship = relationships.get(credit.context.identity)?.some(relationship =>
        !!(relationship.merchantKey && merchantIdentity(relationship.merchantKey) === expense.context.key
          || relationship.categoryId && relationship.categoryId === expense.row.categoryId));
      const namedPurpose = explicit && days <= 21 && credit.purpose.size === 1 && expense.purpose.size === 1
        && [...credit.purpose].some(purpose => expense.purpose.has(purpose));
      if (isRefund && !sameMerchant && !referenceMatch) continue;
      if (days > 35 && !explicit && !knownRelationship && !sameMerchant && !referenceMatch) continue;
      const difference = Math.abs(expense.remaining - credit.remaining);
      const approximate = difference <= Math.min(500, Math.floor(expense.remaining / 50));
      const split = splitLabel(credit.remaining, expense.row.amountMinor);
      const corroborated = sameMerchant || referenceMatch || !!knownRelationship || namedPurpose;
      if (expense.row.kind === 'provisional' && !explicit && !corroborated) continue;
      if (credit.remaining > expense.remaining && (split || days > 35) && !corroborated) continue;
      const match = difference === 0 ? 'exact' : approximate ? 'approximate' : split ? 'split' : 'context';
      if ((match === 'context' && !corroborated) || (match === 'approximate' && !explicit && !corroborated && days > 14)) continue;
      if (match === 'context' && credit.remaining > expense.remaining && !referenceMatch && !(explicit && corroborated)) continue;
      const evidence = [`Expense occurred ${days === 0 ? 'the same day' : `${days} day${days === 1 ? '' : 's'} earlier`}.`];
      if (referenceMatch) evidence.push('The statement references match.');
      if (sameMerchant) evidence.push('The merchant identities match.');
      if (knownRelationship) evidence.push('You previously confirmed a matching counterparty relationship.');
      if (namedPurpose) evidence.push('Both descriptions mention the same type of purchase.');
      if (explicit) evidence.push('The credit narration mentions a possible split, refund, or repayment.');
      if (match === 'exact') evidence.push('The remaining amounts match exactly.');
      if (match === 'approximate') evidence.push('The remaining amounts are close.');
      if (match === 'split' && split) evidence.push(split);
      const score = Number(referenceMatch) * 12 + Number(sameMerchant) * 8 + Number(!!knownRelationship) * 5 + Number(explicit) * 3 + Number(namedPurpose) * 2
        + (match === 'exact' ? 4 : match === 'approximate' ? 3 : match === 'split' ? 2 : 0);
      options.push({
        creditId: row.id, expenseId: expense.row.id, amountMinor: Math.min(credit.remaining, expense.remaining),
        confidence: 'review', evidence, match, alternatives: 0, score, days,
      });
    }
    options.sort((a, b) => b.score - a.score || a.days - b.days || a.expenseId.localeCompare(b.expenseId));
    output.push(...options.slice(0, 3).map(({ score: _score, days: _days, ...option }) =>
      ({ ...option, alternatives: options.length - 1 })));
  }
  return output;
}
