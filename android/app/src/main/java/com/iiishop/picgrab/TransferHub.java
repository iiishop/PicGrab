package com.iiishop.picgrab;

import android.content.ContentResolver;
import android.content.Context;
import android.net.Uri;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.IOException;
import java.io.InputStream;
import org.json.JSONObject;

/**
 * Process-wide singleton coordinator for the persistent offline transfer queue so
 * ShaftWatcherPlugin (archive/undo) and ComputerPlugin (sync/progress/retry) share one engine.
 */
final class TransferHub {
    private static volatile TransferHub instance;

    private final ContentResolver resolver;
    private final TransferStore store;
    private final TransferEngine engine;
    private volatile Runnable onQueueChanged;

    private TransferHub(Context appContext) {
        resolver = appContext.getContentResolver();
        store = new TransferStore(appContext);
        engine = new TransferEngine(store);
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

    TransferEngine.Job enqueue(long mediaId, String relativeDir, String fileName,
            String storedUri, String sourceUri) {
        TransferEngine.Job job = engine.enqueue(
                mediaId, relativeDir, fileName, storedUri, sourceUri, System.currentTimeMillis());
        notifyChanged();
        return job;
    }

    boolean cancelForUndo(long mediaId) {
        boolean cancelled = engine.cancelForUndo(mediaId);
        if (cancelled) notifyChanged();
        return cancelled;
    }

    int recoverOnBoot() {
        return engine.recoverOnBoot(System.currentTimeMillis());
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
        return engine.flush(System.currentTimeMillis(), this::openLocalContent, target, listener);
    }

    private InputStream openLocalContent(String storedUri, String sourceUri) throws IOException {
        if (storedUri != null && !storedUri.isEmpty()) {
            try {
                InputStream in = resolver.openInputStream(Uri.parse(storedUri));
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
                    .put("mediaId", j.mediaId)
                    .put("relativeDir", j.relativeDir)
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
