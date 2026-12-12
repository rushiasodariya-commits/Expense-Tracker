import { describe, expect, it } from 'vitest';
import { calculateShares, SELF, type SharedEntry } from './sharedMath';
import { outstandingByBill, splitObligations, type Activity } from './splitObligations';
import { groupPostings, withSmsBadge, type HistoryRow } from './transactions';

const date = '2026-06-15T12:00:00Z';
const bill = (id: string, payer: string, amount: number, shares: SharedEntry['shares']): Activity => ({
  id, occurred_at: date, entry: { kind: 'bill', title: id, amount, paid: [{ person: payer, amount }],
    shares, account: payer === SELF ? 'bank' : null, event: null, category: 'dinner' },
});
const payment = (id: string, from: string, to: string, amount: number, allocations?: SharedEntry['allocations']): Activity => ({
  id, occurred_at: date, entry: { kind: 'settlement', title: id, amount, paid: [{ person: from, amount }],
    shares: [{ person: to, amount }], account: 'bank', event: null, category: null, allocations },
});

describe('shared obligations', () => {
  it('rounds equal shares to exact minor units and rejects a custom mismatch', () => {
    const people = [SELF, 'a', 'b'].map(person => ({ person, value: '3.33' }));
    expect(calculateShares(1000, people, 'equal').map(row => row.amount).sort()).toEqual([333, 333, 334]);
    expect(() => calculateShares(1000, people, 'exact')).toThrow('Shares must add up');
    expect(calculateShares(999, people, 'exact')).toHaveLength(3);
  });

  it('preserves obligations in both directions and allocates across multiple bills', () => {
    const rows = [
      bill('dinner', SELF, 120000, [{ person: SELF, amount: 40000 }, { person: 'a', amount: 40000 }, { person: 'b', amount: 40000 }]),
      bill('trip', 'a', 90000, [{ person: SELF, amount: 30000 }, { person: 'a', amount: 30000 }, { person: 'b', amount: 30000 }]),
      bill('lunch', SELF, 25000, [{ person: SELF, amount: 10000 }, { person: 'a', amount: 15000 }]),
      payment('bank-credit', 'a', SELF, 25000, [{ bill: 'dinner', amount: 15000 }, { bill: 'lunch', amount: 10000 }]),
      payment('sent', SELF, 'a', 30000, [{ bill: 'trip', amount: 30000 }]),
    ];
    const ledger = splitObligations(rows);
    expect(ledger.unallocated.size).toBe(0);
    expect(ledger.obligations.map(o => [o.bill.id, o.friend, o.direction, o.amount - o.settled])).toEqual([
      ['dinner', 'a', 1, 25000], ['dinner', 'b', 1, 40000], ['lunch', 'a', 1, 5000], ['trip', 'a', -1, 0],
    ]);
    const reverse = payment('reverse', SELF, 'a', 25000);
    reverse.entry.source = 'bank-credit';
    expect(splitObligations([...rows, reverse]).obligations[0].settled).toBe(0);
  });

  it('groups the account movement and personal share as one transaction', () => {
    const entry = bill('dinner', SELF, 120000, [{ person: SELF, amount: 40000 }, { person: 'a', amount: 80000 }]).entry;
    const row = { user_id: 'owner', debt_id: null, category_id: null, type: 'expense', occurred_at: date, created_at: date };
    const postings: HistoryRow[] = [
      { ...row, id: 'cash', account_id: 'bank', amount_cents: 120000, note: 'Dinner [shared-cash:dinner]' },
      { ...row, id: 'share', account_id: null, amount_cents: 40000, note: 'Dinner [shared-personal:dinner]' },
    ];
    const groups = groupPostings(postings, new Map([['dinner', entry]]), outstandingByBill([{ id: 'dinner', occurred_at: date, entry }]));
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ type: 'Shared expense', amount: 120000, personalShare: 40000, badges: ['Split'],
      outstanding: { receive: 80000, pay: 0 } });
    expect(withSmsBadge(groups[0], new Set(['cash'])).badges).toEqual(['Split', 'SMS']);
  });
});
