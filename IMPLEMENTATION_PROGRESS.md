# Expense Tracker implementation progress

## Android UPI release

### Expense Tracker 2.0.5 release

The owner verified incoming and outgoing UPI alerts and the Transaction Inbox on a Samsung phone. The signed Android `20005` build is from `3dc19b0` and uses the existing release signer. Its SHA-256 is `aac9e13dc127e4cbde9b2f9dd66eab94e144c639ef5444597059065ac2d0a53d`. Android 15 accepted the signed update over `20004` and retained notification access. [Release and installation](docs/ANDROID_UPI_RELEASE.md) · [Tracking test matrix](docs/AUTOMATIC_TRACKING_TEST_MATRIX.md)

Supabase recorded `00013_preserve_upi_bank_evidence` as `20261205182237`. The release checks preserved aggregate financial and Inbox fingerprints, the existing policies and the active PowerSync publication. A rolled-back synthetic probe verified that a matching app failure leaves HDFC evidence available for review, ingestion creates no ledger posting, and a second user cannot read or upload into the first workspace. The earlier migrations remain recorded. An encrypted schema rollback checkpoint and the existing encrypted data archive are preserved separately from source control.

Updated 4 December 2026. Development branch is `feature/android-upi-inbox`. The rollback checkpoint is `b270f7a8d9cf4f238b67f16a9008c3b0c699d351`. GitHub default branch and the live Netlify release marker both reported that commit. The marker returned HTTP 200 and `Cache-Control: no-store`. GitHub's Netlify integration and branch deployment checks are already configured.

| Block | Status |
| --- | --- |
| 1. Baseline and Android | Android preview and release candidate compiled. Native unit tests and Android lint passed. Google sign-in on a handset still needs verification. |
| 2. Capture and Inbox | App allow-list, opt-in controls, encrypted local queue, payment-status transitions, and web and Android inbox are implemented. PostgreSQL fixtures passed capture replay, owner isolation and out-of-order reversal cases. |
| 3. Classification and sync | PostgreSQL fixtures validate repeat confirmation, statement deduplication, paise allocation, settlement, late reversal, provisional debit reclassification, partial refunds, transfers and loan recovery. |
| 4. Release | Signed APKs and checksums are in `android-artifacts/`. Local checks passed lint, TypeScript, 127 Vitest tests, Android lint and 10 parser tests, PostgreSQL rehearsals and the npm audit. Desktop and mobile browser fixtures passed inbox review, offline PWA upgrade and a desktop rollback. |

The verified React checkout uses Supabase Google PKCE, owner-specific PowerSync SQLite stores, an atomic ledger upload RPC, separate shared cash and personal postings, loan and refund workflows, and statement identity metadata. The current dashboard uses `src/design-system.css`, and the Netlify build keeps the established PWA cache and storage scope.

The native app has a separate application ID and wraps the same React sources. Its local assets ship with the APK. Google opens in the device browser and returns a PKCE authorization code. Android auth storage and capture storage use Android Keystore encryption. The installation uses its own local workspace and reconnects to the same authenticated Supabase workspace.

The baseline passed lint, TypeScript, 116 unit tests, the fresh and in-place PostgreSQL rehearsals, and the statement integrity suite. The synthetic Netlify fixture build resolved 110 offline resources. The npm audit passed after pinning the Capacitor CLI's tar dependency to a patched version.

Migrations 00011 and 00012 add an owner-scoped inbox, replay IDs, authenticated review endpoints and atomic confirmation of existing ledger records. Production still runs `b270f7a`. Owner-authorized Supabase access is required for the hosted migration rehearsal, production changes and exact Android OAuth callback. Physical-device capture, permission revocation and background behavior await a handset.

The feature checkpoints are `1256d7f` for Android, `6b54c4d` for the inbox and ledger, and `b1bdfd9` for late-debit correction, regression fixtures, signing and the [Android release runbook](docs/ANDROID_UPI_RELEASE.md). The browser checkpoint preserves the same app sources and records the verified Home-to-Inbox path. The release signer uses the Windows account’s encrypted signing store. APK alignment, signature, package and version checks passed.

