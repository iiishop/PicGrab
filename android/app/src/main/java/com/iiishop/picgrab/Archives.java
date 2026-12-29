package com.iiishop.picgrab;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteStatement;
import android.net.Uri;
import android.provider.MediaStore.Images.Media;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Objects;
import java.util.UUID;
import org.json.JSONObject;

final class Archives {
    private static final String ROOT = "Pictures/PicGrab/";
    private final ContentResolver resolver;
    private final String owner;
    private final PhotoStore store;
    private final TransferHub hub;
    private final File copiesDir;

    Archives(Context context, PhotoStore store) {
        this(context, store, null);
    }

    Archives(Context context, PhotoStore store, TransferHub hub) {
        resolver = context.getContentResolver();
        owner = context.getPackageName();
        this.store = store;
        this.hub = hub;
        this.copiesDir = new File(context.getNoBackupFilesDir(), "entry_copies");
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
        String stem = safe.substring(0, safe.length() - ext.length());
        String candidate = safe;
        for (int n = 0; n < 100; n++) {
            try (Cursor c = query(Media.EXTERNAL_CONTENT_URI, new String[]{Media._ID},
                    Media.RELATIVE_PATH + "=? AND " + Media.DISPLAY_NAME + "=?", path, candidate)) {
                if (!c.moveToFirst()) return candidate;
            }
            candidate = n == 0 ? stem + "_" + id + ext : stem + "_" + id + "_" + (n + 1) + ext;
        }
        return stem + "_" + UUID.randomUUID().toString().substring(0, 8) + ext;
    }

    private boolean isOwnPrivateFile(Uri uri) throws IOException {
        if (uri == null || !"file".equals(uri.getScheme()) || uri.getPath() == null) return false;
        String base = copiesDir.getCanonicalPath();
        String target = new File(uri.getPath()).getCanonicalPath();
        return target.startsWith(base + File.separator);
    }

