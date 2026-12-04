import { parseGroupedAmount, validDay } from '../automation';
import { StatementReadError } from './parser-error';
export { StatementReadError } from './parser-error';

export type StatementSheet = { name: string; rows: string[][] };
export type StatementMapping = {
  headerRow: number;
  date: number;
  description?: number;
  debit?: number;
  credit?: number;
  amount?: number;
  direction?: number;
  reference?: number;
  balance?: number;
  dateOrder?: 'DMY' | 'MDY';
  positiveAmount?: 'credit' | 'debit';
};
export type StatementRow = {
  sourceRow: number;
  date: string;
  amountCents: number;
  direction: 'debit' | 'credit';
  description: string;
  merchant: string;
  displayMerchant?: string;
  method?: string;
  reference?: string;
  merchantId?: string;
};
export type StatementIssue = { sourceRow: number; message: string; severity: 'warning' | 'error' };
export type StatementFormat = 'csv' | 'xls' | 'xlsx' | 'pdf';

const fields = {
  date: /^(?:date|(?:txn|transaction|tran|posting|posted|book(?:ing)?) ?date)(?: (?:dd mm|mm dd) y{2,4})?$/,
  description: /^(?:(?:transaction |txn )?(?:description|details|particulars|remarks|narration|memo|notes?)|merchant(?: name)?|payee)$/,
  debit: /^(?:debit(?: amt| amount)?|withdraw(?:al|als|n)(?: amt| amount)?|withdrawals dr|dr(?: amount)?|amount debited|money out)$/,
  credit: /^(?:credit(?: amt| amount)?|deposit(?:s|ed)?(?: amt| amount)?|deposits cr|cr(?: amount)?|amount credited|money in)$/,
  amount: /^(?:(?:transaction |txn |net )?amount(?: dr cr)?|amount debit credit|transaction value)$/,
  direction: /^(?:dr cr|cr dr|debit credit|credit debit|transaction direction|direction|transaction type|txn type|type)$/,
  reference: /^(?:(?:cheque |chq |transaction |txn |bank |upi )?ref(?:erence)?(?: no| number| id)?|ref no (?:cheque|chq) no|utr(?: no| number)?|rrn|cheque(?: no| number)|chq no)$/,
  balance: /^(?:(?:running |closing |available |ledger )?balance|bal)$/,
};

const blank = (value: string) => !value || /^(?:[-–—]+|n\/?a)$/i.test(value);
const clean = (value: string) => value.normalize('NFKC').replace(/[\p{Cc}\p{Bidi_Control}\u200b\u2060\ufeff]/gu, ' ').replace(/\s+/g, ' ').trim();

