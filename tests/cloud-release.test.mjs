import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cloudInPlaceEnvironment, cloudReleaseCommit, fixtureMode, fixtureProject,
  previewMode, productionMode, productionProject, productionSite,
} from '../supabase/inplace/cloud-release.mjs';

afterEach(() => vi.unstubAllEnvs());

describe('Netlify production build settings', () => {
  beforeEach(() => {
    for (const name of Object.keys(process.env)) {
      if (name.startsWith('VITE_')) vi.stubEnv(name, undefined);
    }
    vi.stubEnv('CONTEXT', 'production');
    vi.stubEnv('SITE_NAME', productionSite);
    vi.stubEnv('BRANCH', 'main');
    vi.stubEnv('EXPENSE_PRODUCTION_SUPABASE_URL', `https://${productionProject}.supabase.co`);
    vi.stubEnv('EXPENSE_PRODUCTION_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_synthetic_test_fixture');
    vi.stubEnv('EXPENSE_PRODUCTION_POWERSYNC_URL', 'https://synthetic-release.powersync.journeyapps.com');
    vi.stubEnv('EXPENSE_PRODUCTION_STATEMENT_IMPORT_ENABLED', 'true');
  });

  it.each([
    ['CONTEXT', 'deploy-preview'],
    ['SITE_NAME', 'another-expense-project'],
    ['BRANCH', 'feature/synthetic'],
  ])('rejects a production build with %s=%s', (name, value) => {
    vi.stubEnv(name, value);
    expect(() => cloudInPlaceEnvironment(productionMode)).toThrow(/main in the existing Netlify production project/);
  });

  it('rejects a browser environment override', () => {
    vi.stubEnv('VITE_POWERSYNC_URL', 'https://example.invalid');
    expect(() => cloudInPlaceEnvironment(productionMode)).toThrow(/instead of VITE_/);
  });

  it('rejects a different Supabase project', () => {
    vi.stubEnv('EXPENSE_PRODUCTION_SUPABASE_URL', `https://${fixtureProject}.supabase.co`);
    expect(() => cloudInPlaceEnvironment(productionMode)).toThrow(/existing Supabase project/);
  });

  it('rejects an invalid browser key', () => {
    vi.stubEnv('EXPENSE_PRODUCTION_SUPABASE_PUBLISHABLE_KEY', 'invalid-test-key');
    expect(() => cloudInPlaceEnvironment(productionMode)).toThrow(/browser publishable key/);
  });

  it('rejects a valid PowerSync origin that belongs to another instance', () => {
    expect(() => cloudInPlaceEnvironment(productionMode)).toThrow(/PowerSync origin used by the currently published application/);
  });

  it('keeps fixture builds on synthetic endpoints even when production variables are present', () => {
    expect(cloudInPlaceEnvironment(fixtureMode)).toEqual({
      VITE_SUPABASE_URL: `https://${fixtureProject}.supabase.co`,
      VITE_SUPABASE_ANON_KEY: 'sb_publishable_synthetic_test_fixture',
      VITE_POWERSYNC_URL: 'https://multiuser-fixture.powersync.journeyapps.com',
      VITE_STATEMENT_IMPORT_ENABLED: 'true',
    });
  });
});

describe('release commit marker', () => {
  it('uses the full Netlify commit for preview and production and the fixture commit for local QA', () => {
    vi.stubEnv('COMMIT_REF', '1'.repeat(40));
    vi.stubEnv('EXPENSE_FIXTURE_COMMIT', '2'.repeat(40));
    expect(cloudReleaseCommit(previewMode)).toBe('1'.repeat(40));
    expect(cloudReleaseCommit(productionMode)).toBe('1'.repeat(40));
    expect(cloudReleaseCommit(fixtureMode)).toBe('2'.repeat(40));
  });

  it.each([undefined, 'abcdef0', 'x'.repeat(40)])('rejects an invalid release commit %s', commit => {
    vi.stubEnv('COMMIT_REF', commit);
    expect(() => cloudReleaseCommit(productionMode)).toThrow(/full Git commit/);
  });
});
