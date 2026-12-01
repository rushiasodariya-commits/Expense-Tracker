import { StatementReadError } from './parser-error';
import Papa from 'papaparse';
import type { CellObject, SSF } from 'xlsx';
import type { StatementSheet } from './parser';

export const maxFileRows = 15_000;
export const maxFileColumns = 80;
export const maxCellChars = 2_048;
const contentTooLarge = 'The statement has too many rows, columns or characters. Export a smaller date range.';

export function checkTable(rows: string[][]) {
  if (rows.length > maxFileRows || rows.some(row => row.length > maxFileColumns || row.some(cell => cell.length > maxCellChars))) throw new StatementReadError(contentTooLarge);
  if (!rows.some(row => row.some(cell => cell.trim()))) throw new StatementReadError('No statement data was found in this file.');
  return rows;
}

export function readCsvStatement(bytes: ArrayBuffer): StatementSheet[] {
  const data = new Uint8Array(bytes);
  const encoding = data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' : data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : 'utf-8';
  let source: string;
  try {
    source = new TextDecoder(encoding, { fatal: true }).decode(data);
  } catch {
    throw new StatementReadError('Export this CSV in UTF-8 or UTF-16 encoding and try again.');
  }
  if (source.includes('\0') || /^\s*<(?:!doctype|html|xml|\?xml)/i.test(source.slice(0, 2_048))) throw new StatementReadError('This file does not contain a plain CSV table.');
  const result = Papa.parse<string[]>(source, { skipEmptyLines: false, preview: maxFileRows + 1, delimitersToGuess: [',', ';', '\t', '|'] });
  if (result.errors.length) throw new StatementReadError('The CSV delimiter or quoting could not be read. Export the statement as CSV again.');
  if (result.meta.truncated) throw new StatementReadError(contentTooLarge);
  return [{ name: 'Statement', rows: checkTable(result.data) }];
}

