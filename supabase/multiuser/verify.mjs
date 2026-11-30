import { createClient } from '@supabase/supabase-js';
import { PowerSyncDatabase, WASQLiteVFS } from '@powersync/web';
import { AppSchema } from '../../src/lib/powersync/schema.ts';

const redirect = 'http://localhost:5182/supabase/multiuser/verify.html';
const inplace = import.meta.env.MODE === 'inplace';
const ref = inplace ? 'vwstkkuydxioacskwwdk' : import.meta.env.VITE_MULTIUSER_PROJECT_REF;
const project = import.meta.env.VITE_SUPABASE_URL;
const publishableKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const endpoint = import.meta.env.VITE_POWERSYNC_URL;
const bucket = 'expense-receipts';
const status = document.querySelector('#status');
const results = document.querySelector('#results');
const run = document.querySelector('#run');
const copyEnrollment = document.querySelector('#copy-enrollment');
const buttons = { first: document.querySelector('#first'), second: document.querySelector('#second') };
const slotStatus = { first: document.querySelector('#first-status'), second: document.querySelector('#second-status') };
const sessions = {};
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function makeClient(label, persistSession = true) {
  return createClient(project, publishableKey, {
    auth: { autoRefreshToken: false, detectSessionInUrl: false, flowType: 'pkce', persistSession,
      storage: sessionStorage, storageKey: `expense-shared-check-${ref}-${label}` },
    global: { fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      if (inplace && label === 'first' && !url.pathname.startsWith('/auth/v1/') && !['GET', 'HEAD'].includes(method)) {
        throw new Error('Owner checks are read-only');
      }
      return fetch(input, { ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) });
    } },
  });
}

function requireResult(label, passed) {
  const item = document.createElement('li');
  item.textContent = `${label} ${passed ? 'passed' : 'failed'}`;
  results.append(item);
  if (!passed) throw new Error('Isolation check failed');
}

async function eligiblePilotAccounts(clients) {
  const response = await fetch('/.inplace-prepared/receipt-owner.sha256', {
    cache: 'no-store', signal: AbortSignal.timeout(5000),
  });
  const ownerHash = (await response.text()).trim();
  if (!response.ok || !/^[a-f0-9]{64}$/.test(ownerHash)) throw new Error('Owner identity unavailable');

  const ids = await Promise.all(Object.entries(clients).map(async ([key, client]) => {
    const slot = slotStatus[key];
    const needsOwner = key === 'first';
    if (!sessions[key]) {
      slot.textContent = needsOwner ? 'Choose your original Google account.' : 'Choose your other Google account.';
      return null;
    }
    const { data: { user }, error } = await client.auth.getUser();
    if (error || !uuidPattern.test(user?.id ?? '') || user.id !== sessions[key].user.id || user.is_anonymous) {
      slot.textContent = 'The session could not be verified. Sign in again in this slot.';
      return null;
    }
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(user.id));
    const identityHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    if ((identityHash === ownerHash) !== needsOwner) {
      slot.textContent = needsOwner ? 'Slot A needs the original owner Google account.' : 'Slot B needs the other Google account.';
      return null;
    }
    if (!user.identities?.some(identity => identity.provider === 'google')) {
      slot.textContent = 'This Supabase user has no Google identity. Sign in through Google in this slot.';
      return null;
    }
    slot.textContent = needsOwner ? 'Original owner verified for read-only checks.' : 'Google test identity verified.';
    return user.id;
  }));
  return ids.every(Boolean) ? ids : null;
}

async function signedInFixture(client, session, label) {
  const owner = await client.rpc('has_expense_workspace');
  const cash = await client.from('accounts').select('id,user_id').eq('name', 'Cash').limit(1).maybeSingle();
  requireResult(`${label} can access its own seeded account`, !owner.error && owner.data === true && !cash.error && cash.data?.user_id === session.user.id);
  const id = crypto.randomUUID();
  const request = crypto.randomUUID();
  const changes = [{ table: 'transactions', op: 'PUT', id, data: {
    user_id: session.user.id, account_id: cash.data.id, type: 'expense', amount_cents: 123, note: `Synthetic isolation check ${label} ${id.slice(0, 8)}`,
  } }];
  const write = await client.rpc('apply_expense_changes', { request_id: request, changes });
  requireResult(`${label} can write to its ledger`, !write.error);
  const retry = await client.rpc('apply_expense_changes', { request_id: request, changes });
  const { count, error } = await client.from('transactions').select('id', { count: 'exact', head: true }).eq('id', id);
  requireResult(`${label} upload retry leaves one entry`, !retry.error && !error && count === 1);
  return id;
}

