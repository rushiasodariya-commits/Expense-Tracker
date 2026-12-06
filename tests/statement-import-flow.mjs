import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as xlsx from 'xlsx';

function fixturePdf() {
  const text = (value, x, y) => `BT /F1 12 Tf 1 0 0 1 ${x} ${y} Tm (${value}) Tj ET\n`;
  const content = [
    text('Date', 30, 680), text('Description', 160, 680), text('Debit', 370, 680), text('Credit', 460, 680),
    text('2020-03-12', 30, 650), text('Synthetic PDF transit', 160, 650), text('27.15', 370, 650),
  ].join('');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const start = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

export async function checkStatementImport({ call, js, until, click, button, root, size }) {
  const visible = value => until('document.body?.innerText.includes(' + JSON.stringify(value) + ')');
  const ready = label => until('Boolean(' + button(label) + ' && !' + button(label) + '.disabled)');
  const row = name => `[...document.querySelectorAll('.statement-row')].find(element => element.querySelector('strong')?.textContent.toLowerCase().includes(${JSON.stringify(name.toLowerCase())}))`;
  const navigate = async (hash, heading) => {
    await js('location.hash = ' + JSON.stringify(hash));
    await visible(heading);
  };
  const choice = async (name, value, scope = 'document') => {
    const selector = `[...(${scope}).querySelectorAll('label')].find(element => element.firstChild?.textContent.trim() === ${JSON.stringify(name)})?.querySelector('select')`;
    await until(`Boolean(${selector})`);
    await js(`(() => { const select = ${selector}; select.value = ${JSON.stringify(value)}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  };
  const upload = async (bytes, filename = 'synthetic-statement.csv') => js(`(() => {
    const input = document.querySelector('.statement-file input');
    const transfer = new DataTransfer();
    const content = Uint8Array.from(atob(${JSON.stringify(Buffer.from(bytes).toString('base64'))}), character => character.charCodeAt(0));
    transfer.items.add(new File([content], ${JSON.stringify(filename)}));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const open = async name => {
    await until(`Boolean(${row(name)})`);
    await js(`(${row(name)}).querySelector('button').click()`);
  };
  const preview = async (csv, rows) => {
    if (await js(`Boolean(${button('Edit mapping')})`)) await click('Edit mapping');
    await until("Boolean(document.querySelector('.statement-file input'))");
    await upload(csv);
    await visible(`${rows} valid ${rows === 1 ? 'transaction' : 'transactions'} found.`);
    await choice('Account', 'upi');
    await ready('Review transactions');
    await click('Review transactions');
    await visible('Accounting preview');
  };
  const statement = await readFile(new URL('./fixtures/synthetic-statement.csv', import.meta.url));

  await call('Page.navigate', { url: root + '#/statements' });
  await visible('Choose a bank statement');
  await upload('Not a financial statement', 'synthetic-fixture.txt');
  await visible('Choose a CSV, XLS, XLSX or text-based PDF statement.');
  const book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([
    ['Date', 'Narration', 'Debit'], ['2020-03-12', 'Synthetic workbook transit', 27.15],
  ]), 'Synthetic');
  for (const extension of ['xls', 'xlsx']) {
    await upload(xlsx.write(book, { type: 'buffer', bookType: extension }), 'synthetic-statement.' + (extension === 'xls' ? 'xlsx' : 'xls'));
    await visible('1 valid transaction found.');
  }
  await upload(fixturePdf(), 'synthetic-statement.pdf');
  await visible('1 valid transaction found.');
  await upload('BookedWhen,CustomLine,Movement,CustomTotal\n04/05/2020,Generic Fixture,D,43.25\n2098-05-06,Future Fixture,C,50.00\n');
  await choice('Transaction date', '0');
  await choice('Date order', 'DMY');
  await choice('Description', '1');
  await choice('Debit or credit indicator', '2');
  await choice('Combined amount', '3');
  await choice('Account', 'upi');
  await click('Validate columns');
  await visible('1 valid transaction found.');
  await visible('The transaction date is after today.');
  assert.equal(await js(button('Review transactions') + '.disabled'), true);
  await js("[...document.querySelectorAll('.statement-page label')].find(element => element.textContent.includes('I reviewed the validation findings')).querySelector('input').click()");
  await click('Review transactions');
  await visible('Accounting preview');
  assert.match(await js(row('generic fixture') + '.textContent'), /2020-05-04/);
  await preview(statement, 5);
  assert.ok(await js("document.documentElement.scrollWidth <= innerWidth"));
  await size(1440);
  await until("getComputedStyle(document.querySelector('.statement-accounting')).position === 'sticky'");
  assert.ok(await js("document.documentElement.scrollWidth <= innerWidth"));
  await size(390);
  await open('bookmyshow');
  await choice('Treatment', 'expense', row('bookmyshow'));
  await choice('Category', 'fun', row('bookmyshow'));
  await open('fixed deposit');
  await choice('Treatment', 'investment', row('fixed deposit'));
  await open('riya');
  await choice('Treatment', 'reimbursement', row('riya'));
  const matches = `[...(${row('riya')}).querySelectorAll('button.statement-link-option')]`;
  await until(`${matches}.length > 0`);
  assert.match(await js(`${matches}[0].textContent`), /1,454\.70/);
  await js(`${matches}[0].click()`);
  await until("[...document.querySelectorAll('.statement-metrics dt')].find(element => element.textContent === 'Net expenses')?.nextElementSibling.textContent === '₹969.80'");
  await ready('Import 5 transactions');
  await click('Import 5 transactions');
  await visible('Imported 5 transactions.');
  await visible('Statement inbox (2)');

  await click('Import');
  await preview(statement, 5);
  await visible('5 exact matches');
  assert.equal(await js(button('Import 0 transactions') + '.disabled'), true);

  await navigate('/statements?view=inbox', 'Fixture Botanical Corner');
  await click('Recurring merchants (2)');
  await until("document.querySelector('.statement-merchant-group')?.innerText.includes('2 debits')");
  await click('Choose category and review rows');
  await choice('Expense category', 'food');
  await click('Apply to matching debits');
  await visible('Prepared 2 expense reviews.');
  await click('Confirm staged expense reviews');
  await visible('Saved 2 expense reviews.');
  await visible('Your statement inbox is clear.');

  await click('Import');
  await preview(await readFile(new URL('./fixtures/synthetic-review-refinement.csv', import.meta.url)), 4);
  await open('bookmyshow');
  await choice('Treatment', 'expense', row('bookmyshow'));
  await open('dinner');
  await choice('Treatment', 'expense', row('dinner'));
  const quickLink = name => `[...(${row(name)}).querySelectorAll('.statement-link-option')].find(button => button.textContent.includes('Confirm link'))`;
  await open('sia');
  await until(`Boolean(${quickLink('sia')})`);
  await js(quickLink('sia') + '.click()');
  await open('kai');
  await choice('Treatment', 'reimbursement', row('kai'));
  const netIs = value => `[...document.querySelectorAll('.statement-metrics dt')].find(element => element.textContent === 'Net expenses')?.nextElementSibling.textContent === ${JSON.stringify(value)}`;
  await until(netIs('₹1,967.19'));
  assert.equal(await js(button('Import 4 transactions') + '.disabled'), true);
  const approximate = `[...(${row('kai')}).querySelectorAll('.statement-link-option')].find(button => button.textContent.includes('1/3 split'))`;
  await until(`Boolean(${approximate})`);
  await js(approximate + '.click()');
  await until(netIs('₹1,486.52'));

  await click('Import');
  await preview('Date,Description,Debit,Reference\n19/01/2020,Fixture Undo Test,47.15,QA202001006\n', 1);
  await click('Import 1 transaction');
  await visible('Imported 1 transaction.');
  await click('Import history');
  await visible('1 transaction · 2020-01-19');
  await click('Undo this import');
  await click('Confirm undo');
  await visible('Import undone. 1 transaction removed from the ledger.');
  await click('Import');
  await preview('Date,Description,Debit,Reference\n19/01/2020,Fixture Undo Test,47.15,QA202001006\n', 1);
  await visible('1 exact match');

  await until('Boolean(navigator.serviceWorker.controller)', 30000);
  await call('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  try {
    for (const width of [360, 430]) {
      await size(width);
      await navigate('/statements?view=history', 'Statement import history');
      await call('Page.reload');
      await visible('5 transactions · 2020-01-15 through 2020-02-18');
      const dimensions = await js(`(() => {
        const page = document.querySelector('.statement-page');
        const nav = document.querySelector('.phase-nav');
        return [page.scrollWidth, innerWidth, nav.getBoundingClientRect().bottom, innerHeight];
      })()`);
      assert.ok(dimensions[0] <= dimensions[1] + 1, 'Statement workspace should fit the viewport.');
      assert.ok(dimensions[2] <= dimensions[3] + 1, 'Bottom navigation should fit the viewport.');
    }
    await click('Import');
    await preview('Date,Description,Debit,Reference\n2020-02-22,Offline Fixture Stationery,26.35,QA202001007\n', 1);
    await click('Import 1 transaction');
    await visible('Imported 1 transaction.');
    await visible('Offline Fixture Stationery');
    await call('Page.reload');
    await visible('Offline Fixture Stationery');
  } finally {
    await call('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  }
  console.log('CSV, XLS, XLSX and PDF opening, generic mapping and validation, cross-month reimbursement, investment accounting, duplicate protection, bulk inbox, undo and offline creation and deep links worked at 360px and 430px.');

  await size(360);
  await navigate('/accounts?panel=preferences', 'Personalization');
  await click('Currency and accent');
  await visible('Validate Local Schema');
  await click('Validate Local Schema');
  await visible('Local database integrity check passed.');
  assert.ok(await js("document.querySelector('.settings-manager [aria-label=Close]').getBoundingClientRect().height >= 44"));
  await click('Close');
  await click('Manage categories');
  await until("Boolean(document.querySelector('.settings-manager-icons button'))");
  assert.ok(await js("[...document.querySelectorAll('.settings-manager-icons button')].every(button => button.ariaLabel && button.getBoundingClientRect().width >= 44 && button.getBoundingClientRect().height >= 44)"));
  await click('Close categories');
  await click('Add expense');
  await visible('Quick expense');
  await click('1');
  await click('2');
  assert.equal(await js('document.querySelector(".quick-entry-form output").textContent'), '₹12');
  await click('Advanced');
  await visible('New Transaction');
  assert.equal(await js('Number(document.querySelector("#tx-amount").value)'), 12);
  assert.ok(await js("document.querySelector('.expense-advanced-sheet [aria-label=Close]').getBoundingClientRect().height >= 44"));
  await click('Close');
  await navigate('/history', 'Canteen');
  const canteen = "[...document.querySelectorAll('.phase-tx')].find(element => element.textContent.includes('Canteen'))";
  await js(canteen + '.click()');
  await click('Edit');
  await visible('Edit Transaction');
  await until("document.querySelector('#tx-note')?.value === 'Canteen'");
  assert.equal(await js("document.querySelector('input[name=category_id]:checked')?.value"), 'food');
  await click('Close');

  await size(320, 640);
  await click('Add expense');
  await until("Boolean(document.querySelector('.quick-entry-form'))");
  assert.ok(await js("document.querySelector('.quick-entry-actions button').getBoundingClientRect().bottom <= innerHeight"));
  await click('Discard draft');
  console.log('Settings validation, accessible category controls, clean saved notes and Quick Entry → Advanced handoff passed at 360px, with Save visible at 320×640.');

  await navigate('/statements', 'Choose a bank statement');
  const fullName = 'Synthetic Floral Market ' + 'Long Merchant Name '.repeat(13) + 'Ltd...';
  const csvWithName = rows => ['Date,Description,Debit', ...rows.map(([day, address, amount]) => day + ',UPI/' + fullName + '/' + address + ',' + amount)].join('\n');
  await preview(csvWithName([['2020-02-24', 'branch-a@okaxis', '65.50']]), 1);
  await until(`(${row('synthetic floral market')})?.querySelector('strong')?.textContent === ${JSON.stringify(fullName)}`);
  await open('synthetic floral market');
  await js("[...document.querySelectorAll('summary')].find(el => el.textContent === 'Edit display name').click()");
  await js(`(() => {
    const input = document.querySelector('.statement-name-input');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'Synthetic Floral Market owner alias');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('.statement-name-input').closest('details').querySelector('input[type=checkbox]').click();
  })()`);
  await click('Save display name');
  await visible('Display name saved for matching payments on this device.');
  await preview(csvWithName([['2020-02-25', 'branch-a@okaxis', '66.50'], ['2020-02-26', 'branch-b@okaxis', '67.50']]), 2);
  const displayed = await js("[...document.querySelectorAll('.statement-row-title strong')].map(el => el.textContent)");
  assert.deepEqual(displayed, ['Synthetic Floral Market owner alias', fullName]);
  assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'));
  console.log('Long name wrapping and payment-address-scoped display name recall passed at 320 px.');
}
