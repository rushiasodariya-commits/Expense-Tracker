import { localDate, readNote } from '../ledger';
import type { Posting } from '../transactions';
import { privateStatementText, statementDirection } from './accounting';
import { stableId } from '../automation';
import type { StatementRow } from './parser';

export type DuplicateMatch = {
  status: 'new' | 'exact' | 'possible';
  transactionId?: string;
  fingerprint: string;
  referenceHash?: string;
  legacyTokens: string[];
  batchId: string;
  id: string;
};

const encoder = new TextEncoder();
async function digest(parts: (string | number)[]) {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(parts)));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

const uuidFrom = (hash: string) => [hash.slice(0, 8), hash.slice(8, 12), '8' + hash.slice(13, 16),
  '8' + hash.slice(17, 20), hash.slice(20, 32)].join('-');
const referenceKey = (value?: string | null) => {
  const key = (value ?? '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '');
  return key.length >= 6 && key.length <= 100 && !/^0+$/.test(key) && !/^(unknown|notavailable|notapplicable)$/.test(key) ? key : '';
};
const paymentKey = (day: string, direction: string, amount: number) => [day, direction, amount].join(':');
const normalized = (s?: string | null) => privateStatementText(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

async function statementReferenceHash(ownerId: string, accountId: string, date: string, direction: StatementRow['direction'],
  amountCents: number, value?: string | null) {
  const reference = referenceKey(value);
  return reference ? digest(['expense-statement-v1', ownerId, accountId, 'reference', paymentKey(date, direction, amountCents), reference]) : undefined;
}

export async function statementIdentities(rows: readonly StatementRow[], accountId: string, ownerId: string) {
  const scope = ['expense-statement-v1', ownerId, accountId];
  const identities = await Promise.all(rows.map(async row => {
    const key = paymentKey(row.date, row.direction, row.amountCents);
    const fingerprint = await digest([...scope, 'description', key, normalized(row.description)]);
    const referenceHash = await statementReferenceHash(ownerId, accountId, row.date, row.direction, row.amountCents, row.reference);
    const ref = referenceKey(row.reference);
    const legacyTypes = row.direction === 'debit' ? ['expense'] : ['income', 'refund'];
    const legacyTokens = ref ? await Promise.all(legacyTypes.map(type => stableId(ownerId + '|' + type + '|' + ref.toUpperCase()))) : [];
    return { fingerprint, referenceHash, legacyTokens };
  }));
  const batchId = uuidFrom(await digest([...scope, 'batch',
    ...identities.map(item => item.referenceHash ?? item.fingerprint).sort()]));
  const occurrences = new Map<string, number>();
  return Promise.all(identities.map(async identity => {
    const { referenceHash, fingerprint, legacyTokens } = identity;
    const occurrence = (occurrences.get(fingerprint) ?? 0) + 1;
    occurrences.set(fingerprint, occurrence);
    // Repeated reference-free payments have different identities within the same statement.
    const id = uuidFrom(await digest([...scope, 'posting',
      ...(referenceHash ? [referenceHash] : [batchId, fingerprint, occurrence])]));
    return { referenceHash, fingerprint, legacyTokens, batchId, id };
  }));
}

export function matchStatementDuplicates(
  rows: readonly StatementRow[], identities: Awaited<ReturnType<typeof statementIdentities>>,
  existing: readonly Posting[], accountId: string, ownerId: string,
): DuplicateMatch[] {
  const matching = new Map<string, { row: Posting; ref: string; fingerprint?: string }[]>();
  const ids = new Set<string>();
  for (const row of existing) {
    if (row.user_id !== ownerId || row.account_id !== accountId) continue;
    ids.add(row.id);
    const date = new Date(row.occurred_at);
    if (!Number.isFinite(date.getTime())) continue;
    const key = paymentKey(localDate(date), statementDirection(row.type), row.amount_cents);
    const { fields } = readNote(row.note);
    const comparable = { row, ref: referenceKey(fields['payment-ref']?.[0]), fingerprint: fields['stmt-fingerprint']?.[0] };
    const group = matching.get(key);
    if (group) group.push(comparable);
    else matching.set(key, [comparable]);
  }
  const seen = new Set<string>();
  return rows.map((row, index) => {
    const identity = identities[index];
    const candidates = matching.get(paymentKey(row.date, row.direction, row.amountCents)) ?? [];
    const ref = referenceKey(row.reference);
    const match = ref && candidates.find(candidate => candidate.ref === ref ||
      identity.legacyTokens.some(token => referenceKey(token) === candidate.ref));
    if (ids.has(identity.id) || seen.has(identity.id) || match) {
      return { ...identity, status: 'exact', transactionId: match ? match.row.id : identity.id };
    }
    seen.add(identity.id);
    const likely = candidates.find(candidate => candidate.fingerprint === identity.fingerprint) ?? candidates[0];
    return likely ? { ...identity, status: 'possible', transactionId: likely.row.id } : { ...identity, status: 'new' };
  });
}

export async function inspectStatementDuplicates(rows: readonly StatementRow[], existing: readonly Posting[], accountId: string, ownerId: string) {
  return matchStatementDuplicates(rows, await statementIdentities(rows, accountId, ownerId), existing, accountId, ownerId);
}
