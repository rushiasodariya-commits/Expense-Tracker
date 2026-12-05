package com.expensetracker.rushiasodariya;

import android.app.Notification;
import android.content.Context;
import android.os.Bundle;
import android.provider.Telephony;
import androidx.core.app.NotificationCompat;
import java.time.LocalDate;
import java.time.ZoneId;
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
    private static final String HEADER = "\\A(?:(?:HDFC\\s+Bank\\s+)?(?:UPI\\s+)?(?:(?:payment|transaction)\\s+)?(?:alert|update)\\s*[:!.-]?\\s*)?";
    private static final String VERB = "(?<verb>sent|paid|debited|received|credited)\\b";
    private static final Pattern VERB_FIRST = rule(HEADER + VERB + "\\s+(?:by\\s+)?" + PaymentNotice.MONEY + "(?=\\s|[.,;]|$)");
    private static final Pattern AMOUNT_FIRST = rule(HEADER + PaymentNotice.MONEY + "\\s+(?:(?:was|has\\s+been)\\s+)?" + VERB);
    private static final Pattern ACCOUNT = rule("\\b(from|to|in|into)\\s+(?:your\\s+)?HDFC\\s+Bank\\s+(?:a/c|acct\\.?|account)\\s*(?:(?:no\\.?|number)\\s*)?(?:ending\\s+(?:in|with)\\s*|(?:[x*•]\\s*)+)(\\d{4})(?!\\d)");
    private static final Pattern NON_POSTED = rule("\\b(?:failed|failure|declined|unsuccessful|pending|cancelled|canceled|reversal|reversed|refund(?:ed)?|not\\s+(?:(?:been|be)\\s+)?(?:debited|credited|sent|paid)|payment request|collect request|will be (?:debited|credited|sent|paid))\\b");
    private static final Pattern REDACTED = rule("\\A(?:content hidden|notification content hidden|sensitive notification content hidden)[.!]?\\z");
    private static final Pattern MESSAGE_COUNT = rule("\\A(?:new messages?|\\d+ new messages?)[.!]?\\z");

    record Alert(Result result, long postedAt) {}

    private BankSmsNotice() {}

    static boolean isMessagesPackage(String packageName) {
        return GOOGLE_MESSAGES.equals(packageName) || SAMSUNG_MESSAGES.equals(packageName);
    }

    static String defaultMessagesPackage(Context context) {
        try {
            String packageName = Telephony.Sms.getDefaultSmsPackage(context);
            return isMessagesPackage(packageName) ? packageName : null;
        } catch (SecurityException ignored) {
            return null;
        }
    }

    static Result parse(CharSequence sender, CharSequence text) {
        if (!bankSender(sender)) return Result.rejected(Rejection.UNSUPPORTED_SOURCE);
        if (text == null || text.length() == 0) return Result.rejected(Rejection.NO_TEXT);
        if (text.length() > MAX_LENGTH) return Result.rejected(Rejection.TEXT_TOO_LONG);
        String message = PaymentNotice.normalize(text.toString());
        if (message.isEmpty() || REDACTED.matcher(message).matches() || MESSAGE_COUNT.matcher(message).matches()) {
            return Result.rejected(Rejection.NO_TEXT);
        }
        if (PaymentNotice.privateContent(message)) return Result.rejected(Rejection.PRIVATE_CONTENT);
        if (NON_POSTED.matcher(message).find()) return Result.rejected(Rejection.NON_PAYMENT);

        Matcher movement = VERB_FIRST.matcher(message);
        int amountGroup = 2;
        if (!movement.find()) {
            movement = AMOUNT_FIRST.matcher(message);
            amountGroup = 1;
            if (!movement.find()) return Result.rejected(Rejection.NON_PAYMENT);
        }
        String verb = movement.group("verb");
        boolean incoming = "received".equalsIgnoreCase(verb) || "credited".equalsIgnoreCase(verb);
        long amount = PaymentNotice.minorUnits(movement.group(amountGroup));
        Matcher account = ACCOUNT.matcher(message).region(movement.end(), message.length());
        if (!account.find() || amount <= 0 || amount > 999_999_999_999L) return Result.rejected(Rejection.BANK_ALERT_INCOMPLETE);
        boolean sourceAccount = "from".equalsIgnoreCase(account.group(1));
        String suffix = account.group(2);
        if (incoming == sourceAccount || account.find()) return Result.rejected(Rejection.CONFLICTING_DIRECTIONS);

        String direction = incoming ? "incoming" : "outgoing";
        String[] time = PaymentNotice.transactionTime(message);
        if (time[0] != null) {
            LocalDate day = LocalDate.parse(time[0]);
            if (day.getYear() < 2000 || day.isAfter(LocalDate.now(ZoneId.of("Asia/Kolkata")))) time = new String[2];
        }
        String party = PaymentNotice.party(direction, message);
        String reference = PaymentNotice.paymentReference(message);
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
            if (compact != null && compact.length() <= 80 && REDACTED.matcher(PaymentNotice.normalize(compact.toString())).matches()) {
                return bankSender(title) ? new Alert(Result.rejected(Rejection.NO_TEXT), postedAt) : null;
            }
            if (extras.containsKey(Notification.EXTRA_MESSAGES)) {
                // If Android hides messaging details, do not fall back to older or alternate text.
                var style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(notification);
                if (style != null && style.isGroupConversation()) return null;
                List<NotificationCompat.MessagingStyle.Message> messages = style == null ? List.of() : style.getMessages();
                if (messages.isEmpty()) {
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
