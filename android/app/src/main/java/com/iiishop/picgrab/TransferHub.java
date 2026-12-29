package com.iiishop.picgrab;

import android.content.ContentResolver;
import android.content.Context;
import android.net.Uri;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import org.json.JSONObject;

/**
 * Process-wide singleton coordinator for the persistent offline transfer queue so
 * ShaftWatcherPlugin (archive/undo) and ComputerPlugin (sync/progress/retry) share one engine.
 */
final class TransferHub implements AutoCloseable {
    private static volatile TransferHub instance;

    private final ContentResolver resolver;
    private final TransferStore store;
    private final PhotoStore photos;
    private final TransferEngine engine;
    private volatile Runnable onQueueChanged;

    TransferHub(Context appContext) {
        resolver = appContext.getContentResolver();
        photos = new PhotoStore(appContext);
        store = new TransferStore(appContext);
        engine = new TransferEngine(store);
    }

    @Override public void close() {
        photos.close();
        store.close();
    }

    static TransferHub get(Context context) {
        TransferHub current = instance;
        if (current != null) return current;
        synchronized (TransferHub.class) {
            if (instance == null) {
                instance = new TransferHub(context.getApplicationContext());
            }
            return instance;
        }
    }

    void setOnQueueChanged(Runnable callback) {
        onQueueChanged = callback;
    }

    private void notifyChanged() {
        Runnable cb = onQueueChanged;
        if (cb != null) cb.run();
    }

    // Commit the outbox with the photo. Serialize delivery with job claims, never with network I/O.
    void commitLocation(Runnable commit) {
        commitIfChanged(() -> { commit.run(); return true; });
    }

    void commitIfChanged(java.util.function.BooleanSupplier commit) {
        synchronized (engine) {
            if (!commit.getAsBoolean()) return;
            try {
                reconcile();
            } catch (RuntimeException pending) {
                // The photo is already committed. Keep the outbox and block stale uploads.
                android.util.Log.w("PicGrab", "手机位置待同步 " + pending.getClass().getSimpleName());
                return;
            }
        }
        try {
            notifyChanged();
        } catch (RuntimeException failure) {
            android.util.Log.w("PicGrab", "传输状态通知失败 " + failure.getClass().getSimpleName());
        }
    }

    String commitDelete(Runnable commit, long entryId) {
        String outcome;
        synchronized (engine) {
            commit.run();
            try {
                outcome = engine.markDeleted(entryId, System.currentTimeMillis());
                photos.db().delete("location_changes", "entry_id=?", new String[]{Long.toString(entryId)});
                reconcile();
            } catch (RuntimeException pending) {
                android.util.Log.w("PicGrab", "删除状态待同步 " + pending.getClass().getSimpleName());
                return "none";
            }
        }
        try {
            notifyChanged();
        } catch (RuntimeException failure) {
            android.util.Log.w("PicGrab", "传输状态通知失败 " + failure.getClass().getSimpleName());
        }
        return outcome;
    }

    void commitRestoreDelete(Runnable commit, long entryId, String transferOutcome) {
        synchronized (engine) {
            commit.run();
            try {
                if (!"none".equals(transferOutcome)) {
                    try (android.database.Cursor rows = photos.db().rawQuery(
                            "SELECT p.entry_id,p.media_id,t.name,p.display_name,p.stored_uri,p.uri " +
                            "FROM photos p LEFT JOIN themes t ON t.id=p.assigned_directory_id " +
                            "WHERE p.entry_id=? AND p.deleted_at_ms IS NULL",
                            new String[]{Long.toString(entryId)})) {
                        if (rows.moveToFirst()) {
                            long now = System.currentTimeMillis();
                            engine.restoreDeleted(
                                    rows.getLong(0),
                                    rows.getLong(1),
                                    rows.isNull(2) ? null : rows.getString(2),
                                    rows.getString(3),
                                    rows.isNull(4) ? null : rows.getString(4),
                                    rows.getString(5),
                                    "target_changed".equals(transferOutcome),
                                    now);
                        }
                    }
                    photos.db().delete("location_changes", "entry_id=?", new String[]{Long.toString(entryId)});
                }
                reconcile();
            } catch (RuntimeException pending) {
                android.util.Log.w("PicGrab", "恢复状态待同步 " + pending.getClass().getSimpleName());
                return;
            }
        }
        try {
            notifyChanged();
        } catch (RuntimeException failure) {
            android.util.Log.w("PicGrab", "传输状态通知失败 " + failure.getClass().getSimpleName());
        }
    }

