# Implementation plan

See [IMPLEMENTATION_PROGRESS.md](../IMPLEMENTATION_PROGRESS.md) for the four-phase status and [QA_REPORT.md](QA_REPORT.md) for verification.

## Phase 1 checklist

- [x] Reuse the existing application, HashRouter, accounts, transaction IDs, PowerSync and PWA.
- [x] Reference-led Home, mobile navigation, Quick Entry, local draft, favorites and handoff to Advanced.
- [x] History filters, sorting, date subtotals, group details, bulk actions and Trash with undo.
- [x] Versioned backup, encrypted export, CSV export, transactional merge and recovery copy.
- [x] Per-owner preferences, dark/light/system theme, amount masking, local PIN and optional haptics.
- [x] Central personal spending rules for dashboard, budgets and analytics; transfers, cash balances, loans, repayments and refunds.
- [x] Local transaction boundaries for ledger mutations and a reviewed-in-source remote migration.
- [ ] Verify deployed schema, owner enforcement and sync retries on an approved independent backend.
- [ ] Confirm phone hardware behavior, standalone PWA install and full OCR on the owner's supported devices.

## Schema and recovery

The local database keeps its existing filename and synced table fields. `transaction_trash` and `workspace_owner` are PowerSync local-only tables. New group/type metadata uses defined tokens in existing transaction notes and keeps existing split/debt records readable. Budget link rows have a stable local ID. Transfer grouping no longer needs a debt relationship. Friend-paid personal shares use a debt link and no account posting.

The unapplied SQL in `supabase/migrations/00004_phase_one_ledger.sql` updates transfer constraints, budget link IDs, ownership checks, friend-paid expenses and transactional PowerSync uploads. Back up and audit the independent project and enroll the owner in the same SQL transaction. A failed migration should be rolled back in that transaction. If a migrated client and backend must be rolled back later, export the current ledger and reconcile queued edits first. Reverting the old transaction type or required-account constraints after new transactions exist can lock out those records. Keep the data and apply a reviewed corrective migration.

Legacy unresolved debt links are excluded from personal totals and still visible in History. Older grouped rows can still be read. Loan or refund groups with dependent postings remain protected from bulk deletion. See [independent setup](../SETUP_INSTRUCTIONS.md).

## Phase 2 checklist

- [x] Local INR message parsing with editable approval, payment direction, date and time, masked account matching, and linked refunds.
- [x] Opt-in text and screenshot handoff on supported installed browsers, alongside paste and file selection.
- [x] Owner-scoped merchant aliases and saved account mappings. Category suggestions use confirmed aliases or a receipt preset and remain editable.
- [x] Shared duplicate review for messages, CSV and receipt entry. Reference matches are blocked, while probable matches require confirmation.
- [x] As-of balance reconciliation with nearby ledger entries, audit notes, and reversal.
- [x] Subscription list, projections, due reminders, edit/pause/resume/end, and atomic confirmation of occurrences.
- [ ] Apply and test migrations 00005 and 00006 and confirm the legacy schedule is disabled on an approved independent backend.
- [ ] Test the physical-device share picker and full OCR with the supporting browser assets.

## Phase 3 checklist

- [x] Private contacts, explicit legacy review, deterministic bill splits, settlements, refunds, reversals, and reviewed sharing.
- [x] Events with budgets, date ranges, members, category and tag metadata, and link and unlink for existing expenses.
- [x] Savings allocations with virtual earmarks, real transfer pairs, withdrawal, correction and undo.
- [x] Local-date expense calendar with accessible daily amounts and filtered History links.
- [x] Optional receipt retention after OCR, local attachment, preview, removal, backup and private storage client.
- [x] Verify the local Phase 3 demo and rerun Phase 1 and Phase 2 regressions.
- [ ] With separate approval, verify migration 00007, owner isolation, sync conflicts, and private upload, download and cleanup on an independent backend.

## Phase 4 checklist

- [x] Monthly, annual and custom reports with comparable periods, signed spending, a cash view and local CSV exports.
- [x] Drill-down heatmap, category and merchant breakdowns, recorded methods, weekday versus weekend spending, and highest personal purchases.
- [x] Local insights for category changes, budget remaining, active bills and estimates with sparse-data limits.
- [x] Optional Home widgets with show, hide and reorder, category colors, keyboard-friendly account renaming and offline status.
- [x] Add Reports and History manifest shortcuts. Preserve the earlier chart and transaction screens.
- [x] Verify the reports and earlier phases with synthetic data, including offline reload, backup, and 320–1440 px browser checks.
- [ ] Confirm shortcut menus on an installed app and verify real backend behavior with independent owner approval.

## Phase 5 checklist

- [x] Audit initial authentication, owner isolation, stale sync writes, backup/Trash conflicts, financial CSV and budget inputs.
- [x] Fix existing lint warnings, keyboard settings controls, mobile overflow and full icon imports. Use local OCR executable assets.
- [x] Rerun the four phase browser suites, reference interactions and final audit checks with synthetic data.
- [x] Prepare [Final audit](../FINAL_AUDIT.md) and [Production setup](../PRODUCTION_SETUP.md).
- [ ] After owner approval, rehearse all pending migrations including 00008 and verify the release gate on the independent backend.
- [ ] Verify a fresh dependency advisory result and the target phone's installed behavior.
