# Phase 1 QA

Checks used a source snapshot and synthetic local data. The workspace had no Git metadata, and no backend was contacted.

| Check | Result |
| --- | --- |
| Approved local HTML | Central +, category preselection, keypad and privacy toggle exercised in headless Edge |
| Baseline production build | Passed against the existing dependency tree with backend values blanked |
| Baseline Vitest | No tests discovered. The Vite config pointed to an absent setup file and missing jsdom |
| TypeScript and production build | `npm.cmd run typecheck`, `npm.cmd run build` with environment-file loading disabled, and `npm.cmd run build -- --mode demo` passed. Vite retained its large Lucide chunk warning. |
| Vitest | `npm.cmd test` passed eight tests covering input, date and budget boundaries, paise allocation, hidden accounts, transfers, shared expenses, repayments, refunds, undo, legacy splits, backup validation and encryption. It used synthetic data and in-memory SQLite. |
| Lint | `npm.cmd run lint` exited successfully with zero errors. Existing OCR regular-expression and React warnings remain. |
| Visual browser smoke | Home and Quick Entry at 320, 390, 430, 768 and 1440 px. Dark and light at 390 px |
| App interactions | Category preselection, hardware keypad input, decimal and backspace, draft reopening, Advanced handoff, masked and unmasked Insights, saved ledger entry, Undo, History and Trash restore passed. Friend-paid share and repayment passed. |
| Backup and offline PWA | Encrypted download, merge preview, recovery copy, merge confirmation and local save after an offline production reload passed. The checked browser flows produced zero console errors and made no remote application requests. |

The comparison used the approved local HTML and PNGs. The capture date, account names, and displayed amounts came from the synthetic workspace. [Dark Home](qa/dashboard-390-dark.png), [Quick Entry](qa/quick-entry-390-dark.png), [light Home](qa/dashboard-390-light.png)

## Repeat the browser check

Use a fresh Chromium profile with local debugging on port 9227 and a blank tab. Run the Vite demo server on port 5177 to include the reference's local HTML interactions. Run a fresh production demo preview and set `EXPENSE_TEST_PORT` to its port for backup and offline checks. Then run `node tests/phase-one-browser.mjs`. The script uses only localhost and writes captures to `.phase1-qa`.

Open issues and environment limits are tracked in [IMPLEMENTATION_PROGRESS.md](../IMPLEMENTATION_PROGRESS.md).

## Phase 2 QA

| Check | Result |
| --- | --- |
| `npm.cmd test` | 13 passed. Added synthetic INR messages, OTP rejection, ambiguous dates and amounts, merchant normalization, reference/exact/near duplicates, linked refunds, closing balances, reversal, month-end and leap-year recurrence, and occurrence idempotency. |
| TypeScript, production build and production demo build | Passed with environment-file loading disabled. Vite reports the existing large Lucide chunk warning. |
| `npm.cmd run lint` | Passed with zero errors. Existing React and OCR regex warnings remain. |
| Phase 2 production demo | Passed editable payment review, saved account and merchant mapping, duplicate blocking, CSV preview and selection, reconciliation and reversal, and subscription edit/pause/resume/payment/end. |
| Web Share Target | Browser POST through the production service worker passed opt-in text delivery, an image handoff exercising decode error recovery, and opt-out rejection. |
| Phase 1 regression | Passed at five viewport widths, with encrypted backup export/merge and offline reload and save. Checked browser flows had zero console errors and no remote application requests. |

For the Phase 2 browser suite, set `EXPENSE_AUTOMATION=1` alongside the fresh production demo port in `EXPENSE_TEST_PORT`, then run `node tests/phase-one-browser.mjs`.

The physical-device share picker, a full successful OCR scan with language assets, migration 00005, and live sync remain unverified. All tests used synthetic data and the local demo.

## Phase 2 correctness audit

