package com.expensetracker.rushiasodariya;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.regex.Pattern;
import org.json.JSONObject;

/** The only representation of an SMS that can leave the parser. */
record SmsTransaction(PaymentNotice.Payment payment, String method) {
    private static final ZoneId BANK_ZONE = ZoneId.of("Asia/Kolkata");
    private static final Pattern REPAYMENT = PaymentNotice.rule(
        "\\b(?:credit card (?:bill )?(?:payment|repayment)|(?:payment|repayment)(?:\\s+of\\s+" + PaymentNotice.MONEY +
        ")?\\s+(?:(?:was )?(?:received|credited)\\s+)?(?:for|towards?|to) (?:your )?(?:HDFC Bank )?credit card)\\b");
    private static final Pattern CARD = PaymentNotice.rule("\\b(?:credit card|debit card|card\\s+(?:ending|[x*]))\\b");
    private static final Pattern CARD_SUFFIX = PaymentNotice.rule(
        "\\bcard(?:\\s+(?:no\\.?|number))?\\s*(?:ending\\s+(?:(?:in|with)\\s+)?|[x*]+\\s*-?\\s*)(\\d{4})(?!\\d)");
    private static final Pattern ACCOUNT_SUFFIX = PaymentNotice.rule(
        "\\b(?:a/c|acct\\.?|account)\\s*(?:ending\\s+(?:(?:in|with)\\s+)?|[x*]+\\s*-?\\s*)(\\d{4})(?!\\d)");
    private static final Pattern ATM = PaymentNotice.rule("\\b(?:atm|cash withdrawal)\\b");
    private static final Pattern TRANSFER = PaymentNotice.rule("\\b(?:neft|imps|rtgs|bank transfer|funds transfer)\\b");
    private static final Pattern UPI = PaymentNotice.rule("\\b(?:upi|vpa)\\b");
    private static final Pattern MOVEMENT = PaymentNotice.rule(
        "\\b(?:debited|credited|sent|received|transferred|spent|withdrawn|charged|refund(?:ed)?|reversal|reversed|purchase|repayment|withdrawal|transaction (?:successful|failed|pending|declined)|payment (?:failed|pending|successful))\\b");
    private static final Pattern NON_TRANSACTION = PaymentNotice.rule(
        "\\b(?:balance enquir(?:y|ies)|balance inquiry|statement (?:is )?(?:ready|available|generated)|(?:bill|payment|amount) (?:is )?due|payment due|due date|not a debit|loan offer)\\b");
    private static final Pattern NON_FINAL = PaymentNotice.rule(
        "\\b(?:failed|declined|pending|processing|initiated|reversed|refund(?:ed)?|reversal|cancelled|canceled|unsuccessful|will be|not yet)\\b");
    private static final Pattern POSTED = PaymentNotice.rule("\\b(?:debited|credited|sent|received|paid|spent|withdrawn|charged)\\b");
    private static final Pattern FALLBACK_IN = PaymentNotice.rule("\\b(?:credited|received)\\b");
    private static final Pattern FALLBACK_OUT = PaymentNotice.rule("\\b(?:debited|sent|spent|withdrawn|charged)\\b");
    private static final Pattern FAILED = PaymentNotice.rule("\\b(?:failed|failure|declined|unsuccessful)\\b");
    private static final Pattern PENDING = PaymentNotice.rule("\\b(?:pending|processing|initiated|awaiting|in progress)\\b");
    private static final Pattern BALANCE = PaymentNotice.rule(
        "\\b(?:(?:avl\\.?|avail\\.?|available|remaining)\\s+)?bal(?:ance)?\\.?\\s*(?:is\\s*)?[:=]?\\s*" + PaymentNotice.MONEY);
    private static final Pattern AMOUNT = PaymentNotice.rule(PaymentNotice.MONEY);

