import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkStatementSync } from './statement-sync-flow.mjs';

const { chromium } = await import(process.env.EXPENSE_PLAYWRIGHT_MODULE
  ? new URL(process.env.EXPENSE_PLAYWRIGHT_MODULE, import.meta.url) : 'playwright-core');
const statementTest = process.argv.includes('--statements');
const upgradeTest = process.argv.includes('--upgrade');
const applyUpdate = process.argv.includes('--apply-update');
const mockInbox = [];
const inboxConfirmations = [];
const reviewedInbox = [];
const root = new URL(process.env.EXPENSE_CSP_BUILD ?? '../.inplace-app/', import.meta.url);
const previousRoot = process.env.EXPENSE_CSP_PREVIOUS && new URL(process.env.EXPENSE_CSP_PREVIOUS, import.meta.url);
if (upgradeTest) assert.ok(previousRoot, 'Set EXPENSE_CSP_PREVIOUS to the unpacked previous deployment');
const fixtures = new URL(process.env.EXPENSE_CSP_FIXTURES ?? '../.inplace-csp-qa/', import.meta.url);
const freshCache = process.env.EXPENSE_CSP_FRESH_CACHE === '1';
const [headers, hud, baselineWorker, model] = await Promise.all([
  readFile(new URL('_headers', root), 'utf8'),
  upgradeTest ? null : readFile(new URL('netlify-hud.js', fixtures)),
  upgradeTest ? null : readFile(freshCache ? new URL('sw.js', root) : new URL('previous-sw.js', fixtures)),
  upgradeTest ? null : readFile(new URL('eng.traineddata.gz', fixtures)),
]);
const oldWorker = freshCache ? baselineWorker.toString().replace(/-[0-9a-f]{16}(?=")/g, '') : baselineWorker;
const policy = /^\s*Content-Security-Policy: (.+)$/m.exec(headers)?.[1].trim();
assert.ok(policy);
const connectSources = /connect-src 'self' ([^;]+)/.exec(policy)[1].split(' ');
const [supabase, powerSync, , ocrModel] = connectSources;
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.jpg': 'image/jpeg',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.txt': 'text/plain', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
let enforce = upgradeTest;
let servingPrevious = upgradeTest;
let hostUnavailable = false;
const server = createServer(async (request, response) => {
  if (hostUnavailable) return response.destroy();
  const url = new URL(request.url, 'http://localhost');
  const path = url.pathname;
  const file = path === '/' ? '/index.html' : path;
  try {
    const type = mime[extname(file)] ?? 'application/octet-stream';
    assert.match(file, /^\/(?:assets\/)?[a-z0-9_.-]+$/i);
    let body = !enforce && file === '/sw.js' ? oldWorker
      : file === '/netlify-hud.js' ? hud : await readFile(new URL('.' + file, servingPrevious ? previousRoot : root));
    if (process.env.EXPENSE_CSP_DEBUG === '1' && file === '/sw.js') {
      console.log(servingPrevious ? 'Serving previous sw.js' : 'Serving updated sw.js');
    }
    if (hud && file === '/index.html' && !url.searchParams.has('artifact')) {
      const badge = '<script async src="/netlify-hud.js" data-nf-variant="public" data-netlify-site-id="c2e89f4d-7a8b-4573-b362-c984f5702e8d" data-app-host="app.netlify.com" data-account-tier="free"></script>';
      body = body.toString().replace('</body>', badge + '</body>');
    }
    response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache',
      ...(enforce && { 'Content-Security-Policy': policy, 'X-Content-Type-Options': 'nosniff' }) }).end(body);
  } catch {
    if (process.env.EXPENSE_CSP_DEBUG === '1') console.log('HTTP 404', file);
    response.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const owner = '00000000-0000-4000-8000-000000000001';
const expires = Math.floor(Date.now() / 1000) + 3600;
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = `${encode({ alg: 'HS256' })}.${encode({ sub: owner, exp: expires })}.fixture`;
const session = { access_token: token, refresh_token: 'local-fixture', expires_at: expires, expires_in: 3600, token_type: 'bearer',
  user: { id: owner, email: 'fixture@example.invalid', user_metadata: {}, app_metadata: {} } };
const authKey = `sb-${new URL(supabase).hostname.split('.')[0]}-auth-token`;
const checkpoint = { checkpoint: { last_op_id: '5', buckets: [], streams: [] } };
const syncComplete = { checkpoint_complete: { last_op_id: '5' } };
const requests = { oauth: 0, exchange: 0, gate: 0, stream: 0, uploads: 0, model: 0 };
const accountName = 'Synthetic CSP offline account';
const unexpected = [];
const errors = [];
const captured = [];
const mobile = process.argv.includes('--mobile');
let offline = false;
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.EXPENSE_EDGE_PATH, headless: true,
    args: ['--disable-background-networking', '--host-resolver-rules=MAP *.supabase.co ~NOTFOUND,MAP *.journeyapps.com ~NOTFOUND,MAP cdn.jsdelivr.net ~NOTFOUND,MAP accounts.google.com ~NOTFOUND'] });
  const context = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {});
  await context.addInitScript(powerSync => {
    // Tab-local network requests are intercepted by the browser fixture. SQLite still uses a real worker and WASM.
    Object.defineProperty(window, 'SharedWorker', { value: undefined });
    window.cspViolations = [];
    addEventListener('securitypolicyviolation', event =>
      window.cspViolations.push([event.effectiveDirective, event.blockedURI, event.sourceFile, event.lineNumber, event.columnNumber]));
    const fetchFromBrowser = window.fetch.bind(window);
    window.fetch = async (input, options) => {
      const response = await fetchFromBrowser(input, options);
      if (response.url !== powerSync + '/sync/stream' || !response.ok) return response;
      // Playwright serves the fixture in one chunk. Keep the mock stream open after the checkpoint.
      const bytes = await response.arrayBuffer();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(bytes));
          options?.signal?.addEventListener('abort', () => {
            try { controller.close(); } catch { /* Already canceled. */ }
          }, { once: true });
        },
      });
      return new Response(stream, { headers: response.headers });
    };
  }, powerSync);
  await context.routeWebSocket('**/*', ws => {
    unexpected.push(new URL(ws.url()).origin);
    ws.close();
  });
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (offline) return route.abort('internetdisconnected');
    const cors = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS, HEAD', 'access-control-expose-headers': '*' };
    if ([supabase, powerSync, new URL(ocrModel).origin].includes(url.origin) && request.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: cors });
    }
    if (url.origin === supabase) {
      if (url.pathname === '/auth/v1/authorize') {
        requests.oauth++;
        assert.equal(url.searchParams.get('provider'), 'google');
        assert.equal(url.searchParams.get('redirect_to'), origin + '/');
        assert.ok(url.searchParams.get('code_challenge'));
        // Replay the provider callback without depending on a second cross-origin redirect in Chromium.
        return route.fulfill({ status: 302, headers: { location: origin + '/?code=local-fixture' } });
      }
      if (url.pathname === '/auth/v1/token') {
        requests.exchange++;
        assert.equal(request.postDataJSON().auth_code, 'local-fixture');
        assert.ok(request.postDataJSON().code_verifier);
        return route.fulfill({ headers: cors, json: session });
      }
      if (url.pathname === '/rest/v1/rpc/has_expense_workspace') {
        requests.gate++;
        assert.equal(request.headers().authorization, 'Bearer ' + token);
        return route.fulfill({ headers: cors, json: true });
      }
      if (url.pathname === '/rest/v1/rpc/apply_expense_changes') {
        requests.uploads++;
        assert.equal(request.headers().authorization, 'Bearer ' + token);
        const { request_id, changes } = request.postDataJSON();
        assert.match(request_id, /:\d+$/);
        if (statementTest || upgradeTest) captured.push(changes);
        else assert.ok(changes.some(change => change.table === 'accounts' &&
          change.data.name === accountName && change.data.user_id === owner));
        return route.fulfill({ status: 204, headers: cors });
      }
      if (url.pathname === '/rest/v1/upi_payments') {
        assert.equal(request.headers().authorization, 'Bearer ' + token);
        assert.equal(url.searchParams.get('user_id'), 'eq.' + owner);
        const status = url.searchParams.get('review_status');
        const records = status?.startsWith('eq.') ? reviewedInbox.filter(payment => 'eq.' + payment.review_status === status) : mockInbox;
        return route.fulfill({ headers: cors, json: records });
      }
      if (url.pathname === '/rest/v1/rpc/confirm_upi_payments') {
        assert.equal(request.headers().authorization, 'Bearer ' + token);
        const { expected_owner, requests: payments } = request.postDataJSON();
        assert.equal(expected_owner, owner);
        inboxConfirmations.push(...payments);
        for (const plan of payments) {
          const index = mockInbox.findIndex(payment => payment.id === plan.payment_id);
          assert.ok(index >= 0);
          reviewedInbox.push({ ...mockInbox.splice(index, 1)[0], review_status: 'confirmed', account_id: plan.account_id, classification: plan.classification });
        }
        return route.fulfill({ headers: cors, json: payments.map(payment => ({ id: payment.payment_id, status: 'confirmed' })) });
      }
      if (url.pathname === '/rest/v1/rpc/review_upi_payment') {
        const { action, expected_owner, expected_version, payment_id } = request.postDataJSON();
        assert.equal(expected_owner, owner);
        assert.equal(action, 'dismiss');
        const index = mockInbox.findIndex(payment => payment.id === payment_id && payment.version === expected_version);
        assert.ok(index >= 0);
        reviewedInbox.push({ ...mockInbox.splice(index, 1)[0], review_status: 'dismissed', party: null, account_suffix: null });
        return route.fulfill({ headers: cors, json: true });
      }
      if (url.pathname === '/auth/v1/user') return route.fulfill({ headers: cors, json: session.user });
    }
    if (url.origin === powerSync && url.pathname === '/sync/stream') {
      requests.stream++;
      assert.equal(request.headers().authorization, 'Token ' + token);
      const body = [checkpoint, syncComplete].map(line => JSON.stringify(line)).join('\n') + '\n';
      return route.fulfill({ status: 200, headers: cors, contentType: 'application/x-ndjson', body });
    }
    if (url.origin === powerSync && url.pathname.includes('write-checkpoint')) {
      return route.fulfill({ headers: cors, json: { data: { write_checkpoint: '5' } } });
    }
    if (url.href === ocrModel) {
      requests.model++;
      return route.fulfill({ headers: cors, contentType: 'application/gzip', body: model });
    }
    unexpected.push(url.origin + url.pathname);
    return route.abort();
  });
  const page = await openPage(context);
  if (upgradeTest) {
    await checkUpgrade(page, context);
  } else if (statementTest) {
    await checkStatementSync({ page, context, origin, accountName, owner, captured, errors, unexpected,
      setOffline: value => { offline = value; }, setEnforced: value => { enforce = value; } });
    await checkOCR(page);
    assert.deepEqual(await page.evaluate(() => window.cspViolations), []);
    assert.deepEqual(errors, []);
  } else await checkExistingApp(page, context);
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}