// Office Open XML stores a ZIP archive. Inspect the central directory before handing its contents to the workbook parser.
async function checkWorkbookArchive(bytes: ArrayBuffer) {
  const view = new DataView(bytes);
  const badArchive = 'This spreadsheet archive is invalid, encrypted or too large. Export it as CSV instead.';
  let end = bytes.byteLength - 22;
  const minimum = Math.max(0, end - 65_535);
  for (; end >= minimum && view.getUint32(end, true) !== 0x06054b50; end--);
  if (end < minimum || view.getUint16(end + 4, true) || view.getUint16(end + 6, true) || end + 22 + view.getUint16(end + 20, true) !== bytes.byteLength) throw new StatementReadError(badArchive);
  const entries = view.getUint16(end + 10, true);
  const first = view.getUint32(end + 16, true);
  const dirSize = view.getUint32(end + 12, true);
  if (!entries || entries > 256 || entries !== view.getUint16(end + 8, true) || first + dirSize !== end) throw new StatementReadError(badArchive);
  let total = 0;
  let offset = first;
  let workbook = false;
  const contents = new Set<string>();
  const streams: { at: number; length: number; inflated: number }[] = [];
  for (let index = 0; index < entries; index++) {
    if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50) throw new StatementReadError(badArchive);
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const compressed = view.getUint32(offset + 20, true);
    const uncompressed = view.getUint32(offset + 24, true);
    const filenameLength = view.getUint16(offset + 28, true);
    const next = offset + 46 + filenameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    if ((flags & 1) || (method !== 0 && method !== 8) || !filenameLength || filenameLength > 250 || next > end || local + 30 > first || view.getUint32(local, true) !== 0x04034b50) throw new StatementReadError(badArchive);
    const localNameLength = view.getUint16(local + 26, true);
    const localContent = local + 30 + localNameLength + view.getUint16(local + 28, true);
    if (localContent + compressed > first || localNameLength !== filenameLength || view.getUint16(local + 6, true) !== flags || view.getUint16(local + 8, true) !== method ||
      (!(flags & 8) && (view.getUint32(local + 18, true) !== compressed || view.getUint32(local + 22, true) !== uncompressed))) throw new StatementReadError(badArchive);
    total += uncompressed;
    if (uncompressed > 24 * 1024 ** 2 || total > 32 * 1024 ** 2 || (method === 0 && uncompressed !== compressed) || uncompressed > Math.max(32_768, compressed * 250)) throw new StatementReadError(badArchive);
    const filenameBytes = new Uint8Array(bytes, offset + 46, filenameLength);
    const localFilename = new Uint8Array(bytes, local + 30, filenameLength);
    if (filenameBytes.some((byte, at) => byte !== localFilename[at])) throw new StatementReadError(badArchive);
    const filename = new TextDecoder().decode(filenameBytes);
    if (contents.has(filename) || filename.includes('\0') || filename.includes('\\') || filename.startsWith('/') || filename.split('/').includes('..')) throw new StatementReadError(badArchive);
    contents.add(filename);
    if (filename === 'xl/workbook.xml') workbook = true;
    if (method === 8) streams.push({ at: localContent, length: compressed, inflated: uncompressed });
    offset = next;
  }
  if (offset !== end || !workbook) throw new StatementReadError(badArchive);
  // Check actual expansion too. A hostile file can understate both directory and local-header sizes.
  for (const { at, length, inflated } of streams) {
    let count = 0;
    try {
      const contents = new Blob([bytes.slice(at, at + length)]).stream();
      const reader = contents.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      try {
        for (let next = await reader.read(); !next.done; next = await reader.read()) {
          count += next.value.byteLength;
          if (count > inflated) throw new StatementReadError(badArchive);
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    } catch {
      throw new StatementReadError(badArchive);
    }
    if (count !== inflated) throw new StatementReadError(badArchive);
  }
}

export async function readSpreadsheetStatement(bytes: ArrayBuffer, extension: 'xls' | 'xlsx'): Promise<StatementSheet[]> {
  const signature = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 8));
  const ole = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  const matches = (prefix: number[]) => signature.length >= prefix.length && prefix.every((byte, index) => signature[index] === byte);
  const classic = matches(ole) || matches([0x09, 0x08]) || matches([0x09, 0x04]) || matches([0x09, 0x02]) || matches([0x09, 0x00]);
  if (extension === 'xlsx' && matches([0x50, 0x4b, 0x03, 0x04]) && bytes.byteLength >= 22) await checkWorkbookArchive(bytes);
  else if (extension !== 'xls' || !classic) throw new StatementReadError('The spreadsheet format does not match the file extension. Export it as CSV if it is protected.');
  const xlsx = await import('xlsx');
  let workbook: ReturnType<typeof xlsx.read>;
  try {
    workbook = xlsx.read(bytes, { type: 'array', cellDates: false, cellFormula: false, cellHTML: false, cellNF: true, bookVBA: false, sheetRows: maxFileRows + 1, dense: true });
  } catch {
    throw new StatementReadError('This spreadsheet could not be read. If it is protected or corrupted, export it as CSV instead.');
  }
  if (workbook.SheetNames.length > 16) throw new StatementReadError('The workbook contains more than 16 sheets. Export a statement sheet as CSV.');
  let rowCount = 0;
  const sheets: StatementSheet[] = [];
  for (const [index, label] of workbook.SheetNames.entries()) {
    if (workbook.Workbook?.Sheets?.[index]?.Hidden) continue;
    const sheet = workbook.Sheets[label];
    if (!sheet?.['!ref']) continue;
    const range = xlsx.utils.decode_range(sheet['!fullref'] ?? sheet['!ref']);
    if (range.e.r > maxFileRows - 1 || range.e.c > maxFileColumns - 1) throw new StatementReadError(contentTooLarge);
    const date1904 = Boolean(workbook.Workbook?.WBProps?.date1904);
    const rows = Array.from({ length: range.e.r + 1 }, (_, row) => Array.from({ length: range.e.c + 1 }, (_, column) => {
      const cell = sheet['!data']?.[row]?.[column] ?? sheet[xlsx.utils.encode_cell({ r: row, c: column })];
      return spreadsheetCell(cell, date1904, xlsx.SSF);
    }));
    rowCount += rows.length;
    if (rowCount > maxFileRows) throw new StatementReadError(contentTooLarge);
    if (rows.every(row => row.every(cell => !cell.trim()))) continue;
    sheets.push({ name: `Sheet ${index + 1}`, rows: checkTable(rows) });
  }
  if (!sheets.length) throw new StatementReadError('No readable statement sheets were found in this workbook.');
  return sheets;
}

function spreadsheetCell(cell: CellObject | undefined, date1904: boolean, ssf: typeof SSF) {
  if (cell?.v === undefined || cell.v === null) return '';
  if (cell.t !== 'n' || typeof cell.v !== 'number') return String(cell.t === 'e' ? '#CELL ERROR' : cell.v);
  if (typeof cell.z === 'string' && ssf.is_date(cell.z)) {
    const date = ssf.parse_date_code(cell.v, { date1904 });
    return date && date.y >= 1900 ? `${date.y}-${String(date.m).padStart(2, '0')}-${String(date.d).padStart(2, '0')}` : '#INVALID DATE';
  }
  const formatted = cell.w?.trim() ?? '';
  if (/[$€£¥₽₩%]|\b(?:USD|EUR|GBP|AUD|CAD|JPY|AED|SGD)\b/i.test(formatted)) return formatted;
  if (/^0\d+$/.test(formatted) && Number(formatted) === cell.v) return formatted;
  const indicator = /\s+(CR|DR)\.?$/i.exec(formatted)?.[1];
  return `${cell.v}${indicator ? ` ${indicator}` : ''}`;
}
