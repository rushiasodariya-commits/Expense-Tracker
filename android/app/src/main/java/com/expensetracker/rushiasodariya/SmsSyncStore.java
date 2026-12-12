package com.expensetracker.rushiasodariya;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

final class SmsSyncStore extends SQLiteOpenHelper {
    static final int UPLOAD_BATCH = 80;
    record State(boolean enabled, long since, long checkpoint, long lastScan, long lastUpload,
                 int uploaded, long uncertain, String error) {}

    private final ExpenseVault vault;

    SmsSyncStore(Context context, ExpenseVault vault) {
        super(context, "sms_sync.db", null, 1);
        this.vault = vault;
    }

    @Override public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE state (owner TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, " +
            "since INTEGER NOT NULL DEFAULT 0, checkpoint INTEGER NOT NULL DEFAULT 0, last_scan INTEGER NOT NULL DEFAULT 0, " +
            "last_upload INTEGER NOT NULL DEFAULT 0, uploaded INTEGER NOT NULL DEFAULT 0, uncertain INTEGER NOT NULL DEFAULT 0, error TEXT)");
        db.execSQL("CREATE TABLE queue (owner TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL, created INTEGER NOT NULL, " +
            "PRIMARY KEY(owner,id))");
        db.execSQL("CREATE INDEX queue_order ON queue(owner,created,id)");
        db.execSQL("CREATE TABLE previews (owner TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL, created INTEGER NOT NULL, " +
            "PRIMARY KEY(owner,id))");
    }

    @Override public void onUpgrade(SQLiteDatabase db, int previous, int next) {
        throw new IllegalStateException("SMS storage migration missing");
    }

    State state(String owner) {
        try (Cursor cursor = getReadableDatabase().rawQuery(
                "SELECT enabled,since,checkpoint,last_scan,last_upload,uploaded,uncertain,error FROM state WHERE owner=?",
                new String[]{owner})) {
            if (!cursor.moveToFirst()) return new State(false, 0, 0, 0, 0, 0, 0, null);
            return new State(cursor.getInt(0) != 0, cursor.getLong(1), cursor.getLong(2), cursor.getLong(3),
                cursor.getLong(4), cursor.getInt(5), cursor.getLong(6), cursor.getString(7));
        }
    }

    void configure(String owner, boolean enabled, boolean start) {
        var values = new ContentValues();
        values.put("enabled", enabled ? 1 : 0);
        if (start && state(owner).since() == 0) values.put("since", System.currentTimeMillis());
        update(owner, values);
    }

    void savePage(String owner, long checkpoint, List<JSONObject> observations) throws Exception {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            int uncertain = 0;
            for (JSONObject event : observations) {
                if (insert("queue", owner, event) && event.getInt("confidence") <= 35) uncertain++;
            }
            var values = new ContentValues();
            values.put("checkpoint", checkpoint);
            values.put("uncertain", state(owner).uncertain() + uncertain);
            update(owner, values);
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    void stage(String owner, List<JSONObject> observations) throws Exception {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            db.delete("previews", "owner=? AND created<?",
                new String[]{owner, Long.toString(System.currentTimeMillis() - 86_400_000L)});
            for (JSONObject event : observations) insert("previews", owner, event);
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    void acceptPreview(String owner, JSONArray ids) throws Exception {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            for (int i = 0; i < ids.length(); i++) {
                String id = ids.getString(i);
                try (Cursor cursor = db.rawQuery("SELECT payload FROM previews WHERE owner=? AND id=?", new String[]{owner,id})) {
                    if (!cursor.moveToFirst()) throw new IllegalStateException("Preview unavailable");
                    insert("queue", owner, decode(owner, id, cursor.getString(0)));
                }
            }
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    JSONArray pending(String owner) throws Exception {
        var result = new JSONArray();
        try (Cursor cursor = getReadableDatabase().rawQuery("SELECT id,payload FROM queue WHERE owner=? ORDER BY created,id LIMIT ?",
                new String[]{owner, Integer.toString(UPLOAD_BATCH)})) {
            while (cursor.moveToNext()) result.put(decode(owner, cursor.getString(0), cursor.getString(1)));
        }
        return result;
    }

    int pendingCount(String owner) {
        try (Cursor cursor = getReadableDatabase().rawQuery("SELECT count(*) FROM queue WHERE owner=?", new String[]{owner})) {
            cursor.moveToFirst();
            return cursor.getInt(0);
        }
    }

    void acknowledge(String owner, List<String> ids, int totalForRun) {
        var db = getWritableDatabase();
        db.beginTransaction();
        try {
            for (String id : ids) db.delete("queue", "owner=? AND id=?", new String[]{owner,id});
            var values = new ContentValues();
            values.put("last_upload", System.currentTimeMillis());
            values.put("uploaded", totalForRun);
            update(owner, values);
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    void finish(String owner, boolean scanComplete, String error) {
        var values = new ContentValues();
        if (scanComplete) values.put("last_scan", System.currentTimeMillis());
        values.put("error", error);
        update(owner, values);
    }

    private void update(String owner, ContentValues values) {
        var db = getWritableDatabase();
        db.execSQL("INSERT OR IGNORE INTO state(owner) VALUES (?)", new Object[]{owner});
        if (db.update("state", values, "owner=?", new String[]{owner}) != 1) throw new IllegalStateException("SMS state unavailable");
    }

    private boolean insert(String table, String owner, JSONObject event) throws Exception {
        String id = event.getString("id");
        var values = new ContentValues();
        values.put("owner", owner);
        values.put("id", id);
        values.put("created", System.currentTimeMillis());
        values.put("payload", vault.encrypt("sms:" + owner + ":" + id, event.toString()));
        return getWritableDatabase().insertWithOnConflict(table, null, values, SQLiteDatabase.CONFLICT_IGNORE) != -1;
    }

    private JSONObject decode(String owner, String id, String payload) throws Exception {
        return new JSONObject(vault.decrypt("sms:" + owner + ":" + id, payload));
    }
}
