# Expense Tracker handover

## Open the Windows demo

1. Extract the **source ZIP** to a regular folder. Install **Node.js 24 LTS** if needed.
2. Double-click `Start-Expense-Tracker.cmd`. The first run can download free npm packages. The browser opens the synthetic demo at `http://127.0.0.1:5173/`. Keep the command window open while testing.
3. To start from PowerShell in the extracted folder, run `npm.cmd ci` and then `npm.cmd run demo -- --open`.

To test installation and offline reopening, use a separate port for the packaged demo. Open it online once and wait for its service worker to take control before switching offline.

```powershell
npm.cmd run build -- --mode demo --outDir dist-demo
npm.cmd run preview -- --mode demo --outDir dist-demo --host 127.0.0.1 --port 4173 --strictPort
```

The demo uses synthetic records, a separate browser database and no production services.

For the refined review and the two-credit preview check, choose [synthetic-review-refinement.csv](../tests/fixtures/synthetic-review-refinement.csv) or the equivalent workbook labeled `.xls` in the handover folder. Expect four valid rows and six skipped metadata rows. Mark both debits as expenses and link Sia’s ₹484.90 credit to the tickets. Select reimbursement for Kai’s ₹480.67 and leave it unlinked. The preview should show net expenses of ₹1,967.19 and block import. After confirming the suggested second link, net expenses should be ₹1,486.52 and cash received should remain ₹965.57. Merchant preferences are scoped to this device.

## Manual smoke check

1. Open Home and switch between dark and light under Accounts. Add an expense using **+**, then find it in History and edit it. Check that its amount, category and note are retained.
2. Open **Accounts → Payment import → Statement import** and choose [synthetic-statement.csv](../tests/fixtures/synthetic-statement.csv). Select **Bank** and review the five valid rows.
3. Classify **BookMyShow Synthetic Tickets** as an expense in **Fun**. Classify **Fixed Deposit** as an investment. Open **Riya reimbursement**, choose **Reimbursement** and confirm the suggestion linking it to the tickets. Leave both **Fixture Botanical Corner** rows unresolved. The preview should show **₹1,454.70 gross**, **₹484.90 credited**, **₹969.80 net expenses** and **₹0.00 income**. The ₹50,000 deposit counts toward cash out. It stays out of spending.
4. Confirm the import. Reopen the same file for the same account and verify five exact matches. In **Inbox**, group the two Botanical Corner rows and apply a category. In **Insights → Reports**, use a custom period of **15 January through 18 February 2020** to review the net and cash totals. In **Friends**, open a synthetic balance and try recording a payment.
5. In the packaged demo, go offline after the first load. Reload and add a synthetic expense. Confirm it stays visible after reopening. The demo verifies offline storage. The separate sync fixture verifies reconnection.

## Production package and migration

For the final release, use the [one-upload deployment checklist](FINAL_RELEASE.md). It includes backup, all six readiness results, the local enable-and-build command, Android verification and rollback.

The Netlify ZIP uses the current public browser configuration and the existing PWA identity. **Statement import is disabled in this ZIP.** Use it for the redesigned existing features once you approve deployment. Keep the current site and its deploy ID available for rollback. The ZIP is a frontend build for that site, not a new project.

To enable import later, make a fresh encrypted database backup with [backup-database.ps1](../supabase/inplace/backup-database.ps1) and verify an isolated restore. Save the existing Netlify deploy ID and PowerSync configuration. Back up private receipt objects separately if present. Start from the live schema that already runs the in-place multi-user release with migrations 00001–00009. **Apply only [00010](../supabase/migrations/00010_statement_import_integrity.sql)** after rehearsal and approval. Then run [readiness.sql](../supabase/statements/readiness.sql) and require six true results. Test the existing owner’s ledger and authentication, two-user isolation, and queued sync before enabling the flag.

Set `VITE_STATEMENT_IMPORT_ENABLED=true` in the existing local `.phase5d-local/.env.inplace.local` build override alongside the existing browser configuration in `.phase5d-local/.env`. Run `npm.cmd run inplace:build`. Package the **contents** of `.inplace-app` for the existing Netlify site. Verify the staged build and installed Android app online and offline before rollout. If rollback is needed, republish the previous Netlify deploy or rebuild with the flag unset, and retain the migration after use. Before any statements are posted, [rollback-before-use.sql](../supabase/statements/rollback-before-use.sql) can remove the guard after confirming every offline queue is empty. See [details and limitations](STATEMENT_IMPORT.md).

## Verification summary

87 automated tests, lint, TypeScript and the production asset checks passed. Isolated PostgreSQL verified the real migration, rollback, reimbursement caps, two-user separation and private receipt policies. Local browser fixtures verified the four file formats, strict CSP, sign-in and sync compatibility, offline edits and replay, and the existing ledger flows. The redesigned app and the pending migration have only been verified in local fixtures. Hosted rollout and the physical Android check are pending.
