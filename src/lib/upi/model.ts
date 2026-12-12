import { z } from 'zod';
import { MAX_POSTING, parseMinorUnits } from '../ledger';
import { calculateShares, SELF } from '../sharedMath';

export const paymentStatuses = ['unknown', 'pending', 'successful', 'failed', 'cancelled', 'debited_unresolved', 'reversed', 'refunded'] as const;
export const paymentStatusLabels: Record<typeof paymentStatuses[number], string> = {
  unknown: 'Unknown', pending: 'Pending', successful: 'Successful', failed: 'Failed', cancelled: 'Cancelled',
  debited_unresolved: 'Debited, unresolved', reversed: 'Reversed', refunded: 'Refunded',
};
const direction = z.enum(['incoming', 'outgoing', 'unknown']);
const kind = z.enum(['payment', 'refund', 'reversal']);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const reference = z.string().regex(/^(?!0{12}$)\d{12}$/).nullable();
const amount = z.number().int().min(1).max(MAX_POSTING).nullable();
export const smsMethods = ['bank', 'upi', 'card', 'atm', 'transfer', 'repayment'] as const;
export type SmsMethod = typeof smsMethods[number];

export const observation = z.object({
  id: digest, capture_key: digest, source: z.string(), posted_at: z.iso.datetime(), detected_at: z.iso.datetime(),
  direction, kind, status: z.enum(paymentStatuses), debit: z.boolean(), confidence: z.number().int().min(0).max(100),
  amount_cents: amount, party: z.string().max(70).nullable(), account_suffix: z.string().regex(/^\d{4}$/).nullable(),
  reference, original_reference: reference, occurred_on: z.iso.date().nullable(), occurred_at: z.iso.datetime().nullable(),
  sms_method: z.enum(smsMethods).optional(),
});
export type Observation = z.infer<typeof observation>;

export type InboxPayment = {
  id: string;
  version: number;
  kind: z.infer<typeof kind>;
  direction: z.infer<typeof direction>;
  payment_status: typeof paymentStatuses[number];
  review_status: 'unreviewed' | 'later' | 'dismissed' | 'confirmed' | 'reconciled';
  amount_cents: number | null;
  currency: 'INR';
  party: string | null;
  account_suffix: string | null;
  sources: string[];
  confidence: number;
  reference: string | null;
  original_reference: string | null;
  occurred_on: string | null;
  occurred_at: string | null;
  first_detected_at: string;
  last_posted_at: string;
  debit_observed: boolean;
  review_after: string | null;
  related_payment_id: string | null;
  posting_id: string | null;
  ledger_group_id: string | null;
  account_id: string | null;
  category_id: string | null;
  booked_amount_cents: number | null;
  classification: Classification | null;
  sms_method?: SmsMethod | null;
};

export const classifications = {
  expense: 'Personal expense', split: 'Split expense', income: 'Income', cashback: 'Cashback',
  lent: 'Money lent to a friend', borrowed: 'Money borrowed from a friend',
  'friend-in': 'Friend repayment received', 'friend-out': 'Repayment to a friend',
  'loan-in': 'Loan recovery', 'loan-out': 'Loan repayment',
  transfer: 'Transfer between accounts', refund: 'Merchant refund', 'split-refund': 'Split expense refund',
  reversal: 'Payment reversal', unresolved: 'Unresolved bank debit',
} as const;
export type Classification = keyof typeof classifications;

const outgoing: Classification[] = ['expense', 'split', 'lent', 'friend-out', 'loan-out', 'transfer', 'unresolved'];
const incoming: Classification[] = ['income', 'cashback', 'borrowed', 'friend-in', 'loan-in', 'transfer', 'refund', 'split-refund', 'reversal'];

export function optionsFor(payment: Pick<InboxPayment, 'kind' | 'payment_status' | 'sms_method'>, flow: InboxPayment['direction']): Classification[] {
  if (payment.kind === 'reversal') return payment.payment_status === 'reversed' && flow === 'incoming' ? ['reversal'] : [];
  if (payment.kind === 'refund') return payment.payment_status === 'refunded' && flow === 'incoming' ? ['refund', 'split-refund'] : [];
  if (payment.payment_status === 'debited_unresolved') return flow === 'outgoing' ? ['unresolved'] : [];
  if (payment.payment_status === 'failed' || payment.payment_status === 'cancelled' || payment.payment_status === 'reversed') return [];
  if (payment.sms_method === 'repayment') return flow === 'unknown' ? [] : ['transfer'];
  return flow === 'outgoing' ? outgoing : flow === 'incoming' ? incoming : [];
}

export function needsAttention(payment: InboxPayment, now = Date.now()) {
  if (payment.review_status === 'reconciled' || payment.review_status === 'dismissed' || payment.review_status === 'confirmed') return false;
  if (payment.payment_status === 'failed' || payment.payment_status === 'cancelled') return false;
  return !payment.review_after || Date.parse(payment.review_after) <= now;
}

export const canBulkReview = (payment: InboxPayment) => needsAttention(payment) && payment.kind === 'payment' &&
  payment.payment_status === 'successful' && payment.amount_cents !== null && payment.direction !== 'unknown' &&
  !payment.posting_id && payment.sms_method !== 'repayment' && !!payment.party && payment.confidence >= 70;

export function inboxShares(total: number, friends: { person: string; value: string }[], mode: 'equal' | 'individual') {
  if (!friends.length || friends.length > 25 || friends.some(row => !row.person || row.person === SELF) ||
    friends.length !== new Set(friends.map(row => row.person)).size) throw new Error('Choose different friends for each share.');
  if (!Number.isSafeInteger(total) || total <= 0 || total > MAX_POSTING) throw new Error('Enter a valid payment amount.');
  const personRows = [{ person: SELF, value: '' }, ...friends];
  if (mode === 'equal') {
    const shares = calculateShares(total, personRows, 'equal');
    if (shares.some(share => share.person !== SELF && share.amount === 0)) throw new Error('Each friend needs a positive share.');
    return shares;
  }
  const shares = friends.map(friend => {
    const amount = parseMinorUnits(friend.value.trim());
    if (amount === null) throw new Error('Enter a positive amount for each friend, with up to two decimal places.');
    return { person: friend.person, amount };
  });
  const remaining = total - shares.reduce((sum, row) => sum + row.amount, 0);
  if (remaining < 0) throw new Error('Friend shares exceed the payment amount.');
  return [{ person: SELF, amount: remaining }, ...shares];
}
