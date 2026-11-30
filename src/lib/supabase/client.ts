import { createClient } from '@supabase/supabase-js';
import { demoOwnerId, isDemo } from '../owner';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const backendConfigured = !isDemo && !!supabaseUrl && !!supabaseAnonKey && !!import.meta.env.VITE_POWERSYNC_URL;

export const supabase = createClient(
  backendConfigured ? supabaseUrl : 'https://placeholder.invalid',
  backendConfigured ? supabaseAnonKey : 'placeholder',
  { auth: { persistSession: backendConfigured, autoRefreshToken: backendConfigured, detectSessionInUrl: backendConfigured, flowType: 'pkce' } }
);

export async function getExpenseOwner() {
  if (isDemo) return demoOwnerId;
  if (!backendConfigured) return null;
  const { useOwnerStore } = await import('../ownerPreferences');
  return useOwnerStore.getState().owner || null;
}
