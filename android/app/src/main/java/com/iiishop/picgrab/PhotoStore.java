package com.iiishop.picgrab;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.database.sqlite.SQLiteStatement;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.provider.MediaStore.Images.Media;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.json.JSONObject;

final class PhotoStore extends SQLiteOpenHelper {
    private static final Set<String> CORE_COLUMNS = new HashSet<>(Arrays.asList(
            Media._ID, Media.OWNER_PACKAGE_NAME, Media.RELATIVE_PATH, Media.DISPLAY_NAME,
            Media.IS_PENDING, Media.SIZE, Media.DATE_ADDED, Media.DATE_MODIFIED,
            Media.DATE_TAKEN, Media.BUCKET_DISPLAY_NAME, Media.MIME_TYPE,
            Media.WIDTH, Media.HEIGHT, Media.ORIENTATION, Media.DATA, "volume_name", "title"));
    private final Context appContext;
    private final ContentResolver resolver;

    // Session-only visibility. Never delete a ledger row or exclusion because a
    // volume, private space or selected-photo grant stopped exposing its ID.
    private Set<Long> unavailable = Collections.emptySet();

    PhotoStore(Context context) {
        super(context, new java.io.File(context.getNoBackupFilesDir(), "picgrab.db").getPath(), null, 4);
        appContext = context.getApplicationContext();
        resolver = context.getContentResolver();
    }