async function checkPowerSync(session, own, other, receipt, expectReceipt, label) {
  const db = new PowerSyncDatabase({ schema: AppSchema,
    database: { dbFilename: `expense-isolation-${label}.sqlite`, vfs: WASQLiteVFS.InMemoryVfs, enableMultiTabs: false }, broadcastLogs: false });
  try {
    await db.connect({ fetchCredentials: async () => ({ endpoint, token: session.access_token }), uploadData: async () => {} });
    await db.waitForFirstSync(AbortSignal.timeout(45000));
    // Wait for the new record after the initial download. Hosted replication may lag briefly.
    const end = Date.now() + 30000;
    let ownEntry;
    let receiptEntry;
    do {
      ownEntry = own ? await db.getOptional('select user_id from transactions where id=?', [own])
        : await db.getOptional('select user_id from accounts where user_id=? limit 1', [session.user.id]);
      receiptEntry = await db.getOptional('select user_id,uploaded from receipts where id=?', [receipt]);
      if (ownEntry && (!expectReceipt || receiptEntry?.uploaded === 1)) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    } while (Date.now() < end);
    const otherEntry = other ? await db.getOptional('select id from transactions where id=?', [other]) : null;
    const tables = AppSchema.tables.filter(table => !table.localOnly && table.name !== 'budget_categories');
    const foreign = await Promise.all(tables.map(table => db.getOptional(`select id from "${table.name}" where user_id is null or user_id<>? limit 1`, [session.user.id])));
    const foreignBudgetLink = await db.getOptional('select bc.id from budget_categories bc left join budgets b on b.id=bc.budget_id where b.id is null or b.user_id<>? limit 1', [session.user.id]);
    const receiptIsolated = expectReceipt ? receiptEntry?.user_id === session.user.id && receiptEntry.uploaded === 1 : !receiptEntry;
    requireResult(`${label} PowerSync received its own data and no foreign rows`, db.currentStatus.hasSynced && ownEntry?.user_id === session.user.id && receiptIsolated && !otherEntry && !foreign.some(Boolean) && !foreignBudgetLink);
  } finally {
    await db.close({ disconnect: true });
  }
}

async function verifyReceipt(writer, recipient, writerId, transaction, writerLabel, recipientLabel) {
  const receipt = crypto.randomUUID();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 48;
  const context = canvas.getContext('2d');
  context.fillStyle = '#76e7b2';
  context.fillRect(0, 0, 48, 48);
  const image = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg'));
  const path = `${writerId}/${receipt}.jpg`;
  const record = await writer.rpc('apply_expense_changes', { request_id: crypto.randomUUID(), changes: [{ table: 'receipts', id: receipt, op: 'PUT', data: {
    user_id: writerId, transaction_id: transaction, name: 'synthetic-test.jpg', mime: 'image/jpeg', size: image.size, uploaded: 0, removed: 0, created_at: new Date().toISOString(),
  } }] });
  requireResult(`${writerLabel} can write receipt metadata to its own ledger`, !record.error);
  const upload = await writer.storage.from(bucket).upload(path, image, { contentType: 'image/jpeg' });
  requireResult(`${writerLabel} can upload the synthetic receipt`, !upload.error);
  const markUploaded = await writer.rpc('apply_expense_changes', { request_id: crypto.randomUUID(),
    changes: [{ table: 'receipts', id: receipt, op: 'PATCH', data: { uploaded: 1 } }] });
  requireResult(`${writerLabel} can mark the synthetic receipt uploaded`, !markUploaded.error);
  const download = client => client.storage.from(bucket).download(path, {}, { cache: 'no-store' });
  const anon = makeClient('signed-out', false);
  const [own, foreign, signedOut, signedOutRest] = await Promise.all([download(writer), download(recipient), download(anon), anon.from('transactions').select('id').limit(1)]);
  const denied = entry => !entry.data && [entry.error?.status, entry.error?.statusCode].some(code => [401, 403, 404].includes(Number(code)));
  requireResult(`${writerLabel} can download its own receipt`, !own.error && own.data?.size === image.size);
  requireResult(`${recipientLabel} cannot download the receipt`, denied(foreign));
  requireResult('Signed-out users cannot read the receipt or ledger', denied(signedOut) && signedOutRest.error?.code === '42501');
  return receipt;
}

