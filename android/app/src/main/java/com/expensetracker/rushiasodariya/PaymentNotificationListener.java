package com.expensetracker.rushiasodariya;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.Context;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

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
        super.onDestroy();
    }

    @Override public void onNotificationPosted(StatusBarNotification posted) {
        if (!connected || posted == null || !PaymentNotice.supports(posted.getPackageName()) || !permitted(this)) return;
        Notification notification = posted.getNotification();
        if (notification == null || (notification.flags & Notification.FLAG_GROUP_SUMMARY) != 0) return;
        try {
            String owner = store.eligibleOwner(posted.getPackageName(), posted.getPostTime());
            if (owner == null) return;
            Bundle extras = notification.extras;
            if (extras == null) return;
            String title = field(extras, Notification.EXTRA_TITLE);
            String regular = field(extras, Notification.EXTRA_TEXT);
            String expanded = field(extras, Notification.EXTRA_BIG_TEXT);
            if (title == null || regular == null || expanded == null) return;
            String body = expanded.isBlank() || expanded.equals(regular) ? regular : regular + " " + expanded;
            PaymentNotice.Payment payment = PaymentNotice.parse(posted.getPackageName(), title, body);
            if (payment != null && permitted(this) &&
                store.enqueue(owner, posted.getPackageName(), posted.getKey(), posted.getPostTime(), payment)) {
                ExpenseNativePlugin.captureChanged();
            }
        } catch (Exception ignored) {
            // Diagnostics report a storage problem without logging notification content or exceptions.
            CaptureStore.recordStorageProblem();
            ExpenseNativePlugin.captureChanged();
        }
    }

    private static String field(Bundle extras, String key) {
        CharSequence value = extras.getCharSequence(key);
        return value == null ? "" : value.length() > 1800 ? null : value.toString();
    }
}
