package com.expensetracker.rushiasodariya;

import java.util.Arrays;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.junit.runners.Parameterized;
import static org.junit.Assert.*;

@RunWith(Parameterized.class)
public class PaymentNoticeFormatsTest {
    private static final String GOOGLE_PAY = "com.google.android.apps.nbu.paisa.user";
    private static final String PHONEPE = "com.phonepe.app";
    private static final String PAYTM = "net.one97.paytm";
    private static final String BHIM = "in.org.npci.upiapp";
    private static final String HDFC = "com.snapwork.hdfc";
    private static final String HDFC_CURRENT = "com.hdfcbank.android.now";

    @Parameterized.Parameters(name = "{0}")
    public static Iterable<Object[]> formats() {
        return Arrays.asList(new Object[][] {
            {"Google Pay incoming, amount on separate line", GOOGLE_PAY,
                "Payment received from SAMPLE SENDER\n₹125.50", "incoming", "successful", "payment", 12550L, "SAMPLE SENDER", null},
            {"Google Pay sender paid the owner", GOOGLE_PAY,
                "Google Pay\nSAMPLE SENDER sent you ₹125.50", "incoming", "successful", "payment", 12550L, "SAMPLE SENDER", null},
            {"Google Pay outgoing with punctuation and balance", GOOGLE_PAY,
                "Payment successful\n₹1,234.50\nTo:SAMPLE RECIPIENT\nUPI Ref. No.: 234567890123\nAvl Bal INR 8,500.00",
                "outgoing", "successful", "payment", 123450L, "SAMPLE RECIPIENT", "234567890123"},
            {"Google Pay pending transfer", GOOGLE_PAY,
                "Sending ₹125.50 to SAMPLE RECIPIENT\nUPI transfer in progress", "outgoing", "pending", "payment", 12550L, "SAMPLE RECIPIENT", null},
            {"Google Pay completion with a conditional credit disclaimer", GOOGLE_PAY,
                "Payment successful\nPaid ₹125.50 to SAMPLE RECIPIENT. Contact support if the amount was not received.",
                "outgoing", "successful", "payment", 12550L, "SAMPLE RECIPIENT", null},
            {"PhonePe incoming paid-to-you format", PHONEPE,
                "PhonePe: SAMPLE SENDER paid Rs.125.50 to you", "incoming", "successful", "payment", 12550L, "SAMPLE SENDER", null},
            {"PhonePe outgoing", PHONEPE,
                "Paid Rs.125.50 to SAMPLE RECIPIENT\nUPI Reference 234567890124", "outgoing", "successful", "payment", 12550L, "SAMPLE RECIPIENT", "234567890124"},
            {"PhonePe failed without debit", PHONEPE,
                "Payment failed: Rs.125.50 to SAMPLE RECIPIENT. Your account was not debited.",
                "outgoing", "failed", "payment", 12550L, null, null},
            {"PhonePe failed with debit and a promised refund", PHONEPE,
                "Payment failed: Rs.125.50 was debited from A/c **1234. The money will be refunded.",
                "outgoing", "debited_unresolved", "payment", 12550L, null, null},
            {"PhonePe failed with a conditional debit disclaimer", PHONEPE,
                "Payment failed: Rs.125.50. If the amount was debited, it will be reversed.",
                "outgoing", "failed", "payment", 12550L, null, null},
            {"PhonePe pending reversal", PHONEPE,
                "UPI reversal pending\nRs.125.50 will be credited back", "incoming", "pending", "reversal", 12550L, null, null},
            {"Paytm UPI incoming", PAYTM,
                "Paytm UPI\nINR 1,250.50 credited from SAMPLE SENDER", "incoming", "successful", "payment", 125050L, "SAMPLE SENDER", null},
            {"Paytm UPI outgoing", PAYTM,
                "Paytm UPI\nPaid Rs.125.50 to SAMPLE RECIPIENT", "outgoing", "successful", "payment", 12550L, "SAMPLE RECIPIENT", null},
            {"Paytm UPI pending refund", PAYTM,
                "Paytm UPI refund initiated\nRs.125.50 will be credited to your account", "incoming", "pending", "refund", 12550L, null, null},
            {"Paytm UPI refund not yet credited", PAYTM,
                "Paytm UPI refund of Rs.125.50 has not yet been credited", "incoming", "pending", "refund", 12550L, null, null},
            {"Paytm UPI refund request received", PAYTM,
                "Paytm UPI refund request received\nRs.125.50", "incoming", "pending", "refund", 12550L, null, null},
            {"Paytm UPI posted refund", PAYTM,
                "Paytm UPI: ₹125.50 refunded and credited from SAMPLE MERCHANT", "incoming", "refunded", "refund", 12550L, "SAMPLE MERCHANT", null},
            {"Paytm wallet promotion", PAYTM, "Earn cashback up to ₹125.50 with Paytm", null, null, null, null, null, null},
            {"BHIM incoming with compact delimiter", BHIM,
                "BHIM UPI\n₹125.50 received\nFrom:SAMPLE SENDER\nRRN: 234567890125", "incoming", "successful", "payment", 12550L, "SAMPLE SENDER", "234567890125"},
            {"BHIM outgoing with no counterparty", BHIM,
                "BHIM UPI\n₹125.50 was paid", "outgoing", "successful", "payment", 12550L, null, null},
            {"BHIM expired payment", BHIM,
                "BHIM UPI payment expired\nAmount INR 125.50", "outgoing", "cancelled", "payment", 12550L, null, null},
            {"BHIM reference-only pending", BHIM,
                "BHIM UPI transaction pending. UPI Ref 234567890125", "unknown", "pending", "payment", null, null, "234567890125"},
            {"HDFC app incoming credit", HDFC,
                "UPI credit\nINR 125.50 credited to A/c **1234 from SAMPLE SENDER\nAvailable balance: INR 350.00",
                "incoming", "successful", "payment", 12550L, "SAMPLE SENDER", null},
            {"HDFC app debit in the current package", HDFC_CURRENT,
                "UPI: Rs.125.50 debited from A/c **1234 to SAMPLE RECIPIENT", "outgoing", "debited_unresolved", "payment", 12550L, "SAMPLE RECIPIENT", null},
            {"HDFC app credited back a debit", HDFC,
                "UPI: ₹125.50 credited back to A/c **1234\nOriginal UTR 234567890126\nRef 234567890127",
                "incoming", "reversed", "reversal", 12550L, null, "234567890127"},
            {"HDFC app non-UPI deposit", HDFC, "₹125.50 credited from cash deposit", null, null, null, null, null, null},
            {"Google Pay collect request", GOOGLE_PAY, "SAMPLE SENDER requested ₹125.50 via Google Pay", null, null, null, null, null, null},
            {"BHIM verification message", BHIM, "BHIM UPI. Your OTP is 000000 for ₹125.50", null, null, null, null, null, null},
            {"PhonePe unrelated amount", PHONEPE, "PhonePe: pre-approved loan offer for ₹125.50", null, null, null, null, null, null},
            {"Conflicting bank amounts", HDFC, "UPI. ₹125.50 credited. ₹80.50 debited.", null, null, null, null, null, null},
        });
    }

    private final String app;
    private final String body;
    private final String direction;
    private final String status;
    private final String kind;
    private final Long amount;
    private final String party;
    private final String reference;

    public PaymentNoticeFormatsTest(String label, String app, String body, String direction, String status,
                                    String kind, Long amount, String party, String reference) {
        this.app = app;
        this.body = body;
        this.direction = direction;
        this.status = status;
        this.kind = kind;
        this.amount = amount;
        this.party = party;
        this.reference = reference;
    }

    @Test public void matchesStructuredEvidence() {
        var result = PaymentNotice.parse(PaymentNotice.sourceForPackage(app), body);
        if (status == null) {
            assertNull(result.payment());
            return;
        }
        assertNull(result.rejection());
        var payment = result.payment();
        assertEquals(direction, payment.direction());
        assertEquals(status, payment.status());
        assertEquals(kind, payment.kind());
        assertEquals(amount, payment.amount());
        assertEquals(party, payment.party());
        assertEquals(reference, payment.reference());
        if (status.equals("debited_unresolved")) assertTrue(payment.debit());
    }
}
