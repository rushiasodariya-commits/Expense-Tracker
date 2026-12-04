import { StatementReadError } from './parser-error';
import { detectStatementMapping } from './parser';
import type { StatementSheet } from './parser';
import { checkTable, maxCellChars, maxFileColumns, maxFileRows } from './parser-files';

type TextPart = { text: string; x: number; y: number; width: number; height: number };
const unsupported = 'No reliable text table was found. For a scanned PDF or unsupported layout, download a CSV or Excel statement from your bank.';
const name = 'PDF statement';

function textLines(parts: TextPart[]) {
  const sorted = [...parts].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: TextPart[][] = [];
  for (const part of sorted) {
    const line = lines.at(-1);
    const y = line?.[0].y ?? Infinity;
    if (!line || y - part.y > Math.min(3, Math.max(1, part.height * 0.24))) lines.push([part]);
    else line.push(part);
  }
  return lines.map(line => line.sort((a, b) => a.x - b.x));
}

function spacedColumns(line: TextPart[]) {
  const cells: TextPart[] = [];
  for (const part of line) {
    const cell = cells.at(-1);
    const space = cell ? part.x - cell.x - cell.width : Infinity;
    if (!cell || space > Math.min(14, Math.max(5, part.height * 0.75))) cells.push({ ...part });
    else {
      cell.text += `${space < 0.9 ? '' : ' '}${part.text}`;
      cell.width = Math.max(cell.width, part.x + part.width - cell.x);
    }
  }
  return cells;
}

export function pdfStatementTable(pages: TextPart[][]): StatementSheet[] {
  const rows: string[][] = [];
  let anchors: TextPart[] | undefined;
  let foundText = false;
  for (const page of pages) {
    for (const line of textLines(page)) {
      if (!line.some(part => part.text.trim())) continue;
      foundText = true;
      const columns = spacedColumns(line);
      const labels = columns.map(cell => cell.text);
      if (labels.length > 1 && labels.length <= maxFileColumns && detectStatementMapping({ name, rows: [labels] })) {
        if (anchors && labels.map(label => label.trim().toLowerCase()).join('|') !== rows[0].map(label => label.trim().toLowerCase()).join('|')) throw new StatementReadError(unsupported);
        if (!anchors) rows.push(labels);
        anchors = columns;
        continue;
      }
      if (!anchors) continue;
      const row = Array.from({ length: anchors.length }, () => '');
      for (const cell of columns) {
        const position = cell.x;
        // Bank statements generally put text on the left edge, and amounts on the right edge of a column.
        const left = anchors.findLastIndex(anchor => position >= anchor.x - 5);
        const numeric = /^(?:\(?\s*[+\u2212-]?\s*(?:\u20b9|INR\b)?\s*\d[\d,.]*\s*\)?\s*(?:CR|DR)?|[-\u2013\u2014])$/i.test(cell.text);
        const toRight = left + 1;
        const next = anchors[toRight];
        const prior = anchors[left];
        const intoNext = next && prior && numeric && cell.x + cell.width > next.x - 5 && position - (prior.x + prior.width) > 4;
        const column = Math.max(0, intoNext ? toRight : left);
        row[column] += `${row[column] ? ' ' : ''}${cell.text}`;
      }
      if (/^page\s+\d+(?:\s+(?:of|\/)\s*\d+)?$/i.test(row.join(' ').trim())) continue;
      rows.push(row);
      if (rows.length > maxFileRows) throw new StatementReadError('This PDF contains too many rows. Export a smaller date range.');
    }
  }
  if (!foundText || !anchors || rows.length < 2) throw new StatementReadError(unsupported);
  return [{ name, rows: checkTable(rows) }];
}

export async function readPdfStatement(bytes: ArrayBuffer): Promise<StatementSheet[]> {
  const signature = new TextDecoder().decode(new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 16)));
  if (!/^%PDF-\d\.\d/.test(signature)) throw new StatementReadError('This file does not contain a valid PDF header. Export it again as PDF or CSV.');
  const [pdf, workerFile] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
  pdf.GlobalWorkerOptions.workerSrc = workerFile.default;
  const task = pdf.getDocument({ data: bytes, disableFontFace: true, useSystemFonts: false, enableXfa: false, enableHWA: false, useWorkerFetch: false, stopAtErrors: true, verbosity: 0 });
  let stalled = false;
  const timer = setTimeout(() => { stalled = true; void task.destroy().catch(() => {}); }, 30_000);
  try {
    const document = await task.promise;
    if (document.numPages > 160) throw new StatementReadError('This PDF has more than 160 pages. Export a smaller date range.');
    const pages: TextPart[][] = [];
    let itemCount = 0;
    let textLength = 0;
    for (let pageNo = 1; pageNo <= document.numPages; pageNo++) {
      const page = await document.getPage(pageNo);
      const reader = page.streamTextContent().getReader();
      const parts: TextPart[] = [];
      try {
        for (let read = await reader.read(); !read.done; read = await reader.read()) {
          for (const item of read.value.items) {
            if (!('str' in item) || !item.str.trim()) continue;
            itemCount++;
            textLength += item.str.length;
            if (itemCount > 170_000 || textLength > 8_000_000 || item.str.length > maxCellChars) throw new StatementReadError('This PDF is too complex. Export a smaller section or a CSV statement.');
            const [horizontal, skew, rotation, vertical, x, y] = item.transform;
            if (![x, y, item.width, item.height].every(Number.isFinite) || horizontal <= 0 || vertical <= 0 || skew || rotation) continue;
            parts.push({ text: item.str.trim(), width: item.width, height: item.height, x, y });
          }
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
        page.cleanup();
      }
      pages.push(parts);
    }
    return pdfStatementTable(pages);
  } catch (error) {
    if (stalled) throw new StatementReadError('This PDF took too long to read. Export a smaller date range or a CSV instead.');
    if (error instanceof pdf.PasswordException) throw new StatementReadError('This PDF is password protected. Download an unlocked CSV or Excel statement from your bank.');
    if (error instanceof StatementReadError) throw error;
    throw new StatementReadError(unsupported);
  } finally {
    clearTimeout(timer);
    await task.destroy().catch(() => {});
  }
}
