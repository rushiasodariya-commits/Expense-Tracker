# Android SMS synchronization release

Expense Tracker 2.0.7 uses Android’s SMS inbox for new detections. The existing transaction inbox and confirmation workflow continue to handle account mapping, categorization, posting, and reconciliation. On first opt-in, ongoing synchronization starts from the current inbox position. Historical import is a separate, user-selected preview and confirmation flow.

## Release order

1. Apply `supabase/migrations/00014_sms_synchronization.sql` to the existing workspace. The migration adds two owner-checked RPCs and an optional review field. It preserves the old notification RPC and existing ledger data.
2. Install the signed APK over the current Expense Tracker on an Android device. The package ID and release certificate must match. Grant SMS access, choose **Accounts → SMS Synchronization**, and verify **Sync Now**, the review inbox and a small historical preview. Check that the previous account balances and transaction history are present.
3. After physical verification, publish the APK and merge the feature branch through the existing GitHub and Netlify release process.

The Android scheduler can delay background work for battery, network or device policy. If the app's sign-in expires while it is in the background, SMS observations stay in the encrypted local queue until the user opens the app online and refreshes the session.

## Rollback

Leave the existing APK and Netlify deployment available until physical verification passes. If a published Android update needs rollback, build the prior production code with a higher version code, sign with the same certificate, and install it as an update. Restore the previous Netlify deployment through its regular rollback controls. The additive database migration is compatible with the older app. To pause the SMS API, revoke authenticated execution of `public.ingest_sms_observations(uuid,jsonb)` and `public.preview_sms_observations(uuid,jsonb)`. Restore the grants to resume. Retain the durable observation IDs and any confirmed transactions.
