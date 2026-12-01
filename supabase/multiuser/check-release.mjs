import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { loadEnv } from 'vite';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const inplace = process.argv.includes('--inplace');
const build = new URL(inplace ? '.inplace-app/' : '.multiuser-app/', root);
const mode = inplace ? 'inplace' : 'multiuser';
const env = loadEnv(mode, fileURLToPath(new URL(inplace ? '.phase5d-local/' : '.multiuser-local/', root)), 'VITE_');
const project = inplace ? 'vwstkkuydxioacskwwdk' : env.VITE_MULTIUSER_PROJECT_REF;
const endpoint = env.VITE_POWERSYNC_URL;
assert.ok(/^[a-z0-9]{20}$/.test(project ?? '') && (inplace || project !== 'vwstkkuydxioacskwwdk') &&
  env.VITE_SUPABASE_URL?.replace(/\/$/, '') === `https://${project}.supabase.co` && /^sb_publishable_/.test(env.VITE_SUPABASE_ANON_KEY ?? '') &&
  /^https:\/\/[a-z0-9-]+\.powersync\.journeyapps\.com\/?$/.test(endpoint ?? ''), 'Missing release configuration');

const read = name => readFile(new URL(name, build), 'utf8');
const [html, worker, manifestJson, privacy, files, assets] = await Promise.all([
  read('index.html'), read('sw.js'), read('manifest.webmanifest'), read('privacy.html'),
  readdir(build, { recursive: true }), readdir(new URL('assets/', build)),
]);
const manifest = JSON.parse(manifestJson);
assert.equal(manifest.display, 'standalone');
assert.equal(manifest.start_url, '/');
assert.equal(manifest.scope, '/');
assert.match(privacy, /id="privacy"/);
assert.ok(files.every(name => !name.split(/[/\\]/).some(part => part.startsWith('.')) &&
  !/(^|[/\\])verify\.(html|mjs)$|\.map$/i.test(name)), 'Unexpected private or debug file in build');

const links = [...html.matchAll(/(?:src|href)="\/([^"?#]+)"/g)].map(match => match[1]);
const precache = [...worker.matchAll(/\burl:"([^"?#]+)"/g)].map(match => match[1]);
assert.ok(links.includes('manifest.webmanifest') && links.some(file => file.startsWith('assets/')) && precache.length > 0);
for (const size of ['192x192', '512x512']) assert.ok(manifest.icons.some(icon => icon.sizes === size));
for (const file of new Set([...links, ...precache, ...manifest.icons.map(icon => icon.src)])) {
  assert.ok((await stat(new URL(file, build))).isFile(), 'Missing local release asset');
}

const scripts = (await Promise.all(assets.filter(name => name.endsWith('.js')).map(name => read(`assets/${name}`)))).join('\n');
assert.ok(scripts.includes(env.VITE_SUPABASE_URL) && scripts.includes(endpoint) && scripts.includes(env.VITE_SUPABASE_ANON_KEY) &&
  scripts.includes('expense_tracker_multiuser_'), 'Bundle does not match the configured shared workspace');
if (inplace) {
  for (const marker of ['expense_tracker_rehearsal.sqlite', 'expense-rehearsal-ui-settings', 'expense-rehearsal-preferences', 'server-verified']) {
    assert.ok(scripts.includes(marker), 'In-place release is missing an existing storage identifier');
  }
  const headers = await read('_headers');
  assert.match(headers, /\/sw\.js\s+Cache-Control: no-cache/);
  const policy = headers.match(/^\s*Content-Security-Policy: (.+)$/m)?.[1];
  assert.ok(policy && !policy.includes('{{'), 'Missing resolved Content Security Policy');
  assert.match(policy, /(?:^|; )script-src 'self' 'wasm-unsafe-eval';/);
  const sync = new URL(endpoint);
  const connections = policy.match(/(?:^|; )connect-src ([^;]+)/)?.[1].split(' ');
  assert.deepEqual(connections, ["'self'", new URL(env.VITE_SUPABASE_URL).origin, sync.origin, 'wss://' + sync.host,
    'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz']);
  const revision = createHash('sha256').update(headers).digest('hex').slice(0, 16);
  const refreshed = [...worker.matchAll(/url:"([^"]+)",revision:"[^"]*-([a-f0-9]{16})"/g)];
  for (const name of precache.filter(name => /\.(?:html|js|mjs)$/.test(name))) {
    assert.ok(refreshed.some(([, url, digest]) => name === url && digest === revision),
      'Offline document or JavaScript cache did not incorporate the policy revision');
  }
} else assert.ok(!scripts.includes('https://vwstkkuydxioacskwwdk.supabase.co'), 'Personal Supabase endpoint found in build');
assert.ok(!/sb_secret_[\w-]{12,}|postgres(?:ql)?:\/\/[^\s"']+:[^\s"']+@|-----BEGIN (?:\w+ )?PRIVATE KEY-----/.test(scripts), 'Possible server credential in build');

console.log(`Shared release assets verified. ${links.length} HTML references and ${precache.length} offline resources resolved.`);
