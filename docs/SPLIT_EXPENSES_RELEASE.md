# Split Expenses 2.0 release

The release extends the existing shared activity journal. Cash postings drive account balances. Personal-share postings drive spending and budgets. Repayments carry per-bill allocations and reduce one direction of a friend's balance. Linked bank imports reuse the original cash posting.

## Deployment

1. Run the release checks and the split browser test against isolated fixtures.
2. Compare row counts and fingerprints of transactions, accounts, debts, friends, links and shared activity before and after applying migration `00015_split_expenses` to the existing project. The migration adds guards and an index. It performs no data backfill and requires no change to PowerSync streams.
3. Merge the verified pull request into the existing Netlify production branch. Compare the published release marker with the merge SHA and verify the app, manifest and service worker endpoints. Keep the existing PWA registration and refresh flow.
4. Android releases contain a bundled copy of the web interface. Build version 2.0.8 with the existing production settings and signing identity. Check the signing certificate against the previous release. Verify an in-place handset update, including SMS permission, Sync Now, and the Inbox before distributing the APK.

## Historical records

Transactions with explicit historical split markers are excluded from the genuine loan lists. Their cash, spending and debt records remain usable. Link each older balance to the correct friend in **Friends → Manage friends and historical links**. From the transaction details, an explicit conversion moves reliably matched splits and repayments into the shared journal in one transaction. Cases involving mismatched postings, unsupported adjustments, attached records that would be detached, or unresolved friend identities stay in their historical form. Genuine loans and unclassified records retain their existing classification.

## Rollback

Republish the previous known-good Netlify deploy through the linked project and revert the release on GitHub. Retain the additive migration and the live finance data. Retain PowerSync and existing client storage. Android rollback uses the previous application source packaged with a higher Android version code and the same signing identity. Preserve all recorded allocations and bank links if investigating a post-release issue.
