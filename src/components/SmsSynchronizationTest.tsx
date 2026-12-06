import { registerPlugin } from '@capacitor/core';
import { useEffect, useState } from 'react';

type Permission = 'required' | 'granted' | 'denied' | 'unavailable';
type Counts = { potential: number; debit: number; credit: number; unrecognized: number };

const smsTest = registerPlugin<{
  status(): Promise<{ permission: Permission }>;
  grant(): Promise<{ permission: Permission }>;
  scan(): Promise<Counts>;
}>('SmsInboxTest');

const permissionLabel: Record<Permission, string> = {
  required: 'Not granted',
  granted: 'Granted',
  denied: 'Denied or blocked by Android',
  unavailable: 'Unavailable in this build',
};

export default function SmsSynchronizationTest() {
  const [permission, setPermission] = useState<Permission | null>(null);
  const [busy, setBusy] = useState(false);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    async function refresh() {
      if (document.hidden) return;
      const state = await smsTest.status().catch(() => ({ permission: 'unavailable' as const }));
      if (!active) return;
      setPermission(state.permission);
      if (state.permission !== 'granted') setCounts(null);
    }
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  async function run(action: 'grant' | 'scan') {
    setBusy(true);
    setError('');
    setCounts(null);
    try {
      if (action === 'grant') setPermission((await smsTest.grant()).permission);
      else setCounts(await smsTest.scan());
    } catch (failure) {
      const permissionFailed = typeof failure === 'object' && failure !== null &&
        'code' in failure && failure.code === 'SMS_PERMISSION';
      setError(action === 'grant' ? 'Android could not request SMS permission.'
        : permissionFailed ? 'Android blocked SMS inbox access. Check SMS permission in Android Settings.'
          : 'Android could not read the SMS inbox on this device.');
      const state = await smsTest.status().catch(() => ({ permission: 'unavailable' as const }));
      setPermission(state.permission);
    } finally {
      setBusy(false);
    }
  }

  return <section className="phase-card tracking-panel" aria-labelledby="sms-sync-test">
    <h2 id="sms-sync-test">SMS Synchronization Test</h2>
    <p className="phase-muted">Scan up to 200 inbox messages from the last 30 days for HDFC Bank alerts.
      Only counts are shown. The scan runs on this device and creates no transactions.</p>
    <p role="status">SMS permission {permission ? permissionLabel[permission].toLowerCase() : 'is being checked'}</p>
    {permission === 'denied' && <p className="phase-muted">Check Android Settings → Apps → Expense Tracker →
      Permissions → SMS. If SMS is unavailable there, the installer or device policy may block it.</p>}
    <div className="tracking-actions">
      <button type="button" className="phase-chip"
        disabled={busy || permission === null || permission === 'granted' || permission === 'unavailable'}
        onClick={() => void run('grant')}>Grant SMS Permission</button>
      <button type="button" className="phase-chip" disabled={busy || permission !== 'granted'}
        onClick={() => void run('scan')}>Test SMS Scan</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {permission === 'granted' && counts && <dl className="phase-muted grid gap-2" aria-live="polite">
      <div><dt>Potential financial messages</dt><dd>{counts.potential}</dd></div>
      <div><dt>Recognized debits</dt><dd>{counts.debit}</dd></div>
      <div><dt>Recognized credits</dt><dd>{counts.credit}</dd></div>
      <div><dt>Unrecognized potential messages</dt><dd>{counts.unrecognized}</dd></div>
    </dl>}
  </section>;
}
