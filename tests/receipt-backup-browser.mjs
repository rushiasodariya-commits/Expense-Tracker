import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { chromium } from '../.multiuser-browser-qa/node_modules/playwright-core/index.mjs';

const origin = 'http://localhost:5178';
const project = 'https://vwstkkuydxioacskwwdk.supabase.co';
const owner = '00000000-0000-4000-8000-000000000001';
const name = '00000000-0000-4000-8000-000000000002.jpg';
const jpeg = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'mintcream' } }).jpeg().toBuffer();
const hash = createHash('sha256').update(jpeg).digest('hex');
const user = { id: owner, is_anonymous: false, identities: [{ provider: 'google' }] };
const expires = Math.floor(Date.now() / 1000) + 3600;
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = `${encode({ alg: 'HS256' })}.${encode({ sub: owner, exp: expires })}.fixture`;
const browser = await chromium.launch({ executablePath: process.env.EXPENSE_EDGE_PATH, headless: true });
try {
  const page = await browser.newPage();
  let listing = true;
  let canRead = true;
  let changed = false;
  let downloads = 0;
  await page.addInitScript(() => {
    window.backupFiles = new Map();
    function directory(prefix) {
      return {
        getDirectoryHandle: async name => directory(prefix + name + '/'),
        getFileHandle: async name => ({
          createWritable: async () => ({
            write: async content => window.backupFiles.set(prefix + name, new Blob([content])),
            close: async () => {},
            abort: async () => {},
          }),
          getFile: async () => window.backupFiles.get(prefix + name),
        }),
      };
    }
    window.showDirectoryPicker = async () => directory('');
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.origin === origin) {
      if (url.pathname === '/rehearsal-access-config.json') {
        return route.fulfill({ json: { project, publishableKey: 'sb_publishable_only_a_synthetic_fixture',
          ownerHash: createHash('sha256').update(owner).digest('hex') } });
      }
      return route.continue();
    }
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': '*',
    };
    if (url.origin !== project) return route.abort();
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
    switch (url.pathname) {
      case '/auth/v1/authorize':
        return route.fulfill({ status: 302, headers: { ...headers, location: origin + '/?code=synthetic' } });
      case '/auth/v1/token':
        return route.fulfill({ headers, json: { user, access_token: token, refresh_token: 'fixture', expires_at: expires, expires_in: 3600, token_type: 'bearer' } });
      case '/auth/v1/user':
        return route.fulfill({ headers, json: user });
      case '/rest/v1/rpc/is_expense_owner':
        return route.fulfill({ headers, json: canRead });
      case '/storage/v1/object/list/expense-receipts':
        assert.equal(route.request().postDataJSON().prefix, owner);
        return route.fulfill({ headers, json: listing ? [{ name, id: name, metadata: {
          size: jpeg.length, mimetype: 'image/jpeg',
        }, updated_at: changed ? 'changed' : 'original' }] : [] });
      case `/storage/v1/object/expense-receipts/${owner}/${name}`:
        downloads++;
        assert.equal(method, 'GET');
        assert.equal(route.request().headers().authorization, `Bearer ${token}`);
        return route.fulfill({ headers, body: jpeg, contentType: 'image/jpeg' });
      default:
        return route.abort();
    }
  });
  await page.goto(origin);
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await page.getByText('1 receipt files found.', { exact: false }).waitFor();
  const save = page.getByRole('button', { name: 'Choose folder and back up receipts' });
  await save.click();
  await page.getByText('Verified 1 receipt files.', { exact: false }).waitFor();
  const manifest = await page.evaluate(async () => {
    const file = [...window.backupFiles].find(([name]) => name.endsWith('/receipt-backup-manifest.json'));
    return JSON.parse(await file[1].text());
  });
  assert.deepEqual(manifest.files, [{ path: `${owner}/${name}`, size: jpeg.length, sha256: hash }]);
  assert.equal(downloads, 1);

  await page.reload();
  await page.getByText('1 receipt files found.', { exact: false }).waitFor();
  changed = true;
  await save.click();
  await page.getByText('Receipt backup did not finish.', { exact: false }).waitFor();
  assert.equal(downloads, 1);

  listing = false;
  await page.reload();
  await page.getByText('No receipt files found', { exact: false }).waitFor();
  assert.equal(await save.isEnabled(), false);

  canRead = false;
  await page.reload();
  await page.getByText('Could not check the owner’s private Storage folder.', { exact: false }).waitFor();
  assert.equal(await save.isEnabled(), false);
  console.log('Passed mocked owner sign-in, receipt JPEG download and SHA-256 manifest, inventory change, empty bucket and non-owner denial in Edge.');
} finally {
  await browser.close();
}
