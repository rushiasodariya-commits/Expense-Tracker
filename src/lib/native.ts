import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { Observation } from './upi/model';

export const nativeAndroid = import.meta.env.MODE.startsWith('android-') && Capacitor.getPlatform() === 'android';
export const smsInboxTestAvailable = nativeAndroid && import.meta.env.MODE === 'android-demo';
export const androidCallback = 'com.expensetracker.rushiasodariya://auth/callback';
export const hdfcCaptureSource = 'com.snapwork.hdfc';

export const bankSmsApps = {
  'com.google.android.apps.messaging': 'Google Messages',
  'com.samsung.android.messaging': 'Samsung Messages',
} as const;

export const paymentApps = {
  'com.google.android.apps.nbu.paisa.user': 'Google Pay',
  'com.phonepe.app': 'PhonePe',
  'net.one97.paytm': 'Paytm',
  'in.org.npci.upiapp': 'BHIM',
  [hdfcCaptureSource]: 'HDFC Bank',
} as const;

export type CapturePreferences = {
  enabled: boolean;
  incoming: boolean;
  outgoing: boolean;
  suggestions: boolean;
  bankSms: boolean;
  sources: string[];
  accounts: Record<string, string>;
};

export type CaptureState = CapturePreferences & {
  permission: boolean;
  connected: boolean;
  signedIn: boolean;
  queued: number;
  storageProblem: boolean;
  bankSmsApp: keyof typeof bankSmsApps | null;
  defaultSmsAppDetected: boolean;
  lastNotification: {
    source: keyof typeof paymentApps;
    packageName: string;
    receivedAt: number;
    parsedStatus: Observation['status'] | null;
    direction: Observation['direction'] | null;
    queueState: 'queued' | 'duplicate' | 'synced' | 'skipped';
    reason: string | null;
  } | null;
};

export type NotificationSelfTestStatus = 'delivered' | 'listener_off' | 'notifications_off' | 'timed_out' | 'busy';

interface ExpenseNativePlugin {
  authGet(options: { key: string }): Promise<{ value: string | null }>;
  authSet(options: { key: string; value: string | null }): Promise<void>;
  openAuth(options: { url: string }): Promise<void>;
  takeAuthCode(): Promise<{ code?: string; failed?: boolean }>;
  bindOwner(options: { owner: string | null; expiresAt: number }): Promise<void>;
  captureState(options: { owner: string }): Promise<CaptureState>;
  configureCapture(options: CapturePreferences & { owner: string }): Promise<CaptureState>;
  notificationSettings(): Promise<void>;
  notificationSelfTest(): Promise<{ status: NotificationSelfTestStatus }>;
  queuedPayments(options: { owner: string; offset?: number }): Promise<{ events: unknown[] }>;
  acknowledgePayments(options: { owner: string; ids: string[] }): Promise<void>;
  clearCapture(options: { owner: string }): Promise<void>;
  addListener(event: 'authReturn' | 'captureChanged', listener: () => void): Promise<PluginListenerHandle>;
}

export const expenseNative = registerPlugin<ExpenseNativePlugin>('ExpenseNative');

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
