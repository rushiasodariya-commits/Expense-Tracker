package com.expensetracker.rushiasodariya;

import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Reads structured evidence from the supported apps without retaining the input. */
final class PaymentNotice {
    record Payment(Long amount, String direction, String kind, String status, boolean debit,
                   String party, String suffix, String reference, String originalReference,
                   String day, String occurredAt, int confidence) {}

    private record Source(Pattern paymentContext, boolean bank) {}
    private static final Map<String, Source> SOURCES = Map.of(
        "com.google.android.apps.nbu.paisa.user", new Source(rule("google pay|\\bupi\\b|payment|money|paid|sent|received"), false),
        "com.phonepe.app", new Source(rule("phonepe|\\bupi\\b|payment|money|paid|sent|received"), false),
        "net.one97.paytm", new Source(rule("\\bupi\\b|paytm upi|upi lite"), false),
        "in.org.npci.upiapp", new Source(rule("bhim|\\bupi\\b|payment|transaction"), false),
        "com.snapwork.hdfc", new Source(rule("\\bupi\\b|vpa"), true)
    );
    private static final Pattern PRIVATE = rule("\\b(?:otp|pin|mpin|passcode|password|verification code|authentication code|security code|sign[ -]?in|log[ -]?in|one[ -]time|do not share|code to verify)\\b");
    private static final Pattern IRRELEVANT = rule("\\b(?:collect request|payment request|requested|requests? (?:money|₹|rs\\b)|asked you|reminder|offer|up to|earn cashback|pay now|pre-approved|available limit|rewards? points)\\b");
    private static final Pattern AMOUNT = rule("(?:₹|\\bINR\\b|\\bRs\\.?\\s*)\\s*(\\d{1,3}(?:,\\d{2})*,\\d{3}(?:\\.\\d{1,2})?|\\d{1,10}(?:\\.\\d{1,2})?)(?![\\d,]|\\.\\d)");
    private static final Pattern ORIGINAL = rule("\\b(?:original|against)\\s+(?:upi\\s+)?(?:txn\\s+|transaction\\s+)?(?:ref(?:erence)?|rrn|utr|id)(?:\\s*(?:no\\.?|number|id))?\\s*[:#-]?\\s*(\\d{12})(?!\\d)");
    private static final Pattern REFERENCE = rule("\\b(?:(?:upi\\s+)?(?:ref(?:erence)?|rrn|utr)|upi\\s+(?:transaction|txn)\\s+id)(?:\\s*(?:no\\.?|number|id))?\\s*[:#-]?\\s*(\\d{12})(?!\\d)");
    private static final Pattern MASKED_ACCOUNT = rule("\\b(?:a/c|acct|account|a/c no\\.?)\\s*(?:ending\\s+(?:in|with)\\s*|(?:[x*•]\\s*){2,})(\\d{4})(?!\\d)");
    private static final Pattern DATE = rule("\\b(?:on\\s+)?(\\d{1,2})[/-](\\d{1,2})[/-](20\\d{2}|\\d{2})(?![\\d/.-])(?:\\s+(?:at\\s+)?([0-2]\\d):([0-5]\\d)(?::([0-5]\\d))?(?![\\d:]))?");
    private static final Pattern NOT_BOOKED = rule("\\b(?:not (?:been )?(?:debited|credited)|no (?:bank )?debit|will be (?:refunded|reversed|credited|debited)|if (?:the )?amount (?:was |is )?debited)\\b");
    private static final Pattern BOOKED_DEBIT = rule("\\b(?:debited|deducted|money was taken)\\b");
    private static final Pattern BOOKED_CREDIT = rule("\\b(?:credited|received)\\b");
    private static final Pattern SUCCESS = rule("\\b(?:successful(?:ly)?|success|completed|paid|sent|received|credited)\\b");
    private static final Pattern FAILED = rule("\\b(?:failed|failure|declined|unsuccessful|could(?: not|n't) (?:pay|send)|not successful)\\b");
    private static final Pattern CANCELLED = rule("\\b(?:cancelled|canceled|expired)\\b");
    private static final Pattern PENDING = rule("\\b(?:pending|processing|initiated|in progress|awaiting|on hold)\\b");
    private static final Pattern REVERSED = rule("\\b(?:reversed|reversal (?:complete|successful|processed)|credited back|amount returned|money returned)\\b");
    private static final Pattern REFUND = rule("\\brefund(?:ed)?\\b");

    private PaymentNotice() {}

    static boolean supports(String source) {
        return SOURCES.containsKey(source);
    }

