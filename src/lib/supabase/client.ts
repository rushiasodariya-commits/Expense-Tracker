import { createClient } from '@supabase/supabase-js';
import { demoOwnerId, isDemo } from '../owner';
import { androidCallback, expenseNative, nativeAndroid, nativeAuthStorage } from '../native';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const backendConfigured = !isDemo && !!supabaseUrl && !!supabaseAnonKey && !!import.meta.env.VITE_POWERSYNC_URL;

export const supabase = createClient(
  backendConfigured ? supabaseUrl : 'https://placeholder.invalid',
  backendConfigured ? supabaseAnonKey : 'placeholder',
  { auth: {
    persistSession: backendConfigured,
    autoRefreshToken: backendConfigured,
    detectSessionInUrl: backendConfigured && !nativeAndroid,
    flowType: 'pkce',
    ...(nativeAndroid ? { storage: nativeAuthStorage } : {}),
  } }
);

export async function signInWithGoogle(selectAccount: boolean) {
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: nativeAndroid ? androidCallback : window.location.origin + window.location.pathname,
      skipBrowserRedirect: nativeAndroid,
      ...(selectAccount ? { queryParams: { prompt: 'select_account' } } : {}),
    },
  });
  if (error) throw error;
  if (nativeAndroid) {
    if (!data.url) throw new Error('The sign-in link is unavailable.');
    await expenseNative.openAuth({ url: data.url });
  }
}

export async function finishNativeSignIn() {
  if (!nativeAndroid || !backendConfigured) return;
  const { code, failed } = await expenseNative.takeAuthCode();
  if (failed) throw new Error('Google sign-in could not finish.');
  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) throw error;
  }
}

export async function getExpenseOwner() {
  if (isDemo) return demoOwnerId;
  if (!backendConfigured) return null;
  const { useOwnerStore } = await import('../ownerPreferences');
  return useOwnerStore.getState().owner || null;
}
