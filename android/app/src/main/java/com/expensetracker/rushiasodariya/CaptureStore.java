package com.expensetracker.rushiasodariya;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import org.json.JSONArray;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.Locale;
import java.util.UUID;

final class CaptureStore extends SQLiteOpenHelper {
    record CaptureTarget(String owner, boolean signedIn, long eligibleSince) {}

    record QueueResult(String state, String reason, String observationId) {
        static QueueResult skipped(String reason) {
            return new QueueResult("skipped", reason, null);
        }
    }

    private static final long DAY = 86_400_000L;
    private static final int CAPACITY = 2000;
    private static final int PAGE_SIZE = 100;
    private static final Object LOCK = new Object();
    private static volatile boolean storageProblem;
    private final ExpenseVault vault;

    CaptureStore(Context context) {
        super(context.getApplicationContext(), "capture_queue.db", null, 1);
        vault = new ExpenseVault(context.getApplicationContext());
    }

    @Override public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE queue (owner TEXT NOT NULL, id TEXT NOT NULL, created INTEGER NOT NULL, " +
            "expires INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(owner,id))");
        db.execSQL("CREATE INDEX queue_order ON queue(owner,created)");
    }

    @Override public void onUpgrade(SQLiteDatabase db, int previous, int next) {
        throw new IllegalStateException("Capture queue migration missing");
    }

    static boolean validOwner(String value) {
        return value != null && value.matches("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}");
    }

    void bind(String owner, long expiry) throws Exception {
        synchronized (LOCK) {
            if (owner == null) {
                vault.set("capture_session", null);
                return;
            }
            if (!validOwner(owner) || expiry > System.currentTimeMillis() + 31 * DAY) throw new IllegalArgumentException();
            JSONObject previous = session();
            long since = owner.equals(previous.optString("owner")) ? previous.optLong("since") : System.currentTimeMillis();
            vault.set("capture_session", new JSONObject().put("owner", owner).put("expires", expiry).put("since", since).toString());
        }
    }

    private JSONObject session() throws Exception {
        String value = vault.get("capture_session");
        return value == null ? new JSONObject() : new JSONObject(value);
    }

    private JSONObject config(String owner) throws Exception {
        String value = vault.get("capture_preferences_" + owner);
        return value == null ? new JSONObject().put("enabled", false).put("incoming", true).put("outgoing", true)
            .put("suggestions", true).put("sources", new JSONArray()).put("accounts", new JSONObject()) : new JSONObject(value);
    }

    JSONObject state(String owner) throws Exception {
        synchronized (LOCK) {
            requireOwner(owner);
            prune();
            JSONObject diagnostic = diagnostic(owner);
            diagnostic.remove("observationId");
            JSONObject preferences = config(owner);
            preferences.remove("bankSmsSince");
            preferences.put("bankSms", preferences.optBoolean("bankSms"));
            try (Cursor cursor = getReadableDatabase().rawQuery("SELECT count(*) FROM queue WHERE owner=?", new String[]{ ownerKey(owner) })) {
                cursor.moveToFirst();
                return preferences.put("signedIn", session().optLong("expires") > System.currentTimeMillis())
                    .put("queued", cursor.getInt(0)).put("storageProblem", storageProblem)
                    .put("lastNotification", diagnostic.length() == 0 ? JSONObject.NULL : diagnostic);
            }
        }
    }

    void configure(String owner, JSONObject wanted) throws Exception {
        synchronized (LOCK) {
            requireOwner(owner);
            JSONArray sources = new JSONArray();
            JSONArray requested = wanted.optJSONArray("sources");
            if (requested != null) {
                for (int i = 0; i < requested.length(); i++) {
                    String source = requested.getString(i);
                    if (!PaymentNotice.supports(source) || sources.toString().contains(source)) throw new IllegalArgumentException();
                    sources.put(source);
                }
            }
            boolean incoming = wanted.optBoolean("incoming");
            boolean outgoing = wanted.optBoolean("outgoing");
            boolean enabled = wanted.optBoolean("enabled");
            boolean bankSms = wanted.optBoolean("bankSms");
            if (enabled && ((sources.length() == 0 && !bankSms) || (!incoming && !outgoing))) throw new IllegalArgumentException();
            JSONObject accounts = new JSONObject();
            JSONObject requestedAccounts = wanted.optJSONObject("accounts");
            if (requestedAccounts != null) {
                if (requestedAccounts.length() > 50) throw new IllegalArgumentException();
                var keys = requestedAccounts.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String id = requestedAccounts.getString(key);
                    if (!key.matches("(?:[a-z0-9.]+)(?:/\\d{4})?") ||
                        !PaymentNotice.supports(key.split("/")[0]) || !validOwner(id)) throw new IllegalArgumentException();
                    accounts.put(key, id);
                }
            }
            JSONObject previous = config(owner);
            long now = System.currentTimeMillis();
            long bankSmsSince = bankSms && previous.optBoolean("bankSms") && previous.optBoolean("enabled") && enabled
                ? previous.optLong("bankSmsSince", now) : now;
            vault.set("capture_preferences_" + owner, new JSONObject().put("enabled", enabled).put("incoming", incoming)
                .put("outgoing", outgoing).put("suggestions", wanted.optBoolean("suggestions")).put("sources", sources)
                .put("accounts", accounts).put("bankSms", bankSms).put("bankSmsSince", bankSmsSince).toString());
            if (!bankSms && BankSmsNotice.isMessagesPackage(diagnostic(owner).optString("packageName"))) {
                vault.set("capture_diagnostic_" + owner, null);
            }
        }
    }

    void setReviewPreferences(String owner, JSONObject wanted) throws Exception {
        synchronized (LOCK) {
            requireOwner(owner);
            JSONObject saved = config(owner);
            configure(owner, saved.put("suggestions", wanted.getBoolean("suggestions"))
                .put("accounts", wanted.getJSONObject("accounts")));
        }
    }

    CaptureTarget captureTarget(String source, String packageName, long posted) throws Exception {
        synchronized (LOCK) {
            if (!PaymentNotice.supports(source)) return null;
            JSONObject session = session();
            String owner = session.optString("owner");
            if (!validOwner(owner)) return null;
            JSONObject preferences = config(owner);
            if (!selected(preferences, source, packageName)) return null;
            long since = session.optLong("since");
            if (BankSmsNotice.isMessagesPackage(packageName)) {
                since = Math.max(since, preferences.optLong("bankSmsSince", Long.MAX_VALUE));
            }
            return posted < since ? null : new CaptureTarget(owner, session.optLong("expires") > System.currentTimeMillis(), since);
        }
    }

    private static boolean selected(JSONObject config, String source, String packageName) {
        if (!config.optBoolean("enabled")) return false;
        if (BankSmsNotice.isMessagesPackage(packageName)) return PaymentNotice.HDFC.equals(source) && config.optBoolean("bankSms");
        JSONArray sources = config.optJSONArray("sources");
        if (sources == null) return false;
        for (int i = 0; i < sources.length(); i++) if (source.equals(sources.optString(i))) return true;
        return false;
    }

    QueueResult enqueue(String owner, String source, String packageName, String notificationKey, long posted,
                        PaymentNotice.Payment payment) throws Exception {
        synchronized (LOCK) {
            CaptureTarget target = captureTarget(source, packageName, posted);
            if (target == null || !owner.equals(target.owner()) || !target.signedIn()) return QueueResult.skipped("tracking_changed");
            JSONObject config = config(owner);
            if ((!"incoming".equals(payment.direction()) && !config.optBoolean("outgoing")) ||
                (!"outgoing".equals(payment.direction()) && !config.optBoolean("incoming"))) return QueueResult.skipped("direction_disabled");
            String device = vault.get("capture_device");
            if (device == null) {
                device = UUID.randomUUID().toString();
                vault.set("capture_device", device);
            }
            String ownerKey = ownerKey(owner);
            // Messages may reuse one notification key for a whole conversation.
            String instance = BankSmsNotice.isMessagesPackage(packageName) ? notificationKey + "|" + posted : notificationKey;
            String captureKey = hash(device + "|" + packageName + "|" + instance);
            long now = System.currentTimeMillis();
            JSONObject event = new JSONObject().put("source", source).put("capture_key", captureKey)
                .put("posted_at", Instant.ofEpochMilli(posted).toString())
                .put("direction", payment.direction()).put("kind", payment.kind()).put("status", payment.status())
                .put("debit", payment.debit()).put("confidence", payment.confidence())
                .put("amount_cents", nullable(payment.amount())).put("party", nullable(payment.party()))
                .put("account_suffix", nullable(payment.suffix())).put("reference", nullable(payment.reference()))
                .put("original_reference", nullable(payment.originalReference())).put("occurred_on", nullable(payment.day()))
                .put("occurred_at", nullable(payment.occurredAt()));
            String id = hash(event.toString());
            event.put("id", id).put("detected_at", Instant.ofEpochMilli(now).toString());

            prune();
            SQLiteDatabase db = getWritableDatabase();
            try (Cursor cursor = db.rawQuery("SELECT count(*) FROM queue", null)) {
                cursor.moveToFirst();
                if (cursor.getInt(0) >= CAPACITY) {
                    storageProblem = true;
                    return QueueResult.skipped("queue_full");
                }
            }
            boolean temporary = payment.status().equals("failed") || payment.status().equals("cancelled");
            ContentValues row = new ContentValues();
            row.put("owner", ownerKey);
            row.put("id", id);
            row.put("created", now);
            row.put("expires", temporary ? now + 3 * DAY : Long.MAX_VALUE);
            row.put("payload", vault.encrypt(ownerKey + id, event.toString()));
            long inserted = db.insertWithOnConflict("queue", null, row, SQLiteDatabase.CONFLICT_IGNORE);
            storageProblem = false;
            return new QueueResult(inserted == -1 ? "duplicate" : "queued", null, id);
        }
    }

    private JSONObject diagnostic(String owner) throws Exception {
        String value = vault.get("capture_diagnostic_" + owner);
        return value == null ? new JSONObject() : new JSONObject(value);
    }

    void recordDiagnostic(String owner, String source, String packageName, long receivedAt, PaymentNotice.Result parsed,
                          QueueResult queued) throws Exception {
        synchronized (LOCK) {
            if (!owner.equals(session().optString("owner")) || !selected(config(owner), source, packageName)) return;
            if (receivedAt < diagnostic(owner).optLong("receivedAt")) return;
            PaymentNotice.Payment payment = parsed == null ? null : parsed.payment();
            JSONObject data = new JSONObject().put("source", source).put("packageName", packageName)
                .put("receivedAt", receivedAt).put("queueState", queued.state()).put("reason", nullable(queued.reason()))
                .put("parsedStatus", nullable(payment == null ? null : payment.status()))
                .put("direction", nullable(payment == null ? null : payment.direction()))
                .put("observationId", nullable(queued.observationId()));
            vault.set("capture_diagnostic_" + owner, data.toString());
        }
    }

    JSONArray pending(String owner) throws Exception {
        return pending(owner, 0);
    }

    JSONArray pending(String owner, int offset) throws Exception {
        synchronized (LOCK) {
            requireOwner(owner);
            if (offset < 0 || offset >= CAPACITY) throw new IllegalArgumentException();
            prune();
            String ownerKey = ownerKey(owner);
            JSONArray events = new JSONArray();
            try (Cursor cursor = getReadableDatabase().rawQuery(
                "SELECT id,payload FROM queue WHERE owner=? ORDER BY created,id LIMIT ? OFFSET ?",
                new String[]{ ownerKey, Integer.toString(PAGE_SIZE), Integer.toString(offset) })) {
                while (cursor.moveToNext()) {
                    events.put(new JSONObject(vault.decrypt(ownerKey + cursor.getString(0), cursor.getString(1))));
                }
            }
            return events;
        }
    }

    void acknowledge(String owner, JSONArray ids) throws Exception {
        synchronized (LOCK) {
            requireOwner(owner);
            if (ids.length() > PAGE_SIZE) throw new IllegalArgumentException();
            String ownerKey = ownerKey(owner);
            SQLiteDatabase db = getWritableDatabase();
            db.beginTransaction();
            try {
                for (int i = 0; i < ids.length(); i++) {
                    String id = ids.getString(i);
                    if (!id.matches("[0-9a-f]{64}")) throw new IllegalArgumentException();
                    db.delete("queue", "owner=? AND id=?", new String[]{ ownerKey, id });
                }
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
            storageProblem = false;
            // A diagnostic write must never undo a server-acknowledged queue removal.
            try {
                JSONObject latest = diagnostic(owner);
                String lastId = latest.optString("observationId", "");
                for (int i = 0; !lastId.isEmpty() && i < ids.length(); i++) {
                    if (lastId.equals(ids.getString(i))) {
                        vault.set("capture_diagnostic_" + owner, latest.put("queueState", "synced").toString());
                        break;
                    }
                }
            } catch (Exception ignored) {
                storageProblem = true;
            }
        }
    }

    void clear(String owner) throws Exception {
        synchronized (LOCK) {
            requireOwner(owner);
            vault.set("capture_preferences_" + owner, null);
            vault.set("capture_diagnostic_" + owner, null);
            getWritableDatabase().delete("queue", "owner=?", new String[]{ ownerKey(owner) });
            storageProblem = false;
        }
    }

    static void recordStorageProblem() {
        storageProblem = true;
    }

    private void requireOwner(String owner) throws Exception {
        if (!validOwner(owner) || !owner.equals(session().optString("owner"))) throw new IllegalStateException("Workspace unavailable");
    }

    private void prune() {
        getWritableDatabase().delete("queue", "expires<=?", new String[]{ String.valueOf(System.currentTimeMillis()) });
    }

    private static Object nullable(Object value) {
        return value == null ? JSONObject.NULL : value;
    }

    private static String ownerKey(String owner) throws Exception {
        return hash("expense-queue-owner:" + owner);
    }

    private static String hash(String text) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
        StringBuilder result = new StringBuilder(64);
        for (byte value : digest) result.append(String.format(Locale.ROOT, "%02x", value & 0xff));
        return result.toString();
    }
}
