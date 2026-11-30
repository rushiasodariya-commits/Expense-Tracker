import type { AbstractPowerSyncDatabase } from '@powersync/web';
import { phaseThreeFields } from '../phaseThreeSchema';

const verifiedMarker = 'server-verified';
type WorkspaceStore = Pick<AbstractPowerSyncDatabase, 'getOptional' | 'writeTransaction'>;

export function workspaceAccessMode(online: boolean, response?: { data: unknown; error: unknown; status: number }) {
  if (!online || response?.status === 0) return 'offline';
  return response && !response.error && response.data === true ? 'verified' : 'denied';
}

export async function hasVerifiedWorkspace(store: Pick<WorkspaceStore, 'getOptional'>, owner: string) {
  return !!await store.getOptional('SELECT id FROM workspace_owner WHERE id=? AND user_id=?', [verifiedMarker, owner]);
}

export async function authorizeWorkspaceIn(store: WorkspaceStore, owner: string, mode: ReturnType<typeof workspaceAccessMode>) {
  if (mode === 'denied') return false;
  if (mode === 'offline') return hasVerifiedWorkspace(store, owner);
  return store.writeTransaction(async tx => {
    const marker = await tx.getOptional<{ user_id: string }>('SELECT user_id FROM workspace_owner WHERE id = ?', ['owner']);
    const verified = await tx.getOptional<{ user_id: string }>('SELECT user_id FROM workspace_owner WHERE id = ?', [verifiedMarker]);
    if ((marker && marker.user_id !== owner) || (verified && verified.user_id !== owner)) return false;
    if (marker && verified) return true;
    for (const table of ['accounts', 'categories', 'transactions', 'debts', 'budgets', 'user_settings', 'subscriptions', 'receipt_presets', 'transaction_trash', ...Object.keys(phaseThreeFields)]) {
      if (await tx.getOptional(`SELECT id FROM ${table} WHERE user_id IS NOT NULL AND user_id <> ? LIMIT 1`, [owner])) return false;
    }
    if (!marker) await tx.execute('INSERT INTO workspace_owner (id,user_id) VALUES (?,?)', ['owner', owner]);
    if (!verified) await tx.execute('INSERT INTO workspace_owner (id,user_id) VALUES (?,?)', [verifiedMarker, owner]);
    return true;
  });
}
