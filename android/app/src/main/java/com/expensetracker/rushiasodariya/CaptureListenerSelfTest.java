package com.expensetracker.rushiasodariya;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.service.notification.StatusBarNotification;
import java.util.UUID;
import java.util.function.Consumer;

/** Sends one harmless notification through Android. Test results never enter the capture queue. */
final class CaptureListenerSelfTest {
    private static final String CHANNEL = "expense_capture_self_test";
    private static final int ID = 12417;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static Pending pending;

    private record Pending(String tag, NotificationManager manager, Consumer<String> complete) {}

    private CaptureListenerSelfTest() {}

    @SuppressLint("NotificationPermission") // The legacy test checks the runtime permission before posting.
    static void run(Context context, Consumer<String> complete) {
        if (pending != null) {
            complete.accept("busy");
            return;
        }
        if (!PaymentNotificationListener.connected || !PaymentNotificationListener.permitted(context)) {
            complete.accept("listener_off");
            return;
        }
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if ((Build.VERSION.SDK_INT >= 33 &&
                context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) ||
                !manager.areNotificationsEnabled()) {
            complete.accept("notifications_off");
            return;
        }
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Tracking self-test", NotificationManager.IMPORTANCE_LOW));
        if (manager.getNotificationChannel(CHANNEL).getImportance() == NotificationManager.IMPORTANCE_NONE) {
            complete.accept("notifications_off");
            return;
        }
        var attempt = new Pending(UUID.randomUUID().toString(), manager, complete);
        pending = attempt;
        try {
            Notification probe = new Notification.Builder(context, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle("Expense Tracker listener test")
                .setContentText("Checking Android notification delivery")
                .setLocalOnly(true)
                .setTimeoutAfter(8000)
                .build();
            manager.notify(attempt.tag(), ID, probe);
            MAIN.postDelayed(() -> finish(attempt, "timed_out"), 8000);
        } catch (SecurityException ignored) {
            finish(attempt, "notifications_off");
        }
    }

    static void receive(StatusBarNotification posted) {
        var attempt = pending;
        if (attempt == null || !Process.myUserHandle().equals(posted.getUser()) ||
            (Build.VERSION.SDK_INT >= 29 && posted.getUid() != Process.myUid()) || posted.getId() != ID ||
            !attempt.tag().equals(posted.getTag()) || !CHANNEL.equals(posted.getNotification().getChannelId())) return;
        finish(attempt, "delivered");
    }

    private static void finish(Pending attempt, String status) {
        if (attempt != pending) return;
        pending = null;
        attempt.manager().cancel(attempt.tag(), ID);
        attempt.complete().accept(status);
    }
}
