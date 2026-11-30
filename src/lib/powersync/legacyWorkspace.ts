import { PowerSyncDatabase } from '@powersync/web';
import { rehearsalDatabaseName } from '../owner';
import { AppSchema } from './schema';
import { hasVerifiedWorkspace } from './workspaceAccess';

export async function matchesLegacyWorkspace(owner: string) {
  const legacy = new PowerSyncDatabase({ schema: AppSchema, database: { dbFilename: rehearsalDatabaseName } });
  try {
    await legacy.init();
    return await hasVerifiedWorkspace(legacy, owner);
  } finally {
    // This handle only inspects the local marker. Leave any active old tab's sync alone.
    await legacy.close({ disconnect: false });
  }
}
