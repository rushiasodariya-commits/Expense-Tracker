import { normalizeMerchant } from '../automation';
import type { CapturePreferences } from '../native';
import type { friendLedger } from '../planning/store';
import { suggestStatementCategory } from '../statements/suggestions';
import { optionsFor, type Classification, type InboxPayment } from './model';

export type NamedRecord = { id: string; name: string | null };
export type FriendLedger = Awaited<ReturnType<typeof friendLedger>>;

function unique<T>(values: T[]) {
  return new Set(values).size === 1 ? values[0] : undefined;
}

export function suggestPayment(payment: InboxPayment, input: {
  owner: string;
  accounts: NamedRecord[];
  categories: NamedRecord[];
  ledger: FriendLedger;
  confirmed: InboxPayment[];
  mappings: CapturePreferences['accounts'];
  enabled: boolean;
}) {
  const party = normalizeMerchant(payment.party ?? '');
  const matching = input.enabled && party ? input.confirmed.filter(item =>
    !!item.classification && item.direction === payment.direction && normalizeMerchant(item.party ?? '') === party) : [];
  const available = (selected?: string | null) => selected && input.accounts.some(item => item.id === selected) ? selected : '';
  const maskedAccounts = payment.sources.map(source => payment.account_suffix && input.mappings[source + '/' + payment.account_suffix])
    .filter(Boolean) as string[];
  const defaults = payment.sources.map(source => input.mappings[source]).filter(Boolean);
  const account = available(payment.posting_id ? payment.account_id : '') ||
    available(unique(maskedAccounts.length ? maskedAccounts : defaults)) ||
    available(unique(matching.map(item => item.account_id).filter(Boolean)));
  const allowed = optionsFor(payment, payment.direction);
  const direct = allowed.length === 1 ? allowed[0] : undefined;
  if (!input.enabled || !party) {
    return { account, category: '', classification: direct, friend: '', debt: '', reason: '', simple: false };
  }
  const amount = payment.amount_cents ?? 0;
  const sign = payment.direction === 'incoming' ? 1 : -1;
  const friends = input.ledger.balances.filter(row => normalizeMerchant(row.person) === party);
  const shares = friends.filter(row => !row.id.startsWith('legacy:') && amount > 0 && sign * row.shared >= amount);
  const debts = input.ledger.debts.filter(row => !row.settled_at &&
    (normalizeMerchant(row.borrower_name) === party || friends.some(friend => friend.id === row.friend_id)) &&
    amount > 0 && sign * row.balance_remaining_cents >= amount);
  const sameClass = unique(matching.map(item => item.classification));
  const categoryIds = matching.map(item => item.category_id).filter(Boolean);
  const remembered = unique(categoryIds);
  const dictionary = suggestStatementCategory({ description: payment.party ?? '', merchant: payment.party,
    direction: payment.direction === 'incoming' ? 'credit' : 'debit', method: 'UPI' }, {
    ownerId: input.owner, categories: input.categories,
  });
  const category = input.categories.some(row => row.id === remembered) ? remembered ?? '' :
    categoryIds.length === 0 && payment.direction === 'outgoing' ? dictionary.categoryId ?? '' : '';
  let classification: Classification | undefined = direct;
  let reason = '';
  let friend = '';
  let debt = '';
  if (!classification && shares.length + debts.length === 1) {
    const match: Classification = shares.length ? sign > 0 ? 'friend-in' : 'friend-out' : sign > 0 ? 'loan-in' : 'loan-out';
    if (allowed.includes(match)) {
      classification = match;
      friend = shares[0]?.id ?? '';
      debt = debts[0]?.id ?? '';
      reason = 'The counterparty matches one outstanding balance.';
    }
  } else if (!classification && shares.length + debts.length > 1) {
    reason = 'Several outstanding balances match. Choose the intended record.';
  } else if (!classification && sameClass && allowed.includes(sameClass) && !friends.length) {
    classification = sameClass;
    reason = 'Based on your confirmed payments with this counterparty.';
  } else if (!classification && category && dictionary.identifiableBusiness && !friends.length && allowed.includes('expense')) {
    classification = 'expense';
    reason = dictionary.reason;
  }
  const simple = !!account && !!classification && !friends.length && !debts.length &&
    ['expense', 'income', 'cashback'].includes(classification) && (classification !== 'expense' || !!category) &&
    (matching.length > 0 && sameClass === classification || dictionary.confidence === 'high' && classification === 'expense');
  return { account, category, classification, friend, debt, reason, simple };
}
