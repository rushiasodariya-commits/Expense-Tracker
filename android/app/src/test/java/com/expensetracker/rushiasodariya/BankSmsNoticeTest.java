package com.expensetracker.rushiasodariya;

import org.junit.Test;
import static org.junit.Assert.*;

public class BankSmsNoticeTest {
    static final String SENDER = "VM-HDFCBK-T";
    static final String OUTGOING = "Sent Rs.250.00\nFrom HDFC Bank A/C *1234\nTo SAMPLE RECIPIENT\nOn 05/12/26\nRef 123456789012";
    static final String INCOMING = "Update: INR 1,250.50 was credited to your HDFC Bank A/c XX5678\nFrom SAMPLE SENDER\nOn 04/12/26\nUPI Ref: 123456789013";

    @Test public void recognizesOnlyTheSupportedMessagesPackages() {
        assertTrue(BankSmsNotice.isMessagesPackage("com.google.android.apps.messaging"));
        assertTrue(BankSmsNotice.isMessagesPackage("com.samsung.android.messaging"));
        assertFalse(BankSmsNotice.isMessagesPackage("com.android.messaging"));
        assertFalse(BankSmsNotice.isMessagesPackage("com.samsung.android.messaging.example"));
        assertFalse(BankSmsNotice.isMessagesPackage(null));
    }

    @Test public void detectsHdfcDebitWithoutAssumingAClassification() {
        var result = BankSmsNotice.parse(SENDER, OUTGOING);
        assertNull(result.rejection());
        var payment = result.payment();
        assertEquals(Long.valueOf(25_000), payment.amount());
        assertEquals("outgoing", payment.direction());
        assertEquals("SAMPLE RECIPIENT", payment.party());
        assertEquals("1234", payment.suffix());
        assertEquals("123456789012", payment.reference());
        assertEquals("2026-12-05", payment.day());
        assertNull(payment.occurredAt());
        assertEquals("payment", payment.kind());
        assertEquals("unknown", payment.status());
        assertFalse(payment.debit());
    }

    @Test public void detectsHdfcCreditWithTheAlternateSenderCode() {
        var result = BankSmsNotice.parse("HX-HDFCBN-S", INCOMING);
        assertNull(result.rejection());
        var payment = result.payment();
        assertEquals(Long.valueOf(125_050), payment.amount());
        assertEquals("incoming", payment.direction());
        assertEquals("5678", payment.suffix());
        assertEquals("SAMPLE SENDER", payment.party());
        assertEquals("2026-12-04", payment.day());
        assertEquals("123456789013", payment.reference());
        assertEquals("unknown", payment.status());
    }

    @Test public void acceptsAnIncomingCreditWithTheBankHeadingAndAccountFirst() {
        var result = BankSmsNotice.parse(SENDER,
            "HDFC Bank: Your A/c XX-1234 has been credited with Rs.125.50\nFrom: SAMPLE SENDER\nOn 04-Dec-2026\nUPI Ref. No.: 234567890128");
        assertNull(result.rejection());
        var payment = result.payment();
        assertEquals("incoming", payment.direction());
        assertEquals(Long.valueOf(12550), payment.amount());
        assertEquals("1234", payment.suffix());
        assertEquals("SAMPLE SENDER", payment.party());
        assertEquals("2026-12-04", payment.day());
        assertEquals("234567890128", payment.reference());
        assertEquals("unknown", payment.status());
        assertFalse(payment.debit());
    }

    @Test public void acceptsIncomingAndOutgoingWithoutARepeatedBankName() {
        var credit = BankSmsNotice.parse("HDFCBK",
            "Dear Customer,\nAmt. INR 125.50 credited in A/c **1234\nOn 04/12/26.").payment();
        assertNotNull(credit);
        assertEquals("incoming", credit.direction());
        assertEquals("1234", credit.suffix());
        assertEquals("2026-12-04", credit.day());
        assertNull(credit.reference());
        assertNull(credit.party());

        var debit = BankSmsNotice.parse("HDFCBN",
            "Your HDFC Bank account ending in 1234 was debited for INR 125.50\nTo:SAMPLE RECIPIENT").payment();
        assertNotNull(debit);
        assertEquals("outgoing", debit.direction());
        assertEquals("SAMPLE RECIPIENT", debit.party());
    }

