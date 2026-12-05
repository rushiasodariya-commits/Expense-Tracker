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

    enum Rejection {
        UNSUPPORTED_SOURCE, NO_TEXT, TEXT_TOO_LONG, PRIVATE_CONTENT, NON_PAYMENT, MISSING_DETAILS,
        CONFLICTING_AMOUNTS, CONFLICTING_DIRECTIONS, UNRECOGNIZED_STATUS, GROUP_SUMMARY, MULTIPLE_LINES,
        UNREADABLE_NOTIFICATION, BANK_ALERT_INCOMPLETE
    }

    record Result(Payment payment, Rejection rejection) {
        static Result rejected(Rejection reason) {
            return new Result(null, reason);
        }
    }

    static final String HDFC = "com.snapwork.hdfc";
    private static final String NEW_HDFC = "com.hdfcbank.android.now";
    private record Source(Pattern paymentContext, boolean bank) {}
    private record Amount(Long paise, boolean conflict) {}
    private static final Map<String, Source> SOURCES = Map.of(
        "com.google.android.apps.nbu.paisa.user", new Source(rule("google pay|\\b(?:upi|payment|money|paid|sent|received|transfer|transferred)\\b"), false),
        "com.phonepe.app", new Source(rule("phonepe|\\b(?:upi|payment|money|paid|sent|received|transfer|transferred)\\b"), false),
        "net.one97.paytm", new Source(rule("\\bupi\\b|paytm upi|upi lite"), false),
        "in.org.npci.upiapp", new Source(rule("bhim|\\bupi\\b|payment|transaction"), false),
        HDFC, new Source(rule("\\bupi\\b|vpa"), true)
    );
    private static final Pattern PRIVATE = rule("\\b(?:otp|pin|mpin|passcode|password|verification code|authentication code|security code|sign[ -]?in|log[ -]?in|one[ -]time|do not share|code to verify)\\b");
    private static final Pattern IRRELEVANT = rule("\\b(?:collect request|payment request|requested|requests? (?:money|₹|rs\\b)|asked you|reminder|offer|up to|earn cashback|pay now|pre-approved|available limit|rewards? points)\\b");
    static final String MONEY = "(?:₹|\\bINR\\b|\\bRs\\.?\\s*)\\s*(\\d{1,3}(?:,\\d{2})*,\\d{3}(?:\\.\\d{1,2})?|\\d{1,10}(?:\\.\\d{1,2})?)(?![\\d,]|\\.\\d)";
    private static final Pattern AMOUNT = rule(MONEY);
    private static final Pattern BALANCE_AMOUNT = rule("\\b(?:(?:avl\\.?|avail\\.?|available|remaining)\\s+)?bal(?:ance)?\\.?\\s*(?:is\\b\\s*)?[:=]?\\s*" + MONEY);
    private static final Pattern AMOUNT_TO_RECIPIENT = rule(MONEY + "\\s+(?:to|at)\\s+\\p{L}|\\bto\\s*:\\s*\\p{L}");
    private static final Pattern ORIGINAL = rule("\\b(?:original|against)\\s+(?:upi\\s+)?(?:txn\\s+|transaction\\s+)?(?:ref(?:erence)?|rrn|utr|id)(?:\\s*(?:no\\.?|number|id))?\\s*[:#-]?\\s*(\\d{12})(?!\\d)");
    private static final Pattern REFERENCE = rule("\\b(?:(?:upi\\s+)?(?:ref(?:erence)?|rrn|utr)|upi\\s+(?:transaction|txn)\\s+id)(?:\\s*(?:no\\.?|number|id))?\\s*[:#-]?\\s*(\\d{12})(?!\\d)");
    private static final Pattern MASKED_ACCOUNT = rule("\\b(?:a/c|acct|account|a/c no\\.?)\\s*(?:ending\\s+(?:in|with)\\s*|(?:[x*•]\\s*){2,})(\\d{4})(?!\\d)");
    private static final Pattern DATE = rule("\\b(?:on\\s+)?(\\d{1,2})[/-](\\d{1,2})[/-](20\\d{2}|\\d{2})(?![\\d/.-])(?:\\s+(?:at\\s+)?([0-2]\\d):([0-5]\\d)(?::([0-5]\\d))?(?![\\d:]))?");
    private static final Pattern NOT_BOOKED = rule("\\b(?:not (?:been )?(?:debited|credited)|no (?:bank )?debit|will be (?:refunded|reversed|credited|debited|sent|paid|transferred)|if (?:the )?amount (?:was |is )?debited)\\b");
    private static final Pattern BOOKED_DEBIT = rule("\\b(?:debited|deducted|money was taken)\\b");
    private static final Pattern BOOKED_CREDIT = rule("\\b(?:credited|received)\\b");
    private static final Pattern OUTGOING = rule("\\b(?:paid|sent|transferred|payment (?:to|of|pending|failed|cancelled)|sending)\\b");
    private static final Pattern COMPLETED_PAYMENT = rule("\\b(?:payment|transfer|transaction)\\s+(?:(?:was|is)\\s+)?(?:success(?:ful(?:ly)?)?|complete(?:d)?)\\b");
    private static final Pattern SUCCESS = rule("\\b(?:successful(?:ly)?|success|completed|paid|sent|transferred|received|credited)\\b");
    private static final Pattern FAILED = rule("\\b(?:failed|failure|declined|unsuccessful|could(?: not|n't) (?:pay|send)|not successful)\\b");
    private static final Pattern CANCELLED = rule("\\b(?:cancelled|canceled|expired)\\b");
    private static final Pattern PENDING = rule("\\b(?:pending|processing|initiated|in progress|awaiting|on hold)\\b");
    private static final Pattern REVERSED = rule("\\b(?:reversed|reversal (?:complete|successful|processed)|credited back|amount returned|money returned)\\b");
    private static final Pattern REFUND = rule("\\brefund(?:ed)?\\b");

    private PaymentNotice() {}

    static String sourceForPackage(String packageName) {
        if (NEW_HDFC.equals(packageName)) return HDFC;
        return supports(packageName) ? packageName : null;
    }

    static boolean supports(String source) {
        return source != null && SOURCES.containsKey(source);
    }

    static Result parse(String sourceId, String text) {
        if (!supports(sourceId)) return Result.rejected(Rejection.UNSUPPORTED_SOURCE);
        Source source = SOURCES.get(sourceId);
        String message = normalize(text);
        if (message.isEmpty()) return Result.rejected(Rejection.NO_TEXT);
        if (message.length() > 2400) return Result.rejected(Rejection.TEXT_TOO_LONG);
        if (privateContent(message)) return Result.rejected(Rejection.PRIVATE_CONTENT);
        if (has(IRRELEVANT, message) || !has(source.paymentContext(), message)) return Result.rejected(Rejection.NON_PAYMENT);

        String original = reference(ORIGINAL.matcher(message));
        String ref = paymentReference(message);
        Amount detectedAmount = amount(BALANCE_AMOUNT.matcher(message).replaceAll(" "));
        if (detectedAmount.conflict()) return Result.rejected(Rejection.CONFLICTING_AMOUNTS);
        Long amount = detectedAmount.paise();
        if (amount == null && ref == null && original == null) return Result.rejected(Rejection.MISSING_DETAILS);

        boolean negated = has(NOT_BOOKED, message);
        boolean debit = !negated && has(BOOKED_DEBIT, message);
        boolean credit = !negated && has(BOOKED_CREDIT, message);
        boolean failure = has(FAILED, message);
        boolean cancellation = has(CANCELLED, message);
        boolean pending = has(PENDING, message);
        boolean reversal = !negated && has(REVERSED, message);
        boolean refund = !reversal && !negated && !failure && !cancellation && has(REFUND, message);

        String kind = reversal ? "reversal" : refund ? "refund" : "payment";
        boolean completed = has(COMPLETED_PAYMENT, message);
        boolean outgoing = debit || has(OUTGOING, message) || (completed && has(AMOUNT_TO_RECIPIENT, message));
        String direction = reversal || refund || credit ? "incoming" : outgoing ? "outgoing" : "unknown";
        if (debit && credit && !reversal && !refund) return Result.rejected(Rejection.CONFLICTING_DIRECTIONS);
        String status;
        if (reversal) status = pending && !credit ? "pending" : "reversed";
        else if (refund) status = credit || (!pending && has(rule("\\b(?:refunded|processed|completed|successful(?:ly)?)\\b"), message)) ? "refunded" : "pending";
        else if (failure || cancellation) status = debit ? "debited_unresolved" : failure ? "failed" : "cancelled";
        else if (pending) status = debit ? "debited_unresolved" : "pending";
        else if (!negated && direction.equals("incoming") && credit) status = "successful";
        else if (!negated && !source.bank() && direction.equals("outgoing") && (completed || has(SUCCESS, message))) status = "successful";
        else if (debit) status = "debited_unresolved";
        else if (ref != null && has(rule("\\b(?:upi|transaction)\\b"), message)) status = "unknown";
        else return Result.rejected(Rejection.UNRECOGNIZED_STATUS);

        boolean temporary = status.equals("failed") || status.equals("cancelled");
        if (temporary && ref == null && amount == null) return Result.rejected(Rejection.MISSING_DETAILS);
        String[] time = transactionTime(message);
        Matcher account = MASKED_ACCOUNT.matcher(message);
        String suffix = account.find() ? account.group(1) : null;
        String party = temporary ? null : party(direction, message);
        int confidence = (amount == null ? 0 : 35) + (direction.equals("unknown") ? 0 : 20) +
            (ref == null && original == null ? 0 : 25) + (status.equals("unknown") ? 0 : 15) + (party == null ? 0 : 5);
        return new Result(new Payment(amount, direction, kind, status, debit && !reversal && !refund, party, suffix, ref, original,
            time[0], time[1], confidence), null);
    }

    static String normalize(String text) {
        return text.replace('\u00a0', ' ').replace('\u202f', ' ').replace('\u2007', ' ')
            .replaceAll("[\\u200e\\u200f\\u2066-\\u2069]", "").strip();
    }

    static boolean privateContent(String text) {
        return has(PRIVATE, text);
    }

    static Pattern rule(String pattern) {
        return Pattern.compile(pattern, Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
    }

    private static boolean has(Pattern pattern, String text) {
        return pattern.matcher(text).find();
    }

    private static String reference(Matcher matcher) {
        return matcher.find() && !matcher.group(1).equals("000000000000") ? matcher.group(1) : null;
    }

    static String paymentReference(String message) {
        return reference(REFERENCE.matcher(ORIGINAL.matcher(message).replaceAll(" ")));
    }

    static long minorUnits(String value) {
        String[] units = value.replace(",", "").split("\\.", -1);
        long paise = Long.parseLong(units[0]) * 100L;
        return units.length == 1 ? paise : paise + Integer.parseInt(units[1]) * (units[1].length() == 1 ? 10 : 1);
    }

    private static Amount amount(String message) {
        Matcher matcher = AMOUNT.matcher(message);
        Long found = null;
        while (matcher.find()) {
            long paise = minorUnits(matcher.group(1));
            if (paise <= 0 || paise > 999_999_999_999L || (found != null && found != paise)) return new Amount(null, true);
            found = paise;
        }
        return new Amount(found, false);
    }

    static String party(String direction, String message) {
        if (direction.equals("unknown")) return null;
        String separator = direction.equals("incoming") ? "from" : "to|at";
        Matcher counterparty = rule("\\b(?:" + separator + ")\\s*:?\\s+(.{2,90}?)(?=\\s+(?:(?:with\\s+)?(?:upi|ref|rrn|utr|vpa)\\b|on\\s+\\d|using\\b|via\\b|successfully\\b|has been\\b)|[;\\r\\n]|\\.(?:\\s|$)|$)").matcher(message);
        while (counterparty.find()) {
            String value = counterparty.group(1).strip().replaceAll("\\s+", " ");
            if (value.matches("[\\p{L}][\\p{L}\\p{M}\\d .&'’_-]{1,69}") &&
                !has(rule("\\d{5}|\\b(?:bank account|a/c|acct|account|your|you|bank ref|unknown|balance)\\b"), value)) return value;
        }
        return null;
    }

    static String[] transactionTime(String text) {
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