    void reconcile() {
        synchronized (engine) {
            engine.pendingLocations(true);
            // Do not delete under a live cursor: a large folder can span cursor
            // windows, and removing earlier rows shifts the next window's offset.
            while (true) {
                long last = -1;
                try (android.database.Cursor rows = photos.db().rawQuery(
                        "SELECT p.entry_id,p.media_id,t.name,p.display_name,p.stored_uri,p.uri,p.deleted_at_ms " +
                        "FROM location_changes c JOIN photos p ON p.entry_id=c.entry_id " +
                        "LEFT JOIN themes t ON t.id=p.assigned_directory_id ORDER BY c.entry_id LIMIT 128", null)) {
                    while (rows.moveToNext()) {
                        last = rows.getLong(0);
                        long mediaId = rows.getLong(1);
                        long now = System.currentTimeMillis();
                        if (!rows.isNull(6)) engine.markDeleted(last, now);
                        else if (rows.isNull(2)) engine.updatePhoneLocation(last, null, rows.getString(4), now);
                        else engine.enqueue(last, mediaId, rows.getString(2), rows.getString(3), rows.getString(4), rows.getString(5), now);
                    }
                }
                if (last == -1) break;
                photos.db().delete("location_changes", "entry_id<=?", new String[]{Long.toString(last)});
            }
            engine.pendingLocations(false);
        }
    }

    int recoverOnBoot() {
        synchronized (engine) {
            reconcile();
            return engine.recoverOnBoot(System.currentTimeMillis());
        }
    }

    int pauseWaitingForTargetChange() {
        int count = engine.pauseWaitingForTargetChange(System.currentTimeMillis());
        if (count > 0) notifyChanged();
        return count;
    }

    boolean hasEligibleWaiting() {
        return engine.hasEligibleWaiting(System.currentTimeMillis());
    }

    int retryFailed() {
        int count = engine.retryFailed(System.currentTimeMillis());
        if (count > 0) notifyChanged();
        return count;
    }

    TransferEngine.Snapshot snapshot(int itemLimit) {
        return engine.snapshot(itemLimit);
    }

    TransferEngine.FlushResult flush(TransferTarget target, TransferEngine.Listener listener) {
        reconcile();
        return engine.flush(System.currentTimeMillis(), this::openLocalContent, target, listener);
    }

    private InputStream openLocalContent(String storedUri, String sourceUri) throws IOException {
        if (storedUri != null && !storedUri.isEmpty()) {
            try {
                Uri parsed = Uri.parse(storedUri);
                if ("file".equals(parsed.getScheme()) && parsed.getPath() != null) {
                    return new FileInputStream(new File(parsed.getPath()));
                }
                InputStream in = resolver.openInputStream(parsed);
                if (in != null) return in;
            } catch (IOException | SecurityException ignored) {
            }
        }
        if (sourceUri != null && !sourceUri.isEmpty()) {
            InputStream in = resolver.openInputStream(Uri.parse(sourceUri));
            if (in != null) return in;
        }
        throw new IOException("无法打开本地图片");
    }

    static JSObject toJson(TransferEngine.Snapshot snap) {
        JSArray items = new JSArray();
        for (TransferEngine.Job j : snap.items) {
            items.put(new JSObject()
                    .put("jobId", j.jobId)
                    .put("entryId", j.entryId)
                    .put("mediaId", j.mediaId)
                    .put("relativeDir", j.relativeDir)
                    .put("phoneRelativeDir", j.phoneRelativeDir == null ? JSONObject.NULL : j.phoneRelativeDir)
                    .put("entryDeleted", j.entryDeleted)
                    .put("fileName", j.fileName)
                    .put("state", j.state)
                    .put("attempts", j.attempts)
                    .put("remotePath", j.remotePath == null ? JSONObject.NULL : j.remotePath)
                    .put("lastError", j.lastError == null ? JSONObject.NULL : j.lastError)
                    .put("lastErrorCode", j.lastErrorCode == null ? JSONObject.NULL : j.lastErrorCode)
                    .put("updatedAtMs", j.updatedAtMs));
        }
        return new JSObject()
                .put("waiting", snap.waiting)
                .put("sending", snap.sending)
                .put("saved", snap.saved)
                .put("failed", snap.failed)
                .put("nextEligibleAtMs", snap.nextEligibleAtMs == null ? JSONObject.NULL : snap.nextEligibleAtMs)
                .put("items", items);
    }
}
