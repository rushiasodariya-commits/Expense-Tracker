package com.expensetracker.rushiasodariya;

import android.content.ContentResolver;
import android.database.Cursor;
import android.provider.Telephony.Sms;
import java.util.concurrent.TimeUnit;

/** A read-only scan. The caller receives counts, never individual SMS data. */
final class SmsInboxTest {
    static final int MAX_ROWS = 200;
    static final long WINDOW_MILLIS = TimeUnit.DAYS.toMillis(30);

    record Counts(int debit, int credit, int unrecognized) {
        int potential() { return debit + credit + unrecognized; }
    }

    enum Match { IGNORED, DEBIT, CREDIT, UNRECOGNIZED }

    private SmsInboxTest() {}

    static Counts scan(ContentResolver resolver) {
        long since = System.currentTimeMillis() - WINDOW_MILLIS;
        try (Cursor rows = resolver.query(Sms.Inbox.CONTENT_URI, new String[]{Sms.ADDRESS, Sms.BODY},
                Sms.DATE + " >= ?", new String[]{Long.toString(since)}, Sms.DATE + " DESC, " + Sms._ID + " DESC")) {
            if (rows == null) throw new IllegalStateException("SMS inbox unavailable");
            return count(rows);
        }
    }

    private static Counts count(Cursor rows) {
        int debit = 0;
        int credit = 0;
        int unrecognized = 0;
        for (int i = 0; i < MAX_ROWS && rows.moveToNext(); i++) {
            String sender = rows.getString(0);
            if (!BankSmsNotice.bankSender(sender)) continue;
            switch (classify(sender, rows.getString(1))) {
                case DEBIT -> debit++;
                case CREDIT -> credit++;
                case UNRECOGNIZED -> unrecognized++;
                case IGNORED -> { }
            }
        }
        return new Counts(debit, credit, unrecognized);
    }

    static Match classify(String sender, String body) {
        var result = BankSmsNotice.parse(sender, body);
        if (result.payment() != null) {
            return "incoming".equals(result.payment().direction()) ? Match.CREDIT : Match.DEBIT;
        }
        var reason = result.rejection();
        return reason == PaymentNotice.Rejection.BANK_ALERT_INCOMPLETE ||
            reason == PaymentNotice.Rejection.CONFLICTING_DIRECTIONS ? Match.UNRECOGNIZED : Match.IGNORED;
    }
}
