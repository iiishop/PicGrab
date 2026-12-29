package com.iiishop.picgrab;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.pm.PackageManager;
import android.database.ContentObserver;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore.Images.Media;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(name = "ShaftWatcher", permissions = {
    @Permission(alias = "legacy", strings = { Manifest.permission.READ_EXTERNAL_STORAGE }),
    @Permission(alias = "images", strings = { Manifest.permission.READ_MEDIA_IMAGES,
            Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED }),
    @Permission(alias = "photos", strings = { Manifest.permission.READ_MEDIA_IMAGES })
})
public class ShaftWatcherPlugin extends Plugin {
    private static final Uri IMAGES = Media.EXTERNAL_CONTENT_URI;
    private static final String[] COLUMNS = { Media._ID, Media.OWNER_PACKAGE_NAME,
            Media.RELATIVE_PATH, Media.DISPLAY_NAME, Media.IS_PENDING, Media.SIZE,
            Media.WIDTH, Media.HEIGHT, Media.ORIENTATION };

    // Session mutations and queries run on Capacitor's serial plugin thread.
    private ContentObserver observer;
    private ShaftSession session;
    private PhotoStore store;
    private Archives archives;
    private TransferHub transfers;

    @Override public void load() {
        store = new PhotoStore(getContext());
        transfers = TransferHub.get(getContext());
        archives = new Archives(getContext(), store, transfers);
    }