| Area | Findings and corrections |
| --- | --- |
| UPI, CSV and receipt OCR | Ignored balance figures and standard safety footers while rejecting actual verification codes, failed payments, incomplete amounts, and invalid dates. Added explicit date ordering for ambiguous CSV rows and blocked linked transfer/refund/adjustment rows from re-entering as ordinary income or expenses. OCR prefers explicit totals and leaves conflicting amounts blank. |
| Duplicate handling | Excluded reconciliation entries from payment candidates and ignored malformed historical timestamps safely. Subscription confirmation can attach an already imported matching debit, or explicitly record a separate payment. A paid occurrence cannot be reused as the next due date. |
| Ledger and reconciliation | Unified signed cash movement across account and reconciliation queries. Prevented refunds against adjustments, shared postings and earlier ledger dates, and checked balance limits during backup merge. Today's adjustment uses the actual posting time, and a historical adjustment uses its statement-day close. |
| Phase 1 financial views | Weighted budgets round each category's signed monthly net once. Split refunds and one-paise charges now cancel correctly. Adjacent Insights periods no longer overlap, and user category names cannot overwrite chart date keys. |
| Backend hardening | Added unapplied migration 00006 for concurrent partial refunds, orphan prevention, and competing subscription links. The SQL was reviewed in source. Execution and multi-client sync require an approved independent Postgres workspace. |

**Verification.** All 19 Vitest cases passed. TypeScript, the production build and the production demo build passed. Lint reported zero errors with existing React warnings. The Phase 2 production browser suite passed message and CSV import, subscription linking, reconciliation and reversal, and the share handoff. The fresh Phase 1 browser regression passed at 320, 390, 430, 768 and 1440 px, including restore balance checks, encrypted backups and offline saves.

The audit used synthetic messages, OCR text and in-memory SQLite. Physical-device sharing, full screenshot recognition with language assets, and migration-backed live sync remain unverified. No live database operations or deployment took place.

## Phase 3 QA

| Area | Local automated coverage |
| --- | --- |
| Friends | Equal, exact and percentage paise shares, multi-payer cash and spend, duplicate submit, early and excess settlement rejection, settlement reversal, partial refunds, and legacy linking. |
| Events | Group total, owner share and cash paid; attaching and removing a bill; linking an existing expense with duplicate protection. |
| Savings | Cross-goal availability, excess withdrawal rejection, transfer pairs, idempotent replay, and rollback of invalid corrections and conflicting restore allocations. |
| Calendar | Leap day, Kolkata midnight and month boundaries, an empty month, and separate spending and earned income totals. |
| Receipts and backups | Owner isolation, local storage, removal, transaction protection, legacy backup compatibility, and receipt restore without resurrection. |

| Check | Result |
| --- | --- |
| Vitest and TypeScript | All 26 tests passed in isolated SQLite. TypeScript passed. |
| Lint and builds | Zero lint errors and four existing React warnings. Configuration-free production and demo builds passed with an existing bundle-size warning. |
| Phase 3 browser | Passed contact creation, a shared bill, partial settlement and reversal, event link and unlink, summary totals, archive and reopen, virtual and transferred savings, withdrawal, calendar navigation and History filtering, compressed image attachment and preview, and removal after offline reload. |
| Phase 2 browser regression | Passed payment import, merchant rules, CSV review, reconciliation, subscription recording, and opt-in text and screenshot share handoff. |
| Phase 1 browser regression | Passed at 320, 390, 430, 768 and 1440 px, including Quick Entry, friend-paid expenses, encrypted backup and restore, and offline reload and save. |

The browser suites used three fresh localhost demo origins, reported zero browser errors, and made zero remote app requests. To repeat the Phase 3 suite, set `EXPENSE_PLANNING=1` and `EXPENSE_TEST_PORT` to a fresh production demo preview port, then run `node tests/phase-one-browser.mjs` with the isolated Chromium profile described above.

Migration 00007 and owner-scoped Storage rules were reviewed in source. Live sync, multi-device conflicts, private upload and cleanup, full OCR with language assets, and the system share picker on a physical device remain unverified. The demo exercised local receipt storage. No live database, environment settings, repository remote, or deployment was changed.

## Phase 4 QA

