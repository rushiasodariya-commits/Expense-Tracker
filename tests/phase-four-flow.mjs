import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export async function checkPhaseFour({ call, js, until, click, button, root, size }) {
  const visible = text => until('document.body?.innerText.includes(' + JSON.stringify(text) + ')');
  const navigate = async (path, text) => { await js('location.hash=' + JSON.stringify(path)); await visible(text); };
  const field = async (title, value, explicit = false) => {
    const selection = explicit ? `document.querySelector(${JSON.stringify(title)})` : `[...document.querySelectorAll('label')].find(el => el.firstChild?.textContent.trim() === ${JSON.stringify(title)})?.querySelector('input,select,textarea')`;
    await until('Boolean(' + selection + ')');
    await js(`(() => {
      const input = ${selection};
      const select = input.tagName === 'SELECT';
      const ctor = select ? HTMLSelectElement : input.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
      Object.getOwnPropertyDescriptor(ctor.prototype, 'value').set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event(select ? 'change' : 'input', { bubbles: true }));
    })()`);
  };
  const enabled = name => until('Boolean(' + button(name) + ' && !' + button(name) + '.disabled)');
  const submit = async name => { await enabled(name); await click(name); };
  const screenshot = async (name) => {
    const { data } = await call('Page.captureScreenshot', {format: 'png'});
    await mkdir('.phase4-qa', { recursive: true });
    await writeFile('.phase4-qa/' + name + '.png', Buffer.from(data, 'base64'));
  };
  await call('Page.navigate', { url: root });
  await visible('Expense Tracker');
  assert.equal(await js("document.querySelector('.phase-dashboard-footer [aria-label=\"Monthly insights\"]')"), null);
  const day = await js("new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Asia/Kolkata'}).format(new Date())");
  assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
  const prior = new Date(day.slice(0,7) + '-01T00:00:00Z');
  prior.setUTCMonth(prior.getUTCMonth() - 1);
  await navigate('/automation', 'Payment import');
  const importExpense = async (date, amount, reference, merchant) => {
    await field('Bank or UPI message', `A/c XX1234 debited by Rs.${amount} to ${merchant} on ${date} at 9:05 AM via UPI. UTR ${reference}`);
    await click('Preview message');
    await visible('Review payment');
    await field('Amount', amount);
    await field('Type', 'expense');
    await field('Date', date);
    await field('Time (Kolkata)', '09:05');
    await field('Account', 'upi');
    await field('Category', 'college');
    await field('Merchant or payee', merchant);
    await submit('Confirm payment');
    await visible('Payment saved locally.');
  };
  await importExpense(prior.toISOString().slice(0, 10), '30.00', '476543210020', 'Synthetic Stationers');
  await importExpense(day, '45.50', '476543210019', 'Synthetic Bookshop');
  await navigate('/subscriptions', 'Projected recurring bills');
  await click('Add subscription');
  await field('Name', 'Synthetic journal');
  await field('Amount', '90');
  await field('Payment account', 'upi');
  await submit('Save subscription');
  await visible('Subscription saved locally.');
  await navigate('/analytics', 'Monthly report');
  await visible('Spending heatmap');
  await visible('Synthetic Bookshop');
  await visible('Recorded payment methods');
  await visible('Weekdays and weekends');
  await visible('Recurring cost estimate');
  await visible('Synthetic journal');
  await visible('Shopping spending increased by');
  await visible('51.7%');
  await screenshot('reports-390-dark');
  for (const width of [320, 390, 430, 768, 1440]) {
    await size(width);
    await until('Math.abs(window.innerWidth-' + width + ')<=1');
    assert.equal(await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1'), true, `Reports overflow at ${width}px`);
  }
  await size(390);
  await click('Cash flow');
  await visible('Account cash movement');
  assert.equal(await js("document.body.innerText.includes('Spending heatmap')"), false);
  await click('Personal spending');
  await field('Report period', 'year');
  await visible('Annual report');
  await until("Boolean(document.querySelector('.report-month-list li'))");
  const downloads = resolve('.phase4-qa', 'downloads-' + Date.now());
  await mkdir(downloads, { recursive: true });
  await call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await click('Export report CSV');
  await visible('CSV download started.');
  let exportFile;
  for (let attempt = 0; attempt < 25 && !exportFile; attempt++) {
    exportFile = (await readdir(downloads)).find(value => value.endsWith('.csv'));
    if (!exportFile) await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(exportFile);
  const csv = await readFile(resolve(downloads, exportFile), 'utf8');
  assert.match(csv, /"Merchant","Synthetic Bookshop","Net spending","45\.5"/);
  assert.match(csv, /"Calendar days"/);
  await field('Report period', 'custom');
  await field('From date', day);
  await field('Through date', day);
  await visible(day + ' through ' + day);
  await until('Boolean(document.querySelector(\'.report-heatmap button[aria-pressed="true"]\'))');
  await js("[...document.querySelectorAll('a')].find(el=>el.textContent === 'Open day in History').click()");
  await visible('Showing transactions for ' + day);
  await visible('Synthetic Bookshop');
  await navigate('/analytics', 'Monthly report');
  await click('Detailed charts and transactions');
  await visible('Daily Trend');
  await navigate('/accounts', 'Home widgets');
  await click('Show Monthly insights');
  await click('Show Upcoming subscriptions');
  await click('Move Upcoming subscriptions earlier');
  await field('Category to color', 'food');
  await field('Category color', '#529fef');
  await visible('Restore default color');
  await field('Theme', 'light');
  await navigate('/', 'Upcoming subscriptions');
  await visible('Monthly insights');
  assert.deepEqual(await js("[...document.querySelectorAll('.phase-dashboard-footer section h2')].map(el=>el.textContent)"), ['Upcoming subscriptions','Monthly insights']);
  await until("Boolean(document.querySelector('.phase-home svg[style*=\"82, 159, 239\"]'))");
  await navigate('/accounts?panel=accounts', 'Accounts');
  await click('Edit Bank');
  await field('[role=dialog] input[aria-label="Account name"]', 'Synthetic bank', true);
  await submit('Save Changes');
  await visible('Account updated.');
  await visible('Synthetic bank');
  await click('Close accounts');
  await navigate('/analytics', 'Spending heatmap');
  await screenshot('reports-390-light');
  await until('Boolean(navigator.serviceWorker?.controller)');
  await call('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  try {
    await call('Page.reload');
    await visible('Synthetic Bookshop');
    await field('Report period', 'year');
    await visible('Annual report');
    await visible('Monthly income and spending');
  } finally {
    await call('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  }
  await navigate('/', 'Expense Tracker');
  await click('Hide amounts');
  await navigate('/analytics', 'Amounts hidden');
  assert.equal(await js("Boolean(document.querySelector('.report-heatmap'))"), false);
  assert.equal(await js("document.body.innerText.includes('Export report CSV')"), false);
  console.log('Phase 4 reports, CSV, heatmap, widget order, category colors, account edit, privacy and offline reload passed.');
}