    private boolean hasAccess() {
        String permission = Build.VERSION.SDK_INT >= 33
                ? Manifest.permission.READ_MEDIA_IMAGES : Manifest.permission.READ_EXTERNAL_STORAGE;
        return getContext().checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void start(PluginCall call) {
        int sdk = Build.VERSION.SDK_INT;
        if (sdk < 29) {
            call.reject("监听需要 Android 10 或更高版本");
        } else if (hasAccess()) {
            if ("start".equals(call.getMethodName())) begin(call);
            else open(call);
        } else {
            requestPermissionForAlias(sdk >= 34 ? "images" : sdk == 33 ? "photos" : "legacy",
                    call, "afterPermission");
        }
    }

    @PermissionCallback
    private void afterPermission(PluginCall call) {
        if (!hasAccess()) {
            call.reject("请在系统设置中允许访问所有照片，才能识别新保存的图片", "PERMISSION");
            return;
        }
        bridge.execute(() -> start(call));
    }

    private void begin(PluginCall call) {
        if (observer != null) {
            call.resolve();
            return;
        }
        session = new ShaftSession();
        try {
            observe();
            scan();
            session.finishBaseline();
            call.resolve();
        } catch (RuntimeException failure) {
            close();
            call.reject("无法读取图库，请检查照片权限后重试");
        }
    }

    private ContentResolver resolver() {
        return getContext().getContentResolver();
    }

    private void scan() {
        // Android 14+ can restrict owner predicates to our own rows. Check the projected owner in Java.
        String where = ShaftSession.pathWhere(Media.RELATIVE_PATH);
        String[] args = ShaftSession.PATH_WHERE_ARGS;
        try (Cursor rows = resolver().query(IMAGES, COLUMNS, where, args, null)) {
            if (rows == null) throw new IllegalStateException("MediaStore unavailable");
            while (rows.moveToNext()) {
                long id = rows.getLong(0);
                if (session.accept(id, rows.getString(1), rows.getString(2), rows.getString(3),
                        rows.getInt(4) != 0, rows.getLong(5))) {
                    JSObject event = new JSObject();
                    event.put("uri", ContentUris.withAppendedId(IMAGES, id).toString());
                    boolean rotated = rows.getInt(8) % 180 != 0;
                    event.put("width", rows.getInt(rotated ? 7 : 6));
                    event.put("height", rows.getInt(rotated ? 6 : 7));
                    notifyListeners("shaftSaved", event);
                }
            }
        }
    }

    private void refresh() {
        if (observer == null) return;
        try {
            if (!hasAccess()) throw new SecurityException();
            if (session == null) {
                JSObject config = store.config();
                Scan window = Scan.event(config.optLong("initialTimeMs"), config.optLong("lastScanEndMs"),
                        System.currentTimeMillis());
                java.util.List<JSObject> events = new java.util.ArrayList<>();
                java.util.Set<Long> previous = store.unavailableIds();
                store.apply(window, events);
                if (!hasAccess()) throw new SecurityException();
                if (!previous.equals(store.unavailableIds())) notifyListeners("inboxChanged", new JSObject());
                for (JSObject photo : events) notifyListeners("shaftSaved", photo);
                return;
            }
            scan();
        } catch (RuntimeException failure) {
            close();
            notifyListeners("watchFailed", new JSObject());
        }
    }

    @Override protected void handleOnResume() {
        bridge.execute(this::refresh);
    }

    @Override protected void handleOnDestroy() {
        bridge.execute(() -> { close(); store.close(); });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        close();
        call.resolve();
    }

    // Register before querying so changes during the transaction are queued.
    private void observe() {
        Handler worker = new Handler(Looper.myLooper());
        observer = new ContentObserver(worker) {
            private boolean scheduled;

            @Override public void onChange(boolean selfChange) {
                if (observer != this || scheduled) return;
                // Insert, close and publish can all notify for one copy. Scan the complete
                // event window once, without extending the deadline on a busy gallery.
                scheduled = true;
                worker.postDelayed(() -> {
                    scheduled = false;
                    if (observer == this) refresh();
                }, 80);
            }
        };
        resolver().registerContentObserver(IMAGES, true, observer);
    }

    private void close() {
        if (observer != null) resolver().unregisterContentObserver(observer);
        observer = null;
        session = null;
    }

    private interface Action {
        JSObject run() throws java.io.IOException;
    }

    private void run(PluginCall call, Action action) {
        android.os.Trace.beginSection("PicGrab." + call.getMethodName());
        try {
            JSObject data = action.run();
            if (data == null) call.resolve();
            else call.resolve(data);
        } catch (Exception failure) {
            JSObject error = error(failure);
            call.reject(error.optString("message"), error.optString("code"));
        } finally {
            android.os.Trace.endSection();
        }
    }

    private static JSObject error(Exception failure) {
        JSObject error = new JSObject();
        if (failure instanceof android.database.sqlite.SQLiteConstraintException)
            return error.put("code", "CONSTRAINT").put("message", "目录重名或关联记录不存在");
        if (failure instanceof IllegalArgumentException)
            return error.put("code", "INVALID").put("message", failure.getMessage());
        if (failure instanceof SecurityException)
            return error.put("code", "PERMISSION").put("message", "请允许访问所有照片");
        return error.put("code", "STORAGE").put("message", "图库或存储操作失败，请检查权限和可用空间后重试");
    }

    private static long number(PluginCall call, String key) {
        Object value = call.getData().opt(key);
        if (!(value instanceof Number) || ((Number) value).doubleValue() != ((Number) value).longValue())
            throw new IllegalArgumentException("参数无效");
        return ((Number) value).longValue();
    }

    private static String id(PluginCall call, String key) {
        long value = number(call, key);
        if (value <= 0) throw new IllegalArgumentException("编号无效");
        return Long.toString(value);
    }

    private static String entryId(PluginCall call) {
        return call.getData().has("entryId") ? id(call, "entryId") : id(call, "mediaId");
    }

    private void open(PluginCall call) {
        run(call, () -> {
            JSObject config = store.config();
            boolean first = config.isNull("initialTimeMs");
            if (!first && "initialize".equals(call.getMethodName()))
                throw new IllegalArgumentException("已经初始化");
            archives.recover();
            transfers.recoverOnBoot();
            close();
            try {
                observe();
                long now = System.currentTimeMillis();
                Scan window = first ? Scan.initialize(number(call, "initialTimeMs"), now)
                        : Scan.boot(config.optLong("initialTimeMs"), config.optLong("lastScanEndMs"), now);
                store.apply(window, null);
                return store.state(true);
            } catch (RuntimeException error) {
                close();
                throw error;
            }
        });
    }

    @PluginMethod public void bootstrap(PluginCall call) {
        try {
            if (store.config().isNull("initialTimeMs")) call.resolve(store.state(false));
            else start(call);
        } catch (RuntimeException e) {
            call.reject("无法读取配置", "STORAGE");
        }
    }

    @PluginMethod public void initialize(PluginCall call) { start(call); }

    @PluginMethod public void updateInitialTime(PluginCall call) {
        run(call, () -> {
            JSObject config = store.config();
            if (config.isNull("initialTimeMs")) throw new IllegalArgumentException("请先设置初始时间");
            Scan window = Scan.change(config.optLong("initialTimeMs"), config.optLong("lastScanEndMs"),
                    number(call, "newInitialTimeMs"));
            if (window.scan && !hasAccess()) throw new SecurityException();
            int added = store.apply(window, null);
            return new JSObject().put("scanned", window.scan).put("addedCount", added);
        });
    }

    private static String directoryId(PluginCall call, String key) {
        if (!call.getData().has(key)) throw new IllegalArgumentException("缺少目录参数");
        return call.getData().isNull(key) ? null : id(call, key);
    }

    @PluginMethod public void listDirectories(PluginCall call) {
        run(call, () -> new JSObject().put("directories", store.directories()));
    }

    @PluginMethod public void moveDirectory(PluginCall call) {
        run(call, () -> archives.moveDirectory(id(call, "sourceId"), directoryId(call, "parentId"),
                call.getString("action"), call.getString("token")));
    }

    @PluginMethod public void createDirectory(PluginCall call) {
        run(call, () -> store.createDirectory(directoryId(call, "parentId"), call.getString("name")));
    }

    @PluginMethod public void listDirectoryPhotos(PluginCall call) {
        run(call, () -> store.directoryPhotos(directoryId(call, "directoryId"), call.getBoolean("includeDeferred", false)));
    }

    @PluginMethod public void sortPhotos(PluginCall call) {
        run(call, () -> {
            org.json.JSONArray ids = call.getData().optJSONArray("entryIds");
            if (ids == null || ids.length() == 0 || ids.length() > 16)
                throw new IllegalArgumentException("归档数量无效");
            String target = id(call, "targetDirectoryId");
            String via = call.getData().isNull("viaDirectoryId") ? null : id(call, "viaDirectoryId");
            java.util.Set<Long> entries = new java.util.LinkedHashSet<>();
            for (int i = 0; i < ids.length(); i++) {
                Object value = ids.opt(i);
                if (!(value instanceof Number n) || n.longValue() <= 0 || n.doubleValue() != n.longValue()
                        || !entries.add(n.longValue())) throw new IllegalArgumentException("图片编号无效");
            }
            org.json.JSONArray results = new org.json.JSONArray();
            for (long entry : entries) {
                JSObject row = new JSObject().put("entryId", entry);
                try {
                    if (!hasAccess()) throw new SecurityException();
                    row.put("move", archives.sort(Long.toString(entry), target, via));
                } catch (Exception failure) {
                    row.put("error", error(failure));
                }
                results.put(row);
            }
            return new JSObject().put("results", results);
        });
    }

    @PluginMethod public void sortPhoto(PluginCall call) {
        run(call, () -> {
            if (!hasAccess()) throw new SecurityException();
            return archives.sort(entryId(call), id(call, "targetDirectoryId"),
                    call.getData().isNull("viaDirectoryId") ? null : id(call, "viaDirectoryId"));
        });
    }

    @PluginMethod public void returnPhotoToParent(PluginCall call) {
        run(call, () -> {
            if (!hasAccess()) throw new SecurityException();
            return archives.back(entryId(call));
        });
    }

    @PluginMethod public void deferPhoto(PluginCall call) {
        run(call, () -> {
            if (!hasAccess()) throw new SecurityException();
            archives.defer(entryId(call), true);
            return null;
        });
    }

    @PluginMethod public void restoreDeferredPhoto(PluginCall call) {
        run(call, () -> {
            archives.defer(entryId(call), false);
            return null;
        });
    }

    @PluginMethod public void undoMove(PluginCall call) {
        run(call, () -> {
            if (!hasAccess()) throw new SecurityException();
            archives.undoMove(entryId(call), directoryId(call, "expectedDirectoryId"),
                    directoryId(call, "restoreDirectoryId"), call.getBoolean("restoreDeferred", false),
                    call.getData().isNull("decrementDirectoryId") ? null : id(call, "decrementDirectoryId"),
                    call.getData().isNull("viaDirectoryId") ? null : id(call, "viaDirectoryId"));
            return null;
        });
    }

    @PluginMethod public void duplicatePhotoToRoot(PluginCall call) {
        run(call, () -> {
            if (!hasAccess()) throw new SecurityException();
            return archives.duplicateToRoot(entryId(call));
        });
    }

    @PluginMethod public void undoDuplicatePhoto(PluginCall call) {
        run(call, () -> {
            archives.undoDuplicate(entryId(call));
            return null;
        });
    }

    @PluginMethod public void deletePhotoEntry(PluginCall call) {
        run(call, () -> {
            if (!hasAccess()) throw new SecurityException();
            return archives.softDelete(entryId(call));
        });
    }

    @PluginMethod public void undoDeletePhoto(PluginCall call) {
        run(call, () -> {
            if (!hasAccess()) throw new SecurityException();
            archives.undoDelete(entryId(call), call.getString("transferOutcome", "none"));
            return null;
        });
    }

    @PluginMethod public void listThemes(PluginCall call) {
        run(call, () -> new JSObject().put("themes", store.themes()));
    }

    @PluginMethod public void importDirectories(PluginCall call) {
        run(call, () -> new JSObject().put("addedCount", store.importDirectories(call.getArray("paths"))));
    }

    @PluginMethod public void createTheme(PluginCall call) {
        run(call, () -> store.create(null, call.getString("name")));
    }

    @PluginMethod public void setActiveTheme(PluginCall call) {
        run(call, () -> {
            store.db().execSQL("UPDATE app_config SET active_theme_id=?", new Object[]{id(call, "themeId")});
            return null;
        });
    }

    @PluginMethod public void listSubfolders(PluginCall call) {
        run(call, () -> new JSObject().put("subfolders", store.list(Ledger.FOLDERS, id(call, "themeId"))));
    }

    @PluginMethod public void createSubfolder(PluginCall call) {
        run(call, () -> store.create(id(call, "themeId"), call.getString("name")));
    }

    @PluginMethod public void listInboxPhotos(PluginCall call) {
        run(call, () -> new JSObject().put("photos", store.inbox(
                call.getData().isNull("themeId") ? "0" : id(call, "themeId"))));
    }

    @PluginMethod public void listSubfolderPhotos(PluginCall call) {
        run(call, () -> new JSObject().put("photos", store.list(Ledger.ARCHIVED, id(call, "subfolderId"))));
    }

    @PluginMethod public void excludePhoto(PluginCall call) {
        run(call, () -> {
            store.db().execSQL(Ledger.EXCLUDE, new Object[]{id(call, "mediaId"), id(call, "themeId"),
                    System.currentTimeMillis()});
            return null;
        });
    }

    @PluginMethod public void undoExcludePhoto(PluginCall call) {
        run(call, () -> {
            store.db().execSQL(Ledger.UNEXCLUDE, new Object[]{id(call, "mediaId"), id(call, "themeId")});
            return null;
        });
    }

    @PluginMethod public void archivePhoto(PluginCall call) {
        run(call, () -> {
            if (!hasAccess()) throw new SecurityException();
            String entry = entryId(call);
            String subfolderId = id(call, "subfolderId");
            archives.archive(entry, subfolderId);
            return null;
        });
    }

    @PluginMethod public void undoArchivePhoto(PluginCall call) {
        run(call, () -> {
            if (!hasAccess()) throw new SecurityException();
            String entry = entryId(call);
            archives.undo(entry);
            refresh();
            return null;
        });
    }

    @PluginMethod public void diagnoseScan(PluginCall call) {
        run(call, () -> {
            int sdk = Build.VERSION.SDK_INT;
            boolean partial = sdk >= 34 && getContext().checkSelfPermission(
                    Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) == PackageManager.PERMISSION_GRANTED;
            return store.diagnose(sdk, hasAccess(), partial);
        });
    }
}
