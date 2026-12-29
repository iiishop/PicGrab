package com.iiishop.picgrab;

import java.io.IOException;
import java.io.InputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

/**
 * Persistent offline transfer queue engine.
 * Enforces 3-second undo cancellation, crash recovery, verified-only completion,
 * offline retention without false failures, and zero historical uploads.
 */
final class TransferEngine {
    static final class Job {
        final String jobId;
        final long entryId;
        final long mediaId;
        final String relativeDir;
        final String phoneRelativeDir;
        final boolean entryDeleted;
        final String fileName;
        final String storedUri;
        final String sourceUri;
        final String sha256;
        final long sizeBytes;
        final String state;
        final long eligibleAtMs;
        final long createdAtMs;
        final long updatedAtMs;
        final int attempts;
        final String remotePath;
        final String lastError;
        final String lastErrorCode;

        Job(String jobId, long entryId, long mediaId, String relativeDir, String fileName,
                String storedUri, String sourceUri, String sha256, long sizeBytes,
                String state, long eligibleAtMs, long createdAtMs, long updatedAtMs,
                int attempts, String remotePath, String lastError, String lastErrorCode,
                String phoneRelativeDir, boolean entryDeleted) {
            this.jobId = jobId;
            this.entryId = entryId;
            this.mediaId = mediaId;
            this.relativeDir = relativeDir;
            this.phoneRelativeDir = phoneRelativeDir;
            this.entryDeleted = entryDeleted;
            this.fileName = fileName;
            this.storedUri = storedUri;
            this.sourceUri = sourceUri;
            this.sha256 = sha256;
            this.sizeBytes = sizeBytes;
            this.state = state;
            this.eligibleAtMs = eligibleAtMs;
            this.createdAtMs = createdAtMs;
            this.updatedAtMs = updatedAtMs;
            this.attempts = attempts;
            this.remotePath = remotePath;
            this.lastError = lastError;
            this.lastErrorCode = lastErrorCode;
        }
    }

    static final class Snapshot {
        final int waiting;
        final int sending;
        final int saved;
        final int failed;
        final Long nextEligibleAtMs;
        final List<Job> items;

        Snapshot(int waiting, int sending, int saved, int failed, Long nextEligibleAtMs, List<Job> items) {
            this.waiting = waiting;
            this.sending = sending;
            this.saved = saved;
            this.failed = failed;
            this.nextEligibleAtMs = nextEligibleAtMs;
            this.items = items;
        }
    }

    static final class FlushResult {
        final int attempted;
        final int saved;
        final int failed;
        final boolean offline;
        final String message;

        FlushResult(int attempted, int saved, int failed, boolean offline, String message) {
            this.attempted = attempted;
            this.saved = saved;
            this.failed = failed;
            this.offline = offline;
            this.message = message;
        }
    }

    interface Store {
        Job findByEntryId(long entryId);
        void upsertJob(Job job);
        int deleteWaitingByEntryId(long entryId);
        void reconcileLocations();
        int recoverSending(long nowMs);
        List<Job> listEligibleWaiting(long nowMs);
        void updateHashAndSize(String jobId, String sha256, long sizeBytes, long nowMs);
        void markSending(String jobId, long nowMs);
        void markSaved(String jobId, String remotePath, long nowMs);
        void markWaitingOffline(String jobId, String errorMessage, String errorCode, long nowMs);
        void markFailed(String jobId, String errorMessage, String errorCode, long nowMs);
        int pauseWaitingForTargetChange(long nowMs);
        int retryFailed(long nowMs);
        Snapshot snapshot(int itemLimit);
    }

    @FunctionalInterface
    interface Listener {
        void onChanged(Snapshot snapshot);
    }

    private boolean flushing;
    // A photo commit succeeded but its queue write may need replay before any new claim.
    private boolean pendingLocations;

    synchronized void pendingLocations(boolean pending) {
        pendingLocations = pending;
    }

    private final Store store;
    private final long undoHoldMs;

    TransferEngine(Store store) {
        this(store, TransferLedger.DEFAULT_UNDO_HOLD_MS);
    }

    TransferEngine(Store store, long undoHoldMs) {
        this.store = store;
        this.undoHoldMs = Math.max(0L, undoHoldMs);
    }