| Check | Result |
| --- | --- |
| Vitest and TypeScript | `npm.cmd test` passed all 31 cases on synthetic SQLite. TypeScript passed. Added coverage for comparable date periods, Kolkata midnight and leap day, exact personal and cash totals, refund attribution, split purchases, safe CSV, recurring costs, estimate limits and prior backup compatibility. |
| Lint and builds | `npm.cmd run lint` completed with zero errors and four existing React warnings. Configuration-free production and demo builds passed. Vite still reports the existing large chunk warning. |
| Phase 4 production demo | Verified monthly and annual reports, single-day custom ranges, separate cash flow, attributed merchant and UPI spending, category change insights, scheduled costs, a real CSV download and contents, heatmap links, old chart views, widget order, category colors, account rename, and masked reports. Annual reporting and merchant totals opened after an offline reload. |
| Phase 1–3 production regressions | Quick Entry, privacy, encrypted backup, offline save, UPI and CSV imports, reconciliation, subscriptions, share handoff, friend settlements, events, savings, calendar, and offline receipt management passed. Checked demo flows reported zero console errors and zero remote app requests. |
| Responsive and visual | Checked 320, 390, 430, 768 and 1440 px. Compared 390 px Home and Quick Entry with both approved PNGs and reran the approved HTML interactions. Card layout, navigation, amount hierarchy and dark mint styling matched closely. Existing differences include app icons, account labels, focus and sync indicators, and draft controls. Captured Reports in dark and light mode. |
| PWA shortcuts | Checked the built manifest and the Reports and History routes. Shortcut menus on installed phones remain unverified. |

To repeat the browser check, use the isolated Chromium profile documented above, then set `EXPENSE_REPORTS=1` and `EXPENSE_TEST_PORT` to a fresh production demo preview before running `node tests/phase-one-browser.mjs`. Images from the report checks are in `.phase4-qa`.

Phase 4 uses local data and existing schema fields. The real database, private storage, independent sync and full OCR were outside this local verification. No secrets, remote migrations, deployments or GitHub pushes were involved.

## Phase 5 QA

Vitest passed all 34 cases. Lint reported zero errors and zero warnings. The configuration-free production and demo builds passed TypeScript and production bundling. Phase 1–4 browser flows and the new audit flow passed on fresh synthetic localhost origins. The audit flow covered a keyboard-selected category budget, decimal enforcement, settings at 320 px, the opt-in savings widget, and PIN gating after offline reload. Reference HTML interactions also passed. The headless runs reported zero console errors and zero remote application requests.

Repeat the Phase 5 flow with `EXPENSE_FINAL_AUDIT=1` and `EXPENSE_TEST_PORT` pointed at a fresh production demo preview, then run `node tests/phase-one-browser.mjs` with an isolated Chromium profile. The registry-backed dependency audit was unavailable. Production migrations, sync, private storage, full OCR and installed-phone behavior remain unverified. [Final audit](../FINAL_AUDIT.md)

## Phase 5D preparation

The rehearsal generator checks the owner-scoped 17-table stream and prepares the fresh-project SQL with both legacy cron jobs omitted. The user confirmed the independent project identity, migration batch results, Google sign-in, enrollment, private bucket settings, and PowerSync database connection. End-to-end PowerSync client access, private receipt operations and Android remain pending. [Readiness checklist](../supabase/rehearsal/ANDROID_READINESS.md)

The user reported clicking Deploy for the owner stream and successfully deploying PowerSync Development Client Auth. The local rehearsal environment file exists and still needs the rehearsal publishable key and instance URL. Stream activation, token acceptance and owner-only data delivery await an authenticated app test.

The production advisories were resolved with Zod 4.6.6 and fast-uri 3.1.9. Compatible Vite, Vitest and related tooling updates were applied. A fresh registry scan found zero production dependency advisories. The full scan found four moderate entries in the build-time `vite-plugin-pwa` → `workbox-build` → `glob` → `minimatch` chain. npm offered a PWA plugin downgrade outside its current constraint. That downgrade was not applied. Build only trusted source until the toolchain can be revalidated with a supported update.

