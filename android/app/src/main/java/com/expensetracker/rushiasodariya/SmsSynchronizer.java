package com.expensetracker.rushiasodariya;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.provider.Telephony.Sms;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BooleanSupplier;
import org.json.JSONArray;
import org.json.JSONObject;

final class SmsSynchronizer {
    private static final int PAGE_SIZE = 120;
    private static final int PAGES_PER_JOB = 12;
    private static final long THROTTLE = 2 * 60_000L;
    private static final long EARLIEST = 946684800000L;
    private static final String BINDING = "sms_workspace";
    private static SmsSynchronizer instance;

    record Binding(String owner, String url, String key) {}
    record Page(long checkpoint, boolean more, List<JSONObject> events) {}

    private final Context context;
    private final ExpenseVault vault;
    private final SmsSyncStore store;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final String deviceId;
    private Binding active;
    private long generation;
    private HttpURLConnection request;
    private boolean foregroundScheduled;

    static synchronized SmsSynchronizer get(Context context) throws Exception {
        if (instance == null) instance = new SmsSynchronizer(context.getApplicationContext());
        return instance;
    }

    private SmsSynchronizer(Context context) throws Exception {
        this.context = context;
        vault = new ExpenseVault(context);
        store = new SmsSyncStore(context, vault);
        String binding = vault.get(BINDING);
        if (binding != null) {
            var json = new JSONObject(binding);
            active = new Binding(json.getString("owner"), json.optString("url"), json.optString("key"));
        }
        String id = vault.get("sms_device_id");
        if (id == null) {
            id = UUID.randomUUID().toString();
            vault.set("sms_device_id", id);
        }
        deviceId = id;
    }

    synchronized void bind(String owner, String url, String key) throws Exception {
        Binding next = null;
        if (owner != null) {
            if (!CaptureStore.validOwner(owner) || (!url.isEmpty() &&
                (!url.matches("https://[a-z0-9]{20}\\.supabase\\.co") ||
                    !key.matches("[A-Za-z0-9_.-]{30,2048}")))) throw new IllegalArgumentException();
            next = new Binding(owner, url, key);
        }
        if (!java.util.Objects.equals(active, next)) {
            interrupt();
            active = null;
            SmsSyncJob.cancel(context);
            vault.set(BINDING, next == null ? null : new JSONObject().put("owner", next.owner())
                .put("url", next.url()).put("key", next.key()).toString());
            active = next;
        }
        foreground();
    }

    synchronized void configure(String owner, boolean enabled) throws Exception {
        requireOwner(owner);
        if (enabled && !permitted()) throw new SecurityException();
        if (!enabled) interrupt();
        store.configure(owner, enabled, enabled);
        if (enabled) foreground();
        else SmsSyncJob.cancel(context);
    }

    synchronized JSONObject status(String owner) throws Exception {
        requireOwner(owner);
        var state = store.state(owner);
        boolean permitted = permitted();
        if (!permitted) {
            interrupt();
            SmsSyncJob.cancel(context);
        }
        return new JSONObject().put("enabled", state.enabled()).put("permission", permitted)
            .put("queued", store.pendingCount(owner)).put("lastScan", state.lastScan()).put("lastUpload", state.lastUpload())
            .put("uploaded", state.uploaded()).put("uncertain", state.uncertain())
            .put("error", state.error() == null ? JSONObject.NULL : state.error());
    }

    private void interrupt() {
        generation++;
        if (request != null) request.disconnect();
    }

