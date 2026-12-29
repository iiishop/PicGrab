package com.iiishop.picgrab;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import java.io.File;
import java.util.ArrayList;
import java.util.List;

/** Android SQLite persistence backing TransferEngine in a dedicated no-backup database. */
final class TransferStore extends SQLiteOpenHelper implements TransferEngine.Store {
    TransferStore(Context context) {
        super(context, new File(context.getNoBackupFilesDir(), "transfer_queue.db").getPath(), null, 3);
    }

    @Override public void onCreate(SQLiteDatabase db) {
        for (String sql : TransferLedger.SCHEMA) db.execSQL(sql);
    }

    @Override public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        if (oldVersion < 1 || oldVersion > 2 || newVersion != 3)
            throw new IllegalStateException("传输队列版本不兼容");
        if (oldVersion == 1) db.execSQL(TransferLedger.ADD_PHONE);
        for (String sql : TransferLedger.UPGRADE_V3) db.execSQL(sql);
    }

    private static TransferEngine.Job readJob(Cursor c) {
        return new TransferEngine.Job(
                c.getString(0),
                c.getLong(1),
                c.getLong(2),
                c.getString(3),
                c.getString(4),
                c.isNull(5) ? null : c.getString(5),
                c.getString(6),
                c.isNull(7) ? null : c.getString(7),
                c.getLong(8),
                c.getString(9),
                c.getLong(10),
                c.getLong(11),
                c.getLong(12),
                c.getInt(13),
                c.isNull(14) ? null : c.getString(14),
                c.isNull(15) ? null : c.getString(15),
                c.isNull(16) ? null : c.getString(16),
                c.isNull(17) ? null : c.getString(17),
                c.getInt(18) != 0);
    }

    private static final String COLUMNS =
            "job_id,entry_id,media_id,relative_dir,file_name,stored_uri,source_uri,sha256,size_bytes," +
            "state,eligible_at_ms,created_at_ms,updated_at_ms,attempts,remote_path,last_error,last_error_code," +
            "phone_relative_dir,entry_deleted";

    @Override public TransferEngine.Job findByEntryId(long entryId) {
        try (Cursor c = getReadableDatabase().rawQuery(
                "SELECT " + COLUMNS + " FROM transfer_jobs WHERE entry_id=?",
                new String[]{Long.toString(entryId)})) {
            return c.moveToFirst() ? readJob(c) : null;
        }
    }

    @Override public void upsertJob(TransferEngine.Job j) {
        ContentValues v = new ContentValues();
        v.put("job_id", j.jobId);
        v.put("entry_id", j.entryId);
        v.put("media_id", j.mediaId);
        v.put("relative_dir", j.relativeDir);
        v.put("phone_relative_dir", j.phoneRelativeDir);
        v.put("entry_deleted", j.entryDeleted ? 1 : 0);
        v.put("file_name", j.fileName);
        if (j.storedUri != null) v.put("stored_uri", j.storedUri); else v.putNull("stored_uri");
        v.put("source_uri", j.sourceUri);
        if (j.sha256 != null) v.put("sha256", j.sha256); else v.putNull("sha256");
        v.put("size_bytes", j.sizeBytes);
        v.put("state", j.state);
        v.put("eligible_at_ms", j.eligibleAtMs);
        v.put("created_at_ms", j.createdAtMs);
        v.put("updated_at_ms", j.updatedAtMs);
        v.put("attempts", j.attempts);
        if (j.remotePath != null) v.put("remote_path", j.remotePath); else v.putNull("remote_path");
        if (j.lastError != null) v.put("last_error", j.lastError); else v.putNull("last_error");
        if (j.lastErrorCode != null) v.put("last_error_code", j.lastErrorCode); else v.putNull("last_error_code");
        if (getWritableDatabase().insertWithOnConflict("transfer_jobs", null, v, SQLiteDatabase.CONFLICT_REPLACE) < 0)
            throw new IllegalStateException("传输任务未保存");
    }

    @Override public int deleteWaitingByEntryId(long entryId) {
        return getWritableDatabase().delete(
                "transfer_jobs", "entry_id=? AND state IN ('waiting','failed')", new String[]{Long.toString(entryId)});
    }

    @Override public void reconcileLocations() {
        getWritableDatabase().execSQL(TransferLedger.DROP_RETURNED);
        getWritableDatabase().execSQL(TransferLedger.RETARGET);
    }

    @Override public int recoverSending(long nowMs) {
        ContentValues v = new ContentValues();
        v.put("state", TransferLedger.STATE_WAITING);
        v.put("updated_at_ms", nowMs);
        return getWritableDatabase().update("transfer_jobs", v, "state='sending'", null);
    }

    @Override public List<TransferEngine.Job> listEligibleWaiting(long nowMs) {
        List<TransferEngine.Job> out = new ArrayList<>();
        try (Cursor c = getReadableDatabase().rawQuery(
                "SELECT " + COLUMNS + " FROM transfer_jobs WHERE state='waiting' AND entry_deleted=0 AND eligible_at_ms<=? " +
                "ORDER BY created_at_ms ASC, entry_id ASC",
                new String[]{Long.toString(nowMs)})) {
            while (c.moveToNext()) out.add(readJob(c));
        }
        return out;
    }

    @Override public void updateHashAndSize(String jobId, String sha256, long sizeBytes, long nowMs) {
        ContentValues v = new ContentValues();
        v.put("sha256", sha256);
        v.put("size_bytes", sizeBytes);
        v.put("updated_at_ms", nowMs);
        getWritableDatabase().update("transfer_jobs", v, "job_id=?", new String[]{jobId});
    }

    @Override public void markSending(String jobId, long nowMs) {
        getWritableDatabase().execSQL(
                "UPDATE transfer_jobs SET state='sending',attempts=attempts+1,updated_at_ms=? WHERE job_id=?",
                new Object[]{nowMs, jobId});
    }

    @Override public void markSaved(String jobId, String remotePath, long nowMs) {
        ContentValues v = new ContentValues();
        v.put("state", TransferLedger.STATE_SAVED);
        v.put("remote_path", remotePath);
        v.putNull("last_error");
        v.putNull("last_error_code");
        v.put("updated_at_ms", nowMs);
        getWritableDatabase().update("transfer_jobs", v, "job_id=?", new String[]{jobId});
    }

    @Override public void markWaitingOffline(String jobId, String errorMessage, String errorCode, long nowMs) {
        ContentValues v = new ContentValues();
        v.put("state", TransferLedger.STATE_WAITING);
        v.put("last_error", errorMessage);
        v.put("last_error_code", errorCode);
        v.put("updated_at_ms", nowMs);
        getWritableDatabase().update("transfer_jobs", v, "job_id=?", new String[]{jobId});
    }

    @Override public void markFailed(String jobId, String errorMessage, String errorCode, long nowMs) {
        ContentValues v = new ContentValues();
        v.put("state", TransferLedger.STATE_FAILED);
        v.put("last_error", errorMessage);
        v.put("last_error_code", errorCode);
        v.put("updated_at_ms", nowMs);
        getWritableDatabase().update("transfer_jobs", v, "job_id=?", new String[]{jobId});
    }

    @Override public int retryFailed(long nowMs) {
        ContentValues v = new ContentValues();
        v.put("state", TransferLedger.STATE_WAITING);
        v.put("eligible_at_ms", nowMs);
        v.putNull("last_error");
        v.putNull("last_error_code");
        v.put("updated_at_ms", nowMs);
        return getWritableDatabase().update("transfer_jobs", v, "state='failed'", null);
    }

    @Override public int pauseWaitingForTargetChange(long nowMs) {
        ContentValues v = new ContentValues();
        v.put("state", TransferLedger.STATE_FAILED);
        v.put("last_error", "电脑目标已更换，请确认后手动重试");
        v.put("last_error_code", "TARGET_CHANGED");
        v.put("updated_at_ms", nowMs);
        return getWritableDatabase().update("transfer_jobs", v, "state IN ('waiting','sending')", null);
    }

    @Override public TransferEngine.Snapshot snapshot(int itemLimit) {
        int waiting = 0, sending = 0, saved = 0, failed = 0;
        Long nextEligible = null;
        List<TransferEngine.Job> items = new ArrayList<>();
        SQLiteDatabase db = getReadableDatabase();
        try (Cursor c = db.rawQuery("SELECT state, COUNT(*) FROM transfer_jobs GROUP BY state", null)) {
            while (c.moveToNext()) {
                String st = c.getString(0);
                int cnt = c.getInt(1);
                if (TransferLedger.STATE_WAITING.equals(st)) waiting = cnt;
                else if (TransferLedger.STATE_SENDING.equals(st)) sending = cnt;
                else if (TransferLedger.STATE_SAVED.equals(st)) saved = cnt;
                else if (TransferLedger.STATE_FAILED.equals(st)) failed = cnt;
            }
        }
        try (Cursor c = db.rawQuery("SELECT MIN(eligible_at_ms) FROM transfer_jobs WHERE state='waiting'", null)) {
            if (c.moveToFirst() && !c.isNull(0)) nextEligible = c.getLong(0);
        }
        try (Cursor c = db.rawQuery(
                "SELECT " + COLUMNS + " FROM transfer_jobs ORDER BY updated_at_ms DESC, entry_id DESC LIMIT ?",
                new String[]{Integer.toString(itemLimit)})) {
            while (c.moveToNext()) items.add(readJob(c));
        }
        return new TransferEngine.Snapshot(waiting, sending, saved, failed, nextEligible, items);
    }
}
