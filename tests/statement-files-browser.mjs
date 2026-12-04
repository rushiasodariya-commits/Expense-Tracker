import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as xlsx from 'xlsx';

const { chromium } = await import(process.env.EXPENSE_PLAYWRIGHT_MODULE
  ? pathToFileURL(resolve(process.env.EXPENSE_PLAYWRIGHT_MODULE)).href : 'playwright-core');
const root = resolve(process.argv[2] ?? 'dist');
const productionHeaders = await readFile(new URL('../supabase/inplace/netlify-headers', import.meta.url), 'utf8');
const policy = productionHeaders.match(/^\s*Content-Security-Policy: (.+)$/m)[1].trim()
  .replaceAll(/\s+\{\{[A-Z_]+\}\}/g, '');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  const file = path === '/' ? 'index.html' : path.slice(1);
  try {
    assert.match(file, /^(?:assets\/)?[a-z0-9_.-]+$/i);
    const body = await readFile(resolve(root, file));
    response.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream', 'Content-Security-Policy': policy,
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

function fixturePdf(includeTable) {
  const text = (x, y, value) => `BT /F1 11 Tf 1 0 0 1 ${x} ${y} Tm (${value}) Tj ET\n`;
  const line = (y, values) => values.map((value, index) => value ? text([25, 125, 330, 440][index], y, value) : '').join('');
  const stream = includeTable ? line(740, ['Date', 'Particulars', 'Debit', 'Credit']) +
    line(720, ['2025-01-15', 'UPI/Synthetic Transit', '84.61', '']) +
    line(700, ['2025-01-16', 'NEFT/Synthetic Deposit', '', '20.00']) : text(25, 740, 'Synthetic PDF with no transaction table');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

function fixtureWorkbook(bookType) {
  const workbook = xlsx.utils.book_new();
  const worksheet = xlsx.utils.aoa_to_sheet([
    ['Date', 'Particulars', 'Debit', 'Credit'],
    ['2025-01-15', 'UPI/Synthetic Transit', 84.61, 0],
    ['2025-01-16', 'NEFT/Synthetic Deposit', 0, 20],
  ]);
  xlsx.utils.book_append_sheet(workbook, worksheet, 'Synthetic statement');
  return xlsx.write(workbook, { type: 'buffer', bookType, compression: true });
}

let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.EXPENSE_EDGE_PATH, headless: true,
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await context.addInitScript(() => {
    Object.defineProperty(window, 'SharedWorker', { value: undefined });
    window.testCspViolations = [];
    addEventListener('securitypolicyviolation', event => window.testCspViolations.push([event.effectiveDirective, event.blockedURI]));
  });
  const unexpected = new Set();
  const errors = [];
  context.on('request', request => {
    const target = new URL(request.url());
    if (target.protocol.startsWith('http') && target.origin !== origin) unexpected.add(target.origin);
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${origin}/#/statements`);
  await page.getByRole('heading', { name: 'Choose a bank statement' }).waitFor();

  const input = page.locator('input[type=file]');
  const valid = [
    { name: 'synthetic.xls', mimeType: 'application/vnd.ms-excel', buffer: fixtureWorkbook('xls') },
    { name: 'synthetic.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: fixtureWorkbook('xlsx') },
    { name: 'synthetic.pdf', mimeType: 'application/pdf', buffer: fixturePdf(true) },
  ];
  await input.setInputFiles({ name: 'no-table.pdf', mimeType: 'application/pdf', buffer: fixturePdf(false) });
  await page.getByText(/No reliable text table was found/).waitFor();
  for (const file of valid) {
    await input.setInputFiles(file);
    await page.getByText('2 valid transactions found.').waitFor();
  }
  assert.deepEqual(await page.evaluate(() => window.testCspViolations), []);
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const pdfCached = await page.evaluate(async () => {
    const stores = await caches.keys();
    const keys = (await Promise.all(stores.map(async key => (await caches.open(key)).keys()))).flat();
    return keys.some(key => /\/assets\/pdf\.worker\.min-[^/]+\.mjs(?:\?|$)/.test(key.url));
  });
  assert.equal(pdfCached, true, 'The self-hosted PDF module worker must be precached.');

  await context.setOffline(true);
  await page.reload();
  await page.getByRole('heading', { name: 'Choose a bank statement' }).waitFor();
  for (const file of valid) {
    await input.setInputFiles(file);
    await page.getByText('2 valid transactions found.').waitFor();
  }
  assert.deepEqual(await page.evaluate(() => window.testCspViolations), []);
  assert.deepEqual([...unexpected], []);
  assert.deepEqual(errors, []);
  console.log('Synthetic XLS, XLSX and text PDF validated online and offline under the production CSP. Unsupported PDF rejected. No external requests or CSP violations.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