    private boolean permitted() {
        return context.checkSelfPermission(Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED;
    }

    synchronized void foreground() {
        if (active == null || !permitted() || !store.state(active.owner()).enabled()) return;
        SmsSyncJob.periodic(context);
        if (foregroundScheduled) return;
        var binding = active;
        var state = store.state(binding.owner());
        long scanAge = System.currentTimeMillis() - state.lastScan();
        if (scanAge >= 0 && scanAge < THROTTLE) {
            if (store.pendingCount(binding.owner()) > 0 && !binding.url().isEmpty()) SmsSyncJob.onlineRetry(context);
            return;
        }
        foregroundScheduled = true;
        long scheduled = generation;
        executor.execute(() -> {
            try {
                if (run(binding.owner(), scheduled, false, false, () -> true)) reschedule(binding.owner());
            } finally {
                synchronized (this) {
                    foregroundScheduled = false;
                    if (generation != scheduled) foreground();
                }
            }
        });
    }

    void background(boolean online, BooleanSupplier alive, java.util.function.Consumer<Boolean> finished) {
        final String owner;
        final long scheduled;
        synchronized (this) {
            owner = active == null ? null : active.owner();
            scheduled = generation;
        }
        executor.execute(() -> {
            boolean retry = owner != null && run(owner, scheduled, false, false, alive);
            if (retry && !online) reschedule(owner);
            finished.accept(retry);
        });
    }

    synchronized void manual(String owner, boolean scan, Runnable finished) throws Exception {
        requireOwner(owner);
        if (!permitted()) throw new SecurityException();
        if (scan) store.configure(owner, store.state(owner).enabled(), true);
        long scheduled = generation;
        executor.execute(() -> {
            boolean retry = run(owner, scheduled, true, !scan, () -> true);
            if (retry) reschedule(owner);
            finished.run();
        });
    }

    private synchronized void reschedule(String owner) {
        if (active != null && active.owner().equals(owner) && permitted() && store.state(owner).enabled()
            && !active.url().isEmpty() && store.pendingCount(owner) > 0) SmsSyncJob.onlineRetry(context);
    }

    private boolean run(String owner, long scheduled, boolean manual, boolean uploadOnly, BooleanSupplier alive) {
        boolean scanning = !uploadOnly;
        boolean scanComplete = false;
        int uploaded = 0;
        String error = null;
        boolean retry = false;
        try {
            Binding binding = check(owner, scheduled, manual, alive);
            var state = store.state(owner);
            scanning &= state.since() != 0;
            if (scanning) {
                long checkpoint = state.checkpoint();
                long newestId;
                try (Cursor newest = context.getContentResolver().query(Sms.Inbox.CONTENT_URI, new String[]{Sms._ID},
                        null, null, Sms._ID + " DESC")) {
                    if (newest == null) throw new IllegalStateException("SMS inbox unavailable");
                    newestId = newest.moveToFirst() ? newest.getLong(0) : 0;
                    if (newestId < checkpoint) checkpoint = 0;
                }
                // Explicit scans finish the chosen period. Background jobs yield between bounded runs.
                for (int page = 0; manual || page < PAGES_PER_JOB; page++) {
                    check(owner, scheduled, manual, alive);
                    var rows = read(owner, state.since(), Long.MAX_VALUE, checkpoint, newestId);
                    synchronized (this) {
                        check(owner, scheduled, manual, alive);
                        store.savePage(owner, rows.more() ? rows.checkpoint() : newestId, rows.events());
                    }
                    checkpoint = rows.checkpoint();
                    if (!rows.more()) {
                        scanComplete = true;
                        break;
                    }
                }
                retry = !scanComplete;
            }
            if (!binding.url().isEmpty()) {
                for (int batch = 0; manual || batch < PAGES_PER_JOB; batch++) {
                    check(owner, scheduled, manual, alive);
                    JSONArray pending = store.pending(owner);
                    if (pending.length() == 0) break;
                    var ids = upload(binding, pending, scheduled, manual, alive);
                    synchronized (this) {
                        check(owner, scheduled, manual, alive);
                        uploaded += ids.size();
                        store.acknowledge(owner, ids, uploaded);
                    }
                    if (ids.size() != pending.length()) throw new SyncFailure("incomplete_acknowledgement", true);
                }
                retry |= store.pendingCount(owner) > 0;
            }
        } catch (Stopped stopped) {
            return false;
        } catch (SyncFailure problem) {
            error = problem.getMessage();
            retry |= problem.retry;
        } catch (SecurityException ignored) {
            error = "permission";
        } catch (Exception ignored) {
            error = scanning && !scanComplete ? "inbox_or_storage" : "storage";
            retry = true;
        }
        synchronized (this) {
            if (active == null || !owner.equals(active.owner()) || generation != scheduled || !alive.getAsBoolean()) return false;
            try { store.finish(owner, scanComplete, error); }
            catch (RuntimeException ignored) { return true; }
        }
        return retry;
    }

    synchronized Page preview(String owner, long start, long end, long checkpoint) throws Exception {
        requireOwner(owner);
        if (!permitted()) throw new SecurityException();
        if (start < EARLIEST || end <= start || end > System.currentTimeMillis() + 86_400_000L || checkpoint < 0)
            throw new IllegalArgumentException();
        var page = read(owner, start, end, checkpoint, Long.MAX_VALUE);
        if (!permitted()) throw new SecurityException();
        store.stage(owner, page.events());
        return page;
    }

    synchronized void confirmPreview(String owner, JSONArray ids, Runnable finished) throws Exception {
        requireOwner(owner);
        if (!permitted()) throw new SecurityException();
        if (ids.length() == 0 || ids.length() > PAGE_SIZE) throw new IllegalArgumentException();
        store.acceptPreview(owner, ids);
        manual(owner, false, finished);
    }

    private Page read(String owner, long start, long end, long checkpoint, long newest) throws Exception {
        List<JSONObject> observations = new ArrayList<>();
        long lastId = checkpoint;
        int scanned = 0;
        try (Cursor rows = context.getContentResolver().query(Sms.Inbox.CONTENT_URI,
                new String[]{Sms._ID, Sms.DATE, Sms.ADDRESS, Sms.BODY},
                Sms._ID + ">? AND " + Sms._ID + "<=? AND " + Sms.DATE + ">=? AND " + Sms.DATE + "<?",
                new String[]{Long.toString(checkpoint), Long.toString(newest), Long.toString(start), Long.toString(end)}, Sms._ID + " ASC")) {
            if (rows == null) throw new IllegalStateException("SMS inbox unavailable");
            while (scanned < PAGE_SIZE && rows.moveToNext()) {
                lastId = rows.getLong(0);
                scanned++;
                String sender = rows.getString(2);
                if (!BankSmsNotice.bankSender(sender)) continue;
                var parsed = SmsTransaction.parse(sender, rows.getString(3));
                long received = rows.getLong(1);
                if (parsed != null && received >= EARLIEST) observations.add(parsed.observation(
                    identity(owner, lastId, received), Math.min(received, System.currentTimeMillis())));
            }
        }
        return new Page(lastId, scanned == PAGE_SIZE, observations);
    }

    private String identity(String owner, long id, long date) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(
            ("sms-v1:" + owner + ":" + deviceId + ":" + id + ":" + date).getBytes(StandardCharsets.UTF_8));
        StringBuilder value = new StringBuilder(64);
        for (byte b : digest) {
            value.append(Character.forDigit((b >>> 4) & 15, 16));
            value.append(Character.forDigit(b & 15, 16));
        }
        return value.toString();
    }

