/// <reference types="vitest" />
import { defineConfig } from 'vitest/config';
import { loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import tailwindcss from '@tailwindcss/vite';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import path from 'path';
import { cloudInPlaceEnvironment, cloudReleaseCommit, fixtureMode, previewMode, productionBrowserEnvironment, productionMode, productionProject } from './supabase/inplace/cloud-release.mjs';

const getBasePath = () => {
  if (process.env.GITHUB_REPOSITORY) {
    const repoName = process.env.GITHUB_REPOSITORY.split('/')[1];
    // User pages (e.g. username.github.io) are served from root
    if (repoName.endsWith('.github.io')) return '/';
    return `/${repoName}/`;
  }
  return '/';
};

export default defineConfig(({ mode, command, isPreview }) => {
  const rehearsal = mode === 'rehearsal';
  const multiuser = mode === 'multiuser';
  const inplace = mode === 'inplace';
  const fixture = mode === 'inplace-fixture' || mode === 'inplace-legacy-fixture';
  const cloudInPlace = mode === productionMode || mode === fixtureMode;
  const cloudPreview = mode === previewMode;
  const androidProduction = mode === 'android-production';
  const android = androidProduction || mode === 'android-demo';
  const cloudBuild = command === 'build' && (cloudInPlace || cloudPreview);
  const release = cloudBuild ? cloudReleaseCommit(mode) : undefined;
  const cloudValues = androidProduction ? productionBrowserEnvironment() : cloudInPlace && !isPreview ? cloudInPlaceEnvironment(mode) : undefined;
  const personalBackend = rehearsal || inplace;
  const rehearsalEnv = path.resolve(import.meta.dirname, '.phase5d-local');
  const multiuserEnv = path.resolve(import.meta.dirname, '.multiuser-local');
  const fixtureEnv = path.resolve(import.meta.dirname, '.inplace-local');
  const envDir = fixture ? fixtureEnv : multiuser ? multiuserEnv : personalBackend ? rehearsalEnv :
    mode === 'demo' || mode === 'test' || cloudInPlace || cloudPreview || android || process.env.EXPENSE_TRACKER_CONFIG_FREE_BUILD === '1' ? false : undefined;
  let netlifyHeaders: string | undefined;
  if (personalBackend && !isPreview) {
    if (inplace && Object.keys(process.env).some(key => key.startsWith('VITE_'))) {
      throw new Error('In-place builds require the existing personal browser configuration without shell overrides.');
    }
    const values = loadEnv(mode, rehearsalEnv, 'VITE_');
    if (values.VITE_SUPABASE_URL?.replace(/\/$/, '') !== `https://${productionProject}.supabase.co`) {
      throw new Error('Rehearsal mode requires the verified rehearsal Supabase URL in .phase5d-local/.env.');
    }
    if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(values.VITE_SUPABASE_ANON_KEY ?? '')) {
      throw new Error('Rehearsal mode requires the project publishable key.');
    }
    if (inplace && Object.keys(values).some(key => !['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'VITE_POWERSYNC_URL', 'VITE_STATEMENT_IMPORT_ENABLED'].includes(key))) {
      throw new Error('Unexpected browser variable in the in-place configuration.');
    }
    let sync: URL;
    try { sync = new URL(values.VITE_POWERSYNC_URL ?? ''); }
    catch { throw new Error('Rehearsal mode requires the verified Development instance URL.'); }
    if (sync.protocol !== 'https:' || !/^[a-z0-9-]+\.powersync\.journeyapps\.com$/.test(sync.hostname) || sync.port ||
        sync.pathname !== '/' || sync.username || sync.password || sync.search || sync.hash) {
      throw new Error('Use the PowerSync Cloud Development instance URL from its dashboard, without credentials or a path.');
    }
    if (inplace && command === 'build') {
      netlifyHeaders = readFileSync(new URL('./supabase/inplace/netlify-headers', import.meta.url), 'utf8')
        .replace('{{SUPABASE_ORIGIN}}', new URL(values.VITE_SUPABASE_URL).origin)
        .replace('{{POWERSYNC_ORIGIN}}', sync.origin)
        .replace('{{POWERSYNC_WEBSOCKET}}', 'wss://' + sync.host);
    }
  }
  if (cloudBuild) {
    const connections = cloudValues ? [new URL(cloudValues.VITE_SUPABASE_URL).origin,
      new URL(cloudValues.VITE_POWERSYNC_URL).origin, `wss://${new URL(cloudValues.VITE_POWERSYNC_URL).host}`] : [];
    netlifyHeaders = readFileSync(new URL('./supabase/inplace/netlify-headers', import.meta.url), 'utf8')
      .replace(' {{SUPABASE_ORIGIN}} {{POWERSYNC_ORIGIN}} {{POWERSYNC_WEBSOCKET}}', connections.map(origin => ' ' + origin).join(''));
  }
  if (fixture && !isPreview) {
    const values = loadEnv(mode, fixtureEnv, 'VITE_');
    if (values.VITE_SUPABASE_URL !== 'https://aaaaaaaaaaaaaaaaaaaa.supabase.co' ||
        values.VITE_SUPABASE_ANON_KEY !== 'sb_publishable_synthetic_test_fixture' ||
        values.VITE_POWERSYNC_URL !== 'https://multiuser-fixture.powersync.journeyapps.com') {
      throw new Error('In-place fixture mode requires synthetic endpoints.');
    }
  }
  if (multiuser && !isPreview) {
    if (Object.keys(process.env).some(key => key.startsWith('VITE_'))) {
      throw new Error('Use the separate .multiuser-local environment files for shared builds. Remove VITE_ overrides from this shell.');
    }
    const values = loadEnv(mode, multiuserEnv, 'VITE_');
    const ref = values.VITE_MULTIUSER_PROJECT_REF;
    const endpoint = values.VITE_POWERSYNC_URL?.replace(/\/$/, '');
    const privateEnvFile = path.join(rehearsalEnv, '.env');
    const privateConfig = existsSync(privateEnvFile) ? readFileSync(privateEnvFile, 'utf8') : '';
    const privateEndpoint = parseEnv(privateConfig).VITE_POWERSYNC_URL?.replace(/\/$/, '');
    const sharedKeys = ['VITE_MULTIUSER_PROJECT_REF', 'VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'VITE_POWERSYNC_URL', 'VITE_STATEMENT_IMPORT_ENABLED'];
    if (!ref || !/^[a-z0-9]{20}$/.test(ref) || ref === productionProject ||
        values.VITE_SUPABASE_URL !== `https://${ref}.supabase.co` ||
        !/^sb_publishable_[A-Za-z0-9_-]+$/.test(values.VITE_SUPABASE_ANON_KEY ?? '') ||
        !endpoint || !/^https:\/\/[a-z0-9-]+\.powersync\.journeyapps\.com$/.test(endpoint) || endpoint === privateEndpoint ||
        Object.keys(values).some(key => !sharedKeys.includes(key))) {
      throw new Error('Multi-user mode requires the separate verified Supabase project and PowerSync instance in .multiuser-local/.env.');
    }
  }
  const headersRevision = netlifyHeaders && createHash('sha256').update(netlifyHeaders).digest('hex').slice(0, 16);
  const statementImport = mode === 'demo' || mode === 'android-demo' || cloudPreview || cloudValues?.VITE_STATEMENT_IMPORT_ENABLED === 'true' || (envDir !== false &&
    loadEnv(mode, envDir ?? import.meta.dirname, 'VITE_STATEMENT_IMPORT_ENABLED').VITE_STATEMENT_IMPORT_ENABLED === 'true');
  return {
  base: personalBackend || multiuser || fixture || cloudInPlace || cloudPreview || android ? '/' : getBasePath(),
  envDir,
  ...(cloudInPlace || cloudPreview || android ? { envPrefix: [] } : {}),
  define: {
    __STATEMENT_IMPORT_ENABLED__: JSON.stringify(statementImport),
    ...Object.fromEntries(Object.entries(cloudValues ?? {}).map(([key, value]) => [`import.meta.env.${key}`, JSON.stringify(value)])),
  },
  ...(cloudBuild ? { build: { outDir: 'netlify-publish', emptyOutDir: true } } : {}),
  ...(android ? { build: { outDir: 'android-web', emptyOutDir: true } } : {}),
  ...(rehearsal && command === 'build' ? { build: { outDir: '.phase5d-app' } } : {}),
  ...(multiuser && command === 'build' ? { build: { outDir: '.multiuser-app' } } : {}),
  ...(inplace && command === 'build' ? { build: { outDir: '.inplace-app' } } : {}),
  server: { watch: { ignored: ['**/.phase1-*/**', '**/.phase2-*/**', '**/.phase3-*/**', '**/.phase4-*/**', '**/.phase5-*/**', '**/.phase5d-*/**', '**/.multiuser-*/**', '**/.inplace-*/**'] } },
  plugins: [
    tailwindcss(),
    react(),
    (multiuser || inplace || fixture || cloudBuild || android) && {
      name: 'expense-tracker-release-files',
      transformIndexHtml() {
        if (android) {
          const connections = cloudValues ? [new URL(cloudValues.VITE_SUPABASE_URL).origin,
            new URL(cloudValues.VITE_POWERSYNC_URL).origin, 'wss://' + new URL(cloudValues.VITE_POWERSYNC_URL).host] : [];
          return [{ tag: 'meta', injectTo: 'head-prepend', attrs: { 'http-equiv': 'Content-Security-Policy', content:
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
            "worker-src 'self' blob:; connect-src 'self' blob: https://cdn.jsdelivr.net " + connections.join(' ') +
            "; object-src 'none'; base-uri 'self'; form-action 'none'" } }];
        }
        return release ? [{ tag: 'meta', attrs: { name: 'expense-tracker-release', content: release } }] : [];
      },
      async generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'privacy.html', source: await readFile(new URL('./supabase/multiuser/privacy.html', import.meta.url), 'utf8') });
        if (netlifyHeaders) this.emitFile({ type: 'asset', fileName: '_headers', source: netlifyHeaders });
        if (release) this.emitFile({ type: 'asset', fileName: 'release.json', source: JSON.stringify({ commit: release, mode }) + '\n' });
      },
    },
    !android && VitePWA({
      useCredentials: true,
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['favicon.svg', 'apple-touch-icon.jpg', 'logo.jpg'],
      manifest: {
        name: 'Expense Tracker',
        short_name: 'Expense Tracker',
        description: 'Offline-first progressive web app expense tracker',
        theme_color: '#080a09',
        background_color: '#080a09',
        display: 'standalone',
        shortcuts: [
          { name: 'Reports', url: './#/analytics', icons: [{ src: 'pwa-192x192.jpg', sizes: '192x192' }] },
          { name: 'History', url: './#/history', icons: [{ src: 'pwa-192x192.jpg', sizes: '192x192' }] },
        ],
        share_target: {
          action: 'receive-share', method: 'POST', enctype: 'multipart/form-data',
          params: { title: 'title', text: 'text', url: 'url', files: [{ name: 'image', accept: ['image/png', 'image/jpeg', 'image/webp'] }] },
        },
        icons: [
          {
            src: 'pwa-192x192.jpg',
            sizes: '192x192',
            type: 'image/jpeg',
          },
          {
            src: 'pwa-512x512.jpg',
            sizes: '512x512',
            type: 'image/jpeg',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        skipWaiting: false,
        clientsClaim: true,
        navigateFallbackDenylist: [/\/[^/?]+\.[a-z\d]+(?:\?|$)/i],
        importScripts: ['expense-share.js'],
        maximumFileSizeToCacheInBytes: 5000000,
        globPatterns: ['**/*.{js,mjs,wasm,css,html}'],
        // A policy change must refresh cached document and worker response headers on installed PWAs.
        manifestTransforms: headersRevision ? [async entries => ({
          manifest: entries.map(entry => /\.(?:html|js|mjs)$/.test(entry.url)
            ? { ...entry, revision: (entry.revision ?? '') + '-' + headersRevision }
            : entry),
        })] : [],
        globIgnores: ['**/tesseract-core-*.wasm-*.js', ...(!statementImport ? [
          '**/StatementImport-*', '**/parser.worker-*', '**/xlsx-*', '**/pdf-*', '**/pdf.worker.min-*',
        ] : [])],
        runtimeCaching: [{
          urlPattern: ({ sameOrigin, url }) => sameOrigin && /\/assets\/tesseract-core-[\w.-]+\.wasm-[\w-]+\.js$/.test(url.pathname),
          handler: 'CacheFirst',
          options: { cacheName: 'expense-ocr-core', expiration: { maxEntries: 2 } },
        }],
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  optimizeDeps: {
    exclude: ['@journeyapps/wa-sqlite'],
  },
  worker: {
    format: 'es',
  },
  test: {
    globals: true,
    environment: 'node',
  },
  };
});
