# Automatic tracking audit

The audit started from Android 2.0.4, version code 20004, source 0dc304b. Every test payment, sender, account, and ledger entry in the fixtures is fictional. Handset evidence comes from the owner's reports.

## The missed incoming payment on Samsung

The owner verified Google sign-in, existing records and the listener self-test in earlier handset testing. The owner confirmed that the missed incoming transfer generated an HDFC SMS. The supplied format reproduced two parser gaps. The 2.0.4 heading rule excluded **Credit Alert!**. The recovered parser recognized the movement but missed the parenthesized, multiline UPI reference. Both are covered by the exact fixture. The handset diagnostics for that specific alert are unavailable, so delivery to the listener and ingestion at the time remain unverified.

| Evidence for the existing payment | What it identifies |
| --- | --- |
| Notification history has no entry from a selected source | Android has supplied no visible notification from that source for this check. History can be off or incomplete. |
| A supported default Messages app is shown in history, but tracking diagnostics are waiting | Check SMS consent, the incoming filter, listener connection, redaction, and whether the notification identifies an eligible HDFC sender and alert. |
| Diagnostics show **Skipped** | Read the parser or queue reason. **Bank alert incomplete** points to the delivered format or missing fields. **Android supplied no notification text** points to hidden or unavailable content. |
| Diagnostics show **Saved in the encrypted queue** | Parsing and storage succeeded. **Sync** identifies an offline device, expired sign-in, denial, or missing acknowledgement. |
| Diagnostics show **Synced to Supabase** | Check Inbox and payment state. The server may have merged the detection with an existing reference or associated it with a reversal. |

The minimum handset evidence is the notification source and its status labels. Omit the original message and any amounts, identifiers or authentication codes.

## Notification formats

These tests cover the app's supported English-language forms. Notification delivery, wording and layout can vary with the provider, locale and Android version.

| Source | Synthetic Variations | Expected behavior | Fixture |
| --- | --- | --- | --- |
| Google Pay | Received payment, sender sent or paid the owner, amount on separate line | Incoming. Keep an eligible sender label and leave missing fields blank. | Native formats |
| Google Pay | Successful payment, separate recipient and reference, formatted rupees, balance footer | Outgoing. Convert rupees to paise, extract date, reference and recipient when present, and exclude balance. | Native formats |
| Google Pay | Collect request, conditional disclaimer, multiple charges and invalid precision | Reject requests, conflicting amounts and invalid precision. Preserve an explicit success in a notice with conditional help text. | Native core |
| PhonePe | Paid-to-you, ordinary outgoing, pending, declined, promised refund after an observed debit | Preserve direction and actual debit evidence. A promised return leaves the debit unresolved. | Native formats |
| Paytm | UPI credit and debit, refund request, refund not yet credited, posted refund, wallet offer | Keep refunds pending until completion evidence. Skip non-UPI promotions. | Native formats |
| BHIM | Incoming credit, compact sender delimiter, outgoing without party, expiry, reference-only pending | Preserve available direction and identity. Keep expiry and cancellation out of the actionable Inbox. | Native formats |
| HDFC Bank app | Both package IDs, credit and debit, available balance, original and reversal references, non-UPI deposit | Use the same HDFC mappings for both app IDs. Preserve correction references and reject unsupported deposits. | Native formats and core |
| HDFC SMS from default Google or Samsung Messages | Sender labels with and without prefixes, amount-first and account-first credit/debit, optional bank heading, line breaks, masked accounts, punctuation and named date | Extract structured details for individual review. Leave absent optional details blank. | SMS parser and Android |
| HDFC SMS containing incomplete or negative evidence | Missing amount or masked account, full account number, conflicting accounts, failures and pending claims | Fail closed. Use the relevant privacy-safe status for plausible incomplete bank alerts. | SMS parser |
| Private and unrelated content | OTPs, authentication codes, personal chat, promotions, attachments, group conversations and explicit redaction | Drop the content locally. The listener uses only fields Android delivers. | SMS parser and Android |
| Android notification fields | Compact and expanded text, structured lines, grouped child, same-amount separate payments, summary and hidden preview | Read one alert or complementary detail lines. Skip summaries, multiple payments and hidden content. | Android |

## Payment lifecycle, review and duplicates

