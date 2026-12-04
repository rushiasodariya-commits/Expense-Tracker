import { spawn } from 'node:child_process';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';
import * as xlsx from 'xlsx';

function run(args, env = {}) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, args, { stdio: 'inherit', env: { ...process.env, ...env } });
    child.once('error', fail);
    child.once('exit', (code, signal) => code === 0 ? done() : fail(new Error(`${args[0]} exited with ${signal ?? code}`)));
  });
}

async function build(mode, env) {
  await run(['node_modules/vite/bin/vite.js', 'build', '--mode', mode, '--logLevel', 'warn'], { ...env, NODE_ENV: 'production' });
  await run(['supabase/multiuser/check-release.mjs', `--${mode}`], env);
}

const temporary = await mkdtemp(join(tmpdir(), 'expense-release-'));
const previewBuild = resolve('netlify-publish');
const previous = join(temporary, 'previous');
const workbook = join(temporary, 'synthetic.xlsx');
const oldCommit = '1'.repeat(40);
const newCommit = '2'.repeat(40);
const workbookData = xlsx.utils.book_new();
xlsx.utils.book_append_sheet(workbookData, xlsx.utils.aoa_to_sheet([
  ['Date', 'Description', 'Debit', 'Credit', 'Reference'],
  ['15/01/2025', 'Synthetic Transit', 84.61, '', 'FIXTURE-1'],
  ['16/01/2025', 'Synthetic Deposit', '', 20, 'FIXTURE-2'],
]), 'Synthetic');
try {
  await writeFile(workbook, xlsx.write(workbookData, { type: 'buffer', bookType: 'xlsx' }));
  await build('netlify-preview', { COMMIT_REF: newCommit });
  // The date-boundary test seeds transactions using the demo-only dev modules.
  const server = await createServer({ base: '/', mode: 'demo', server: { host: '127.0.0.1', port: 0 } });
  try {
    await server.listen();
    await run(['tests/balance-calendar-browser.mjs', `http://127.0.0.1:${server.httpServer.address().port}/`]);
  } finally {
    await server.close();
  }
  await run(['tests/redesign-browser.mjs', previewBuild, join(temporary, 'layouts'), 'demo']);
  await run(['tests/statement-files-browser.mjs', previewBuild]);

  await build('netlify-fixture', { EXPENSE_FIXTURE_COMMIT: oldCommit });
  await cp(previewBuild, previous, { recursive: true });
  await build('netlify-fixture', { EXPENSE_FIXTURE_COMMIT: newCommit });
  const fixtureEnv = {
    EXPENSE_CSP_BUILD: pathToFileURL(previewBuild + sep).href,
    EXPENSE_CSP_PREVIOUS: pathToFileURL(previous + sep).href,
    EXPENSE_CSP_WORKBOOK: pathToFileURL(workbook).href,
  };
  await run(['tests/inplace-csp-browser.mjs', '--upgrade', '--apply-update', '--upi'], fixtureEnv);
  await run(['tests/inplace-csp-browser.mjs', '--upgrade', '--mobile', '--upi'], fixtureEnv);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