async function openPage(context) {
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (process.env.EXPENSE_CSP_DEBUG === '1' && ['error', 'warning'].includes(message.type())) console.log(message.text());
  });
  page.setDefaultTimeout(20000);
  return page;
}

async function openSyncedAccounts(page) {
  const accounts = page.getByRole('heading', { name: 'Accounts & Settings', exact: true });
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Accounts' }).click();
  await accounts.waitFor();
  const storage = page.getByRole('link', { name: /^Data and storage/ });
  if (await storage.count()) {
    await storage.click();
    await page.getByText('Synced', { exact: true }).waitFor();
    await page.getByRole('link', { name: 'Back to Accounts & Settings' }).click();
    await accounts.waitFor();
  } else {
    await page.getByText('Synced', { exact: true }).waitFor();
  }
}

async function checkUpgrade(page, context) {
  const jsEntry = html => html.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1];
  const release = html => html.match(/name="expense-tracker-release" content="([0-9a-f]{40})"/)?.[1];
  const oldHtml = await readFile(new URL('index.html', previousRoot), 'utf8');
  const newHtml = await readFile(new URL('index.html', root), 'utf8');
  const oldEntry = jsEntry(oldHtml);
  const newEntry = jsEntry(newHtml);
  const nextRelease = release(newHtml);
  assert.ok(oldEntry && newEntry && (oldEntry !== newEntry || (nextRelease && release(oldHtml) !== nextRelease)));
  await page.goto(origin);
  await page.locator(`script[src="${oldEntry}"]`).waitFor({ state: 'attached' });
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  try {
    await page.getByRole('button', { name: 'Skip', exact: true }).click();
  } catch (error) {
    const location = new URL(page.url());
    console.error('Synthetic sign-in state', { requests, errors, onAppOrigin: location.origin === origin, hasCallback: location.searchParams.has('code') });
    throw error;
  }
  await openSyncedAccounts(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  if (nextRelease) {
    const marker = await context.newPage();
    const result = await marker.goto(origin + '/release.json');
    assert.equal((await result.json()).commit, release(oldHtml));
    await marker.close();
  }
  const previousDatabases = await page.evaluate(async () => (await indexedDB.databases()).map(db => db.name).sort());
  assert.ok(previousDatabases.length > 0);

  // Simulate a ledger backend outage while the package host stays reachable.
  offline = true;
  await page.getByRole('button', { name: /^(Accounts\b|Link your first account$)/ }).click();
  const manager = page.getByRole('dialog', { name: 'Accounts' });
  await manager.getByPlaceholder(/Account name/).fill(accountName);
  await manager.getByRole('button', { name: 'Add Account' }).click();
  await manager.getByText('Account added.').waitFor();
  assert.equal(requests.uploads, 0);

  const observer = await context.newPage();
  const devtools = await context.newCDPSession(observer);
  const previousDevtools = await context.newCDPSession(page);
  const versions = new Map();
  const onVersions = event => {
    for (const version of event.versions) {
      if (version.scriptURL !== origin + '/sw.js') continue;
      versions.set(version.versionId, version.status);
      if (process.env.EXPENSE_CSP_DEBUG === '1') console.log('Worker', version.versionId, version.status);
    }
  };
  devtools.on('ServiceWorker.workerVersionUpdated', onVersions);
  previousDevtools.on('ServiceWorker.workerVersionUpdated', onVersions);
  await devtools.send('ServiceWorker.enable');
  await previousDevtools.send('ServiceWorker.enable');
  const baseline = await waitForWorker(versions, 'activated');
  await page.bringToFront();
  servingPrevious = false;
  await page.evaluate(async () => {
    window.upgradeControllerChanged = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { window.upgradeControllerChanged = true; });
    const registration = await navigator.serviceWorker.ready;
    await registration.update();
  });
  const next = await waitForWorker(versions, 'installed', id => id !== baseline);
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).waiting?.state), 'installed');
  await page.locator(`script[src="${oldEntry}"]`).waitFor({ state: 'attached' });
  assert.equal(await page.evaluate(() => window.upgradeControllerChanged), false);
  await manager.getByRole('button', { name: 'Close accounts' }).click();
  assert.equal(requests.uploads, 0);
  let upgraded;
  let response;
  if (applyUpdate) {
    const navigation = page.waitForResponse(result => result.request().isNavigationRequest());
    await page.getByRole('button', { name: 'Reload app' }).click();
    assert.ok((await navigation).fromServiceWorker());
    upgraded = page;
    await waitForWorker(versions, 'activated', id => id === next);
    await observer.close();
    hostUnavailable = true;
    await context.setOffline(true);
    response = await upgraded.reload();
  } else {
    await page.close();
    await waitForWorker(versions, 'activated', id => id === next);
    await observer.close();
    hostUnavailable = true;
    await context.setOffline(true);
    upgraded = await openPage(context);
    response = await upgraded.goto(origin);
  }
  assert.ok(response.fromServiceWorker());
  assert.equal(response.headers()['content-security-policy'], policy);
  await upgraded.locator(`script[src="${newEntry}"]`).waitFor({ state: 'attached' });
  if (nextRelease) await upgraded.locator(`meta[name="expense-tracker-release"][content="${nextRelease}"]`).waitFor({ state: 'attached' });
  assert.equal(await upgraded.evaluate(key => JSON.parse(localStorage.getItem(key))?.user?.id, authKey), owner);
  const updatedDatabases = await upgraded.evaluate(async () => (await indexedDB.databases()).map(db => db.name));
  assert.ok(previousDatabases.every(name => updatedDatabases.includes(name)));
  assert.equal(await upgraded.evaluate(() => fetch('/release.json', { cache: 'no-store' }).then(() => true, () => false)), false);
  assert.equal(requests.uploads, 0);
  await upgraded.goto(origin + '/#/statements');
  const statementFile = upgraded.locator('.statement-file input');
  await statementFile.waitFor({ state: 'attached' });
  if (process.env.EXPENSE_CSP_WORKBOOK) {
    // Exercise the XLSX chunk that failed to precache in the original ZIP.
    await statementFile.setInputFiles(fileURLToPath(new URL(process.env.EXPENSE_CSP_WORKBOOK, import.meta.url)));
    await upgraded.getByText('2 valid transactions found.').waitFor();
  }
  await upgraded.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Accounts' }).click();
  await upgraded.getByRole('button', { name: /^(Accounts\b|Manage accounts$)/ }).click();
  await upgraded.getByRole('dialog').getByText(accountName, { exact: true }).first().waitFor();
  await upgraded.keyboard.press('Escape');
  await upgraded.getByRole('dialog').waitFor({ state: 'hidden' });
  const upload = upgraded.waitForResponse(result => result.url() === supabase + '/rest/v1/rpc/apply_expense_changes');
  offline = false;
  hostUnavailable = false;
  await context.setOffline(false);
  await upgraded.evaluate(() => window.dispatchEvent(new Event('online')));
  assert.equal((await upload).status(), 204);
  const databaseChunk = (await readdir(new URL('assets/', root))).find(file => /^db-.+\.js$/.test(file));
  assert.ok(databaseChunk);
  const queueCount = () => upgraded.evaluate(async chunk => {
    const module = await import('/assets/' + chunk);
    const database = Object.values(module).find(value => typeof value.getUploadQueueStats === 'function');
    return (await database.getUploadQueueStats(false)).count;
  }, databaseChunk);
  for (let attempt = 0; attempt < 50 && await queueCount() !== 0; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(await queueCount(), 0);
  assert.equal(requests.oauth, 1);
  assert.equal(requests.exchange, 1);
  assert.equal(requests.uploads, 1);
  assert.ok(captured.flat().some(change => change.table === 'accounts' && change.data.name === accountName && change.data.user_id === owner));
  assert.deepEqual(await upgraded.evaluate(() => window.cspViolations), []);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  console.log(`The previous deployment stayed active while open. After ${applyUpdate ? 'selecting Reload app' : 'closing its tab'}, the new build opened offline with the same session and local data, then uploaded the queued write once.`);
  if (process.env.EXPENSE_CSP_WORKBOOK) console.log('Synthetic XLSX parsed successfully offline after the upgrade.');
  await checkAssets();

  if (process.argv.includes('--upi')) await checkUpi(upgraded, databaseChunk);

  if (applyUpdate && nextRelease) {
    servingPrevious = true;
    await upgraded.evaluate(async () => (await navigator.serviceWorker.ready).update());
    const reload = upgraded.waitForResponse(result => result.request().isNavigationRequest());
    await upgraded.getByRole('button', { name: 'Reload app' }).click();
    assert.ok((await reload).fromServiceWorker());
    await upgraded.locator(`meta[name="expense-tracker-release"][content="${release(oldHtml)}"]`).waitFor({ state: 'attached' });
    await upgraded.getByRole('button', { name: /^(Accounts\b|Manage accounts$)/ }).click();
    await upgraded.getByRole('dialog').getByText(accountName, { exact: true }).first().waitFor();
    await upgraded.keyboard.press('Escape');
    await upgraded.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.equal(await upgraded.evaluate(key => JSON.parse(localStorage.getItem(key))?.user?.id, authKey), owner);
    const accountWrites = captured.flat().filter(change =>
      change.table === 'accounts' && change.data.name === accountName && change.data.user_id === owner);
    assert.equal(accountWrites.length, 1);
    console.log('Publishing the previous package restored its worker and kept the same session and account data.');
  }
}

