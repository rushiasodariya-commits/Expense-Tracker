import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, relative, resolve, sep } from 'node:path';
import sharp from 'sharp';

const beforeRoot = resolve(process.argv[2] ?? '.phase5-statement-qa/before');
const afterRoot = resolve(process.argv[3] ?? '.phase5-statement-qa/after');
const report = resolve(process.argv[4] ?? afterRoot, 'comparison.json');
const [before, after] = await Promise.all([beforeRoot, afterRoot].map(async directory => JSON.parse(await readFile(resolve(directory, 'measurements.json')))));
const rows = [];
for (const [device, { items: oldScreens }] of Object.entries(before.devices)) {
  for (const [key, initial] of Object.entries(oldScreens)) {
    const final = after.devices[device]?.items[key];
    assert.ok(final, `Missing comparison screen ${key}`);
    const file = `${basename(key)}.png`;
    const [oldImage, newImage] = await Promise.all([beforeRoot, afterRoot].map(directory => sharp(resolve(directory, file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })));
    assert.deepEqual([oldImage.info.width, oldImage.info.height], [newImage.info.width, newImage.info.height], `Unexpected viewport change for ${key}`);
    let changed = 0;
    for (let offset = 0; offset < oldImage.data.length; offset += 4) {
      if (Math.abs(oldImage.data[offset] - newImage.data[offset]) > 12 || Math.abs(oldImage.data[offset + 1] - newImage.data[offset + 1]) > 12 ||
        Math.abs(oldImage.data[offset + 2] - newImage.data[offset + 2]) > 12) changed++;
    }
    rows.push({ key, viewport: `${oldImage.info.width}x${oldImage.info.height}`, pixelsChanged: Number((changed * 100 / (oldImage.data.length / 4)).toFixed(2)),
      old: { height: initial.height, overflowPx: initial.overflowPx, readyMs: initial.readyMs, jsCssBytes: initial.jsCssBytes, navigation: initial.navigation, theme: initial.theme },
      new: { height: final.height, overflowPx: final.overflowPx, readyMs: final.readyMs, jsCssBytes: final.jsCssBytes, navigation: final.navigation, theme: final.theme } });
  }
}
const summary = {
  screenshots: rows.length,
  possibleLayoutRegressions: rows.filter(row => row.new.overflowPx > row.old.overflowPx || row.new.theme !== row.old.theme).map(row => row.key),
  cspBefore: Object.values(before.devices).flatMap(run => run.csp).length,
  cspAfter: Object.values(after.devices).flatMap(run => run.csp).length,
  externalRequestsAfter: after.remote,
  rows,
};
await writeFile(report, `${JSON.stringify(summary, null, 2)}\n`);
const gallery = resolve(dirname(report), 'comparison.html');
const imagePath = (root, name) => relative(dirname(gallery), resolve(root, `${name}.png`)).split(sep).map(encodeURIComponent).join('/');
const major = /-(?:dashboard|history|quick-entry|insights|settings|statement-review|statement-inbox|signin)$/;
await writeFile(gallery, `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Expense Tracker visual comparison</title>
<style>body{font:16px/1.5 system-ui;background:#121817;color:#e6f2ed;margin:24px auto;max-width:1300px;padding:0 16px}h1,h2{line-height:1.2}img{max-width:100%;max-height:70vh;border:1px solid #385047;border-radius:8px}a{color:#a9ebce}figure{margin:0}figcaption{margin-bottom:8px;font-weight:650}.pair{display:grid;grid-template-columns:1fr 1fr;gap:20px}section{padding:24px 0;border-top:1px solid #385047}</style>
<h1>Expense Tracker visual comparison</h1><p>${rows.length} matching screenshots from an isolated browser using synthetic data. <a href="${encodeURIComponent(basename(report))}">Download comparison metrics</a>.</p>
${rows.filter(row => major.test(row.key)).map(row => `<section><h2>${row.key.replaceAll('-', ' ')}</h2><div class="pair">
${[[beforeRoot, 'Before'], [afterRoot, 'After']].map(([root, name]) => `<figure><figcaption>${name}</figcaption><a href="${imagePath(root, row.key)}"><img src="${imagePath(root, row.key)}" loading="lazy" alt="${name}, ${row.key.replaceAll('-', ' ')}"></a></figure>`).join('')}</div></section>`).join('')}
<h2>All views</h2><ul>${rows.map(row => `<li>${row.key.replaceAll('-', ' ')} &middot; <a href="${imagePath(beforeRoot, row.key)}">Before</a> &middot; <a href="${imagePath(afterRoot, row.key)}">After</a></li>`).join('')}</ul></html>`);
console.log(`${rows.length} matched views. ${summary.possibleLayoutRegressions.length} possible overflow or theme regressions. CSP reports ${summary.cspBefore} before, ${summary.cspAfter} after.`);
