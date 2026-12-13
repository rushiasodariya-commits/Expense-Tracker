import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const fixturePlaywright = '../../.multiuser-browser-qa/node_modules/playwright-core/index.mjs';
const playwrightModule = process.env.EXPENSE_PLAYWRIGHT_MODULE || (existsSync(fixturePlaywright) ? fixturePlaywright : '');
const { chromium } = await import(playwrightModule ? pathToFileURL(resolve(playwrightModule)) : 'playwright-core');
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const executablePath = process.env.EXPENSE_EDGE_PATH || (existsSync(edge) ? edge : undefined);
const root = resolve(process.argv[2] ?? '.phase5-statement-qa');
const output = resolve(process.argv[3] ?? '.phase5-statement-qa/before');
const kind = process.argv[4] ?? 'workspace';
await mkdir(output, { recursive: true });
const index = await readFile(resolve(root, 'index.html'));
const policy = (await readFile('supabase/inplace/netlify-headers', 'utf8')).match(/^\s*Content-Security-Policy: (.+)$/m)[1].trim()
  .replaceAll(/\s+\{\{[A-Z_]+\}\}/g, '');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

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
const remote = new Set();
const runs = {};
const deviceCases = [
  ['desktop', { viewport: { width: 1440, height: 960 }, colorScheme: 'dark' }],
  ['mobile', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' }],
  ['compact', { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, colorScheme: 'dark' }],
  ['light', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'light' }],
];

async function checkScreenshot(page, result, label, details = {}) {
  await page.evaluate(async () => { await document.fonts.ready; });
  const wait = page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await wait;
  const measurements = await page.evaluate(() => {
    const root = document.documentElement;
    const nav = document.querySelector('nav[aria-label="Main navigation"]');
    const heading = document.querySelector('h1');
    const rect = nav?.getBoundingClientRect();
    const style = heading && getComputedStyle(heading);
    const resourceEntries = performance.getEntriesByType('resource').filter(entry => /\.(m?js|css)$/.test(new URL(entry.name).pathname));
    const visibleNavControls = [...(nav?.querySelectorAll('a,button') ?? [])].map(control => control.getBoundingClientRect()).filter(bounds => bounds.width && bounds.height);
    const dialog = document.querySelector('[role="dialog"]');
    const dialogRect = dialog?.getBoundingClientRect();
    const dialogControls = dialog ? [...dialog.querySelectorAll('button')].filter(control => control.textContent?.includes('Save expense')) : [];
    const save = dialogControls[0]?.getBoundingClientRect();
    return {
      width: root.clientWidth, overflowPx: Math.max(0, root.scrollWidth - root.clientWidth), height: root.scrollHeight,
      theme: root.dataset.theme ?? null, heading: heading?.textContent?.trim() ?? null, h1: style ? `${style.fontSize} ${style.fontFamily}` : null,
      navigation: rect && { height: Math.round(rect.height), bottomGap: Math.round(window.innerHeight - rect.bottom),
        minControlHeight: Math.round(Math.min(...visibleNavControls.map(bounds => bounds.height))) },
      documentReadyMs: Math.round(performance.getEntriesByType('navigation')[0]?.domContentLoadedEventEnd ?? 0),
      jsCssBytes: resourceEntries.reduce((size, resource) => size + resource.encodedBodySize, 0),
      csp: window.visualCsp.length,
      dialog: dialogRect && { width: Math.round(dialogRect.width), height: Math.round(dialogRect.height), scrollable: dialog.scrollHeight > dialog.clientHeight,
        saveInitiallyVisible: save ? save.top >= 0 && save.bottom <= window.innerHeight : null },
    };
  });
  const image = await page.screenshot({ path: resolve(output, `${label}.png`), animations: 'disabled', caret: 'hide' });
  result[label] = { ...measurements, ...details, screenshotSha256: createHash('sha256').update(image).digest('hex') };
}