async function prepare() {
  if ((!inplace && import.meta.env.MODE !== 'multiuser') || location.origin + location.pathname !== redirect ||
      !/^[a-z0-9]{20}$/.test(ref ?? '') || (!inplace && ref === 'vwstkkuydxioacskwwdk') || project !== `https://${ref}.supabase.co`) {
    status.textContent = 'Open this check using the isolated multi-user launcher.';
    return;
  }
  const clients = { first: makeClient('first'), second: makeClient('second') };
  if (inplace) {
    document.querySelector('#instructions').textContent = 'Use your original owner account for read-only checks and your other Google account for the test. Only the test ledger receives a synthetic expense and receipt.';
    buttons.first.textContent = 'Sign in as original owner';
  }
  const url = new URL(location.href);
  const pending = sessionStorage.getItem('expense-shared-check-pending');
  const code = url.searchParams.get('code');
  const flowId = url.searchParams.get('sb_flow_id');
  sessionStorage.removeItem('expense-shared-check-pending');
  history.replaceState(null, '', redirect);
  if (code && (pending === 'first' || pending === 'second')) {
    const { error } = await clients[pending].auth.exchangeCodeForSession(code, flowId ? { flowId } : undefined);
    if (error) status.textContent = 'Google sign-in did not return a usable session. Try that account again.';
  }
  if (url.searchParams.get('error_code') === 'signup_disabled' && (pending === 'first' || pending === 'second')) {
    status.textContent = `Google sign-in was blocked for account ${pending === 'first' ? 'A' : 'B'}. Check that this exact Google address exists in Supabase Users, then try that slot again.`;
  }
  for (const key of ['first', 'second']) {
    const { data } = await clients[key].auth.getSession();
    sessions[key] = data.session;
    if (sessions[key]) buttons[key].textContent += ' · signed in';
    buttons[key].disabled = false;
    buttons[key].addEventListener('click', async () => {
      sessionStorage.setItem('expense-shared-check-pending', key);
      const { error } = await clients[key].auth.signInWithOAuth({ provider: 'google', options: { redirectTo: redirect, queryParams: { prompt: 'select_account' } } });
      if (error) status.textContent = 'Google sign-in could not start.';
    });
  }
  if (inplace) {
    const ids = await eligiblePilotAccounts(clients);
    if (!ids) return;
    copyEnrollment.hidden = false;
    copyEnrollment.addEventListener('click', async () => {
      try {
        const response = await fetch('/.inplace-prepared/pilot-enrollment.sql', {
          cache: 'no-store', signal: AbortSignal.timeout(5000),
        });
        const pilotEnrollment = await response.text();
        if (!response.ok || !pilotEnrollment.includes('$enrollment_preflight$') ||
            !pilotEnrollment.includes('<OWNER_USER_A>') || !pilotEnrollment.includes('<TEST_USER_B>')) throw new Error();
        await navigator.clipboard.writeText(pilotEnrollment.replace('<OWNER_USER_A>', ids[0]).replace('<TEST_USER_B>', ids[1]));
        status.textContent = 'Enrollment SQL copied. Run it on the approved Supabase project, then choose Verify isolation.';
      } catch {
        status.textContent = 'Could not copy the SQL. Use the generated pilot-enrollment.sql with the original owner and test account IDs from Supabase Users.';
      }
    });
  } else if (!sessions.first || !sessions.second || sessions.first.user.id === sessions.second.user.id) {
    if (!status.textContent) status.textContent = 'Sign in with two different test accounts.';
    return;
  }
  run.disabled = false;
  run.addEventListener('click', async () => {
    run.disabled = buttons.first.disabled = buttons.second.disabled = true;
    status.textContent = 'Verification is running. Initial replication can take a minute.';
    try {
      await verify(clients.first, clients.second);
      status.textContent = 'All checks passed. Close this tab to clear its test sessions.';
    } catch {
      status.textContent = 'Verification stopped. Any missing results remain unverified. Share only the result labels.';
    }
  });
}

