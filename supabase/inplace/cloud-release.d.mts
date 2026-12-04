export const productionSite: string;
export const productionProject: string;
export const fixtureProject: string;
export const productionMode: 'netlify-inplace';
export const fixtureMode: 'netlify-fixture';
export const previewMode: 'netlify-preview';

export function cloudReleaseCommit(mode: string): string;
export function cloudInPlaceEnvironment(mode: string): {
  VITE_SUPABASE_URL: string;
  VITE_SUPABASE_ANON_KEY: string;
  VITE_POWERSYNC_URL: string;
  VITE_STATEMENT_IMPORT_ENABLED: 'true';
};
export function productionBrowserEnvironment(): ReturnType<typeof cloudInPlaceEnvironment>;
