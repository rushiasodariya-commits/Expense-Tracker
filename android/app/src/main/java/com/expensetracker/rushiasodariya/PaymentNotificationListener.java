package com.expensetracker.rushiasodariya;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.Context;
import android.os.Build;
import android.os.Bundle;
import android.os.Process;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;

public final class PaymentNotificationListener extends NotificationListenerService {
    static volatile boolean connected;
    private CaptureStore store;

    static boolean permitted(Context context) {
        ComponentName component = new ComponentName(context, PaymentNotificationListener.class);
        if (Build.VERSION.SDK_INT >= 27) {
            return context.getSystemService(NotificationManager.class).isNotificationListenerAccessGranted(component);
        }
        String listeners = Settings.Secure.getString(context.getContentResolver(), "enabled_notification_listeners");
        if (listeners == null) return false;
        for (String value : listeners.split(":")) {
            if (component.equals(ComponentName.unflattenFromString(value))) return true;
        }
        return false;
    }

    @Override public void onCreate() {
        super.onCreate();
        store = new CaptureStore(this);
    }

    @Override public void onListenerConnected() {
        connected = true;
        ExpenseNativePlugin.captureChanged();
    }

    @Override public void onListenerDisconnected() {
        connected = false;
        ExpenseNativePlugin.captureChanged();
        if (permitted(this)) requestRebind(new ComponentName(this, PaymentNotificationListener.class));
    }

    @Override public void onDestroy() {
        connected = false;
        if (store != null) store.close();
        ExpenseNativePlugin.captureChanged();
        super.onDestroy();
    }

    @Override public void onNotificationPosted(StatusBarNotification posted) {
        if (!connected || posted == null || !Process.myUserHandle().equals(posted.getUser())) return;
        String packageName = posted.getPackageName();
        if (getPackageName().equals(packageName)) {
            CaptureListenerSelfTest.receive(posted);
            return;
        }
        boolean bankSms = BankSmsNotice.isMessagesPackage(packageName) &&
            packageName.equals(BankSmsNotice.defaultSmsPackage(this));
        String source = bankSms ? PaymentNotice.HDFC : PaymentNotice.sourceForPackage(packageName);
        if (source == null || !permitted(this)) return;
        long receivedAt = System.currentTimeMillis();
        boolean changed = false;
        try {
            long postedAt = posted.getPostTime();
            CaptureStore.CaptureTarget target = store.captureTarget(source, packageName, postedAt);
            if (target == null) return;
            PaymentNotice.Result parsed;
            if (bankSms) {
                if (!target.signedIn()) return;
                BankSmsNotice.Alert alert = BankSmsNotice.read(posted.getNotification(), postedAt, target.eligibleSince());
                if (alert == null) return;
                parsed = alert.result();
                postedAt = alert.postedAt();
            } else {
                parsed = target.signedIn() ? readPayment(source, posted.getNotification()) : null;
            }
            changed = true;
            CaptureStore.QueueResult outcome = queue(target, source, packageName, posted.getKey(), postedAt, parsed);
            store.recordDiagnostic(target.owner(), source, packageName, receivedAt, parsed, outcome);
        } catch (Exception ignored) {
            CaptureStore.recordStorageProblem();
            changed = true;
        } finally {
            if (changed) ExpenseNativePlugin.captureChanged();
        }
    }

    private CaptureStore.QueueResult queue(CaptureStore.CaptureTarget target, String source, String packageName,
                                          String key, long postedAt, PaymentNotice.Result parsed) {
        if (parsed == null) return CaptureStore.QueueResult.skipped("session_expired");
        if (parsed.rejection() != null) {
            return CaptureStore.QueueResult.skipped(parsed.rejection().name().toLowerCase(Locale.ROOT));
        }
        if (!permitted(this)) return CaptureStore.QueueResult.skipped("access_revoked");
        try {
            return store.enqueue(target.owner(), source, packageName, key, postedAt, parsed.payment());
        } catch (Exception ignored) {
            CaptureStore.recordStorageProblem();
            return CaptureStore.QueueResult.skipped("storage_unavailable");
        }
    }

    static PaymentNotice.Result readPayment(String source, Notification notification) {
        if (notification == null) return PaymentNotice.Result.rejected(PaymentNotice.Rejection.NO_TEXT);
        // The individual notifications carry the payment evidence. A summary can duplicate them.
        if ((notification.flags & Notification.FLAG_GROUP_SUMMARY) != 0) {
            return PaymentNotice.Result.rejected(PaymentNotice.Rejection.GROUP_SUMMARY);
        }
        Bundle extras = notification.extras;
        if (extras == null) return PaymentNotice.Result.rejected(PaymentNotice.Rejection.NO_TEXT);
        try {
            if (PaymentNotice.redacted(extras.getCharSequence(Notification.EXTRA_TITLE)) ||
                PaymentNotice.redacted(extras.getCharSequence(Notification.EXTRA_TEXT))) {
                return PaymentNotice.Result.rejected(PaymentNotice.Rejection.NO_TEXT);
            }
            Set<String> fields = new LinkedHashSet<>();
            for (String key : new String[]{ Notification.EXTRA_TITLE, Notification.EXTRA_TITLE_BIG,
                Notification.EXTRA_BIG_TEXT, Notification.EXTRA_TEXT }) {
                if (!addField(fields, extras.getCharSequence(key))) {
                    return PaymentNotice.Result.rejected(PaymentNotice.Rejection.TEXT_TOO_LONG);
                }
            }
            CharSequence[] lines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES);
            if (lines != null) {
                Set<String> distinctLines = new LinkedHashSet<>();
                for (CharSequence line : lines) {
                    if (!addField(distinctLines, line)) return PaymentNotice.Result.rejected(PaymentNotice.Rejection.TEXT_TOO_LONG);
                }
                // A single payment may split its amount, recipient and reference across lines.
                // Multiple independent bodies can include different transactions even if their amounts match.
                if (distinctLines.size() > 1 && distinctLines.stream().filter(line -> !PaymentNotice.supplementalLine(line)).count() != 1) {
                    return PaymentNotice.Result.rejected(PaymentNotice.Rejection.MULTIPLE_LINES);
                }
                fields.addAll(distinctLines);
            }
            return PaymentNotice.parse(source, String.join("\n", fields));
        } catch (RuntimeException ignored) {
            return PaymentNotice.Result.rejected(PaymentNotice.Rejection.UNREADABLE_NOTIFICATION);
        }
    }

    private static boolean addField(Set<String> fields, CharSequence value) {
        if (value == null) return true;
        if (value.length() > 2400) return false;
        String text = PaymentNotice.normalize(value.toString());
        if (!text.isEmpty()) fields.add(text);
        return true;
    }
}
