import { createHash } from 'node:crypto';

export const productionSite = 'jovial-pie-81292d';
export const productionProject = 'vwstkkuydxioacskwwdk';
export const fixtureProject = 'aaaaaaaaaaaaaaaaaaaa';
export const productionMode = 'netlify-inplace';
export const fixtureMode = 'netlify-fixture';
export const previewMode = 'netlify-preview';

// Fingerprint of the PowerSync origin independently verified against the published site's CSP.
const productionPowerSync = '3e138d77d6e0c486e2df61ef05b828dcf589383eba11de7bca3b014cc4f24a8a';

export function cloudReleaseCommit(mode) {
  const commit = mode === fixtureMode ? process.env.EXPENSE_FIXTURE_COMMIT : process.env.COMMIT_REF;
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error('A full Git commit is required for the release build.');
  return commit;
}

export function cloudInPlaceEnvironment(mode) {
  if (mode === fixtureMode) {
    return {
      VITE_SUPABASE_URL: `https://${fixtureProject}.supabase.co`,
      VITE_SUPABASE_ANON_KEY: 'sb_publishable_synthetic_test_fixture',
      VITE_POWERSYNC_URL: 'https://multiuser-fixture.powersync.journeyapps.com',
      VITE_STATEMENT_IMPORT_ENABLED: 'true',
    };
  }

  if (process.env.CONTEXT !== 'production' || process.env.SITE_NAME !== productionSite || process.env.BRANCH !== 'main') {
    throw new Error('The in-place cloud build requires main in the existing Netlify production project.');
  }
  return productionBrowserEnvironment();
}

export function productionBrowserEnvironment() {
  if (Object.keys(process.env).some(key => key.startsWith('VITE_'))) {
    throw new Error('Configure the approved EXPENSE_PRODUCTION_* build variables instead of VITE_ variables.');
  }
  const supabase = process.env.EXPENSE_PRODUCTION_SUPABASE_URL;
  const key = process.env.EXPENSE_PRODUCTION_SUPABASE_PUBLISHABLE_KEY;
  const sync = process.env.EXPENSE_PRODUCTION_POWERSYNC_URL;
  const statementImport = process.env.EXPENSE_PRODUCTION_STATEMENT_IMPORT_ENABLED;
  if (supabase !== `https://${productionProject}.supabase.co` || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key ?? '')) {
    throw new Error('Production requires the existing Supabase project and its browser publishable key.');
  }
  if (!/^https:\/\/[a-z0-9-]+\.powersync\.journeyapps\.com\/?$/.test(sync ?? '') ||
      createHash('sha256').update(new URL(sync).origin).digest('hex') !== productionPowerSync) {
    throw new Error('Production requires the PowerSync origin used by the currently published application.');
  }
  if (statementImport !== 'true') throw new Error('Production requires the existing statement-import feature to be enabled.');
  return {
    VITE_SUPABASE_URL: supabase,
    VITE_SUPABASE_ANON_KEY: key,
    VITE_POWERSYNC_URL: sync,
    VITE_STATEMENT_IMPORT_ENABLED: statementImport,
  };
}
