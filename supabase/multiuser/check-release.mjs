import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { loadEnv } from 'vite';
import { fileURLToPath } from 'node:url';
import { cloudInPlaceEnvironment, cloudReleaseCommit, fixtureMode, fixtureProject, previewMode, productionMode, productionProject } from '../inplace/cloud-release.mjs';

const root = new URL('../../', import.meta.url);
const mode = process.argv[2]?.replace(/^--/, '') ?? 'multiuser';
const cloud = [productionMode, fixtureMode, previewMode].includes(mode);
const preview = mode === previewMode;
const inplace = mode === 'inplace' || mode === productionMode || mode === fixtureMode;
assert.ok(cloud || mode === 'inplace' || mode === 'multiuser', 'Unknown release validation mode');
const build = new URL(cloud ? 'netlify-publish/' : inplace ? '.inplace-app/' : '.multiuser-app/', root);
const env = preview ? {} : cloud ? cloudInPlaceEnvironment(mode) :
  loadEnv(mode, fileURLToPath(new URL(inplace ? '.phase5d-local/' : '.multiuser-local/', root)), 'VITE_');
const project = mode === fixtureMode ? fixtureProject : inplace ? productionProject : env.VITE_MULTIUSER_PROJECT_REF;
const endpoint = env.VITE_POWERSYNC_URL;
assert.ok(preview || (/^[a-z0-9]{20}$/.test(project ?? '') && (inplace || project !== productionProject) &&
  env.VITE_SUPABASE_URL?.replace(/\/$/, '') === `https://${project}.supabase.co` && /^sb_publishable_[A-Za-z0-9_-]+$/.test(env.VITE_SUPABASE_ANON_KEY ?? '') &&
  /^https:\/\/[a-z0-9-]+\.powersync\.journeyapps\.com\/?$/.test(endpoint ?? '')), 'Missing release configuration');

const read = name => readFile(new URL(name, build), 'utf8');
const [html, worker, manifestJson, privacy, files, assets] = await Promise.all([
  read('index.html'), read('sw.js'), read('manifest.webmanifest'), read('privacy.html'),
  readdir(build, { recursive: true }), readdir(new URL('assets/', build)),
]);
const manifest = JSON.parse(manifestJson);
assert.equal(manifest.display, 'standalone');
assert.equal(manifest.start_url, '/');
assert.equal(manifest.scope, '/');
assert.equal(manifest.share_target.action, 'receive-share');
assert.equal(manifest.share_target.method, 'POST');
assert.match(privacy, /id="privacy"/);
assert.ok(files.every(name => !name.split(/[/\\]/).some(part => part.startsWith('.')) &&
  !/(^|[/\\])verify\.(html|mjs)$|\.map$/i.test(name)), 'Unexpected private or debug file in build');

