import { readCsvStatement, readSpreadsheetStatement } from './parser-files';
import type { StatementFormat } from './parser';
import { StatementReadError } from './parser-error';

self.addEventListener('message', async (event: MessageEvent<{ bytes: ArrayBuffer; extension: Exclude<StatementFormat, 'pdf'> }>) => {
  try {
    const { bytes, extension } = event.data;
    const sheets = extension === 'csv' ? readCsvStatement(bytes) : await readSpreadsheetStatement(bytes, extension);
    self.postMessage({ sheets });
  } catch (error) {
    self.postMessage({ error: error instanceof StatementReadError ? error.message : 'This statement could not be read.' });
  }
});