All 34 unit tests, lint, TypeScript, the demo and the configuration-free production builds, and all five localhost browser suites passed after these updates. The rehearsal build with dummy values produced a separate SQLite database filename, and rehearsal mode refused an unapproved Supabase project URL. No real project credentials were entered. The existing large production chunk warning remains.

With the local rehearsal values configured, the project guard initially rejected the public Supabase URL. Restoring the verified URL resolved startup. The local app page and entry module returned HTTP 200. The configured rehearsal production build passed TypeScript, bundling and service worker generation with the existing chunk-size warning.

The user reported **Synced** in the signed-in rehearsal app. This verifies the initial sync status in the first owner browser. The localhost launcher moved to the built production preview at the same origin for the offline test. Actual record delivery to a second profile and the offline upload round trip remain pending. Workspace network restrictions prevented direct anonymous REST and public signing-key checks.

The user confirmed all three production-preview browser checks. The ₹12.34 online expense reached the second owner profile once. The ₹7.89 offline expense survived a reload and reached the second profile once after reconnection. A synthetic receipt uploaded privately and downloaded on the second owner profile. The non-owner and signed-out network checks, receipt removal and full OCR remain pending.

Added an accessible name to the existing receipt scan button and prepared a local synthetic PNG for OCR verification. All 34 tests, lint, and the configured rehearsal production build passed after the label change. The OCR scan itself still needs a browser run.

The user confirmed the browser checks for transfer, partial refund, savings earmark, matching totals across both owner profiles, and OCR reading ₹48.50. They confirmed all five read-only policy simulation checks. A separate localhost helper now checks signed-out Data API and Storage plus non-owner Data API, upload RPC, Storage and PowerSync. Its local HTTP routes, bounded public configuration response and app schema transform passed. Remote denial results remain pending.

Direct rehearsal requests confirmed that signed-out REST reads on all 17 synced tables were denied with PostgreSQL permission code 42501, the private receipt listing returned no entries, and a PowerSync stream without a JWT returned HTTP 401. Auth settings confirmed public sign-ups and anonymous sign-ins are disabled, Google and email providers are enabled, and the public JWKS advertises asymmetric keys. These checks did not use an enrolled or temporary user session. Known-object Storage denial and a real non-owner session are still pending.

The Android archive uses the 30 November rehearsal build. TypeScript, lint, Vite and service worker generation passed after enabling the manifest's credentialed request. The checked 94-file ZIP contains the root manifest, install icons, worker, app assets and hosting headers. The compiled endpoint scan found only the approved Supabase project and did not find server key or connection string patterns. The local built app served the credentialed manifest link. Hosted service worker, phone install, and physical offline and sync verification remain pending.

The user reported completing the private deployment at `https://deft-beijinho-e4cc12.netlify.app/`. Independent signed-out HTTPS checks returned HTTP 401 for `/`, `/manifest.webmanifest`, and `/sw.js`. Hosted OAuth changes and the authenticated app, service worker and physical Android checks remain pending. The earlier signed-out receipt object and authenticated non-owner checks also remain pending.

The user reported a blank private page. The original Windows ZIP used backslashes in all 78 nested asset entries, so the exact paths requested by the HTML were absent from the archive. The corrected release puts every file at its forward-slash URL path and passed byte-for-byte checks against the 93 build files. All 16 HTML asset references, 85 service-worker precache entries and both install icons resolve inside the ZIP. A replacement deploy and signed-in smoke test remain pending.

The user's screenshot showed the live Expense Tracker sign-in screen at the newly created private Netlify project `jovial-pie-81292d`. Signed-out HTTPS requests to its app, manifest and service worker returned HTTP 401. The new project's owner OAuth, service worker and physical Android install remain unverified.

## Shared edition QA