| Artifact | SHA-256 |
| --- | --- |
| `Expense-Tracker-2.0.0-release-candidate.apk` | `fb8ddd6865676f438d8241d09f6d035f1bc6b13ada0fee695f35503264c98930` |
| `Expense-Tracker-2.0.0-preview.apk` | `9251c8d22bfae4fe855de0df72f9d1269a9fd8fc2663ff09f233fda92bff5ae0` |
| Release signer certificate | `52c68231681f1147529e9d4c268a254f464d3752beb84376d49d043cb9cf18a0` |

The local Netlify production build passed the release validator with 115 offline resources. The live release marker reported `b270f7a`, returned HTTP 200 with `no-store`, and the existing Supabase project reported Google sign-in enabled. Browser fixtures cover database and session retention, a queued offline write, and the reviewed ₹1,200 split into ₹350 personal expense and ₹850 receivables. [Draft PR #4](https://github.com/rushiasodariya-commits/Expense-Tracker/pull/4) includes the tested source. The [Netlify Deploy Preview](https://deploy-preview-4--jovial-pie-81292d.netlify.app/release.json) served the matching `8d222f5` checkpoint. The first Android Actions run found no SDK manager on the hosted image. The workflow now installs the checksum-verified command-line tools and required SDK components.

Next release steps are to verify the draft PR and Netlify preview, run the hosted backend rehearsal, then confirm Android Google sign-in and the physical-device checklist. The tested native toolchain is Java 21, Gradle 8.14.3, SDK 36 and Build Tools 35.0.0 and 36.0.0. Keep production publishing and general APK distribution pending until those checks pass.

## Previous release history

Last updated 30 November 2026.

| Phase | Status | Scope |
| --- | --- | --- |
| 1 | Implemented and tested locally | Reference-led Home and Quick Entry, daily History and favorites, ledger correctness, privacy, and data protection |
| 2 | Implemented and tested locally | UPI/bank message import, local categorization, duplicate review, reconciliation, and subscription management |
| 3 | Implemented and tested locally | Dedicated friends ledger and sharing, trips, savings goals, expense calendar, and receipt attachments |
| 4 | Implemented and tested locally | Monthly and annual reports, merchant and payment breakdowns, heatmaps, automatic insights, widget customization, and polish |
| 5 | Local audit complete. Backend approval pending | Ledger corrections, startup authorization, migration safeguards, accessibility, performance, and final regression checks |
| 5D | Private Netlify deployment reported and its signed-out access gate verified | Hosted OAuth redirects, known-object Storage denial, real non-owner access, and Android verification remain |

## Phase 1 completed

- Replaced the existing Home layout with the approved mint and forest design, current monthly totals, budget thresholds, net friend balances, category shortcuts, logical recent transactions, and fixed mobile navigation. Added a centered desktop layout, dark/light/system theme, and optional widget controls.
- Added a full-screen, keyboard-accessible Quick Entry keypad. It uses actual category and account IDs, persists the owner’s draft, saves to SQLite in paise, triggers immediate ledger refresh, and offers Undo and Advanced handoff. Payment method is separate from the balance account.
- Added searchable History with combined amount, date, category, account, friend, tag, type, group, and payment method filters. Includes sort and date subtotals, grouped detail, edit and duplicate actions, confirmed bulk actions, and local Trash with restoration and retention.
- Added configurable favorite templates, category pins, recent note suggestions, amount masking, an optional rate-limited local PIN, and supported keypad haptics.
- Added versioned JSON, guarded plain downloads, formula-safe CSV, password-encrypted backup, restore preview and backup-before-merge. Tested encrypted download and merge in the demo.
- Kept cash activity separate from earned income and personal spend. Home, budgets and Insights use common spending rules. Local validation covers transfer legs, loan repayments, friend-paid shares, refunds, hidden accounts and local month boundaries. Existing CSV import, receipt presets, OCR entry and other Advanced options remain accessible.
- Prepared 00004 as an unapplied migration for independent hosting with owner enrollment, transfer and friend-paid constraints, stable budget link IDs, and transactional replay-safe uploads.

## Architecture and data decisions

- Reused React, TypeScript, HashRouter, Zustand, TanStack Query, Supabase and PowerSync. The existing application database filename remains in place. Demo has its own database, preferences and synthetic fixtures. Demo mode does not read environment files or initialize connections.
- Kolkata calendar boundaries are converted to UTC for new calculations. Historical timestamp values are preserved when a transaction’s date is unchanged. Existing currency choices retain their meaning. The legacy server-created USD default still displays INR until the owner explicitly changes the currency in Configuration.
- Store new grouping and payment/tag metadata in the existing notes field so mixed-version history can be read without guessing historical IDs. A legacy group ID in `debt_id` is interpreted only when actual sibling rows establish the group. Unresolved legacy links remain visible in History.
- Existing debt and refund relationships are protected from unsafe deletion or duplication. Complete transfer and payment-split groups move to Trash together. Accounts with linked records can be hidden. Browser sign-out leaves queued local edits available to the same owner.
- JSON restore merges by ID and preserves existing rows. Phase 3 extends the backup with local receipt files and their manifest. PIN state and in-progress drafts stay local.

## Verification

- Lockfile-installed dependencies were inspected with `npm.cmd ls --depth=0`. No dependencies were added.
- `npm.cmd test` passed all eight tests using an in-memory SQLite fixture.
- `npm.cmd run lint` completed with zero errors. Existing OCR and React lint warnings remain.
- `npm.cmd run typecheck`, a configuration-free production build, and the production demo build passed. Vite reports the existing large Lucide chunk warning.
- The approved HTML interactions and the implemented Home and Quick Entry were tested in headless Edge. Layouts were checked at 320, 390, 430, 768 and 1440 px. Browser checks covered keyboard and keypad, draft reopening, Advanced prefill, privacy, save and Undo, Trash restore, encrypted backup and offline PWA reload/save. See [QA report](docs/QA_REPORT.md).

## Pending verification and next checkpoint

- An independent backend and approved migration run are required to verify Google login, remote schema compatibility, owner and denied-user RLS, retry and sync replay, and reconnect with real auth. This source snapshot has no Git metadata, so no repository identity or remote could be verified.
- Physical-phone keyboard and standalone install testing, expired-session offline recovery and end-to-end OCR on supported devices remain manual checks.
- Phase 2 was approved and developed in the same source workspace. See [implementation plan](docs/IMPLEMENTATION_PLAN.md) and [independent setup](SETUP_INSTRUCTIONS.md).

## Phase 2 implementation

- **UPI and bank messages.** Owner-reviewed local paste, manual entry, screenshot OCR and opt-in installed-app shares. INR validation, transaction direction, Kolkata dates, account endings and payment references populate editable fields. Verification messages are rejected and raw message text stays out of the ledger.
- **Smart categorization.** Normalized merchant aliases and explicit account matches live in the owner's preferences, with backup support. Prior confirmations and receipt presets suggest existing categories. The user can edit or remove mappings.
- **Duplicate detection.** Reference-based IDs are deterministic. Exact and near matches without a reference require a separate-payment confirmation. The same checking code supports CSV previews, scanned receipts, refunds and Trash.
- **Reconciliation.** Closing balance comparisons use signed account postings and distinguish cash adjustments from income and spending. Confirmed adjustments preserve the prior ledger and statement balances, and reversals link to an original entry.
- **Subscriptions.** Management uses the existing subscription table. The schedule retains a recurrence anchor across short months and leap years. A confirmed occurrence writes one posting and advances the due date together. Monthly and annual estimates use 365 days or 52 weeks per year. Due reminders appear in-app.

The dashboard and Quick Entry layout remain the Phase 1 design. Phase 2 tools are under **Accounts → Payment tools**. Migration 00005 is prepared for an approved independent backend. Its schema and the legacy subscription scheduler require independent verification before sync rollout. Physical share-picker testing and full OCR with recognition assets remain manual checks.

### Phase 2 test results

- Thirteen automated tests passed. TypeScript, production build and production demo build passed. Lint reported zero errors and retained existing warnings.
- Headless Chromium passed editable import and mapped categorization, duplicate blocking and CSV selection, reconciliation and reversal, subscription edit/pause/resume/payment/end, and the opt-in text/image share handoff and opt-out.
- Phase 1 browser regression passed at 320, 390, 430, 768 and 1440 pixels, including encrypted backup and offline PWA save. The Phase 2 browser checks used synthetic data on localhost.

### Phase 2 correctness audit

Reviewed and hardened UPI and receipt parsing, CSV normalization, duplicate handling, weighted budgets, reconciliation and reversals, refund integrity, and subscription occurrence linking. All 19 tests passed, along with type checking, both builds and the Phase 1 and 2 browser checks. Prepared additive migration 00006 for cross-device refund and occurrence constraints. The deployed SQL, independent sync and physical-device checks remain pending. [Audit findings and tests](docs/QA_REPORT.md#phase-2-correctness-audit)

## Phase 3 implementation

- Friends journals distinguish what each person paid from their share. Only the owner's personal share affects spending. Account postings reflect what the owner actually paid or received. Settlements and their reversals update the same ledger that feeds Home. Legacy loans link to contacts by explicit review.
- Trips and events link existing records and group bills without copying ledger entries. The event view reports group costs, the owner's share, cash paid, and itemized member balances. Archived events can be reopened.
- Savings keep an allocation journal. A virtual earmark changes available funds, while a real transfer also posts two matched account legs. Undo and correction preserve the original activity. Account balances and reconciliation use actual cash.
- The calendar uses Kolkata dates and the existing personal spending and earned-income rules. It links directly to the selected day in History.
- Receipts can be kept after OCR or attached from transaction details. Images are compressed locally and included in versioned backups when available on-device. Private upload requires an explicit action and an independently configured bucket.

All 26 automated tests, TypeScript, the configuration-free production build, and the production demo build passed. The three phase browser suites passed against fresh synthetic workspaces. Lint reported zero errors and four existing warnings. [QA report](docs/QA_REPORT.md#phase-3-qa)

Migration 00007 is prepared and unapplied. Independent sync, private upload and cleanup, full OCR with recognition assets, and physical-device sharing remain pending. [Independent setup](SETUP_INSTRUCTIONS.md#phase-3-preview-and-independent-setup)

## Phase 4 implementation

- Reports read owner-scoped SQLite using the existing personal-spending rules. Account cash flow has separate rows for adjustments and matched transfer legs. Calendar periods use Kolkata dates and export locally to CSV.
- Merchant and payment reports use recorded labels. Ordinary refunds follow the source expense’s label when available. The heatmap opens filtered History and shows dates and net amounts in accessible text.
- Monthly insights compare elapsed calendar dates, show the primary budget and active bills, and estimate month-end spending only after seven completed days with positive net spending on at least three of them.
- New Home widgets are hidden by default. Widget order, visibility and custom category colors are owner-local preferences included in backups. Previous chart and transaction views remain available under **Detailed charts and transactions**.

All 31 automated cases, TypeScript, the configuration-free production build, and the production demo build passed. Lint reported zero errors and four existing warnings. The Phase 1–4 browser suites passed on isolated demo origins. Reports worked after an offline reload. The Home and Quick Entry captures at 390 px retained the approved layout and mint palette. [QA report](docs/QA_REPORT.md#phase-4-qa)

Phase 4 uses existing transaction metadata and requires no additional migration. Installed-device shortcut menus and independent backend checks remain pending. [Preview and setup](SETUP_INSTRUCTIONS.md#phase-4-reports-and-shortcuts)

## Phase 5 audit

Closed the existing lint warnings and corrected enrollment, sync fallback, account references, backup merge, financial CSV, budget validation, mobile settings, and OCR code loading. All 34 automated tests, both production builds, and the isolated Phase 1–5 browser checks passed. Migration 00008 is prepared and unapplied. The independent backend, fresh dependency advisories and physical-device checks remain open. [Final audit](FINAL_AUDIT.md) · [Production setup](PRODUCTION_SETUP.md)

## Phase 5D rehearsal

Migrations 00001–00009 were confirmed applied to the independent rehearsal database. The owner, private receipt bucket, and 17-table PowerSync publication were verified. The Development database connection is healthy. The user reported clicking Deploy for the owner stream and completing the Client Auth deployment. The owner stream and token acceptance still need verification through the app. The isolated launcher is ready once the rehearsal publishable key and instance URL are entered locally. Compatible audit fixes cleared the production dependency scan, and local automated and browser checks passed. Synthetic end-to-end checks and approved hosting and Android installation remain. [Android readiness checklist](supabase/rehearsal/ANDROID_READINESS.md)

The rehearsal client configuration was filled in locally. The launcher flagged a mismatch in the public Supabase URL. Restoring the verified rehearsal URL allowed the dev server to start on `localhost:5180`. The configured rehearsal production build also passed. The user signed in through the full app and reported **Synced** in the first browser. Verify actual ledger delivery, uploads and access restrictions in the synthetic rehearsal.

The user confirmed that both owner profiles showed the seeded data, the online and offline expenses each reached the second profile once, the offline expense survived a reload, and a privately uploaded synthetic receipt downloaded on the second profile. The next rehearsal covers authorization denials, ledger totals and conflicts, recovery, receipt removal and OCR before Android hosting approval.

The user reported that the ledger comparison, full receipt OCR, and read-only non-owner database policy simulation all passed. The local access checker is ready for signed-out and separately authenticated non-owner tests against the existing synthetic fixture. A temporary non-owner Auth account still requires explicit approval.

Selected direct upload to a private, credit-based Free Netlify project for Android. The verified-backend PWA is packaged in `.phase5d-release/expense-tracker-netlify.zip` with credentials enabled for the host-gated manifest. Direct read-only verification passed for anonymous denial on all 17 sync tables, empty receipt listing, unsigned PowerSync stream denial, disabled public and anonymous sign-ups, and asymmetric JWKS availability. Actual receipt object denial, the non-owner session and hosted Android verification remain pending.

The user reported deploying to `https://deft-beijinho-e4cc12.netlify.app/`. Signed-out read-only requests to the app, web manifest and service worker all returned HTTP 401. The exact hosted OAuth settings are documented in the Android readiness checklist and need the signed-in Supabase and Google Cloud dashboards. Hosted sign-in and Android installation await owner verification.

The original release ZIP used Windows path separators in nested entries. Prepared `.phase5d-release/expense-tracker-netlify-fixed.zip` with forward-slash paths and verified its HTML, precache and icon references. The corrected archive is ready to upload to the existing private project. The hosted app has yet to be verified with the corrected release.

Netlify Drop created a second private project at `https://jovial-pie-81292d.netlify.app/`. The user's screenshot shows its live Expense Tracker sign-in screen. Signed-out requests to the new URL, manifest and service worker returned HTTP 401. The new URL needs its own OAuth configuration and signed-in Android check.

## Shared edition

Implemented a separate multi-user mode with one ledger, receipt folder, and offline browser database per authenticated account. Added a fresh-project schema packet, dedicated replication publication, signed-claim Sync Streams, and a public privacy and terms page. The personal deployment and its policies have not been changed. The local PostgreSQL, PowerSync compiler, and synthetic browser checks passed. A new Supabase project, separate PowerSync connection, Google Web client and Netlify site are pending. Hosted two-account tests and public deployment require approval. [Shared edition setup](supabase/multiuser/README.md)

Preserved the working local personal release in `.personal-backup-2026-11-30/expense-tracker-personal-release.zip` with a matching SHA-256. The encrypted financial data export requires the signed-in personal app. The shared edition now has read-only preflight and provisioning SQL plus a localhost two-account verifier that uses Google sign-in, exercises separate synthetic ledgers and receipt access, and checks actual PowerSync downloads. The shared Google OAuth setup uses its own Cloud project to keep audience and consent changes separate from the personal client. Project provisioning, real two-user verification and deployment remain pending.

Confirmed the pending synthetic browser test passed. Tightened build isolation against shell overrides, unexpected public environment values and the personal PowerSync endpoint. The new local release command passed with synthetic endpoints and verified all 94 precache paths. The test artifact is kept under `.multiuser-qa`, leaving `.multiuser-app` for the configured release. Cloud setup remains blocked on new project access and approval for its SQL batches.

PowerSync Cloud reported an instance limit when the user tried to create the shared project. Confirmed that the archived personal build embeds the configured personal Development endpoint. Documented the read-only inventory check, reuse of a verified unassigned instance, creation of a single instance if one slot is available, and self-hosted Open Edition as the fallback. Admin inventory access is unavailable in this workspace. The status of Production and other candidates is still unverified. No PowerSync services were changed. [PowerSync capacity](supabase/multiuser/README.md#powersync-free-capacity)

## In-place multi-user upgrade

The in-place upgrade supersedes separate service provisioning. The local release retains the existing Google session, personal browser database and preferences for the verified owner. Other users open per-account databases. The additive migration keeps the original owner stream, adds enrollment-gated member sync and supports a non-destructive emergency rollback. Synthetic Postgres and browser rehearsals passed. The personal app archive was reverified and the release passed local type checks and PWA asset validation. [In-place runbook](supabase/inplace/README.md)

The VeraCrypt database archive passed SHA-256 verification and an isolated PostgreSQL restore of all 56 archived table datasets. The restored owner could read the existing ledger. The migration rehearsal and rollback preserved all original ledger, account, setting, receipt and retry rows and calculated balances. The initial hosted preflight confirmed the PowerSync publication and replication role, owner access and private Storage. Both hosted receipt counts were zero, so no hosted files needed copying. The localhost receipt backup helper passed a synthetic Edge test.

The live catalog diagnostic reported 36 extra functions in the original isolated restore. Reproducing the restore with `pgcrypto` in `public` matched all 36 reported signatures and fields exactly. Moving the local prerequisite to `extensions` gave an exact match for all 279 observed catalog items. The fingerprint and field checks stay the same. The saved active PowerSync YAML matched the restored owner and reviewed configuration. The private pilot configuration preserves the owner stream and passed the PowerSync compiler against the restored and locally upgraded schema. Pilot enrollment requires closed registration and rejects extra enabled members. The hosted pilot awaits approval and a fresh read-only check before any changes. Production was untouched.

The user approved the restricted production pilot conditional on a fresh preflight. Public Supabase Auth settings confirmed Google enabled, public sign-ups closed and anonymous users disabled. The fresh checks and additive migration are staged in one guarded SQL batch. The localhost verifier is ready and generates the enrollment SQL from the two verified Google sessions. Production actions are pending in the signed-in Supabase, Google Cloud and PowerSync dashboards. The current Netlify deployment remains active. [Pilot checklist](supabase/inplace/README.md#2-approve-the-production-pilot-after-backup-and-preflight-verification)

A guarded pilot run returned the four failures that a rerun produces after successful initialization. Read-only calls to the exact live project confirmed the pilot RPCs are present and deny signed-out users. Public sign-ups remain closed. The isolated PostgreSQL rehearsal reproduced the exact error against the initialized schema and verified that the rejected rerun left the ledger and pilot state unchanged. The generated read-only state check is ready to confirm the full live post-migration fingerprint, original owner, publication, role permissions and enrollment before isolation testing continues.

The live state check confirmed the original Google owner, all 18 expected publication tables, scoped replication privileges, closed enrollment, owner-only membership and an empty private receipt bucket. There were two Auth users and the non-owner Auth user had no enabled membership. The live catalog compared all 291 entries and identified three function bodies with Windows line endings. Every reported body hash matched the independently rehearsed variant, with zero unexplained differences. The local verifier now copies guarded enrollment SQL that rechecks an exact whole-catalog fingerprint and the live safety conditions before admitting the two approved testers. Real account enrollment, two-account acceptance and the owner's Android check remain pending. No production changes were made during this diagnosis.

An enrollment attempt stopped at the two-account identity check before either membership was written. The updated local verifier flags the original owner, a duplicate account, an invalid session or a missing Google identity in the affected slot. The regenerated batch gives a slot-specific error and retains the catalog and enrollment guards. Local browser and PostgreSQL tests passed. Live enrollment remains pending.

The restricted pilot now uses the original owner for read-only checks and enrolls one non-owner Google tester. The guarded batch retains all catalog, replication, storage and registration checks. The verifier writes only synthetic test-ledger fixtures and checks cross-account reads, a rolled-back foreign write probe, private receipts and both PowerSync sessions. Local simulations passed. Live enrollment, hosted acceptance and the Android check are pending.

The owner reported successful restricted enrollment, all live isolation checks passing and the existing Android app synced with correct balances. The in-place production build and asset checks passed. The release ZIP was created and all 106 entries matched the build byte for byte. Its manifest retains the personal edition's PWA identity. Direct signed-out requests confirmed Netlify is still private and Supabase public and anonymous sign-ups are closed. The current deployment was untouched. Final approval, the Android check after the frontend upgrade and public registration remain pending. [Release checklist](supabase/inplace/README.md#3-release-after-approval)

The user approved the final release in place. The release ZIP still matches its verified SHA-256. Fresh read-only checks confirmed the existing site is private, public and anonymous Auth sign-ups are closed, Google is enabled and signed-out ledger requests are denied. The workspace has no authenticated Netlify or Supabase administration connection. The release is waiting for the private update in the signed-in Netlify dashboard and the physical Android check before opening access. [Release checklist](supabase/inplace/README.md#3-release-after-approval)

The existing Netlify URL now serves the multi-user homepage and its privacy and terms links to signed-out visitors. Google OAuth publication reported missing Branding URLs. The exact live URLs are recorded, and a verified local ZIP clarifies the existing policy's Google data handling without changing the app bundles, PWA manifest or URLs. Uploading the updated copy and completing Google Branding remain pending. [Google OAuth Branding](supabase/inplace/README.md#google-oauth-branding)

The public release is live at the existing Netlify URL. The owner reported opening workspace registration and moving Google OAuth to Production. Independent checks confirmed public Google sign-ups are enabled, anonymous Auth is disabled, the deployed app entry, manifest and worker match the verified build, and the updated privacy copy and terms are visible. All 97 precache URLs responded and a mobile-size browser reopened the signed-out app offline using the live worker. Signed-out requests were denied for all 17 ledger tables, the workspace RPCs and PowerSync. The private bucket listing returned no files. The signed-in pilot verified owner access, tester isolation, hosted receipt delivery and sync. The existing Android app had synced balances in the pilot. First-time hosted enrollment and a signed-in Android offline reopen after the public update were not independently exercised. No app or production settings changed during verification. [Public release QA](docs/QA_REPORT.md#public-release-verification)

Prepared an enforced Netlify Content Security Policy for the Android badge obstruction. The update refreshes the PWA's cached headers and preserves the existing app layout and identity. Local desktop and touch-browser runs used Netlify's public badge script and synthetic service responses. The verified ZIP awaits deployment approval. [CSP rollout](supabase/inplace/README.md#android-navigation-csp-update)

## Intelligent Statement Import

The feature branch starts from verified main commit `c63810355d3997de625be995097c432a588ad51a`. Statement parsing, validated review, categorization, duplicate checks, reimbursements, batch recovery, reporting and isolated PostgreSQL safeguards are implemented. Production import stays gated behind migration 00010, the six read-only checks and an explicit build flag.

The enabled browser build imported and reclassified a synthetic row offline, retained it through reload and sent its guarded PUT and PATCH after reconnect. The actual database migration and rollback passed on a separate synthetic PostgreSQL fixture. Commit `6ed1f07` is the functional Git checkpoint. The redesign and handover follow in a separate local commit. [Feature workflow and rollout](docs/STATEMENT_IMPORT.md) · [Results](docs/QA_REPORT.md#intelligent-statement-import)

## Workspace redesign

The redesign is separate from the statement-import checkpoint. It adds a common visual system, a desktop navigation rail, accessible mobile entry and edit, clearer ledger and reports, and better organization in Settings and Friends. Local verification covered synthetic Phase 1–5 browser flows, statement imports, offline edits, PostgreSQL migration and rollback, and matched screenshots. The in-place Netlify package preserves the PWA identity and strict CSP with statement import disabled. The next step is manual evaluation in the local demo. Production migration, feature enablement and deployment await approval. [Windows demo and rollout checklist](docs/HANDOVER.md)

## Statement import refinements

The post-testing changes are limited to the import workflow. The parser detects Excel formats by signature and skips known bank metadata, while retaining findings for malformed transactions. The review screen groups suggestions, shows recognized movements and possible expense links, and keeps invalid credits out of spending totals. The original ledger, storage and database guards are reused. Migration 00010, readiness SQL and rollback require no edits. The updated Netlify package keeps statement import disabled. [Demo steps and rollout](docs/HANDOVER.md)

## Final release preparation

Statement names retain the complete available sanitized merchant label. Editing a name keeps financial fields and links intact. Optional recall uses a scoped payment-address digest and device-local preferences. The supplied Netlify fallback has import disabled. After backup and the six live readiness checks, build the enabled ZIP and upload it once to the existing site. [Final release checklist](docs/FINAL_RELEASE.md)