    @Override public void onConfigure(SQLiteDatabase db) { db.setForeignKeyConstraintsEnabled(true); }
    @Override public void onCreate(SQLiteDatabase db) {
        for (String sql : Ledger.SCHEMA) db.execSQL(sql);
        onUpgrade(db, 1, 4);
    }
    @Override public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        if (oldVersion < 1 || oldVersion > 3 || newVersion != 4) throw new IllegalStateException("数据库版本不兼容");
        if (oldVersion == 1) for (String sql : Ledger.DIRECTORY_V2) db.execSQL(sql);
        if (oldVersion <= 2) for (String sql : Ledger.DIRECTORY_V3) db.execSQL(sql);
        for (String sql : Ledger.ENTRY_V4) db.execSQL(sql);
    }

    @Override public void onOpen(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE IF NOT EXISTS archive_paths(entry_id INTEGER PRIMARY KEY REFERENCES photos(entry_id))");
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

    JSArray inbox(String theme) {
        JSArray result = new JSArray();
        try (Cursor rows = db().rawQuery(Ledger.INBOX, new String[]{theme})) {
            while (rows.moveToNext()) {
                if (!unavailable.contains(rows.getLong(0))) result.put(row(rows));
            }
        }
        return result;
    }

    Set<Long> unavailableIds() { return unavailable; }

    // The discovery watermark says nothing about removals or restores.
    // Query the collection (which excludes trash), independently of path/date.
    private Set<Long> missingFromGallery() {
        Map<String,List<Long>> sources = new HashMap<>();
        Set<Long> missing = new HashSet<>();
        try (Cursor rows = db().rawQuery(
                "SELECT entry_id,media_id,stored_uri FROM photos WHERE assigned_directory_id IS NULL AND deleted_at_ms IS NULL",
                null)) {
            while (rows.moveToNext()) {
                long entryId = rows.getLong(0);
                String stored = rows.isNull(2) ? null : rows.getString(2);
                if (stored != null && stored.startsWith("file://")) {
                    String path = Uri.parse(stored).getPath();
                    java.io.File file = path == null ? null : new java.io.File(path);
                    if (file == null || !file.isFile() || file.length() <= 0L) missing.add(entryId);
                    continue;
                }
                missing.add(entryId);
                String galleryId = stored == null ? rows.getString(1) : Uri.parse(stored).getLastPathSegment();
                sources.computeIfAbsent(galleryId, k -> new ArrayList<>()).add(entryId);
            }
        }
        List<String> ids = new ArrayList<>(sources.keySet());
        for (int start = 0; start < ids.size(); start += 400) {
            List<String> batch = ids.subList(start, Math.min(start + 400, ids.size()));
            String placeholders = String.join(",", Collections.nCopies(batch.size(), "?"));
            try (Cursor rows = resolver.query(Media.EXTERNAL_CONTENT_URI, new String[]{Media._ID},
                    Media._ID + " IN (" + placeholders + ")", batch.toArray(new String[0]), null)) {
                if (rows == null) throw new IllegalStateException("图库不可用");
                while (rows.moveToNext()) {
                    List<Long> matched = sources.get(rows.getString(0));
                    if (matched != null) missing.removeAll(matched);
                }
            }
        }
        return Collections.unmodifiableSet(missing);
    }

    JSObject config() {
        return one("SELECT initial_time_ms AS initialTimeMs,last_scan_end_ms AS lastScanEndMs," +
                "active_theme_id AS activeThemeId FROM app_config");
    }

    JSArray themes() {
        return list(Ledger.THEMES + "ORDER BY t.created_at_ms DESC,t.id DESC");
    }

    JSArray directories() {
        return list(Ledger.DIRECTORIES + "ORDER BY t.sort_count DESC,t.created_at_ms,t.id");
    }

    JSObject directory(String id) {
        return one(Ledger.DIRECTORIES + "WHERE t.id=?", id);
    }

    JSObject createDirectory(String parent, String name) {
        JSObject created = create(parent, name);
        return parent == null ? directory(created.optString("id"))
                : one(Ledger.DIRECTORIES + "WHERE t.subfolder_id=?", created.optString("id"));
    }

    JSObject directoryPhotos(String directory, boolean includeDeferred) {
        JSArray photos = new JSArray();
        int deferred = 0;
        if (directory != null) {
            directory(directory);
            photos = list(Ledger.PHOTO + "WHERE assigned_directory_id=? AND deleted_at_ms IS NULL" + Ledger.ORDER, directory);
        }
        String query = directory == null ? Ledger.ROOT + Ledger.ORDER
                : "SELECT d.entry_id,d.deferred_at_ms AS deferredAtMs FROM root_deferrals d " +
                  "JOIN photos p ON p.entry_id=d.entry_id WHERE p.assigned_directory_id IS NULL AND p.deleted_at_ms IS NULL";
        try (Cursor rows = db().rawQuery(query, null)) {
            int column = rows.getColumnIndexOrThrow("deferredAtMs");
            while (rows.moveToNext()) {
                if (unavailable.contains(rows.getLong(0))) continue;
                if (!rows.isNull(column)) {
                    deferred++;
                    if (!includeDeferred) continue;
                }
                if (directory == null) photos.put(row(rows));
            }
        }
        return new JSObject().put("photos", photos).put("deferredCount", deferred);
    }

    JSObject state(boolean watching) {
        JSObject root = directoryPhotos(null, false);
        JSArray directories = directories();
        return config().put("watching", watching).put("themes", directories).put("directories", directories)
                .put("photos", root.optJSONArray("photos")).put("deferredCount", root.optInt("deferredCount"));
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
        if (parent == null) return one(Ledger.THEMES + "WHERE t.id=?", Long.toString(id));
        return one("SELECT id,name,created_at_ms AS createdAtMs,theme_id AS themeId FROM subfolders WHERE id=?",
                Long.toString(id));
    }

    String relativePath(String subfolderId) {
        return one(Ledger.PATH, subfolderId).optString("relativePath");
    }

    int importDirectories(org.json.JSONArray paths) {
        if (paths == null) throw new IllegalArgumentException("缺少目录列表");
        SQLiteDatabase db = db();
        db.beginTransaction();
        try {
            Map<String, String> ids = new HashMap<>();
            try (Cursor rows = db.rawQuery("SELECT name_key,id FROM themes", null)) {
                while (rows.moveToNext()) ids.put(rows.getString(0), rows.getString(1));
            }
            int before = ids.size();
            for (int i = 0; i < paths.length(); i++) {
                Object path = paths.opt(i);
                if (!(path instanceof String)) throw new IllegalArgumentException("目录格式无效");
                String parent = null, key = "";
                for (String part : Ledger.segments((String) path)) {
                    key += (parent == null ? "" : "/") + part.toLowerCase(Locale.ROOT);
                    if (!ids.containsKey(key)) {
                        create(parent, part);
                        ids.put(key, one("SELECT id FROM themes WHERE name_key=?", key).optString("id"));
                    }
                    parent = ids.get(key);
                }
            }
            db.setTransactionSuccessful();
            return ids.size() - before;
        } finally {
            db.endTransaction();
        }
    }

    int apply(Scan window, List<JSObject> events) {
        int added = 0;
        Set<Long> next = unavailable;
        SQLiteDatabase db = db();
        db.beginTransaction();
        try {
            if (window.scan && window.from <= window.to) added = discover(window, events);
            if (window.scan) next = missingFromGallery();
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
        unavailable = next;
        if (events != null) events.removeIf(photo -> unavailable.contains(photo.optLong("entryId")));
        return added;
    }

    long registerDiscovered(long mediaId, String uri, String displayName, long width, long height,
            long addedAtMs, long discoveredAtMs) {
        SQLiteDatabase db = db();
        try (SQLiteStatement media = db.compileStatement(Ledger.DISCOVER_MEDIA);
             SQLiteStatement entry = db.compileStatement(Ledger.INSERT_ENTRY)) {
            media.bindLong(1, mediaId);
            media.bindString(2, uri);
            media.bindString(3, displayName);
            media.bindLong(4, width);
            media.bindLong(5, height);
            media.bindLong(6, addedAtMs);
            media.bindLong(7, discoveredAtMs);
            if (media.executeInsert() == -1) return -1;
            entry.bindLong(1, mediaId);
            entry.bindString(2, uri);
            entry.bindString(3, displayName);
            entry.bindLong(4, width);
            entry.bindLong(5, height);
            entry.bindLong(6, addedAtMs);
            entry.bindLong(7, discoveredAtMs);
            return entry.executeInsert();
        }
    }

    private int discover(Scan window, List<JSObject> events) {
        int count = 0;
        String[] columns = { Media._ID, Media.OWNER_PACKAGE_NAME, Media.RELATIVE_PATH, Media.DISPLAY_NAME,
                Media.IS_PENDING, Media.SIZE, Media.WIDTH, Media.HEIGHT, Media.ORIENTATION,
                Media.DATE_ADDED, Media.DATE_MODIFIED };
        // Owner predicates can hide Shaft on Android 14+. Verify the projection instead.
        String where = ShaftSession.pathWhere(Media.RELATIVE_PATH) + " AND (" + Media.DATE_ADDED + " BETWEEN ? AND ? OR " +
                Media.DATE_ADDED + "=0 OR " + Media.DATE_ADDED + " IS NULL)";
        String[] baseArgs = ShaftSession.PATH_WHERE_ARGS;
        String[] args = Arrays.copyOf(baseArgs, baseArgs.length + 2);
        args[baseArgs.length] = Long.toString(window.from / 1000);
        args[baseArgs.length + 1] = Long.toString(window.to / 1000);
        ShaftSession session = new ShaftSession();
        session.finishBaseline();
        try (Cursor c = resolver.query(Media.EXTERNAL_CONTENT_URI, columns, where, args, null);
             SQLiteStatement insertMedia = db().compileStatement(Ledger.DISCOVER_MEDIA);
             SQLiteStatement insertEntry = db().compileStatement(Ledger.INSERT_ENTRY)) {
            if (c == null) throw new IllegalStateException("图库不可用");
            while (c.moveToNext()) {
                long added = Scan.added(c.getLong(9), c.getLong(10));
                long id = c.getLong(0);
                if (!window.includes(added) || !session.accept(id, c.getString(1),
                        c.getString(2), c.getString(3), c.getInt(4) != 0, c.getLong(5))) continue;
                boolean rotated = c.getInt(8) % 180 != 0;
                String uri = ContentUris.withAppendedId(Media.EXTERNAL_CONTENT_URI, id).toString();
                String name = c.getString(3);
                long width = c.getLong(rotated ? 7 : 6);
                long height = c.getLong(rotated ? 6 : 7);
                long now = System.currentTimeMillis();
                insertMedia.bindLong(1, id);
                insertMedia.bindString(2, uri);
                insertMedia.bindString(3, name);
                insertMedia.bindLong(4, width);
                insertMedia.bindLong(5, height);
                insertMedia.bindLong(6, added);
                insertMedia.bindLong(7, now);
                if (insertMedia.executeInsert() == -1) continue;
                insertEntry.bindLong(1, id);
                insertEntry.bindString(2, uri);
                insertEntry.bindString(3, name);
                insertEntry.bindLong(4, width);
                insertEntry.bindLong(5, height);
                insertEntry.bindLong(6, added);
                insertEntry.bindLong(7, now);
                long entryId = insertEntry.executeInsert();
                count++;
                if (events != null) events.add(one(Ledger.PHOTO + "WHERE entry_id=?", Long.toString(entryId)));
            }
        }
        return count;
    }

    JSObject diagnose(int sdkInt, boolean hasFullAccess, boolean hasPartialAccess) {
        long now = System.currentTimeMillis();
        long recentCutoff = now - 10L * 60L * 1000L;
        JSObject config = config();
        boolean hasInitial = !config.isNull("initialTimeMs");
        long initialTimeMs = hasInitial ? config.optLong("initialTimeMs") : 0L;
        long ledgerCount = one("SELECT COUNT(*) AS total FROM photos WHERE deleted_at_ms IS NULL").optLong("total", 0L);

        JSObject report = new JSObject();
        report.put("checkedAtMs", now);
        report.put("sdkInt", sdkInt);
        report.put("hasFullAccess", hasFullAccess);
        report.put("hasPartialAccess", hasPartialAccess);
        report.put("initialTimeMs", hasInitial ? initialTimeMs : JSONObject.NULL);
        report.put("lastScanEndMs", config.isNull("lastScanEndMs") ? JSONObject.NULL : config.optLong("lastScanEndMs"));
        report.put("ledgerCount", ledgerCount);
        report.put("expectedPath", ShaftSession.EXPECTED_PATH_LABEL);
        report.put("expectedOwner", ShaftSession.EXPECTED_OWNER_LABEL);

        int totalVisible = 0;
        int recent10mCount = 0;
        int inWindowCount = 0;
        int pathMatchedCount = 0;
        int ownerMatchedCount = 0;
        int nameMatchedCount = 0;
        int readyMatchedCount = 0;
        int anyPathExactCount = 0;
        int anyPathShaftLikeCount = 0;
        int anyOwnerExactCount = 0;
        int anyOwnerNullCount = 0;
        int anyNameMatchedCount = 0;
        JSArray samples = new JSArray();
        List<Long> sampleIds = new ArrayList<>();
        Map<String, GroupAcc> shaftGroups = new HashMap<>();
        String queryError = null;

        String[] columns = { Media._ID, Media.OWNER_PACKAGE_NAME, Media.RELATIVE_PATH, Media.DISPLAY_NAME,
                Media.IS_PENDING, Media.SIZE, Media.DATE_ADDED, Media.DATE_MODIFIED,
                Media.BUCKET_DISPLAY_NAME, Media.MIME_TYPE, Media.WIDTH, Media.HEIGHT, Media.DATE_TAKEN };
        try (Cursor c = resolver.query(Media.EXTERNAL_CONTENT_URI, columns, null, null, Media._ID + " DESC")) {
            if (c == null) {
                queryError = "图库查询返回空游标";
            } else {
                while (c.moveToNext()) {
                    totalVisible++;
                    long mediaId = c.getLong(0);
                    String owner = c.getString(1);
                    String path = c.getString(2);
                    String name = c.getString(3);
                    boolean pending = c.getInt(4) != 0;
                    long size = c.getLong(5);
                    long dateAddedSec = c.getLong(6);
                    long dateModifiedSec = c.getLong(7);
                    String bucket = c.getString(8);
                    String mimeType = c.getString(9);
                    int width = c.getInt(10);
                    int height = c.getInt(11);
                    long dateTakenMs = c.getLong(12);
                    long addedMs = Scan.added(dateAddedSec, dateModifiedSec);

                    boolean inWindow = hasInitial && addedMs >= initialTimeMs && addedMs <= now;
                    boolean pathMatched = ShaftSession.matchesPath(path);
                    boolean ownerMatched = ShaftSession.matchesOwner(owner);
                    boolean nameMatched = ShaftSession.matchesName(path, name);
                    boolean ready = ShaftSession.matchesReady(pending, size);

                    if (addedMs >= recentCutoff && addedMs <= now) recent10mCount++;
                    if (pathMatched) anyPathExactCount++;
                    if (ShaftSession.looksLikeShaftPath(path)) {
                        anyPathShaftLikeCount++;
                        String safePath = ShaftSession.sanitizePath(path);
                        String safeOwner = owner == null || owner.isEmpty() ? "(null)" : owner;
                        String key = safePath + "|" + safeOwner;
                        GroupAcc acc = shaftGroups.get(key);
                        if (acc == null) {
                            acc = new GroupAcc(safePath, safeOwner, addedMs, ShaftSession.nameShape(name));
                            shaftGroups.put(key, acc);
                        }
                        acc.count++;
                        if (addedMs > acc.latestAddedAtMs) {
                            acc.latestAddedAtMs = addedMs;
                            acc.sampleShape = ShaftSession.nameShape(name);
                        }
                    }
                    if (ownerMatched) anyOwnerExactCount++;
                    if (owner == null || owner.isEmpty()) anyOwnerNullCount++;
                    if (nameMatched) anyNameMatchedCount++;

                    if (inWindow) {
                        inWindowCount++;
                        if (pathMatched) {
                            pathMatchedCount++;
                            if (ownerMatched) {
                                ownerMatchedCount++;
                                if (nameMatched) {
                                    nameMatchedCount++;
                                    if (ready) readyMatchedCount++;
                                }
                            }
                        }
                    }

                    if (samples.length() < 5) {
                        Uri uri = ContentUris.withAppendedId(Media.EXTERNAL_CONTENT_URI, mediaId);
                        JSObject sample = new JSObject();
                        sample.put("mediaId", mediaId);
                        sample.put("uri", uri.toString());
                        sample.put("path", ShaftSession.sanitizePath(path));
                        sample.put("bucket", bucket == null || bucket.isEmpty() ? "(空)" : ShaftSession.sanitizeText(bucket));
                        sample.put("owner", owner == null || owner.isEmpty() ? "(null)" : owner);
                        sample.put("nameShape", ShaftSession.nameShape(name));
                        sample.put("mimeType", mimeType == null ? "(空)" : mimeType);
                        sample.put("width", width);
                        sample.put("height", height);
                        sample.put("addedAtMs", addedMs);
                        sample.put("dateAddedSec", dateAddedSec);
                        sample.put("dateModifiedSec", dateModifiedSec);
                        sample.put("dateTakenMs", dateTakenMs);
                        sample.put("inWindow", inWindow);
                        sample.put("pathMatched", pathMatched);
                        sample.put("ownerMatched", ownerMatched);
                        sample.put("nameMatched", nameMatched);
                        sample.put("ready", ready);
                        sample.put("pending", pending);
                        sample.put("sizeBytes", size);
                        samples.put(sample);
                        sampleIds.add(mediaId);
                    }
                }
            }
        } catch (RuntimeException failure) {
            queryError = failure.getClass().getSimpleName() + (failure.getMessage() == null ? "" : ": " + failure.getMessage());
        }

        // Enrich the top 5 rows with all MediaStore columns (including OEM fields) and EXIF.
        for (int idx = 0; idx < sampleIds.size(); idx++) {
            try {
                JSObject sample = (JSObject) samples.get(idx);
                enrichSample(sampleIds.get(idx), sample, true);
            } catch (Exception ignored) {
            }
        }

        List<GroupAcc> groups = new ArrayList<>(shaftGroups.values());
        Collections.sort(groups, (a, b) -> Long.compare(b.latestAddedAtMs, a.latestAddedAtMs));
        JSArray shaftGroupList = new JSArray();
        for (int i = 0; i < Math.min(10, groups.size()); i++) {
            GroupAcc g = groups.get(i);
            shaftGroupList.put(new JSObject()
                    .put("path", g.path)
                    .put("owner", g.owner)
                    .put("count", g.count)
                    .put("latestAddedAtMs", g.latestAddedAtMs)
                    .put("sampleShape", g.sampleShape));
        }

        JSArray volumes = new JSArray();
        if (Build.VERSION.SDK_INT >= 29) {
            try {
                for (String vol : MediaStore.getExternalVolumeNames(appContext)) {
                    int volCount = -1;
                    try (Cursor vc = resolver.query(Media.getContentUri(vol), new String[]{Media._ID}, null, null, null)) {
                        if (vc != null) volCount = vc.getCount();
                    } catch (RuntimeException ignored) {
                    }
                    volumes.put(new JSObject().put("name", vol).put("imageCount", volCount));
                }
            } catch (RuntimeException ignored) {
            }
        }

        report.put("queryError", queryError == null ? JSONObject.NULL : queryError);
        report.put("totalVisible", totalVisible);
        report.put("recent10mCount", recent10mCount);
        report.put("inWindowCount", inWindowCount);
        report.put("pathMatchedCount", pathMatchedCount);
        report.put("ownerMatchedCount", ownerMatchedCount);
        report.put("nameMatchedCount", nameMatchedCount);
        report.put("readyMatchedCount", readyMatchedCount);
        report.put("anyPathExactCount", anyPathExactCount);
        report.put("anyPathShaftLikeCount", anyPathShaftLikeCount);
        report.put("anyOwnerExactCount", anyOwnerExactCount);
        report.put("anyOwnerNullCount", anyOwnerNullCount);
        report.put("anyNameMatchedCount", anyNameMatchedCount);
        report.put("volumes", volumes);
        report.put("shaftPathGroups", shaftGroupList);
        report.put("samples", samples);
        return report;
    }

    private void enrichSample(long mediaId, JSObject sample, boolean inspectExif) {
        Uri uri = ContentUris.withAppendedId(Media.EXTERNAL_CONTENT_URI, mediaId);
        JSObject extras = new JSObject();
        try (Cursor c = resolver.query(uri, null, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                String[] names = c.getColumnNames();
                for (int i = 0; i < names.length; i++) {
                    String col = names[i];
                    if (c.isNull(i)) continue;
                    if (Media.DATA.equals(col)) {
                        sample.put("dataPath", ShaftSession.sanitizeDataPath(c.getString(i)));
                        continue;
                    }
                    if ("volume_name".equals(col)) {
                        sample.put("volume", c.getString(i));
                        continue;
                    }
                    if (CORE_COLUMNS.contains(col)) continue;
                    int type = c.getType(i);
                    if (type == Cursor.FIELD_TYPE_INTEGER) {
                        long v = c.getLong(i);
                        if (v != 0) extras.put(col, v);
                    } else if (type == Cursor.FIELD_TYPE_FLOAT) {
                        double v = c.getDouble(i);
                        if (v != 0.0) extras.put(col, v);
                    } else if (type == Cursor.FIELD_TYPE_STRING) {
                        String raw = c.getString(i);
                        if (raw != null && !raw.isEmpty()) {
                            String safe = ShaftSession.sanitizeText(raw);
                            if (safe.length() > 80) safe = safe.substring(0, 80) + "…";
                            extras.put(col, safe);
                        }
                    }
                }
            }
        } catch (RuntimeException ignored) {
        }
        sample.put("extraColumns", extras);
        if (!inspectExif) return;
        JSObject exif = new JSObject();
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in != null) {
                ExifInterface ei = new ExifInterface(in);
                String[] tags = {
                        ExifInterface.TAG_MAKE, ExifInterface.TAG_MODEL, ExifInterface.TAG_SOFTWARE,
                        ExifInterface.TAG_DATETIME, ExifInterface.TAG_DATETIME_ORIGINAL,
                        ExifInterface.TAG_USER_COMMENT, ExifInterface.TAG_IMAGE_DESCRIPTION,
                        ExifInterface.TAG_ARTIST, ExifInterface.TAG_ORIENTATION
                };
                for (String tag : tags) {
                    String v = ei.getAttribute(tag);
                    if (v != null && !v.trim().isEmpty()) {
                        String safe = ShaftSession.sanitizeText(v.trim());
                        if (safe.length() > 80) safe = safe.substring(0, 80) + "…";
                        exif.put(tag, safe);
                    }
                }
            }
        } catch (Exception e) {
            exif.put("error", e.getClass().getSimpleName());
        }
        sample.put("exif", exif);
    }

    private static final class GroupAcc {
        final String path;
        final String owner;
        int count;
        long latestAddedAtMs;
        String sampleShape;

        GroupAcc(String path, String owner, long latestAddedAtMs, String sampleShape) {
            this.path = path;
            this.owner = owner;
            this.latestAddedAtMs = latestAddedAtMs;
            this.sampleShape = sampleShape;
        }
    }
}
