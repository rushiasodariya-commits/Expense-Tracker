export const isDemo = ['demo', 'android-demo', 'netlify-preview'].includes(import.meta.env.MODE);
export const isRehearsal = import.meta.env.MODE === 'rehearsal' || import.meta.env.MODE === 'inplace-legacy-fixture';
export const isInPlace = ['inplace', 'inplace-fixture', 'netlify-inplace', 'netlify-fixture'].includes(import.meta.env.MODE);
export const isMultiuser = ['multiuser', 'android-production'].includes(import.meta.env.MODE) || isInPlace;

// The startup session selects the browser workspace before the SQLite or UI stores load.
export let browserWorkspaceOwner: string | null = null;
export let useLegacyWorkspace = false;
export const rehearsalDatabaseName = 'expense_tracker_rehearsal.sqlite';
export function bindBrowserWorkspace(owner: string | undefined) {
  browserWorkspaceOwner = owner && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(owner) ? owner.toLowerCase() : null;
}
export function bindLegacyWorkspace(verified: boolean) {
  useLegacyWorkspace = isInPlace && verified;
}

export function uiSettingsKey() {
  if (useLegacyWorkspace) return 'expense-rehearsal-ui-settings';
  if (isMultiuser) return `expense-multiuser-ui-settings-${browserWorkspaceOwner ?? 'guest'}`;
  return isDemo ? 'expense-demo-ui-settings' : isRehearsal ? 'expense-rehearsal-ui-settings' : 'app-ui-settings';
}
export const demoOwnerId = '00000000-0000-4000-8000-000000000001';
