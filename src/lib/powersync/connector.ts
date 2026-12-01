import type { AbstractPowerSyncDatabase, CrudEntry, PowerSyncBackendConnector } from '@powersync/web';
import { backendConfigured, supabase } from '../supabase/client';
import { useOwnerStore } from '../ownerPreferences';

const flags = ['is_hidden', 'is_default_uncategorized', 'is_primary', 'is_active', 'has_seen_tutorial'];

function payload(entry: CrudEntry) {
  const data = { ...entry.opData };
  for (const key of flags) {
    if (data[key] === 0 || data[key] === 1) data[key] = data[key] === 1;
  }
  if (entry.table === 'user_settings') delete data.id;
  const previous = entry.previousValues?.note;
  const statement_previous_note = entry.table === 'transactions' && typeof previous === 'string' &&
    /\[stmt-batch:[^\]]+\]/.test(previous) ? previous : undefined;
  return { table: entry.table, op: entry.op, id: entry.id, data, ...(statement_previous_note ? { statement_previous_note } : {}) };
}

export class SupabaseConnector implements PowerSyncBackendConnector {
  private async authorizedSession() {
    const { data, error } = await supabase.auth.getSession();
    if (error || !data.session || data.session.user.id !== useOwnerStore.getState().owner) throw new Error('Sign in to the verified workspace before syncing.');
    return data.session;
  }

  async fetchCredentials() {
    const endpoint = import.meta.env.VITE_POWERSYNC_URL;
    if (!backendConfigured || !endpoint) throw new Error('Sync is unavailable.');
    return { endpoint, token: (await this.authorizedSession()).access_token };
  }

  async uploadData(database: AbstractPowerSyncDatabase) {
    const session = await this.authorizedSession();
    const transaction = await database.getNextCrudTransaction();
    if (!transaction) return;
    const changes = transaction.crud.map(payload);
    const requestId = (await database.getClientId()) + ':' + transaction.crud[0].clientId;
    const response = await supabase.rpc('apply_expense_changes', { request_id: requestId, changes })
      .setHeader('Authorization', `Bearer ${session.access_token}`);

    if (response.error) throw new Error('Sync could not apply this change. Local edits are still queued.');
    await transaction.complete();
  }
}
