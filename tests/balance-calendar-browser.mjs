import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const fixtureModule = '../../.multiuser-browser-qa/node_modules/playwright-core/index.mjs';
const playwrightModule = process.env.EXPENSE_PLAYWRIGHT_MODULE ?? (existsSync(fixtureModule) ? fixtureModule : undefined);
const { chromium } = await import(playwrightModule ? pathToFileURL(resolve(playwrightModule)) : 'playwright-core');
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const executablePath = process.env.EXPENSE_EDGE_PATH ?? (existsSync(edge) ? edge : undefined);
const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:5173');
assert.match(origin.hostname, /^(127\.0\.0\.1|localhost)$/);
const browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-gpu'] });

const show = (page, text) => page.getByText(text, { exact: true }).first().waitFor();
const assertFits = async page => assert.equal(await page.evaluate(() =>
  document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, 'page fits viewport');

try {
  for (const [name, viewport] of [['desktop', { width: 1440, height: 960 }], ['Android', { width: 390, height: 844 }],
    ['compact Android', { width: 320, height: 640 }]]) {
    const context = await browser.newContext({ viewport, isMobile: name !== 'desktop', hasTouch: name !== 'desktop',
      timezoneId: 'America/Los_Angeles' });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const startupErrors = [];
    page.on('pageerror', error => startupErrors.push(error.message));
    page.on('requestfailed', request => startupErrors.push(new URL(request.url()).pathname + ' ' + request.failure()?.errorText));
    await page.clock.setFixedTime(new Date('2026-12-03T07:00:00Z'));
    await page.addInitScript(() => {
      if (!localStorage.getItem('expense-demo-preferences')) localStorage.setItem('expense-demo-preferences', JSON.stringify({
        state: { entries: { '00000000-0000-4000-8000-000000000001': { masked: true, theme: 'dark', haptics: false,
          lastAccount: '', pinnedCategories: [], favorites: [], retentionDays: 30,
          widgets: ['Account breakdown', 'Secondary budgets'], hiddenWidgets: [] } } }, version: 0,
      }));
      window.balanceSamples = [];
      new MutationObserver(() => {
        const balance = document.querySelector('#total-balance');
        if (balance) window.balanceSamples.push(balance.textContent);
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    await page.goto(origin.href, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    const balance = page.locator('#total-balance');
    try {
      await balance.waitFor({ timeout: 45_000 });
    } catch (error) {
      console.error('Synthetic dashboard startup', { name, startupErrors, screen: (await page.locator('body').innerText()).slice(0, 280) });
      throw error;
    }
    assert.equal(await balance.textContent(), '₹••••••');
    await page.locator('.phase-hero .phase-two .phase-money', { hasText: '₹' }).first().waitFor();
    await page.locator('.phase-budget-amount', { hasText: '₹' }).first().waitFor();
    await page.getByText('Account breakdown', { exact: true }).click();
    await page.locator('.phase-list-line .phase-money', { hasText: '₹' }).first().waitFor();
    await page.locator('.phase-recent').getByText(/₹/).first().waitFor();
    assert.deepEqual([...new Set(await page.evaluate(() => window.balanceSamples))], ['₹••••••']);
    const otherAmounts = await page.locator('.phase-money:not(#total-balance)').allTextContents();
    const eye = page.getByRole('button', { name: 'Show total balance' });
    if (name === 'desktop') await eye.click();
    else await eye.tap();
    assert.match(await balance.textContent(), /^₹[\d,]+\.\d{2}$/);
    assert.deepEqual(await page.locator('.phase-money:not(#total-balance)').allTextContents(), otherAmounts);
    await page.getByRole('button', { name: 'Hide total balance' }).click();
    assert.equal(await balance.textContent(), '₹••••••');
    await eye.click();
    await page.reload();
    await balance.waitFor();
    assert.equal(await balance.textContent(), '₹••••••');
    assert.equal(await page.getByRole('button', { name: /^(show|hide) amounts$/i }).count(), 0);
    await assertFits(page);
    await page.getByRole('link', { name: 'View account balances' }).click();
    await page.getByRole('heading', { name: 'Accounts', exact: true }).waitFor();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Home' }).click();
    await balance.waitFor();

    await page.evaluate(async () => {
      const { demoOwnerId, isDemo } = await import('/src/lib/owner.ts');
      if (!isDemo) throw new Error('Only the isolated demo database may be used for this test.');
      const { powerSync } = await import('/src/lib/powersync/db.ts');
      await powerSync.writeTransaction(async tx => {
        await tx.execute('DELETE FROM transactions WHERE user_id=?', [demoOwnerId]);
        for (const [id, date, amount, type, note] of [
          ['may', '2026-05-01T00:00:00+05:30', 8900, 'expense', 'May archive'],
          ['sep', '2026-09-30T18:29:59.999Z', 7300, 'expense', 'September archive'],
          ['oct', '2026-09-30T18:30:00.000Z', 4700, 'expense', 'October imported [stmt-batch:synthetic]'],
          ['nov', '2026-11-30T18:29:59.999Z', 3100, 'expense', 'November last moment'],
          ['dec', '2026-12-01T00:00:00+05:30', 1700, 'expense', 'December first moment'],
          ['income', '2026-12-03T18:29:59.999Z', 2900, 'income', 'December pay'],
          ['future', '2026-12-04T00:00:00+05:30', 3900, 'income', 'Tomorrow edge'],
        ]) await tx.execute(
          'INSERT INTO transactions (id,user_id,type,amount_cents,account_id,category_id,note,occurred_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
          [id, demoOwnerId, type, amount, 'upi', 'food', note, date, date]);
      });
    });
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Insights' }).click();
    await page.getByRole('button', { name: 'Detailed charts and transactions' }).click();
    const ranges = page.getByRole('group', { name: 'Date range' });
    const types = page.getByRole('group', { name: 'Transaction type' });
    const previous = page.getByRole('button', { name: 'Previous period' });
    const next = page.getByRole('button', { name: 'Next period' });
    const transactions = page.getByRole('button', { name: /^All Transactions/ });
    const charts = page.getByRole('button', { name: 'Charts', exact: true });
    const select = name => ranges.getByRole('button', { name, exact: true }).click();
    await show(page, 'December 2026');
    assert.equal(await ranges.getByRole('button', { name: 'This Month' }).getAttribute('aria-pressed'), 'true');
    assert.equal(await next.isDisabled(), true);
    await show(page, '₹17.00');
    await transactions.click();
    await show(page, 'All Transactions (2)');
    await show(page, 'December first moment');
    await show(page, 'December pay');
    assert.equal(await page.getByText('November last moment', { exact: true }).count(), 0);
    await types.getByRole('button', { name: 'Income' }).click();
    assert.equal(await page.getByText('December first moment', { exact: true }).count(), 0);
    await show(page, 'December pay');
    await types.getByRole('button', { name: 'Expenses' }).click();
    await show(page, 'December first moment');
    assert.equal(await page.getByText('December pay', { exact: true }).count(), 0);
    await previous.click();
    await show(page, 'November 2026');
    await show(page, 'November last moment');
    await charts.click();
    await show(page, 'November 2026');
    await show(page, '₹31.00');
    await next.click();
    await show(page, 'December 2026');
    assert.equal(await next.isDisabled(), true);
    await select('3M');
    await show(page, 'Oct – Dec 2026');
    await show(page, '₹95.00');
    await previous.click();
    await show(page, 'Jul – Sep 2026');
    await show(page, '₹73.00');
    await transactions.click();
    await show(page, 'September archive');
    await next.click();
    await show(page, 'October imported');
    await select('6M');
    await show(page, 'Jul – Dec 2026');
    await previous.click();
    await show(page, 'Jan – Jun 2026');
    await show(page, 'May archive');
    await select('7D');
    await show(page, 'November last moment');
    await previous.click();
    await show(page, 'No transactions found');
    await select('All');
    await show(page, 'All Transactions (6)');
    await show(page, 'May archive');
    assert.equal(await next.count(), 0);
    assert.equal(await page.getByText('Tomorrow edge', { exact: true }).count(), 0);
    await select('This Month');
    await assertFits(page);
    await charts.click();
    await assertFits(page);
    if (name === 'desktop') {
      await page.clock.install({ time: new Date('2026-12-31T18:29:45Z') });
      await page.reload();
      await page.getByRole('button', { name: 'Detailed charts and transactions' }).click();
      await show(page, 'December 2026');
      await page.clock.fastForward(16000);
      await show(page, 'January 2027');
      await show(page, 'All Transactions (0)');
    }
    await context.close();
    console.log(`${name}: balance, range navigation, totals, transaction filters and viewport passed`);
  }
} finally {
  await browser.close();
}
