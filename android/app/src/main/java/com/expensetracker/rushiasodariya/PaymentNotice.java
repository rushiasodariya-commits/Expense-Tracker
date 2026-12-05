package com.expensetracker.rushiasodariya;

import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.time.temporal.ChronoField;
import java.util.HashMap;
import java.util.Locale;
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
    private static final Map<String, Source> SOURCES = new HashMap<>();
    static {
        String peer = "\\b(?:upi|payment|money|paid|sent|received|transfer|transferred)\\b";
        SOURCES.put("com.google.android.apps.nbu.paisa.user", new Source(rule("google pay|" + peer), false));
        SOURCES.put("com.phonepe.app", new Source(rule("phonepe|" + peer), false));
        SOURCES.put("net.one97.paytm", new Source(rule("\\bupi\\b"), false));
        SOURCES.put("in.org.npci.upiapp", new Source(rule("bhim|\\bupi\\b|payment|transaction"), false));
        SOURCES.put(HDFC, new Source(rule("\\bupi\\b|vpa"), true));
    }
    private static final Pattern PRIVATE = rule("\\b(?:otp|pin|mpin|passcode|password|verification code|authentication code|security code|sign[ -]?in|log[ -]?in|one[ -]time|do not share|code to verify)\\b");
    private static final Pattern IRRELEVANT = rule("\\b(?:collect request|payment request|requested|requests? (?:money|₹|rs\\b)|asked you|reminder|offer|up to|earn cashback|pay now|pre-approved|available limit|rewards? points)\\b");
    private static final Pattern REDACTED = rule("\\A(?:content hidden|notification content hidden|sensitive notification content hidden)[.!]?\\z");
    static final String MONEY = "(?:₹|\\bINR\\b|\\bRs\\.?\\s*)\\s*(?<amount>\\d{1,3}(?:,\\d{2})*,\\d{3}(?:\\.\\d{1,2})?|\\d{1,10}(?:\\.\\d{1,2})?)(?![\\d,]|\\.\\d)";
    private static final Pattern AMOUNT = rule(MONEY);
    private static final Pattern BALANCE_AMOUNT = rule("\\b(?:(?:avl\\.?|avail\\.?|available|remaining)\\s+)?bal(?:ance)?\\.?\\s*(?:is\\b\\s*)?[:=]?\\s*" + MONEY);
    private static final Pattern AMOUNT_TO_RECIPIENT = rule(MONEY + "\\s+(?:to|at)\\s+\\p{L}|\\bto\\s*:\\s*\\p{L}");
    private static final String REF_LABEL = "(?:ref(?:erence)?|rrn|utr)\\b\\.?";
    private static final String REF_NUMBER = "(?:\\s*(?:no\\.?|number|id))?\\s*[:#-]?\\s*(\\d{12})(?!\\d)";
    private static final Pattern ORIGINAL = rule("\\b(?:original|against)\\s+(?:upi\\s+)?(?:txn\\s+|transaction\\s+)?(?:" + REF_LABEL + "|id)" + REF_NUMBER);
    private static final Pattern REFERENCE = rule("\\b(?:(?:upi\\s+)?" + REF_LABEL + "|upi\\s+(?:transaction|txn)\\s+id)" + REF_NUMBER);
    private static final Pattern MASKED_ACCOUNT = rule("\\b(?:a/c|acct\\.?|account)\\s*(?:(?:no\\.?|number)\\s*)?" +
        "(?:ending\\s+(?:(?:in|with)\\s+)?|(?:[x*•]\\s*)+-?\\s*)(\\d{4})(?!\\d)");
    private static final Pattern DATE = rule("\\b(?:on\\s+)?(\\d{1,2})(?:[/-]|\\s+)(\\d{1,2}|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:[/-]|\\s+)(\\d{4}|\\d{2})(?![\\d/-]|\\.\\d)(?:\\s+(?:at\\s+)?([0-2]\\d):([0-5]\\d)(?::([0-5]\\d))?(?![\\d:]))?");
    private static final DateTimeFormatter MONTH = new DateTimeFormatterBuilder().parseCaseInsensitive().appendPattern("MMM").toFormatter(Locale.ENGLISH);
    private static final ZoneId KOLKATA = ZoneId.of("Asia/Kolkata");
    private static final String MOVEMENT = "(?:debited|deducted|credited(?:\\s+back)?|received|refunded|reversed|returned|sent|paid|transferred)";
    private static final Pattern UNBOOKED_WORDING = rule("\\b(?:not\\s+(?:yet\\s+)?(?:(?:been|be)\\s+)?" + MOVEMENT +
        "|(?:will|may|might|would|should|can)\\s+(?:be|get)\\s+" + MOVEMENT +
        "|if\\s+(?:(?:(?:the|your)\\s+)?(?:amount|money|payment|account)\\s+)?(?:(?:was|is|has been|gets)\\s+)?" + MOVEMENT +
        "|(?:request|complaint|ticket|message|notification)\\s+(?:(?:was|is|has been)\\s+)?received)\\b");
    private static final Pattern BOOKED_DEBIT = rule("\\b(?:debited|deducted|money was taken)\\b");
    private static final Pattern BOOKED_CREDIT = rule("\\b(?:credited|received)\\b");
    private static final String SENT_TO_YOU = "(?:sent|paid|transferred)\\s+(?:(?:" + MONEY + "|money|a payment)\\s+)?(?:to\\s+)?you\\b";
    private static final Pattern PEER_CREDIT = rule("\\b(?:" + SENT_TO_YOU + "|you\\s+(?:(?:have|just)\\s+)*got)\\b");
    private static final Pattern PEER_SENDER = rule("(?m)^(?:(?:Google Pay|PhonePe|Paytm UPI|BHIM(?: UPI)?)\\s*:\\s*)?" +
        "([\\p{L}][\\p{L}\\p{M}\\d .&'’_-]{1,69})\\s+" + SENT_TO_YOU);
    private static final Pattern OUTGOING = rule("\\b(?:paid|sent|transferred|payment (?:to|of|pending|failed|cancelled|canceled|expired)|sending)\\b");
    private static final Pattern COMPLETED_PAYMENT = rule("\\b(?:payment|transfer|transaction)\\s+(?:(?:was|is)\\s+)?(?:success(?:ful(?:ly)?)?|complete(?:d)?)\\b");
    private static final Pattern SUCCESS = rule("\\b(?:successful(?:ly)?|success|completed|paid|sent|transferred|received|credited)\\b");
    private static final Pattern FAILED = rule("\\b(?:failed|failure|declined|unsuccessful|could(?: not|n't) (?:pay|send)|not successful)\\b");
    private static final Pattern CANCELLED = rule("\\b(?:cancelled|canceled|expired)\\b");
    private static final Pattern PENDING = rule("\\b(?:pending|processing|initiated|in progress|awaiting|on hold)\\b");
    private static final Pattern REVERSED = rule("\\b(?:reversed|reversal (?:completed?|successful|processed)|credited back|amount returned|money returned)\\b");
    private static final Pattern REVERSAL = rule("\\breversal\\b");
    private static final Pattern REFUND = rule("\\brefund(?:ed)?\\b");
    private static final Pattern REFUND_COMPLETE = rule("\\b(?:refunded|processed|completed?|successful(?:ly)?)\\b");
    private static final Pattern UPI_CONTEXT = rule("\\b(?:upi|transaction)\\b");
    private static final Pattern PARTY_DISALLOWED = rule("\\d{5}|\\b(?:bank account|a/c|acct|account|your|you|bank ref|unknown|balance)\\b");
    private static final Pattern DETAIL_LINE = rule("\\A(?:(?:to|at|from|on)(?:\\s*:\\s*|\\s+)\\S.*|" +
        "upi\\s+(?:id|transaction\\s+id|txn\\s+id)\\b.*|" + REF_LABEL + "\\s*[:#-]?\\s*.*|" +
        "(?:(?:upi|money)\\s+)?(?:payment|transfer|transaction|refund|reversal)?\\s*" +
        "(?:successful|completed|received|sent|pending|failed|cancelled|canceled|expired|reversed|refunded)[.!]?)\\z");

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
        if (unrelatedContent(message) || !has(source.paymentContext(), message)) return Result.rejected(Rejection.NON_PAYMENT);

        String original = reference(ORIGINAL.matcher(message));
        String ref = paymentReference(message);
        Amount detectedAmount = amount(BALANCE_AMOUNT.matcher(message).replaceAll(" "));
        if (detectedAmount.conflict()) return Result.rejected(Rejection.CONFLICTING_AMOUNTS);
        Long amount = detectedAmount.paise();
        if (amount == null && ref == null && original == null) return Result.rejected(Rejection.MISSING_DETAILS);

        String movement = UNBOOKED_WORDING.matcher(message).replaceAll(" ");
        boolean debit = has(BOOKED_DEBIT, movement);
        boolean credit = has(BOOKED_CREDIT, movement) || has(PEER_CREDIT, movement);
        boolean failure = has(FAILED, message);
        boolean cancellation = has(CANCELLED, message);
        boolean pending = has(PENDING, message);
        boolean reversed = has(REVERSED, movement);
        boolean reversal = reversed || (!failure && !cancellation && pending && has(REVERSAL, movement));
        boolean refund = !reversal && !failure && !cancellation && has(REFUND, movement);

        String kind = reversal ? "reversal" : refund ? "refund" : "payment";
        boolean completed = has(COMPLETED_PAYMENT, movement);
        boolean outgoing = debit || has(OUTGOING, movement) || (completed && has(AMOUNT_TO_RECIPIENT, movement));
        String direction = reversal || refund || credit ? "incoming" : outgoing ? "outgoing" : "unknown";
        if (debit && credit && !reversal && !refund) return Result.rejected(Rejection.CONFLICTING_DIRECTIONS);
        String status;
        if (reversal) status = reversed ? "reversed" : "pending";
        else if (refund) status = credit || (!pending && has(REFUND_COMPLETE, movement)) ? "refunded" : "pending";
        else if (failure || cancellation) status = debit ? "debited_unresolved" : failure ? "failed" : "cancelled";
        else if (pending) status = debit ? "debited_unresolved" : "pending";
        else if (direction.equals("incoming") && credit) status = "successful";
        else if (!source.bank() && direction.equals("outgoing") && (completed || has(SUCCESS, movement))) status = "successful";
        else if (debit) status = "debited_unresolved";
        else if (ref != null && has(UPI_CONTEXT, message)) status = "unknown";
        else return Result.rejected(Rejection.UNRECOGNIZED_STATUS);

        boolean temporary = status.equals("failed") || status.equals("cancelled");
        if (temporary && ref == null && amount == null) return Result.rejected(Rejection.MISSING_DETAILS);
        String[] time = transactionTime(message);
        Matcher account = MASKED_ACCOUNT.matcher(message);
        String suffix = account.find() ? account.group(1) : null;
        String party = temporary ? null : party(direction, movement);
        int confidence = (amount == null ? 0 : 35) + (direction.equals("unknown") ? 0 : 20) +
            (ref == null && original == null ? 0 : 25) + (status.equals("unknown") ? 0 : 15) + (party == null ? 0 : 5);
        return new Result(new Payment(amount, direction, kind, status, debit && !reversal && !refund, party, suffix, ref, original,
            time[0], time[1], confidence), null);
    }

    static String normalize(String text) {
        return text == null ? "" : text.replace('\u00a0', ' ').replace('\u202f', ' ').replace('\u2007', ' ')
            .replaceAll("[\\u200e\\u200f\\u2066-\\u2069]", "").trim();
    }

    static boolean privateContent(String text) {
        return has(PRIVATE, text);
    }

    static boolean unrelatedContent(String text) {
        return has(IRRELEVANT, text);
    }

    static boolean redacted(CharSequence value) {
        return value != null && value.length() <= 80 && REDACTED.matcher(normalize(value.toString())).matches();
    }

    static boolean supplementalLine(String line) {
        return BALANCE_AMOUNT.matcher(line).matches() ||
            (!has(AMOUNT, line) && (DETAIL_LINE.matcher(line).matches() || REFERENCE.matcher(line).matches()));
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
            long paise = minorUnits(matcher.group("amount"));
            if (paise <= 0 || paise > 999_999_999_999L || (found != null && found != paise)) return new Amount(null, true);
            found = paise;
        }
        return new Amount(found, false);
    }

    static String party(String direction, String message) {
        if (direction.equals("unknown")) return null;
        String separator = direction.equals("incoming") ? "from" : "to|at";
        Matcher counterparty = rule("\\b(?:" + separator + ")(?:\\s*:\\s*|\\s+)(.{2,90}?)(?=\\s+(?:(?:with\\s+)?(?:upi|ref|rrn|utr|vpa)\\b|on\\s+\\d|using\\b|via\\b|successfully\\b|has been\\b)|[;\\r\\n]|\\.(?:\\s|$)|$)").matcher(message);
        while (counterparty.find()) {
            String value = safeParty(counterparty.group(1));
            if (value != null) return value;
        }
        if (direction.equals("incoming")) {
            Matcher peer = PEER_SENDER.matcher(message);
            if (peer.find()) return safeParty(peer.group(1));
        }
        return null;
    }

    private static String safeParty(String label) {
        String value = label.trim().replaceAll("\\s+", " ");
        return value.matches("[\\p{L}][\\p{L}\\p{M}\\d .&'’_-]{1,69}") && !has(PARTY_DISALLOWED, value) ? value : null;
    }

    static String[] transactionTime(String text) {
        Matcher date = DATE.matcher(text);
        if (!date.find()) return new String[2];
        try {
            int year = Integer.parseInt(date.group(3)) + (date.group(3).length() == 2 ? 2000 : 0);
            String monthText = date.group(2);
            int month = Character.isDigit(monthText.charAt(0)) ? Integer.parseInt(monthText) : MONTH.parse(monthText).get(ChronoField.MONTH_OF_YEAR);
            LocalDate day = LocalDate.of(year, month, Integer.parseInt(date.group(1)));
            if (day.getYear() < 2000 || day.isAfter(LocalDate.now(KOLKATA))) return new String[2];
            if (date.group(4) == null) return new String[] { day.toString(), null };
            LocalDateTime time = day.atTime(Integer.parseInt(date.group(4)), Integer.parseInt(date.group(5)),
                date.group(6) == null ? 0 : Integer.parseInt(date.group(6)));
            return new String[] { day.toString(), time.toInstant(ZoneOffset.ofHoursMinutes(5, 30)).toString() };
        } catch (DateTimeException invalid) {
            return new String[2];
        }
    }
}
