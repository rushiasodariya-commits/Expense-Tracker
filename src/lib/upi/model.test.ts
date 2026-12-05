import { describe, expect, it } from 'vitest';
import { canBulkReview, inboxShares, needsAttention, observation, optionsFor, type InboxPayment } from './model';
import { ownerNet, type SharedEntry } from '../sharedMath';

describe('UPI transaction review', () => {
  const party = 'Synthetic store';
  const payment = { id: 'item', kind: 'payment', direction: 'outgoing', review_status: 'unreviewed',
    payment_status: 'successful', amount_cents: 120_000, party, confidence: 95, review_after: null } as InboxPayment;

  it('reconciles the exact individual shares with the bank debit and personal contribution', () => {
    const shares = inboxShares(120_000, [{ person: 'a', value: '250.00' }, { person: 'b', value: '400' }, { person: 'c', value: '200' }], 'individual');
    expect(shares).toEqual([{ person: 'self', amount: 35_000 }, { person: 'a', amount: 25_000 },
      { person: 'b', amount: 40_000 }, { person: 'c', amount: 20_000 }]);
    const entry: SharedEntry = { kind: 'bill', account: 'bank', category: 'food', event: null, title: party,
      amount: 120_000, paid: [{ person: 'self', amount: 120_000 }], shares };
    expect(ownerNet(entry)).toEqual(shares.slice(1));
  });

  it('handles zero personal share and distributes equal remainders in integer paise', () => {
    expect(inboxShares(201, [{ person: 'a', value: '2.01' }], 'individual')[0]).toEqual({ person: 'self', amount: 0 });
    const equal = inboxShares(101, [{ person: 'a', value: '' }, { person: 'b', value: '' }], 'equal');
    expect(equal.reduce((total, share) => total + share.amount, 0)).toBe(101);
    expect(equal.every(share => share.amount === 33 || share.amount === 34)).toBe(true);
  });

  it.each(['1.001', '-3', '', '0', '1e2', '1,000'])('rejects the invalid share %s', value => {
    expect(() => inboxShares(1000, [{ person: 'a', value }], 'individual')).toThrow();
  });

  it('rejects missing friends, repeated friends, and over-allocation', () => {
    expect(() => inboxShares(1000, [], 'individual')).toThrow();
    expect(() => inboxShares(1000, [{ person: 'a', value: '5' }, { person: 'a', value: '5' }], 'individual')).toThrow();
    expect(() => inboxShares(1000, [{ person: 'a', value: '10.01' }], 'individual')).toThrow();
  });

  it('keeps status, financial classification, and review independent', () => {
    expect(optionsFor({ ...payment, payment_status: 'failed' }, 'outgoing')).toEqual([]);
    expect(optionsFor({ ...payment, payment_status: 'debited_unresolved' }, 'outgoing')).toEqual(['unresolved']);
    expect(optionsFor({ kind: 'refund', payment_status: 'refunded' }, 'incoming')).toEqual(['refund', 'split-refund']);
    expect(optionsFor({ kind: 'reversal', payment_status: 'reversed' }, 'incoming')).toEqual(['reversal']);
    expect(optionsFor({ kind: 'payment', payment_status: 'unknown' }, 'incoming')).toEqual([
      'income', 'cashback', 'borrowed', 'friend-in', 'loan-in', 'transfer', 'refund', 'split-refund', 'reversal',
    ]);
    expect(needsAttention({ ...payment, review_status: 'confirmed' })).toBe(false);
    expect(needsAttention({ ...payment, review_status: 'later', review_after: '2026-12-05T00:00:00Z' },
      Date.parse('2026-12-04T00:00:00Z'))).toBe(false);
    expect(canBulkReview(payment)).toBe(true);
    expect(canBulkReview({ ...payment, payment_status: 'pending' })).toBe(false);
    expect(canBulkReview({ ...payment, amount_cents: null })).toBe(false);
  });

  it('strips unexpected fields from the native observation envelope', () => {
    const now = '2026-12-04T02:00:00Z';
    const input = { id: 'a'.repeat(64), capture_key: 'b'.repeat(64), source: 'com.phonepe.app',
      posted_at: now, detected_at: now, direction: 'incoming', kind: 'payment', status: 'successful',
      debit: false, confidence: 80, amount_cents: 12, party: null, account_suffix: null, reference: null,
      original_reference: null, occurred_on: null, occurred_at: null, raw_text: 'synthetic raw data' };
    expect(observation.parse(input)).not.toHaveProperty('raw_text');
    expect(observation.safeParse({ ...input, amount_cents: 12.1 }).success).toBe(false);
    expect(observation.safeParse({ ...input, account_suffix: '12345678' }).success).toBe(false);
  });
});
