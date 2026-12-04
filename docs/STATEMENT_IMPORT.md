# Intelligent statement import

Open **Automation → Statement import** in demo mode. Select the account that received the actual bank movements and the date range you want to record. Verify the column mapping, date order and debit or credit convention. When a running balance is available, discrepancies are shown for review. Explicitly acknowledge any flagged rows before continuing. Unreadable rows are excluded.

Use the review screen to confirm suggestions, search or group merchants, correct details and verify cash and spending totals. You can leave uncertain rows in **Inbox**. Those rows count toward the payment account's balance from day one. They stay out of income, spending and budgets until classified. **Import history** can undo an unedited batch without disturbing linked credits, receipts, events or subscription payments. Undo uses the existing local Trash and is recoverable there. Undo and recovery are subject to the current device's Trash retention.

Start with **Apply high-confidence expense suggestions**. Use the review groups to see medium-confidence expenses, recurring merchants, potential expense credits, other cash movements and duplicates. Group actions keep already reviewed rows, explicit exclusions and detected duplicate holds intact. The sanitized narration is available in **Edit transaction details**. A proposed credit can point to an unresolved debit for review. Confirm the debit as an expense and confirm the link before the credit affects spending. Incomplete or contested links still count toward cash received. Choose **Leave incomplete credits for Inbox** to post them as unresolved cash movements.

Open a row and expand **Edit display name** to correct its label. The full available sanitized name wraps in review and History. When the statement supplied a recognized payment address, **Remember for this payment address on this device** applies the label to future matches for the signed-in workspace. The app saves an owner-scoped digest. It keeps the original financial identity, category rules and links separate from the label. For historical rows saved with a shortened name, enter the correction manually. The app can only use characters supplied by the statement or entered by you.

## Formats and duplicate review

CSV, XLS and XLSX are supported. Choose the relevant tab in a workbook. For text PDFs, the reader needs a recognizable table and a selectable text layer. Use bank CSV or Excel export if a PDF is scanned, password-protected or laid out in an unsupported format. Processing is limited to INR. Use the date filter to import up to 2,000 transactions at a time for longer statements. Review the opening balance already recorded for the account before importing older activity.

Excel files named `.xls` or `.xlsx` are checked by workbook signature, so renaming between those extensions is unnecessary. Recognizable headings, separators and footer metadata are counted separately. A missing or invalid transaction date or amount still raises a validation finding.

An exact match uses the same normalized reference and movement, a matching hashed reference from a payment message, or a replay of the same set of rows. The account, workspace, date, direction and amount scope the match. Different formats with the same reference can match exactly. Overlapping periods without references and separately entered payments are shown as possible duplicates when their movements match. Review those explicitly. Identical reference-free rows in one file retain separate occurrence numbers. If two genuine payments share the same reference, date, direction and amount, the importer cannot distinguish them. Verify the statement and record the second payment individually if needed. Items in the device's Trash are included in duplicate checks.

## How amounts affect the ledger

| Treatment | Account cash | Personal reports |
| --- | --- | --- |
| Personal or shared expense paid | Debit | Gross expense in the selected category |
| Actual income | Credit | Earned income |
| Linked refund, reversal or reimbursement | Credit | Reduces spending in the original category on the day received |
| Transfer, savings, fixed deposit, investment, loan movement or verification | Original debit or credit | Excluded from spending and income |
| Gift given or received | Original debit or credit | Gifts given count as spending. Gifts received use a neutral movement unless explicitly classified as income. |
| Unresolved movement | Original debit or credit | Excluded until reviewed |

Every posting records its actual bank movement once in integer paise. A friend's confirmed ₹484.90 share of ₹1,454.70 movie tickets reduces aggregate spending to ₹969.80. The original month retains the gross expense when the credit arrives in a later month. The later month shows the credit, which can yield negative spending for that category. The Reports cash view includes transfers and neutral movements, while personal reports and budgets use net expense. Adding both sides of an own-account transfer records each bank movement once and nets to zero across accounts.

A credit can link to one eligible original expense. Several credits can partially settle a purchase, including from a different account for reimbursements. Bank refunds and debit reversals received as credits use the original payment account. A single combined credit covering multiple purchases stays unresolved unless it can be accurately recorded as separate transactions with the correct combined total. Classifying transfers or loans in Statement Import preserves their accounting treatment. Creating a friend debt, splitting a shared bill or allocating a savings goal still uses the existing planning features.

## Privacy and architecture

The browser reads CSV and spreadsheets and extracts supported PDF text using self-hosted workers. Original bytes, bank identifiers, balances and source filenames stay in the import session on the device. Confirmed postings sync over the existing PowerSync transaction upload. Persisted metadata uses scoped hashes, the chosen treatment and batch and relationship IDs. Descriptions are sanitized and should be reviewed before posting. Merchant rules and confirmed category history are scoped to a workspace and stored on that device. See [the categorization guide](STATEMENT_CATEGORIZATION.md).

The importer posts or undoes a batch atomically. PostgreSQL checks the existing owner policies, account and category ownership, duplicate identity, allowed posting directions, linked expense eligibility and cumulative credits. For synchronized statement edits and undo, the upload compares the previous note to the current server note. A stale conflicting write stays queued, as with other rejected uploads. Preserve the local queue and inspect the conflict before retrying or clearing browser data. Exact concurrent imports of the same identified movement keep the first accepted version.

There are no extra tables, storage buckets, publications, subscriptions or paid APIs. Parsing libraries are free and ship as static assets on the existing site. Only ledger postings count against the existing database and sync quotas.

## Verification and rollout

Development uses the verified baseline and synthetic fixtures. Before any approved upgrade, verify the target backup and review migration [00010](../supabase/migrations/00010_statement_import_integrity.sql). Rehearse on a non-production copy. The migration is transactional and uses a short lock timeout. It changes a transaction trigger and the existing upload function and adds an index. The existing publication and sync rules continue to replicate the same tables.

1. Apply migration 00010 on the approved target. Run [readiness.sql](../supabase/statements/readiness.sql) and verify all six checks return true. Test that the old build still signs in and uploads pending entries.
2. Set `VITE_STATEMENT_IMPORT_ENABLED=true` in the relevant local build environment, such as the existing in-place build configuration. Run `npm run inplace:build`. Verify private workspace access, two-account isolation, unchanged opening balances, both users' new postings, PWA installation and offline queue replay on the staged site before release.
3. If a rollback is needed, build this version with the feature flag unset and preserve the original URL and PWA identity. Keep migration 00010 installed if any statement rows may exist. [rollback-before-use.sql](../supabase/statements/rollback-before-use.sql) is reserved for a rehearsal where the feature was never used, old builds are back in service and every offline queue is drained. It refuses to uninstall the guard while statement rows exist. Never clear a browser's storage simply to roll back.

Run `npm test`, `npm run lint` and `npm run typecheck`. For a packaged demo, run `npm run build -- --mode demo --outDir dist-demo` and `npm run preview -- --outDir dist-demo --host 127.0.0.1`. See [the QA report](QA_REPORT.md) for the isolated database and browser checks.
