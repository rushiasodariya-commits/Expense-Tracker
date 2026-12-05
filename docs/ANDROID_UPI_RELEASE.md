# Expense Tracker Android and UPI release

The Android app bundles the existing React UI. Release builds use the current Supabase and PowerSync workspace. The existing Netlify site serves the web app and PWA. Installation of the native app creates a separate local store that syncs the same owner’s cloud records after sign-in.

## Expense Tracker 2.0.5

Download the signed production APK and its SHA-256 file from the [GitHub release](https://github.com/rushiasodariya-commits/Expense-Tracker/releases/tag/v2.0.5). The APK is version code `20005`. To upgrade, open the file on Android and select **Update**. Keep the existing installation and use the same Google account. In **Accounts → Automatic Tracking**, verify notification access and the sources you want. Bank Transaction SMS Alerts requires separate opt-in and a supported default Messages app.

For future Android releases, increment the version code and sign with the same production certificate. Verify a signed in-place update and record the APK checksum before publishing. The repository's Actions preview is for synthetic testing. The website follows the separate [GitHub and Netlify release process](NETLIFY_DEPLOYMENT.md).

## Installation and notification access

1. Verify the APK’s SHA-256 and signing certificate against the release checkpoint. Transfer it to an Android 8 or later device and open it in a trusted file manager. Android may ask you to allow installation from that file manager. [Android installation controls](https://support.google.com/android/answer/9457058)
2. Open **Expense Tracker**, select **Continue with Google**, then finish in your browser and return to the app. On a fresh installation, allow the first sync to finish before going offline.
3. Open **Accounts → Automatic Tracking**. Select the payment apps and directions you want to track. Select **Manage Android notification access**, grant access to Expense Tracker, then turn on automatic tracking in the app. If Android restricts the setting on a sideloaded build, review its app-specific instructions for trusted apps. [Android restricted settings](https://support.google.com/android/answer/12623953)
4. Verify that status says **Listening for selected payments**. Use account mappings for convenience and verify the suggested details in the inbox. On the web, use **Accounts → Automatic Tracking → Transaction Inbox**.

Enable **Bank Transaction SMS Alerts** under Automatic Tracking to capture recognizable HDFC debit and credit alerts from the default Google Messages or Samsung Messages app. The setting starts off for each workspace. It uses the notification fields Android delivers, recognizes the bank sender format and transaction details together, and discards masked, unrelated and authentication messages on the device. The Inbox requires verification before recording a bank-alert-only movement. Compatible alerts with the same UPI reference merge through the existing Inbox. Possible duplicates without a shared reference still require review. [Android notification privacy](https://developer.android.com/about/versions/15/behavior-changes-all#otp-redaction)

**Run listener self-test** sends a brief local notification to verify the Android callback. It creates no Inbox or financial entry. On Android 13 or newer, Expense Tracker needs permission to post its own notification for this optional test. Payment capture uses the existing notification listener access. [Notification permission](https://developer.android.com/develop/ui/views/notifications/notification-permission)

The preview APK uses the `com.expensetracker.rushiasodariya.preview` Android identity and synthetic demo data. The release candidate uses `com.expensetracker.rushiasodariya` and the configured cloud workspace. The two packages have separate Android storage.

## Build and sign

Use the Node version in `.node-version`, JDK 21, Android SDK Platform 36 and Build Tools 35.0.0 and 36.0.0. Set `ANDROID_HOME` to the SDK. Install packages with `npm ci --include=dev`. Run `npm run android:demo` and `android\gradlew.bat -p android testDebugUnitTest assembleDebug lintDebug` for a preview. On Unix, use `./android/gradlew`. GitHub’s **Android APK** workflow builds and verifies the preview APK for pull requests.

Set the four approved `EXPENSE_PRODUCTION_*` browser variables from the existing Netlify project as documented in [GitHub and Netlify releases](./NETLIFY_DEPLOYMENT.md). Run `npm run android:prepare`, then `android\gradlew.bat -p android assembleRelease`. Gradle produces `android/app/build/outputs/apk/release/app-release-unsigned.apk`. On the Windows signing computer, run `android/Sign-Release.ps1` with `-UnsignedApk` and `-OutputApk`. The script verifies the signature and writes the SHA-256 alongside the signed APK.

Initialize the signing identity once using `-InitializeSigningIdentity`. The PKCS#12 key and its Windows user-encrypted password are in `%LOCALAPPDATA%\ExpenseTrackerSigning`. Keep a private backup of the signing identity and Windows profile recovery information. The DPAPI password file depends on the Windows user profile. Keep signing files and passwords outside GitHub and published artifacts.

For an update, use the same release package ID and signing key. Increase `versionCode` in `android/app/build.gradle`, update the displayed version, verify the new APK against the recorded release certificate and install it over the existing app. Android retains its data during a compatible update. Verify sync before upgrading a device with queued detections. [Android app signing](https://developer.android.com/studio/publish/app-signing)

## Backend and deployment

1. Rehearse `00011_upi_inbox.sql` and `00012_confirm_upi_payment.sql` on an independent Supabase project with synthetic users. Confirm Google sign-in, owner isolation and PowerSync. The migrations are additive and transactional. Confirmed payments use the existing synced ledger tables.
2. With authorized access to the existing Supabase project, take the standard pre-release backup and apply the two reviewed migrations in order. Verify the authenticated RPC grants and owner isolation. Add the exact **Authentication → URL Configuration → Redirect URLs** entry `com.expensetracker.rushiasodariya://auth/callback`. Keep the existing Netlify callback and site URL. [Supabase native mobile redirects](https://supabase.com/docs/guides/auth/native-mobile-deep-linking)
3. Verify the candidate on a physical Android device with an authorized synthetic workspace. Check the feature branch’s Netlify Deploy Preview and required GitHub checks. Once the backend and physical-device checks pass, merge through the existing protected workflow. Verify the public `/release.json` against the merged Git commit. Check Google OAuth, access to pre-existing synthetic records, and cross-device PowerSync delivery.

## Physical-device checks

- Confirm the browser sign-in returns to the app, the workspace initializes, and the same synthetic records are visible on web. Check restart, offline restart after initial sync, token expiry, sign-out, and switching between two authorized synthetic Google accounts.
- Check delivery with the app in the background, after leaving or dismissing its interface, and after reboot and unlock. Check permission revocation and regrant, system battery restrictions, offline queue replay and clearing local data. Verify that unselected sources stay out of the inbox.
- Check the configured payment apps with authorized sandbox notifications where available. Exercise pending followed by success or failure, a verified debit followed by a reversal, a partial refund, a zero-personal-share split and a repayment. Compare account balances, category budgets and friend balances.
- Confirm the same test payment on two devices and import its synthetic statement on a third. Verify one bank movement, the intended split and one history group. Verify a signed in-place APK update preserves an unsynced queue on the same device.

Notification formats and delivery vary by app, device and locale. The encrypted queue syncs while Expense Tracker is open and connected. Capture can pause when Android disconnects the listener, when access is revoked or when the authenticated session expires. Financial confirmation requires connectivity so the server can check current ledger state. The review dialog labels notification timestamps separately from transaction time.

## Rollback

Disable automatic tracking and revoke access on test devices if necessary. Roll the web app back using the verified Netlify deploy in [the existing rollback procedure](./NETLIFY_DEPLOYMENT.md#rollback), verify the release marker, and let the PWA activate the reverted worker. Keep synced and queued data and the additive database objects. To roll back the APK, build the last verified native source with a higher version code and the same signing identity, then install it over the existing APK.
