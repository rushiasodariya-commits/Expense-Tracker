package com.expensetracker.rushiasodariya;

import org.junit.Test;
import static org.junit.Assert.*;

public class SmsTransactionTest {
    private static final String SENDER = "VM-HDFCBK-T";

    @Test public void recognizesExistingBankFormats() {
        assertEquals("outgoing", SmsTransaction.parse(SENDER, BankSmsNoticeTest.OUTGOING).payment().direction());
        assertEquals("incoming", SmsTransaction.parse(SENDER, BankSmsNoticeTest.INCOMING).payment().direction());
    }

    @Test public void recognizesCardAtmTransferAndRepaymentEvidence() {
        var card = SmsTransaction.parse(SENDER, "INR 425.50 spent on your HDFC credit card ending 4567.");
        assertEquals("card", card.method());
        assertEquals("outgoing", card.payment().direction());
        assertEquals("4567", card.payment().suffix());
        assertEquals("atm", SmsTransaction.parse(SENDER, "INR 2000 withdrawn at ATM from a/c XX1234.").method());
        assertEquals("transfer", SmsTransaction.parse(SENDER, "INR 500 credited to HDFC Bank a/c XX1234 via NEFT.").method());
        var repayment = SmsTransaction.parse(SENDER, "Payment of INR 750.00 received for your HDFC Bank credit card ending 4567.");
        assertEquals("repayment", repayment.method());
        assertEquals("incoming", repayment.payment().direction());
        assertEquals("4567", repayment.payment().suffix());
    }

    @Test public void leavesUncertainAndNonFinalAlertsForReview() {
        var incomplete = SmsTransaction.parse(SENDER, "INR 31.00 debited from HDFC Bank A/c.");
        assertEquals(Long.valueOf(3100), incomplete.payment().amount());
        assertTrue(incomplete.payment().confidence() <= 55);
        assertEquals("failed", SmsTransaction.parse(SENDER, "UPI transaction failed for INR 20.00. Ref 123456789012").payment().status());
        assertEquals("pending", SmsTransaction.parse(SENDER, "UPI transaction pending for INR 20.00. Ref 123456789012").payment().status());
        assertEquals("refund", SmsTransaction.parse(SENDER, "UPI refund processed for INR 20.00. Ref 123456789012").payment().kind());
        assertEquals("reversal", SmsTransaction.parse(SENDER, "UPI transaction reversed for INR 20.00. Ref 123456789012").payment().kind());
    }

    @Test public void excludesPrivateAndNonTransactionMessages() {
        assertNull(SmsTransaction.parse(SENDER, BankSmsNoticeTest.OUTGOING + " OTP 000000"));
        assertNull(SmsTransaction.parse(SENDER, "Special offer from HDFC Bank for Rs.250.00"));
        assertNull(SmsTransaction.parse(SENDER, "Balance enquiry: HDFC bank A/c XX1234. INR 250.00."));
        assertNull(SmsTransaction.parse(SENDER, "Credit card payment due tomorrow for INR 250.00."));
        assertNull(SmsTransaction.parse("+910000000000", BankSmsNoticeTest.OUTGOING));
    }
}
