// Keep typed amounts within a range where decimal currency display preserves minor units.
export const MAX_POSTING = 999_999_999_999;

export function parseMinorUnits(value: string): number | null {
  if (!/^(?:\d{1,10}(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return amount > 0 && amount <= MAX_POSTING ? amount : null;
}

export function enterAmount(value: string, key: string): string {
  if (key === 'Backspace') return value.slice(0, -1) || '0';
  if (key === '.') return value.includes('.') ? value : value + '.';
  if (!/^\d$/.test(key)) return value;
  const next = value === '0' ? key : value + key;
  return parseMinorUnits(next) !== null || /^0\.0{0,2}$/.test(next) ? next : value;
}

export function allocateEqual(total: number, count: number) {
  if (!Number.isSafeInteger(total) || total < 0 || !Number.isInteger(count) || count < 1) return [];
  const base = Math.floor(total / count);
  const remaining = total % count;
  return Array.from({ length: count }, (_, index) => base + (index < remaining ? 1 : 0));
}

const metadataPattern = /\[(split|payment-split|transfer|method|tag|refund|write-off|friend-paid|payable-repayment|merchant|payment-ref|sms-import|reconcile|reversal-of|subscription|shared-personal|shared-refund|shared-cash|shared-settlement|saving-transfer|stmt-batch|stmt-kind|stmt-fingerprint|stmt-ref|stmt-token|stmt-edited|stmt-name|stmt-party):([^\]\r\n]+)\]/g;
const encodedFields = ['method', 'tag', 'merchant', 'reconcile'];

export function readNote(note: string | null | undefined) {
  const fields: Record<string, string[]> = {};
  for (const [, key, value] of (note ?? '').matchAll(metadataPattern)) {
    let decoded = value;
    try { decoded = encodedFields.includes(key) ? decodeURIComponent(value) : value; } catch { /* Preserve legacy text. */ }
    (fields[key] ??= []).push(decoded);
  }
  return { text: (note ?? '').replace(metadataPattern, '').trim(), fields };
}

export function writeNote(text: string, fields: Record<string, string[]> = {}): string | null {
  const suffix = Object.entries(fields).flatMap(([key, values]) =>
    values.filter(Boolean).map(value => `[${key}:${encodedFields.includes(key) ? encodeURIComponent(value) : value}]`));
  return [readNote(text).text, ...suffix].filter(Boolean).join(' ') || null;
}

export const isTransfer = (type: string) => type === 'transfer_out' || type === 'transfer_in';
export const ledgerTimezone = 'Asia/Kolkata';
const dateFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: ledgerTimezone, year: 'numeric', month: '2-digit', day: '2-digit' });

export function ledgerDayStart(day: string) {
  return new Date(day + 'T00:00:00+05:30');
}

export function currentMonth(now = new Date()) {
  const [year, month] = localDate(now).split('-').map(Number);
  const next = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  return {
    start: ledgerDayStart(localDate(now).slice(0, 7) + '-01').toISOString(),
    end: ledgerDayStart(next).toISOString(),
  };
}

export function localDate(value = new Date()): string {
  const parts = dateFormatter.formatToParts(value);
  return ['year', 'month', 'day'].map(key => parts.find(part => part.type === key)?.value).join('-');
}

export function budgetStatus(spent: number, target: number) {
  const percent = target > 0 ? spent / target * 100 : null;
  return {
    percent,
    fill: Math.max(0, Math.min(100, percent ?? 0)),
    tone: percent === null || percent < 80 ? 'normal' : percent < 100 ? 'warning' : 'over',
  };
}

// Legacy payment splits overloaded debt_id. A real debt is established by its ledger record.
export const PERSONAL_ROW = `NOT EXISTS (SELECT 1 FROM debts d WHERE d.id = t.debt_id AND d.user_id = t.user_id)
 AND (t.debt_id IS NULL OR (
   t.type = 'expense' AND EXISTS (SELECT 1 FROM transactions leg
    WHERE leg.user_id = t.user_id AND leg.debt_id = t.debt_id AND leg.type = 'expense' AND leg.id <> t.id)
 ))
 AND COALESCE(t.note,'') NOT LIKE '%[write-off:%'
 AND COALESCE(t.note,'') NOT LIKE '%[reconcile:%'
 AND COALESCE(t.note,'') NOT LIKE '%[shared-cash:%'
 AND COALESCE(t.note,'') NOT LIKE '%[shared-settlement:%'`;
export const FRIEND_PAID_ROW = `(t.type='expense' AND t.account_id IS NULL AND t.debt_id IS NOT NULL AND instr(t.note,'[friend-paid:' || t.debt_id || ']')>0)`;
export const PERSONAL_EXPENSE = `t.type = 'expense' AND ((${PERSONAL_ROW}) OR ${FRIEND_PAID_ROW})`;
export const PERSONAL_INCOME = `t.type = 'income' AND ${PERSONAL_ROW} AND COALESCE(t.note,'') NOT LIKE '%[refund:%' AND COALESCE(t.note,'') NOT LIKE '%[shared-refund:%'`;
export const REFUND = `t.type='income' AND t.debt_id IS NULL AND (t.note LIKE '%[refund:%' OR t.note LIKE '%[shared-refund:%')`;
export const PERSONAL_SPEND = `((${PERSONAL_EXPENSE}) OR (${REFUND}))`;
export const SIGNED_SPEND = `CASE WHEN t.type='income' THEN -t.amount_cents ELSE t.amount_cents END`;
export const CASH_MOVEMENT = `CASE WHEN t.type IN ('income','transfer_in') THEN t.amount_cents
  WHEN t.type IN ('expense','transfer_out') THEN -t.amount_cents ELSE 0 END`;

export function weightedBudgetAmount(cents: number, modifier: number) {
  // Budget modifiers are stored with two decimal places. Round the signed category net once.
  const hundredths = Math.round(modifier * 100);
  const magnitude = Math.abs(cents);
  return Math.sign(cents) * (Math.floor(magnitude / 100) * hundredths + Math.round((magnitude % 100) * hundredths / 100));
}