    static Payment parse(String sourceId, String title, String body) {
        Source source = SOURCES.get(sourceId);
        String message = ((title == null ? "" : title) + " " + (body == null ? "" : body)).strip();
        if (source == null || message.length() > 2400 || PRIVATE.matcher(message).find() ||
            IRRELEVANT.matcher(message).find() || !source.paymentContext().matcher(message).find()) return null;

        String original = reference(ORIGINAL.matcher(message));
        String ref = reference(REFERENCE.matcher(ORIGINAL.matcher(message).replaceAll(" ")));
        Long amount = amount(message);
        if (amount == null && ref == null && original == null) return null;

        boolean negated = has(NOT_BOOKED, message);
        boolean debit = !negated && has(BOOKED_DEBIT, message);
        boolean credit = !negated && has(BOOKED_CREDIT, message);
        boolean failure = has(FAILED, message);
        boolean cancellation = has(CANCELLED, message);
        boolean pending = has(PENDING, message);
        boolean reversal = !negated && has(REVERSED, message);
        boolean refund = !reversal && !negated && !failure && !cancellation && has(REFUND, message);

        String kind = reversal ? "reversal" : refund ? "refund" : "payment";
        String direction = reversal || refund || credit ? "incoming" :
            debit || has(rule("\\b(?:paid|sent|payment (?:to|of|pending|failed|cancelled)|sending)\\b"), message) ?
                "outgoing" : "unknown";
        if (debit && credit && !reversal && !refund) return null;
        String status;
        if (reversal) status = pending && !credit ? "pending" : "reversed";
        else if (refund) status = credit || (!pending && has(rule("\\b(?:refunded|processed|completed|successful(?:ly)?)\\b"), message)) ? "refunded" : "pending";
        else if (failure || cancellation) status = debit ? "debited_unresolved" : failure ? "failed" : "cancelled";
        else if (pending) status = debit ? "debited_unresolved" : "pending";
        else if (!negated && direction.equals("incoming") && credit) status = "successful";
        else if (!negated && !source.bank() && direction.equals("outgoing") && has(SUCCESS, message)) status = "successful";
        else if (debit) status = "debited_unresolved";
        else if (ref != null && has(rule("\\b(?:upi|transaction)\\b"), message)) status = "unknown";
        else return null;

        boolean temporary = status.equals("failed") || status.equals("cancelled");
        if (temporary && ref == null && amount == null) return null;
        String[] time = transactionTime(message);
        Matcher account = MASKED_ACCOUNT.matcher(message);
        String suffix = account.find() ? account.group(1) : null;
        String party = temporary ? null : party(direction, message);
        int confidence = (amount == null ? 0 : 35) + (direction.equals("unknown") ? 0 : 20) +
            (ref == null && original == null ? 0 : 25) + (status.equals("unknown") ? 0 : 15) + (party == null ? 0 : 5);
        return new Payment(amount, direction, kind, status, debit && !reversal && !refund, party, suffix, ref, original,
            time[0], time[1], confidence);
    }

    private static Pattern rule(String pattern) {
        return Pattern.compile(pattern, Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
    }

    private static boolean has(Pattern pattern, String text) {
        return pattern.matcher(text).find();
    }

    private static String reference(Matcher matcher) {
        return matcher.find() && !matcher.group(1).equals("000000000000") ? matcher.group(1) : null;
    }

    private static Long amount(String message) {
        Matcher matcher = AMOUNT.matcher(message);
        Long found = null;
        while (matcher.find()) {
            String[] units = matcher.group(1).replace(",", "").split("\\.", -1);
            long paise = Long.parseLong(units[0]) * 100L;
            if (units.length > 1) paise += Integer.parseInt(units[1]) * (units[1].length() == 1 ? 10 : 1);
            if (paise <= 0 || paise > 999_999_999_999L || (found != null && found != paise)) return null;
            found = paise;
        }
        return found;
    }

    private static String party(String direction, String message) {
        if (direction.equals("unknown")) return null;
        String separator = direction.equals("incoming") ? "from" : "to|at";
        Matcher counterparty = rule("\\b(?:" + separator + ")\\s+(.{2,90}?)(?=\\s+(?:(?:with\\s+)?(?:upi|ref|rrn|utr|vpa)\\b|on\\s+\\d|using\\b|via\\b|successfully\\b|has been\\b)|[;\\r\\n]|\\.(?:\\s|$)|$)").matcher(message);
        while (counterparty.find()) {
            String value = counterparty.group(1).strip().replaceAll("\\s+", " ");
            if (value.matches("[\\p{L}][\\p{L}\\p{M}\\d .&'’_-]{1,69}") &&
                !has(rule("\\d{5}|\\b(?:bank account|a/c|acct|account|your|you|bank ref|unknown|balance)\\b"), value)) return value;
        }
        return null;
    }

    private static String[] transactionTime(String text) {
        Matcher date = DATE.matcher(text);
        if (!date.find()) return new String[2];
        try {
            int year = Integer.parseInt(date.group(3)) + (date.group(3).length() == 2 ? 2000 : 0);
            LocalDate day = LocalDate.of(year, Integer.parseInt(date.group(2)), Integer.parseInt(date.group(1)));
            if (date.group(4) == null) return new String[] { day.toString(), null };
            LocalDateTime time = day.atTime(Integer.parseInt(date.group(4)), Integer.parseInt(date.group(5)),
                date.group(6) == null ? 0 : Integer.parseInt(date.group(6)));
            return new String[] { day.toString(), time.toInstant(ZoneOffset.ofHoursMinutes(5, 30)).toString() };
        } catch (DateTimeException invalid) {
            return new String[2];
        }
    }
}
