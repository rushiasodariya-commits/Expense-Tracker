import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export async function ownerStreamTemplate() {
  const personalSetup = await readFile(new URL('../../PRODUCTION_SETUP.md', import.meta.url), 'utf8');
  const template = personalSetup.match(/```yaml\r?\n([\s\S]+?)\r?\n```/)?.[1]?.replaceAll('\r\n', '\n');
  assert.ok(template?.includes('owner_ledger:'));
  return template;
}

export function renderInplaceStreams(template, owner = '<OWNER_AUTH_UUID>') {
  assert.ok(owner === '<OWNER_AUTH_UUID>' || /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(owner), 'Use the verified owner UUID');
  const ownerStream = template.replaceAll('<OWNER_AUTH_UUID>', owner).trimEnd();
  const queries = template.match(/^\s+- SELECT .*$/gm) ?? [];
  assert.equal(queries.length, 17);
  const memberQueries = queries.map(query => query.trimStart()
    .replace(/ AND ((?:budgets\.)?user_id) = '<OWNER_AUTH_UUID>'$/,
      ` AND $1 <> '${owner}' AND auth.parameter('role') = 'authenticated' AND auth.parameter('is_anonymous') = false AND auth.user_id() IN (SELECT user_id FROM expense_private.workspace_members WHERE enabled = true)`));
  assert.ok(memberQueries.every(query => query.includes('expense_private.workspace_members')));
  return `${ownerStream}\n  member_ledger:\n    auto_subscribe: true\n    queries:\n${memberQueries.map(query => '      ' + query).join('\n')}\n`;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const template = await ownerStreamTemplate();
  const output = new URL('../../.inplace-prepared/', import.meta.url);
  await mkdir(output, { recursive: true });
  await writeFile(new URL('sync-streams.yaml', output), renderInplaceStreams(template, process.argv[2]?.toLowerCase()));
  console.log('Prepared original owner stream and independent member stream in .inplace-prepared/sync-streams.yaml.');
}
