# Independent workspace setup

For the current migration order and production release gate, see [Production setup](PRODUCTION_SETUP.md). Phase 5 requires server owner verification and the transactional sync RPC.

Use **demo mode** for design and feature preview. It uses a separate SQLite database and skips backend initialization.

## Owner and database

1. Use an independent Supabase project. In a new project, review the original migration scripts (00001–00003) before applying them. Leave the two legacy cron scheduling blocks disabled during bootstrap. They include a hard-delete job and an example subscription endpoint. Apply only migrations missing from that project's migration history.
2. Configure Google in that project's Auth providers and configure its project callback in the OAuth provider. Allow the exact local or private HTTPS URL used to open the app as an Auth redirect. Admit your intended owner account through the Auth dashboard or a controlled first sign-in. Record the resulting Auth user UUID.
3. Back up the independent database. After owner approval, run `supabase/migrations/00004_phase_one_ledger.sql` inside an explicit SQL transaction in that project's SQL editor. In the same transaction, run the enrollment statement below with your verified Auth UUID, then commit. This migration gates authenticated table access on the enrolled owner. Keep the dashboard session available while verifying sign-in as the owner.

```sql
insert into expense_private.owner_account (user_id)
values ('<OWNER_AUTH_UUID>'::uuid);
```

4. Turn off public sign-ups once the owner is enrolled. Verify that the enrolled owner can read and write workspace data and a different authenticated user cannot. Leave permission checks enabled on the database.

The migration permits existing transfer types, adds a stable PowerSync ID for budget links, allows explicitly marked friend-paid expenses to have no bank account posting, adds owner/relationship checks for new writes, and provides a transactional sync RPC. Review the deployed schema before applying it. Some older installations used transaction `debt_id` values as transfer or split identifiers without a real debt row. Phase 1 reads those historical rows. Review queued legacy writes if the backend reports an invalid debt relationship. Do not rewrite historic IDs, timestamps or debt links based on assumptions.

## PowerSync

Connect a PowerSync instance to the independent project. Publish the nine financial tables used below, excluding the private enrollment and replay tables. Use one authenticated stream constrained to the enrolled Auth UUID. Replace every occurrence of `<OWNER_AUTH_UUID>` with the same owner UUID. The value is an identifier used for access control. Use the project's server-side configuration to restrict and validate the stream.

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
      - SELECT * FROM debts WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM transactions WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM budgets WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM subscriptions WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT * FROM receipt_presets WHERE user_id = auth.user_id() AND user_id = '<OWNER_AUTH_UUID>'
      - SELECT budget_categories.* FROM budget_categories JOIN budgets ON budget_categories.budget_id = budgets.id WHERE budgets.user_id = auth.user_id() AND budgets.user_id = '<OWNER_AUTH_UUID>'
```

Validate the stream on the independent instance before enabling it. Verify budget link IDs are stable, partial shared payments retry as a unit, and a non-owner token receives zero financial rows. The client keeps rejected changes queued. Save an encrypted backup and review the independent backend before changing migration or sync settings. [PowerSync stream query syntax](https://docs.powersync.com/sync/streams/queries)

## Local development and phone preview

Create the app's `.env.local` only when intentionally configuring an independent workspace. Use your own project's public browser configuration for `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` and `VITE_POWERSYNC_URL`. Do not put service credentials in any `VITE_*` variable. Leave any existing environment files in place until their provenance is known.

```powershell
npm.cmd ci
npm.cmd run dev -- --host 127.0.0.1 --port 5173 --strictPort
npm.cmd run build
```

First login and sync require a connection. After initial setup, the installable build can open its cached app shell and write to the local ledger offline. For a phone, use a private or access-controlled HTTPS origin and install using the browser's **Install app** or **Add to Home Screen** action. Authorize that exact redirect URL in the independent project. Private source hosting alone does not control who can access a hosted web page.

## Recovery on another device

1. In **Accounts → Backup and restore**, download the encrypted JSON and store it with its password separately.
2. Sign in to the **same owner** on the new device and finish the initial local sync when available.
3. Open the backup, enter its password and review the merge counts and available balance impact. Download the freshly generated encrypted recovery copy and confirm it was saved.
4. Confirm the merge. Existing entries with matching IDs stay intact. Review the balance, History, and sync status before continuing.

Version 2 backups contain receipt metadata, a manifest, and the available local image files. Use **Download private receipt** before exporting if a photo is available only in private storage and you want it included. Version 1 backups remain readable. Trash and drafts are local to a browser. The app PIN is a local screen lock. Encrypted backup files use their separate export password.

## Phase 2 activation

The demo includes all Phase 2 screens under **Accounts → Payment tools**. It is suitable for synthetic payment messages, screenshots, CSV, reconciliation and subscriptions.

After approving changes for the independent backend, back it up and review `00005_phase_two_subscriptions.sql` after `00004`. It adds nullable recurrence anchors and end timestamps, and prevents a competing confirmation from overwriting an identified payment. Verify the existing PowerSync subscription query includes the new columns. If the legacy `process-subscriptions` cron job was enabled on that project, disable it and verify it is stopped before using confirmed payments. Keep existing subscription and transaction rows. Legacy subscriptions take their current due date as the recurrence anchor when first confirmed.

Review `00006_phase_two_integrity.sql` next. It adds server-side guards for concurrent partial refunds and for multiple ledger postings linked to one subscription occurrence. Test simultaneous confirmations from two clients and verify that a rejected batch stays queued without advancing the subscription. Apply only after approval and verification on the independent backend.

The installed app can accept shares on supporting browsers. Open **Payment import**, enable incoming shares, and share synthetic text or a screenshot to test the handoff. The app opens an editable preview. Pasted messages and file selection are also available. Screenshot OCR runs in the browser and may need a first-time download of its recognition assets. [Chrome Web Share Target documentation](https://developer.chrome.com/docs/capabilities/web-apis/web-share-target)

## Phase 3 preview and independent setup

Run `npm.cmd run demo` and open `http://127.0.0.1:5173`. Use **Accounts → Payment tools** for Friends, Trips and events, Savings goals, and Expense calendar. The Home cards also open Friends. In History, open a transaction to attach, preview or remove a receipt. The demo keeps synthetic data and receipts on the current browser.

Migration `00007_phase_three_planning.sql` is prepared for an approved independent backend after migrations 00004–00006. Publish `friends`, `events`, `event_links`, `friend_legacy_links`, `shared_activity`, `savings_goals`, `savings_activity` and `receipts`. Add one owner-scoped query for each table to the existing `owner_ledger` stream, using the same owner restriction as the `accounts` query. Receipt bytes remain local until explicit private upload. The `receipt_files` table is local-only.

The migration prepares the `expense-receipts` private bucket. Verify that the enrolled owner can upload and download a test image under their own folder, a different account cannot access it, and a pending removal can be retried after reconnecting. The client stores retry status on-device. Remove attached receipts and complete any private cleanup before moving a transaction to Trash. Unlink it from its event if it has an active event link.

## Phase 4 reports and shortcuts

Phase 4 needs no schema or sync rule changes. Reports run on SQLite and export CSV files directly from the browser. The report calendar uses Kolkata dates. Daily averages divide net spending by all calendar days in the selected range. Add a merchant in Advanced Entry or confirm the merchant in a payment import to include it in the merchant breakdown.

The installable build includes Reports and History manifest shortcuts. They appear only on platforms that support PWA shortcuts. Use the bottom navigation on other browsers. The initial app load and real workspace enrollment need a connection. Reports work on device data after the app has cached its shell and opened its local workspace.
