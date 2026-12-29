package com.iiishop.picgrab;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.database.sqlite.SQLiteStatement;
import android.provider.MediaStore.Images.Media;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.util.List;
import java.util.Locale;
import org.json.JSONObject;

final class PhotoStore extends SQLiteOpenHelper {
    private final ContentResolver resolver;

    PhotoStore(Context context) {
        super(context, new java.io.File(context.getNoBackupFilesDir(), "picgrab.db").getPath(), null, 1);
        resolver = context.getContentResolver();
    }

    @Override public void onConfigure(SQLiteDatabase db) { db.setForeignKeyConstraintsEnabled(true); }
    @Override public void onCreate(SQLiteDatabase db) {
        for (String sql : Ledger.SCHEMA) db.execSQL(sql);
    }
    @Override public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        throw new IllegalStateException("数据库版本不兼容");
    }

    SQLiteDatabase db() { return getWritableDatabase(); }

    private static JSObject row(Cursor c) {
        JSObject result = new JSObject();
        for (int i = 0; i < c.getColumnCount(); i++) {
            String key = c.getColumnName(i);
            if (c.isNull(i)) result.put(key, JSONObject.NULL);
            else if (c.getType(i) == Cursor.FIELD_TYPE_INTEGER) result.put(key, c.getLong(i));
            else result.put(key, c.getString(i));
        }
        return result;
    }

    JSObject one(String query, String... args) {
        try (Cursor rows = db().rawQuery(query, args)) {
            if (!rows.moveToFirst()) throw new IllegalArgumentException("记录不存在");
            return row(rows);
        }
    }

    JSArray list(String query, String... args) {
        JSArray result = new JSArray();
        try (Cursor rows = db().rawQuery(query, args)) {
            while (rows.moveToNext()) result.put(row(rows));
        }
        return result;
    }

    JSObject config() {
        return one("SELECT initial_time_ms AS initialTimeMs,last_scan_end_ms AS lastScanEndMs," +
                "active_theme_id AS activeThemeId FROM app_config");
    }

    JSArray themes() {
        return list("SELECT id,name,created_at_ms AS createdAtMs FROM themes ORDER BY created_at_ms DESC,id DESC");
    }

    JSObject state(boolean watching) {
        JSObject config = config();
        return config.put("watching", watching).put("themes", themes())
                .put("photos", list(Ledger.INBOX, config.optString("activeThemeId","0")));
    }

    JSObject create(String parent, String raw) {
        String name = Ledger.name(raw);
        ContentValues values = new ContentValues();
        values.put("name", name);
        values.put("name_key", name.toLowerCase(Locale.ROOT));
        values.put("created_at_ms", System.currentTimeMillis());
        if (parent != null) values.put("theme_id", parent);
        String table = parent == null ? "themes" : "subfolders";
        long id = db().insertOrThrow(table, null, values);
        String extra = parent == null ? "" : ",theme_id AS themeId";
        return one("SELECT id,name,created_at_ms AS createdAtMs" + extra + " FROM " + table + " WHERE id=?",
                Long.toString(id));
    }

    int apply(Scan window, List<JSObject> events) {
        int added = 0;
        SQLiteDatabase db = db();
        db.beginTransaction();
        try {
            if (window.scan && window.from <= window.to) added = discover(window, events);
            if (window.commit == Scan.Commit.INITIAL_ONLY) {
                db.execSQL("UPDATE app_config SET initial_time_ms=?", new Object[]{window.initial});
            } else if (window.commit == Scan.Commit.WATERMARK) {
                db.execSQL(Ledger.CONFIG,
                        new Object[]{window.initial, window.watermark});
            }
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
        return added;
    }

    private int discover(Scan window, List<JSObject> events) {
        int count = 0;
        String[] columns = { Media._ID, Media.OWNER_PACKAGE_NAME, Media.RELATIVE_PATH, Media.DISPLAY_NAME,
                Media.IS_PENDING, Media.SIZE, Media.WIDTH, Media.HEIGHT, Media.ORIENTATION,
                Media.DATE_ADDED, Media.DATE_MODIFIED };
        // Owner predicates can hide Shaft on Android 14+. Verify the projection instead.
        String where = Media.RELATIVE_PATH + "=? AND (" + Media.DATE_ADDED + " BETWEEN ? AND ? OR " +
                Media.DATE_ADDED + "=0 OR " + Media.DATE_ADDED + " IS NULL)";
        String[] args = { ShaftSession.DIRECTORY, Long.toString(window.from / 1000), Long.toString(window.to / 1000) };
        ShaftSession session = new ShaftSession();
        session.finishBaseline();
        try (Cursor c = resolver.query(Media.EXTERNAL_CONTENT_URI, columns, where, args, null);
             SQLiteStatement insert = db().compileStatement(Ledger.DISCOVER)) {
            if (c == null) throw new IllegalStateException("图库不可用");
            while (c.moveToNext()) {
                long added = Scan.added(c.getLong(9), c.getLong(10));
                long id = c.getLong(0);
                if (!window.includes(added) || !session.accept(id, c.getString(1),
                        c.getString(2), c.getString(3), c.getInt(4) != 0, c.getLong(5))) continue;
                boolean rotated = c.getInt(8) % 180 != 0;
                insert.bindLong(1, id);
                insert.bindString(2, ContentUris.withAppendedId(Media.EXTERNAL_CONTENT_URI, id).toString());
                insert.bindString(3, c.getString(3));
                insert.bindLong(4, c.getLong(rotated ? 7 : 6));
                insert.bindLong(5, c.getLong(rotated ? 6 : 7));
                insert.bindLong(6, added);
                insert.bindLong(7, System.currentTimeMillis());
                if (insert.executeInsert() == -1) continue;
                count++;
                if (events != null) events.add(one(Ledger.PHOTO + "WHERE media_id=?", Long.toString(id)));
            }
        }
        return count;
    }
}
