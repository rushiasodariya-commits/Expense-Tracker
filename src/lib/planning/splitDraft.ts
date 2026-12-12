import { calculateShares, memberAmount, SELF, type SharedEntry } from '../sharedMath';

export type SplitDraft = {
  payer: string;
  people: { person: string; value: string }[];
  mode: 'equal' | 'exact';
  notes: string;
  original?: SharedEntry;
};

export const newSplit = (): SplitDraft => ({ payer: SELF, people: [{ person: SELF, value: '' }], mode: 'equal', notes: '' });

export function splitDraft(entry: SharedEntry): SplitDraft {
  const people = [...new Set([SELF, ...entry.shares.map(row => row.person), ...entry.paid.map(row => row.person)])];
  const payers = entry.paid.filter(row => row.amount > 0);
  return { payer: payers.length === 1 ? payers[0].person : '', people: people.map(person =>
    ({ person, value: (memberAmount(entry.shares, person) / 100).toFixed(2) })), mode: 'exact', notes: entry.notes ?? '', original: entry };
}

export function splitEntry(amount: number, draft: SplitDraft, title: string, account: string, category: string): SharedEntry {
  if (draft.people.length < 2) throw new Error('Select at least one friend.');
  const shares = calculateShares(amount, draft.people, draft.mode);
  if (draft.payer && !draft.people.some(row => row.person === draft.payer)) throw new Error('Choose a participating payer.');
  if (!draft.payer && (!draft.original || draft.original.amount !== amount)) throw new Error('Choose one payer to change the original total.');
  const paid = draft.payer ? [{ person: draft.payer, amount }] : draft.original!.paid;
  return { kind: 'bill', title: title.trim() || 'Shared expense', notes: draft.notes.trim(), amount, paid, shares,
    account: memberAmount(paid, SELF) ? account || null : null, category: category || null, event: draft.original?.event ?? null,
    ownerDelta: draft.original?.ownerDelta && JSON.stringify(paid) === JSON.stringify(draft.original.paid) &&
      JSON.stringify(shares) === JSON.stringify(draft.original.shares) ? draft.original.ownerDelta : undefined };
}

