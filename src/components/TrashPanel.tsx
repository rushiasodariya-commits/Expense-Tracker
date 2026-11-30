import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { powerSync } from '../lib/powersync/db';
import { useOwnerPreferences, useOwnerStore } from '../lib/ownerPreferences';
import { groupPostings, refreshLedger, restoreTrash, type HistoryRow } from '../lib/transactions';

type TrashRow = { id: string; deleted_at: string; payload: string };

export default function TrashPanel() {
  const owner = useOwnerStore(state => state.owner);
  const { retentionDays } = useOwnerPreferences();
  const [confirmId, setConfirmId] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const client = useQueryClient();
  const trash = useQuery({
    queryKey: ['trash', owner],
    queryFn: () => powerSync.getAll<TrashRow>('SELECT id,deleted_at,payload FROM transaction_trash WHERE user_id=? ORDER BY deleted_at DESC', [owner]),
  });
  async function perform(id: string, permanently: boolean) {
    setBusy(true);
    try {
      if (permanently) await powerSync.execute('DELETE FROM transaction_trash WHERE id=? AND user_id=?', [id, owner]);
      else await restoreTrash(owner, id);
      setConfirmId('');
      setMessage(permanently ? 'Removed permanently.' : 'Transaction restored.');
      await refreshLedger(client);
    } catch { setMessage('Could not complete this action. Check whether the linked accounts and categories still exist.'); }
    finally { setBusy(false); }
  }
  return <section className="phase-card">
    <h2>Deleted transactions</h2>
    <p className="phase-muted">Trash is kept for {retentionDays} days on this device.</p>
    {trash.isPending ? <p className="phase-muted">Loading Trash…</p> : trash.isError ? <p role="alert">Could not load Trash.</p> : !trash.data.length ? <p>Trash is empty.</p> : null}
    {trash.data?.map(row => {
      const legs: HistoryRow[] = JSON.parse(row.payload);
      const group = groupPostings(legs)[0];
      return <div className="phase-list-line" key={row.id}><p>{group?.title ?? 'Transaction'}</p>
        <p className="phase-muted">{new Date(row.deleted_at).toLocaleDateString()} · {legs.length} postings</p>
        <div className="phase-actions"><button className="phase-chip" disabled={busy} onClick={() => void perform(row.id, false)}>Restore</button>
          <button className="phase-chip phase-negative" disabled={busy} onClick={() => setConfirmId(row.id)}>Delete permanently</button></div>
        {confirmId === row.id && <div className="phase-actions"><span>Permanently remove this entry from Trash?</span>
          <button className="phase-chip" onClick={() => setConfirmId('')}>Cancel</button>
          <button className="phase-chip phase-negative" disabled={busy} onClick={() => void perform(row.id, true)}>Confirm permanent deletion</button></div>}
      </div>;
    })}
    {message && <p role="status">{message}</p>}
  </section>;
}
