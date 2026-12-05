package com.expensetracker.rushiasodariya;

import android.app.Notification;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.os.SystemClock;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;

@RunWith(AndroidJUnit4.class)
public class CapturePipelineTest {
    private static final String GPAY = "com.google.android.apps.nbu.paisa.user";
    private static final String HDFC = "com.snapwork.hdfc";
    private static final String CURRENT_HDFC = "com.hdfcbank.android.now";
    private static final String OWNER = "00000000-0000-4000-8000-000000000001";
    private static final String OTHER = "00000000-0000-4000-8000-000000000002";
    private static final String RECIPIENT = "Synthetic Friend";
    private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();

    private Notification.Builder notice() {
        return new Notification.Builder(context, "synthetic");
    }

    @Test public void expandedFieldsAndIndividualGroupedNotificationsAreParsed() {
        var expanded = notice().setContentTitle("Payment update").setContentText("Tap to see details")
            .setStyle(new Notification.BigTextStyle().setBigContentTitle("Payment successful")
                .bigText("₹250.00 to " + RECIPIENT + "\nUPI Ref 123456789045")).build();
        var payment = PaymentNotificationListener.readPayment(GPAY, expanded).payment();
        assertEquals(RECIPIENT, payment.party());
        assertEquals("outgoing", payment.direction());
        assertEquals("successful", payment.status());
        assertEquals("123456789045", payment.reference());

        var child = notice().setGroup("fixture").setContentTitle("Payment successful")
            .setStyle(new Notification.InboxStyle().addLine("₹59 to " + RECIPIENT)).build();
        assertEquals(Long.valueOf(5_900), PaymentNotificationListener.readPayment(GPAY, child).payment().amount());
        var summary = notice().setGroup("fixture").setGroupSummary(true)
            .setContentTitle("Payment successful").setContentText("₹59 to " + RECIPIENT).build();
        assertEquals(PaymentNotice.Rejection.GROUP_SUMMARY, PaymentNotificationListener.readPayment(GPAY, summary).rejection());
        var digest = notice().setContentTitle("Payment activity")
            .setStyle(new Notification.InboxStyle().addLine("₹59 to Synthetic Friend").addLine("₹59 to Another Friend")).build();
        assertEquals(PaymentNotice.Rejection.MULTIPLE_LINES, PaymentNotificationListener.readPayment(GPAY, digest).rejection());
    }

    @Test public void acceptedPaymentUsesEncryptedOwnerQueueAndSanitizedDiagnostics() throws Exception {
        try (var store = new CaptureStore(context)) {
            store.bind(OWNER, System.currentTimeMillis() + 60_000);
            store.clear(OWNER);
            try {
                store.configure(OWNER, new JSONObject().put("enabled", true).put("incoming", true).put("outgoing", true)
                    .put("sources", new JSONArray().put(HDFC)));
                long posted = System.currentTimeMillis();
                String source = PaymentNotice.sourceForPackage(CURRENT_HDFC);
                var notification = notice().setContentTitle("UPI Debit")
                    .setContentText("INR 125.00 debited from a/c XX1234. Avl Bal INR 900.00").build();
                var parsed = PaymentNotificationListener.readPayment(source, notification);
                assertEquals(OWNER, store.captureTarget(source, posted).owner());
                var result = store.enqueue(OWNER, source, CURRENT_HDFC, "synthetic-notification", posted, parsed.payment());
                assertEquals("queued", result.state());
                assertEquals("duplicate", store.enqueue(OWNER, source, CURRENT_HDFC, "synthetic-notification", posted, parsed.payment()).state());
                store.recordDiagnostic(OWNER, source, CURRENT_HDFC, posted, parsed, result);
                var last = store.state(OWNER).getJSONObject("lastNotification");
                assertEquals(CURRENT_HDFC, last.getString("packageName"));
                assertEquals("debited_unresolved", last.getString("parsedStatus"));
                assertEquals("outgoing", last.getString("direction"));
                assertFalse(last.has("observationId"));
                assertEquals(7, last.length());
                assertFalse(last.has("account_suffix"));
                assertFalse(last.has("amount_cents"));

                try (SQLiteDatabase database = SQLiteDatabase.openDatabase(
                        context.getDatabasePath("capture_queue.db").getPath(), null, SQLiteDatabase.OPEN_READONLY);
                    Cursor row = database.rawQuery("SELECT payload FROM queue WHERE id=?", new String[]{result.observationId()})) {
                    assertTrue(row.moveToFirst());
                    assertTrue(row.getString(0).matches("[A-Za-z0-9+/=]+\\.[A-Za-z0-9+/=]+"));
                }

                assertEquals(1, store.pending(OWNER).length());
                var payload = store.pending(OWNER).getJSONObject(0);
                assertEquals(HDFC, payload.getString("source"));
                assertEquals(12_500, payload.getLong("amount_cents"));
                assertEquals("1234", payload.getString("account_suffix"));

                store.bind(OTHER, System.currentTimeMillis() + 60_000);
                assertTrue(store.state(OTHER).isNull("lastNotification"));
                assertThrows(IllegalStateException.class, () -> store.pending(OWNER));

                store.bind(OWNER, System.currentTimeMillis() + 60_000);
                store.acknowledge(OWNER, new JSONArray().put(result.observationId()));
                assertEquals(0, store.pending(OWNER).length());
                assertEquals("synced", store.state(OWNER).getJSONObject("lastNotification").getString("queueState"));
            } finally {
                store.bind(OWNER, System.currentTimeMillis() + 60_000);
                store.clear(OWNER);
                store.bind(null, 0);
            }
        }
    }

    @Test public void androidConnectsTheGrantedListener() {
        assumeTrue("true".equals(InstrumentationRegistry.getArguments().getString("verifyNotificationAccess")));
        assertTrue(PaymentNotificationListener.permitted(context));
        long until = SystemClock.elapsedRealtime() + 10_000;
        while (!PaymentNotificationListener.connected && SystemClock.elapsedRealtime() < until) {
            SystemClock.sleep(100);
        }
        assertTrue(PaymentNotificationListener.connected);
    }
}