    static SmsTransaction parse(String sender, String body) {
        if (!BankSmsNotice.bankSender(sender) || body == null || body.length() > 2400) return null;
        String message = PaymentNotice.normalize(body);
        if (PaymentNotice.privateContent(message) || NON_TRANSACTION.matcher(message).find()) return null;
        String modality = method(message);
        var standard = BankSmsNotice.parse(sender, message);
        if (standard.rejection() == PaymentNotice.Rejection.PRIVATE_CONTENT) return null;
        if (standard.payment() != null) {
            var p = standard.payment();
            return new SmsTransaction(new PaymentNotice.Payment(p.amount(), p.direction(), p.kind(), p.status(), false,
                p.party(), p.suffix(), p.reference(), p.originalReference(), p.day(), p.occurredAt(), p.confidence()), modality);
        }
        if (PaymentNotice.unrelatedContent(message) || !MOVEMENT.matcher(message).find()) return null;

        var account = ACCOUNT_SUFFIX.matcher(message);
        var card = CARD_SUFFIX.matcher(message);
        String bankSuffix = account.find() ? account.group(1) : null;
        String cardSuffix = card.find() ? card.group(1) : null;
        String suffix = "card".equals(modality) ? cardSuffix :
            "repayment".equals(modality) && (bankSuffix == null || !FALLBACK_OUT.matcher(message).find()) ? cardSuffix : bankSuffix;
        var result = PaymentNotice.parse(PaymentNotice.HDFC, message);
        var p = result.payment();
        if (p != null) {
            boolean posted = POSTED.matcher(message).find() && !NON_FINAL.matcher(message).find();
            String status = posted && suffix != null && p.status().equals("debited_unresolved") ? "unknown" : p.status();
            return new SmsTransaction(new PaymentNotice.Payment(p.amount(), p.direction(), p.kind(), status,
                p.debit() && !posted, p.party(), suffix != null ? suffix : p.suffix(), p.reference(),
                p.originalReference(), p.day(), p.occurredAt(), p.confidence()), modality);
        }
        Long amount = singleAmount(message);
        boolean incoming = FALLBACK_IN.matcher(message).find();
        boolean outgoing = FALLBACK_OUT.matcher(message).find();
        String direction = incoming == outgoing ? "unknown" : incoming ? "incoming" : "outgoing";
        String status = FAILED.matcher(message).find() ? "failed" : PENDING.matcher(message).find() ? "pending" : "unknown";
        int confidence = amount != null && suffix != null && !direction.equals("unknown") ? 55 : 35;
        String[] time = PaymentNotice.transactionTime(message);
        return new SmsTransaction(new PaymentNotice.Payment(amount, direction, "payment", status, false,
            null, suffix, PaymentNotice.paymentReference(message), null, time[0], time[1], confidence), modality);
    }

    private static String method(String text) {
        if (REPAYMENT.matcher(text).find()) return "repayment";
        if (ATM.matcher(text).find()) return "atm";
        if (CARD.matcher(text).find()) return "card";
        if (TRANSFER.matcher(text).find()) return "transfer";
        if (UPI.matcher(text).find()) return "upi";
        return "bank";
    }

    private static Long singleAmount(String message) {
        var amounts = AMOUNT.matcher(BALANCE.matcher(message).replaceAll(" "));
        if (!amounts.find()) return null;
        long amount = PaymentNotice.minorUnits(amounts.group("amount"));
        if (amount <= 0 || amount > 999_999_999_999L || amounts.find()) return null;
        return amount;
    }

    JSONObject observation(String id, long received) throws Exception {
        String stamp = Instant.ofEpochMilli(received).toString();
        String day = payment.day();
        String time = payment.occurredAt();
        if (day == null || LocalDate.parse(day).isAfter(LocalDate.now(BANK_ZONE).plusDays(1))) {
            day = Instant.ofEpochMilli(received).atZone(BANK_ZONE).toLocalDate().toString();
            time = null;
        }
        return new JSONObject().put("id", id).put("capture_key", id).put("source", PaymentNotice.HDFC)
            .put("posted_at", stamp).put("detected_at", stamp).put("sms_method", method)
            .put("direction", payment.direction()).put("kind", payment.kind()).put("status", payment.status())
            .put("debit", payment.debit()).put("confidence", payment.confidence()).put("amount_cents", value(payment.amount()))
            .put("party", value(payment.party())).put("account_suffix", value(payment.suffix()))
            .put("reference", value(payment.reference())).put("original_reference", value(payment.originalReference()))
            .put("occurred_on", day).put("occurred_at", value(time));
    }

    private static Object value(Object value) {
        return value == null ? JSONObject.NULL : value;
    }
}
