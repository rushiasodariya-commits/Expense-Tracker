import { describe, expect, it } from 'vitest';
import * as xlsx from 'xlsx';
import { detectStatementMapping, parseStatement, sanitizeStatementDescription, StatementReadError } from './parser';
import { readCsvStatement, readSpreadsheetStatement } from './parser-files';
import { pdfStatementTable } from './parser-pdf';

function bytes(text: string) {
  return new TextEncoder().encode(text).buffer;
}

describe('local statement parsing', () => {
  it('reads an Indian bank CSV with a preamble, an extra value date, multiline narration and INR grouping', () => {
    const [sheet] = readCsvStatement(bytes('\uFEFFSynthetic bank report\r\nTransaction Date,Value Date,Narration,Withdrawal Amt (INR),Deposit Amt (INR),Closing Balance,Chq./Ref. No.\r\n25/12/2024,26/12/2024,"UPI/DR/741852963012/Synthetic Cinema\r\nMemo: private comment",1.00,,"1,45,000.00",741852963012\r\n26/12/2024,27/12/2024,NEFT credit,,200,"1,45,200.00",NEFT84720010'));
    const mapping = detectStatementMapping(sheet)!;
    expect(mapping).toMatchObject({ headerRow: 1, date: 0, description: 2, debit: 3, credit: 4, balance: 5, reference: 6, dateOrder: 'DMY' });
    const parsed = parseStatement(sheet, mapping);
    expect(parsed.issues).toEqual([]);
    expect(parsed.rows).toMatchObject([
      { sourceRow: 3, date: '2024-12-25', amountCents: 100, direction: 'debit', method: 'UPI', merchant: 'Synthetic Cinema', reference: '741852963012' },
      { sourceRow: 4, date: '2024-12-26', amountCents: 20_000, direction: 'credit', method: 'NEFT' },
    ]);
    expect(parsed.rows[0].description).not.toMatch(/741852963012|private comment/);
    expect(parsed.rows[0]).not.toHaveProperty('balance');
  });

  it('handles semicolon CSV, manual amounts and ambiguous dates without guessing', () => {
    const [sheet] = readCsvStatement(bytes('Date;Description;Amount\n02/03/2023;Synthetic Shop;42.61\n04/05/2023;Synthetic Market;70'));
    const mapping = detectStatementMapping(sheet)!;
    expect(mapping.dateOrder).toBeUndefined();
    expect(parseStatement(sheet, mapping).issues[0].message).toMatch(/date order/);
    expect(parseStatement(sheet, { ...mapping, dateOrder: 'MDY' }).issues[0].message).toMatch(/direction/);
    expect(parseStatement(sheet, { ...mapping, dateOrder: 'MDY', positiveAmount: 'debit' }).rows).toMatchObject([
      { date: '2023-02-03', direction: 'debit', amountCents: 4261 }, { date: '2023-04-05', direction: 'debit', amountCents: 7000 },
    ]);
  });

  it('validates invalid dates, unsupported currencies, precision and contradictory movement', () => {
    const sheet = { name: 'Statement', rows: [
      ['Date', 'Narration', 'Amount', 'DR/CR'],
      ['2024-02-29', 'UPI debit', '₹1,45,000.70 DR', 'DR'],
      ['2025-02-29', 'Synthetic', '31', 'CR'],
      ['2025-03-01', 'Synthetic', 'USD 15.00', 'DR'],
      ['2025-03-02', 'Synthetic', '99.009', 'DR'],
      ['2025-03-03', 'Synthetic', '(28.10)', 'CR'],
      ['2025-03-04', 'Synthetic', '1,2,500.60', 'DR'],
    ] };
    const parsed = parseStatement(sheet, detectStatementMapping(sheet)!);
    expect(parsed.rows).toMatchObject([{ amountCents: 14_500_070, direction: 'debit' }]);
    expect(parsed.issues.map(row => row.sourceRow)).toEqual([3, 4, 5, 6, 7]);
    expect(parsed.issues.every(row => row.severity === 'error')).toBe(true);
  });

  it('checks ascending and descending running balances without exposing the amounts', () => {
    const entries = [
      ['2025-01-01', 'Synthetic out', '50', '', '450'],
      ['2025-01-02', 'Synthetic in', '', '75', '525'],
      ['2025-01-03', 'Synthetic out', '25', '', '500'],
    ];
    const sheet = { name: 'Statement', rows: [['Date', 'Description', 'Debit', 'Credit', 'Balance'], ...entries] };
    const mapping = detectStatementMapping(sheet)!;
    expect(parseStatement(sheet, mapping).issues).toEqual([]);
    expect(parseStatement({ ...sheet, rows: [sheet.rows[0], ...entries.toReversed()] }, mapping).issues).toEqual([]);
    entries[1][4] = '520';
    const inconsistent = parseStatement(sheet, mapping);
    expect(inconsistent.rows).toHaveLength(3);
    expect(inconsistent.issues.map(row => row.sourceRow)).toEqual([3, 4]);
    expect(inconsistent.issues.every(row => row.severity === 'warning' && !/520|525|500/.test(row.message))).toBe(true);
  });

  it('reconciles labelled opening and closing balances and handles continued narration in legacy reports', () => {
    const sheet = { name: 'Statement', rows: [
      ['Date', 'Description', 'Debit', 'Credit', 'Balance'],
      ['', 'Opening balance', '', '', '500'],
      ['23-Jun-98', 'Synthetic', '50', '', '450'],
      ['', 'Railway', '', '', ''],
      ['', 'Ticket', '', '', ''],
      ['', 'Closing balance', '', '', '450'],
    ] };
    const mapping = detectStatementMapping(sheet)!;
    expect(parseStatement(sheet, mapping)).toMatchObject({ issues: [], rows: [{ date: '1998-06-23', description: 'Synthetic Railway Ticket', amountCents: 5_000 }] });
    sheet.rows[1][4] = '550';
    sheet.rows[5][4] = '460';
    expect(parseStatement(sheet, mapping).issues.map(issue => issue.sourceRow)).toEqual([3, 6]);
  });

  it('redacts financial identifiers and private memo text, and exposes only recognisable local keys for hashing', () => {
    const sheet = { name: 'Statement', rows: [
      ['Date', 'Particulars', 'Withdrawals', 'Deposits'],
      ['2025-01-04', 'UPI/DR/741852963012/Synthetic Coffee/coffeeshop@okaxis; account no 123456789; email: test@example.invalid; memo: private notes', '50.40', ''],
      ['2025-01-05', 'Internal account transfer', '0', '400'],
    ] };
    const { rows } = parseStatement(sheet, detectStatementMapping(sheet)!);
    expect(rows[0]).toMatchObject({ merchantId: 'coffeeshop@okaxis', merchant: 'Synthetic Coffee', reference: '741852963012' });
    expect(rows[0].description).not.toMatch(/coffeeshop|741852963012|123456789|example|private/);
    expect(rows[1].description).toBe('Internal account transfer');
    expect(sanitizeStatementDescription('Synthetic Grocer, mobile: +91 12345 67890; phone recharge')).toBe('Synthetic Grocer, phone recharge');
  });

  it('retains the full available sanitized name independently of the legacy matching fields', () => {
    const name = 'Synthetic Counterparty ' + 'Long Business Name '.repeat(14) + 'Sanit...';
    const sheet = { name: 'Synthetic', rows: [
      ['Date', 'Description', 'Debit'],
      ['2025-01-04', 'UPI/' + name + '/synthetic@okaxis', '50.40'],
    ] };
    const [row] = parseStatement(sheet, detectStatementMapping(sheet)!).rows;
    expect(row.displayMerchant).toBe(name);
    expect(row.merchant).toBe(name.slice(0, 65));
    expect(row.displayMerchant).not.toContain('synthetic@okaxis');
  });

  it.each(['xls', 'xlsx'] as const)('reads %s sheet dates and preserves precision for validation', async extension => {
    const workbook = xlsx.utils.book_new();
    const worksheet = xlsx.utils.aoa_to_sheet([
      ['Date', 'Description', 'Debit', 'Credit'],
      [new Date('2025-04-11T00:00:00Z'), 'Synthetic rail', 129.5, 0],
      [new Date('2025-04-12T00:00:00Z'), 'Unexpected precision', 40.001, 0],
      [new Date('2025-04-13T00:00:00Z'), 'Foreign currency', 20, 0],
    ]);
    worksheet.C3.z = '0.00';
    worksheet.C4.z = '$0.00';
    xlsx.utils.book_append_sheet(workbook, worksheet, 'Synthetic statement');
    const data = xlsx.write(workbook, { type: 'array', bookType: extension, compression: true }) as ArrayBuffer;
    const [sheet] = await readSpreadsheetStatement(data, extension);
    expect(await readSpreadsheetStatement(data, extension === 'xls' ? 'xlsx' : 'xls')).toEqual([sheet]);
    const parsed = parseStatement(sheet, detectStatementMapping(sheet)!);
    expect(parsed.rows).toMatchObject([{ amountCents: 12_950, date: '2025-04-11', direction: 'debit' }]);
    expect(parsed.issues.map(issue => issue.sourceRow)).toEqual([3, 4]);
  });

  it('rejects malformed CSV, forged or truncated spreadsheet signatures and unsupported PDF layouts', async () => {
    expect(() => readCsvStatement(bytes('Date,Description,Debit\n2025-02-04,"broken,12'))).toThrow(StatementReadError);
    await expect(readSpreadsheetStatement(bytes('PK\u0003\u0004garbage'), 'xlsx')).rejects.toThrow(StatementReadError);
    await expect(readSpreadsheetStatement(bytes('<html>statement</html>'), 'xls')).rejects.toThrow(StatementReadError);
    expect(() => pdfStatementTable([[{ text: 'Synthetic PDF without a table', x: 10, y: 10, width: 40, height: 10 }]])).toThrow(/CSV or Excel/);
  });

  it('skips narrowly recognized footer metadata and retains genuine bad rows', () => {
    const sheet = { name: 'Synthetic', rows: [
      ['Date', 'Description', 'Debit', 'Credit', 'Balance'],
      ['2025-01-02', 'Synthetic Grocer', '20', '', '100'],
      ['', '*****', '===', '', ''],
      ['', 'Statement Summary', '', '', ''],
      ['', 'Available Balance', '', '', '100'],
      ['', 'Debit Count', '1', '', ''],
      ['', 'Credit Count', '', '0', ''],
      ['', 'Statement Generated On: 02-Jan-2025', '', '', ''],
      ['', 'Bank Details: Synthetic Co-op', '', '', ''],
      ['', 'End of Statement', '', '', ''],
      ['31/02/2025', 'Bank Details', '10', '', ''],
      ['', 'Unknown missing-date payment', '42', '', ''],
      ['2025-01-03', 'Invalid Amount', 'x', '', ''],
      ['', 'Debit', '42', '', ''],
    ] };
    const result = parseStatement(sheet, detectStatementMapping(sheet)!);
    expect(result.rows).toHaveLength(1);
    expect(result.ignored).toBe(8);
    expect(result.issues.map(issue => issue.sourceRow)).toEqual([11, 12, 13, 14]);
  });

  it('reads position-based PDF columns and refuses an incompatible table on a later page', () => {
    const position = (text: string, x: number, y: number) => ({ text, x, y, width: text.length * 4, height: 8 });
    const header = [position('Date', 10, 200), position('Particulars', 100, 200), position('Debit', 300, 200), position('Credit', 390, 200)];
    const entry = [position('2025-02-04', 10, 180), position('UPI/Synthetic Store', 100, 180), position('1,234.65', 300, 180)];
    const [sheet] = pdfStatementTable([[...header, ...entry]]);
    expect(parseStatement(sheet, detectStatementMapping(sheet)!).rows).toMatchObject([{ amountCents: 123465, direction: 'debit', merchant: 'Synthetic Store' }]);
    expect(() => pdfStatementTable([[...header, ...entry], [header[0], header[1], position('Amount', 300, 200), header[3], ...entry]])).toThrow(/reliable text table/);
  });

  it('handles a large historical import with precise cents and rejects oversized tables', () => {
    const data = Array.from({ length: 12_000 }, () => '2022-12-31,Synthetic Transit,12.34');
    const [sheet] = readCsvStatement(bytes(['Date,Description,Debit', ...data].join('\n')));
    const parsed = parseStatement(sheet, detectStatementMapping(sheet)!);
    expect(parsed.issues).toEqual([]);
    expect(parsed.rows).toHaveLength(12_000);
    expect(parsed.rows.reduce((total, row) => total + row.amountCents, 0)).toBe(14_808_000);
    const tooLarge = [...data, ...data.slice(0, 4_000)];
    expect(() => readCsvStatement(bytes(['Date,Description,Debit', ...tooLarge].join('\n')))).toThrow(/too many rows/);
  });
});
