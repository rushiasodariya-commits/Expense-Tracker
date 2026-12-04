package com.expensetracker.rushiasodariya;

import org.junit.Test;
import static org.junit.Assert.*;

public class PaymentNoticeTest {
    private static final String GPAY = "com.google.android.apps.nbu.paisa.user";
    private static final String PHONEPE = "com.phonepe.app";
    private static final String PAYTM = "net.one97.paytm";
    private static final String BHIM = "in.org.npci.upiapp";
    private static final String BANK = "com.snapwork.hdfc";

    @Test public void outgoingPaymentUsesPaiseAndExplicitTime() {
        var payment = PaymentNotice.parse(GPAY, "Payment successful",
            "You paid ₹1,20,000.05 to Sample Store on 03/12/2026 at 19:30. UPI Ref 123456789011");
        assertEquals(Long.valueOf(12000005), payment.amount());
        assertEquals("Sample Store", payment.party());
        assertEquals("successful", payment.status());
        assertEquals("outgoing", payment.direction());
        assertEquals("123456789011", payment.reference());
        assertEquals("2026-12-03T14:00:00Z", payment.occurredAt());
    }

    @Test public void incomingPaymentCanHaveNoReferenceOrTime() {
        var payment = PaymentNotice.parse(PHONEPE, "Money received", "You received INR 250 from Example Friend.");
        assertEquals("Example Friend", payment.party());
        assertEquals("successful", payment.status());
        assertEquals("incoming", payment.direction());
        assertNull(payment.reference());
        assertNull(payment.occurredAt());
    }

    @Test public void retainsGenuineBankDebitForReconciliation() {
        var debit = PaymentNotice.parse(BANK, "UPI Debit Alert", "Bank a/c XX1234 debited by Rs. 500.50. RRN 123456789012");
        assertEquals("debited_unresolved", debit.status());
        assertTrue(debit.debit());
        assertEquals("1234", debit.suffix());
        assertEquals(Long.valueOf(50050), debit.amount());
    }

    @Test public void failureWithoutDebitIsTemporaryEvidence() {
        var payment = PaymentNotice.parse(PAYTM, "UPI payment failed", "Payment of Rs 500 to Sample Store failed. Amount was not debited. RRN 123456789012");
        assertEquals("failed", payment.status());
        assertFalse(payment.debit());
        assertNull(payment.party());
    }

    @Test public void failedPaymentWithDebitIsDistinctFromOrdinaryExpense() {
        var payment = PaymentNotice.parse(GPAY, "UPI payment failed", "₹500 was debited. UPI ref 123456789012.");
        assertEquals("debited_unresolved", payment.status());
        assertTrue(payment.debit());
    }

    @Test public void pendingCancellationAndUnknownAreDistinct() {
        assertEquals("pending", PaymentNotice.parse(BHIM, "UPI transaction pending", "Payment to Example Store for ₹100.").status());
        assertEquals("cancelled", PaymentNotice.parse(BHIM, "UPI payment cancelled", "Payment of ₹100 to Example Store.").status());
        assertEquals("unknown", PaymentNotice.parse(BHIM, "UPI transaction", "INR 100. UTR 123456789012.").status());
    }

    @Test public void refundsRequireCompletionEvidence() {
        assertEquals("pending", PaymentNotice.parse(GPAY, "Refund initiated", "UPI refund of ₹12.80.").status());
        var refunded = PaymentNotice.parse(GPAY, "Refund successful",
            "UPI refund of ₹12.80 from Example Store credited. RRN 123456789019.");
        assertEquals("refunded", refunded.status());
        assertEquals("refund", refunded.kind());
        assertEquals("incoming", refunded.direction());
    }

    @Test public void reversalExtractsOriginalReferenceSeparately() {
        var reversal = PaymentNotice.parse(BANK, "UPI reversal", "INR 250 credited back to account ending 1234. Original UPI Ref 123456789011. RRN 123456789012.");
        assertEquals("reversed", reversal.status());
        assertEquals("reversal", reversal.kind());
        assertEquals("123456789011", reversal.originalReference());
        assertEquals("123456789012", reversal.reference());
    }

    @Test public void filtersRequestsPromotionsCredentialsAndUnsupportedPackages() {
        assertNull(PaymentNotice.parse(GPAY, "Payment request", "Example Friend requested ₹1200."));
        assertNull(PaymentNotice.parse(PHONEPE, "Cashback offer", "You received up to ₹200."));
        assertNull(PaymentNotice.parse(BANK, "UPI OTP", "OTP 123456 for ₹499."));
        assertNull(PaymentNotice.parse(GPAY, "Payment successful", "Your verification code is 123456. ₹50 was paid."));
        assertNull(PaymentNotice.parse("example.synthetic", "UPI payment successful", "₹500 sent."));
        assertNull(PaymentNotice.parse(BANK, "Informational alert", "Your balance is INR 1000."));
        assertNull(PaymentNotice.parse(GPAY, "Payment successful", "You paid ₹12.345."));
    }

    @Test public void unavailableFieldsAreNeverGuessed() {
        var payment = PaymentNotice.parse(GPAY, "Payment successful",
            "You paid ₹100 to sample123@upi. Bank account 1234567890 on 31/02/2026.");
        assertNotNull(payment);
        assertNull(payment.party());
        assertNull(payment.suffix());
        assertNull(payment.day());
        assertNull(payment.occurredAt());
    }
}
