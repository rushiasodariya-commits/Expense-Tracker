import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { chromium } from '../.multiuser-browser-qa/node_modules/playwright-core/index.mjs';
import { build, createServer, preview } from 'vite';

const ref = 'aaaaaaaaaaaaaaaaaaaa';
const supabase = `https://${ref}.supabase.co`;
const powerSync = 'https://multiuser-fixture.powersync.journeyapps.com';
const inplace = process.argv.includes('--inplace');
const buildMode = inplace ? 'inplace-fixture' : 'multiuser';
const buildDirectory = inplace ? '.inplace-qa/app' : '.multiuser-qa/app';
const envDirectory = new URL(inplace ? '../.inplace-local/' : '../.multiuser-local/', import.meta.url);
const envFile = new URL(inplace ? '.env' : '.env.multiuser.local', envDirectory);
const first = '00000000-0000-4000-8000-000000000001';
const second = '00000000-0000-4000-8000-000000000002';
const settingsKey = `sb-${ref}-auth-token`;
const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');

function session(id) {
  const seconds = Math.floor(Date.now() / 1000);
  return {
    access_token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: id, role: 'authenticated', iss: `${supabase}/auth/v1`, aud: 'authenticated', iat: seconds, exp: seconds + 3600, is_anonymous: false })}.synthetic`,
    refresh_token: 'synthetic-fixture', expires_at: seconds + 3600, expires_in: 3600, token_type: 'bearer',
    user: { id, email: 'synthetic@example.invalid', user_metadata: {}, app_metadata: {} },
  };
}

if (!process.env.EXPENSE_EDGE_PATH) throw new Error('Set EXPENSE_EDGE_PATH to a local Chromium or Edge executable.');
await mkdir(envDirectory, { recursive: true });
await writeFile(envFile, [
  `VITE_MULTIUSER_PROJECT_REF=${ref}`, `VITE_SUPABASE_URL=${supabase}`,
  'VITE_SUPABASE_ANON_KEY=sb_publishable_synthetic_test_fixture', `VITE_POWERSYNC_URL=${powerSync}`,
].join('\n'), { flag: 'wx' });

let server;
let browser;
try {
  await build({ mode: buildMode, logLevel: 'error', build: { outDir: buildDirectory, emptyOutDir: true } });
  const privacy = await readFile(new URL(`../${buildDirectory}/privacy.html`, import.meta.url), 'utf8');
  assert.match(privacy, /<h1 id="privacy">Privacy policy<\/h1>/);
  await assert.rejects(readFile(new URL(`../${buildDirectory}/supabase/multiuser/verify.html`, import.meta.url)), { code: 'ENOENT' });
  const serverOptions = { host: 'localhost', port: inplace ? 5183 : 5182, strictPort: true, forwardConsole: false };
  server = await createServer({ mode: inplace ? 'inplace-legacy-fixture' : buildMode, logLevel: 'error', server: serverOptions });
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({ executablePath: process.env.EXPENSE_EDGE_PATH, headless: true,
    args: ['--disable-background-networking', '--host-resolver-rules=MAP *.supabase.co ~NOTFOUND,MAP *.journeyapps.com ~NOTFOUND'] });
  const context = await browser.newContext();
  const unexpected = [];
  const verificationPath = 'supabase/multiuser/verify.html';
  let selection = 0;
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(origin).origin) return route.continue();
    if (url.origin === supabase) {
      const allow = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: allow });
      if (['/rest/v1/rpc/is_expense_owner', '/rest/v1/rpc/has_expense_workspace'].includes(url.pathname)) return route.fulfill({ status: 200, json: true, headers: allow });
      if (url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers: allow });
      if (url.pathname === '/auth/v1/authorize') {
        const redirect = origin + verificationPath;
        assert.equal(url.searchParams.get('redirect_to'), redirect);
        assert.equal(url.searchParams.get('provider'), 'google');
        assert.equal(url.searchParams.get('prompt'), 'select_account');
        assert.ok(url.searchParams.get('code_challenge'));
        return route.fulfill({ status: 302, headers: { ...allow, location: redirect + '?code=fixture-' + ++selection } });
      }
      if (url.pathname === '/auth/v1/token') {
        const request = route.request().postDataJSON();
        assert.ok(request.code_verifier);
        const account = request.auth_code === 'fixture-1' ? first : second;
        return route.fulfill({ status: 200, json: session(account), headers: allow });
      }
      if (url.pathname === '/rest/v1/rpc/apply_expense_changes') return route.fulfill({ status: 503, headers: allow });
    }
    if (url.origin === powerSync) return route.abort();
    unexpected.push(url.origin + url.pathname);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(16000);
  if (!inplace) {
    await page.goto(origin + verificationPath);
    await page.getByRole('button', { name: 'Sign in as test account A' }).click();
    await page.getByRole('button', { name: 'Sign in as test account A · signed in' }).waitFor();
    await page.getByRole('button', { name: 'Sign in as test account B' }).click();
    await page.getByRole('button', { name: 'Sign in as test account B · signed in' }).waitFor();
    await page.waitForFunction(() => !document.querySelector('#run').disabled);
    assert.equal(selection, 2);
  }
  await page.goto(origin);
  await page.getByRole('button', { name: 'Continue with Google' }).waitFor();
  async function signIn(account, firstVisit = true) {
    await page.evaluate(({ key, session }) => localStorage.setItem(key, JSON.stringify(session)), { key: settingsKey, session: session(account) });
    await page.goto(origin);
    if (firstVisit) await page.getByRole('button', { name: 'Skip' }).click();
    await page.getByRole('link', { name: 'History' }).first().waitFor();
  }
  async function signOut() {
    await page.goto(origin + '#/accounts');
    await page.getByRole('button', { name: 'Sign Out' }).click();
    await page.getByRole('button', { name: 'Continue with Google' }).waitFor();
  }
  async function deviceState({ account, write }) {
    return page.evaluate(async ({ account, write, inplace }) => {
      const { powerSync } = await import('/src/lib/powersync/db.ts');
      const { useUIStore } = await import('/src/stores/useUIStore.ts');
      if (write) {
        const accountId = crypto.randomUUID();
        const now = new Date().toISOString();
        await powerSync.execute('insert into accounts (id,user_id,name,starting_balance_cents,is_hidden,created_at) values (?,?,?,?,?,?)',
          [accountId, account, 'Private fixture A', 1234, 0, now]);
        await powerSync.execute('insert into transactions (id,user_id,account_id,amount_cents,type,note,occurred_at,created_at) values (?,?,?,?,?,?,?,?)',
          [crypto.randomUUID(), account, accountId, 123, 'expense', 'Synthetic durable expense', now, now]);
        useUIStore.getState().setCurrency('EUR');
        if (inplace) {
          await powerSync.execute('insert into receipt_files (id,user_id,content) values (?,?,?)', [crypto.randomUUID(), account, 'c3ludGhldGlj']);
          const { useOwnerStore } = await import('/src/lib/ownerPreferences.ts');
          useOwnerStore.getState().update({ draft: { id: 'pending', amount: '4.56', accountId, categoryId: '', note: 'Synthetic local draft', method: '' } });
        }
      }
      const rows = await powerSync.getAll('select user_id,name from accounts');
      const state = { rows, currency: useUIStore.getState().currency };
      if (inplace) {
        const { useOwnerStore } = await import('/src/lib/ownerPreferences.ts');
        const queued = await powerSync.getNextCrudTransaction();
        Object.assign(state, { client: await powerSync.getClientId(), queue: (await powerSync.getUploadQueueStats(false)).count,
          queuedId: queued?.crud[0].clientId ?? null, files: await powerSync.getAll('select content from receipt_files'),
          draft: useOwnerStore.getState().entries[account]?.draft ?? null });
      }
      return state;
    }, { account, write, inplace });
  }

  await signIn(first);
  const prior = await deviceState({ account: first, write: true });
  assert.deepEqual(prior.rows, [{ user_id: first, name: 'Private fixture A' }]);
  assert.equal(prior.currency, 'EUR');
  if (inplace) {
    assert.ok(prior.queue >= 2);
    assert.ok(prior.queuedId !== null);
    await page.goto('about:blank');
    await server.close();
    server = await createServer({ mode: buildMode, logLevel: 'error', server: serverOptions });
    await server.listen();
    await page.goto(origin);
    await page.getByRole('link', { name: 'History' }).first().waitFor();
    assert.deepEqual(await deviceState({ account: first }), prior);
  }
  await signOut();
  await signIn(second);
  const secondState = await deviceState({ account: second });
  assert.deepEqual(secondState.rows, []);
  assert.equal(secondState.currency, '₹');
  if (inplace) {
    assert.equal(secondState.queue, 0);
    assert.deepEqual(secondState.files, []);
    assert.equal(secondState.draft, null);
  }
  await signOut();
  await signIn(first, false);
  assert.deepEqual(await deviceState({ account: first }), prior);
  const port = Number(new URL(origin).port);
  await page.goto('about:blank');
  await server.close();
  server = undefined;
  const built = await preview({ mode: buildMode, logLevel: 'error', build: { outDir: buildDirectory }, preview: { host: 'localhost', port, strictPort: true } });
  try {
    await page.goto(origin + '#/history');
    await page.getByText('Synthetic durable expense', { exact: true }).first().waitFor();
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await context.setOffline(true);
    await page.reload();
    await page.getByText('Synthetic durable expense', { exact: true }).first().waitFor();
    await context.setOffline(false);
  } finally {
    await new Promise(resolve => built.httpServer.close(resolve));
  }
  assert.deepEqual(unexpected, []);
  console.log(inplace ? 'Passed same-origin upgrade, original queue ID, client ID, receipt bytes, ledger and settings preservation, second account separation, and production offline reload.' :
    'Passed separate synthetic OAuth verifier sessions, browser account switching, per-account SQLite records and settings, and production offline reload.');
} finally {
  await browser?.close();
  await server?.close();
  await rm(envFile);
}
