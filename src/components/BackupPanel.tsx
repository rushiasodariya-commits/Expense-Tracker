import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { useUIStore } from '../stores/useUIStore';
import { createBackup, ledgerCsv, previewRestore, restoreBackup, validateBackup } from '../lib/backup';
import { decryptBackup, downloadFile, encryptBackup, encryptedFile } from '../lib/privateFiles';
import { formatCurrency } from '../lib/utils';
import { localDate } from '../lib/ledger';

type Preview = { backup: ReturnType<typeof validateBackup>; plan: Awaited<ReturnType<typeof previewRestore>> };

export default function BackupPanel() {
  const owner = useOwnerStore(state => state.owner);
  const update = useOwnerStore(state => state.update);
  const preferences = useOwnerPreferences();
  const { currency, accentColor, defaultAccountId, setCurrency, setAccentColor, setDefaultAccountId } = useUIStore();
  const [password, setPassword] = useState('');
  const [confirmPlain, setConfirmPlain] = useState(false);
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<Preview>();
  const [restoreSettings, setRestoreSettings] = useState(false);
  const [recoveryStarted, setRecoveryStarted] = useState(false);
  const [recoverySaved, setRecoverySaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const client = useQueryClient();
  const snapshot = () => createBackup(owner, preferences, currency, accentColor, defaultAccountId);

  async function run(action: () => Promise<void>) {
    setMessage('');
    setBusy(true);
    try { await action(); }
    catch (error) { setMessage(error instanceof Error && error.name === 'Error' ? error.message : 'Could not complete this backup action.'); }
    finally { setBusy(false); }
  }

  async function downloadEncrypted(recovery = false) {
    const value = await snapshot();
    const sealed = await encryptBackup(JSON.stringify(value), password);
    downloadFile(`expense-${recovery ? 'pre-restore' : 'backup'}-${localDate()}.encrypted.json`, JSON.stringify(sealed), 'application/json');
    if (recovery) setRecoveryStarted(true);
    setMessage(recovery ? 'Recovery backup download started. Confirm once it is saved.' : 'Encrypted backup download started.');
  }

  async function openBackup() {
    if (!file) return;
    if (file.size > 64 * 1024 * 1024) throw new Error('This device supports opening backup files up to 64 MB.');
    const value: unknown = JSON.parse(await file.text());
    const raw: unknown = encryptedFile(value) ? JSON.parse(await decryptBackup(value, password)) : value;
    const backup = validateBackup(raw, owner);
    setPreview({ backup, plan: await previewRestore(owner, backup) });
    setRecoveryStarted(false);
    setRecoverySaved(false);
  }

  async function restore() {
    if (!preview || !recoverySaved) return;
    await restoreBackup(owner, preview.backup, preview.plan);
    if (restoreSettings) {
      const { currency: savedCurrency, accent, defaultAccount, ...savedPreferences } = preview.backup.settings;
      setCurrency(savedCurrency);
      setAccentColor(accent);
      setDefaultAccountId(defaultAccount);
      update(savedPreferences);
    }
    setPreview(undefined);
    setRecoveryStarted(false);
    setRecoverySaved(false);
    setPassword('');
    setMessage('Restore merged successfully. Existing IDs were kept.');
    await client.invalidateQueries();
  }

  return <section className="phase-card">
    <h2 className="font-semibold">Backup and restore</h2>
    <details className="settings-disclosure">
      <summary>What each export contains</summary>
      <p className="phase-muted">JSON includes planning records and local receipt files. The CSV lists ledger postings with separate personal spending, earned income, and cash columns.</p>
    </details>
    <label className="block mt-3">Backup password<input className="phase-field mt-1" type="password" autoComplete="off" value={password} onChange={event => setPassword(event.target.value)}
      placeholder="At least 12 characters for export" /></label>
    <div className="phase-actions">
      <button className="phase-chip" disabled={busy || password.length < 12} onClick={() => void run(() => downloadEncrypted())}>Download encrypted backup</button>
      <button className="phase-chip" disabled={busy} onClick={() => setConfirmPlain(!confirmPlain)}>Plain JSON or CSV</button>
    </div>
    {confirmPlain && <div className="phase-list-line"><p className="phase-negative">Plain files contain readable financial data. Anyone who gets the file can open it.</p>
      <div className="phase-actions">
        <button className="phase-chip" disabled={busy} onClick={() => void run(async () => {
          downloadFile(`expense-backup-${localDate()}.json`, JSON.stringify(await snapshot(), null, 2), 'application/json');
        })}>Download plain JSON</button>
        <button className="phase-chip" disabled={busy} onClick={() => void run(async () => {
          downloadFile(`expense-transactions-${localDate()}.csv`, await ledgerCsv(owner), 'text/csv;charset=utf-8');
        })}>Download transactions CSV</button>
      </div>
    </div>}
    <label className="block mt-3">Restore backup file<input type="file" accept=".json,application/json" className="phase-field mt-1" onChange={event => {
      setFile(event.target.files?.[0]); setPreview(undefined); setRecoveryStarted(false); setRecoverySaved(false);
    }} /></label>
    <button className="phase-chip mt-2" disabled={busy || !file} onClick={() => void run(openBackup)}>Preview restore</button>
    {preview && <div className="phase-list-line">
      <h3 className="font-semibold">Merge preview</h3>
      <p className="phase-muted">Available balance change · {formatCurrency(preview.plan.balanceImpact, currency)}</p>
      {preview.backup.attachments.files.some(row => !row.local) && <p className="phase-muted">
        {preview.backup.attachments.files.filter(row => !row.local).length} receipt file(s) are listed without their image bytes.</p>}
      <ul className="phase-muted">{preview.plan.counts.filter(count => count.add || count.existing).map(count =>
        <li key={count.name}>{count.name.replaceAll('_', ' ')} · {count.add} to add, {count.existing} kept</li>)}</ul>
      <label className="block py-2"><input type="checkbox" checked={restoreSettings} onChange={event => setRestoreSettings(event.target.checked)} /> Restore display and favorite preferences</label>
      <button className="phase-chip" disabled={busy || password.length < 12} onClick={() => void run(() => downloadEncrypted(true))}>Download recovery backup</button>
      <label className="block py-2"><input type="checkbox" disabled={!recoveryStarted} checked={recoverySaved} onChange={event => setRecoverySaved(event.target.checked)} /> I saved the encrypted recovery backup</label>
      <button className="phase-chip" disabled={busy || !recoverySaved} onClick={() => void run(restore)}>Confirm merge</button>
    </div>}
    {message && <p className="mt-2" role="status">{message}</p>}
  </section>;
}
