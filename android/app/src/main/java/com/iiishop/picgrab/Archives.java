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
import java.util.Objects;
import org.json.JSONObject;

final class Archives {
    private static final String ROOT = "Pictures/PicGrab/";
    private final ContentResolver resolver;
    private final String owner;
    private final PhotoStore store;
    private final TransferHub hub;

    Archives(Context context, PhotoStore store) {
        this(context, store, null);
    }

    Archives(Context context, PhotoStore store, TransferHub hub) {
        resolver = context.getContentResolver();
        owner = context.getPackageName();
        this.store = store;
        this.hub = hub;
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

    JSObject moveDirectory(String source, String parent, String action, String token) {
        JSObject[] result = new JSObject[1];
        java.util.function.BooleanSupplier change = () -> {
            result[0] = new DirectoryMove(store).apply(source, parent, action, token);
            return !result[0].has("conflict");
        };
        if (hub == null) change.getAsBoolean();
        else hub.commitIfChanged(change);
        if (!result[0].has("conflict") && !recoverPaths()) result[0].put("pending", true);
        return result[0];
    }

    // MediaStore is outside SQLite. Keep URI identity and replay the latest committed
    // target, including after interruption between update and acknowledgement.
    private boolean recoverPaths() {
        boolean complete = true;
        try (Cursor c = store.db().rawQuery("SELECT p.media_id,p.stored_uri,t.name,p.uri FROM archive_paths a " +
                "JOIN photos p ON p.media_id=a.media_id LEFT JOIN themes t ON t.id=p.assigned_directory_id", null)) {
            java.util.List<String> done = new java.util.ArrayList<>();
            while (c.moveToNext()) {
                try {
                    if (!c.isNull(1) && !c.isNull(2)) {
                        if (c.getString(1).equals(c.getString(3))) throw new IOException("不能移动原图");
                        relocateCopy(Uri.parse(c.getString(1)), ROOT + c.getString(2) + "/", c.getString(0));
                    }
                    done.add(c.getString(0));
                } catch (IOException | RuntimeException failure) {
                    complete = false;
                    android.util.Log.w("PicGrab", "归档路径待恢复 " + failure.getClass().getSimpleName());
                }
            }
            for (String id : done) store.db().delete("archive_paths", "media_id=?", new String[]{id});
        } catch (RuntimeException failure) {
            android.util.Log.w("PicGrab", "归档路径待核对 " + failure.getClass().getSimpleName());
            return false;
        }
        return complete;
    }

    private static boolean samePath(String expected, String actual) {
        return actual != null && expected.toLowerCase(java.util.Locale.ROOT).equals(actual.toLowerCase(java.util.Locale.ROOT));
    }

    private void relocateCopy(Uri uri, String path, String id) throws IOException {
        String name;
        try (Cursor c = query(uri, new String[]{Media.OWNER_PACKAGE_NAME, Media.RELATIVE_PATH, Media.DISPLAY_NAME}, null)) {
            if (!c.moveToFirst() || !owner.equals(c.getString(0)) || c.isNull(1) || !c.getString(1).startsWith(ROOT))
                throw new IOException("无法核实副本归属");
            if (samePath(path, c.getString(1))) return;
            name = c.getString(2);
        }
        ContentValues values = new ContentValues();
        values.put(Media.RELATIVE_PATH, path);
        values.put(Media.DISPLAY_NAME, filename(path, name, id));
        if (resolver.update(uri, values, null, null) != 1) throw new IOException("副本移动失败");
        try (Cursor c = query(uri, new String[]{Media.RELATIVE_PATH}, null)) {
            if (!c.moveToFirst() || !samePath(path, c.getString(0))) throw new IOException("副本目录不匹配");
        }
        requireVisible(uri);
    }

    // 0 rolls back an unpublished/uncommitted target. 1 finishes a root return.
    // 2 cleans the superseded copy only after its replacement committed.
    void recover() throws IOException {
        if (hub != null) hub.reconcile();
        recoverPaths();
        try (Cursor c = store.db().rawQuery("SELECT media_id,uri,undo FROM transfers", null)) {
            while (c.moveToNext()) {
                String id = c.getString(0);
                String uri = c.getString(1);
                JSObject photo = photo(id);
                int mode = c.getInt(2);
                if (mode == 1) {
                    finishRootReturn(id, uri, photo);
                } else {
                    if (uri.equals(nullable(photo, "storedUri"))) throw new IOException("副本仍在使用");
                    if (mode == 2) requireVisible(Uri.parse(photo.optString("storedUri")));
                    deleteOwn(Uri.parse(uri));
                    store.db().delete("transfers", "media_id=?", new String[]{id});
                }
            }
        }
    }

    private void finishRootReturn(String id, String old, JSObject photo) throws IOException {
        Uri original = Uri.parse(photo.optString("uri"));
        Uri previous = Uri.parse(old);
        // v2 recorded intent before clearing the assignment. v3 records cleanup after commit.
        if (old.equals(nullable(photo, "storedUri"))) {
            commit(photo, null, null, false, false, null);
        }
        if (!visible(original)) {
            if (!visible(previous)) {
                try (Cursor row = query(previous, new String[]{Media._ID}, null)) {
                    if (row.moveToFirst()) throw new IOException("最后一份副本暂不可用");
                }
                store.db().delete("transfers", "media_id=?", new String[]{id});
                return;
            }
            // Reattach the last readable copy before starting a new two-phase move.
            SQLiteDatabase db = store.db();
            db.beginTransaction();
            try {
                db.execSQL(Ledger.MOVE, new Object[]{null, null, old, id});
                db.delete("transfers", "media_id=?", new String[]{id});
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
            copy(photo(id), null, ROOT, previous, false, !photo.isNull("deferredAtMs"), null);
            requireVisible(Uri.parse(photo(id).optString("storedUri")));
        }
        deleteOwn(previous);
        store.db().delete("transfers", "media_id=?", new String[]{id});
    }

    private void commit(JSObject photo, String directory, String uri, boolean counted,
            boolean deferred, String decrement) {
        String id = photo.optString("mediaId");
        Runnable change = () -> {
            SQLiteDatabase db = store.db();
            db.beginTransaction();
            try {
                db.execSQL(Ledger.MOVE, new Object[]{directory, directory, uri, id});
                db.delete("root_deferrals", "media_id=?", new String[]{id});
                if (deferred) db.execSQL("INSERT INTO root_deferrals VALUES(?,?)",
                        new Object[]{id, System.currentTimeMillis()});
                if (counted) db.execSQL("UPDATE themes SET sort_count=sort_count+1 WHERE id=?", new Object[]{directory});
                if (decrement != null) db.execSQL("UPDATE themes SET sort_count=max(0,sort_count-1) WHERE id=?",
                        new Object[]{decrement});
                db.delete("transfers", "media_id=?", new String[]{id});
                if (!photo.isNull("storedUri")) db.execSQL("INSERT INTO transfers VALUES(?,?,?)",
                        new Object[]{id, photo.optString("storedUri"), uri == null ? 1 : 2});
                db.execSQL("INSERT OR IGNORE INTO location_changes VALUES(?)", new Object[]{id});
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
        };
        if (hub == null) change.run();
        else hub.commitLocation(change);
    }

    private JSObject photo(String id) {
        return store.one(Ledger.PHOTO + "WHERE media_id=?", id);
    }

    private static String nullable(JSObject row, String key) {
        return row.isNull(key) ? null : row.optString(key);
    }

    private String parent(String directory) {
        if (directory == null) throw new IllegalArgumentException("已经在根目录");
        return nullable(store.directory(directory), "parentId");
    }

    JSObject sort(String id, String directory) throws IOException {
        recover();
        JSObject photo = photo(id);
        if (!Objects.equals(parent(directory), nullable(photo, "assignedDirectoryId")))
            throw new IllegalArgumentException("请选择当前层的子目录");
        return move(photo, directory, true, false, null);
    }

    JSObject back(String id) throws IOException {
        recover();
        JSObject photo = photo(id);
        return move(photo, parent(nullable(photo, "assignedDirectoryId")), false, false, null);
    }

    void undoMove(String id, String expected, String restore, boolean deferred, String decrement) throws IOException {
        recover();
        JSObject photo = photo(id);
        if (!Objects.equals(expected, nullable(photo, "assignedDirectoryId")) || deferred && restore != null)
            throw new IllegalArgumentException("图片位置已变化");
        if (expected == null && restore == null) {
            defer(id, deferred);
            return;
        }
        boolean undoSort = expected != null && Objects.equals(parent(expected), restore);
        if (!undoSort && (restore == null || !Objects.equals(parent(restore), expected))
                || decrement != null && (!undoSort || !decrement.equals(expected)))
            throw new IllegalArgumentException("撤销目录无效");
        move(photo, restore, false, deferred, decrement);
    }

    void defer(String id, boolean deferred) throws IOException {
        recover();
        JSObject photo = photo(id);
        if (!photo.isNull("assignedDirectoryId")) throw new IllegalArgumentException("图片已归档");
        if (deferred) {
            requireVisible(Uri.parse(photo.isNull("storedUri") ? photo.optString("uri") : photo.optString("storedUri")));
            store.db().execSQL("INSERT OR IGNORE INTO root_deferrals VALUES(?,?)", new Object[]{id, System.currentTimeMillis()});
        } else store.db().delete("root_deferrals", "media_id=?", new String[]{id});
    }

    void undo(String id) throws IOException {
        recover();
        JSObject photo = photo(id);
        if (!photo.isNull("assignedDirectoryId")) move(photo, null, false, false, null);
    }

    void archive(String id, String folder) throws IOException {
        recover();
        JSObject photo = photo(id);
        if (folder.equals(nullable(photo, "assignedSubfolderId"))) return;
        if (!photo.isNull("assignedDirectoryId")) throw new IllegalArgumentException("图片已归档");
        String directory = store.one(Ledger.THEMES + "WHERE t.subfolder_id=?", folder).optString("id");
        move(photo, directory, true, false, null);
    }

    private boolean visible(Uri source) throws IOException {
        try (Cursor c = query(Media.EXTERNAL_CONTENT_URI, new String[]{Media._ID},
                Media._ID + "=? AND " + Media.SIZE + ">0 AND " + Media.IS_PENDING + "=0", source.getLastPathSegment())) {
            return c.moveToFirst();
        }
    }

    private void requireVisible(Uri source) throws IOException {
        if (!visible(source)) throw new IOException("图片暂不可用");
    }

    private JSObject move(JSObject photo, String directory, boolean counted, boolean deferred,
            String decrement) throws IOException {
        Uri original = Uri.parse(photo.optString("uri"));
        Uri source = photo.isNull("storedUri") ? original : Uri.parse(photo.optString("storedUri"));
        JSObject receipt = new JSObject().put("mediaId", photo.optLong("mediaId"))
                .put("fromDirectoryId", photo.opt("assignedDirectoryId"))
                .put("toDirectoryId", directory == null ? JSONObject.NULL : Long.valueOf(directory))
                .put("wasDeferred", !photo.isNull("deferredAtMs")).put("countedSort", counted);
        if (directory == null && visible(original)) {
            commit(photo, null, null, counted, deferred, decrement);
        } else {
            String path = directory == null ? ROOT : ROOT + store.directory(directory).optString("relativePath") + "/";
            requireVisible(source);
            copy(photo, directory, path, source, counted, deferred, decrement);
        }
        // The receipt is final even if cleanup needs to be retried at next bootstrap.
        try {
            recover();
        } catch (IOException | RuntimeException pending) {
            android.util.Log.w("PicGrab", "副本待清理 " + pending.getClass().getSimpleName());
        }
        return receipt;
    }

    private void copy(JSObject photo, String directory, String path, Uri source, boolean counted,
            boolean deferred, String decrement) throws IOException {
        String id = photo.optString("mediaId");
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
                if (!c.moveToFirst() || !samePath(path, c.getString(0))) throw new IOException("目标目录不匹配");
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
            requireVisible(target);
            commit(photo, directory, target.toString(), counted, deferred, decrement);
        } catch (IOException | RuntimeException failure) {
            recover();
            throw failure;
        }
    }
}
