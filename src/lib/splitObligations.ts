import { localDate } from './ledger';
import { activitySign, memberAmount, ownerNet, SELF, type SharedEntry } from './sharedMath';

export type Activity = { id: string; occurred_at: string; entry: SharedEntry };
export type Direction = 1 | -1;
export type Obligation = {
  bill: Activity;
  friend: string;
  direction: Direction;
  amount: number;
  settled: number;
};

export function settlementParty(entry: SharedEntry) {
  const incoming = !memberAmount(entry.paid, SELF);
  return {
    friend: (incoming ? entry.paid : entry.shares).find(row => row.person !== SELF && row.amount > 0)?.person,
    direction: (incoming ? 1 : -1) as Direction,
  };
}

export function splitObligations(activity: Activity[]) {
  const obligations: Obligation[] = [];
  const allocations = new Map<string, Array<{ obligation: Obligation; amount: number }>>();
  const unallocated = new Map<string, number>();
  const reversed = new Set(activity.filter(row => row.entry.kind === 'settlement' && row.entry.source).map(row => row.entry.source));
  const adjustments = new Map<string, Activity[]>();
  for (const row of activity) {
    if (activitySign(row.entry) > 0 || !row.entry.source) continue;
    const children = adjustments.get(row.entry.source) ?? [];
    children.push(row);
    adjustments.set(row.entry.source, children);
  }
  const ascending = [...activity].sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at) || a.id.localeCompare(b.id));
  for (const bill of ascending) {
    if (bill.entry.kind !== 'bill') continue;
    const net = new Map(ownerNet(bill.entry).map(row => [row.person, row.amount]));
    for (const child of adjustments.get(bill.id) ?? []) {
      for (const delta of ownerNet(child.entry)) net.set(delta.person, (net.get(delta.person) ?? 0) + delta.amount);
    }
    for (const [friend, amount] of net) {
      if (amount) obligations.push({ bill, friend, amount: Math.abs(amount), direction: amount > 0 ? 1 : -1, settled: 0 });
    }
  }
  // Allocate explicit repayments before assigning older, unallocated payments FIFO.
  const payments = ascending.filter(row => row.entry.kind === 'settlement' && !row.entry.source && !reversed.has(row.id));
  for (const row of [...payments.filter(item => item.entry.allocations), ...payments.filter(item => !item.entry.allocations)]) {
    const { friend, direction } = settlementParty(row.entry);
    const candidates = obligations.filter(o => o.friend === friend && o.direction === direction &&
      localDate(new Date(o.bill.occurred_at)) <= localDate(new Date(row.occurred_at)) &&
      (!row.entry.event || o.bill.entry.event === row.entry.event));
    let remaining = row.entry.amount;
    const assigned: NonNullable<ReturnType<typeof allocations.get>> = [];
    for (const obligation of candidates) {
      const limit = row.entry.allocations?.find(part => part.bill === obligation.bill.id)?.amount ?? (row.entry.allocations ? 0 : remaining);
      const paid = Math.min(limit, obligation.amount - obligation.settled, remaining);
      if (paid <= 0) continue;
      obligation.settled += paid;
      remaining -= paid;
      assigned.push({ obligation, amount: paid });
    }
    allocations.set(row.id, assigned);
    if (remaining) unallocated.set(row.id, remaining);
  }
  return { obligations, allocations, unallocated, reversed };
}

export function requirePreservedAllocations(
  before: ReturnType<typeof splitObligations>, after: ReturnType<typeof splitObligations>,
) {
  for (const [id, applied] of before.allocations) {
    const revised = after.allocations.get(id) ?? [];
    if (applied.some(old => !revised.some(next => next.obligation.bill.id === old.obligation.bill.id &&
      next.obligation.friend === old.obligation.friend && next.obligation.direction === old.obligation.direction && next.amount >= old.amount))) {
      throw new Error('This change would affect a recorded repayment. Reverse or correct that settlement in Friends first.');
    }
  }
}

export function outstandingByBill(activity: Activity[]) {
  const totals = new Map<string, { receive: number; pay: number }>();
  for (const row of splitObligations(activity).obligations) {
    const total = totals.get(row.bill.id) ?? { receive: 0, pay: 0 };
    total[row.direction > 0 ? 'receive' : 'pay'] += row.amount - row.settled;
    totals.set(row.bill.id, total);
  }
  return totals;
}
