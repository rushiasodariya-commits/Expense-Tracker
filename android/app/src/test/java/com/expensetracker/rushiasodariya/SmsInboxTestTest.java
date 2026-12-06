package com.expensetracker.rushiasodariya;

import org.junit.Test;
import static com.expensetracker.rushiasodariya.SmsInboxTest.Match.*;
import static org.junit.Assert.assertEquals;

public class SmsInboxTestTest {
    @Test public void classifiesSyntheticHdfcDebitAndCredit() {
        assertEquals(DEBIT, SmsInboxTest.classify(BankSmsNoticeTest.SENDER, BankSmsNoticeTest.OUTGOING));
        assertEquals(CREDIT, SmsInboxTest.classify("AD-HDFCBK-S", BankSmsNoticeTest.INCOMING));
    }

    @Test public void countsIncompleteAlertsSeparately() {
        assertEquals(UNRECOGNIZED, SmsInboxTest.classify(BankSmsNoticeTest.SENDER,
            "INR 31.00 debited from HDFC Bank A/c."));
    }

    @Test public void ignoresPrivateAndUnrelatedMessages() {
        String sender = BankSmsNoticeTest.SENDER;
        assertEquals(IGNORED, SmsInboxTest.classify(sender, BankSmsNoticeTest.OUTGOING + "\nOTP 000000"));
        assertEquals(IGNORED, SmsInboxTest.classify(sender, "Special offer from HDFC Bank for Rs.250.00"));
        assertEquals(IGNORED, SmsInboxTest.classify(sender, "Upcoming account maintenance."));
        assertEquals(IGNORED, SmsInboxTest.classify("+910000000000", BankSmsNoticeTest.OUTGOING));
        assertEquals(IGNORED, SmsInboxTest.classify("+910000000000", "Hello, see you later."));
    }
}
