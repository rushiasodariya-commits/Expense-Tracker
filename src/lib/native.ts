import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { Observation } from './upi/model';

export const nativeAndroid = import.meta.env.MODE.startsWith('android-') && Capacitor.getPlatform() === 'android';
export const androidCallback = 'com.expensetracker.rushiasodariya://auth/callback';
export const hdfcCaptureSource = 'com.snapwork.hdfc';

export const paymentApps = {
  'com.google.android.apps.nbu.paisa.user': 'Google Pay',
  'com.phonepe.app': 'PhonePe',
  'net.one97.paytm': 'Paytm',
  'in.org.npci.upiapp': 'BHIM',
  [hdfcCaptureSource]: 'HDFC Bank',
} as const;

export type CapturePreferences = {
  suggestions: boolean;
  accounts: Record<string, string>;
};

export type SmsStatus = {
  enabled: boolean;
  permission: boolean;
  queued: number;
  lastScan: number;
  lastUpload: number;
  uploaded: number;
  uncertain: number;
  error: string | null;
};

export const smsSync = registerPlugin<{
  status(options: { owner: string }): Promise<SmsStatus>;
  grant(options: { owner: string }): Promise<SmsStatus>;
  settings(): Promise<void>;
  configure(options: { owner: string; enabled: boolean }): Promise<SmsStatus>;
  sync(options: { owner: string }): Promise<SmsStatus>;
  preview(options: { owner: string; start: number; end: number; checkpoint: number }): Promise<{
    rows: Observation[]; checkpoint: number; more: boolean;
  }>;
  confirmPreview(options: { owner: string; ids: string[] }): Promise<SmsStatus>;
}>('SmsSync');

interface ExpenseNativePlugin {
  authGet(options: { key: string }): Promise<{ value: string | null }>;
  authSet(options: { key: string; value: string | null }): Promise<void>;
  openAuth(options: { url: string }): Promise<void>;
  takeAuthCode(): Promise<{ code?: string; failed?: boolean }>;
  bindOwner(options: { owner: string | null; expiresAt: number; url?: string; key?: string }): Promise<void>;
  captureState(options: { owner: string }): Promise<CapturePreferences>;
  configureCapture(options: CapturePreferences & { owner: string }): Promise<CapturePreferences>;
  queuedPayments(options: { owner: string; offset?: number }): Promise<{ events: unknown[] }>;
  acknowledgePayments(options: { owner: string; ids: string[] }): Promise<void>;
  clearCapture(options: { owner: string }): Promise<void>;
  addListener(event: 'authReturn' | 'captureChanged', listener: () => void): Promise<PluginListenerHandle>;
}

export const expenseNative = registerPlugin<ExpenseNativePlugin>('ExpenseNative');

export function bindAndroidWorkspace(owner: string | null, expiresAt: number, demo: boolean) {
  return expenseNative.bindOwner({ owner, expiresAt,
    url: owner && !demo ? import.meta.env.VITE_SUPABASE_URL : '',
    key: owner && !demo ? import.meta.env.VITE_SUPABASE_ANON_KEY : '',
  });
}

export const nativeAuthStorage = {
  async getItem(key: string) {
    return (await expenseNative.authGet({ key })).value;
  },
  async setItem(key: string, value: string) {
    await expenseNative.authSet({ key, value });
  },
  async removeItem(key: string) {
    await expenseNative.authSet({ key, value: null });
  },
};
