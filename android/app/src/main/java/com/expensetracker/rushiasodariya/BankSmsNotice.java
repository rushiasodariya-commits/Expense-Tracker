package com.expensetracker.rushiasodariya;

import android.app.Notification;
import android.content.Context;
import android.os.Bundle;
import android.provider.Telephony;
import androidx.core.app.NotificationCompat;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static com.expensetracker.rushiasodariya.PaymentNotice.Rejection;
import static com.expensetracker.rushiasodariya.PaymentNotice.Result;
import static com.expensetracker.rushiasodariya.PaymentNotice.rule;

/** Reads only the latest delivered notification item from an opted-in, supported Messages app. */
final class BankSmsNotice {
    static final String GOOGLE_MESSAGES = "com.google.android.apps.messaging";
    static final String SAMSUNG_MESSAGES = "com.samsung.android.messaging";
    private static final int MAX_LENGTH = 2400;
    private static final Pattern SENDER = rule("\\A(?:[A-Z]{2}-)?HDFCB[KN](?:-[A-Z])?\\z");
    private static final String HEADER = "\\A(?:Dear\\s+(?:Customer|Account\\s+Holder)\\s*[,.:!]?\\s*)?" +
        "(?:(?:HDFC\\s+Bank\\s*[:!.-]|(?:HDFC\\s+Bank\\s+)?(?:UPI\\s+)?(?:(?:payment|transaction|credit|debit)\\s+)?(?:alert|update)\\s*[:!.-]?)\\s*)?";
    private static final String AMOUNT_LABEL = "(?:(?:amount|amt\\.?)\\s*:?\\s*)?";
    private static final String VERB = "(?<verb>sent|paid|debited|received|credited)\\b";
    private static final String ACCOUNT_LABEL = "(?:a/c|acct\\.?|account)";
    private static final String MASKED_ACCOUNT = "(?:your\\s+)?(?:HDFC\\s+Bank\\s+)?" + ACCOUNT_LABEL +
        "\\s*(?:(?:no\\.?|number)\\s*)?(?:ending\\s+(?:(?:in|with)\\s+)?|(?:[x*•]\\s*)+-?\\s*)(?<suffix>\\d{4})(?!\\d)";
    private static final String COMPLETED = "(?:(?:was|is|has\\s+been)\\s+)?";
    private static final String EXPLICIT_AMOUNT = "(?:(?:by|with|for|with\\s+an\\s+amount\\s+of)\\s+)?" + AMOUNT_LABEL +
        PaymentNotice.MONEY + "(?=\\s|[.,;]|$)";
    private static final Pattern VERB_FIRST = rule(HEADER + "(?:you\\s+(?:have\\s+)?)?" + VERB + "\\s+" + EXPLICIT_AMOUNT);
    private static final Pattern AMOUNT_FIRST = rule(HEADER + AMOUNT_LABEL + PaymentNotice.MONEY + "\\s+" + COMPLETED + VERB);
    private static final Pattern ACCOUNT_FIRST = rule(HEADER + MASKED_ACCOUNT + "\\s+" + COMPLETED + VERB + "\\s+" + EXPLICIT_AMOUNT);
    private static final Pattern ACCOUNT = rule("\\b(?<position>from|to|in|into)(?:\\s*[:=-]\\s*|\\s+)" + MASKED_ACCOUNT);
    private static final Pattern BANK_MOVEMENT = rule("\\b" + VERB + "(?s:.*?)\\b" + ACCOUNT_LABEL + "\\b|\\b" + ACCOUNT_LABEL + "\\b(?s:.*?)\\b(?:sent|paid|debited|received|credited)\\b");
    private static final Pattern BANK_AMOUNT = rule(PaymentNotice.MONEY);
    private static final Pattern PARENTHESIZED_UPI_REFERENCE = rule("\\(\\s*UPI\\s+(?!0{12}\\b)(\\d{12})\\s*\\)");
    private static final Pattern NON_POSTED = rule("\\b(?:failed|failure|declined|unsuccessful|pending|cancelled|canceled|reversal|reversed|refund(?:ed)?|not\\s+(?:yet\\s+)?(?:(?:been|be)\\s+)?(?:debited|credited|sent|paid)|payment request|collect request|will be (?:debited|credited|sent|paid))\\b");
    private static final Pattern MESSAGE_COUNT = rule("\\A(?:new messages?|\\d+ new messages?)[.!]?\\z");

    record Alert(Result result, long postedAt) {}

    private BankSmsNotice() {}

    static boolean isMessagesPackage(String packageName) {
        return GOOGLE_MESSAGES.equals(packageName) || SAMSUNG_MESSAGES.equals(packageName);
    }

    static String defaultSmsPackage(Context context) {
        try {
            return Telephony.Sms.getDefaultSmsPackage(context);
        } catch (SecurityException ignored) {
            return null;
        }
    }