export function heading(value: string) {
  return clean(value).toLowerCase().replace(/\b(?:inr|rs)\b|₹/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

export function detectStatementMapping(sheet: StatementSheet): StatementMapping | null {
  let result: StatementMapping | null = null;
  let best = 0;
  for (const [headerRow, row] of sheet.rows.slice(0, 40).entries()) {
    const keys = row.map(heading);
    const mapping: Partial<StatementMapping> = { headerRow };
    for (const [key, pattern] of Object.entries(fields)) {
      const matches = keys.flatMap((label, index) => pattern.test(label) ? [index] : []);
      if (matches.length === 1) mapping[key as keyof typeof fields] = matches[0];
    }
    if (mapping.date === undefined) {
      const valueDates = keys.flatMap((label, index) => /^(?:value|settlement) date$/.test(label) ? [index] : []);
      if (valueDates.length === 1) mapping.date = valueDates[0];
    }
    if (mapping.date === undefined || (mapping.debit === undefined && mapping.credit === undefined && mapping.amount === undefined)) continue;
    if (mapping.debit !== undefined || mapping.credit !== undefined) {
      delete mapping.amount;
      delete mapping.direction;
    }
    const dateLabel = keys[mapping.date];
    if (/\bdd mm yy(?:yy)?\b/.test(dateLabel)) mapping.dateOrder = 'DMY';
    else if (/\bmm dd yy(?:yy)?\b/.test(dateLabel)) mapping.dateOrder = 'MDY';
    else mapping.dateOrder = inferDateOrder(sheet, headerRow, mapping.date);
    const score = Object.values(mapping).filter(value => value !== undefined).length;
    if (score > best) {
      best = score;
      result = mapping as StatementMapping;
    }
  }
  return result;
}

function inferDateOrder(sheet: StatementSheet, headerRow: number, dateColumn: number) {
  const evidence = new Set<'DMY' | 'MDY'>();
  for (const row of sheet.rows.slice(headerRow + 1)) {
    const value = clean(row[dateColumn] ?? '');
    if (!value || parseDate(value)) continue;
    const dmy = parseDate(value, 'DMY');
    const mdy = parseDate(value, 'MDY');
    if (dmy && !mdy) evidence.add('DMY');
    if (mdy && !dmy) evidence.add('MDY');
  }
  return evidence.size === 1 ? [...evidence][0] : undefined;
}

const months = /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/i;
function parseDate(value: string, order?: StatementMapping['dateOrder']) {
  const parts = /^(.+?)(?:[T ]([01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?: ?(?:AM|PM|Z|[+-](?:0\d|1[0-4]):?[0-5]\d))?)?$/i.exec(value);
  if (!parts) return '';
  const calendar = parts[1];
  const iso = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/.exec(calendar);
  const numeric = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{2}|\d{4})$/.exec(calendar);
  const named = /^(\d{1,2})[-/ .,]+([a-z]+)[-/ .,]+(\d{2}|\d{4})$/i.exec(calendar);
  const reversed = /^([a-z]+)[-/ .,]+(\d{1,2})[-/ .,]+(\d{2}|\d{4})$/i.exec(calendar);
  let day: string;
  let month: string;
  let year: string;
  if (iso) [, year, , month, day] = iso;
  else if (numeric) {
    const [first, second] = [+numeric[1], +numeric[3]];
    if (!order && first !== second) return '';
    [day, month] = (order === 'MDY' ? [second, first] : [first, second]).map(String);
    year = numeric[4];
  } else if (named || reversed) {
    const token = named ? named[2] : reversed![1];
    if (!months.test(token)) return '';
    day = named ? named[1] : reversed![2];
    month = String(['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(token.slice(0, 3).toLowerCase()) + 1);
    year = (named ?? reversed)![3];
  } else return '';
  const fullYear = year.length === 2 ? `${Number(year) >= 70 ? '19' : '20'}${year}` : year;
  const date = `${fullYear}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return validDay(date) && date <= '2099-12-31' ? date : '';
}

function direction(value: string): StatementRow['direction'] | undefined {
  if (/^(?:d|dr\.?|debit(?:ed)?|withdrawal|out|outgoing|expense)$/i.test(value)) return 'debit';
  if (/^(?:c|cr\.?|credit(?:ed)?|deposit|in|incoming|income)$/i.test(value)) return 'credit';
}

function money(value: string) {
  if (blank(value)) return { amount: 0, sign: undefined, direction: undefined };
  const result = /^(\()?\s*([+−-])?\s*(?:₹|INR\b|RS\.?)?\s*([+−-])?\s*(\d[\d,]*(?:\.\d{1,2})?|\.\d{1,2})\s*(?:INR\b)?\s*(\))?\s*(DR\.?|CR\.?|DEBIT|CREDIT)?$/i.exec(value);
  if (!result || Boolean(result[1]) !== Boolean(result[5]) || (result[2] && result[3]) || (result[1] && (result[2] || result[3]))) return null;
  const amount = /^(?:0+(?:\.0{1,2})?|\.0{1,2})$/.test(result[4]) ? 0 : parseGroupedAmount(result[4]);
  if (amount === null) return null;
  const symbol = result[2] ?? result[3];
  const sign = result[1] || symbol === '-' || symbol === '−' ? -1 : symbol === '+' ? 1 : undefined;
  return { amount, sign, direction: direction(result[6] ?? '') };
}

const methodPattern = /\b(?:UPI|IMPS|NEFT|RTGS|ACH|NACH|ECS|ATM|POS|CARD|CHEQUE|CHQ|CASH)\b/i;
const handlePattern = /(?:^|[^\w.+-])([a-z\d][a-z\d._-]{1,99}@[a-z][a-z\d]{1,24})(?![\w.-])/i;
const upiProviders = /^(?:upi|paytm|ybl|ibl|axl|okaxis|okhdfcbank|okicici|oksbi|apl|amazonpay|ptyes|ptaxis|pthdfc|ptsbi|icici|axisbank|axj|sbi|hdfcbank|yesbank|freecharge|fbl|indus|idbi|jio|naviaxis|cnrb|kotak|aubank|unionbank|barodampay|boi|ippb|pingpay|slice|fam|waaxis|waicici|wahdfcbank|wasbi)$/i;
const details = /\b(?:(?:(?:account|acct|a\/c|phone|mobile|card)\s+(?:no\.?|number|id|ending(?: in)?|is)\b)|(?:(?:address|phone|mobile|email|account|acct|a\/c|beneficiary|remitter)\s*[:#=])|(?:(?:ifsc|pan|aadhaar|aadhar|iban|rrn|utr|ref(?:erence)?|transaction id|txn id|cust(?:omer)? id|vpa)\b(?:\s+(?:no\.?|number|id|ending(?: in)?|is)\b)?\s*[:#=]?))\s*[^,;|/]+/gi;
const emailOrHandle = /\b[\w.+-]+@[\w.-]+\b/gi;

function secureNarration(input: string) {
  const method = methodPattern.exec(input)?.[0].toUpperCase();
  const vpa = method === 'UPI' ? handlePattern.exec(input)?.[1] : undefined;
  const merchantId = vpa && upiProviders.test(vpa.split('@')[1]) ? vpa.toLowerCase() : undefined;
  const reference = /\b(?:utr|rrn|(?:upi\s+)?ref(?:erence)?|txn id)(?:\s+(?:no\.?|number|id))?\s*[:#.= -]*([A-Z\d][A-Z\d-]{5,37})\b/i.exec(input)?.[1] ??
    /\b(?:UPI|IMPS|NEFT|RTGS)\s*[/-]\s*(?:(?:DR|CR)\s*[/-]\s*)?(\d{8,18})(?!\d)/i.exec(input)?.[1];

  // Keep only short phrases that help classification. Bank narration can contain private memo text.
  let visible = (reference ? input.replaceAll(reference, ' ') : input).replace(emailOrHandle, ' ').replace(details, ' ')
    .replace(/\b(?:[x*•]+[ -]*)?\d(?:[ .-]?\d){3,}\b/gi, ' ')
    .replace(/\b(?=[A-Z0-9-]{7,}\b)(?=[A-Z0-9-]*[A-Z])[A-Z0-9-]*\d{3}[A-Z0-9-]*\b/gi, ' ')
    .replace(/(?:^|[/|])\s*(?:[A-Z]{4}0[A-Z\d]{6}|[A-Z]{5}\d{4}[A-Z]|[A-Z]{2}\d{10,}|[\d*X• -]{3,})\s*(?=[/|]|$)/gi, ' ')
    .replace(/\b(?:motif|remarks?|memo|notes?|comment|message)\s*[:=].*$/i, ' ')
    .replace(/[<>]/g, ' ');
  visible = clean(visible).replace(/(?:\s*[/|]+\s*){2,}/g, ' / ').replace(/(?:\s*[,;]\s*){2,}/g, ', ');
  // The earlier description and merchant fields are used for duplicate fingerprints and category rules.
  const description = visible.replace(/^[\s/|;,.-]+|[\s/|;,.-]+$/g, '').slice(0, 180);
  const merchant = description.split(/\s*[/|;]\s*/).find(part => /\p{L}/u.test(part) && !/^(?:UPI|IMPS|NEFT|RTGS|ACH|NACH|ECS|ATM|POS|DR|CR|DEBIT|CREDIT|TRANSFER|PAYMENT|REFUND)$/i.test(part))?.slice(0, 65) ?? '';
  const displayMerchant = visible.split(/\s*[/|;]\s*|(?<=\b(?:UPI|POS|P2M|P2P|AUTOPAY))\s*-\s*|\s*-\s*(?=[*x•]{3,})/iu)
    .find(part => /\p{L}/u.test(part) && !/^(?:(?:UPI|IMPS|NEFT|RTGS|ACH|NACH|ECS|ATM|POS|CARD|DR|CR|DEBIT|CREDIT|TRANSFER|PAYMENT|REFUND|AUTOPAY|P2P|P2M)\s*)+$/i.test(part))?.trim();
  return { method, merchantId, reference: reference?.toUpperCase(), description, merchant, displayMerchant };
}

export function sanitizeStatementDescription(text: string) {
  return secureNarration(clean(text)).description;
}

function normalizeReference(input: string) {
  return /^(?=.*\d)[a-z\d][a-z\d-]{5,39}$/i.test(input) ? input.toUpperCase() : undefined;
}

function readMovement(values: { debit: string; credit: string; amount: string; direction: string }, mapping: StatementMapping) {
  if (mapping.debit !== undefined || mapping.credit !== undefined) {
    const debit = money(values.debit);
    const credit = money(values.credit);
    if (!debit || !credit) return { error: 'Enter a valid INR debit or credit amount with at most two decimal places.' };
    if (debit.amount && credit.amount) return { error: 'Both debit and credit contain an amount.' };
    if (!debit.amount && !credit.amount) return { error: 'The transaction amount must be greater than zero.' };
    if (debit.direction === 'credit' || credit.direction === 'debit' || (credit.amount && credit.sign === -1)) return { error: 'The amount contradicts its debit or credit column.' };
    return { amount: debit.amount || credit.amount, flow: debit.amount ? 'debit' as const : 'credit' as const };
  }
  const amount = money(values.amount);
  if (!amount?.amount) return { error: 'Enter a positive, nonzero INR amount with at most two decimal places.' };
  const declared = direction(values.direction);
  if (!blank(values.direction) && !declared) return { error: 'The debit or credit indicator is unrecognized.' };
  const positive = mapping.positiveAmount ?? 'credit';
  const signed = amount.sign === undefined ? undefined : amount.sign > 0 ? positive : positive === 'credit' ? 'debit' : 'credit';
  const flow = declared ?? amount.direction ?? signed ?? mapping.positiveAmount;
  if (!flow) return { error: 'Choose the statement’s unsigned amount direction or map the debit and credit indicator.' };
  if ((declared && declared !== flow) || (amount.direction && amount.direction !== flow) || (signed && signed !== flow)) return { error: 'The debit and credit indicators disagree.' };
  return { amount: amount.amount, flow };
}

type BalancePoint = { sourceRow: number; balance: number; block: number; row?: StatementRow; boundary?: 'opening' | 'closing' };

function reconcile(rows: BalancePoint[]): StatementIssue[] {
  const comparisons = { forward: [] as number[], backward: [] as number[] };
  const dates = rows.flatMap(point => point.row ? [point.row.date] : []);
  const delta = (row?: StatementRow) => row ? BigInt(row.amountCents) * (row.direction === 'credit' ? 1n : -1n) : 0n;
  for (let index = 1; index < rows.length; index++) {
    const previous = rows[index - 1];
    const current = rows[index];
    if (previous.block !== current.block) continue;
    const change = BigInt(current.balance) - BigInt(previous.balance);
    if (previous.boundary !== 'closing' && current.boundary !== 'opening' && change !== delta(current.row)) comparisons.forward.push(current.sourceRow);
    if (current.boundary !== 'closing' && previous.boundary !== 'opening' && -change !== delta(previous.row)) comparisons.backward.push(previous.sourceRow);
  }
  const first = dates[0] ?? '';
  const last = dates.at(-1) ?? '';
  const firstBoundary = rows[0]?.boundary;
  const order = first < last ? 'forward' : first > last ? 'backward' :
    firstBoundary ? firstBoundary === 'opening' ? 'forward' : 'backward' :
    comparisons.forward.length <= comparisons.backward.length ? 'forward' : 'backward';
  return comparisons[order].map(sourceRow => ({ sourceRow, severity: 'warning', message: 'This amount does not reconcile with the adjacent running balance.' }));
}

function readBalance(value: string) {
  const running = money(value);
  if (!running || (running.sign !== undefined && running.direction && (running.sign < 0) !== (running.direction === 'debit'))) return null;
  return running.amount * (running.sign === -1 || running.direction === 'debit' ? -1 : 1);
}

const metadataLabel = /^(?:(?:grand |statement |transaction )?totals?|(?:account|statement|balance|transaction) summary|(?:account|ledger|available|closing|opening|current) balance|(?:total )?(?:no of|number of|count of) (?:debits?|credits?|transactions)|(?:debit|credit|transaction) (?:count|total|transactions|entries)|total (?:debit|credit)(?: amount)?|(?:(?:statement|report) (?:generated|printed)(?: on| at| by)?|generated (?:on|at|by))|(?:bank|branch) (?:name|address|details|information)|ifsc(?: code)?|micr(?: code)?|end of (?:the )?(?:account )?(?:statement|report)|page \d+(?: of \d+)?)\s*$/i;
const metadataValue = /^(?:account number|a c no|account holder|account summary|(?:account|ledger|available|closing|opening|current) balance|(?:debit|credit) (?:count|total|transactions|entries)|(?:statement|report) (?:generated|printed)|generated (?:on|at|by)|(?:bank|branch) (?:name|address|details|information)|ifsc|micr)\b/i;
const separator = /^[\s*=_–—-]+$/u;

export function parseStatement(sheet: StatementSheet, mapping: StatementMapping): { rows: StatementRow[]; issues: StatementIssue[]; ignored: number } {
  const rows: StatementRow[] = [];
  const issues: StatementIssue[] = [];
  const balances: BalancePoint[] = [];
  let ignored = 0;
  let block = 0;
  let lastDataLine = -2;
  const header = sheet.rows[mapping.headerRow];
  const fieldsInUse = Object.entries(mapping).filter(([key, field]) => key !== 'headerRow' && typeof field === 'number').map(([, field]) => field);
  if (!Number.isInteger(mapping.headerRow) || mapping.headerRow < -1 || mapping.headerRow >= sheet.rows.length ||
    !Number.isInteger(mapping.date) || (mapping.amount === undefined && mapping.debit === undefined && mapping.credit === undefined) ||
    fieldsInUse.some(field => !Number.isInteger(field) || Number(field) < 0) || new Set(fieldsInUse).size !== fieldsInUse.length) {
    return { rows, ignored, issues: [{ sourceRow: Math.max(1, mapping.headerRow + 1), severity: 'error', message: 'Map a valid date and amount column without using the same column twice.' }] };
  }
  for (let index = mapping.headerRow + 1; index < sheet.rows.length; index++) {
    const input = sheet.rows[index];
    const sourceRow = index + 1;
    const value = (column?: number) => column === undefined ? '' : clean(input[column] ?? '');
    const dateValue = value(mapping.date);
    const description = value(mapping.description);
    const values = { debit: value(mapping.debit), credit: value(mapping.credit), amount: value(mapping.amount), direction: value(mapping.direction) };
    const reference = value(mapping.reference);
    const balance = value(mapping.balance);
    if (input.every(cell => blank(clean(cell))) || (header && heading(dateValue) === heading(header[mapping.date] ?? '') && Boolean(dateValue) && input.every((cell, at) => heading(cell) === heading(header[at] ?? '')))) continue;
    const date = parseDate(dateValue, mapping.dateOrder);
    const nonempty = input.map(clean).filter(Boolean);
    const first = nonempty[0] ?? '';
    const dateIsNarration = !dateValue || (dateValue === first && !/^\d/.test(dateValue));
    const boundary = !date && dateIsNarration && /^(opening|closing|brought forward|carried forward) balance(?:\b|$)/i.exec(first)?.[1].toLowerCase();
    if (boundary) {
      ignored++;
      const running = blank(balance) ? null : readBalance(balance);
      if (running === null) block++;
      else balances.push({ sourceRow, balance: running, block, boundary: boundary === 'opening' || boundary === 'brought forward' ? 'opening' : 'closing' });
      continue;
    }
    if (!date && (nonempty.every(cell => separator.test(cell)) || (dateIsNarration && !reference &&
      (metadataLabel.test(heading(first)) || metadataValue.test(heading(first)) &&
        [values.debit, values.credit, values.amount, values.direction].every(blank))))) {
      ignored++;
      continue;
    }
    if (!date && !dateValue && description && [values.debit, values.credit, values.amount, values.direction, reference, balance].every(blank) &&
      input.every((cell, at) => at === mapping.description || blank(clean(cell))) && lastDataLine === index - 1) {
      const row = rows[rows.length - 1];
      const continuation = secureNarration(`${row.description} ${description}`);
      Object.assign(row, continuation, { displayMerchant: row.displayMerchant && row.displayMerchant.length > row.description.length ?
        row.displayMerchant : continuation.displayMerchant, reference: row.reference ?? normalizeReference(continuation.reference ?? ''), merchantId: row.merchantId ?? continuation.merchantId, method: row.method ?? continuation.method });
      lastDataLine = index;
      continue;
    }
    if (!date) {
      issues.push({ sourceRow, severity: 'error', message: !mapping.dateOrder && (parseDate(dateValue, 'DMY') || parseDate(dateValue, 'MDY')) ? 'Choose the statement date order (day first or month first).' : 'This row has a missing or invalid transaction date.' });
      block++;
      continue;
    }
    const movement = readMovement(values, mapping);
    if (!movement.flow) {
      issues.push({ sourceRow, severity: 'error', message: movement.error });
      block++;
      continue;
    }
    const narration = secureNarration(description);
    const row = { sourceRow, date, amountCents: movement.amount, direction: movement.flow, ...narration, reference: normalizeReference(reference) ?? normalizeReference(narration.reference ?? '') };
    rows.push(row);
    lastDataLine = index;
    if (blank(balance)) {
      block++;
      continue;
    }
    const running = readBalance(balance);
    if (running === null) {
      issues.push({ sourceRow, severity: 'warning', message: 'This row has an invalid running balance.' });
      block++;
      continue;
    }
    balances.push({ row, balance: running, block, sourceRow });
  }
  issues.push(...reconcile(balances));
  return { rows, ignored, issues: issues.sort((a, b) => a.sourceRow - b.sourceRow) };
}

const maxBytes = 8 * 1024 * 1024;
export async function readStatement(file: File): Promise<StatementSheet[]> {
  const extension = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase();
  if (extension !== 'csv' && extension !== 'xls' && extension !== 'xlsx' && extension !== 'pdf') throw new StatementReadError('Choose a CSV, XLS, XLSX or text-based PDF statement.');
  if (!file.size || file.size > maxBytes) throw new StatementReadError('Choose a statement between 1 byte and 8 MB. Split larger statements by date.');
  try {
    const bytes = await file.arrayBuffer();
    if (extension === 'pdf') {
      const { readPdfStatement } = await import('./parser-pdf');
      return await readPdfStatement(bytes);
    }
    return await readTabularInWorker(bytes, extension);
  } catch (error) {
    if (error instanceof StatementReadError) throw error;
    throw new StatementReadError('This statement could not be read. Try another export format.');
  }
}

function readTabularInWorker(bytes: ArrayBuffer, extension: Exclude<StatementFormat, 'pdf'>) {
  const worker = new Worker(new URL('./parser.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<StatementSheet[]>((resolve, reject) => {
    const timer = setTimeout(() => finish(() => reject(new StatementReadError('This statement took too long to read. Export a smaller date range and try again.'))), 30_000);
    function finish(callback: () => void) {
      clearTimeout(timer);
      worker.terminate();
      callback();
    }
    worker.onmessage = (event: MessageEvent<{ sheets: StatementSheet[] } | { error: string }>) => finish(() => {
      if ('sheets' in event.data) resolve(event.data.sheets);
      else reject(new StatementReadError(event.data.error));
    });
    worker.onerror = () => finish(() => reject(new StatementReadError('This statement could not be read. Try another export format.')));
    worker.postMessage({ bytes, extension }, [bytes]);
  });
}
