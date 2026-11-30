# Production setup for the independent workspace

The shared edition has a dedicated [multi-user setup and verification guide](supabase/multiuser/README.md).

Status as of 30 November 2026. The independent rehearsal database and PowerSync Development instance are connected. The owner verified online and offline expense sync, ledger totals and private receipt upload and download across two browser profiles. Read-only requests verified signed-out ledger and PowerSync denial. The user reported the private Netlify deployment at `https://deft-beijinho-e4cc12.netlify.app/`, and signed-out requests to the app, manifest and service worker returned HTTP 401. Hosted redirects, existing-object Storage denial, a real non-owner test and Android verification remain. See the [Android readiness checklist](supabase/rehearsal/ANDROID_READINESS.md) and [rehearsal packet](supabase/rehearsal/README.md).

## Local release checks

Use Node.js 24 or later from the folder with `package.json`. The demo and the configuration-free build ignore environment files.

```powershell
npm.cmd ci
npm.cmd test
npm.cmd run typecheck
npm.cmd run lint
$env:EXPENSE_TRACKER_CONFIG_FREE_BUILD='1'
npm.cmd run build -- --outDir .phase5-production
Remove-Item Env:EXPENSE_TRACKER_CONFIG_FREE_BUILD
npm.cmd run build -- --mode demo --outDir dist-demo
npm.cmd run preview -- --mode demo --outDir dist-demo --host 127.0.0.1 --port 4173 --strictPort
```

Open `http://127.0.0.1:4173/`. Wait for the app to finish opening and the service worker to take control before checking offline reload. `npm.cmd run demo` starts a quicker development preview at `http://127.0.0.1:5173/`.

## Enrollment and migration order

