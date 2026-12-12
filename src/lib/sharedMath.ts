import { MAX_POSTING, parseMinorUnits } from './ledger';

export const SELF = 'self';
export type Allocation = { person: string; amount: number };
export type SettlementAllocation = { bill: string; amount: number };
export type SharedKind = 'bill' | 'refund' | 'correction' | 'settlement';
export type SharedEntry = {
  kind: SharedKind;
  title: string;
  amount: number;
  paid: Allocation[];
  shares: Allocation[];
  account: string | null;
  category: string | null;
  event: string | null;
  source?: string;
  ownerDelta?: Allocation[];
  notes?: string;
  allocations?: SettlementAllocation[];
  linkedPosting?: string;
};
export type SharedRow = { id: string; user_id: string; occurred_at: string; payload: string };

export function splitByWeight(total: number, weights: Allocation[]): Allocation[] {
  const denominator = weights.reduce((sum, row) => sum + row.amount, 0);
  if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(denominator) || denominator <= 0 ||
    new Set(weights.map(row => row.person)).size !== weights.length || weights.some(row => !row.person || !Number.isSafeInteger(row.amount) || row.amount < 0)) {
    throw new Error('Enter valid share weights.');
  }
  const parts = weights.map(row => {
    const product = BigInt(total) * BigInt(row.amount);
    return { person: row.person, amount: Number(product / BigInt(denominator)), remainder: product % BigInt(denominator) };
  });
  let remaining = total - parts.reduce((sum, row) => sum + row.amount, 0);
  const order = [...parts].sort((a, b) => a.remainder === b.remainder ? (a.person < b.person ? -1 : a.person > b.person ? 1 : 0) : a.remainder > b.remainder ? -1 : 1);
  for (const row of order) if (remaining > 0) { row.amount++; remaining--; }
  return parts.map(({ person, amount }) => ({ person, amount }));
}

export function calculateShares(total: number, people: { person: string; value: string }[], mode: 'equal' | 'exact' | 'percent') {
  if (!people.length) throw new Error('Choose at least one participant.');
  if (mode === 'equal') return splitByWeight(total, people.map(({ person }) => ({ person, amount: 1 })));
  const weights = people.map(({ person, value }) => {
    const amount = parseMinorUnits(value) ?? (/^0(?:\.0{1,2})?$/.test(value) ? 0 : null);
    if (amount === null) throw new Error('Each share needs a valid number.');
    return { person, amount };
  });
  if (weights.reduce((sum, row) => sum + row.amount, 0) !== (mode === 'percent' ? 10000 : total)) {
    throw new Error(mode === 'percent' ? 'Percentages must total 100%.' : 'Shares must add up to the full bill.');
  }
  return mode === 'percent' ? splitByWeight(total, weights) : weights;
}

export function assertSharedEntry(entry: SharedEntry) {
  if (!entry.title.trim() || !Number.isSafeInteger(entry.amount) || entry.amount <= 0 || entry.amount > MAX_POSTING) throw new Error('Enter a valid bill and description.');
  for (const rows of [entry.paid, entry.shares]) {
    if (new Set(rows.map(row => row.person)).size !== rows.length ||
      rows.some(row => !row.person || !Number.isSafeInteger(row.amount) || row.amount < 0) ||
      rows.reduce((sum, row) => sum + row.amount, 0) !== entry.amount) throw new Error('Payments and shares must each match the total.');
  }
  if (entry.allocations && (entry.kind !== 'settlement' || !entry.allocations.length ||
    new Set(entry.allocations.map(row => row.bill)).size !== entry.allocations.length ||
    entry.allocations.some(row => !row.bill || !Number.isSafeInteger(row.amount) || row.amount <= 0) ||
    entry.allocations.reduce((sum, row) => sum + row.amount, 0) !== entry.amount)) {
    throw new Error('Settlement allocations must add up to the payment.');
  }
}

export const memberAmount = (rows: Allocation[], person: string) => rows.find(row => row.person === person)?.amount ?? 0;
export const activitySign = (entry: SharedEntry) => entry.kind === 'refund' || entry.kind === 'correction' ? -1 : 1;

// Positive means the friend owes the owner. Match the owner's surplus/deficit
// proportionally against the other people's opposite positions.
export function ownerNet(entry: SharedEntry) {
  if (entry.ownerDelta) return entry.ownerDelta;
  const people = new Set([...entry.paid, ...entry.shares].map(row => row.person));
  const positions = [...people].filter(person => person !== SELF).map(person => ({
    person, amount: memberAmount(entry.shares, person) - memberAmount(entry.paid, person),
  }));
  const mine = memberAmount(entry.paid, SELF) - memberAmount(entry.shares, SELF);
  if (!mine) return [];
  const sign = Math.sign(mine);
  return splitByWeight(Math.abs(mine), positions.filter(row => row.amount * sign > 0)
    .map(row => ({ person: row.person, amount: Math.abs(row.amount) })))
    .map(row => ({ ...row, amount: row.amount * sign * activitySign(entry) }));
}

export function refundShares(original: SharedEntry, children: SharedEntry[], amount: number) {
  const left = original.amount - children.reduce((sum, row) => sum + row.amount, 0);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > left) throw new Error('Enter a refund within the remaining bill balance.');
  const remaining = (field: 'paid' | 'shares') => original[field].map(row => ({
    person: row.person,
    amount: row.amount - children.reduce((sum, child) => sum + memberAmount(child[field], row.person), 0),
  }));
  const before = { ...original, paid: remaining('paid'), shares: remaining('shares') };
  const paid = splitByWeight(amount, before.paid);
  const shares = splitByWeight(amount, before.shares);
  const after = ownerNet({ ...before,
    paid: before.paid.map(row => ({ ...row, amount: row.amount - memberAmount(paid, row.person) })),
    shares: before.shares.map(row => ({ ...row, amount: row.amount - memberAmount(shares, row.person) })),
  });
  const previous = ownerNet(before);
  const ownerDelta = [...new Set([...previous, ...after].map(row => row.person))].map(person => ({
    person, amount: memberAmount(after, person) - memberAmount(previous, person),
  }));
  return { paid, shares, ownerDelta };
}
