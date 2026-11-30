import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export function guardPilotMigration(migration, preflight, ownerHash) {
  assert.match(ownerHash, /^[a-f0-9]{64}$/);
  const start = /^begin;\s*set local lock_timeout = '3s';$/m;
  const end = /^commit;\s*$/m;
  assert.match(migration, start);
  assert.match(migration, end);

  const guard = `
-- Run the whole batch in one SQL Editor execution on the approved project.
begin isolation level repeatable read;
set local lock_timeout = '3s';
set local statement_timeout = '15s';
set local search_path = pg_catalog;

do $pilot_preflight$
declare
  state record;
  failures text;
begin
  select * into strict state from (
${preflight}
  ) as preflight;
  failures := concat_ws(', ',
    case when state.backup_catalog_matches is not true then 'catalog' end,
    case when state.publication_matches is not true then 'publication' end,
    case when state.replication_role_matches is not true then 'replication role' end,
    case when state.owner_access_matches is not true or not exists (
      select 1 from expense_private.owner_account
      where encode(sha256(convert_to(user_id::text,'UTF8')),'hex')='${ownerHash}'
    ) then 'original owner' end,
    case when state.private_storage_matches is not true then 'private storage' end,
    case when state.receipt_objects_now is distinct from 0 or state.receipt_objects_in_backup is distinct from 0
      then 'receipt inventory changed' end);
  if failures <> '' then
    raise exception 'Pilot stopped before migration. Preflight failed: %', failures;
  end if;
end $pilot_preflight$;`.trimStart();

  const finish = `
do $pilot_postflight$
begin
  if (select count(*) from expense_private.workspace_members) <> 1
     or not exists (select 1 from expense_private.owner_account o
       join expense_private.workspace_members m on m.user_id=o.user_id and m.enabled)
     or not exists (select 1 from expense_private.workspace_registration where singleton and not open_to_google)
     or (select count(*) from pg_publication_tables where pubname='powersync') <> 18
     or not exists (select 1 from pg_publication_tables where pubname='powersync'
        and schemaname='expense_private' and tablename='workspace_members') then
    raise exception 'Pilot initialization did not preserve the owner-only state';
  end if;
end $pilot_postflight$;
commit;

select true as pilot_database_ready, true as enrollment_closed, true as owner_only;`;
  return migration.replace(start, () => guard).replace(end, () => finish.trimStart()) + '\n';
}

export function guardPilotEnrollment(enrollment, stateReport, { ownerAndTester = false } = {}) {
  const inspect = stateReport.match(/^do \$inspect_pilot\$[\s\S]+?^end \$inspect_pilot\$;$/m)?.[0];
  const checks = stateReport.match(/^with catalog as \([\s\S]+?^from state;$/m)?.[0];
  let enroll = enrollment.match(/^do \$\$[\s\S]+?^end \$\$;$/m)?.[0];
  assert.ok(inspect && checks && enroll && !stateReport.includes('{{'));
  if (ownerAndTester) {
    enroll = enroll
      .replace('owner_for_check uuid := null;', "owner_for_check uuid := '<OWNER_USER_A>'::uuid;")
      .replace("testers uuid[] := array['<TEST_USER_A>'::uuid, '<TEST_USER_B>'::uuid];", "testers uuid[] := array['<TEST_USER_B>'::uuid];")
      .replace("labels text[] := array['A', 'B'];", "labels text[] := array['B'];");
    assert.ok(enroll.includes('<OWNER_USER_A>') && enroll.includes("testers uuid[] := array['<TEST_USER_B>'::uuid];") &&
      enroll.includes("labels text[] := array['B'];") && !enroll.includes('<TEST_USER_A>'));
  }
  return `-- Run the whole batch in one execution on the approved project.
begin isolation level repeatable read;
set local lock_timeout = '3s';
set local statement_timeout = '15s';
set local search_path = pg_catalog;

-- Serialize the pilot check and enrollment with any concurrent enrollment change.
lock table expense_private.workspace_registration in share row exclusive mode;
${inspect}

do $enrollment_preflight$
declare audit_result record;
begin
  select * into strict audit_result from (
${checks.slice(0, -1)}
  ) as audit;
  if audit_result.pilot_database_verified is not true then
    raise exception 'Pilot enrollment stopped. Run the current read-only pilot state check.';
  end if;
end $enrollment_preflight$;

${enroll}
commit;

select true as pilot_accounts_enrolled, true as workspace_registration_closed;
`;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const prepared = new URL('../../.inplace-prepared/', import.meta.url);
  const [migration, report, hash, enrollment, state] = await Promise.all([
    readFile(new URL('./prepare-upgrade.sql', import.meta.url), 'utf8'),
    readFile(new URL('live-preflight.sql', prepared), 'utf8'),
    readFile(new URL('receipt-owner.sha256', prepared), 'utf8'),
    readFile(new URL('./allow-pilot.sql', import.meta.url), 'utf8'),
    readFile(new URL('pilot-state.sql', prepared), 'utf8'),
  ]);
  const preflight = report.match(/^with archived_catalog as \([\s\S]+?^from archived_catalog;$/m)?.[0];
  assert.ok(preflight && !preflight.includes('{{'), 'Generate the verified preflight before staging the pilot');
  await writeFile(new URL('pilot-database.sql', prepared), guardPilotMigration(migration, preflight.slice(0, -1), hash.trim()));
  await writeFile(new URL('pilot-enrollment.sql', prepared), guardPilotEnrollment(enrollment, state, { ownerAndTester: true }));
  console.log('Prepared guarded pilot migration and enrollment batches.');
}
