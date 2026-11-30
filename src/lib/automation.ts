import { ledgerDayStart, localDate, parseMinorUnits, readNote } from './ledger';

export type Flow = 'expense' | 'income' | 'refund';
export type Recurrence = 'daily' | 'weekly' | 'monthly' | 'yearly';
export const recurrences: Recurrence[] = ['daily', 'weekly', 'monthly', 'yearly'];

export function normalizeMerchant(value: string) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/\b(?:pvt|ltd|private limited|payments?)\b/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function validDay(day: string) {
  const d = new Date(day + 'T12:00:00Z');
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= '1900-01-01' && Number.isFinite(+d) && d.toISOString().slice(0, 10) === day;
}

export function parseBankDate(value: string) {
  const iso = value.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  const indian = value.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})\b/);
  const named = value.match(/\b(\d{1,2})[- ]([a-z]{3})[a-z]*[- ](\d{2}|\d{4})\b/i);
  const month = named && ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(named[2].toLowerCase()) + 1;
  const parts = iso ? [iso[1], iso[2], iso[3]] : indian ? [indian[3], indian[2], indian[1]] : named && month ? [named[3], String(month), named[1]] : [];
  if (!parts.length) return '';
  const [year, m, day] = parts;
  const date = [year.length === 2 ? '20' + year : year, m.padStart(2, '0'), day.padStart(2, '0')].join('-');
  return validDay(date) ? date : '';
}

const verification = /\b(?:otp|one[- ]time (?:password|passcode)|verification code|security code|authentication code|upi pin)\b/i;
function withoutSafetyFooter(input: string) {
  return input.replace(/\b(?:never|do not|don't)\s+(?:share|disclose|reveal)\b[^.!?\r\n]*/gi,
    sentence => /\b\d{4,8}\b/.test(sentence) ? sentence : '');
}

export function containsVerification(input: string) {
  return verification.test(withoutSafetyFooter(input));
}

const groupedDigits = /^(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})(?:\.\d+)?$/;
export function parseGroupedAmount(numeric: string) {
  if (numeric.includes(',') && !groupedDigits.test(numeric)) return null;
  return parseMinorUnits(numeric.replaceAll(',', ''));
}

export function parseCsvAmount(input: string, mappedType: string) {
  const amount = input.trim();
  const accounting = /^\((.+)\)$/.exec(amount);
  const decorated = (accounting?.[1] ?? amount).match(/^([+-])?\s*(?:(?:[₹$€£]|INR|USD|EUR|GBP|Rs\.?)\s*)?([+-])?\s*(\d[\d,]*(?:\.\d{1,2})?|\.\d{1,2})\s*(?:INR|USD|EUR|GBP)?$/i);
  if (!decorated || (decorated[1] && decorated[2]) || (accounting && (decorated[1] || decorated[2]))) return null;
  const cents = parseGroupedAmount(decorated[3]);
  const kind = mappedType.trim().toLowerCase();
  if (!cents || /\b(?:transfer|refund|reversal|adjustment|settlement|shared|loan|write-off)\b|transfer_/.test(kind)) return null;
  const sign = accounting ? '-' : decorated[1] ?? decorated[2];
  const type = sign ? (sign === '-' ? 'expense' : 'income')
    : /^(?:expense|debit(?:ed)?|false)$/.test(kind) ? 'expense' : 'income';
  return { cents, type };
}

