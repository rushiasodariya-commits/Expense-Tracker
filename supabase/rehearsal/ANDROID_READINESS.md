# Remaining steps to install Expense Tracker on Android

The independent Supabase rehearsal project has been bootstrapped. Google sign-in and owner enrollment passed. The schema, private receipt bucket settings, grants and restricted publication passed catalog checks. The user confirmed that two owner browsers synchronized online and offline expenses exactly once and that a privately uploaded receipt downloaded in the second profile. Authorization denial, remaining financial and recovery checks, Android installation and hosting are still pending.

## 1. Activate the rehearsal sync configuration

The user approved both PowerSync Development deployments and reported clicking Deploy for the owner stream and completing Client Auth deployment. Both belong to `expense-tracker-rehearsal` with Supabase project ref `vwstkkuydxioacskwwdk`. Verify the stream and client authentication during the synthetic rehearsal.

1. In **Sync Streams**, use `.phase5d-prepared/sync-streams.yaml`. Replace every `<OWNER_AUTH_UUID>` with the UID already enrolled in Supabase. Check all 17 queries retain the owner literal and `auth.user_id()` filter. Deploy this stream first and check that PowerSync accepts it. Stop if validation rejects any query.
2. In Supabase **Project Settings → JWT Keys**, check that the current signing key is asymmetric. In the PowerSync Development **Client Auth** view, enable **Use Supabase Auth**, leave the legacy JWT Secret empty, and save and deploy. Confirm the configured key endpoint belongs to the rehearsal Supabase project. If the project is on symmetric HS256 or PowerSync requires a JWT secret, pause for review. [PowerSync Supabase Auth](https://docs.powersync.com/configuration/auth/supabase-auth) · [Sync Streams setup](https://docs.powersync.com/sync/streams/quickstart)
3. In Supabase **Authentication → URL Configuration**, add `http://localhost:5180/` as an allowed redirect. Add `http://localhost:5180` to the Google web client's authorized JavaScript origins. Keep the existing Supabase callback URI in Google. [Supabase Google sign-in](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)

## 2. Run the isolated rehearsal

After confirming the Development instance endpoint in its dashboard, copy `.phase5d-local/.env.example` to `.phase5d-local/.env` and fill in the two placeholders. Keep the existing `.env.local` in place. The rehearsal mode has its own SQLite and preferences storage. Run `node supabase/rehearsal/prepare.mjs` if the example file needs to be regenerated.

```dotenv
VITE_SUPABASE_URL=https://vwstkkuydxioacskwwdk.supabase.co
VITE_SUPABASE_ANON_KEY=<REHEARSAL_SUPABASE_PUBLISHABLE_KEY>
VITE_POWERSYNC_URL=<VERIFIED_DEVELOPMENT_INSTANCE_HTTPS_URL>
```

The Supabase value is the publishable key beginning with `sb_publishable_`. The database replication password stays in PowerSync. The Google client secret stays in Supabase. Keep tokens, keys and private identifiers out of chat.

Run `npm.cmd run rehearsal` and open `http://localhost:5180/` in a fresh browser profile. To exercise the production service worker locally, stop the dev server, run `npm.cmd run build -- --mode rehearsal`, then run `npm.cmd run preview -- --mode rehearsal --outDir .phase5d-app --host localhost --port 5180 --strictPort`.

Use synthetic records throughout this checkpoint:

| Check | Evidence required |
| --- | --- |
| Owner authentication and initial download | Passed in two regular browser profiles. Both showed the same seeded account and categories. |
| Financial round trip | The user confirmed a cash expense, transfer, partial refund and savings earmark matched the expected totals in both profiles. |
| Offline and recovery | Offline save, reload and replay once passed. Check encrypted export and restore using only synthetic data. |
| Private receipts | Upload, download and OCR passed. Verify signed-out and non-owner denial while the synthetic object exists. Check receipt removal with approval. |
| Authorization | The [read-only database role check](verify-access.sql) passed. Run the local network check with the existing synthetic receipt and a separately approved temporary test identity. Keep public and anonymous sign-ups disabled. |
| Cross-device integrity | Verify competing refund, subscription and savings writes remain within the ledger rules, and a rejected change remains visible in the queue. Capture the exact result for any unresolved conflict. |

Only identity creation or destructive cleanup needs a separate database approval. The app's standard synthetic transactions are part of the rehearsal. Keep credentials private and record results without financial records or tokens. Use an explicit approval before removing any rehearsal identity or data.

Run `node supabase/rehearsal/serve-auth-check.mjs --access` and open `http://localhost:5181/access.html`. Use [the read-only fixture lookup](find-test-receipt.sql) in the rehearsal SQL Editor and copy the result directly to the helper. Run the signed-out checks first. After approval, a manually created, confirmed `expense-tracker-access-check@example.com` Auth account can run the non-owner checks without enrollment. Enter its password directly in the helper. The upload probe passes an invalid batch that cannot change records, and the PowerSync probe uses an in-memory copy of the app schema. Record only the result labels.

## 3. Deploy and verify the private Android URL

The corrected archive `.phase5d-release/expense-tracker-netlify-fixed.zip` contains the built static PWA for the verified independent backend. Every nested archive path uses forward slashes, and all 93 build assets were checked byte-for-byte. Use a credit-based Free Netlify team with owner-only private project visibility. The generated HTML includes the authenticated manifest request needed behind the host's sign-in. The configured app still verifies owner enrollment separately. [Netlify project visibility](https://docs.netlify.com/manage/security/secure-access-to-sites/project-visibility/)

1. Obtain explicit approval for one temporary, confirmed non-owner in the independent rehearsal Supabase project, its eventual removal, and the private deployment using the existing verified backend. Run the local checker against the uploaded synthetic receipt. Require passing signed-out and non-owner results before uploading the archive. Preserve all ledger records and keep public and anonymous sign-ups disabled.
2. In the authorized Netlify team, confirm the credit-based **Free** plan and private visibility for production and previews. On the existing project's **Deploys** page, upload `expense-tracker-netlify-fixed.zip` and wait for it to publish. Check that the stable HTTPS project URL prompts for Netlify sign-in from a fresh signed-out browser and renders Expense Tracker for the owner. [Netlify Direct Upload](https://docs.netlify.com/start/quickstarts/netlify-drop-quickstart/)
3. The user reported the private deployment at `https://deft-beijinho-e4cc12.netlify.app/`. In the independent Supabase project's URL Configuration, add that exact URL including its trailing slash to **Redirect URLs** and set it as **Site URL**. Preserve the existing localhost allowlist entries. In the Google web client, add `https://deft-beijinho-e4cc12.netlify.app` to **Authorized JavaScript origins** and keep `https://vwstkkuydxioacskwwdk.supabase.co/auth/v1/callback` under **Authorized redirect URIs**. Confirm the owner sees **Synced** and the synthetic fixtures on the hosted origin. [Supabase redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)
4. In Android Chrome, open the verified HTTPS URL. Sign in to Netlify as its Team Owner, then sign in to Expense Tracker as the enrolled Google user. Wait for **Synced**. Use **⋮ → Install and create shortcut → Install**, or **Install app** if Chrome uses that label, and launch from the home-screen icon. Verify Chrome's standalone window, offline save and reload in airplane mode, a single sync after reconnecting, receipt selection, and available shortcuts. Use synthetic records until these checks pass. [Install a web app on Android](https://support.google.com/chrome/answer/9658361?co=GENIE.Platform%3DAndroid)

The laptop can be off for normal use. PowerSync uploads queued changes when the app is open and online. Free Supabase and PowerSync projects can pause after roughly a week of inactivity. Netlify Free also has a usage cap. [Supabase pausing](https://supabase.com/docs/guides/platform/free-project-pausing) · [PowerSync plans](https://powersync.com/pricing) · [Netlify Free limits](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans/)

The release is ready for real records after these checks pass. Keep the synthetic rehearsal results and a verified recovery backup with the deployment record.
