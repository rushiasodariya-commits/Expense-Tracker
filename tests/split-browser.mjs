import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const executablePath = process.env.EXPENSE_EDGE_PATH ?? (existsSync(edge) ? edge : undefined);
const app = await createServer({ mode: 'demo', server: { host: '127.0.0.1', port: 0, watch: null } });
await app.listen();
const origin = 'http://127.0.0.1:' + app.httpServer.address().port;
let browser;
try {
  browser = await chromium.launch({ executablePath, headless: true });
  for (const viewport of [{ width: 390, height: 844 }, { width: 1360, height: 900 }]) {
    const context = await browser.newContext({ viewport, isMobile: viewport.width < 500, hasTouch: viewport.width < 500 });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/#/friends');
    await page.getByRole('heading', { name: 'Friends', exact: true }).waitFor();
    await page.getByText('Manage friends and historical links', { exact: true }).click();
    const name = page.getByLabel('Name', { exact: true });
    for (const friend of ['Split Alex', 'Split Sam', 'split alex']) {
      await name.fill(friend);
      await page.getByRole('button', { name: 'Add friend', exact: true }).click();
      await name.waitFor();
      await page.waitForFunction(() => document.querySelector('.friends-page input[maxlength="80"]')?.value === '');
    }
    assert.equal(await page.getByRole('button', { name: /Split Alex/ }).count(), 1);

    await page.getByRole('button', { name: 'New shared expense' }).click();
    let sheet = page.getByRole('dialog');
    await sheet.locator('input[type=number]').first().fill('1200');
    await sheet.locator('#tx-note').fill('Synthetic Dinner');
    await sheet.getByRole('button', { name: /^Category / }).click();
    const category = page.getByRole('dialog', { name: 'Choose category' });
    await category.getByLabel('Search categories').fill('food');
    await category.getByRole('button', { name: 'Food' }).click();
    await sheet.getByRole('button', { name: 'Category Food' }).waitFor();
    await sheet.getByRole('button', { name: 'Choose friends' }).click();
    await page.getByRole('dialog', { name: 'Choose friends' }).getByRole('checkbox', { name: 'Split Alex' }).check();
    const picker = page.getByRole('dialog', { name: 'Choose friends' });
    await picker.getByLabel('Search friends').fill('sam');
    await picker.getByRole('checkbox', { name: 'Split Sam' }).check();
    await picker.getByRole('button', { name: /Done · 2 selected/ }).click();
    await sheet.getByText('My personal expense', { exact: true }).waitFor();
    assert.match(await sheet.locator('.split-summary').innerText(), /800/);
    await sheet.getByRole('button', { name: 'Save Split Expense' }).click();
    await sheet.waitFor({ state: 'hidden' });

    await page.getByRole('button', { name: 'New shared expense' }).click();
    sheet = page.getByRole('dialog');
    await sheet.locator('input[type=number]').first().fill('600');
    await sheet.locator('#tx-note').fill('Synthetic Snacks');
    await sheet.getByRole('button', { name: 'Choose friends' }).click();
    await page.getByRole('dialog', { name: 'Choose friends' }).getByRole('checkbox', { name: 'Split Alex' }).check();
    await picker.getByRole('button', { name: /Done · 1 selected/ }).click();
    await sheet.getByLabel('Originally paid by').selectOption({ label: 'Split Alex' });
    assert.match(await sheet.locator('.split-summary').innerText(), /300/);
    await sheet.getByLabel('Split method').selectOption('exact');
    await sheet.getByLabel('My share').fill('275.50');
    await sheet.getByText('Shares must add up to the full bill.').waitFor();
    await sheet.getByLabel('Split Alex', { exact: true }).fill('324.50');
    assert.match(await sheet.locator('.split-summary').innerText(), /Money to pay\s+₹275\.50/);
    await sheet.getByRole('button', { name: 'Save Split Expense' }).click();
    await sheet.waitFor({ state: 'hidden' });

    await page.getByRole('button', { name: /Split Alex/ }).click();
    let details = page.getByRole('dialog');
    await details.getByRole('button', { name: 'Receive repayment', exact: true }).click();
    await details.getByLabel(/Synthetic Dinner/).fill('250');
    await details.getByLabel('Payment account').selectOption({ label: 'Bank' });
    await details.getByRole('button', { name: 'Confirm repayment' }).click();
    await details.getByRole('button', { name: 'Make a repayment', exact: true }).click();
    await details.getByRole('button', { name: 'Fill full amount' }).click();
    assert.equal(await details.getByLabel(/Synthetic Snacks/).inputValue(), '275.50');
    await details.getByLabel('Payment account').selectOption({ label: 'Bank' });
    await details.getByRole('button', { name: 'Confirm repayment' }).click();
    await details.getByRole('button', { name: /Synthetic Snacks.*Settled/ }).waitFor();
    await details.getByRole('button', { name: /Synthetic Dinner/ }).click();
    details = page.getByRole('dialog');
    await details.getByRole('heading', { name: 'Participants', exact: true }).waitFor();
    assert.match(await details.innerText(), /150 to receive/);
    await details.getByRole('button', { name: 'Edit', exact: true }).click();
    sheet = page.getByRole('dialog');
    await sheet.getByRole('heading', { name: 'Edit Transaction', exact: true }).waitFor();
    await sheet.getByText('My personal expense', { exact: true }).waitFor();
    await sheet.locator('#tx-note').fill('Synthetic Edited Dinner');
    await sheet.getByRole('button', { name: 'Save Changes' }).click();
    await sheet.waitFor({ state: 'hidden' });

    await page.goto(origin + '/#/history');
    await page.getByRole('button', { name: 'Split', exact: true }).click();
    await page.getByRole('button', { name: /Synthetic Edited Dinner/ }).waitFor()
      .catch(async error => { throw new Error(await page.locator('main').innerText(), { cause: error }); });
    assert.equal(await page.getByRole('button', { name: /Synthetic Edited Dinner/ }).count(), 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log('Passed mobile and desktop category and friend selection, equal and custom splits, duplicate prevention, repayments in both directions, editing and consolidated history.');
} finally {
  await browser?.close();
  await app.close();
}
