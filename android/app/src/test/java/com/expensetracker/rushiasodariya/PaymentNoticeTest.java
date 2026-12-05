package com.expensetracker.rushiasodariya;

import org.junit.Test;
import static org.junit.Assert.*;

public class PaymentNoticeTest {
    private static final String GPAY = "com.google.android.apps.nbu.paisa.user";
    private static final String PHONEPE = "com.phonepe.app";
    private static final String PAYTM = "net.one97.paytm";
    private static final String BHIM = "in.org.npci.upiapp";
    private static final String BANK = "com.snapwork.hdfc";

    private static PaymentNotice.Payment parsePayment(String source, String title, String body) {
        return PaymentNotice.parse(source, title + "\n" + body).payment();
    }

    @Test public void outgoingPaymentUsesPaiseAndExplicitTime() {
        var payment = parsePayment(GPAY, "Payment successful",
            "You paid ₹1,20,000.05 to Sample Store on 03/12/2026 at 19:30. UPI Ref 123456789011");
        assertEquals(Long.valueOf(12000005), payment.amount());
        assertEquals("Sample Store", payment.party());
        assertEquals("successful", payment.status());
        assertEquals("outgoing", payment.direction());
        assertEquals("123456789011", payment.reference());
        assertEquals("2026-12-03T14:00:00Z", payment.occurredAt());
    }

    @Test public void incomingPaymentCanHaveNoReferenceOrTime() {
        var payment = parsePayment(PHONEPE, "Money received", "You received INR 250 from Example Friend.");
        assertEquals("Example Friend", payment.party());
        assertEquals("successful", payment.status());
        assertEquals("incoming", payment.direction());
        assertNull(payment.reference());
        assertNull(payment.occurredAt());
    }

    @Test public void retainsGenuineBankDebitForReconciliation() {
        var debit = parsePayment(BANK, "UPI Debit Alert", "Bank a/c XX1234 debited by Rs. 500.50. RRN 123456789012");
        assertEquals("debited_unresolved", debit.status());
        assertTrue(debit.debit());
        assertEquals("1234", debit.suffix());
        assertEquals(Long.valueOf(50050), debit.amount());
    }

    @Test public void failureWithoutDebitIsTemporaryEvidence() {
        var payment = parsePayment(PAYTM, "UPI payment failed", "Payment of Rs 500 to Sample Store failed. Amount was not debited. RRN 123456789012");
        assertEquals("failed", payment.status());
        assertFalse(payment.debit());
        assertNull(payment.party());
    }

    @Test public void failedPaymentWithDebitIsDistinctFromOrdinaryExpense() {
        var payment = parsePayment(GPAY, "UPI payment failed", "₹500 was debited. UPI ref 123456789012.");
        assertEquals("debited_unresolved", payment.status());
        assertTrue(payment.debit());
    }

    @Test public void pendingCancellationAndUnknownAreDistinct() {
        assertEquals("pending", parsePayment(BHIM, "UPI transaction pending", "Payment to Example Store for ₹100.").status());
        assertEquals("cancelled", parsePayment(BHIM, "UPI payment cancelled", "Payment of ₹100 to Example Store.").status());
        assertEquals("unknown", parsePayment(BHIM, "UPI transaction", "INR 100. UTR 123456789012.").status());
    }

    @Test public void refundsRequireCompletionEvidence() {
        assertEquals("pending", parsePayment(GPAY, "Refund initiated", "UPI refund of ₹12.80.").status());
        var refunded = parsePayment(GPAY, "Refund successful",
            "UPI refund of ₹12.80 from Example Store credited. RRN 123456789019.");
        assertEquals("refunded", refunded.status());
        assertEquals("refund", refunded.kind());
        assertEquals("incoming", refunded.direction());
    }

    @Test public void reversalExtractsOriginalReferenceSeparately() {
        var reversal = parsePayment(BANK, "UPI reversal", "INR 250 credited back to account ending 1234. Original UPI Ref 123456789011. RRN 123456789012.");
        assertEquals("reversed", reversal.status());
        assertEquals("reversal", reversal.kind());
        assertEquals("123456789011", reversal.originalReference());
        assertEquals("123456789012", reversal.reference());
    }

