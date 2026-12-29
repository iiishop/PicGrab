package com.iiishop.picgrab;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.net.Uri;
import android.provider.MediaStore.Images.Media;
import com.getcapacitor.JSObject;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.function.LongConsumer;

final class Archives {
    private static final String ROOT = "Pictures/PicGrab/";
    private final ContentResolver resolver;
    private final String owner;
    private final PhotoStore store;
    private final LongConsumer onUndoRecovered;

    Archives(Context context, PhotoStore store) {
        this(context, store, null);
    }

    Archives(Context context, PhotoStore store, LongConsumer onUndoRecovered) {
        resolver = context.getContentResolver();
        owner = context.getPackageName();
        this.store = store;
        this.onUndoRecovered = onUndoRecovered;
    }

    private Cursor query(Uri uri, String[] columns, String where, String... args) throws IOException {
        Cursor cursor = resolver.query(uri, columns, where, args, null);
        if (cursor == null) throw new IOException("图库不可用");
        return cursor;
    }

    private String filename(String path, String original, String id) throws IOException {
        String safe = original.replaceAll("[\\p{Cc}/\\\\:*?\"<>|]", "_").replaceFirst("^\\.+", "_");
        int dot = safe.lastIndexOf('.');
        String ext = dot > 0 && safe.length() - dot <= 10 ? safe.substring(dot) : "";
        if (safe.getBytes(StandardCharsets.UTF_8).length > 210) safe = "Shaft_" + id + ext;
        try (Cursor c = query(Media.EXTERNAL_CONTENT_URI, new String[]{Media._ID},
                Media.RELATIVE_PATH + "=? AND " + Media.DISPLAY_NAME + "=?", path, safe)) {
            if (!c.moveToFirst()) return safe;
            return safe.substring(0, safe.length() - ext.length()) + "_" + id + ext;
        }
    }

    private void deleteOwn(Uri uri) throws IOException {
        try (Cursor c = query(uri, new String[]{Media.OWNER_PACKAGE_NAME, Media.RELATIVE_PATH}, null)) {
            if (!c.moveToFirst()) return;
            if (!owner.equals(c.getString(0)) || c.isNull(1) || !c.getString(1).startsWith(ROOT))
                throw new IOException("无法核实副本归属");
        }
        if (resolver.delete(uri, null, null) != 1) throw new IOException("副本清理失败");
    }

    // Publishing and SQLite commit cannot be atomic. Roll back unfinished copies and
    // finish requested deletions on the next bootstrap/retry, before allocating another URI.
    void recover() throws IOException {
        try (Cursor c = store.db().rawQuery("SELECT media_id,uri,undo FROM transfers", null)) {
            while (c.moveToNext()) {
                String id = c.getString(0);
                boolean undo = c.getInt(2) == 1;
                if (undo && onUndoRecovered != null) {
                    try {
                        onUndoRecovered.accept(Long.parseLong(id));
                    } catch (NumberFormatException ignored) {
                    }
                }
                deleteOwn(Uri.parse(c.getString(1)));
                finish(id, undo ? Ledger.UNASSIGN : null, id);
            }
        }
    }

    private void finish(String id, String sql, Object... values) {
        SQLiteDatabase db = store.db();
        db.beginTransaction();
        try {
            if (sql != null) db.execSQL(sql, values);
            db.delete("transfers", "media_id=?", new String[]{id});
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    private JSObject photo(String id) {
        return store.one(Ledger.PHOTO + "WHERE media_id=?", id);
    }

    void undo(String id) throws IOException {
        recover();
        JSObject photo = photo(id);
        if (photo.isNull("storedUri")) return;
        store.db().execSQL("INSERT INTO transfers VALUES(?,?,1)", new Object[]{id, photo.optString("storedUri")});
        recover();
    }

    private void requireVisible(Uri source) throws IOException {
        try (Cursor c = query(Media.EXTERNAL_CONTENT_URI, new String[]{Media._ID},
                Media._ID + "=?", source.getLastPathSegment())) {
            if (!c.moveToFirst()) throw new IOException("原图暂不可用");
        }
    }

    void archive(String id, String folder) throws IOException {
        recover();
        JSObject photo = photo(id);
        if (!photo.isNull("assignedSubfolderId")) {
            if (folder.equals(photo.optString("assignedSubfolderId"))) return;
            throw new IllegalArgumentException("图片已归档");
        }
        String path = ROOT + store.relativePath(folder) + "/";
        Uri source = Uri.parse(photo.optString("uri"));
        requireVisible(source);
        ContentValues values = new ContentValues();
        values.put(Media.RELATIVE_PATH, path);
        values.put(Media.DISPLAY_NAME, filename(path, photo.optString("displayName"), id));
        values.put(Media.MIME_TYPE, resolver.getType(source));
        values.put(Media.IS_PENDING, 1);
        Uri target = resolver.insert(Media.EXTERNAL_CONTENT_URI, values);
        if (target == null) throw new IOException("无法创建副本");
        try {
            store.db().execSQL("INSERT INTO transfers VALUES(?,?,0)", new Object[]{id, target.toString()});
        } catch (RuntimeException error) {
            deleteOwn(target);
            throw error;
        }
        try {
            try (Cursor c = query(target, new String[]{Media.RELATIVE_PATH}, null)) {
                if (!c.moveToFirst() || !path.equals(c.getString(0))) throw new IOException("目标目录不匹配");
            }
            try (InputStream in = resolver.openInputStream(source);
                 OutputStream out = resolver.openOutputStream(target)) {
                if (in == null || out == null) throw new IOException("无法打开图片");
                byte[] buffer = new byte[65536];
                long written = 0;
                for (int n; (n = in.read(buffer)) != -1;) {
                    out.write(buffer, 0, n);
                    written += n;
                }
                if (written == 0) throw new IOException("图片为空");
            }
            requireVisible(source);
            values.clear();
            values.put(Media.IS_PENDING, 0);
            if (resolver.update(target, values, null, null) != 1) throw new IOException("无法发布副本");
            finish(id, Ledger.ASSIGN, folder, target.toString(), id);
        } catch (IOException | RuntimeException failure) {
            recover();
            throw failure;
        }
    }
}
