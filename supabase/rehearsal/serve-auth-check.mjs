import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createServer, loadEnv } from 'vite';

const rehearsalProject = 'https://vwstkkuydxioacskwwdk.supabase.co';
const envDirectory = fileURLToPath(new URL('../../.phase5d-local/', import.meta.url));
const accessOnly = process.argv.includes('--access');
const receiptBackup = process.argv.includes('--receipt-backup');
if (accessOnly && receiptBackup) throw new Error('Choose one local helper.');
const port = accessOnly ? 5181 : 5178;
const ownerHash = receiptBackup && (await readFile(new URL('../../.inplace-prepared/receipt-owner.sha256', import.meta.url), 'utf8')).trim();

function accessCheckConfig() {
  const { VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, VITE_POWERSYNC_URL } = loadEnv('rehearsal', envDirectory, 'VITE_');
  if (VITE_SUPABASE_URL?.replace(/\/$/, '') !== rehearsalProject ||
      !/^sb_publishable_[A-Za-z0-9_-]+$/.test(VITE_SUPABASE_ANON_KEY ?? '') ||
      !/^https:\/\/[a-z0-9-]+\.powersync\.journeyapps\.com\/?$/.test(VITE_POWERSYNC_URL ?? '')) {
    return null;
  }
  return { project: rehearsalProject, publishableKey: VITE_SUPABASE_ANON_KEY, syncEndpoint: VITE_POWERSYNC_URL };
}

const server = await createServer({
  configFile: false,
  envDir: false,
  publicDir: false,
  root: fileURLToPath(new URL(receiptBackup ? '../inplace/receipt-backup/' : './auth-check/', import.meta.url)),
  cacheDir: fileURLToPath(new URL('../../.phase5d-auth-cache/', import.meta.url)),
  server: { host: 'localhost', port, strictPort: true },
  plugins: accessOnly || receiptBackup ? [{ name: 'rehearsal-access-config', configureServer(vite) {
    vite.middlewares.use('/rehearsal-access-config.json', (request, response) => {
      if (request.method !== 'GET' || request.headers.host !== `localhost:${port}`) {
        response.writeHead(404).end();
        return;
      }
      const config = accessCheckConfig();
      response.setHeader('Content-Type', 'application/json');
      response.setHeader('Cache-Control', 'no-store');
      const publicConfig = receiptBackup && config
        ? { project: config.project, publishableKey: config.publishableKey, ownerHash } : config;
      response.writeHead(config ? 200 : 503).end(JSON.stringify(publicConfig));
    });
  } }] : [],
});
await server.listen();
console.log(accessOnly
  ? `Rehearsal access check: http://localhost:${port}/access.html`
  : `${receiptBackup ? 'Private receipt backup' : 'Rehearsal Google sign-in helper'}: http://localhost:${port}/`);