| Check | Result |
| --- | --- |
| Local PostgreSQL | Both synthetic accounts received separate starter data. Cross-account reads, writes, budget references and private receipt access were denied. Replaying an upload did not duplicate it or block a separate account from using the same retry ID. Anonymous and missing-claim access were denied. The schema refused a second application to the populated fixture. |
| PowerSync config | The official 0.45.1 compiler accepted the 17-table stream with zero diagnostics using the actual local schema. Predicates evaluated with replication visibility returned only the selected account's rows and denied anonymous claims. The publication included the expected 17 tables, and the dedicated role lacked ledger write and private schema access. |
| Edge and offline production preview | With synthetic Auth responses, signed in, signed out and switched accounts on one origin. Verified separate SQLite data and display preferences, and confirmed the first account's data remained available when returning. The production service worker reopened the expected ledger offline. External app traffic was blocked. |
| Regression and builds | All 34 unit tests, lint and TypeScript passed. The configuration-free personal build, demo build, and multi-user build with synthetic endpoints passed. The shared build emitted its privacy page. |
| Hosted acceptance | Still pending. No hosted migration, Google account creation, actual PowerSync replication, Storage object delivery, or physical Android installation was performed for the shared edition. |

The latest local browser run passed two synthetic PKCE sign-ins through the verifier with separate sessions, then passed account switching and offline reload in the app. The generated preflight and provisioning reports passed against local PostgreSQL. The verified personal release backup still matches the recorded SHA-256. The hosted verifier requires a configured shared project and two approved Google sign-ins before any hosted isolation results can be recorded.

The shared release command passed type checking, bundling and the static release scan with synthetic configuration. Seven HTML links and all 94 precache resources resolved. The config guard rejected shell overrides, the known personal PowerSync endpoint and an unexpected public environment variable. The synthetic bundle is stored under `.multiuser-qa` for test evidence.

## In-place upgrade QA

