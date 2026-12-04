import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { gzipSync } from 'node:zlib';

const fixturePlaywright = '../../.multiuser-browser-qa/node_modules/playwright-core/index.mjs';
const playwrightModule = process.env.EXPENSE_PLAYWRIGHT_MODULE || (existsSync(fixturePlaywright) ? fixturePlaywright : '');
const { chromium } = await import(playwrightModule ? pathToFileURL(resolve(playwrightModule)) : 'playwright-core');
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const executablePath = process.env.EXPENSE_EDGE_PATH || (existsSync(edge) ? edge : undefined);
const buildDirectories = { before: resolve(process.argv[2]), after: resolve(process.argv[3]) };
const output = resolve(process.argv[4] ?? '.phase5-statement-qa/after/dashboard-performance.json');
const policy = (await readFile('supabase/inplace/netlify-headers', 'utf8')).match(/^\s*Content-Security-Policy: (.+)$/m)[1].trim()
  .replaceAll(/\s+\{\{[A-Z_]+\}\}/g, '');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
// Maintain the app's regular base path; each revision is isolated by a new browser context.
const embedded = async revision => {
  const listener = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    const file = path === '/' ? 'index.html' : path.slice(1);
    try {
      assert.match(file, /^(?:assets\/)?[a-z0-9_.-]+$/i);
      const body = await readFile(resolve(buildDirectories[revision], file));
      response.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream', 'Content-Security-Policy': policy,
        'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  return listener;
};

const runs = { before: [], after: [] };
const listeners = {};
let browser;
try {
  [listeners.before, listeners.after] = await Promise.all([embedded('before'), embedded('after')]);
  browser = await chromium.launch({ executablePath,
    headless: true, args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  for (let run = -1; run < 5; run++) {
    for (const revision of run % 2 === 0 ? ['before', 'after'] : ['after', 'before']) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'en-IN',
        reducedMotion: 'reduce', serviceWorkers: 'block', colorScheme: 'dark' });
      try {
        await context.addInitScript(() => { Object.defineProperty(window, 'SharedWorker', { value: undefined }); });
        const page = await context.newPage();
        const network = new Set();
        page.on('request', request => {
          const url = new URL(request.url());
          if (url.protocol.startsWith('http')) network.add(url.href);
        });
        const revisionOrigin = `http://127.0.0.1:${listeners[revision].address().port}`;
        const start = performance.now();
        await page.goto(`${revisionOrigin}/#/`, { waitUntil: 'domcontentloaded' });
        await page.getByText('Canteen', { exact: true }).first().waitFor();
        const readyMs = Math.round(performance.now() - start);
        const paths = [...network].map(target => new URL(target)).map(url => { assert.equal(url.origin, revisionOrigin); return url.pathname; })
          .filter(pathname => /\.(?:m?js|css)$/.test(pathname));
        const sizes = await Promise.all(paths.map(async path => {
          const asset = await readFile(resolve(buildDirectories[revision], path.slice(1)));
          return { bytes: asset.length, gzipBytes: gzipSync(asset).length };
        }));
        if (run >= 0) runs[revision].push({ readyMs, jsCssBytes: sizes.reduce((sum, value) => sum + value.bytes, 0),
          jsCssGzipBytes: sizes.reduce((sum, value) => sum + value.gzipBytes, 0), assetCount: sizes.length });
      } finally { await context.close(); }
    }
  }
  const summary = Object.fromEntries(Object.entries(runs).map(([revision, samples]) => [revision, Object.fromEntries(Object.keys(samples[0]).map(key =>
    [key, samples.map(sample => sample[key]).sort((a, b) => a - b)[2]]))]));
  await writeFile(output, `${JSON.stringify({ method: 'Five cold local mobile dashboard navigations per revision, serial in alternating order, discarded warmup, synthetic balances, median ready when first seeded transaction visible. Service workers blocked to measure cold startup.', summary, runs }, null, 2)}\n`);
  console.log(JSON.stringify(summary));
} finally {
  await browser?.close();
  await Promise.all(Object.values(listeners).map(listener => new Promise(resolve => listener.close(resolve))));
}