    private void deleteOwn(Uri uri) throws IOException {
        if ("file".equals(uri.getScheme())) {
            if (!isOwnPrivateFile(uri)) throw new IOException("无法核实副本归属");
            File file = new File(uri.getPath());
            if (file.exists() && !file.delete()) throw new IOException("副本清理失败");
            return;
        }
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
        try (Cursor c = store.db().rawQuery("SELECT p.entry_id,p.stored_uri,t.name,p.uri,p.deleted_at_ms FROM archive_paths a " +
                "JOIN photos p ON p.entry_id=a.entry_id LEFT JOIN themes t ON t.id=p.assigned_directory_id", null)) {
            java.util.List<String> done = new java.util.ArrayList<>();
            while (c.moveToNext()) {
                try {
                    if (c.isNull(4) && !c.isNull(1) && !c.isNull(2)) {
                        String stored = c.getString(1);
                        if (stored.equals(c.getString(3))) throw new IOException("不能移动原图");
                        if (!stored.startsWith("file://")) {
                            relocateCopy(Uri.parse(stored), ROOT + c.getString(2) + "/", c.getString(0));
                        }
                    }
                    done.add(c.getString(0));
                } catch (IOException | RuntimeException failure) {
                    complete = false;
                    android.util.Log.w("PicGrab", "归档路径待恢复 " + failure.getClass().getSimpleName());
                }
            }
            for (String id : done) store.db().delete("archive_paths", "entry_id=?", new String[]{id});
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
        try (Cursor c = store.db().rawQuery("SELECT entry_id,uri,undo FROM transfers", null)) {
            while (c.moveToNext()) {
                String id = c.getString(0);
                String uri = c.getString(1);
                JSObject photo = photoAny(id);
                int mode = c.getInt(2);
                if (mode == 1) {
                    finishRootReturn(id, uri, photo);
                } else {
                    if (uri.equals(nullable(photo, "storedUri"))) throw new IOException("副本仍在使用");
                    if (mode == 2) requireVisible(Uri.parse(photo.optString("storedUri")));
                    deleteOwn(Uri.parse(uri));
                    store.db().delete("transfers", "entry_id=?", new String[]{id});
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
                if (!"file".equals(previous.getScheme())) {
                    try (Cursor row = query(previous, new String[]{Media._ID}, null)) {
                        if (row.moveToFirst()) throw new IOException("最后一份副本暂不可用");
                    }
                }
                store.db().delete("transfers", "entry_id=?", new String[]{id});
                return;
            }
            // Reattach the last readable copy before starting a new two-phase move.
            SQLiteDatabase db = store.db();
            db.beginTransaction();
            try {
                db.execSQL(Ledger.MOVE, new Object[]{null, null, old, id});
                db.delete("transfers", "entry_id=?", new String[]{id});
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
            copy(photoAny(id), null, ROOT, previous, false, !photo.isNull("deferredAtMs"), null);
            requireVisible(Uri.parse(photoAny(id).optString("storedUri")));
        }
        deleteOwn(previous);
        store.db().delete("transfers", "entry_id=?", new String[]{id});
    }

    private void commit(JSObject photo, String directory, String uri, boolean counted,
            boolean deferred, String decrement) {
        String id = photo.optString("entryId");
        Runnable change = () -> {
            SQLiteDatabase db = store.db();
            db.beginTransaction();
            try {
                db.execSQL(Ledger.MOVE, new Object[]{directory, directory, uri, id});
                db.delete("root_deferrals", "entry_id=?", new String[]{id});
                if (deferred) db.execSQL("INSERT INTO root_deferrals VALUES(?,?)",
                        new Object[]{id, System.currentTimeMillis()});
                if (counted) db.execSQL("UPDATE themes SET sort_count=sort_count+1 WHERE id=?", new Object[]{directory});
                if (decrement != null) db.execSQL("UPDATE themes SET sort_count=max(0,sort_count-1) WHERE id=?",
                        new Object[]{decrement});
                db.delete("transfers", "entry_id=?", new String[]{id});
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

    private JSObject photo(String entryId) {
        return store.one(Ledger.PHOTO + "WHERE entry_id=? AND deleted_at_ms IS NULL", entryId);
    }

    private JSObject photoAny(String entryId) {
        return store.one(Ledger.PHOTO + "WHERE entry_id=?", entryId);
    }

    private static String nullable(JSObject row, String key) {
        return row.isNull(key) ? null : row.optString(key);
    }

    private String parent(String directory) {
        if (directory == null) throw new IllegalArgumentException("已经在根目录");
        return nullable(store.directory(directory), "parentId");
    }

    private boolean validSort(String from, String to, String via) {
        return Objects.equals(parent(to), via == null ? from : via)
                && (via == null || Objects.equals(parent(via), from));
    }

    JSObject sort(String id, String directory) throws IOException {
        return sort(id, directory, null);
    }

    JSObject sort(String id, String directory, String via) throws IOException {
        recover();
        JSObject photo = photo(id);
        if (!validSort(nullable(photo, "assignedDirectoryId"), directory, via))
            throw new IllegalArgumentException("目录关系已变化，请重新选择");
        return move(photo, directory, true, false, null);
    }

    JSObject back(String id) throws IOException {
        recover();
        JSObject photo = photo(id);
        return move(photo, parent(nullable(photo, "assignedDirectoryId")), false, false, null);
    }

    void undoMove(String id, String expected, String restore, boolean deferred, String decrement) throws IOException {
        undoMove(id, expected, restore, deferred, decrement, null);
    }

    void undoMove(String id, String expected, String restore, boolean deferred, String decrement, String via) throws IOException {
        recover();
        JSObject photo = photo(id);
        if (!Objects.equals(expected, nullable(photo, "assignedDirectoryId")) || deferred && restore != null)
            throw new IllegalArgumentException("图片位置已变化");
        if (expected == null && restore == null) {
            defer(id, deferred);
            return;
        }
        boolean undoSort = expected != null && validSort(restore, expected, via);
        if (!undoSort && (via != null || restore == null || !Objects.equals(parent(restore), expected))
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
        } else store.db().delete("root_deferrals", "entry_id=?", new String[]{id});
    }

    // Create an independent sorting entry in root without mutating system gallery or the source entry.
    JSObject duplicateToRoot(String sourceEntryId) throws IOException {
        recover();
        JSObject source = photo(sourceEntryId);
        Uri original = Uri.parse(source.optString("uri"));
        String privateCopyUri = null;
        if (!visible(original)) {
            if (source.isNull("storedUri")) throw new IOException("图片暂不可用");
            Uri fallback = Uri.parse(source.optString("storedUri"));
            requireVisible(fallback);
            privateCopyUri = createPrivateCopy(fallback, source.optString("displayName"));
        }
        long now = System.currentTimeMillis();
        long createdId;
        SQLiteDatabase db = store.db();
        db.beginTransaction();
        try {
            try (SQLiteStatement insert = db.compileStatement(Ledger.DUPLICATE_ENTRY)) {
                insert.bindLong(1, source.optLong("mediaId"));
                insert.bindString(2, source.optString("uri"));
                insert.bindString(3, source.optString("displayName"));
                if (source.isNull("width")) insert.bindNull(4); else insert.bindLong(4, source.optLong("width"));
                if (source.isNull("height")) insert.bindNull(5); else insert.bindLong(5, source.optLong("height"));
                insert.bindLong(6, source.optLong("addedAtMs"));
                insert.bindLong(7, now);
                if (privateCopyUri == null) insert.bindNull(8); else insert.bindString(8, privateCopyUri);
                insert.bindLong(9, now);
                createdId = insert.executeInsert();
            }
            db.setTransactionSuccessful();
        } catch (RuntimeException error) {
            if (privateCopyUri != null) {
                try { deleteOwn(Uri.parse(privateCopyUri)); } catch (IOException ignored) {}
            }
            throw error;
        } finally {
            db.endTransaction();
        }
        return new JSObject()
                .put("entryId", createdId)
                .put("sourceEntryId", source.optLong("entryId"))
                .put("mediaId", source.optLong("mediaId"));
    }

    void undoDuplicate(String createdEntryId) throws IOException {
        recover();
        String storedUri;
        SQLiteDatabase db = store.db();
        db.beginTransaction();
        try {
            try (Cursor c = db.rawQuery(
                    "SELECT assigned_directory_id,copied_at_ms,stored_uri FROM photos WHERE entry_id=? AND deleted_at_ms IS NULL",
                    new String[]{createdEntryId})) {
                if (!c.moveToFirst() || !c.isNull(0) || c.isNull(1))
                    throw new IllegalArgumentException("副本位置已变化");
                storedUri = c.isNull(2) ? null : c.getString(2);
            }
            db.delete("root_deferrals", "entry_id=?", new String[]{createdEntryId});
            db.delete("location_changes", "entry_id=?", new String[]{createdEntryId});
            db.delete("archive_paths", "entry_id=?", new String[]{createdEntryId});
            db.delete("transfers", "entry_id=?", new String[]{createdEntryId});
            db.delete("photos", "entry_id=?", new String[]{createdEntryId});
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
        if (storedUri != null && storedUri.startsWith("file://")) {
            deleteOwn(Uri.parse(storedUri));
        }
    }

    // Soft-delete only this app entry and cancel unexecuted pending transfers without touching gallery files or PC files.
    JSObject softDelete(String entryId) throws IOException {
        recover();
        JSObject entry = photo(entryId);
        long id = entry.optLong("entryId");
        long now = System.currentTimeMillis();
        Runnable mark = () -> {
            SQLiteDatabase db = store.db();
            db.beginTransaction();
            try {
                db.execSQL("UPDATE photos SET deleted_at_ms=? WHERE entry_id=? AND deleted_at_ms IS NULL",
                        new Object[]{now, id});
                db.execSQL("INSERT OR IGNORE INTO location_changes VALUES(?)", new Object[]{id});
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
        };
        String transferOutcome;
        if (hub == null) {
            mark.run();
            transferOutcome = "none";
        } else {
            transferOutcome = hub.commitDelete(mark, id);
        }
        return new JSObject()
                .put("entryId", id)
                .put("mediaId", entry.optLong("mediaId"))
                .put("fromDirectoryId", entry.opt("assignedDirectoryId"))
                .put("wasDeferred", !entry.isNull("deferredAtMs"))
                .put("transferOutcome", transferOutcome);
    }

    void undoDelete(String entryId, String transferOutcome) throws IOException {
        recover();
        JSObject deleted = store.one(Ledger.PHOTO + "WHERE entry_id=? AND deleted_at_ms IS NOT NULL", entryId);
        String dirId = nullable(deleted, "assignedDirectoryId");
        if (dirId != null) store.directory(dirId);
        long id = deleted.optLong("entryId");
        String outcome = transferOutcome == null ? "none" : transferOutcome;
        Runnable restore = () -> {
            SQLiteDatabase db = store.db();
            db.beginTransaction();
            try {
                db.execSQL("UPDATE photos SET deleted_at_ms=NULL WHERE entry_id=? AND deleted_at_ms IS NOT NULL",
                        new Object[]{id});
                if (!"none".equals(outcome)) {
                    db.execSQL("INSERT OR IGNORE INTO location_changes VALUES(?)", new Object[]{id});
                }
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
        };
        if (hub == null) restore.run();
        else hub.commitRestoreDelete(restore, id, outcome);
    }

    private String createPrivateCopy(Uri source, String displayName) throws IOException {
        if (!copiesDir.exists() && !copiesDir.mkdirs()) throw new IOException("无法创建副本目录");
        String ext = "";
        if (displayName != null) {
            int dot = displayName.lastIndexOf('.');
            if (dot > 0 && displayName.length() - dot <= 10) {
                String rawExt = displayName.substring(dot);
                if (rawExt.matches("\\.[A-Za-z0-9]+")) ext = rawExt.toLowerCase(Locale.ROOT);
            }
        }
        String base = "copy_" + UUID.randomUUID();
        File tmp = new File(copiesDir, "." + base + ".part");
        File dest = new File(copiesDir, base + ext);
        try {
            try (InputStream in = openInput(source);
                 OutputStream out = new FileOutputStream(tmp)) {
                if (in == null) throw new IOException("无法打开图片");
                byte[] buffer = new byte[65536];
                long written = 0;
                for (int n; (n = in.read(buffer)) != -1;) {
                    out.write(buffer, 0, n);
                    written += n;
                }
                if (written <= 0) throw new IOException("图片为空");
                out.flush();
            }
            if (!tmp.renameTo(dest)) throw new IOException("无法保存独立副本");
            return Uri.fromFile(dest).toString();
        } catch (IOException | RuntimeException error) {
            tmp.delete();
            dest.delete();
            throw error;
        }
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

    private InputStream openInput(Uri source) throws IOException {
        if ("file".equals(source.getScheme())) {
            String path = source.getPath();
            if (path == null) throw new IOException("无法打开图片");
            return new FileInputStream(new File(path));
        }
        return resolver.openInputStream(source);
    }

    private String mimeType(Uri source, String displayName) {
        if (!"file".equals(source.getScheme())) {
            String type = resolver.getType(source);
            if (type != null && !type.isEmpty()) return type;
        }
        String lower = displayName == null ? "" : displayName.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".gif")) return "image/gif";
        return "image/jpeg";
    }

    private boolean visible(Uri source) throws IOException {
        if ("file".equals(source.getScheme())) {
            String path = source.getPath();
            File file = path == null ? null : new File(path);
            return file != null && file.isFile() && file.length() > 0L;
        }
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
        JSObject receipt = new JSObject().put("entryId", photo.optLong("entryId"))
                .put("mediaId", photo.optLong("mediaId"))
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
        String id = photo.optString("entryId");
        ContentValues values = new ContentValues();
        values.put(Media.RELATIVE_PATH, path);
        values.put(Media.DISPLAY_NAME, filename(path, photo.optString("displayName"), id));
        values.put(Media.MIME_TYPE, mimeType(source, photo.optString("displayName")));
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
            try (InputStream in = openInput(source);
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
