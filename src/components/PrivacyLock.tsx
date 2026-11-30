import { useState, type ReactNode } from 'react';
import { useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { pinHash } from '../lib/privateFiles';
import { isDemo } from '../lib/owner';

export default function PrivacyLock({ children }: { children: ReactNode }) {
  const { lock } = useOwnerPreferences();
  const owner = useOwnerStore(state => state.owner);
  const [unlocked, setUnlocked] = useState('');
  const [pin, setPin] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (!lock || unlocked === lock.hash) return children;
  const key = (isDemo ? 'expense-demo-lock-' : 'expense-lock-') + owner;

  async function unlock() {
    if (!lock || busy) return;
    setBusy(true);
    try {
      const attempt = JSON.parse(localStorage.getItem(key) ?? '{"count":0,"until":0}') as { count: number; until: number };
      const seconds = Math.ceil((attempt.until - Date.now()) / 1000);
      if (seconds > 0) { setMessage(`Try again in ${seconds} seconds.`); return; }
      if (await pinHash(pin, lock.salt) === lock.hash) {
        localStorage.removeItem(key);
        setUnlocked(lock.hash);
        setMessage('');
      } else {
        const count = attempt.count + 1;
        localStorage.setItem(key, JSON.stringify({ count, until: count < 5 ? 0 : Date.now() + Math.min(300, 15 * (count - 4)) * 1000 }));
        setMessage('Incorrect PIN.');
      }
    } catch { setMessage('Could not unlock this workspace.'); }
    finally { setPin(''); setBusy(false); }
  }

  return <main className="phase-page"><h1>Expense Tracker is locked</h1>
    <form className="phase-card" onSubmit={event => { event.preventDefault(); void unlock(); }}>
      <label>PIN <input className="phase-field mt-2" type="password" pattern="[0-9]{6,12}" inputMode="numeric" autoComplete="off" required value={pin} onChange={event => setPin(event.target.value)} /></label>
      <button className="phase-save" disabled={busy}>Unlock</button>
      {message && <p role="alert" className="mt-2">{message}</p>}
    </form>
  </main>;
}