async function checkUpi(page, databaseChunk) {
  const date = new Date(Date.now() - 3600_000).toISOString();
  const id = '00000000-0000-4000-8000-000000000101';
  const friends = ['Sample A', 'Sample B', 'Sample C'].map((name, index) => ({
    id: '00000000-0000-4000-8000-00000000011' + index, name,
  }));
  mockInbox.push({
    id, user_id: owner, version: 1, kind: 'payment', direction: 'outgoing', payment_status: 'successful',
    review_status: 'unreviewed', amount_cents: 120000, currency: 'INR', party: 'Synthetic Group Meal', account_suffix: '1234',
    sources: ['com.google.android.apps.nbu.paisa.user'], confidence: 95, reference: '121212121210', original_reference: null,
    occurred_on: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(date)),
    occurred_at: date, first_detected_at: date, last_posted_at: date, debit_observed: true,
    review_after: null, related_payment_id: null, posting_id: null, ledger_group_id: null,
    account_id: null, category_id: null, booked_amount_cents: null, classification: null,
  });
  const account = await page.evaluate(async ({ chunk, owner, friends, accountName, date }) => {
    const module = await import('/assets/' + chunk);
    const database = Object.values(module).find(value => typeof value.getUploadQueueStats === 'function');
    await database.writeTransaction(async tx => {
      for (const friend of friends) await tx.execute('INSERT INTO friends (id,user_id,name,created_at) VALUES (?,?,?,?)',
        [friend.id, owner, friend.name, date]);
    });
    return (await database.get('SELECT id FROM accounts WHERE user_id=? AND name=?', [owner, accountName])).id;
  }, { chunk: databaseChunk, owner, friends, accountName, date });
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Home' }).click();
  const card = page.locator('.phase-home').getByRole('link', { name: /Transaction Inbox/ });
  await card.waitFor();
  await card.getByText('1', { exact: true }).waitFor();
  assert.match(await card.getAttribute('aria-label'), /1 payment needs attention/);
  assert.match(await page.locator('#total-balance').innerText(), /••/);
  await card.click();
  await page.getByRole('heading', { name: 'Transaction Inbox' }).waitFor();
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  const review = page.getByRole('dialog', { name: 'Review UPI payment' });
  try {
    await review.getByRole('combobox', { name: 'Account', exact: true }).selectOption(account);
  } catch (error) {
    console.error('Synthetic inbox state', { errors, visibleText: (await page.locator('body').innerText()).slice(-600) });
    throw error;
  }
  await review.getByLabel('Classification').selectOption('split');
  await review.getByLabel('Splitting mode').selectOption('individual');
  for (const [index, value] of ['250', '400', '200'].entries()) {
    await review.getByLabel('Add an existing friend').selectOption(friends[index].id);
    await review.getByLabel(friends[index].name + ' share (INR)').fill(value);
  }
  await review.getByText(/Your expense ₹350\.00.*Friends owe ₹850\.00/).waitFor();
  assert.equal(await review.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true);
  await review.getByRole('button', { name: 'Confirm payment' }).click();
  await page.getByText('Payment confirmed.', { exact: false }).waitFor();
  assert.equal(inboxConfirmations.length, 1);
  const [plan] = inboxConfirmations;
  assert.equal(plan.payment_id, id);
  assert.equal(plan.account_id, account);
  assert.deepEqual(plan.postings.map(posting => [posting.account_id, posting.amount_cents]), [[account, 120000], [null, 35000]]);
  assert.deepEqual(JSON.parse(plan.shared_payload).shares.map(share => share.amount), [35000, 25000, 40000, 20000]);
  assert.deepEqual(await page.evaluate(() => window.cspViolations), []);
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Accounts' }).click();
  await page.getByRole('link', { name: /^Automatic Tracking/ }).click();
  await page.getByRole('heading', { name: 'Automatic Tracking' }).waitFor();
  await page.getByText('Tracking unavailable on this device', { exact: true }).waitFor();
  const suggestions = page.getByRole('switch', { name: 'Smart suggestions' });
  await suggestions.uncheck();
  await page.reload();
  await suggestions.waitFor();
  assert.equal(await suggestions.isChecked(), false);
  await suggestions.check();
  await page.getByRole('link', { name: /^Transaction Inbox/ }).click();
  await page.getByRole('button', { name: 'Confirmed', exact: true }).click();
  await page.getByText('Synthetic Group Meal', { exact: true }).waitFor();
  mockInbox.push({ ...reviewedInbox[0], id: '00000000-0000-4000-8000-000000000099', direction: 'incoming',
    review_status: 'unreviewed', party: 'Synthetic Incoming Transfer', amount_cents: 12000, debit_observed: false, account_id: null, classification: null });
  mockInbox.push({ ...mockInbox[0], id: '00000000-0000-4000-8000-000000000098',
    party: 'Synthetic Ignored Payment', amount_cents: 10000, confidence: 40 });
  await page.reload();
  const incoming = page.getByRole('article').filter({ hasText: 'Synthetic Incoming Transfer' });
  await incoming.getByText('+₹120.00', { exact: true }).waitFor();
  await incoming.getByRole('button', { name: 'Review' }).click();
  const creditReview = page.getByRole('dialog');
  await creditReview.getByLabel('Account', { exact: true }).selectOption(account);
  await creditReview.getByLabel('Classification').selectOption('income');
  await creditReview.getByRole('button', { name: 'Confirm payment' }).click();
  await creditReview.waitFor({ state: 'hidden' });
  assert.equal(inboxConfirmations[1].classification, 'income');
  assert.equal(inboxConfirmations[1].account_id, account);

  await page.getByRole('article').filter({ hasText: 'Synthetic Ignored Payment' }).getByRole('button', { name: 'Review' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Ignore' }).click();
  await page.getByRole('heading', { name: 'No pending transactions' }).waitFor();
  await page.getByRole('button', { name: 'Ignored', exact: true }).click();
  await page.getByRole('article').getByText('+₹100.00', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Home' }).click();
  const shortcut = page.getByRole('link', { name: 'Transaction Inbox', exact: true });
  await shortcut.waitFor();
  assert.equal(await shortcut.count(), 1);
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Accounts' }).click();
  await page.getByRole('heading', { name: 'Accounts & Settings' }).waitFor();
  console.log('Verified Inbox navigation, saved suggestions, outgoing split, incoming confirmation, and ignored payment history.');
}

async function waitForWorker(versions, expected, matches = () => true) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const match = [...versions].find(([id, status]) => matches(id) && status === expected);
    if (match) return match[0];
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail(`Expected a service worker in the ${expected} state. Saw ${JSON.stringify([...versions])}.`);
}

async function checkAssets() {
  const files = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter(file => file.isFile() && file.name !== '_headers')
    .map(file => file.parentPath.endsWith('assets') ? 'assets/' + file.name : file.name);
  for (let offset = 0; offset < files.length; offset += 12) {
    await Promise.all(files.slice(offset, offset + 12).map(async file => {
      const response = await fetch(origin + '/' + file + '?artifact=1');
      assert.equal(response.status, 200, file);
      assert.equal(response.headers.get('content-type'), mime[extname(file)] ?? 'application/octet-stream', file);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(new URL(file, root)), file);
    }));
  }
  console.log(`Verified HTTP status, content type and shipped bytes for ${files.length} files.`);
}

