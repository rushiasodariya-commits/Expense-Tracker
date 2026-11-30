import { createClient } from '@supabase/supabase-js';

const endpoint = 'https://vwstkkuydxioacskwwdk.supabase.co';
const redirectTo = 'http://localhost:5178/';
const keyEntry = 'expense-rehearsal-publishable-key';
const authStorage = 'expense-rehearsal-auth';
const form = document.querySelector('form');
const keyField = document.querySelector('#publishable-key');
const status = document.querySelector('#status');
const signOut = document.querySelector('#sign-out');
const submit = form.querySelector('button');
let client;

function connect(key) {
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key ?? '')) throw new Error('Use the rehearsal project’s publishable key beginning with sb_publishable_.');
  return createClient(endpoint, key, { auth: {
    flowType: 'pkce', storage: sessionStorage, storageKey: authStorage,
    detectSessionInUrl: false, autoRefreshToken: false,
  } });
}

const query = new URLSearchParams(location.search);
const code = query.get('code');
if (location.origin + '/' !== redirectTo) {
  form.hidden = true;
  status.textContent = 'Open the helper at ' + redirectTo + '.';
} else if (code || query.has('error')) {
  history.replaceState(null, '', '/');
  const key = sessionStorage.getItem(keyEntry);
  sessionStorage.removeItem(keyEntry);
  try {
    client = connect(key);
    if (!code) throw new Error();
    const { data, error } = await client.auth.exchangeCodeForSession(code);
    if (error || !data.user) throw new Error();
    form.hidden = true;
    signOut.hidden = false;
    status.textContent = 'Google sign-in succeeded. Confirm the user in the rehearsal Supabase Authentication → Users page.';
  } catch {
    sessionStorage.removeItem(authStorage);
    sessionStorage.removeItem(authStorage + '-code-verifier');
    status.textContent = 'Google sign-in could not complete. Start again in this tab.';
  }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  submit.disabled = true;
  const key = keyField.value.trim();
  try { client = connect(key); }
  catch (error) {
    status.textContent = error.message;
    submit.disabled = false;
    return;
  }
  try {
    sessionStorage.setItem(keyEntry, key);
    keyField.value = '';
    const { data, error } = await client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo, skipBrowserRedirect: true } });
    if (error || !data.url) throw new Error();
    location.assign(data.url);
  } catch {
    sessionStorage.removeItem(keyEntry);
    status.textContent = 'Google sign-in could not start. Check the project and try again.';
    submit.disabled = false;
  }
});

signOut.addEventListener('click', async () => {
  signOut.disabled = true;
  try { await client.auth.signOut({ scope: 'local' }); }
  finally {
    sessionStorage.removeItem(authStorage);
    sessionStorage.removeItem(authStorage + '-code-verifier');
    signOut.hidden = true;
    form.hidden = false;
    status.textContent = 'Local rehearsal session cleared.';
  }
});