    synchronized Job enqueue(long entryId, long mediaId, String relativeDir, String fileName,
            String storedUri, String sourceUri, long nowMs) {
        String normalizedDir = TransferLedger.normalizeRelativeDir(relativeDir);
        String normalizedName = TransferLedger.normalizeFileName(fileName, mediaId);
        if (sourceUri == null || sourceUri.trim().isEmpty()) {
            throw new IllegalArgumentException("缺少本地图片来源");
        }
        Job existing = store.findByEntryId(entryId);
        if (existing != null) return updatePhoneLocation(entryId, normalizedDir, storedUri, nowMs);
        Job job = new Job(UUID.randomUUID().toString(), entryId, mediaId, normalizedDir, normalizedName,
                storedUri, sourceUri, null, 0, TransferLedger.STATE_WAITING, nowMs + undoHoldMs,
                nowMs, nowMs, 0, null, null, null, normalizedDir, false);
        store.upsertJob(job);
        return job;
    }

    synchronized Job enqueue(long entryId, String relativeDir, String fileName,
            String storedUri, String sourceUri, long nowMs) {
        return enqueue(entryId, entryId, relativeDir, fileName, storedUri, sourceUri, nowMs);
    }

    synchronized Job updatePhoneLocation(long entryId, String dir, String uri, long nowMs) {
        Job j = store.findByEntryId(entryId);
        if (j == null) return null;
        String phone = dir == null || dir.isEmpty() ? "" : TransferLedger.normalizeRelativeDir(dir);
        boolean saved = TransferLedger.STATE_SAVED.equals(j.state);
        boolean sending = TransferLedger.STATE_SENDING.equals(j.state);
        boolean paused = "TARGET_CHANGED".equals(j.lastErrorCode);
        if (!saved && !sending && phone.isEmpty()) {
            store.deleteWaitingByEntryId(entryId);
            return null;
        }
        // A receipt and an active stream both describe the original destination.
        Job next = saved || sending
                ? new Job(j.jobId, entryId, j.mediaId, j.relativeDir, j.fileName, saved ? j.storedUri : uri,
                    j.sourceUri, j.sha256, j.sizeBytes, j.state, saved ? j.eligibleAtMs : nowMs + undoHoldMs,
                    j.createdAtMs, nowMs, j.attempts, j.remotePath, j.lastError, j.lastErrorCode, phone, false)
                : new Job(j.jobId, entryId, j.mediaId, phone, j.fileName, uri, j.sourceUri, null, 0,
                    paused ? j.state : TransferLedger.STATE_WAITING, nowMs + undoHoldMs, j.createdAtMs,
                    nowMs, j.attempts, null, paused ? j.lastError : null, paused ? j.lastErrorCode : null, phone, false);
        store.upsertJob(next);
        return next;
    }

    synchronized String markDeleted(long entryId, long nowMs) {
        Job j = store.findByEntryId(entryId);
        if (j == null) return "none";
        if (TransferLedger.STATE_SAVED.equals(j.state) || TransferLedger.STATE_SENDING.equals(j.state)) {
            Job next = new Job(j.jobId, entryId, j.mediaId, j.relativeDir, j.fileName, j.storedUri,
                    j.sourceUri, j.sha256, j.sizeBytes, j.state, j.eligibleAtMs, j.createdAtMs, nowMs,
                    j.attempts, j.remotePath, j.lastError, j.lastErrorCode, "", true);
            store.upsertJob(next);
            return TransferLedger.STATE_SAVED.equals(j.state) ? "saved" : "sending";
        }
        boolean targetChanged = "TARGET_CHANGED".equals(j.lastErrorCode);
        store.deleteWaitingByEntryId(entryId);
        return targetChanged ? "target_changed" : "cancelled";
    }