    static Result parse(CharSequence sender, CharSequence text) {
        if (!bankSender(sender)) return Result.rejected(Rejection.UNSUPPORTED_SOURCE);
        if (text == null || text.length() == 0) return Result.rejected(Rejection.NO_TEXT);
        if (text.length() > MAX_LENGTH) return Result.rejected(Rejection.TEXT_TOO_LONG);
        String message = PaymentNotice.normalize(text.toString());
        if (message.isEmpty() || PaymentNotice.redacted(message) || MESSAGE_COUNT.matcher(message).matches()) {
            return Result.rejected(Rejection.NO_TEXT);
        }
        if (PaymentNotice.privateContent(message)) return Result.rejected(Rejection.PRIVATE_CONTENT);
        if (PaymentNotice.unrelatedContent(message) || NON_POSTED.matcher(message).find()) return Result.rejected(Rejection.NON_PAYMENT);

        Matcher movement = VERB_FIRST.matcher(message);
        if (!movement.find()) {
            movement = AMOUNT_FIRST.matcher(message);
            if (!movement.find()) {
                movement = ACCOUNT_FIRST.matcher(message);
                if (!movement.find()) {
                    return Result.rejected(BANK_MOVEMENT.matcher(message).find() && BANK_AMOUNT.matcher(message).find()
                        ? Rejection.BANK_ALERT_INCOMPLETE : Rejection.NON_PAYMENT);
                }
            }
        }
        String verb = movement.group("verb");
        boolean incoming = "received".equalsIgnoreCase(verb) || "credited".equalsIgnoreCase(verb);
        long amount = PaymentNotice.minorUnits(movement.group("amount"));
        if (amount <= 0 || amount > 999_999_999_999L) return Result.rejected(Rejection.BANK_ALERT_INCOMPLETE);

        Matcher account = ACCOUNT.matcher(message).region(movement.end(), message.length());
        String suffix;
        if (movement.pattern() == ACCOUNT_FIRST) {
            suffix = movement.group("suffix");
        } else {
            if (!account.find()) return Result.rejected(Rejection.BANK_ALERT_INCOMPLETE);
            if (incoming == "from".equalsIgnoreCase(account.group("position"))) return Result.rejected(Rejection.CONFLICTING_DIRECTIONS);
            suffix = account.group("suffix");
        }
        if (account.find()) return Result.rejected(Rejection.CONFLICTING_DIRECTIONS);

        String direction = incoming ? "incoming" : "outgoing";
        String[] time = PaymentNotice.transactionTime(message);
        String party = PaymentNotice.party(direction, message);
        String reference = PaymentNotice.paymentReference(message);
        if (reference == null) {
            Matcher bracketed = PARENTHESIZED_UPI_REFERENCE.matcher(message);
            if (bracketed.find()) reference = bracketed.group(1);
        }
        // A notification and its sender label are unverified evidence. The existing review
        // flow requires verification for unknown status and offers all applicable classifications.
        return new Result(new PaymentNotice.Payment(amount, direction, "payment", "unknown", false,
            party, suffix, reference, null, time[0], time[1], reference == null ? 55 : 65), null);
    }

    static Alert read(Notification notification, long postedAt, long eligibleSince) {
        if (notification == null || (notification.flags & Notification.FLAG_GROUP_SUMMARY) != 0) return null;
        Bundle extras = notification.extras;
        if (extras == null || extras.getBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION)) return null;
        try {
            CharSequence compactTitle = extras.getCharSequence(Notification.EXTRA_TITLE);
            CharSequence expandedTitle = extras.getCharSequence(Notification.EXTRA_TITLE_BIG);
            CharSequence title = bankSender(compactTitle) ? compactTitle : expandedTitle;
            CharSequence compact = extras.getCharSequence(Notification.EXTRA_TEXT);
            if (PaymentNotice.redacted(compact) || PaymentNotice.redacted(compactTitle)) {
                return bankSender(title) ? new Alert(Result.rejected(Rejection.NO_TEXT), postedAt) : null;
            }
            if (extras.containsKey(Notification.EXTRA_MESSAGES)) {
                // If Android hides messaging details, do not fall back to older or alternate text.
                var style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(notification);
                if (style != null && style.isGroupConversation()) return null;
                List<NotificationCompat.MessagingStyle.Message> messages = style == null ? null : style.getMessages();
                if (messages == null || messages.isEmpty()) {
                    return bankSender(title) ? new Alert(Result.rejected(Rejection.NO_TEXT), postedAt) : null;
                }
                var latest = messages.get(messages.size() - 1);
                var sender = latest.getPerson();
                long when = latest.getTimestamp();
                if (sender == null || !bankSender(sender.getName()) || when < eligibleSince || latest.getDataUri() != null) return null;
                return classify(sender.getName(), latest.getText(), Math.min(when, postedAt));
            }
            if (!bankSender(title)) return null;
            if (notification.when > 0 && notification.when < eligibleSince) return null;
            long when = notification.when > 0 ? Math.min(notification.when, postedAt) : postedAt;
            CharSequence[] lines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES);
            if (lines != null && lines.length > 1) return null;
            if (compact != null) {
                if (compact.length() > MAX_LENGTH) return new Alert(Result.rejected(Rejection.TEXT_TOO_LONG), when);
                if (PaymentNotice.privateContent(PaymentNotice.normalize(compact.toString()))) return null;
            }
            CharSequence expanded = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
            CharSequence text = expanded != null ? expanded : compact;
            if (text == null && lines != null && lines.length == 1) text = lines[0];
            return classify(title, text, when);
        } catch (RuntimeException ignored) {
            // A redacted or malformed notification is never read through another API.
            return null;
        }
    }

    private static Alert classify(CharSequence sender, CharSequence text, long postedAt) {
        Result result = parse(sender, text);
        Rejection reason = result.rejection();
        if (reason == Rejection.UNSUPPORTED_SOURCE || reason == Rejection.PRIVATE_CONTENT || reason == Rejection.NON_PAYMENT) return null;
        return new Alert(result, postedAt);
    }

    private static boolean bankSender(CharSequence sender) {
        return sender != null && sender.length() <= 24 && SENDER.matcher(PaymentNotice.normalize(sender.toString())).matches();
    }
}
