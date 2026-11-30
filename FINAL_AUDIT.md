# Expense Tracker final audit

Completed 30 November 2026 against `expense_tracker_codex/expense_tracker_codex/CODEX_PROMPT.md`, the approved reference HTML and both reference PNGs. The local release candidate passed. Activation for real records is pending the independent backend and phone checks in [Production setup](PRODUCTION_SETUP.md).

## Findings and corrections

| Priority | Finding | Correction and verification |
| --- | --- | --- |
| High | A browser could bind an owner marker from a Supabase session before the server confirmed workspace enrollment. Auth and sync handled session changes independently. | The app requires `is_expense_owner()` before a browser binds, before showing the ledger for a new session, and before connecting sync. A matching verified marker may reopen offline. Session changes clear query caches and hide the previous workspace while preserving SQLite and queued records. Unit tests covered allow, denial, missing RPC, offline reuse and foreign private rows. Hosted Google sign-in and RLS remain unverified. |
| High | A missing transactional RPC could fall back to a direct table write. A server `PATCH` could also acknowledge an edit to a vanished row. | Removed the client fallback. Migration 00008 prepares a check for affected rows. A failed RPC keeps the batch queued. Multi-device behavior is pending an independent backend rehearsal. |
| High | The historical automatic publishing workflow and recurring-payment Edge Function were still in the source. Legacy account deletion could cascade into transaction history. | Removed the publishing workflow and retired the legacy Edge Function source. Migration 00008 prepares cron retirement, an owner-scoped account FK with restricted deletion, protected default categories and additional private bucket policies. Migration SQL was reviewed in source only. |
| High | Concurrent shared refunds and positive savings allocations could pass local checks independently on separate devices. | Migration 00008 adds workspace-level serialization and deferred checks for refund limits and savings reserves after paired postings. Competing legacy repayments, settlements, reserve edits and sync replay remain explicit release-gate checks. |
| Medium | A backup from another point in time could create overlapping active and Trash copies. Receipt files and shared refund journals needed additional validation. | Reject conflicting active and Trash records before writing. Validate receipt manifests and prevent repeated settlement reversals and excessive refund allocations in a backup. Tests verified the original posting remains in place after a rejected merge. |
| Medium | History and CSV derived some totals outside the ledger rules. A ledger CSV could reimport a shared cash posting or loan as ordinary spending. | History now uses canonical SQL for personal spending and earned income. CSV distinguishes personal spending, earned income and account cash. The importer skips marked shared, loan and settlement rows. Verified with a split bill and a real Phase 4 CSV export. |
| Medium | Budget and receipt preset fields rounded loose decimal input. Deleting a category could silently turn a selected-category budget into an all-category budget. | Budget and preset fields require valid minor units. Budget category deletion preserves the tracked scope through the default category. Added linked-record guards to bulk deletion. The browser check used a fractional budget and keyboard category selection. Bulk deletion was not executed. |
| Medium | Some settings dialogs relied on pointer-only controls or reset state in effects. The category icon picker could overflow a narrow mobile view. | Added labeled controls and native keyboard inputs. Changed dialog state lifetimes, moved the Advanced form to a field subscription and used a responsive icon grid. Lint completed with zero warnings. There was no manual screen reader sweep. |
| Medium | Dynamic icon imports pulled the full Lucide catalog into the client. OCR fetched executable worker and core code from a CDN. | Reused a fixed category icon list and shipped the lockfile versions of the OCR scripts on the app origin. The optional OCR core loads on demand. Normal synthetic flows made zero remote app requests. Full OCR and the initial language-data download were outside the browser run. |
| Low | The master spec listed a savings widget. | Added an opt-in savings widget that reads the same allocation journal. The approved dashboard stays at its existing default layout. The browser verified widget visibility and persistence. |

## Phase acceptance coverage

| Area | Locally verified | Release-gate work |
| --- | --- | --- |
| Phase 1 and design | Approved HTML interactions. Home and Quick Entry at 320, 390, 430, 768 and 1440 px. Amount masking, keypad, draft handoff, friend-paid share and repayment, encrypted export and reviewed merge, offline save, and the local PIN. | Physical keyboard behavior, safe areas and browser storage behavior on the target phone. The PIN is a screen lock. |
| Phase 2 | Edited UPI and CSV review, alias application, duplicate guards, balance adjustment and reversal, subscription confirmations and share-target opt-in and opt-out. OCR text parsing tested with fixtures. | Full image recognition with English training data and the physical OS share picker. |
| Phase 3 | Integer share rounding, settlements, reversal, event linking, virtual earmarks versus transfers, calendar date isolation, local receipt preview and offline removal, and backup compatibility. | Private Storage against another authenticated user, and conflicting updates on two clients. |
| Phase 4 | Annual, monthly, cash and custom reports, source-linked refunds, merchant analytics, heatmap navigation, category and subscription insights, widget order, actual CSV bytes and report reload offline. | Installed shortcut menu behavior on Android and iOS. |
| Auth, deployment and sync | Enrollment decisions and SQLite isolation tested using synthetic owners. Demo, backup and reports ran without a configured backend. Workflow and migration source reviewed. | Actual migration execution on Postgres, Google sign-in, denied user and anonymous Storage access, sync queue replay, and upgrade of an installed app with pending writes. |
| Performance and accessibility | Main UI matched the reference hierarchy at 390 px. Focus, native keyboard selection, reduced-motion mode, and the settings layout at 320 px were exercised. The final build eliminated the previous ~712 kB minified Lucide chunk. The main JS chunk is ~569 kB minified and ~169 kB gzip. The production service worker precaches about 8.94 MiB, excluding the on-demand OCR core. | Target-phone startup timings, large-history stress, full contrast and assistive-technology checks. Vite still reports a large chunk. |

## Commands and results

- `npm.cmd test` passed all 34 cases in one Vitest suite with synthetic in-memory SQLite.
- `npm.cmd run lint` passed with zero errors and zero warnings. TypeScript passed in the production and demo builds.
- The configuration-free production build and `npm.cmd run build -- --mode demo` passed. A fresh production advisory query failed because the registry audit endpoint was unavailable. The offline npm result is not a current dependency advisory check.
- All five production demo suites and the reference HTML smoke test passed in isolated Edge. The harness checked browser errors and remote application requests. The audit used no private records or original environment settings.

## Activation decision

The source and local tests are ready for review. Keep real data out of the new build until the release-gate checks pass. The working directory is a source snapshot without local Git metadata, so repository identity and remote configuration could not be verified. No remote action was taken. No live database, migration history, secret, GitHub remote or hosting configuration was changed. [Production setup](PRODUCTION_SETUP.md)

## Phase 5D follow-up

The previously unavailable registry scan completed during Phase 5D and found two production advisories. Review a targeted update for Zod and fast-uri before activation. The rehearsal packet also includes unapplied migration 00009 for current Supabase Data API grants. [Rehearsal packet](supabase/rehearsal/README.md)
