# Phase 5D independent backend rehearsal

This packet documents the independent Supabase rehearsal with synthetic data. Project selection, Supabase enrollment, migrations and the PowerSync database connection have passed. Use the consolidated [Android readiness checklist](ANDROID_READINESS.md) for the remaining checkpoints.

## Step 1. Select the Supabase project

Create a new empty project named `expense-tracker-rehearsal` or identify an existing independent sandbox for review. Keep the Data API enabled with automatic table exposure off when offered. For an existing project, confirm its organization and project reference in the dashboard before any connection, then use the read-only [catalog preflight](preflight.sql) after approval. Compare migration versions, the account FK and publication membership against the schema in this repository. Check that the project is dedicated to this app and contains synthetic data only. An existing `.env.local` has entries for Supabase URL, anon key and PowerSync URL, but the presence of these settings does not verify their origin or compatibility. Leave that file in place.

## Prepared locally

Run `node supabase/rehearsal/prepare.mjs` to generate the SQL and stream files in `.phase5d-prepared`. The script never reads `.env.local` or contacts a service. It checks the exact legacy cron blocks it omits, the number of table queries, the owner predicates, and the table grant coverage. It prints a SHA-256 digest for each generated file.

| File | Purpose |
| --- | --- |
| `01-fresh-bootstrap.sql` | Wraps 00001–00003 in a transaction and excludes the legacy scheduled deletion and automatic subscription jobs. Use only on an empty independent project. |
| `02-owner-ledger.sql` | Wraps 00004 and owner enrollment in one transaction. Replace `<OWNER_AUTH_UUID>` locally with the user verified in the rehearsal project's Auth dashboard. A conflicting existing enrollment aborts. |
| `03-ledger-planning-and-grants.sql` | Wraps 00005–00009 in a transaction, including the private receipt bucket, integrity guards and explicit authenticated grants. |
| `04-fresh-powersync-publication.sql` | Creates the dedicated replication login and the explicit 17-table publication in one transaction. Use only on the verified rehearsal project after approval. Replace the password placeholder privately and keep the credential out of the repository. The batch stops if the role or publication already exists. |
| `sync-streams.yaml` | Uses the same 17 tables as the publication and requires both the validated JWT subject and the fixed owner UUID. Replace the placeholder locally before service validation. |

These SQL batches are for a fresh-project SQL Editor rehearsal. Executing them in the SQL Editor does not record Supabase CLI migration versions. Keep the file digests and migration record if approved later. An existing backend gets an individualized migration plan based on its verified history. [Production setup](../../PRODUCTION_SETUP.md)

## Later checkpoints

1. Review the independent project and obtain explicit approval before executing any SQL. Use the fresh bootstrap only after confirming the project is empty.
2. Set up the Google consent screen and browser OAuth client for the rehearsal account. Put the Google client secret only into Supabase Auth. Register the exact Supabase callback with Google and allow the exact localhost app URL in Supabase. For first sign-in before PowerSync exists, add `http://localhost:5178/` to the rehearsal project's Supabase redirect allowlist and run `node supabase/rehearsal/serve-auth-check.mjs`. Open the printed URL and paste only the rehearsal project's publishable key directly into the form. The helper uses the fixed rehearsal Auth endpoint and session storage. Check the new user in the Supabase Auth dashboard before enrolling it. Sign out of the helper and close its tab afterward. Disable new and anonymous signups after enrolling the owner and checking approved test-user access. [Supabase Google setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)
3. Review and approve the owner and planning migration batches. Check the catalog, expected grants and private Storage rules before adding PowerSync. Check a denied second test identity before enabling sync where possible.
4. Create and verify an independent PowerSync instance with the project's own authentication settings. Keep the dedicated replication credential on the service. Inspect publication membership, validate the stream with the real owner identifier locally, then compare owner and non-owner sync results. Browser-only settings belong in a separate rehearsal configuration after the services are verified. [PowerSync source database setup](https://docs.powersync.com/configuration/source-db/setup), [PowerSync stream queries](https://docs.powersync.com/sync/streams/queries)
5. Use a fresh browser profile and a synthetic expense, transfer, refund and receipt. Verify one sync replay, blocked access from a second identity, offline reload and receipt upload, download and deletion. Continue to actual records or hosting only after a separate approval.

## Dependency advisory gate

The initial scan identified Zod and fast-uri. Their patched versions are pinned by the updated lockfile. See the [QA report](../../docs/QA_REPORT.md) for the follow-up scan, remaining findings and test results. [Zod advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), [fast-uri advisory](https://github.com/advisories/GHSA-hrr3-gc8f-f4qj)