    @Test public void detectsTheReportedHdfcCreditAlertFormat() {
        var result = BankSmsNotice.parse("AD-HDFCBK-S", "Credit Alert!\n" +
            "Rs.250.00 credited to HDFC Bank A/c XX1234\n" +
            "on 05-12-26 from VPA *sample@okaxis (UPI\n" +
            "123456789012)");
        assertNull(result.rejection());
        var payment = result.payment();
        assertEquals("incoming", payment.direction());
        assertEquals(Long.valueOf(25000), payment.amount());
        assertEquals("1234", payment.suffix());
        assertEquals("2026-12-05", payment.day());
        assertNull(payment.occurredAt());
        assertNull("A VPA alone is not a counterparty name", payment.party());
        assertEquals("123456789012", payment.reference());
        assertEquals("payment", payment.kind());
        assertEquals("unknown", payment.status());
        assertFalse(payment.debit());
    }

    @Test public void recognizesVerbFirstCreditWithAnExplicitAccountEnding() {
        var result = BankSmsNotice.parse(SENDER,
            "UPI credit alert: You received INR 125.50\nIn HDFC Bank account ending 1234\nFrom SAMPLE SENDER");
        assertNotNull(result.payment());
        assertEquals("incoming", result.payment().direction());
        assertEquals("1234", result.payment().suffix());
        assertEquals("SAMPLE SENDER", result.payment().party());
    }

    @Test public void amountAndMaskedBankAccountAreRequiredButOptionalDetailsStayEmpty() {
        var payment = BankSmsNotice.parse("HDFCBK", "INR 15.50 debited from HDFC Bank A/C **1234. Bal INR 100.00").payment();
        assertEquals(Long.valueOf(1_550), payment.amount());
        assertNull(payment.reference());
        assertNull(payment.party());
        assertNull(payment.day());
        assertNull(BankSmsNotice.parse(SENDER, "Sent Rs.250.00 to Sample Recipient").payment());
        assertNull(BankSmsNotice.parse(SENDER, OUTGOING.replace("*1234", "1234567891234")).payment());
        assertNull(BankSmsNotice.parse(SENDER, OUTGOING.replace("From HDFC", "To HDFC")).payment());
    }

    @Test public void discardsPersonalAlertsAuthenticationAndUnpostedMovements() {
        assertNull(BankSmsNotice.parse("+910000000000", OUTGOING).payment());
        assertNull(BankSmsNotice.parse("Example HDFCBK", OUTGOING).payment());
        assertNull(BankSmsNotice.parse(SENDER, "Hello, can you send Rs.250 to Sample Recipient?").payment());
        assertNull(BankSmsNotice.parse(SENDER, "Special offer from HDFC Bank for Rs.250.00").payment());
        assertNull(BankSmsNotice.parse(SENDER, "Payment request: " + OUTGOING).payment());
        assertNull(BankSmsNotice.parse(SENDER, OUTGOING + "\nPayment failed.").payment());
        assertNull(BankSmsNotice.parse(SENDER, OUTGOING + "\nNot yet debited.").payment());
        assertEquals(PaymentNotice.Rejection.PRIVATE_CONTENT, BankSmsNotice.parse(SENDER,
            OUTGOING + "\nOTP 000000").rejection());
        assertEquals(PaymentNotice.Rejection.PRIVATE_CONTENT, BankSmsNotice.parse(SENDER,
            "Your authentication code is 000000.").rejection());
        assertEquals(PaymentNotice.Rejection.NO_TEXT, BankSmsNotice.parse(SENDER, "Content hidden").rejection());
    }
}