export function parseCsvDate(input: string, order: 'mdy' | 'dmy') {
  const text = input.trim();
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ](\d{2}:[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?)(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(text);
  const slash = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(text);
  let day: string;
  if (iso) day = [iso[1], iso[2].padStart(2, '0'), iso[3].padStart(2, '0')].join('-');
  else if (slash) {
    const dmy = +slash[1] > 12 || (+slash[2] <= 12 && order === 'dmy');
    day = [slash[3], slash[dmy ? 2 : 1].padStart(2, '0'), slash[dmy ? 1 : 2].padStart(2, '0')].join('-');
  } else return null;
  if (!validDay(day) || (iso?.[4] && +iso[4].slice(0, 2) > 23)) return null;
  const stamp = new Date(day + 'T' + (iso?.[4] ?? '12:00') + (iso?.[5] ?? '+05:30'));
  return Number.isFinite(+stamp) ? stamp.toISOString() : null;
}

export function parseMessage(input: string): { error: string; kind: 'verification' | 'incomplete' | 'unrecognized' } | {
  amount: number | null; type: Flow | ''; merchant: string; account: string;
  ref: string; day: string; time: string; method: string; warning: string;
} {
  if (containsVerification(input)) {
    return { error: 'Verification messages cannot be imported.', kind: 'verification' };
  }
  const text = withoutSafetyFooter(input).trim().replace(/\s+/g, ' ');
  const unique = new Set<number>();
  const amounts = [
    ...text.matchAll(/(?:₹|\b(?:INR\b|Rs\.?))\s*(\d+(?:,\d+)*(?:\.\d+)?|\.\d+)(?![\d]|[.,]\d|\s+\d{3}\b)/gi),
    ...text.matchAll(/(?<![\w.,])(\d+(?:,\d+)*(?:\.\d+)?|\.\d+)\s*(?:INR\b|rupees\b)/gi),
  ];
  for (const match of amounts) {
    const prefix = text.slice(0, match.index);
    if (/\b(?:bal(?:ance)?|limit)(?:\s+(?:is|of|now|available))*[\s:.=-]*$/i.test(prefix)) continue;
    const amount = parseGroupedAmount(match[1]);
    if (amount) unique.add(amount);
  }
  const movement = text.replace(/\b(?:credit|debit)\s+card\b/gi, 'card');
  const refund = /\b(?:refund(?:ed)?|reversal|reversed)\b/i.test(movement);
  const debit = /\b(?:debited|debit|spent|paid|sent|withdrawn|deducted)\b/i.test(movement);
  const credit = /\b(?:credited|credit|received|deposited)\b/i.test(movement);
  const type: Flow | '' = refund ? (!debit || credit ? 'refund' : '') : debit === credit ? '' : debit ? 'expense' : 'income';
  const incomplete = /\b(?:failed|declined|pending|requested|scheduled|will be|not (?:been )?(?:debited|credited|paid)|payment request|collect request)\b/i.test(movement);
  if (incomplete || !unique.size || !(refund || debit || credit)) {
    return { error: 'No completed INR payment was identified. Review the message or enter it manually.',
      kind: incomplete || refund || debit || credit ? 'incomplete' : 'unrecognized' };
  }
  const party = (word: string) => text.match(new RegExp(String.raw`\b${word}\s+([^;,.]+?)(?=\s+(?:on|at|via|for|upi|ref|utr|txn|avail|avl|bal|a/c|acct)\b|[;,.]|$)`, 'i'))?.[1];
  const merchant = text.match(/\b(?:vpa|payee)\s*[:=-]?\s*([^\s;,]+)/i)?.[1] ??
    party(type === 'expense' ? 'to' : 'from') ?? party('at') ?? text.match(/\bUPI\/([\p{L}][^/;,]{1,70})\//iu)?.[1] ?? '';
  const account = text.match(/(?:a\/c|acct|account|card)\s*(?:ending(?: in)?\s*|no\.?\s*)?(?:[xX*•-]+\s*)?(\d{3,4})(?!\d)/i)?.[1] ?? '';
  const ref = text.match(/\b(?:UTR|(?:UPI\s+)?ref(?:erence)?|RRN|transaction ID|txn ID)(?:\s+(?:no\.?|number|id)\b)?\s*[:#.-]?\s*([A-Z0-9][A-Z0-9-]{5,49})(?![A-Z0-9-])/i)?.[1]?.toUpperCase() ?? '';
  const rawClock = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?:\s*([AP]M))?\b/i);
  const clock = rawClock?.[3] && (Number(rawClock[1]) < 1 || Number(rawClock[1]) > 12) ? null : rawClock;
  const hour = clock ? (clock[3] ? Number(clock[1]) % 12 + (/pm/i.test(clock[3]) ? 12 : 0) : Number(clock[1])) : 0;
  const day = parseBankDate(text);
  return { amount: unique.size === 1 ? [...unique][0] : null, type, merchant: /^(?:a\/c|acct|account|\d)/i.test(merchant) ? '' : merchant.trim(), account, ref, day,
    time: clock ? String(hour).padStart(2, '0') + ':' + clock[2] : '', method: /\bUPI\b/i.test(text) ? 'UPI' : '',
    warning: unique.size > 1 || !type || !day ? 'Some fields are ambiguous or missing. Verify the amount, direction and date.' : '' };
}

export type DuplicateCandidate = { id: string; amount_cents: number; account_id: string | null; type: string; occurred_at: string; note: string | null };
export function findDuplicate(candidate: DuplicateCandidate, rows: DuplicateCandidate[]) {
  const { text, fields } = readNote(candidate.note);
  const merchant = normalizeMerchant(fields.merchant?.[0] ?? text);
  let match: 'exact' | 'possible' | null = null;
  for (const row of rows) {
    const existing = readNote(row.note);
    if (fields['payment-ref']?.[0] && fields['payment-ref'][0] === existing.fields['payment-ref']?.[0]) return 'reference';
    if (row.id === candidate.id || existing.fields.reconcile) continue;
    if (row.account_id !== candidate.account_id || row.amount_cents !== candidate.amount_cents || row.type !== candidate.type ||
        Boolean(fields.refund) !== Boolean(existing.fields.refund)) continue;
    const other = normalizeMerchant(existing.fields.merchant?.[0] ?? existing.text);
    const existingDate = new Date(row.occurred_at);
    const candidateDate = new Date(candidate.occurred_at);
    if (!Number.isFinite(+existingDate) || !Number.isFinite(+candidateDate)) continue;
    const sameDay = localDate(existingDate) === localDate(candidateDate);
    if (sameDay && merchant === other) match = 'exact';
    else if (!match && Math.abs(+existingDate - +candidateDate) <= 48 * 3600000 &&
      (!merchant || !other || merchant.startsWith(other) || other.startsWith(merchant) || sameDay)) match = 'possible';
  }
  return match;
}

export function nextOccurrence(day: string, interval: Recurrence, anchor = day) {
  if (!validDay(day) || !validDay(anchor)) throw new Error('Choose a valid recurrence date.');
  const current = new Date(day + 'T12:00:00Z');
  const toDay = (value: Date) => {
    const result = value.toISOString().slice(0, 10);
    if (!validDay(result) || result <= day) throw new Error('The next recurrence falls outside the supported calendar.');
    return result;
  };
  if (interval === 'daily' || interval === 'weekly') {
    current.setUTCDate(current.getUTCDate() + (interval === 'daily' ? 1 : 7));
    return toDay(current);
  }
  const year = current.getUTCFullYear() + (interval === 'yearly' ? 1 : 0);
  const month = interval === 'yearly' ? Number(anchor.slice(5, 7)) - 1 : current.getUTCMonth() + 1;
  const dayOfMonth = Math.min(Number(anchor.slice(8, 10)), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
  return toDay(new Date(Date.UTC(year, month, dayOfMonth)));
}
export function annualEquivalent(amount: number, interval: Recurrence) {
  return amount * { daily: 365, weekly: 52, monthly: 12, yearly: 1 }[interval];
}
export function datedPosting(day: string, time = '12:00') {
  if (!validDay(day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Enter a valid date and time.');
  return new Date(+ledgerDayStart(day) + (Number(time.slice(0, 2)) * 60 + Number(time.slice(3))) * 60000).toISOString();
}
export async function stableId(value: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))).slice(0, 16);
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export async function paymentToken(owner: string, type: string, value: string) {
  const reference = value.trim().toUpperCase();
  if (!reference) return '';
  if (!/^[A-Z0-9-]{6,50}$/.test(reference) || reference.replaceAll('-', '').length < 6) throw new Error('Enter a valid payment reference.');
  return stableId(owner + '|' + type + '|' + reference.replaceAll('-', ''));
}