    synchronized Job restoreDeleted(long entryId, long mediaId, String dir, String fileName,
            String storedUri, String sourceUri, boolean targetChanged, long nowMs) {
        String phone = dir == null || dir.isEmpty() ? "" : TransferLedger.normalizeRelativeDir(dir);
        Job existing = store.findByEntryId(entryId);
        if (existing != null) {
            Job next = new Job(existing.jobId, entryId, existing.mediaId, existing.relativeDir, existing.fileName,
                    existing.storedUri, existing.sourceUri, existing.sha256, existing.sizeBytes, existing.state,
                    existing.eligibleAtMs, existing.createdAtMs, nowMs, existing.attempts, existing.remotePath,
                    existing.lastError, existing.lastErrorCode, phone, false);
            store.upsertJob(next);
            return next;
        }
        if (phone.isEmpty()) return null;
        String normalizedName = TransferLedger.normalizeFileName(fileName, mediaId);
        Job job = targetChanged
                ? new Job(UUID.randomUUID().toString(), entryId, mediaId, phone, normalizedName,
                    storedUri, sourceUri, null, 0, TransferLedger.STATE_FAILED, nowMs + undoHoldMs,
                    nowMs, nowMs, 0, null, "电脑目标已更换，请确认后手动重试", "TARGET_CHANGED", phone, false)
                : new Job(UUID.randomUUID().toString(), entryId, mediaId, phone, normalizedName,
                    storedUri, sourceUri, null, 0, TransferLedger.STATE_WAITING, nowMs + undoHoldMs,
                    nowMs, nowMs, 0, null, null, null, phone, false);
        store.upsertJob(job);
        return job;
    }

    synchronized boolean cancelForUndo(long entryId) {
        return store.deleteWaitingByEntryId(entryId) > 0;
    }

    synchronized int recoverOnBoot(long nowMs) {
        if (flushing) return 0;
        int count = store.recoverSending(nowMs);
        store.reconcileLocations();
        return count;
    }

    synchronized int retryFailed(long nowMs) {
        return store.retryFailed(nowMs);
    }

    synchronized int pauseWaitingForTargetChange(long nowMs) {
        return store.pauseWaitingForTargetChange(nowMs);
    }

    synchronized boolean hasEligibleWaiting(long nowMs) {
        return !store.listEligibleWaiting(nowMs).isEmpty();
    }

    synchronized Snapshot snapshot(int itemLimit) {
        return store.snapshot(itemLimit);
    }

    FlushResult flush(long nowMs, TransferTarget.ContentOpener opener, TransferTarget target, Listener listener) {
        List<Job> due;
        synchronized (this) {
            if (pendingLocations) throw new IllegalStateException("手机位置待同步");
            if (flushing) return new FlushResult(0, 0, 0, false, "");
            recoverOnBoot(nowMs);
            due = store.listEligibleWaiting(nowMs);
            flushing = true;
        }
        try {
            return send(due, nowMs, opener, target, listener);
        } finally {
            synchronized (this) {
                flushing = false;
            }
        }
    }

    private boolean current(Job job, long nowMs) {
        if (pendingLocations) return false;
        Job live = store.findByEntryId(job.entryId);
        return live != null && !live.entryDeleted && live.jobId.equals(job.jobId)
                && TransferLedger.STATE_WAITING.equals(live.state)
                && live.eligibleAtMs <= nowMs && live.relativeDir.equals(job.relativeDir)
                && java.util.Objects.equals(live.storedUri, job.storedUri);
    }