    @Test public void filtersRequestsPromotionsCredentialsAndUnsupportedPackages() {
        assertNull(parsePayment(GPAY, "Payment request", "Example Friend requested ₹1200."));
        assertNull(parsePayment(PHONEPE, "Cashback offer", "You received up to ₹200."));
        assertNull(parsePayment(BANK, "UPI OTP", "OTP 123456 for ₹499."));
        assertNull(parsePayment(GPAY, "Payment successful", "Your verification code is 123456. ₹50 was paid."));
        assertNull(parsePayment("example.synthetic", "UPI payment successful", "₹500 sent."));
        assertNull(parsePayment(BANK, "Informational alert", "Your balance is INR 1000."));
        assertNull(parsePayment(GPAY, "Payment successful", "You paid ₹12.345."));
    }

    @Test public void unavailableFieldsAreNeverGuessed() {
        var payment = parsePayment(GPAY, "Payment successful",
            "You paid ₹100 to sample123@upi. Bank account 1234567890 on 31/02/2026.");
        assertNotNull(payment);
        assertNull(payment.party());
        assertNull(payment.suffix());
        assertNull(payment.day());
        assertNull(payment.occurredAt());
    }

    @Test public void outgoingPeerPaymentCanSeparateSuccessAndRecipient() {
        var gpay = parsePayment(GPAY, "Payment successful", "₹\u00a0250.00 to Example Friend");
        assertEquals(Long.valueOf(25_000), gpay.amount());
        assertEquals("Example Friend", gpay.party());
        assertEquals("successful", gpay.status());
        assertEquals("outgoing", gpay.direction());
        var phonePe = parsePayment(PHONEPE, "UPI transfer complete", "₹125 to Sample Friend");
        assertEquals("successful", phonePe.status());
        assertEquals("outgoing", phonePe.direction());
        assertEquals("Sample Friend", phonePe.party());
    }

    @Test public void incomingAndOutgoingPeerFormatsKeepTheirDirection() {
        var paytm = parsePayment(PAYTM, "UPI money sent", "₹99.50\nTo: Example Friend\nUPI Ref 123456789012");
        assertEquals(Long.valueOf(9_950), paytm.amount());
        assertEquals("Example Friend", paytm.party());
        assertEquals("outgoing", paytm.direction());
        var bhim = parsePayment(BHIM, "UPI payment received", "INR 75.50 from Sample Friend. UTR 123456789123");
        assertEquals("incoming", bhim.direction());
        assertEquals("Sample Friend", bhim.party());
        assertEquals("successful", bhim.status());
    }

    @Test public void currentHdfcPackageUsesExistingSourceAndIgnoresBalanceFooter() {
        assertEquals(BANK, PaymentNotice.sourceForPackage("com.hdfcbank.android.now"));
        assertEquals(BANK, PaymentNotice.sourceForPackage(BANK));
        assertNull(PaymentNotice.sourceForPackage("com.hdfcbank.android.now.example"));
        var debit = parsePayment(BANK, "UPI Debit", "INR 250.00 debited from a/c XX1234. Avl Bal INR 1000.00");
        assertEquals(Long.valueOf(25_000), debit.amount());
        assertEquals("outgoing", debit.direction());
        assertEquals("debited_unresolved", debit.status());
        assertEquals("1234", debit.suffix());
    }

    @Test public void ambiguousOrPrivateContentHasAReasonAndNoPayment() {
        var amounts = PaymentNotice.parse(GPAY, "Payment successful\n₹100 to First Friend. ₹200 to Second Friend.");
        assertNull(amounts.payment());
        assertEquals(PaymentNotice.Rejection.CONFLICTING_AMOUNTS, amounts.rejection());
        var privateNotice = PaymentNotice.parse(GPAY, "Payment successful\nYour verification code is 000000.");
        assertNull(privateNotice.payment());
        assertEquals(PaymentNotice.Rejection.PRIVATE_CONTENT, privateNotice.rejection());
        assertNull(parsePayment(GPAY, "Transfer update", "₹100 will be sent to Example Friend."));
    }
}
