import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.expensetracker.rushiasodariya',
  appName: 'Expense Tracker',
  webDir: 'android-web',
  loggingBehavior: 'none',
  server: {
    hostname: 'localhost',
    androidScheme: 'https',
    cleartext: false,
  },
  android: { allowMixedContent: false, webContentsDebuggingEnabled: false },
};

export default config;
