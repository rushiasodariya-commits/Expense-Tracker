import assert from 'node:assert/strict';

export async function checkStatementSync({ page, context, origin, accountName, owner, captured, unexpected, errors, setOffline, setEnforced }) {
  setEnforced(true);
  const signIn = page.getByRole('button', { name: 'Continue with Google' });
  await page.goto(origin);
  await signIn.click();
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  const navigation = page.getByRole('navigation', { name: 'Main navigation' });
  await navigation.getByRole('link', { name: 'Accounts' }).click();
  await page.getByRole('button', { name: 'Sign Out' }).waitFor();
  await page.getByText('Synced', { exact: true }).waitFor();
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  setOffline(true);
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Link your first account' }).click();
  const manager = page.getByRole('dialog', { name: 'Accounts' });
  await manager.getByPlaceholder(/Account name/).fill(accountName);
  await manager.getByRole('button', { name: 'Add Account' }).click();
  await manager.getByText('Account added.').waitFor();
  await manager.getByRole('button', { name: 'Close accounts' }).click();
  await page.goto(origin + '/#/statements');
  const input = page.locator('.statement-file input');
  const data = Buffer.from(["Date,Description,Debit,Reference","2024-01-02,Offline Synthetic Posting,47.15,SYNC999111",""].join(String.fromCharCode(10)));
  await input.setInputFiles({ name: 'offline-synthetic.csv', mimeType: 'text/csv', buffer: data });
  await page.getByText('1 valid transaction found.').waitFor();
  const currencyCheck = page.getByText('I verified that this account tracks amounts in INR.');
  if (await currencyCheck.isVisible()) await currencyCheck.click();
  const accountSelect = page.locator('label').filter({ hasText: 'Choose account' }).locator('select').first();
  await accountSelect.selectOption({ label: accountName });
  await page.getByRole('button', { name: 'Review transactions' }).click();
  await page.getByRole('button', { name: 'Import 1 transaction' }).click();
  await page.getByText(/Imported 1 transaction./).waitFor();
  await page.getByRole('button', { name: /Inbox/ }).click();
  const row = page.locator('.statement-row').filter({ hasText: 'Offline Synthetic Posting' });
  await row.locator('.statement-row-title').click();
  await row.getByLabel('Treatment').selectOption('investment');
  await row.getByRole('button', { name: 'Save transaction review' }).click();
  await page.getByText(/Transaction review saved|Saved transaction review/).first().waitFor();
  assert.equal(captured.length, 0);
  await page.reload();
  await page.getByText('Your transaction inbox is clear.').waitFor();
  setOffline(false);
  await context.setOffline(false);
  for (let i = 0; i < 100 && captured.flat().filter(change => change.table === 'transactions').length < 2; i++) {
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  const ledger = captured.flat().filter(change => change.table === 'transactions');
  assert.deepEqual(ledger.map(change => change.op), ['PUT', 'PATCH']);
  assert.equal(ledger[0].data.user_id, owner);
  assert.equal(ledger[0].data.amount_cents, 4715);
  assert.ok(ledger[0].data.note.includes('[stmt-kind:unresolved]'));
  assert.equal(ledger[1].statement_previous_note, ledger[0].data.note);
  assert.ok(ledger[1].data.note.includes('[stmt-kind:investment]'));
  assert.ok(!/SYNC999111|offline-synthetic.csv/.test(JSON.stringify(ledger)));
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  console.log('Offline statement import and reclassification replayed as guarded PowerSync uploads. No original file or raw reference was uploaded.');
}