| Check | Result |
| --- | --- |
| Personal release backup | SHA-256 matched the working local archive. The archive contains the verified-owner marker, original SQLite filename and both preference keys. The user saved the active Netlify deployment ID. Direct comparison with that deployment is pending. |
| Production archive restore | Rechecked its SHA-256 on the VeraCrypt volume. All 56 archived table datasets, sequence updates, indexes, constraints and archived grants restored in memory using PostgreSQL 17 via PGlite and the installed `pg_restore`. The original Google-linked account could read its real ledger under RLS. All 17 ledger tables had RLS and anonymous roles had no table reads. Backed-up rows and calculated balances matched before migration and after both the migration and rollback. The rehearsal used local stand-ins for cluster roles and recreated the publication from its reviewed definition. Hosted OAuth, replication and device-local checks remain for the pilot. |
| Preflight and receipt backup | User ran the read-only report. Publication, replication role, owner access and private Storage passed. Both receipt counts were zero. The live diagnostic showed 315 items in the original restore and 279 in production. All 36 differences were archive-only functions. Each signature matched a `pgcrypto` extension member in `pg_depend` and every diagnostic field matched an independent reproduction of the previous local installation. Correcting the local extension schema accounted for every difference from the export. A modified privilege in the evidence caused verification to fail. The same comparisons caught a forced-RLS change, a new membership table and a changed owner function in local tests. Edge with mocked Auth, Storage and directory handles verified JPEG decoding, the SHA-256 manifest, changing inventory, the empty-folder case and non-owner denial. |
| Populated PostgreSQL fixture | Upgraded the prior owner-only schema with a seeded owner posting. Old authorization, upload replay, totals and row identity survived. Verified two staged Google memberships, early registration denial, cross-account read and upload denial and private receipt folder isolation. Pilot enrollment rejected both open registration and a third enabled member. Public registration admitted a Google-linked account and blocked an email-only account. Rollback disabled member reads and stream delivery while retaining the test ledger and receipt records. |
| Sync Streams validation | The saved active configuration matched the reviewed stream and the restored owner. The generated pilot configuration preserves the existing stream and adds the restricted member stream. The official PowerSync compiler reported zero diagnostics on the restored and locally upgraded PostgreSQL schema. SQL evaluation against the replication-visible fixture checked eligible member delivery and post-rollback denial. Live replication and browser upload retry after reconnect still require the hosted pilot. |
| Browser upgrade | Synthetic Edge test preserved the established account, SQLite client ID, first queued operation ID, queue size, draft, receipt bytes and settings through the same-origin upgrade. Another account had an empty queue and no access to those local records. The production preview reopened the original ledger offline. |
| Release tests | All 34 unit tests, lint, TypeScript and the configured in-place build passed. Seven HTML asset references and 97 precache resources resolved. Backup script passed PowerShell parsing. Live production migrations, signed-in isolation tests, actual receipt delivery and installed Android update are pending. |
| Approved pilot staging | Live Auth settings confirmed closed public and anonymous sign-ups and an enabled Google provider. The exact guarded SQL batch rejected a mismatched catalog before creating a membership table. Local fixtures also rejected a mismatched owner and verified the owner-only post-migration result on success. The localhost verifier copied a guarded allowlist for two server-verified synthetic Google identities in Edge with network mocks. Fresh production preflight, dashboard execution and live Google, PowerSync and Storage acceptance remain pending. |
| Pilot preflight failure diagnosis | The live project denied signed-out access to both pilot RPCs and ledger data. Public and anonymous sign-ups were closed. The guarded SQL reproduced the exact four reported failures against the initialized PostgreSQL 17 restore, and the restored ledger and pilot state were unchanged afterward. The live state query confirmed the original owner, exact 18-table publication, scoped replication privileges, closed enrollment and sole enabled owner membership. The private receipt bucket was empty. Of 291 catalog items, three differed solely in exact function-body line endings. All six reported original and live hashes matched the independently rehearsed texts. Guarded enrollment rejected an anonymous execute grant and enrolled exactly two synthetic Google accounts alongside the owner in the eligible CRLF fixture. The fixture substituted logical WAL, which the live check verified separately. Mocked Edge verified copying the generated batch. Live tester enrollment and end-to-end verification remain pending. |
| Pilot identity rejection | A live enrollment attempt reached the identity check and aborted before granting membership. The error did not distinguish the invalid identity. Synthetic PostgreSQL tests verified rejection of an owner, duplicate pair, missing user and user without a Google identity. A mocked Edge run displayed the affected slot, hid SQL copy and disabled isolation for invalid pairs, then copied the guarded batch for two eligible testers. |
| Owner and one tester pilot | The guarded batch accepted the exact CRLF catalog and original owner fixture and enabled only the test member. It refused a non-owner in the owner slot. PostgreSQL rejected the tester's cross-account write and verified rollback when the same synthetic probe reached its forced failure in an eligible workspace. The isolated two-non-owner suite still passed. Mocked Edge verified slot checks, enrollment copy, no owner write requests, synthetic tester writes, receipt denial and both sync checks. Hosted results remain pending. |
| Live pilot and release package | The owner reported successful restricted enrollment, all verifier labels passing and correct synced balances on the existing Android installation. The verifier covers cross-account access, receipt privacy and both PowerSync sessions. Direct read-only probes showed anonymous Auth and public sign-ups disabled, Google enabled and HTTP 401 from the signed-out site, manifest and worker. A fresh in-place production build passed type checking and verified seven HTML references and 97 offline resources. All 106 ZIP entries matched the build by SHA-256, and the manifest identity fields matched the archived personal release. The private Netlify redeploy, post-update Android and offline check, and first-time hosted signup remain unverified. |
| Final release authorization | The user approved the in-place deployment and public registration after the private Android check. The staged ZIP checksum matched. The existing Netlify root, privacy path, manifest, worker and release entry path all returned HTTP 401 to signed-out requests. Supabase confirmed closed public sign-ups, disabled anonymous Auth and denial of signed-out ledger access. The authenticated deployment and physical Android check are pending. |
| Google OAuth Branding | Signed-out Edge verified the existing same-origin homepage, both visible legal links and published legal copy. Privacy and terms share `privacy.html` and the terms link reaches the `#terms` section. The local policy update clarifies authentication data storage and processing, protections and deletion requests. The build and asset checks passed. All 106 files in the new ZIP matched the build by hash. Only `privacy.html` and its service-worker cache revision changed. Upload of the updated policy and Google Branding approval remain pending. |