    private FlushResult send(List<Job> due, long nowMs, TransferTarget.ContentOpener opener,
            TransferTarget target, Listener listener) {
        int attempted = 0;
        int saved = 0;
        int failed = 0;
        for (Job job : due) {
            synchronized (this) { if (!current(job, nowMs)) continue; }
            attempted++;
            String sha256 = job.sha256;
            long sizeBytes = job.sizeBytes;
            if (sha256 == null || sha256.isEmpty() || sizeBytes <= 0L) {
                try {
                    DigestInfo digest = computeDigest(opener, job.storedUri, job.sourceUri);
                    sha256 = digest.sha256;
                    sizeBytes = digest.sizeBytes;
                    synchronized (this) {
                        if (!current(job, nowMs)) continue;
                        store.updateHashAndSize(job.jobId, sha256, sizeBytes, nowMs);
                    }
                } catch (IOException error) {
                    synchronized (this) {
                        if (!current(job, nowMs)) continue;
                        failed++;
                        store.markFailed(job.jobId, "本地图片不可读，请检查照片权限和文件",
                                TransferTarget.FailureKind.SOURCE_MISSING.name(), nowMs);
                    }
                    notifyListener(listener);
                    continue;
                }
            }

            // Pin the source before exposing sending. A concurrent move can then unlink the old copy.
            InputStream stream;
            synchronized (this) {
                if (!current(job, nowMs)) continue;
                try {
                    stream = openLocal(opener, job.storedUri, job.sourceUri);
                } catch (IOException error) {
                    failed++;
                    store.markFailed(job.jobId, "本地图片不可读", TransferTarget.FailureKind.SOURCE_MISSING.name(), nowMs);
                    notifyListener(listener);
                    continue;
                }
                try {
                    store.markSending(job.jobId, nowMs);
                } catch (RuntimeException failure) {
                    try { stream.close(); } catch (IOException close) { failure.addSuppressed(close); }
                    throw failure;
                }
            }
            boolean confirmed = false;
            try (InputStream content = stream) {
                notifyListener(listener);
                TransferTarget.WriteReceipt receipt = target.writeVerified(
                        job.jobId, job.relativeDir, job.fileName, sha256, sizeBytes, content);
                if (receipt == null || !receipt.verified || receipt.remotePath == null
                        || receipt.remotePath.trim().isEmpty()) {
                    throw new TransferTarget.TransferException(
                            TransferTarget.FailureKind.VERIFY_FAILED, "电脑端未确认文件已完整写入，请重试");
                }
                confirmed = true;
                saved++;
                synchronized (this) {
                    store.markSaved(job.jobId, receipt.remotePath, nowMs);
                }
                notifyListener(listener);
            } catch (TransferTarget.TransferException failure) {
                String msg = failure.userMessage != null && !failure.userMessage.isEmpty()
                        ? failure.userMessage : "传输失败，请重试";
                if (failure.kind == TransferTarget.FailureKind.OFFLINE) {
                    synchronized (this) {
                        store.markWaitingOffline(job.jobId, msg, failure.kind.name(), nowMs);
                        store.reconcileLocations();
                    }
                    notifyListener(listener);
                    return new FlushResult(attempted, saved, failed, true, msg);
                }
                failed++;
                synchronized (this) {
                    store.markFailed(job.jobId, msg, failure.kind.name(), nowMs);
                    store.reconcileLocations();
                }
                notifyListener(listener);
                if (failure.kind == TransferTarget.FailureKind.AUTH_FAILED
                        || failure.kind == TransferTarget.FailureKind.INVALID_TARGET) {
                    return new FlushResult(attempted, saved, failed, false, msg);
                }
            } catch (IOException error) {
                if (confirmed) continue;
                failed++;
                String msg = error.getMessage() != null && !error.getMessage().isEmpty()
                        ? error.getMessage() : "读取或传输图片失败，请重试";
                synchronized (this) {
                    store.markFailed(job.jobId, msg, TransferTarget.FailureKind.IO_ERROR.name(), nowMs);
                    store.reconcileLocations();
                }
                notifyListener(listener);
            }
        }
        return new FlushResult(attempted, saved, failed, false, "");
    }

    private void notifyListener(Listener listener) {
        if (listener == null) return;
        Snapshot snap;
        synchronized (this) {
            snap = store.snapshot(50);
        }
        listener.onChanged(snap);
    }

    private static final class DigestInfo {
        final String sha256;
        final long sizeBytes;
        DigestInfo(String sha256, long sizeBytes) {
            this.sha256 = sha256;
            this.sizeBytes = sizeBytes;
        }
    }

    private static InputStream openLocal(TransferTarget.ContentOpener opener,
            String storedUri, String sourceUri) throws IOException {
        try {
            InputStream in = opener.open(storedUri, sourceUri);
            if (in != null) return in;
        } catch (IOException | SecurityException error) {
            throw new TransferTarget.TransferException(TransferTarget.FailureKind.SOURCE_MISSING,
                    "本地图片不可读，请检查照片权限和文件", error);
        }
        throw new TransferTarget.TransferException(TransferTarget.FailureKind.SOURCE_MISSING,
                "本地图片不可读，请检查照片权限和文件");
    }

    private static DigestInfo computeDigest(TransferTarget.ContentOpener opener,
            String storedUri, String sourceUri) throws IOException {
        MessageDigest md;
        try {
            md = MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
        long total = 0L;
        byte[] buffer = new byte[65536];
        try (InputStream in = openLocal(opener, storedUri, sourceUri)) {
            for (int n; (n = in.read(buffer)) != -1;) {
                md.update(buffer, 0, n);
                total += n;
            }
        }
        if (total <= 0L) throw new IOException("本地图片为空");
        byte[] digest = md.digest();
        StringBuilder hex = new StringBuilder(digest.length * 2);
        for (byte b : digest) hex.append(String.format(Locale.ROOT, "%02x", b));
        return new DigestInfo(hex.toString(), total);
    }
}