| Scenario | Expected behavior | Fixture |
| --- | --- | --- |
| Credit and ordinary outgoing payment | Keep the alert direction. The user chooses income, expense, friend settlement or another appropriate category. | Native, browser and PostgreSQL |
| Equal split and individual friend shares | Allocate integer paise so the shares equal the debit. Only the user's share contributes to personal spending. | Web units and PostgreSQL |
| Friend repayments both ways and loan recovery or repayment | Use the selected friend and debt. Preserve the recorded bank movement and reject over-settlement. | PostgreSQL |
| Pending then success, or pending then failure | Preserve one payment for a stable notification identity or exact reference. Confirm pending evidence only after the owner verifies it posted. | Native and PostgreSQL |
| Failed, expired or cancelled without a debit | Keep short-lived replay evidence outside the actionable Inbox. Create no ledger entry. | Native and PostgreSQL |
| Failure with a real debit, including a promise of refund | Keep the debit unresolved while the return is unconfirmed. | Native formats and PostgreSQL |
| Matched HDFC unverified evidence and app failure in either arrival order | Keep an individually reviewable bank movement. Require owner verification. | PostgreSQL |
| Reversal before or after debit | Link exact evidence. Reconcile unposted pairs without creating a financial record. Require correction review for a booked debit. | Native formats and PostgreSQL |
| Partial merchant and split refund | Confirm posted refunds against the original accounting, including earlier refunds and outstanding shares. | Native formats, web units and PostgreSQL |
| Same reference across SMS and a payment app, replay, missing acknowledgement | Merge to one Inbox item and one eventual ledger entry. SMS-only or conflicting bank evidence requires explicit verification. | Upload, browser and PostgreSQL |
| Separate same-value payments and no-reference duplicates | Keep distinct references separate. Without strong identification, require review of possible duplicates. | PostgreSQL |
| Statement duplicate, double confirmation and two simultaneous reviews | Link exact ledger matches. Repeated requests preserve only one completed financial movement. | PostgreSQL |
| Default and suffix-specific account mapping, missing party or time | Suggest the configured account and keep review fields editable. The notification arrival time stays separate from transaction time. | Android, browser and Inbox |

## Android lifecycle, offline and synchronization

| Scenario | Expected behavior | Fixture or device evidence |
| --- | --- | --- |
| Granted listener, harmless callback, default SMS lookup and Activity resume | Connect the Android listener. The self-test creates no queue or ledger entry. Refresh the supported default after return. | Android instrumentation. The owner had a successful handset self-test. |
| App, direction or SMS opt-in switched off, historic alerts and work profile | Accept only a current, opted-in source in the current Android profile. | Android instrumentation and source review. |
| App in background, listener connected | The Android listener receives the local self-test while the activity is stopped. Synthetic Messages layouts and encrypted queue insertion are exercised separately. | Android instrumentation. Actual Messages delivery and Samsung background behavior require handset evidence. |
| Offline capture and app reopen or reconnect | Preserve encrypted structured rows, display pending entries and refresh the Inbox once accepted. | Android instrumentation and browser simulation. |
| Permission revocation, force-stop, reboot, system battery policies and redaction | Capture depends on Android binding and delivered notification fields. Existing queued work can retry after reconnect and valid sign-in. | Android listener documentation and handset gate. |
| Token expiry, sign-out and account change | Pause new capture after expiry. Clear binding on sign-out and prevent other owners from reading or uploading the queue. | Native owner gate, Android and PostgreSQL. Real account switching remains a handset check. |
| Denial, transient failure and missing or partial acknowledgement | Keep all unacknowledged rows and allow safe replay. | Upload unit tests, browser and PostgreSQL. |
| Malformed row at the queue head or a permanent server rejection | Preserve invalid rows locally. Let later valid pages sync and isolate a rejected event after the database rolls back the batch. | Upload unit tests and browser/PostgreSQL fixture. |
| Multi-user isolation, financial review and existing ledger compatibility | Each owner sees only their own data. No ingestion changes a ledger balance by itself. | PostgreSQL. |

## Test locations

- [Native format fixtures](../android/app/src/test/java/com/expensetracker/rushiasodariya/PaymentNoticeFormatsTest.java) · [Native core fixtures](../android/app/src/test/java/com/expensetracker/rushiasodariya/PaymentNoticeTest.java) · [SMS parser fixtures](../android/app/src/test/java/com/expensetracker/rushiasodariya/BankSmsNoticeTest.java)
- [Android instrumentation fixtures](../android/app/src/androidTest/java/com/expensetracker/rushiasodariya/CapturePipelineTest.java) · [Android listener lifecycle](https://developer.android.com/reference/android/service/notification/NotificationListenerService.html) · [Android notification privacy](https://developer.android.com/about/versions/15/behavior-changes-all#otp-redaction)
- [Web units](../src/lib/upi/model.test.ts) · [Upload tests](../src/lib/upi/upload.test.ts) · [PostgreSQL fixtures](../tests/upi-postgres.mjs)

## Release gate

The emulator and fixture results cover behavior that can be reproduced independently of the phone. Verify one synced Inbox item for each direction on the Samsung using normal activity. Keep the draft and production deployment at the existing release gate. Migration 00013 is rehearsed locally. Before hosted use, take an encrypted backup, verify restoration, rehearse on an isolated target and confirm the existing function definition, owner policies and execution grants. The existing backend supports ordinary capture and review in both directions. The new conflict handling and manual reversal of an ordinary bank credit require 00013.