let browser;
try {
  browser = await chromium.launch({ executablePath,
    headless: true, args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  await Promise.all(deviceCases.map(async ([device, options]) => {
    const context = await browser.newContext({ ...options, reducedMotion: 'reduce', deviceScaleFactor: 1, timezoneId: 'Asia/Kolkata', locale: 'en-IN' });
    await context.addInitScript(() => {
      Object.defineProperty(window, 'SharedWorker', { value: undefined });
      window.visualCsp = [];
      addEventListener('securitypolicyviolation', event => window.visualCsp.push([event.effectiveDirective, event.blockedURI, event.sourceFile,
        event.lineNumber, event.columnNumber, location.hash]));
    });
    context.on('request', request => {
      const target = new URL(request.url());
      if (target.protocol.startsWith('http') && target.origin !== origin) remote.add(target.origin);
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const report = runs[device] = { items: {}, errors };
    const take = async (label, details) => checkScreenshot(page, report.items, `${device}-${label}`, details);
    const jump = async (path, title, label) => {
      const start = performance.now();
      await page.goto(`${origin}/#${path}`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('heading', { level: 1, name: title }).waitFor();
      if (path === '/' && kind === 'workspace') {
        await page.getByText('Canteen', { exact: true }).first().waitFor();
        await page.getByText('84.5% used', { exact: true }).waitFor();
        await page.getByText('4 friends', { exact: true }).waitFor();
      }
      await take(label, { readyMs: Math.round(performance.now() - start) });
    };
    if (kind === 'auth') {
      await jump('/', /your spending|expense tracker/i, 'signin');
    } else {
      if (device === 'light') {
        await page.goto(`${origin}/#/accounts?panel=preferences`);
        await page.getByRole('combobox', { name: 'Theme' }).selectOption('light');
        await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
      }
      await jump('/', /expense tracker|overview/i, 'dashboard');
      await page.getByRole('button', { name: /^(?:add expense|new expense|add transaction|new entry)$/i }).first().click();
      const quick = page.getByRole('dialog');
      await quick.getByRole('button', { name: '2', exact: true }).click();
      await quick.getByRole('button', { name: '5', exact: true }).click();
      await page.getByRole('button', { name: /save expense/i }).waitFor();
      await take('quick-entry');
      if (process.env.EXPENSE_EXPECT_PREFILL === '1') assert.equal(report.items[`${device}-quick-entry`].dialog?.saveInitiallyVisible, true, 'Save needs to be immediately visible in quick entry');
      for (let index = 0; index < 4; index++) {
        await page.keyboard.press('Tab');
        assert.equal(await quick.evaluate(dialog => dialog.contains(document.activeElement)), true, 'Quick-entry keyboard focus escaped its dialog');
      }
      if (device === 'desktop' || device === 'mobile') {
        await quick.getByRole('button', { name: 'Advanced', exact: true }).click();
        await page.getByRole('dialog').getByRole('heading').first().waitFor();
        await take('advanced-entry');
      }
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await jump('/history', /history/i, 'history');
      if (device === 'desktop' || device === 'mobile') {
        await page.getByRole('button', { name: /canteen/i }).first().click();
        let dialog = page.getByRole('dialog');
        await dialog.getByRole('button', { name: 'Edit', exact: true }).waitFor();
        await take('history-detail');
        await dialog.getByRole('button', { name: 'Edit', exact: true }).click();
        dialog = page.getByRole('dialog');
        await dialog.getByRole('heading').first().waitFor();
        await page.waitForFunction(() => document.querySelector('#tx-note')?.value.includes('Canteen'));
        const editPrefill = await dialog.evaluate(element => ({ category: element.querySelector('.entry-row[aria-haspopup="dialog"] span')?.textContent ?? '',
          noteIncludesInternalMetadata: (element.querySelector('#tx-note')?.value ?? '').includes('[method:UPI]') }));
        await take('history-edit', { editPrefill });
        if (process.env.EXPENSE_EXPECT_PREFILL === '1') {
          assert.equal(editPrefill.category, 'Food', 'Editing an existing transaction must retain its saved category');
          assert.equal(editPrefill.noteIncludesInternalMetadata, false, 'Existing transaction metadata belongs out of the editable note');
        }
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
      }
      await jump('/analytics', /insights|analytics/i, 'insights');
      await jump('/accounts', /settings|accounts/i, 'settings');
      if (device === 'desktop' || device === 'mobile') {
        for (const [button, label] of [[/^Budgets/i, 'budget-manager'], [/^Categories/i, 'category-manager']]) {
          await page.getByRole('button', { name: button }).click();
          await page.getByRole('dialog').getByRole('heading').first().waitFor();
          await take(label);
          await page.keyboard.press('Escape');
          await page.getByRole('dialog').waitFor({ state: 'hidden' });
        }
        await jump('/automation', /payment import|automation/i, 'automation');
        await jump('/calendar', /calendar/i, 'calendar');
        await jump('/subscriptions', /subscriptions/i, 'subscriptions');
        await jump('/savings', /savings/i, 'savings');
        await jump('/trips', /trips/i, 'trips');
        await jump('/friends', /friends/i, 'friends');
        await jump('/reconciliation', /reconcil/i, 'reconciliation');
      }
      await jump('/statements', /statement import/i, 'statement-choose');
      await page.locator('input[type=file]').setInputFiles({ name: 'visual-fixture.csv', mimeType: 'text/csv', buffer: Buffer.from(
        'Date,Description,Debit,Credit,Reference\n2025-01-07,UPI/PVR INOX,1454.70,,UPI123450012\n2025-01-08,UPI/Synthetic friend,,484.90,UPI123450013\n2025-01-09,UPI/Synthetic Florist,265.25,,UPI123450014\n2025-01-10,NEFT/Synthetic savings,2000.00,,NEFT123450015', 'utf8') });
      await page.getByText(/4 valid transactions found/).waitFor();
      await take('statement-validated');
      const account = page.getByRole('combobox', { name: /^(?:account|statement account|import to|payment account)$/i }).first();
      if (await account.count() && await account.locator('option').count() > 1) await account.selectOption({ index: 1 });
      const currencyConfirmation = page.getByRole('checkbox', { name: /I verified that this account tracks amounts in INR/i });
      if (await currencyConfirmation.count()) await currencyConfirmation.check();
      await page.getByRole('button', { name: 'Review transactions' }).click();
      await page.getByRole('heading', { name: 'Review transactions' }).waitFor();
      await take('statement-review');
      await page.getByRole('heading', { name: 'Accounting preview' }).scrollIntoViewIfNeeded();
      await take('statement-accounting');
      if (device === 'desktop' || device === 'mobile') {
        await page.getByRole('button', { name: /Import 4 transactions/ }).click();
        await page.getByText(/Imported 4 transactions/).waitFor();
        await page.getByRole('button', { name: /^Statement inbox/i }).click();
        await page.getByRole('heading', { name: /statement inbox/i }).waitFor();
        await page.getByText('Synthetic Florist', { exact: true }).waitFor();
        await take('statement-inbox');
        await page.getByRole('button', { name: /Synthetic Florist/i }).first().click();
        await page.getByText('Merchant learning options', { exact: true }).click();
        await page.getByRole('button', { name: 'Prevent suggestions', exact: true }).click();
        await page.getByRole('button', { name: 'Merchant rules', exact: true }).click();
        await page.getByRole('heading', { name: 'Merchant rules' }).waitFor();
        await page.getByRole('combobox', { name: 'Rule action' }).waitFor();
        await take('statement-merchant-rules');
        await page.getByRole('button', { name: 'Import history', exact: true }).click();
        await page.getByRole('heading', { name: 'Statement import history' }).waitFor();
        await take('statement-import-history');
      }
    }
    report.csp = await page.evaluate(() => window.visualCsp);
    if (kind !== 'auth') assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), device === 'light' ? 'light' : 'dark');
    await context.close();
  }));
  const json = { appIndexSha256: createHash('sha256').update(index).digest('hex'), browser: browser.version(), remote: [...remote], devices: runs };
  await writeFile(resolve(output, 'measurements.json'), `${JSON.stringify(json, null, 2)}\n`);
  assert.deepEqual([...remote], [], 'Site accessed an external origin in isolated verification');
  if (process.env.EXPENSE_BASELINE_CAPTURE !== '1') assert.deepEqual(Object.values(runs).flatMap(run => run.csp), [], 'CSP violations');
  assert.deepEqual(Object.values(runs).flatMap(run => run.errors), [], 'Browser runtime errors');
  console.log(`Captured ${Object.values(runs).reduce((sum, run) => sum + Object.keys(run.items).length, 0)} screens in ${output}`);
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
