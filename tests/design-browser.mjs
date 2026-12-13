import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const app = await createServer({ mode: 'demo', server: { host: '127.0.0.1', port: 0, watch: null } });
await app.listen();
const origin = 'http://127.0.0.1:' + app.httpServer.address().port;
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const executablePath = process.env.EXPENSE_EDGE_PATH ?? (existsSync(edge) ? edge : undefined);
const browser = await chromium.launch({ executablePath, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, timezoneId: 'Asia/Kolkata' });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const button = name => page.getByRole('button', { name, exact: typeof name === 'string' }).first();
  const dialog = page.getByRole('dialog').last();
  const back = () => page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await page.clock.setFixedTime(new Date('2026-12-13T07:00:00Z'));
  await page.goto(origin);
  await button(/Canteen/).waitFor();
  await page.evaluate(async () => {
    const { demoOwnerId, isDemo } = await import('/src/lib/owner.ts');
    if (!isDemo) throw new Error('Requires isolated synthetic data.');
    const { powerSync } = await import('/src/lib/powersync/db.ts');
    await powerSync.writeTransaction(async tx => {
      const date = '2026-12-14T07:00:00Z';
      await tx.execute('INSERT INTO transactions (id,user_id,type,amount_cents,account_id,category_id,note,occurred_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        ['later', demoOwnerId, 'income', 6000, 'upi', 'travel', 'Later credit [refund:cab]', date, date]);
      await tx.execute('INSERT INTO budget_categories (id,budget_id,category_id,modifier) VALUES (?,?,?,?)', ['half', 'monthly', 'food', 0.5]);
    });
  });
  await page.reload();
  await page.getByText('₹8,390', { exact: true }).waitFor();
  await button(/Compare Home/).click();
  await dialog.getByText('₹8,450', { exact: true }).waitFor();
  assert.match(await dialog.innerText(), /₹270 × 50%/);
  assert.match(await dialog.innerText(), /₹135/);
  await back();
  await button('Add expense').click();
  await button('All categories').click();
  await page.getByLabel('Search categories').fill('Gro');
  await button('Grocery').click();
  await page.keyboard.type('42.50');
  await page.getByLabel('Payment account').selectOption('cash');
  await page.getByLabel('Note', { exact: true }).fill('Synthetic fruit');
  const save = button('Save expense · ₹42.50');
  await save.waitFor();
  assert.ok(await save.evaluate(el => el.getBoundingClientRect().bottom <= window.innerHeight));
  await save.click();
  await button(/Synthetic fruit/).waitFor();
  await page.getByRole('link', { name: 'History', exact: true }).click();
  const range = page.getByLabel('Date range', { exact: true });
  for (const key of ['7d', 'month', '3m', '6m', 'all']) {
    await range.selectOption(key);
    await button(/Synthetic fruit/).waitFor();
    assert.equal(await button(/Later credit/).count(), key === 'all' ? 1 : 0);
  }
  await button('Filters').click();
  await page.getByLabel('Calendar month').fill('2026-11');
  await button(/Show results \(0\)/).click();
  await page.getByText('No matching transactions.').waitFor();
  await button('Clear').click();
  await button('Filters').click();
  for (const type of ['Transfer', 'Loan', 'Settlement', 'SMS', 'Shared expense']) {
    await dialog.getByRole('combobox', {name: 'Type', exact: true }).selectOption(type);
    await button(/Show results/).click();
    if (type === 'Settlement') await button(/Friend repayment/).waitFor();
    if (type === 'Loan') await button(/Advance to Asha/).waitFor();
    if (type === 'Shared expense') await button(/Lunch share/).waitFor();
    if (type === 'Transfer' || type === 'SMS') await page.getByText('No matching transactions.').waitFor();
    await button(/^Filters/).click();
  }
  await button('Clear filters').click();
  await back();
  await page.getByRole('searchbox').fill('grocery');
  assert.match(await button(/Synthetic fruit/).innerText(), /Cash/);
  assert.equal(await button(/Canteen/).count(), 0);
  assert.deepEqual(errors, []);
  console.log('Passed full month vs through-today, weighted budget, quick save, category search, period and type filters.');
} finally {
  await browser.close();
  await app.close();
}
