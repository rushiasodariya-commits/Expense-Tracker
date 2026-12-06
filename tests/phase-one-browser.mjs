import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { checkPhaseTwo } from './phase-two-flow.mjs';
import { checkPhaseThree } from './phase-three-flow.mjs';
import { checkPhaseFour } from './phase-four-flow.mjs';
import { checkFinalAudit } from './final-audit-flow.mjs';
import { checkStatementImport } from './statement-import-flow.mjs';

const targets = await (await fetch('http://127.0.0.1:' + (process.env.EXPENSE_BROWSER_PORT ?? '9227') + '/json/list')).json();
const target = targets.find(item => item.type === 'page');
assert.ok(target, 'A local debugging tab is required.');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
const pending = new Map();
const errors = [];
const remoteRequests = [];
let sequence = 0;
ws.onmessage = event => {
  const msg = JSON.parse(event.data);
  if (msg.id) {
    const deferred = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) deferred?.reject(new Error(msg.error.message));
    else deferred?.resolve(msg.result);
  }
  if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(msg.params.args.map(item => item.value ?? item.description).join(' '));
  if (msg.method === 'Network.requestWillBeSent') {
    const url = new URL(msg.params.request.url);
    if (['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) && url.hostname !== '127.0.0.1') remoteRequests.push(url.hostname);
  }
};
function call(method, params = {}) {
  const id = ++sequence;
  return new Promise((resolve,reject) => {
    pending.set(id,{resolve,reject});
    ws.send(JSON.stringify({id,method,params}));
  });
}
async function js(expression) {
  const response = await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? expression);
  return response.result.value;
}
async function until(expression, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await js(expression).catch(() => false)) return;
    await new Promise(resolve => setTimeout(resolve, 125));
  }
  throw new Error(expression + '\n' + (await js('document.body?.innerText') ?? '') + '\n' + JSON.stringify(errors));
}
const button = name => `[...document.querySelectorAll('button')].find(el => el.getAttribute('aria-label') === ${JSON.stringify(name)} || el.textContent.trim() === ${JSON.stringify(name)})`;
const click = async name => {
  await until('Boolean(' + button(name) + ')');
  await js(button(name) + '.click()');
};
const size = (width, height = 920) => call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 600 });
const save = async (name) => {
  const { data } = await call('Page.captureScreenshot',{format:'png'});
  await mkdir('.phase1-qa', {recursive:true});
  await writeFile('.phase1-qa/' + name + '.png', Buffer.from(data,'base64'));
};
const root = 'http://127.0.0.1:' + (process.env.EXPENSE_TEST_PORT ?? '5177') + '/';
const entryNote = 'QA quick entry ' + Date.now();
async function typeInput(selector, value) {
  await js(`(() => { const input = document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input,${JSON.stringify(value)}); input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
}
async function pickSelect(selector, value) {
  await js(`(() => { const select = document.querySelector(${JSON.stringify(selector)}); select.value = ${JSON.stringify(value)}; select.dispatchEvent(new Event('change',{bubbles:true})); })()`);
}
async function keypress(key, virtual) {
  await call('Input.dispatchKeyEvent',{type:'keyDown',key,code:key,windowsVirtualKeyCode:virtual});
  await call('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:virtual});
}
try {
  await call('Page.enable');
  await call('Runtime.enable');
  await call('Network.enable');
  await size(390);
  if (process.env.EXPENSE_STATEMENTS) {
    await checkStatementImport({ call, js, until, click, button, root, size });
    assert.deepEqual(errors, []);
    assert.deepEqual(remoteRequests, []);
  } else if (process.env.EXPENSE_FINAL_AUDIT) {
    await checkFinalAudit({ call, js, until, click, button, root, size });
    assert.deepEqual(errors, []);
    assert.deepEqual(remoteRequests, []);
  } else if (process.env.EXPENSE_REPORTS) {
    await checkPhaseFour({ call, js, until, click, button, root, size });
    assert.deepEqual(errors, []);
    assert.deepEqual(remoteRequests, []);
  } else if (process.env.EXPENSE_PLANNING) {
    await checkPhaseThree({ call, js, until, click, button, root });
    assert.deepEqual(errors, []);
    assert.deepEqual(remoteRequests, []);
  } else if (process.env.EXPENSE_AUTOMATION) {
    await checkPhaseTwo({ call, js, until, click, button, root, putFile: async (name, data) => {
      await mkdir('.phase2-qa', { recursive: true });
      const path = resolve('.phase2-qa', name);
      await writeFile(path, data);
      return path;
    } });
    assert.deepEqual(errors, []);
    assert.deepEqual(remoteRequests, []);
  } else {
  if (!process.env.EXPENSE_TEST_PORT) {
    await call('Page.navigate',{url: root + 'expense_tracker_codex/expense_tracker_codex/UI_REFERENCE.html'});
    await until("Boolean(document.querySelector('#add'))");
    await js("document.querySelector('#privacy').click()");
    assert.ok(await js("document.body.classList.contains('hidden-value')"));
    await js("document.querySelector('#privacy').click(); document.querySelector('#add').click(); document.querySelector('[data-category=Travel]').click(); for (const key of ['1','2','0']) [...document.querySelectorAll('[data-key]')].find(el => el.dataset.key === key).click()");
    assert.equal(await js("document.querySelector('#amount').textContent"), '₹120');
    assert.ok(await js("document.querySelector('[data-category=Travel]').getAttribute('aria-pressed') === 'true'"));
    await js("document.querySelector('#back').click(); document.querySelector('[data-open=Food]').click()");
    assert.ok(await js("document.querySelector('[data-category=Food]').getAttribute('aria-pressed') === 'true'"));
    console.log('Approved reference interactions passed.');
  }
  await call('Page.navigate',{url:root});
  await until("document.querySelector('.phase-total')?.textContent.includes('₹')");
  const balancePaise = "Math.round(Number((document.querySelector('.phase-total')?.textContent ?? '').replace(/[^0-9.-]/g, '')) * 100)";
  const startingBalance = await js(balancePaise);
  assert.equal(await js("getComputedStyle(document.querySelector('.phase-hero')).backgroundColor"), 'rgb(24, 53, 45)');
  await save('dashboard-390-dark');
  await click('Hide amounts');
  assert.equal(await js("document.querySelector('.phase-total').textContent"), '••••');
  assert.equal(await js("document.querySelector('.phase-progress')"), null);
  await js("document.querySelector('a[href*=analytics]').click()");
  await until("document.body.innerText.includes('Amounts hidden')");
  assert.equal(await js("document.querySelector('.chart-grid')"), null);
  await js("document.querySelector('a[href=\"#/\"]').click()");
  await until("Boolean(document.querySelector('.phase-total'))");
  await click('Show amounts');
  await js("document.querySelector('a[href*=analytics]').click()");
  await click('Detailed charts and transactions');
  await until("Boolean(document.querySelector('.chart-grid svg'))");
  await js("document.querySelector('a[href=\"#/\"]').click()");
  await until("Boolean(document.querySelector('.phase-total'))");
  await click('Travel');
  await until("document.querySelector('.phase-entry button[aria-pressed=true]').textContent.trim() === 'Travel'");
  await click('Discard draft');
  await click('Add expense');
  await until("Boolean(document.querySelector('.phase-entry'))");
  await keypress('1', 49);
  await click('2');
  await click('0');
  await until("document.querySelector('output')?.textContent === '₹120'");
  await save('quick-entry-390-dark');
  await click('Back');
  await click('Add expense');
  await until("document.querySelector('output')?.textContent === '₹120'");
  await click('Decimal point');
  await click('4');
  await click('Backspace');
  await click('5');
  assert.equal(await js("document.querySelector('output')?.textContent"), '₹120.5');
  await click('Advanced');
  await until("document.querySelector('[role=dialog]')?.innerText.includes('Expense')");
  await until("[...document.querySelectorAll('input')].some(e => e.value === '120.5')");
  await js("document.querySelector('[role=dialog] button[aria-label=Close]')?.click()");
  if (await js("Boolean(document.querySelector('[role=dialog]'))")) {
    await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  }
  await until("!document.querySelector('[role=dialog]')");
  await click('Add expense');
  await until("document.querySelector('output')?.textContent === '₹120.5'");
  await typeInput('[aria-label=Note]', entryNote);
  await click('Save expense · ₹120.50');
  await until("document.querySelector('.phase-toast')?.innerText.includes('Expense saved')");
  await until(`document.body.innerText.includes(${JSON.stringify(entryNote)})`);
  await click('Undo');
  await until("document.querySelector('.phase-toast')?.innerText.includes('Action undone')");
  await until(`!document.querySelector('.phase-recent').innerText.includes(${JSON.stringify(entryNote)})`);
  await click('Dismiss message');
  await js("document.querySelector('a[href*=history]').click()");
  await until("document.body.innerText.includes('Canteen')");
  await click('Trash');
  await until(`document.body.innerText.includes(${JSON.stringify(entryNote)})`);
  await click('Restore');
  await until("document.body.innerText.includes('Transaction restored')");
  await click('Transactions');
  await until(`document.body.innerText.includes(${JSON.stringify(entryNote)})`);
  if (process.env.EXPENSE_TEST_PORT) {
    await js("document.querySelector('a[href=\"#/\"]').click()");
    const restoredBalance = startingBalance - 12050;
    await until(balancePaise + ' === ' + restoredBalance);
    await js("document.querySelector('a[href*=payable]').click()");
    await until("document.body.innerText.includes('A friend paid my share')");
    await click('A friend paid my share');
    await typeInput('form input[required][maxlength="80"]', 'QA friend');
    await pickSelect('form select', 'food');
    await typeInput('form input[inputmode="decimal"]', '100');
    await click('Confirm');
    await until("document.body.innerText.includes('Shared expense recorded')");
    await js("document.querySelector('a[href=\"#/\"]').click()");
    await until(balancePaise + ' === ' + restoredBalance);
    await js("document.querySelector('a[href*=payable]').click()");
    await click('Repay a friend');
    const oweId = await js("[...document.querySelectorAll('form select option')].find(el => el.textContent.includes('QA friend')).value");
    await pickSelect('form select:first-of-type', oweId);
    await pickSelect('form label:nth-child(2) select', 'upi');
    await typeInput('form input[inputmode="decimal"]', '100');
    await click('Confirm');
    await until("document.body.innerText.includes('Repayment recorded')");
    await until("!document.body.innerText.includes('QA friend')");
    console.log('Friend-paid share and repayment passed.');
  }
  await js("location.hash='/accounts?panel=data'");
  await until("document.body.innerText.includes('Backup and restore')");
  if (process.env.EXPENSE_TEST_PORT) {
    const downloads = resolve('.phase1-qa', 'downloads-' + Date.now());
    await mkdir(downloads, { recursive:true });
    await call('Browser.setDownloadBehavior', {behavior:'allow',downloadPath:downloads});
    await typeInput('input[placeholder="At least 12 characters for export"]', 'mock backup password');
    await click('Download encrypted backup');
    await until("document.body.innerText.includes('Encrypted backup download started')");
    let file;
    for (let i=0; !file && i<50; i++) {
      file = (await readdir(downloads)).find(name => name.endsWith('.encrypted.json'));
      if (!file) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(file, 'Encrypted demo backup download');
    const encrypted = JSON.parse(await readFile(resolve(downloads, file), 'utf8'));
    assert.equal(encrypted.format, 'expense-tracker-encrypted-v1');
    assert.equal(JSON.stringify(encrypted).includes(entryNote), false);
    await call('DOM.enable');
    const {root:doc} = await call('DOM.getDocument');
    const {nodeId} = await call('DOM.querySelector',{nodeId:doc.nodeId,selector:'input[type=file]'});
    await call('DOM.setFileInputFiles',{nodeId,files:[resolve(downloads,file)]});
    await click('Preview restore');
    await until("document.body.innerText.includes('Merge preview')");
    assert.equal(await js(button('Confirm merge') + '.disabled'),true);
    await click('Download recovery backup');
    await until("document.body.innerText.includes('Recovery backup download started')");
    await js("[...document.querySelectorAll('label')].find(l => l.textContent.includes('I saved the encrypted')).querySelector('input').click()");
    await click('Confirm merge');
    await until("document.body.innerText.includes('Restore merged successfully')");
    console.log('Production encrypted export and restore preview/merge passed.');
  }
  await js("location.hash='/accounts?panel=preferences'");
  await until("Boolean([...document.querySelectorAll('label')].find(l => l.textContent.startsWith('Theme')))");
  await js("(() => { const input = [...document.querySelectorAll('label')].find(l=>l.textContent.startsWith('Theme')).querySelector('select'); input.value='light'; input.dispatchEvent(new Event('change',{bubbles:true})); })()");
  await until("document.documentElement.dataset.theme === 'light'");
  await js("document.querySelector('a[href=\"#/\"]').click()");
  await until("Boolean(document.querySelector('.phase-total'))");
  await save('dashboard-390-light');
  for (const width of [320,390,430,768,1440]) {
    await size(width);
    assert.ok(await js('document.documentElement.scrollWidth <= window.innerWidth'), 'Home overflow at ' + width);
    await click('Add expense');
    await until("Boolean(document.querySelector('.phase-entry'))");
    assert.ok(await js("document.querySelector('.phase-entry').scrollWidth <= window.innerWidth"), 'Quick Entry overflow at ' + width);
    await click('Back');
  }
  await size(390);
  if (process.env.EXPENSE_TEST_PORT) {
    await until("Boolean(navigator.serviceWorker.controller)",30000);
    await call('Network.enable');
    await call('Network.emulateNetworkConditions', {offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
    await call('Page.reload');
    await until("Boolean(document.querySelector('.phase-total'))");
    await click('Add expense');
    await until("Boolean(document.querySelector('.phase-entry'))");
    await click('9');
    await until("Boolean(" + button('Save expense · ₹9') + ") && !" + button('Save expense · ₹9') + ".disabled");
    await click('Save expense · ₹9');
    await until("document.querySelector('.phase-toast')?.innerText.includes('Expense saved')");
    await call('Network.emulateNetworkConditions', {offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
    console.log('Production PWA offline reload and save passed.');
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(remoteRequests, []);
  console.log('Browser smoke passed at 320, 390, 430, 768 and 1440 px.');
  }
} finally {
  await call('Network.emulateNetworkConditions', {offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1}).catch(() => {});
  ws.close();
}
