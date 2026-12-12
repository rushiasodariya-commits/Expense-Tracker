package com.expensetracker.rushiasodariya;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.os.Handler;
import java.util.HashMap;
import java.util.concurrent.atomic.AtomicBoolean;

public final class SmsSyncJob extends JobService {
    private static final int PERIODIC = 1730;
    private static final int ONLINE = 1731;
    private static final long PERIOD = 15 * 60_000L;
    private final HashMap<Integer, AtomicBoolean> running = new HashMap<>();

    static void periodic(Context context) {
        var scheduler = context.getSystemService(JobScheduler.class);
        if (scheduler.getPendingJob(PERIODIC) == null) scheduler.schedule(
            builder(context, PERIODIC).setPeriodic(PERIOD).build());
    }

    static void onlineRetry(Context context) {
        var scheduler = context.getSystemService(JobScheduler.class);
        if (scheduler.getPendingJob(ONLINE) == null) scheduler.schedule(builder(context, ONLINE)
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setMinimumLatency(30_000).build());
    }

    private static JobInfo.Builder builder(Context context, int id) {
        return new JobInfo.Builder(id, new ComponentName(context, SmsSyncJob.class))
            .setPersisted(true).setBackoffCriteria(30_000, JobInfo.BACKOFF_POLICY_EXPONENTIAL);
    }

    static void cancel(Context context) {
        var scheduler = context.getSystemService(JobScheduler.class);
        scheduler.cancel(PERIODIC);
        scheduler.cancel(ONLINE);
    }

    @Override public boolean onStartJob(JobParameters params) {
        var alive = new AtomicBoolean(true);
        running.put(params.getJobId(), alive);
        try {
            SmsSynchronizer.get(this).background(params.getJobId() == ONLINE, alive::get, retry ->
                new Handler(getMainLooper()).post(() -> {
                    if (alive.getAndSet(false)) {
                        running.remove(params.getJobId(), alive);
                        jobFinished(params, retry);
                    }
                }));
        } catch (Exception ignored) {
            running.remove(params.getJobId(), alive);
            return false;
        }
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        var alive = running.remove(params.getJobId());
        if (alive != null) alive.set(false);
        return true;
    }
}
