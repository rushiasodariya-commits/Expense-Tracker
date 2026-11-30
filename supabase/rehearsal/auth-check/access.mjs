import { PowerSyncDatabase, WASQLiteVFS } from '@powersync/web';
import { createClient } from '@supabase/supabase-js';
import { AppSchema } from '../../../src/lib/powersync/schema.ts';

const testEmail = 'expense-tracker-access-check@example.com';
const receiptBucket = 'expense-receipts';
const receiptPath = document.querySelector('#receipt-path');
const password = document.querySelector('#test-password');
const signedOut = document.querySelector('#signed-out');
const nonOwner = document.querySelector('#non-owner');
const status = document.querySelector('#status');
const results = document.querySelector('#results');

function result(label, passed) {
  const item = document.createElement('li');
  item.textContent = `${label} ${passed ? 'passed' : 'failed'}`;
  results.append(item);
}

function createTestClient(config) {
  return createClient(config.project, config.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => fetch(input, {
      ...init,
      signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000),
    }) },
  });
}

async function storageDenied(client, path) {
  const { data, error } = await client.storage.from(receiptBucket).download(path, {}, { cache: 'no-store' });
  return !data && [error?.status, error?.statusCode].some(code => [401, 403, 404].includes(Number(code)));
}

async function checkSignedOut(config, path) {
  const client = createTestClient(config);
  const encodedPath = path.split('/').map(encodeURIComponent).join('/');
  const [ledger, privateDenied, publicReceipt] = await Promise.all([
    client.from('transactions').select('id').limit(1),
    storageDenied(client, path),
    fetch(`${config.project}/storage/v1/object/public/${receiptBucket}/${encodedPath}`, {
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12000),
    }),
  ]);
  const publicError = !publicReceipt.ok ? await publicReceipt.json().catch(() => null) : null;
  if (publicReceipt.ok) await publicReceipt.body?.cancel();
  result('Signed-out Data API read blocked', ledger.error?.code === '42501');
  result('Signed-out private receipt blocked', privateDenied);
  result('Public receipt URL blocked', [publicReceipt.status, publicError?.statusCode].some(code => [401, 403, 404].includes(Number(code))));
}

async function checkPowerSync(config, token) {
  const database = new PowerSyncDatabase({
    schema: AppSchema,
    database: { dbFilename: 'rehearsal-access-check.sqlite', vfs: WASQLiteVFS.InMemoryVfs, enableMultiTabs: false },
    broadcastLogs: false,
  });
  try {
    await database.connect({
      fetchCredentials: async () => ({ endpoint: config.syncEndpoint, token }),
      uploadData: async () => {},
    });
    await database.waitForFirstSync(AbortSignal.timeout(30000));
    if (!database.currentStatus.hasSynced) throw new Error('PowerSync did not finish the first sync.');
    const tables = AppSchema.tables.filter(table => !table.localOnly);
    const checks = await Promise.all(tables.map(table => database.getOptional(`select 1 from "${table.name}" limit 1`)));
    result('PowerSync completed a sync with no workspace rows', checks.every(row => !row));
  } finally {
    await database.close({ disconnect: true });
  }
}

async function checkNonOwner(config, path, testPassword) {
  const client = createTestClient(config);
  const { data, error } = await client.auth.signInWithPassword({ email: testEmail, password: testPassword });
  if (error || !data.session) throw new Error('Temporary account sign-in failed. Check the password and confirmed account.');
  try {
    const owner = await client.rpc('is_expense_owner');
    if (owner.error || owner.data !== false) throw new Error('The signed-in account could not be verified as a non-owner.');
    const [ledger, upload, privateDenied] = await Promise.all([
      Promise.all(['accounts', 'transactions', 'receipts'].map(table => client.from(table).select('id').limit(1))),
      // Null is rejected before the request can record or apply any change, including for an owner.
      client.rpc('apply_expense_changes', { request_id: crypto.randomUUID(), changes: null }),
      storageDenied(client, path),
    ]);
    result('Non-owner Data API returned no workspace rows', ledger.every(check => !check.error && check.data?.length === 0));
    result('Non-owner upload RPC blocked before applying changes', upload.error?.message === 'Workspace access denied');
    result('Non-owner private receipt blocked', privateDenied);
    await checkPowerSync(config, data.session.access_token);
  } finally {
    await client.auth.signOut({ scope: 'local' });
  }
}

async function run(config, check, needsPassword) {
  const path = receiptPath.value.trim();
  const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
  if (!new RegExp(`^${uuid}/${uuid}\\.jpg$`, 'i').test(path) || (needsPassword && !password.value)) {
    status.textContent = 'Enter the synthetic receipt object path and the test password for non-owner checks.';
    return;
  }
  const testPassword = needsPassword ? password.value : undefined;
  password.value = '';
  signedOut.disabled = nonOwner.disabled = true;
  status.textContent = 'Checking access. This can take up to a minute.';
  try {
    await check(config, path, testPassword);
    status.textContent = 'Check complete. Share only the result labels.';
  } catch (error) {
    status.textContent = error.message === 'Temporary account sign-in failed. Check the password and confirmed account.' ||
      error.message === 'The signed-in account could not be verified as a non-owner.' ? error.message :
      'A request failed or timed out. Any missing result remains unverified.';
  } finally {
    signedOut.disabled = nonOwner.disabled = false;
  }
}

try {
  const response = await fetch('/rehearsal-access-config.json');
  if (!response.ok) throw new Error();
  const config = await response.json();
  signedOut.addEventListener('click', () => void run(config, checkSignedOut, false));
  nonOwner.addEventListener('click', () => void run(config, checkNonOwner, true));
  signedOut.disabled = nonOwner.disabled = false;
} catch {
  status.textContent = 'The verified rehearsal client configuration could not load.';
}
