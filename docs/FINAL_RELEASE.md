# Final release checklist

The [GitHub and Netlify release guide](NETLIFY_DEPLOYMENT.md) covers the continuous deployment workflow. This guide records the manual release and backend readiness procedure used before the migration.

**For one Netlify upload, leave the current site online while you back up and verify Supabase. Build the enabled ZIP once after all six checks pass, then upload it.** Expense-Tracker-Netlify-import-disabled.zip is the verified fallback with statement import off. The flag is compiled into the application and service worker. A Netlify environment variable cannot enable import in an already built ZIP.

## 1. Back up the live site and database

1. In Netlify, open the existing **jovial-pie-81292d** project and click **Deploys**. Open the current **Published** deploy and save its deploy ID or detail URL. Save the current PowerSync configuration privately.
2. In Supabase, verify project ref **vwstkkuydxioacskwwdk**. Under **Database → Settings**, download its SSL root certificate. If you use Supabase’s IPv4 session pooler, click **Connect → Session pooler** and copy just the hostname. From the extracted source folder, run the following in PowerShell. Use your mounted encrypted drive and actual certificate path. Type the database password at the hidden prompt. Wait for the script to report archive readability and SHA-256 verification. [Supabase connection guide](https://supabase.com/docs/guides/database/psql)

~~~powershell
$env:Path = 'C:\Program Files\PostgreSQL\18\bin;' + $env:Path
New-Item -ItemType Directory -Path 'V:\Expense-Tracker-Final-Backup' -Force
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\supabase\inplace\backup-database.ps1 -BackupDirectory 'V:\Expense-Tracker-Final-Backup' -RootCertificate 'C:\path\to\supabase-ca.crt'
~~~

For a session pooler, append **-SessionPooler '<hostname from Connect>'** to the last command. Keep the .dump and .dump.sha256 together. Verify recovery in a fresh isolated PostgreSQL 17 environment with the corresponding Supabase roles and extensions before migration. Use the installed pg_restore client and target localhost explicitly. The example assumes a dedicated local instance on port 55432 and an empty expense_restore database. Substitute your local instance settings and the new dump filename.

~~~powershell
pg_restore --exit-on-error --single-transaction --no-owner --dbname 'host=127.0.0.1 port=55432 dbname=expense_restore user=postgres' 'V:\Expense-Tracker-Final-Backup\expense-tracker-YYYYMMDD-HHMMSS.dump'
~~~

If the local restore reports a missing role or extension, correct the isolated environment and retry there. The older in-place pilot rehearsal script expects the earlier pre-multi-user schema.

3. In **Supabase → SQL Editor → New query**, run the count below. If it is nonzero, open **Storage → expense-receipts** and back up the receipt objects separately to the encrypted drive with the folder paths intact. Compare the copied file count with the query result. The database archive contains Storage metadata. The object bytes need their own backup. [Supabase backup coverage](https://supabase.com/docs/guides/platform/backups)

~~~sql
select count(*) as receipt_objects
from storage.objects
where bucket_id = 'expense-receipts';
~~~

## 2. Apply and verify the migration

1. In the same project’s **SQL Editor → New query**, paste the entire [00010_statement_import_integrity.sql](../supabase/migrations/00010_statement_import_integrity.sql) file and click **Run** once. It owns its transaction. Run only 00010 on the already migrated multi-user workspace. A successful run can show **Success. No rows returned**. If an error or lock timeout appears, pause. If migration 00010 was already installed, go straight to the checks.
2. Open another **New query**, paste all of [readiness.sql](../supabase/statements/readiness.sql), and click **Run**. Require one row with **true** in all six columns.

| Column | What true confirms |
| --- | --- |
| transactions_private | Transaction RLS is enabled and anonymous users lack table read access. |
| statement_guard_installed | The statement posting guard is installed and enabled. |
| reference_index_ready | The unique statement reference index is valid. |
| transactions_published | PowerSync’s publication still includes transactions. |
| statement_uploads_guarded | The upload RPC includes the statement stale-write check. |
| reimbursement_guard_installed | The credit guard includes statement reimbursement handling. |

If any result is **false**, missing, or errors, keep the current deployment and feature setting. Check that sign-in, balances and **Synced** still work on the current release before building.

## 3. Enable and build once

From your working release folder, copy the existing local **.phase5d-local/.env** browser configuration to the same path inside the extracted source folder, if absent. The archive excludes that file. Keep it local. Run the following from the source folder **only after all six checks are true**.

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\supabase\statements\Build-Verified-Release.ps1 -ReadinessConfirmed
~~~

This builds locally, validates the PWA and CSP, and writes **Expense-Tracker-Netlify-import-enabled.zip** and its checksum in the source folder. The script supplies the build flag temporarily and uses the current configuration. It writes forward-slash ZIP paths on Windows and matches every archived file's SHA-256 to the build. If you have the verified enabled ZIP, use it directly.

## 4. Publish and check Android

1. Extract the **enabled** ZIP. In the same Netlify project, click **Deploys** and drag the folder containing **index.html**, **_headers** and **sw.js** into the deploy drop zone. Wait for **Published** on the existing URL. If automatic publishing is locked, open that deploy and click **Publish deploy**. [Netlify manual deployment](https://docs.netlify.com/deploy/create-deploys/)
2. Open the existing Expense Tracker icon on Android while online so the service worker can download the release. After it loads, close the installed app from Recents and close every browser tab on the same site. Reopen the existing icon online. The update activates after the previous version's windows are closed. Verify Home, History and Accounts and check the balance. Turn off networking, reopen once, then reconnect and wait for **Synced**. Keep the app installed and its browser storage intact.
3. Open **Accounts → Payment import → Statement import**. In your test account, preview the [synthetic CSV](../tests/fixtures/synthetic-statement.csv) and cancel, or use a disposable synthetic entry to check sync from a second device. Use your other account to confirm that the test account’s data is absent. Confirm an existing receipt still opens if the workspace has one.

The deploy preview can show the new sign-in screen before Google returns you to the main domain. Check the signed-in release on the existing production URL after publication.

The recovery ZIP passed 98 automated tests, lint, TypeScript, the production build and the dependency audit. The release verifier resolved all 111 Workbox precache entries. The browser served all 120 deployable files from the extracted ZIP and verified their bytes and content types. In a 390px touch viewport, a fresh test profile completed the simulated sign-in, offline statement import, reconnect upload and receipt OCR. An upgrade from the archived live deployment waited for the old tab to close, then reopened offline with its existing session and local data, parsed a synthetic XLSX and emptied the preserved upload queue on reconnect. The browser used synthetic records and mocked authentication and synchronization endpoints.

## 5. Roll back if a serious issue occurs

In Netlify, open **Deploys**, select the saved previously working deploy, then click **Publish deploy**. Reopen Android online to pick up the reverted frontend. Keep the database, sync queues and browser storage. The supplied fallback ZIP is available if you want the current interface with import disabled. [Netlify deploy rollback](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/)

Keep migration 00010 installed after statement use. If no statement has ever synced and every enabled build is out of service with its offline queues drained, [rollback-before-use.sql](../supabase/statements/rollback-before-use.sql) can remove the migration. It refuses while statement postings exist. Database restoration is a separate recovery operation. Verify the backup in isolation and reconcile later writes before using it.