async function verifyInplace(owner, tester) {
  const response = await fetch(`${project}/auth/v1/settings`, {
    headers: { apikey: publishableKey }, cache: 'no-store', signal: AbortSignal.timeout(15000),
  });
  const auth = response.ok ? await response.json() : null;
  requireResult('Public and anonymous sign-ups are closed', auth?.disable_signup === true &&
    auth.external?.anonymous_users === false && auth.external?.google === true);
  const ownerId = sessions.first.user.id;
  const testerId = sessions.second.user.id;
  const countAccounts = (client, id) => client.from('accounts').select('id', { count: 'exact', head: true }).eq('user_id', id);
  const [ownerAccess, ownerPilot, testerPilot, ownAccounts, foreignAccounts] = await Promise.all([
    owner.rpc('is_expense_owner', {}, { get: true }), owner.rpc('is_expense_pilot', {}, { get: true }),
    tester.rpc('is_expense_pilot', {}, { get: true }), countAccounts(owner, ownerId), countAccounts(tester, ownerId),
  ]);
  requireResult('The original owner can read the existing ledger', !ownerAccess.error && ownerAccess.data === true &&
    !ownerPilot.error && ownerPilot.data === false && !ownAccounts.error && ownAccounts.count > 0);
  requireResult('The test account is enrolled in the closed pilot', !testerPilot.error && testerPilot.data === true);
  requireResult('The test account cannot see the owner’s accounts', !foreignAccounts.error && foreignAccounts.count === 0);

  const transaction = await signedInFixture(tester, sessions.second, 'B');
  const testRead = await owner.from('transactions').select('id', { count: 'exact', head: true }).eq('id', transaction);
  requireResult('The owner cannot see the test expense', !testRead.error && testRead.count === 0);
  // Probe with a new synthetic UUID. A final invalid entry forces rollback even if RLS fails.
  const crossWrite = await tester.rpc('apply_expense_changes', { request_id: crypto.randomUUID(), changes: [
    { table: 'accounts', op: 'PUT', id: crypto.randomUUID(), data: { user_id: ownerId, name: 'Synthetic blocked write', starting_balance_cents: 0 } },
    { table: 'pilot_rollback_only', op: 'PUT', id: crypto.randomUUID(), data: {} },
  ] });
  requireResult('The test account cannot create records for the owner', crossWrite.error?.code === '42501' &&
    crossWrite.error.message?.includes('row-level security'));
  const receipt = await verifyReceipt(tester, owner, testerId, transaction, 'B', 'Owner');
  await checkPowerSync(sessions.second, transaction, null, receipt, true, 'B');
  await checkPowerSync(sessions.first, null, transaction, receipt, false, 'Owner');
}

async function verify(first, second) {
  if (inplace) return verifyInplace(first, second);
  const a = await signedInFixture(first, sessions.first, 'A');
  const b = await signedInFixture(second, sessions.second, 'B');
  for (const [client, foreignId, label] of [[first, b, 'A'], [second, a, 'B']]) {
    const read = await client.from('transactions').select('id').eq('id', foreignId);
    requireResult(`${label} cannot read the other ledger`, !read.error && read.data?.length === 0);
    const write = await client.rpc('apply_expense_changes', { request_id: crypto.randomUUID(),
      changes: [{ table: 'transactions', op: 'PATCH', id: foreignId, data: { note: 'Synthetic blocked cross-account write' } }] });
    requireResult(`${label} cannot change the other ledger`, write.error?.message === 'The edited record is no longer available');
  }
  const receipt = await verifyReceipt(first, second, sessions.first.user.id, a, 'A', 'B');
  await checkPowerSync(sessions.first, a, b, receipt, true, 'A');
  await checkPowerSync(sessions.second, b, a, receipt, false, 'B');
}

void prepare().catch(() => { status.textContent = 'The verification page could not initialize.'; });
