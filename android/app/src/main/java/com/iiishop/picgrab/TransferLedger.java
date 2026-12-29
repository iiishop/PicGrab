package com.iiishop.picgrab;

import java.util.ArrayList;
import java.util.List;

/** Pure SQL schema, normalization, and status constants for the persistent transfer queue. */
final class TransferLedger {
    static final String STATE_WAITING = "waiting";
    static final String STATE_SENDING = "sending";
    static final String STATE_SAVED = "saved";
    static final String STATE_FAILED = "failed";

    static final long DEFAULT_UNDO_HOLD_MS = 3500L;

    static final String[] SCHEMA = {
        "CREATE TABLE IF NOT EXISTS transfer_jobs(" +
            "job_id TEXT PRIMARY KEY," +
            "entry_id INTEGER NOT NULL UNIQUE," +
            "media_id INTEGER NOT NULL," +
            "relative_dir TEXT NOT NULL," +
            "file_name TEXT NOT NULL," +
            "stored_uri TEXT," +
            "source_uri TEXT NOT NULL," +
            "sha256 TEXT," +
            "size_bytes INTEGER NOT NULL DEFAULT 0," +
            "state TEXT NOT NULL CHECK(state IN ('waiting','sending','saved','failed'))," +
            "eligible_at_ms INTEGER NOT NULL," +
            "created_at_ms INTEGER NOT NULL," +
            "updated_at_ms INTEGER NOT NULL," +
            "attempts INTEGER NOT NULL DEFAULT 0," +
            "remote_path TEXT," +
            "last_error TEXT," +
            "last_error_code TEXT," +
            "phone_relative_dir TEXT," +
            "entry_deleted INTEGER NOT NULL DEFAULT 0" +
        ")",
        "CREATE INDEX IF NOT EXISTS by_transfer_state ON transfer_jobs(state, eligible_at_ms, created_at_ms)"
    };

    static final String SCHEMA_V2 =
        "CREATE TABLE IF NOT EXISTS transfer_jobs(" +
            "job_id TEXT PRIMARY KEY," +
            "media_id INTEGER NOT NULL UNIQUE," +
            "relative_dir TEXT NOT NULL," +
            "file_name TEXT NOT NULL," +
            "stored_uri TEXT," +
            "source_uri TEXT NOT NULL," +
            "sha256 TEXT," +
            "size_bytes INTEGER NOT NULL DEFAULT 0," +
            "state TEXT NOT NULL CHECK(state IN ('waiting','sending','saved','failed'))," +
            "eligible_at_ms INTEGER NOT NULL," +
            "created_at_ms INTEGER NOT NULL," +
            "updated_at_ms INTEGER NOT NULL," +
            "attempts INTEGER NOT NULL DEFAULT 0," +
            "remote_path TEXT," +
            "last_error TEXT," +
            "last_error_code TEXT,phone_relative_dir TEXT" +
        ")";

    static final String ADD_PHONE = "ALTER TABLE transfer_jobs ADD COLUMN phone_relative_dir TEXT";
    // V3 drops UNIQUE(media_id) so multiple sorting copies of the same source photo transfer independently.
    static final String[] UPGRADE_V3 = {
        "ALTER TABLE transfer_jobs RENAME TO transfer_jobs_v2",
        SCHEMA[0],
        "INSERT INTO transfer_jobs(" +
            "job_id,entry_id,media_id,relative_dir,file_name,stored_uri,source_uri,sha256,size_bytes," +
            "state,eligible_at_ms,created_at_ms,updated_at_ms,attempts,remote_path,last_error,last_error_code," +
            "phone_relative_dir,entry_deleted) " +
            "SELECT job_id,media_id,media_id,relative_dir,file_name,stored_uri,source_uri,sha256,size_bytes," +
            "state,eligible_at_ms,created_at_ms,updated_at_ms,attempts,remote_path,last_error,last_error_code," +
            "phone_relative_dir,0 FROM transfer_jobs_v2",
        "DROP TABLE transfer_jobs_v2",
        SCHEMA[1]
    };
    static final String DROP_RETURNED = "DELETE FROM transfer_jobs WHERE state IN ('waiting','failed')" +
            " AND (phone_relative_dir='' OR entry_deleted=1)";
    static final String RETARGET = "UPDATE transfer_jobs SET relative_dir=phone_relative_dir,sha256=NULL," +
            "size_bytes=0,last_error=NULL,last_error_code=NULL,state='waiting' WHERE state IN ('waiting','failed')" +
            " AND entry_deleted=0 AND phone_relative_dir<>'' AND relative_dir<>phone_relative_dir" +
            " AND last_error_code IS NOT 'TARGET_CHANGED'";

    static String normalizeRelativeDir(String raw) {
        if (raw == null) throw new IllegalArgumentException("目标目录为空");
        String cleaned = raw.trim().replace('\\', '/');
        while (cleaned.startsWith("/")) cleaned = cleaned.substring(1);
        while (cleaned.endsWith("/")) cleaned = cleaned.substring(0, cleaned.length() - 1);
        if (cleaned.isEmpty()) throw new IllegalArgumentException("目标目录为空");
        String[] parts = cleaned.split("/");
        List<String> valid = new ArrayList<>(parts.length);
        for (String part : parts) {
            if (part.isEmpty()) throw new IllegalArgumentException("目标目录格式无效");
            valid.add(Ledger.name(part));
        }
        return String.join("/", valid);
    }

    static String normalizeFileName(String raw, long mediaId) {
        String base = raw == null ? "" : raw.trim();
        String safe = base.replaceAll("[\\p{Cc}/\\\\:*?\"<>|]", "_").replaceFirst("^\\.+", "_");
        if (safe.isEmpty() || safe.equals("_")) safe = "Shaft_" + mediaId + ".jpg";
        return safe;
    }
}