1. Use a separate Supabase project and a separate PowerSync instance for the owner workspace. Rehearse on independent infrastructure with synthetic data before allowing real records. Keep a verified database backup and encrypted browser export. Record the actual migration history and inspect the account, category and debt constraints, table grants, RLS policies, Storage policies, and cron jobs on the intended project.
2. For a clean project, review 00001–00003 in order and omit the two historical `cron.schedule` blocks in 00001 when bootstrapping. Leave the repository migration history intact. An existing project should apply only missing migrations after confirming schema compatibility. Legacy debt IDs sometimes represent old logical groups. Preserve those IDs and timestamps and review any rejected edit before attempting a correction.
3. Configure Google with the independent Supabase Auth callback in Google and allow the exact private preview origin and path in Supabase Auth. Enroll the intended person using the Auth dashboard or a controlled first sign-in. Confirm the Auth UUID before using it in any SQL. Disable public and anonymous sign-ups after enrollment and verify Google can still sign in as the enrolled owner. [Supabase Google sign-in](https://supabase.com/docs/guides/auth/social-sign-in/auth-google), [redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls), [sign-up settings](https://supabase.com/docs/guides/auth/general-configuration)
4. Apply 00004 in a reviewed SQL transaction, enrolling the verified owner before committing. If 00004 is already present, inspect the existing enrollment and reconcile it with the verified UUID. Stop if another owner is enrolled. The singleton record protects the independent workspace.

   ```sql
   insert into expense_private.owner_account (user_id)
   values ('<OWNER_AUTH_UUID>'::uuid);
   ```

5. Review 00005 through 00009 in order before requesting migration approval. Confirm both legacy jobs are absent or inactive before using confirmed subscription payments. Keep the retired subscription Edge Function disabled.

| Migration | Purpose and compatibility check |
| --- | --- |
| `00004_phase_one_ledger.sql` | Transfers, friend-paid ledger entries, stable budget-link IDs, owner restriction, and atomic sync. Confirm `is_expense_owner()` and `apply_expense_changes(text,jsonb)` exist and the enrolled user can call them. |
| `00005_phase_two_subscriptions.sql` | Recurrence anchors, end dates and confirmed occurrence protection. Keep existing subscription and transaction rows. |
| `00006_phase_two_integrity.sql` | Ordinary refund and subscription occurrence protections. Rehearse concurrent writes and rejected batches. |
| `00007_phase_three_planning.sql` | Friends, events, shared and savings journals, receipt metadata and private Storage. Update the publication and stream after the tables exist. |
| `00008_production_guards.sql` | Retires both legacy jobs. Guards referenced account deletion, protects the default category and private bucket, adds server checks for shared refunds and savings reservations, and keeps edits to missing records queued. Confirm the expected historical FK name before execution. Rehearse older backups with savings shortfalls and concurrent planning edits before acceptance. |
| `00009_authenticated_data_api.sql` | Gives the authenticated role the explicit table permissions needed by the transactional RPC and leaves anonymous access disabled on the app tables. RLS remains in force. New Supabase projects may omit default API grants. [Supabase Data API grant change](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically) |

The Phase 5 client requires an online `is_expense_owner()` success to bind an existing or new browser for the first time. Previously verified browsers can reopen their matching session offline. A denied owner check blocks access. A failed upload leaves the local batch queued. Do not substitute direct table writes for a missing sync RPC.

## PowerSync and private receipts

Configure logical replication and use a dedicated replication account on the independent database. Limit its read grants and the `powersync` publication to the application tables listed below. Keep database connection credentials on the service. Configure the instance to validate JWTs from this independent Supabase project. PowerSync read authorization comes from the stream predicates even when the source replication account can bypass RLS. [PowerSync source database setup](https://docs.powersync.com/configuration/source-db/setup), [PowerSync Sync Streams](https://docs.powersync.com/sync/streams/queries)

Replace every `<OWNER_AUTH_UUID>` with the same verified UUID. Validate the stream before activating it. Preserve the `user_settings` alias and budget link ID.

```yaml
config:
  edition: 3
streams:
  owner_ledger:
    auto_subscribe: true
    queries:
      - SELECT user_id AS id, user_id, base_currency, has_seen_tutorial, deleted_at, created_at FROM user_settings WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM accounts WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM categories WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM transactions WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM debts WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM budgets WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT budget_categories.* FROM budget_categories JOIN budgets ON budget_categories.budget_id = budgets.id WHERE budgets.user_id = auth.user_id() AND budgets.user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM subscriptions WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM receipt_presets WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM friends WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM events WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM event_links WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM friend_legacy_links WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM shared_activity WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM savings_goals WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM savings_activity WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM receipts WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
```

The `expense_private` tables, `receipt_files`, `transaction_trash` and `workspace_owner` stay out of the publication. The `expense-receipts` bucket must be private with JPEG writes capped at 2.5 MB. Verify the owner can upload, download and remove a synthetic file under `<OWNER_AUTH_UUID>/<RECEIPT_UUID>.jpg`. Verify these operations fail for an anonymous request and a second authenticated user. Files are uploaded only on request and downloaded using the signed-in session. A retry handles pending upload or removal. To include private images in an encrypted backup, download them to the browser before exporting. [Supabase Storage access control](https://supabase.com/docs/guides/storage/security/access-control)

## Release and phone installation after approval

Create `.env.local` with `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` and `VITE_POWERSYNC_URL` for the approved independent workspace. These are public browser settings. Store the database password, OAuth secret and service-role key in their respective server-side environments. Run `npm.cmd run build` with the configuration-free flag unset only when preparing an approved real-workspace build. Do not put secrets in a build or backup.

For a phone, provide a stable private or access-controlled HTTPS origin. A private repository alone does not restrict who can load published static files. Load through Chrome on Android or Safari on iPhone and choose **Install app** or **Add to Home Screen** when the browser offers it. Sign in while online and wait for one successful sync. Test on the installed app with airplane mode, then reconnect and confirm the edit reaches a second enrolled browser. Check keyboard and safe areas, receipt files, real share picker and manifest shortcuts. The PWA’s local PIN is a screen lock, and encrypted JSON backups use a separate password.

## Release gate and recovery

- Verify owner and denied second-user tests for Google Auth, REST RLS and PowerSync. Check all linked child tables and the receipt bucket. The app build, Auth enrollment, and a private page are separate controls.
- Verify atomic transfer, legacy debt repayment, ordinary and shared refund, competing subscription confirmations, and competing savings allocations from two enrolled test devices. Verify rejected requests keep their batch queued and a successful retry does not duplicate postings. Compare SQLite totals, server totals and a restored export.
- Verify receipt upload, download and cleanup, full OCR with a synthetic image, and a service-worker update with unsynced writes. OCR executes locally but may require a first download of English training data. Run a fresh dependency advisory scan with an available registry and check first-load performance on the target phone.
- Keep the pre-change backup, current encrypted browser export, migration list and observed queue state. If a migration rehearsal fails, roll the uncommitted transaction back. If an already committed upgrade fails, keep the queued records and use a reviewed forward correction or a verified backup restore in a separate workspace. Do not clear browser storage, drop financial rows or remove constraints merely to make a failed sync retry succeed.