const links = [...html.matchAll(/(?:src|href)="\/([^"?#]+)"/g)].map(match => match[1]);
const precache = [...worker.matchAll(/(?:"url"|\burl)\s*:\s*"([^"?#]+)"/g)].map(match => match[1]);
const hasStatementWorker = precache.some(file => /\/parser\.worker-[\w-]+\.js$/.test(file));
assert.equal(hasStatementWorker, preview || env.VITE_STATEMENT_IMPORT_ENABLED === 'true',
  'Statement files are precached only when the verified release flag is enabled');
assert.ok(links.includes('manifest.webmanifest') && links.some(file => file.startsWith('assets/')) && precache.length > 0);
for (const size of ['192x192', '512x512']) assert.ok(manifest.icons.some(icon => icon.sizes === size));
for (const file of new Set([...links, ...precache, ...manifest.icons.map(icon => icon.src)])) {
  assert.ok((await stat(new URL(file, build))).isFile(), 'Missing local release asset');
}

const scripts = (await Promise.all(assets.filter(name => name.endsWith('.js')).map(name => read(`assets/${name}`)))).join('\n');
if (preview) {
  assert.ok(scripts.includes('expense-demo-preferences') && !/https:\/\/[a-z0-9]{20}\.supabase\.co|https:\/\/[a-z0-9-]+\.powersync\.journeyapps\.com|sb_publishable_[A-Za-z0-9_-]{12,}/.test(scripts),
    'The Deploy Preview must use only the synthetic demo workspace');
} else {
  assert.ok(scripts.includes(env.VITE_SUPABASE_URL) && scripts.includes(endpoint) && scripts.includes(env.VITE_SUPABASE_ANON_KEY) &&
    scripts.includes('expense_tracker_multiuser_'), 'Bundle does not match the configured shared workspace');
}
if (inplace) {
  for (const marker of ['expense_tracker_rehearsal.sqlite', 'expense-rehearsal-ui-settings', 'expense-rehearsal-preferences', 'server-verified']) {
    assert.ok(scripts.includes(marker), 'In-place release is missing an existing storage identifier');
  }
}
if (inplace || preview) {
  const headers = await read('_headers');
  const rules = headers.split(/\r?\n(?=\/)/);
  for (const resource of ['/', '/index.html', '/sw.js', '/manifest.webmanifest', '/expense-share.js']) {
    const rule = rules.find(section => section.split(/\r?\n/, 1)[0] === resource);
    assert.match(rule ?? '', /Cache-Control: no-cache, must-revalidate/);
  }
  if (cloud) {
    const releaseRule = rules.find(section => section.split(/\r?\n/, 1)[0] === '/release.json') ?? '';
    assert.match(releaseRule, /^\s*Cache-Control: no-store\s*$/m);
    assert.match(releaseRule, /^\s*Content-Type: application\/json\s*$/m);
  }
  assert.match(headers, /\/assets\/\*\s+Cache-Control: public, max-age=31536000, immutable/);
  const policy = headers.match(/^\s*Content-Security-Policy: (.+)$/m)?.[1];
  assert.ok(policy && !policy.includes('{{'), 'Missing resolved Content Security Policy');
  assert.match(policy, /(?:^|; )script-src 'self' 'wasm-unsafe-eval';/);
  const connections = policy.match(/(?:^|; )connect-src ([^;]+)/)?.[1].split(' ');
  const sync = preview ? undefined : new URL(endpoint);
  assert.deepEqual(connections, ["'self'", ...(sync ? [new URL(env.VITE_SUPABASE_URL).origin, sync.origin, 'wss://' + sync.host] : []),
    'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz']);
  const revision = createHash('sha256').update(headers).digest('hex').slice(0, 16);
  const refreshed = [...worker.matchAll(/(?:"url"|\burl)\s*:\s*"([^"]+)",\s*(?:"revision"|revision)\s*:\s*"[^"]*-([a-f0-9]{16})"/g)];
  for (const name of precache.filter(name => /\.(?:html|js|mjs)$/.test(name))) {
    assert.ok(refreshed.some(([, url, digest]) => name === url && digest === revision),
      'Offline document or JavaScript cache did not incorporate the policy revision');
  }
} else assert.ok(!scripts.includes(`https://${productionProject}.supabase.co`), 'Personal Supabase endpoint found in build');
if (cloud) {
  const commit = cloudReleaseCommit(mode);
  assert.deepEqual(JSON.parse(await read('release.json')), { commit, mode });
  assert.match(html, new RegExp(`name="expense-tracker-release" content="${commit}"`));
  assert.ok(!precache.includes('release.json') && precache.some(name => name.endsWith('.wasm')),
    'The deployment marker must be network-only and SQLite WASM must be available offline');
}
assert.ok(worker.includes('SKIP_WAITING') && scripts.includes('updateViaCache'), 'Missing service worker update controls');
assert.ok(!/sb_secret_[\w-]{12,}|postgres(?:ql)?:\/\/[^\s"']+:[^\s"']+@|-----BEGIN (?:\w+ )?PRIVATE KEY-----/.test(scripts), 'Possible server credential in build');

console.log(`Shared release assets verified. ${links.length} HTML references and ${precache.length} offline resources resolved.`);
