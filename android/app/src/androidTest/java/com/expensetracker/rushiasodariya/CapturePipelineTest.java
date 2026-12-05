package com.expensetracker.rushiasodariya;

import android.app.Notification;
import android.app.Person;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.os.SystemClock;
import androidx.lifecycle.Lifecycle;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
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

    @Test public void defaultSmsLookupAndBridgeRefreshUseTheConfiguredMessagesApp() throws Exception {
        String expected = InstrumentationRegistry.getArguments().getString("expectedDefaultSmsPackage");
        assumeTrue(expected != null);
        assertTrue(BankSmsNotice.isMessagesPackage(expected));
        assertEquals(expected, BankSmsNotice.defaultSmsPackage(context));

        var refreshed = new AtomicReference<JSObject>();
        var resumed = new CountDownLatch(1);
        try (var store = new CaptureStore(context); var activity = ActivityScenario.launch(MainActivity.class)) {
            store.bind(OWNER, System.currentTimeMillis() + 60_000);
            try {
                activity.moveToState(Lifecycle.State.STARTED);
                activity.onActivity(main -> {
                    var plugin = (ExpenseNativePlugin) main.getBridge().getPlugin("ExpenseNative").getInstance();
                    assertNotNull(plugin);
                    var stateCall = new PluginCall(null, "ExpenseNative", "state", "captureState", new JSObject().put("owner", OWNER)) {
                        @Override public void resolve(JSObject result) {
                            refreshed.set(result);
                            resumed.countDown();
                        }
                        @Override public void reject(String message) { fail(message); }
                    };
                    plugin.addListener(new PluginCall(null, "ExpenseNative", "resume", "addListener",
                        new JSObject().put("eventName", "captureChanged")) {
                        @Override public void resolve(JSObject ignored) { plugin.captureState(stateCall); }
                    });
                });
                activity.moveToState(Lifecycle.State.RESUMED);
                assertTrue("Returning to the app must refresh the bridge state", resumed.await(10, TimeUnit.SECONDS));
                assertEquals(expected, refreshed.get().getString("bankSmsApp"));
                assertTrue(refreshed.get().getBoolean("defaultSmsAppDetected"));
            } finally {
                store.bind(null, 0);
            }
        }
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

    @Test public void acceptsStructuredLinesAndSkipsHiddenOrRepeatedPaymentBodies() {
        var item = notice().setContentTitle("Payment received")
            .setStyle(new Notification.InboxStyle().addLine("₹125.50").addLine("From: " + RECIPIENT).addLine("UPI Ref: 234567890123"))
            .build();
        var incoming = PaymentNotificationListener.readPayment(GPAY, item).payment();
        assertNotNull(incoming);
        assertEquals(Long.valueOf(12550), incoming.amount());
        assertEquals("incoming", incoming.direction());
        assertEquals(RECIPIENT, incoming.party());
        assertEquals("234567890123", incoming.reference());

        var hidden = notice().setContentTitle("Payment received").setContentText("Content hidden")
            .setStyle(new Notification.BigTextStyle().bigText("₹125.50 received from " + RECIPIENT))
            .build();
        assertEquals(PaymentNotice.Rejection.NO_TEXT, PaymentNotificationListener.readPayment(GPAY, hidden).rejection());
        var twoBodies = notice().setContentTitle("Payment received")
            .setStyle(new Notification.InboxStyle().addLine("₹125.50 from " + RECIPIENT).addLine("₹125.50 from Another Friend"))
            .build();
        assertEquals(PaymentNotice.Rejection.MULTIPLE_LINES, PaymentNotificationListener.readPayment(GPAY, twoBodies).rejection());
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
                assertEquals(OWNER, store.captureTarget(source, CURRENT_HDFC, posted).owner());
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

    @Test public void messagingStyleUsesOnlyTheLatestVisibleBankMessage() {
        long now = System.currentTimeMillis();
        long consent = now - 1000;
        Person bank = new Person.Builder().setName("VM-HDFCBK-T").build();
        Person owner = new Person.Builder().setName("Fixture owner").build();
        String debit = "Sent Rs.250.00\nFrom HDFC Bank A/C *1234\nTo TEST RECIPIENT\nRef 123456789012";
        var conversation = new Notification.MessagingStyle(owner)
            .addMessage("Unrelated fixture text", now - 1200, bank)
            .addMessage(debit, now, bank);
        var visible = notice().setStyle(conversation).build();
        var captured = BankSmsNotice.read(visible, now, consent);
        assertEquals("TEST RECIPIENT", captured.result().payment().party());
        assertEquals(now, captured.postedAt());
        assertNull(BankSmsNotice.read(visible, now, now + 1));

        conversation.addMessage("Your sign-in code is 000000", now, bank);
        assertNull(BankSmsNotice.read(notice().setStyle(conversation).build(), now, consent));
        conversation.addMessage("Content hidden", now, bank);
        var redacted = BankSmsNotice.read(notice().setStyle(conversation).build(), now, consent);
        assertEquals(PaymentNotice.Rejection.NO_TEXT, redacted.result().rejection());
        assertNull(redacted.result().payment());
        assertNull(BankSmsNotice.read(notice().setGroup("bank").setGroupSummary(true).setStyle(conversation).build(), now, consent));

        var samsung = notice().setWhen(now).setContentTitle("VM-HDFCBK-T").setContentText("New message")
            .setStyle(new Notification.BigTextStyle().bigText(debit)).build();
        assertEquals(Long.valueOf(25_000), BankSmsNotice.read(samsung, now, consent).result().payment().amount());
        var hidden = notice().setWhen(now).setContentTitle("VM-HDFCBK-T").setContentText("Content hidden")
            .setStyle(new Notification.BigTextStyle().bigText(debit)).build();
        assertEquals(PaymentNotice.Rejection.NO_TEXT, BankSmsNotice.read(hidden, now, consent).result().rejection());
        var personal = notice().setWhen(now).setContentTitle("Example Group").setContentText(debit).build();
        assertNull(BankSmsNotice.read(personal, now, consent));
    }

    @Test public void readsTheReportedCreditThroughBothMessagesLayouts() {
        long now = System.currentTimeMillis();
        String sender = "AD-HDFCBK-S";
        String credit = "Credit Alert!\nRs.250.00 credited to HDFC Bank A/c XX1234\n" +
            "on 05-12-26 from VPA *sample@okaxis (UPI\n123456789012)";
        Person bank = new Person.Builder().setName(sender).build();
        Person owner = new Person.Builder().setName("Fixture owner").build();
        var google = notice().setStyle(new Notification.MessagingStyle(owner).addMessage(credit, now, bank)).build();
        var samsung = notice().setWhen(now).setContentTitle(sender).setContentText("Credit Alert!")
            .setStyle(new Notification.BigTextStyle().bigText(credit)).build();
        for (var notification : new Notification[]{google, samsung}) {
            var alert = BankSmsNotice.read(notification, now, now - 1000);
            assertNotNull(alert);
            var payment = alert.result().payment();
            assertNotNull(payment);
            assertEquals("incoming", payment.direction());
            assertEquals("123456789012", payment.reference());
            assertNull(payment.party());
            assertEquals("unknown", payment.status());
        }
    }

    @Test public void smsRequiresSeparateConsentAndKeepsOnlyStructuredPaymentDetails() throws Exception {
        try (var store = new CaptureStore(context)) {
            store.bind(OWNER, System.currentTimeMillis() + 60_000);
            store.clear(OWNER);
            try {
                var settings = new JSONObject().put("enabled", true).put("incoming", true).put("outgoing", true)
                    .put("sources", new JSONArray().put(HDFC));
                store.configure(OWNER, settings);
                String messages = BankSmsNotice.GOOGLE_MESSAGES;
                assertFalse(store.state(OWNER).getBoolean("bankSms"));
                assertNotNull(store.captureTarget(HDFC, CURRENT_HDFC, System.currentTimeMillis()));
                assertNull(store.captureTarget(HDFC, messages, System.currentTimeMillis()));

                store.configure(OWNER, settings.put("bankSms", true).put("sources", new JSONArray()));
                assertTrue(store.state(OWNER).getBoolean("bankSms"));
                assertNull(store.captureTarget(HDFC, messages, System.currentTimeMillis() - 1000));
                long posted = System.currentTimeMillis();
                assertNotNull(store.captureTarget(HDFC, messages, posted));
                assertNotNull(store.captureTarget(HDFC, BankSmsNotice.SAMSUNG_MESSAGES, posted));
                assertNull(store.captureTarget(HDFC, CURRENT_HDFC, posted));

                var parsed = BankSmsNotice.parse("VM-HDFCBK-T",
                    "Sent Rs.250.00\nFrom HDFC Bank A/C *1234\nTo TEST RECIPIENT\nRef 123456789012");
                var queued = store.enqueue(OWNER, HDFC, messages, "synthetic-thread", posted, parsed.payment());
                assertEquals("queued", queued.state());
                store.recordDiagnostic(OWNER, HDFC, messages, posted, parsed, queued);
                var latest = store.state(OWNER).getJSONObject("lastNotification");
                assertEquals("unknown", latest.getString("parsedStatus"));
                assertFalse(latest.toString().contains("123456789012"));
                assertFalse(latest.toString().contains("TEST RECIPIENT"));
                var data = store.pending(OWNER).getJSONObject(0);
                assertEquals(HDFC, data.getString("source"));
                assertEquals("123456789012", data.getString("reference"));
                assertFalse(data.toString().contains("VM-HDFCBK-T"));
                assertFalse(data.toString().contains("Sent Rs"));
                assertEquals("duplicate", store.enqueue(OWNER, HDFC, messages, "synthetic-thread", posted, parsed.payment()).state());
                var next = store.enqueue(OWNER, HDFC, messages, "synthetic-thread", posted + 1, parsed.payment());
                assertNotEquals(queued.observationId(), next.observationId());
                assertNotEquals(data.getString("capture_key"), store.pending(OWNER).getJSONObject(1).getString("capture_key"));
                store.configure(OWNER, settings.put("bankSms", false).put("sources", new JSONArray().put(HDFC)));
                assertNull(store.captureTarget(HDFC, messages, System.currentTimeMillis()));
                assertTrue(store.state(OWNER).isNull("lastNotification"));
            } finally {
                store.clear(OWNER);
                store.bind(null, 0);
            }
        }
    }

    @Test public void genuineAndroidSelfTestCallbackDoesNotEnterThePaymentQueue() throws Exception {
        assumeTrue("true".equals(InstrumentationRegistry.getArguments().getString("verifyNotificationAccess")));
        androidConnectsTheGrantedListener();
        try (var store = new CaptureStore(context); var activity = ActivityScenario.launch(MainActivity.class)) {
            store.bind(OWNER, System.currentTimeMillis() + 60_000);
            store.clear(OWNER);
            try {
                store.configure(OWNER, new JSONObject().put("enabled", true).put("incoming", true).put("outgoing", true).put("bankSms", true));
                activity.moveToState(Lifecycle.State.CREATED);
                var completion = new CountDownLatch(1);
                var result = new AtomicReference<String>();
                InstrumentationRegistry.getInstrumentation().runOnMainSync(() ->
                    CaptureListenerSelfTest.run(context, status -> {
                        result.set(status);
                        completion.countDown();
                    }));
                assertTrue(completion.await(10, TimeUnit.SECONDS));
                assertEquals("delivered", result.get());
                assertEquals(0, store.pending(OWNER).length());
                assertTrue(store.state(OWNER).isNull("lastNotification"));
            } finally {
                store.clear(OWNER);
                store.bind(null, 0);
            }
        }
    }

    @Test public void offlineQueueSurvivesReopeningAndRespectsExpiredConsentAndDirection() throws Exception {
        String messages = BankSmsNotice.SAMSUNG_MESSAGES;
        var incoming = BankSmsNotice.parse("HDFCBK",
            "INR 125.50 credited into A/C XX1234 from " + RECIPIENT).payment();
        assertNotNull(incoming);
        try (var store = new CaptureStore(context)) {
            store.bind(OWNER, System.currentTimeMillis() + 60_000);
            store.clear(OWNER);
            var settings = new JSONObject().put("enabled", true).put("outgoing", true).put("bankSms", true);
            store.configure(OWNER, settings);
            long postedAt = System.currentTimeMillis();
            assertEquals("direction_disabled", store.enqueue(OWNER, HDFC, messages, "synthetic-notice", postedAt, incoming).reason());
            store.configure(OWNER, settings.put("incoming", true));
            assertEquals("queued", store.enqueue(OWNER, HDFC, messages,
                "synthetic-notice", System.currentTimeMillis(), incoming).state());
            store.bind(OWNER, System.currentTimeMillis() - 1);
        }
        try (var reopened = new CaptureStore(context)) {
            try {
                var target = reopened.captureTarget(HDFC, messages, System.currentTimeMillis());
                assertNotNull(target);
                assertFalse(target.signedIn());
                assertEquals("tracking_changed", reopened.enqueue(OWNER, HDFC, messages,
                    "synthetic-next-notice", System.currentTimeMillis(), incoming).reason());
                assertEquals(1, reopened.pending(OWNER).length());
                assertEquals(0, reopened.pending(OWNER, 1).length());
                reopened.bind(OTHER, System.currentTimeMillis() + 60_000);
                assertThrows(IllegalStateException.class, () -> reopened.pending(OWNER, 0));
                assertEquals(0, reopened.pending(OTHER).length());
            } finally {
                reopened.bind(OWNER, System.currentTimeMillis() + 60_000);
                reopened.clear(OWNER);
                reopened.bind(null, 0);
            }
        }
    }

}
