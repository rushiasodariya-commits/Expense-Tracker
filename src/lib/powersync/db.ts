import { PowerSyncDatabase } from '@powersync/web';
import { AppSchema } from './schema';
import { browserWorkspaceOwner, isDemo, isMultiuser, isRehearsal, rehearsalDatabaseName, useLegacyWorkspace } from '../owner';

export const powerSync = new PowerSyncDatabase({
  schema: AppSchema,
  database: {
    dbFilename: useLegacyWorkspace || isRehearsal ? rehearsalDatabaseName :
      isMultiuser ? `expense_tracker_multiuser_${browserWorkspaceOwner ?? 'guest'}.sqlite` :
      isDemo ? 'expense_tracker_demo.sqlite' : 'expense_tracker.sqlite'
  }
});

