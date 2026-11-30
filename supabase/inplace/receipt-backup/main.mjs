import { createClient } from '@supabase/supabase-js';
import { backupReceipts, receiptInventory, sha256 } from './save.mjs';

const redirect = 'http://localhost:5178/';
const project = 'https://vwstkkuydxioacskwwdk.supabase.co';
const signIn = document.querySelector('#sign-in');
const save = document.querySelector('#save');
const status = document.querySelector('#status');
let client;
let userId;
let bucket;
let objects;

try {
  if (location.origin + '/' !== redirect || !window.showDirectoryPicker) throw new Error();
  const response = await fetch('/rehearsal-access-config.json', { cache: 'no-store' });
  const config = await response.json();
  if (!response.ok || config.project !== project || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(config.publishableKey) ||
      !/^[a-f0-9]{64}$/.test(config.ownerHash)) throw new Error();
  client = createClient(project, config.publishableKey, { auth: {
    flowType: 'pkce', storage: sessionStorage, storageKey: 'receipt-backup-auth', detectSessionInUrl: false, autoRefreshToken: false,
  } });
  const query = new URLSearchParams(location.search);
  if (query.has('code') || query.has('error')) {
    history.replaceState(null, '', '/');
    if (!query.has('code') || (await client.auth.exchangeCodeForSession(query.get('code'))).error) throw new Error();
  }
  const { data: { session } } = await client.auth.getSession();
  if (session) {
    const [{ data, error }, owner] = await Promise.all([client.auth.getUser(), client.rpc('is_expense_owner')]);
    if (error || owner.error || owner.data !== true || data.user?.is_anonymous ||
        !data.user?.identities?.some(identity => identity.provider === 'google') ||
        await sha256(new Blob([data.user.id])) !== config.ownerHash) throw new Error();
    userId = data.user.id;
    bucket = client.storage.from('expense-receipts');
    objects = await receiptInventory(bucket, userId);
    save.disabled = objects.length === 0;
    status.textContent = objects.length
      ? `${objects.length} receipt files found. Choose the encrypted backup folder.`
      : 'No receipt files found in this owner’s private Storage folder.';
  } else {
    signIn.disabled = false;
    status.textContent = 'Sign in to check your private Storage folder.';
  }
} catch {
  status.textContent = 'Could not check the owner’s private Storage folder. Open this helper in regular Edge or Chrome and sign in with the owner account.';
  signIn.disabled = !client;
}

signIn.addEventListener('click', async () => {
  signIn.disabled = true;
  try {
    const { data, error } = await client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: redirect, skipBrowserRedirect: true } });
    if (error || !data.url) throw new Error();
    location.assign(data.url);
  } catch {
    status.textContent = 'Google sign-in could not start. Try again.';
    signIn.disabled = false;
  }
});

save.addEventListener('click', async () => {
  save.disabled = true;
  try {
    const destination = await window.showDirectoryPicker({ mode: 'readwrite' });
    status.textContent = 'Copying and verifying receipt files…';
    const count = await backupReceipts(bucket, userId, objects, destination);
    status.textContent = `Verified ${count} receipt files. The backup folder contains their SHA-256 manifest.`;
  } catch (error) {
    status.textContent = error.name === 'AbortError'
      ? 'Folder selection was canceled.'
      : 'Receipt backup did not finish. Only a folder with the completed SHA-256 manifest counts as a verified copy. Reload to recheck the server and retry.';
    save.disabled = false;
  }
});