### Public release verification

| Check | Result |
| --- | --- |
| Public deploy and Android app identity | The existing production URL responds publicly. The production entry script, PWA manifest and worker match the verified release byte for byte. The manifest retains the original PWA scope and start URL. The mobile-size Edge session confirmed the published privacy and terms copy and reloaded the signed-out app through its live service worker with network access disabled. All 97 precache URLs were reachable. |
| Google and registration | The owner reported that the workspace registration SQL succeeded and Google OAuth is in Production. The live Auth API confirmed sign-ups enabled, Google enabled and anonymous Auth disabled. The public sign-in button initiated Google authorization with the existing Supabase callback and basic email and profile scopes. The live Email Auth provider is also enabled. The local PostgreSQL suite confirmed email-only users cannot enroll in a workspace. A complete hosted signup for a previously unknown Google account was not performed. |
| Financial data and receipts | All 17 ledger tables and the three workspace RPCs rejected signed-out reads. The signed-out bucket listing returned no objects, and PowerSync rejected an unsigned stream request. The previously completed signed-in pilot confirmed owner and tester ledger separation, rejected cross-account access, private receipt download and both accounts' sync. The in-place PostgreSQL suite passed again with the open-registration and rollback paths. |
| Owner compatibility | The owner confirmed the existing Android app synced with the correct balances in the hosted pilot. The live release retains the verified same-origin build and PWA identity. No signed-in device or ledger state was changed during final verification. A post-update offline reopen with the signed-in owner's physical Android app was not independently verified. |

### Android navigation CSP

- Edge passed the packaged build at desktop and 390 px touch widths. Netlify’s public badge script rendered in the previous-build fixture and its inline frame script was blocked under the new policy. The Accounts link remained tappable. Additional probes confirmed inline JavaScript and unapproved network requests were blocked. Zod’s caught JIT capability check fell back to interpreted validation.
- Isolated browser tests passed Google PKCE sign-in, Supabase authorization and upload, and the PowerSync HTTP stream with mocked service responses. The same run exercised the real SQLite and OCR WebAssembly builds and read ₹48.50 from a synthetic receipt after loading the published English model. A synthetic account saved offline survived a reload and uploaded once on reconnect.
- An existing service worker updated the offline HTML and worker response headers. The enforced policy was present on an offline navigation response. All 34 unit tests, lint, the in-place production build and the 97-entry precache check passed.
- All 106 ZIP entries were verified against the build. Comparison with the previous release showed changes only to `_headers` and `sw.js`. Netlify edge delivery and the installed physical Android app are pending an approved deployment. Production and backend settings were untouched.

## Intelligent Statement Import

- The synthetic PostgreSQL suite verifies existing owner ledger and settings, private receipt policies, two-workspace isolation, old and new upload shapes, stale edits, reference uniqueness, reimbursement limits, transactional migration and guarded rollback. It uses the actual migration with local Supabase role and storage fixtures.
- The packaged mobile browser suite exercises manual column mapping, exclusion of invalid rows, cross-month reimbursement, investment exclusion, grouping and bulk inbox review, duplicate suppression and undo via Trash. The ledger reopened offline at 360 and 430 px.
- Under the production CSP, 390 px Headless Edge parsed actual synthetic XLS, XLSX and text PDF bytes online and after an offline reload. The reader rejected a PDF without a reliable table. The local PDF worker was precached and no external parser requests or CSP violations were seen.
- The isolated CSP regression fixture exercised Google PKCE, private-workspace authorization, a PowerSync stream, SQLite and cold receipt OCR, a service-worker header update, offline reopening and a reconnect upload. The browser used synthetic Auth and sync responses. [Parser and rollout limits](STATEMENT_IMPORT.md)
- With the feature enabled, the same fixture imported and reclassified a statement offline, reloaded the installed worker cache and delivered the expected PUT and PATCH after reconnect. The PATCH carried the previous statement note for conflict detection. The payload contained the reviewed ledger entry and scoped digests. It contained neither the source file name nor the raw reference.
- The independent audit used 34 labeled synthetic statement rows and identified two false category suggestions. After correcting both, the replay suggested 16 categories and matched all 16 labels. Coverage was 47.1% and 18 rows remained unresolved. All 14 separately checked cash-flow labels matched. [Evaluation details](STATEMENT_CATEGORIZATION.md)