    private List<String> upload(Binding binding, JSONArray observations, long scheduled,
                                boolean manual, BooleanSupplier alive) throws Exception {
        var endpoint = URI.create(binding.url());
        String storageKey = "sb-" + endpoint.getHost().split("\\.")[0] + "-auth-token";
        String raw = vault.get(storageKey);
        if (raw == null) throw new SyncFailure("sign_in", false);
        var session = new JSONObject(raw);
        var user = session.optJSONObject("user");
        String token = session.optString("access_token");
        if (user == null || !binding.owner().equals(user.optString("id")) ||
            session.optLong("expires_at") <= System.currentTimeMillis() / 1000 || token.isEmpty())
            throw new SyncFailure("sign_in", false);
        var body = new JSONObject().put("expected_owner", binding.owner()).put("observations", observations)
            .toString().getBytes(StandardCharsets.UTF_8);
        var connection = (HttpURLConnection) endpoint.resolve("/rest/v1/rpc/ingest_sms_observations").toURL().openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(10_000);
        connection.setReadTimeout(15_000);
        connection.setRequestMethod("POST");
        connection.setDoOutput(true);
        connection.setFixedLengthStreamingMode(body.length);
        connection.setRequestProperty("Content-Type", "application/json");
        connection.setRequestProperty("apikey", binding.key());
        connection.setRequestProperty("Authorization", "Bearer " + token);
        synchronized (this) {
            check(binding.owner(), scheduled, manual, alive);
            request = connection;
        }
        try {
            try (var out = connection.getOutputStream()) { out.write(body); }
            int status = connection.getResponseCode();
            if (status == 401 || status == 403) throw new SyncFailure("sign_in", false);
            if (status == 404) throw new SyncFailure("server_setup", false);
            if (status != 200) throw new SyncFailure("server", status == 429 || status >= 500);
            var bytes = new java.io.ByteArrayOutputStream();
            try (var input = connection.getInputStream()) {
                byte[] buffer = new byte[2048];
                for (int length; (length = input.read(buffer)) != -1;) {
                    if (bytes.size() + length > 12_000) throw new SyncFailure("server", true);
                    bytes.write(buffer, 0, length);
                }
            }
            JSONArray accepted = new JSONArray(bytes.toString("UTF-8"));
            var valid = new HashSet<String>();
            for (int i = 0; i < accepted.length(); i++) valid.add(accepted.getString(i));
            List<String> ids = new ArrayList<>();
            for (int i = 0; i < observations.length(); i++) {
                String id = observations.getJSONObject(i).getString("id");
                if (valid.contains(id)) ids.add(id);
            }
            return ids;
        } catch (java.io.IOException ignored) {
            throw new SyncFailure("connection", true);
        } finally {
            connection.disconnect();
            synchronized (this) { if (request == connection) request = null; }
        }
    }

    private synchronized Binding check(String owner, long scheduled, boolean manual, BooleanSupplier alive) throws Stopped {
        if (!alive.getAsBoolean() || generation != scheduled || active == null || !owner.equals(active.owner()) ||
            (!manual && !store.state(owner).enabled())) throw new Stopped();
        if (!permitted()) throw new SecurityException();
        return active;
    }

    private void requireOwner(String owner) {
        if (active == null || !active.owner().equals(owner)) throw new IllegalStateException("SMS workspace unavailable");
    }

    private static final class Stopped extends Exception {}
    private static final class SyncFailure extends Exception {
        final boolean retry;
        SyncFailure(String code, boolean retry) { super(code); this.retry = retry; }
    }
}