async function checkOCR(page) {
  await page.goto(origin + '/#/automation');
  const scan = page.locator('input[type=file][accept*="image/png"]').first();
  await scan.setInputFiles(fileURLToPath(new URL('./fixtures/synthetic-receipt.png', import.meta.url)));
  await page.waitForFunction(() => [...document.querySelectorAll('input')].some(input => input.value === '48.50'), null, { timeout: 45000 });
  assert.equal(requests.model, 1, 'Scan should use the existing model URL on a cold start');
}

async function checkExistingApp(page, context) {
  const signIn = page.getByRole('button', { name: 'Continue with Google' });
  const badge = page.frameLocator('iframe[title="Powered by Netlify"]').getByRole('button', { name: /Powered by Netlify/ });
  await page.goto(origin);
  await signIn.waitFor();
  await badge.waitFor();
  assert.equal(await page.locator('iframe[title="Powered by Netlify"]').getAttribute('data-nl-ready'), '1');
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  const oldHeader = await page.evaluate(async () => (await caches.match('/index.html', { ignoreSearch: true })).headers.get('Content-Security-Policy'));
  assert.equal(oldHeader, null);

  enforce = true;
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const controlChanged = new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    await registration.update();
    if (registration.installing) {
      const installing = registration.installing;
      await new Promise(resolve => installing.addEventListener('statechange', () => {
        if (['installed', 'activated', 'redundant'].includes(installing.state)) resolve();
      }));
    }
    registration.waiting?.postMessage({ type: 'SKIP_WAITING' });
    await controlChanged;
  });
  await page.waitForFunction(async () => (await caches.match('/index.html', { ignoreSearch: true }))?.headers.has('Content-Security-Policy'));
  assert.equal((await page.reload()).headers()['content-security-policy'], policy);
  await signIn.waitFor();
  assert.equal(await page.locator('iframe[title="Powered by Netlify"][data-nl-ready]').count(), 0);
  await signIn.click();
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  const navigation = page.getByRole('navigation', { name: 'Main navigation' });
  await openSyncedAccounts(page);
  await page.getByRole('button', { name: 'Sign Out' }).waitFor();
  assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key))?.user?.id, authKey), owner);
  assert.ok(requests.oauth === 1 && requests.exchange === 1 && requests.gate && requests.stream);
  await page.goto(origin + '/#/statements');
  await page.locator('.phase-home').waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Choose a bank statement' }).count(), 0);
  const workerHeader = await page.evaluate(async () => {
    const cache = await caches.open((await caches.keys()).find(key => key.startsWith('workbox-precache')));
    const keys = await cache.keys();
    const worker = keys.find(key => /\/worker-[\w-]+\.js/.test(key.url));
    return (await cache.match(worker)).headers.get('Content-Security-Policy');
  });
  assert.equal(workerHeader, policy);

  await checkOCR(page);

  offline = true;
  await context.setOffline(true);
  await navigation.getByRole('link', { name: 'Accounts' }).click();
  await page.getByRole('button', { name: /^(Accounts\b|Link your first account$)/ }).click();
  const manager = page.getByRole('dialog', { name: 'Accounts' });
  await manager.getByPlaceholder(/Account name/).fill(accountName);
  await manager.getByRole('button', { name: 'Add Account' }).click();
  await manager.getByText('Account added.').waitFor();
  await manager.getByRole('button', { name: 'Close accounts' }).click();
  assert.equal(requests.uploads, 0);
  const response = await page.reload();
  assert.ok(response.fromServiceWorker());
  assert.equal(response.headers()['content-security-policy'], policy);
  await navigation.getByRole('link', { name: 'Accounts' }).click();
  await page.getByRole('button', { name: 'Sign Out' }).waitFor();
  await page.getByRole('button', { name: /^(Accounts\b|Manage accounts$)/ }).click();
  await page.getByRole('dialog').getByText(accountName, { exact: true }).first().waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('iframe[title="Powered by Netlify"][data-nl-ready]').count(), 0);
  assert.equal(await page.evaluate(() => navigator.onLine), false);
  const upload = page.waitForResponse(response => response.url() === supabase + '/rest/v1/rpc/apply_expense_changes');
  offline = false;
  await context.setOffline(false);
  assert.equal((await upload).status(), 204);
  await page.waitForTimeout(250);
  assert.equal(requests.uploads, 1);
  assert.deepEqual(await page.evaluate(() => window.cspViolations), []);
  await page.evaluate(() => {
    const inlineScript = document.createElement('script');
    inlineScript.textContent = 'window.unapprovedInlineRan = true';
    document.head.append(inlineScript);
    return fetch('https://unapproved.invalid/').catch(() => {});
  });
  await page.waitForFunction(() => window.cspViolations.some(([directive, url]) => directive === 'connect-src' && url.startsWith('https://unapproved.invalid')));
  assert.equal(await page.evaluate(() => window.unapprovedInlineRan), undefined);
  assert.ok(await page.evaluate(() => window.cspViolations.some(([directive, url]) => directive === 'script-src-elem' && url === 'inline')));
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  console.log(`CSP passed the ${mobile ? '390px touch' : 'desktop'} packaged app, real HUD suppression, OAuth PKCE fixture, SQLite WASM, PowerSync stream, cold OCR, offline upgrade and reconnect upload, plus blocked inline script and external fetch.`);
}