## Workspace redesign

| Check | Result |
| --- | --- |
| Automated checks | 87 Vitest tests passed. TypeScript, lint and the in-place production release checker passed. |
| Ledger regression | Synthetic Edge runs passed Quick Entry, Advanced handoff and editing, refunds and friends balances, encrypted backup and restore, payment imports, reconciliation, subscriptions, events, savings, private receipt workflows, reports, exports, widget settings and lock behavior. |
| Mobile and accessibility | Matched visual runs covered 320, 390 and 1440 px, with separate dark and light captures. Existing browser suites also exercised 360, 430 and 768 px. No overflow, browser errors or unintended external requests were reported. Tab focus stayed inside entry dialogs. Category charts responded to keyboard input. The primary Save control stayed visible at 320×640. |
| Visual inspection | 66 workspace and four sign-in views captured for each version. The comparison uses synthetic demo data and fresh browser contexts. |
| Cold dashboard | Five serial mobile runs measured 969 ms before and 965 ms after median time to the first synthetic posting. Requested JS and CSS gzip size was 298,295 bytes before and 303,818 bytes after (+1.85%). The few-millisecond difference is within ordinary run variation. |
| CSP and rollout | The redesign removed the Zod eval probe. Strict CSP and the existing PWA identity are preserved. The unflagged production build does not precache the statement parser. Backend or physical Android verification awaits an approved deployment. |

The runtime parser dependencies are free Apache-2.0 releases with a bundled license notice. An online dependency advisory scan reported no high or critical issues and no findings for the new parsers. It reported four existing moderate entries in the development-only Workbox dependency chain. No paid services or API calls were added.

## Statement import refinements

94 automated tests, lint, TypeScript and the Netlify build checks passed. The enabled synthetic CSP fixture replayed an offline import and reclassification after reconnect without sending the source filename or raw payment reference.

- The regression verifies missing, wrong-account, and collectively overallocated credit links. In the reproduced two-credit scenario, net expenses stay at ₹1,967.19 until the second link is confirmed, then become ₹1,486.52. Incoming cash stays at ₹965.57.
- Local browser review exercises mislabeled XLS/XLSX, a text PDF, merchant group filtering and selection, incomplete reimbursement blocking, duplicate skipping, undo and offline reload. The desktop check verifies the accounting panel fits alongside the review list. Browser reconciliation still uses only synthetic fixtures.
- The original PostgreSQL suite verifies owner isolation, private receipt policies, credit limits, duplicate identities and guarded rollback. Migration 00010 and its readiness and rollback SQL are unchanged.
- The 38-row parser-to-categorizer benchmark increased category coverage from 4 to 21 suggestions and high-confidence expense coverage from 2 to 15. All category suggestions matched the synthetic labels. [Benchmark counts and limitations](STATEMENT_CATEGORIZATION.md#post-testing-refinement-benchmark)

## Final release preparation

- 98 automated tests cover the existing ledger and the display-name changes. An integration test verifies that a rename preserves the transaction, its exact duplicate fingerprint and its linked reimbursement. Additional tests verify long sanitized names, owner-scoped recall, private identifier removal and distinct payment-address matches.
- The isolated Edge demo verified the existing statement flows, full name wrapping at 320 px and one-account name recall for two fixture payees that shared the same source display name. The isolated PostgreSQL suite passed the migration and rollback, cross-user separation, private receipt policies and allocation limits.
- The verified Netlify release ZIP keeps statement import disabled. Applying migration 00010 and the six readiness checks on the live project, the enabled production build, and the brief Android check remain manual release steps. [Final release checklist](FINAL_RELEASE.md)
