package com.iiishop.picgrab;

import static org.junit.Assert.*;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class TransferEngineTest {
    @Rule public TemporaryFolder temp = new TemporaryFolder();

    /** Real on-disk SQLite store adapter to verify persistence across simulated app restarts. */
    private static final class JdbcTransferStore implements TransferEngine.Store, AutoCloseable {
        private final Connection db;

        JdbcTransferStore(File file) throws SQLException {
            db = DriverManager.getConnection("jdbc:sqlite:" + file.getAbsolutePath());
            for (String sql : TransferLedger.SCHEMA) {
                try (PreparedStatement ps = db.prepareStatement(sql)) {
                    ps.executeUpdate();
                }
            }
        }

        private static TransferEngine.Job readJob(ResultSet rs) throws SQLException {
            return new TransferEngine.Job(
                    rs.getString("job_id"),
                    rs.getLong("entry_id"),
                    rs.getLong("media_id"),
                    rs.getString("relative_dir"),
                    rs.getString("file_name"),
                    rs.getString("stored_uri"),
                    rs.getString("source_uri"),
                    rs.getString("sha256"),
                    rs.getLong("size_bytes"),
                    rs.getString("state"),
                    rs.getLong("eligible_at_ms"),
                    rs.getLong("created_at_ms"),
                    rs.getLong("updated_at_ms"),
                    rs.getInt("attempts"),
                    rs.getString("remote_path"),
                    rs.getString("last_error"),
                    rs.getString("last_error_code"),
                    rs.getString("phone_relative_dir"),
                    rs.getInt("entry_deleted") != 0);
        }

        @Override public TransferEngine.Job findByEntryId(long entryId) {
            try (PreparedStatement ps = db.prepareStatement("SELECT * FROM transfer_jobs WHERE entry_id=?")) {
                ps.setLong(1, entryId);
                try (ResultSet rs = ps.executeQuery()) {
                    return rs.next() ? readJob(rs) : null;
                }
            } catch (SQLException e) {
                throw new RuntimeException(e);
            }
        }

        @Override public void upsertJob(TransferEngine.Job j) {
            try (PreparedStatement ps = db.prepareStatement(
                    "INSERT OR REPLACE INTO transfer_jobs(" +
                    "job_id,entry_id,media_id,relative_dir,file_name,stored_uri,source_uri,sha256,size_bytes," +
                    "state,eligible_at_ms,created_at_ms,updated_at_ms,attempts,remote_path,last_error,last_error_code," +
                    "phone_relative_dir,entry_deleted) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")) {
                ps.setString(1, j.jobId);
                ps.setLong(2, j.entryId);
                ps.setLong(3, j.mediaId);
                ps.setString(4, j.relativeDir);
                ps.setString(5, j.fileName);
                ps.setString(6, j.storedUri);
                ps.setString(7, j.sourceUri);
                ps.setString(8, j.sha256);
                ps.setLong(9, j.sizeBytes);
                ps.setString(10, j.state);
                ps.setLong(11, j.eligibleAtMs);
                ps.setLong(12, j.createdAtMs);
                ps.setLong(13, j.updatedAtMs);
                ps.setInt(14, j.attempts);
                ps.setString(15, j.remotePath);
                ps.setString(16, j.lastError);
                ps.setString(17, j.lastErrorCode);
                ps.setString(18, j.phoneRelativeDir);
                ps.setInt(19, j.entryDeleted ? 1 : 0);
                ps.executeUpdate();
            } catch (SQLException e) {
                throw new RuntimeException(e);
            }
        }

        @Override public int deleteWaitingByEntryId(long entryId) {
            try (PreparedStatement ps = db.prepareStatement(
                    "DELETE FROM transfer_jobs WHERE entry_id=? AND state IN ('waiting','failed')")) {
                ps.setLong(1, entryId);
                return ps.executeUpdate();
            } catch (SQLException e) {
                throw new RuntimeException(e);
            }
        }

        @Override public void reconcileLocations() {
            exec(TransferLedger.DROP_RETURNED);
            exec(TransferLedger.RETARGET);
        }

        @Override public int recoverSending(long nowMs) {
            try (PreparedStatement ps = db.prepareStatement(
                    "UPDATE transfer_jobs SET state='waiting',updated_at_ms=? WHERE state='sending'")) {
                ps.setLong(1, nowMs);
                return ps.executeUpdate();
            } catch (SQLException e) {
                throw new RuntimeException(e);
            }
        }

        @Override public List<TransferEngine.Job> listEligibleWaiting(long nowMs) {
            List<TransferEngine.Job> list = new ArrayList<>();
            try (PreparedStatement ps = db.prepareStatement(
                    "SELECT * FROM transfer_jobs WHERE state='waiting' AND entry_deleted=0 AND eligible_at_ms<=? " +
                    "ORDER BY created_at_ms ASC, entry_id ASC")) {
                ps.setLong(1, nowMs);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) list.add(readJob(rs));
                }
                return list;
            } catch (SQLException e) {
                throw new RuntimeException(e);
            }
        }

        @Override public void updateHashAndSize(String jobId, String sha256, long sizeBytes, long nowMs) {
            exec("UPDATE transfer_jobs SET sha256=?,size_bytes=?,updated_at_ms=? WHERE job_id=?",
                    sha256, sizeBytes, nowMs, jobId);
        }

        @Override public void markSending(String jobId, long nowMs) {
            exec("UPDATE transfer_jobs SET state='sending',attempts=attempts+1,updated_at_ms=? WHERE job_id=?",
                    nowMs, jobId);
        }

        @Override public void markSaved(String jobId, String remotePath, long nowMs) {
            exec("UPDATE transfer_jobs SET state='saved',remote_path=?,last_error=NULL,last_error_code=NULL," +
                    "updated_at_ms=? WHERE job_id=?", remotePath, nowMs, jobId);
        }

        @Override public void markWaitingOffline(String jobId, String errorMessage, String errorCode, long nowMs) {
            exec("UPDATE transfer_jobs SET state='waiting',last_error=?,last_error_code=?,updated_at_ms=? WHERE job_id=?",
                    errorMessage, errorCode, nowMs, jobId);
        }

        @Override public void markFailed(String jobId, String errorMessage, String errorCode, long nowMs) {
            exec("UPDATE transfer_jobs SET state='failed',last_error=?,last_error_code=?,updated_at_ms=? WHERE job_id=?",
                    errorMessage, errorCode, nowMs, jobId);
        }

        @Override public int retryFailed(long nowMs) {
            try (PreparedStatement ps = db.prepareStatement(
                    "UPDATE transfer_jobs SET state='waiting',eligible_at_ms=?,last_error=NULL," +
                    "last_error_code=NULL,updated_at_ms=? WHERE state='failed'")) {
                ps.setLong(1, nowMs);
                ps.setLong(2, nowMs);
                return ps.executeUpdate();
            } catch (SQLException e) {
                throw new RuntimeException(e);
            }
        }

        @Override public int pauseWaitingForTargetChange(long nowMs) {
            try (PreparedStatement ps = db.prepareStatement(
                    "UPDATE transfer_jobs SET state='failed',last_error='电脑目标已更换，请确认后手动重试'," +
                    "last_error_code='TARGET_CHANGED',updated_at_ms=? WHERE state IN ('waiting','sending')")) {
                ps.setLong(1, nowMs);
                return ps.executeUpdate();
            } catch (SQLException e) {
                throw new RuntimeException(e);
            }
        }

        @Override public TransferEngine.Snapshot snapshot(int itemLimit) {
            int waiting = 0, sending = 0, saved = 0, failed = 0;
            Long nextEligible = null;
            List<TransferEngine.Job> items = new ArrayList<>();
            try {
                try (PreparedStatement ps = db.prepareStatement(
                        "SELECT state, COUNT(*) AS cnt FROM transfer_jobs GROUP BY state");
                     ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        String st = rs.getString(1);
                        int cnt = rs.getInt(2);
                        if (TransferLedger.STATE_WAITING.equals(st)) waiting = cnt;
                        else if (TransferLedger.STATE_SENDING.equals(st)) sending = cnt;
                        else if (TransferLedger.STATE_SAVED.equals(st)) saved = cnt;
                        else if (TransferLedger.STATE_FAILED.equals(st)) failed = cnt;
                    }
                }
                try (PreparedStatement ps = db.prepareStatement(
                        "SELECT MIN(eligible_at_ms) FROM transfer_jobs WHERE state='waiting'");
                     ResultSet rs = ps.executeQuery()) {
                    if (rs.next() && rs.getObject(1) != null) nextEligible = rs.getLong(1);
                }
                try (PreparedStatement ps = db.prepareStatement(
                        "SELECT * FROM transfer_jobs ORDER BY updated_at_ms DESC, entry_id DESC LIMIT ?")) {
                    ps.setInt(1, itemLimit);
                    try (ResultSet rs = ps.executeQuery()) {
                        while (rs.next()) items.add(readJob(rs));
                    }
                }
                return new TransferEngine.Snapshot(waiting, sending, saved, failed, nextEligible, items);
            } catch (SQLException e) {
                throw new RuntimeException(e);
            }
        }

        private void exec(String sql, Object... params) {
            try (PreparedStatement ps = db.prepareStatement(sql)) {
                for (int i = 0; i < params.length; i++) ps.setObject(i + 1, params[i]);
                ps.executeUpdate();
            } catch (SQLException e) {
                throw new RuntimeException(e);
            }
        }

        @Override public void close() throws SQLException {
            db.close();
        }
    }

    /** Isolated filesystem target simulating Windows SMB root directory with atomic, no-overwrite, idempotent writes. */
    private static final class LocalRootTarget implements TransferTarget {
        final Path root;
        final Map<String, String> committedJobs = new HashMap<>();
        boolean offline;
        boolean denyAccess;
        boolean dropAfterWriteOnce;
        boolean returnUnverified;

        LocalRootTarget(Path root) {
            this.root = root;
        }

        @Override public WriteReceipt writeVerified(String jobId, String relativeDir, String fileName,
                String sha256, long expectedBytes, InputStream content) throws TransferException {
            if (offline) throw new TransferException(FailureKind.OFFLINE, "电脑未连接，恢复后自动补传");
            if (denyAccess) throw new TransferException(FailureKind.ACCESS_DENIED, "电脑共享目录拒绝写入，请检查写权限");
            if (committedJobs.containsKey(jobId)) {
                String existing = committedJobs.get(jobId);
                return new WriteReceipt(true, existing, true, expectedBytes);
            }
            try {
                byte[] bytes = readAll(content);
                if (bytes.length != expectedBytes || !sha256.equals(sha256Hex(bytes))) {
                    throw new TransferException(FailureKind.VERIFY_FAILED, "内容校验不一致");
                }
                Path dir = root.resolve(relativeDir);
                Files.createDirectories(dir);
                Path candidate = dir.resolve(fileName);
                if (Files.exists(candidate)) {
                    byte[] existingBytes = Files.readAllBytes(candidate);
                    if (Arrays.equals(existingBytes, bytes)) {
                        String rel = relativeDir + "/" + fileName;
                        committedJobs.put(jobId, rel);
                        return new WriteReceipt(true, rel, true, bytes.length);
                    }
                    int dot = fileName.lastIndexOf('.');
                    String stem = dot > 0 ? fileName.substring(0, dot) : fileName;
                    String ext = dot > 0 ? fileName.substring(dot) : "";
                    String suffixed = stem + "_" + sha256.substring(0, 6) + ext;
                    candidate = dir.resolve(suffixed);
                    fileName = suffixed;
                }
                Path tmp = dir.resolve(".picgrab." + jobId + ".tmp");
                Files.write(tmp, bytes);
                Files.move(tmp, candidate);
                String rel = relativeDir + "/" + fileName;
                committedJobs.put(jobId, rel);
                if (dropAfterWriteOnce) {
                    dropAfterWriteOnce = false;
                    throw new TransferException(FailureKind.OFFLINE, "写完后网络断开");
                }
                if (returnUnverified) {
                    return new WriteReceipt(false, rel, false, bytes.length);
                }
                return new WriteReceipt(true, rel, false, bytes.length);
            } catch (TransferException e) {
                throw e;
            } catch (IOException e) {
                throw new TransferException(FailureKind.IO_ERROR, "写入电脑失败", e);
            }
        }
    }

    private static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        for (int n; (n = in.read(buf)) != -1;) out.write(buf, 0, n);
        return out.toByteArray();
    }

    private static String sha256Hex(byte[] bytes) {
        try {
            byte[] d = MessageDigest.getInstance("SHA-256").digest(bytes);
            StringBuilder sb = new StringBuilder();
            for (byte b : d) sb.append(String.format(Locale.ROOT, "%02x", b));
            return sb.toString();
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    @Test public void offlineMovesRetargetOnlyPendingJobsAndNeverMoveSavedFiles() throws Exception {
        File db = temp.newFile();
        Path pc = temp.newFolder().toPath();
        LocalRootTarget target = new LocalRootTarget(pc);
        TransferTarget.ContentOpener opener = (u,s) -> new ByteArrayInputStream(new byte[]{7});
        try (JdbcTransferStore store = new JdbcTransferStore(db)) {
            TransferEngine engine = new TransferEngine(store, 10);
            String jobId = engine.enqueue(1,"甲","a.png","a","src",0).jobId;
            assertTrue(engine.flush(11,opener,(job,path,name,h,n,in) -> {
                engine.updatePhoneLocation(1,"甲/旧","b",12);
                assertEquals(0, engine.recoverOnBoot(12));
                assertEquals("sending", store.findByEntryId(1).state);
                throw new TransferTarget.TransferException(TransferTarget.FailureKind.OFFLINE, "离线");
            },null).offline);
            assertEquals("甲/旧",store.findByEntryId(1).relativeDir);
            engine.updatePhoneLocation(1,"甲/新","c",14);
            assertEquals(jobId,store.findByEntryId(1).jobId);
            assertNull(store.findByEntryId(1).sha256);
            assertFalse(engine.hasEligibleWaiting(23));
            engine.enqueue(2,"乙","b.png","b","src2",0);
            store.markFailed(store.findByEntryId(2).jobId,"失败","IO_ERROR",2);
            engine.updatePhoneLocation(2,null,null,15);
            assertNull(store.findByEntryId(2));
        }
        try (JdbcTransferStore store = new JdbcTransferStore(db)) {
            TransferEngine engine = new TransferEngine(store, 10);
            assertEquals(1,engine.flush(24,opener,target,null).saved);
            engine.updatePhoneLocation(1,"乙","d",25);
            assertEquals(0,engine.flush(50,opener,target,null).attempted);
            assertEquals("甲/新/a.png",store.findByEntryId(1).remotePath);
            assertEquals("乙",store.findByEntryId(1).phoneRelativeDir);
            assertArrayEquals(new byte[]{7},Files.readAllBytes(pc.resolve("甲/新/a.png")));
            assertFalse(Files.exists(pc.resolve("甲/旧")));
            assertFalse(Files.exists(pc.resolve("乙")));
        }
    }

    @Test public void staleBatchAndInterruptedSendingCannotUploadOldLocation() throws Exception {
        try (JdbcTransferStore store = new JdbcTransferStore(temp.newFile())) {
            TransferEngine engine = new TransferEngine(store, 0);
            engine.enqueue(1,"甲","a.png","a","src1",0);
            String job = engine.enqueue(2,"乙","b.png","b","src2",1).jobId;
            assertEquals(1,engine.flush(2,(u,s) -> new ByteArrayInputStream(new byte[]{1}),
                    (key,path,name,h,n,in) -> {
                        assertEquals("甲",path);
                        engine.updatePhoneLocation(2,"乙/末","c",2);
                        return new TransferTarget.WriteReceipt(true,path+"/"+name,false,n);
                    }, null).attempted);
            store.markSending(job,3);
            engine.updatePhoneLocation(2,"乙/末/头像","d",4);
            assertEquals(1,engine.recoverOnBoot(5));
            assertEquals("乙/末/头像",store.findByEntryId(2).relativeDir);
            store.markSending(job,6);
            engine.updatePhoneLocation(2,null,null,7);
            engine.recoverOnBoot(8);
            assertNull(store.findByEntryId(2));
        }
    }

    @Test public void movingDuringWriteKeepsReceiptAndLatestPhonePath() throws Exception {
        try (JdbcTransferStore store = new JdbcTransferStore(temp.newFile())) {
            TransferEngine engine = new TransferEngine(store, 0);
            engine.enqueue(1,"甲","a.png","a","src",0);
            engine.flush(1,(u,s) -> new ByteArrayInputStream(new byte[]{1}), (id,path,name,h,n,in) -> {
                engine.updatePhoneLocation(1,"甲/头像","b",2);
                return new TransferTarget.WriteReceipt(true,path+"/"+name,false,n);
            },null);
            engine.enqueue(1,"乙","a.png","c","src",3);
            TransferEngine.Job job = store.findByEntryId(1);
            assertEquals("saved",job.state);
            assertEquals("甲/a.png",job.remotePath);
            assertEquals("乙",job.phoneRelativeDir);
            engine.updatePhoneLocation(1,null,null,4);
            assertEquals("",store.findByEntryId(1).phoneRelativeDir);
            assertFalse(engine.hasEligibleWaiting(10));
        }
    }

    @Test public void offlineSortTwoUndoOneRestartAndResumeWritesExactlyOneFileToFourLevelDir() throws Exception {
        File dbFile = temp.newFile("transfer_queue.db");
        Path pcRoot = temp.newFolder("pc_root").toPath();
        Files.createDirectories(pcRoot.resolve("收藏/角色/甲/立绘"));
        Files.createDirectories(pcRoot.resolve("收藏/角色/乙/立绘"));

        byte[] img1 = "synthetic-image-alpha".getBytes(StandardCharsets.UTF_8);
        byte[] img2 = "synthetic-image-beta".getBytes(StandardCharsets.UTF_8);
        Map<String, byte[]> localFiles = new HashMap<>();
        localFiles.put("content://picgrab/1", img1);
        localFiles.put("content://picgrab/2", img2);
        TransferTarget.ContentOpener opener = (stored, source) ->
                new ByteArrayInputStream(localFiles.get(stored != null ? stored : source));

        LocalRootTarget target = new LocalRootTarget(pcRoot);
        target.offline = true;

        long t0 = 1_000_000L;
        try (JdbcTransferStore store = new JdbcTransferStore(dbFile)) {
            TransferEngine engine = new TransferEngine(store, 3500L);
            // Zero historical uploads on fresh queue.
            assertEquals(0, engine.snapshot(20).waiting);

            engine.enqueue(101L, "收藏/角色/甲/立绘", "art_101.png", "content://picgrab/1", "content://src/1", t0);
            engine.enqueue(102L, "收藏/角色/甲/立绘", "art_102.png", "content://picgrab/2", "content://src/2", t0 + 500);
            // Before 3.5s undo window elapses, nothing is flushed.
            assertEquals(0, engine.flush(t0 + 2000, opener, target, null).attempted);
            // Undo second image within 3 seconds.
            assertTrue(engine.cancelForUndo(102L));

            TransferEngine.Snapshot beforeRestart = engine.snapshot(20);
            assertEquals(1, beforeRestart.waiting);
            assertEquals(0, beforeRestart.saved);
            assertEquals(0, beforeRestart.failed);
        }

        // Simulate app restart with new SQLite connection and engine instance.
        try (JdbcTransferStore reopened = new JdbcTransferStore(dbFile)) {
            TransferEngine engine = new TransferEngine(reopened, 3500L);
            // Still offline after 3.5s -> stays waiting, NOT failed.
            TransferEngine.FlushResult offlineRes = engine.flush(t0 + 5000, opener, target, null);
            assertTrue(offlineRes.offline);
            TransferEngine.Snapshot stillOffline = engine.snapshot(20);
            assertEquals(1, stillOffline.waiting);
            assertEquals(0, stillOffline.failed);
            assertEquals(0, stillOffline.saved);

            // Reconnect Tailscale -> flush succeeds and writes ONLY art_101.png to 甲/立绘.
            target.offline = false;
            TransferEngine.FlushResult onlineRes = engine.flush(t0 + 9000, opener, target, null);
            assertFalse(onlineRes.offline);
            assertEquals(1, onlineRes.saved);

            TransferEngine.Snapshot done = engine.snapshot(20);
            assertEquals(0, done.waiting);
            assertEquals(0, done.sending);
            assertEquals(1, done.saved);
            assertEquals(0, done.failed);
            assertEquals("收藏/角色/甲/立绘/art_101.png", done.items.get(0).remotePath);
        }

        Path jiaDir = pcRoot.resolve("收藏/角色/甲/立绘");
        Path yiDir = pcRoot.resolve("收藏/角色/乙/立绘");
        assertEquals(1, Files.list(jiaDir).count());
        assertEquals(0, Files.list(yiDir).count());
        assertArrayEquals(img1, Files.readAllBytes(jiaDir.resolve("art_101.png")));
    }

    @Test public void dropAfterWriteRetryDoesNotDuplicateAndSameNameDifferentImageDoesNotOverwrite() throws Exception {
        File dbFile = temp.newFile("transfer_retry.db");
        Path pcRoot = temp.newFolder("pc_root_retry").toPath();
        Path dir = pcRoot.resolve("收藏/角色/甲/立绘");
        Files.createDirectories(dir);
        byte[] existingDifferent = "already-on-pc-different".getBytes(StandardCharsets.UTF_8);
        Files.write(dir.resolve("same.png"), existingDifferent);

        byte[] imgA = "new-image-A".getBytes(StandardCharsets.UTF_8);
        byte[] imgB = "new-image-B".getBytes(StandardCharsets.UTF_8);
        Map<String, byte[]> localFiles = new HashMap<>();
        localFiles.put("u1", imgA);
        localFiles.put("u2", imgB);
        TransferTarget.ContentOpener opener = (s, o) -> new ByteArrayInputStream(localFiles.get(s));

        LocalRootTarget target = new LocalRootTarget(pcRoot);
        long t0 = 2_000_000L;

        try (JdbcTransferStore store = new JdbcTransferStore(dbFile)) {
            TransferEngine engine = new TransferEngine(store, 0L);
            // Job 1: drop right after computer commits file; retry must NOT create a second copy.
            engine.enqueue(201L, "收藏/角色/甲/立绘", "unique.png", "u1", "u1", t0);
            target.dropAfterWriteOnce = true;
            TransferEngine.FlushResult dropped = engine.flush(t0, opener, target, null);
            assertTrue(dropped.offline);
            assertEquals(1, engine.snapshot(20).waiting);

            TransferEngine.FlushResult retried = engine.flush(t0 + 1000, opener, target, null);
            assertEquals(1, retried.saved);
            assertEquals(1, Files.list(dir).filter(p -> p.getFileName().toString().startsWith("unique")).count());

            // Job 2: same filename "same.png" with different bytes -> must NOT overwrite existing file.
            engine.enqueue(202L, "收藏/角色/甲/立绘", "same.png", "u2", "u2", t0 + 2000);
            TransferEngine.FlushResult res2 = engine.flush(t0 + 2000, opener, target, null);
            assertEquals(1, res2.saved);
            assertArrayEquals(existingDifferent, Files.readAllBytes(dir.resolve("same.png")));
            assertEquals(3, Files.list(dir).count()); // same.png + same_<hash>.png + unique.png
        }
    }

    @Test public void unreadableCopyAndOriginalFailBeforeAndAfterHashing() throws Exception {
        try (JdbcTransferStore store = new JdbcTransferStore(temp.newFile("missing.db"))) {
            TransferEngine engine = new TransferEngine(store, 0L);
            engine.enqueue(1L, "A/B", "a.png", "copy", "source", 1L);
            LocalRootTarget target = new LocalRootTarget(temp.newFolder("empty").toPath());
            TransferTarget.ContentOpener denied = (copy, source) -> {
                throw new SecurityException("access revoked");
            };
            engine.flush(2L, denied, target, null);
            assertEquals(1, engine.snapshot(10).failed);
            assertEquals(1, engine.retryFailed(3L));
            engine.flush(3L, (copy, source) -> {
                if (store.findByEntryId(1L).sizeBytes > 0) return denied.open(copy, source);
                return new ByteArrayInputStream(new byte[]{1});
            }, target, null);
            assertEquals(0, engine.snapshot(10).saved);
            assertEquals(1, engine.snapshot(10).failed);
            assertEquals("SOURCE_MISSING", store.findByEntryId(1L).lastErrorCode);
        }
    }

    @Test public void accessDeniedAndUnverifiedWriteNeverReportSuccessAndSupportRetry() throws Exception {
        File dbFile = temp.newFile("transfer_fail.db");
        Path pcRoot = temp.newFolder("pc_root_fail").toPath();
        byte[] img = "synthetic-fail-case".getBytes(StandardCharsets.UTF_8);
        TransferTarget.ContentOpener opener = (s, o) -> new ByteArrayInputStream(img);
        LocalRootTarget target = new LocalRootTarget(pcRoot);
        long t0 = 3_000_000L;

        try (JdbcTransferStore store = new JdbcTransferStore(dbFile)) {
            TransferEngine engine = new TransferEngine(store, 0L);
            engine.enqueue(301L, "收藏/角色/甲/立绘", "deny.png", "u1", "u1", t0);
            target.denyAccess = true;
            engine.flush(t0, opener, target, null);

            TransferEngine.Snapshot denied = engine.snapshot(20);
            assertEquals(0, denied.saved);
            assertEquals(1, denied.failed);
            assertTrue(denied.items.get(0).lastError.contains("拒绝写入"));

            // Unverified write receipt must also fail, never mark saved.
            target.denyAccess = false;
            target.returnUnverified = true;
            assertEquals(1, engine.retryFailed(t0 + 1000));
            engine.flush(t0 + 1000, opener, target, null);
            assertEquals(0, engine.snapshot(20).saved);
            assertEquals(1, engine.snapshot(20).failed);

            // Restore normal verification and retry -> succeeds.
            target.returnUnverified = false;
            assertEquals(1, engine.retryFailed(t0 + 2000));
            engine.flush(t0 + 2000, opener, target, null);
            TransferEngine.Snapshot ok = engine.snapshot(20);
            assertEquals(1, ok.saved);
            assertEquals(0, ok.failed);
        }
    }

    @Test public void changingTargetComputerPausesPendingJobsSoTheyNeverFlowToWrongPc() throws Exception {
        File dbFile = temp.newFile("transfer_target_change.db");
        long t0 = 4_000_000L;
        try (JdbcTransferStore store = new JdbcTransferStore(dbFile)) {
            TransferEngine engine = new TransferEngine(store, 0L);
            engine.enqueue(401L, "收藏/角色/甲/立绘", "stay.png", "u1", "u1", t0);
            assertEquals(1, engine.pauseWaitingForTargetChange(t0 + 100));
            TransferEngine.Snapshot paused = engine.snapshot(10);
            assertEquals(0, paused.waiting);
            assertEquals(1, paused.failed);
            assertEquals("TARGET_CHANGED", paused.items.get(0).lastErrorCode);
            assertFalse(engine.hasEligibleWaiting(t0 + 500));
        }
    }

    @Test public void multiCopyToABCWithAAlreadySavedOfflineRestartAndDisconnectRetry() throws Exception {
        File dbFile = temp.newFile("transfer_abc.db");
        Path pcRoot = temp.newFolder("pc_abc").toPath();
        byte[] payload = "synthetic-png-1-identical-bytes-across-A-B-C".getBytes(StandardCharsets.UTF_8);
        TransferTarget.ContentOpener opener = (s, o) -> new ByteArrayInputStream(payload);
        LocalRootTarget target = new LocalRootTarget(pcRoot);
        long mediaId = 500L;
        long t0 = 6_000_000L;

        // 1. Entry 500 sorted to A and already saved on computer.
        try (JdbcTransferStore store = new JdbcTransferStore(dbFile)) {
            TransferEngine engine = new TransferEngine(store, 0L);
            engine.enqueue(500L, mediaId, "A", "1.png", "copy://a", "src://500", t0);
            assertEquals(1, engine.flush(t0, opener, target, null).saved);
            assertEquals("A/1.png", store.findByEntryId(500L).remotePath);

            // 2. Duplicate twice -> Entry 501 sorted to B, Entry 502 sorted to C while offline.
            target.offline = true;
            engine.enqueue(501L, mediaId, "B", "1.png", "copy://b", "src://500", t0 + 10);
            engine.enqueue(502L, mediaId, "C", "1.png", "copy://c", "src://500", t0 + 20);
            assertTrue(engine.flush(t0 + 30, opener, target, null).offline);
            assertEquals(2, engine.snapshot(10).waiting);
            assertEquals(1, engine.snapshot(10).saved);
        }

        // 3. Reopen SQLite after simulated restart; flush B and drop connection right after writing C.
        try (JdbcTransferStore reopened = new JdbcTransferStore(dbFile)) {
            TransferEngine engine = new TransferEngine(reopened, 0L);
            target.offline = false;
            // Drop on B's write-then-ack -> retry must not create a 4th file; then C succeeds.
            target.dropAfterWriteOnce = true;
            TransferEngine.FlushResult dropRes = engine.flush(t0 + 100, opener, target, null);
            assertTrue(dropRes.offline);
            assertEquals(2, engine.snapshot(10).waiting);

            TransferEngine.FlushResult finalRes = engine.flush(t0 + 200, opener, target, null);
            assertFalse(finalRes.offline);
            assertEquals(2, finalRes.saved);
            assertEquals(0, finalRes.failed);
            TransferEngine.Snapshot done = engine.snapshot(10);
            assertEquals(3, done.saved);
            assertEquals(0, done.waiting);
        }

        // Verify A/1.png, B/1.png, C/1.png are three real independent files with exact bytes and no 4th file.
        List<Path> allFiles = new ArrayList<>();
        try (var walk = Files.walk(pcRoot)) {
            walk.filter(Files::isRegularFile).forEach(allFiles::add);
        }
        assertEquals(3, allFiles.size());
        for (String dir : List.of("A", "B", "C")) {
            Path p = pcRoot.resolve(dir).resolve("1.png");
            assertTrue(Files.isRegularFile(p));
            assertArrayEquals(payload, Files.readAllBytes(p));
        }
    }

    @Test public void softDeleteAndUndoHandleWaitingFailedTargetChangedSendingAndSaved() throws Exception {
        File dbFile = temp.newFile("transfer_delete.db");
        Path pcRoot = temp.newFolder("pc_delete").toPath();
        byte[] payload = "synthetic-delete-test-bytes".getBytes(StandardCharsets.UTF_8);
        TransferTarget.ContentOpener opener = (s, o) -> new ByteArrayInputStream(payload);
        LocalRootTarget target = new LocalRootTarget(pcRoot);
        long t0 = 7_000_000L;

        try (JdbcTransferStore store = new JdbcTransferStore(dbFile)) {
            TransferEngine engine = new TransferEngine(store, 0L);

            // Waiting -> delete cancels, undo re-enqueues.
            engine.enqueue(10L, 100L, "B", "1.png", "copy://b", "src://100", t0);
            assertEquals("cancelled", engine.markDeleted(10L, t0 + 1));
            assertNull(store.findByEntryId(10L));
            engine.restoreDeleted(10L, 100L, "B", "1.png", "copy://b", "src://100", false, t0 + 2);
            assertEquals("waiting", store.findByEntryId(10L).state);

            // Target-changed pause -> delete returns target_changed, undo restores paused (not waiting).
            engine.pauseWaitingForTargetChange(t0 + 3);
            assertEquals("target_changed", engine.markDeleted(10L, t0 + 4));
            assertNull(store.findByEntryId(10L));
            engine.restoreDeleted(10L, 100L, "B", "1.png", "copy://b", "src://100", true, t0 + 5);
            assertEquals("failed", store.findByEntryId(10L).state);
            assertEquals("TARGET_CHANGED", store.findByEntryId(10L).lastErrorCode);
            assertEquals("target_changed", engine.markDeleted(10L, t0 + 6));

            // Saved -> delete preserves saved receipt and PC file, undo restores phoneRelativeDir without re-upload.
            engine.enqueue(11L, 100L, "A", "1.png", "copy://a", "src://100", t0 + 10);
            assertEquals(1, engine.flush(t0 + 10, opener, target, null).saved);
            assertEquals("saved", engine.markDeleted(11L, t0 + 11));
            assertTrue(store.findByEntryId(11L).entryDeleted);
            assertEquals("saved", store.findByEntryId(11L).state);
            assertEquals("A/1.png", store.findByEntryId(11L).remotePath);
            engine.restoreDeleted(11L, 100L, "A", "1.png", "copy://a", "src://100", false, t0 + 12);
            assertFalse(store.findByEntryId(11L).entryDeleted);
            assertEquals("A", store.findByEntryId(11L).phoneRelativeDir);
            assertEquals(0, engine.flush(t0 + 13, opener, target, null).attempted);

            // Sending (write succeeds after delete) -> becomes saved with entryDeleted=true, never cancelled.
            engine.enqueue(12L, 100L, "C", "1.png", "copy://c", "src://100", t0 + 20);
            engine.flush(t0 + 20, opener, (jobId, dir, name, sha, bytes, content) -> {
                assertEquals("sending", engine.markDeleted(12L, t0 + 21));
                return target.writeVerified(jobId, dir, name, sha, bytes, content);
            }, null);
            TransferEngine.Job savedDeleted = store.findByEntryId(12L);
            assertEquals("saved", savedDeleted.state);
            assertTrue(savedDeleted.entryDeleted);
            assertTrue(Files.isRegularFile(pcRoot.resolve("C/1.png")));

            // Sending (write disconnects after delete) -> dropped on reconcile so it will not upload later.
            engine.enqueue(13L, 100L, "D", "1.png", "copy://d", "src://100", t0 + 30);
            assertTrue(engine.flush(t0 + 30, opener, (jobId, dir, name, sha, bytes, content) -> {
                assertEquals("sending", engine.markDeleted(13L, t0 + 31));
                throw new TransferTarget.TransferException(TransferTarget.FailureKind.OFFLINE, "断开");
            }, null).offline);
            assertNull(store.findByEntryId(13L));
            assertEquals(0, engine.flush(t0 + 40, opener, target, null).attempted);

            // Folder-subtree move retargets only the moved copy, leaving other copies independent.
            engine.enqueue(14L, 100L, "X/Sub", "1.png", "copy://x", "src://100", t0 + 50);
            engine.enqueue(15L, 100L, "E", "1.png", "copy://e", "src://100", t0 + 51);
            engine.updatePhoneLocation(14L, "Y/X/Sub", "copy://yx", t0 + 52);
            assertEquals(2, engine.flush(t0 + 60, opener, target, null).saved);
            assertTrue(Files.isRegularFile(pcRoot.resolve("Y/X/Sub/1.png")));
            assertTrue(Files.isRegularFile(pcRoot.resolve("E/1.png")));
            assertFalse(Files.exists(pcRoot.resolve("X/Sub/1.png")));
        }
    }

    @Test public void v2TransferQueueUpgradesToV3AndSupportsDuplicateMediaIds() throws Exception {
        File dbFile = temp.newFile("transfer_v2.db");
        try (Connection conn = DriverManager.getConnection("jdbc:sqlite:" + dbFile.getAbsolutePath())) {
            try (PreparedStatement ps = conn.prepareStatement(TransferLedger.SCHEMA_V2)) { ps.executeUpdate(); }
            try (PreparedStatement ps = conn.prepareStatement(
                    "INSERT INTO transfer_jobs(job_id,media_id,relative_dir,file_name,source_uri,state," +
                    "eligible_at_ms,created_at_ms,updated_at_ms,remote_path,phone_relative_dir) " +
                    "VALUES('old-a',77,'A','1.png','src://77','saved',0,0,0,'A/1.png','A')")) {
                ps.executeUpdate();
            }
            for (String sql : TransferLedger.UPGRADE_V3) {
                try (PreparedStatement ps = conn.prepareStatement(sql)) { ps.executeUpdate(); }
            }
        }
        try (JdbcTransferStore store = new JdbcTransferStore(dbFile)) {
            TransferEngine engine = new TransferEngine(store, 0L);
            TransferEngine.Job migrated = store.findByEntryId(77L);
            assertNotNull(migrated);
            assertEquals(77L, migrated.mediaId);
            assertEquals("saved", migrated.state);
            assertEquals("A/1.png", migrated.remotePath);
            // Second copy with the same mediaId=77 now succeeds with a distinct entryId.
            engine.enqueue(78L, 77L, "B", "1.png", "copy://b", "src://77", 100L);
            assertEquals("B", store.findByEntryId(78L).relativeDir);
            assertEquals(1, engine.snapshot(10).saved);
            assertEquals(1, engine.snapshot(10).waiting);
        }
    }

    /**
     * End-to-end integration harness run against an isolated loopback Samba fixture:
     * real on-disk SQLite TransferEngine (across restart) + real SmbComputer + real smbd.
     */
    public static void main(String[] args) throws Exception {
        int smbPort = Integer.getInteger("picgrab.smb.port", 1445);
        String smbUser = System.getProperty("picgrab.smb.user", "root");
        String smbShareRoot = System.getProperty("picgrab.smb.shareRoot", "root");
        String verifyDiskRoot = System.getProperty("picgrab.smb.diskRoot", "");
        Path tmp = Files.createTempDirectory("picgrab-e2e-queue-");
        File dbFile = tmp.resolve("transfer_queue.db").toFile();
        try {
            String jia = "收藏/角色/甲/立绘";
            String yi = "收藏/角色/乙/立绘";
            byte[] img1 = "e2e-synthetic-alpha-image-payload".getBytes(StandardCharsets.UTF_8);
            byte[] img2 = "e2e-synthetic-beta-undone-payload".getBytes(StandardCharsets.UTF_8);
            byte[] img3 = "e2e-synthetic-gamma-denied-payload".getBytes(StandardCharsets.UTF_8);
            byte[] multi = "e2e-synthetic-multi-copy-A-B-C-payload-1.png".getBytes(StandardCharsets.UTF_8);
            Map<String, byte[]> local = new HashMap<>();
            local.put("u1", img1);
            local.put("u2", img2);
            local.put("u3", img3);
            local.put("um", multi);
            TransferTarget.ContentOpener opener = (s, o) -> new ByteArrayInputStream(local.get(s));

            // 1. Read 4-level directories from real smbd.
            try (SmbComputer pc = SmbComputer.open("127.0.0.1", smbPort, javax.net.SocketFactory.getDefault(),
                    "images", smbShareRoot, smbUser, "synthetic".toCharArray(), "")) {
                List<String> dirs = pc.listDirectories();
                assertTrue(dirs.containsAll(Arrays.asList(jia, yi)));
            }

            // 2. Offline sort 2 images into 甲/立绘, undo 1 within 3s, close DB (simulate restart).
            long t0 = 5_000_000L;
            try (JdbcTransferStore store = new JdbcTransferStore(dbFile)) {
                TransferEngine engine = new TransferEngine(store, 3500L);
                engine.enqueue(901L, 901L, jia, "e2e_1.png", "u1", "u1", t0);
                engine.enqueue(902L, 902L, jia, "e2e_2.png", "u2", "u2", t0 + 500);
                assertTrue(engine.cancelForUndo(902L));
                assertEquals(1, engine.snapshot(20).waiting);
            }

            // 3. Reopen DB after restart, connect to real smbd, flush -> strictly 1 verified file in 甲/立绘.
            try (JdbcTransferStore reopened = new JdbcTransferStore(dbFile);
                 SmbComputer pc = SmbComputer.open("127.0.0.1", smbPort, javax.net.SocketFactory.getDefault(),
                         "images", smbShareRoot, smbUser, "synthetic".toCharArray(), "")) {
                TransferEngine engine = new TransferEngine(reopened, 3500L);
                TransferEngine.FlushResult res = engine.flush(t0 + 5000, opener, pc, null);
                assertFalse(res.offline);
                assertEquals(1, res.saved);
                assertEquals(0, res.failed);
                assertEquals(jia + "/e2e_1.png", engine.snapshot(20).items.get(0).remotePath);
            }

            // 4. Write to readonly share -> fails cleanly with ACCESS_DENIED, saved stays 1, retry on writable share succeeds.
            try (JdbcTransferStore reopened = new JdbcTransferStore(dbFile)) {
                TransferEngine engine = new TransferEngine(reopened, 0L);
                engine.enqueue(903L, 903L, jia, "e2e_3.png", "u3", "u3", t0 + 6000);
                try (SmbComputer ro = SmbComputer.open("127.0.0.1", smbPort, javax.net.SocketFactory.getDefault(),
                        "readonly", smbShareRoot, smbUser, "synthetic".toCharArray(), "")) {
                    TransferEngine.FlushResult roRes = engine.flush(t0 + 6000, opener, ro, null);
                    assertEquals(0, roRes.saved);
                    assertEquals(1, roRes.failed);
                    assertEquals(1, engine.snapshot(20).failed);
                    assertEquals(1, engine.snapshot(20).saved);
                }
                assertEquals(1, engine.retryFailed(t0 + 7000));
                try (SmbComputer rw = SmbComputer.open("127.0.0.1", smbPort, javax.net.SocketFactory.getDefault(),
                        "images", smbShareRoot, smbUser, "synthetic".toCharArray(), "")) {
                    TransferEngine.FlushResult okRes = engine.flush(t0 + 7000, opener, rw, null);
                    assertEquals(1, okRes.saved);
                    assertEquals(0, okRes.failed);
                    assertEquals(2, engine.snapshot(20).saved);
                }
            }

            // 5. DEA-999 A/B/C multi-copy over real smbd: A already saved, B & C queued offline, restart, drop-after-write retry.
            try (JdbcTransferStore store = new JdbcTransferStore(dbFile);
                 SmbComputer rw = SmbComputer.open("127.0.0.1", smbPort, javax.net.SocketFactory.getDefault(),
                         "images", smbShareRoot, smbUser, "synthetic".toCharArray(), "")) {
                TransferEngine engine = new TransferEngine(store, 0L);
                engine.enqueue(1001L, 1000L, "A", "1.png", "um", "um", t0 + 8000);
                assertEquals(1, engine.flush(t0 + 8000, opener, rw, null).saved);
                // Queue B and C offline (before restart).
                engine.enqueue(1002L, 1000L, "B", "1.png", "um", "um", t0 + 8100);
                engine.enqueue(1003L, 1000L, "C", "1.png", "um", "um", t0 + 8200);
                assertEquals(2, engine.snapshot(20).waiting);
            }
            // Reopen after restart: write B, simulate lost ACK after writing C, then retry -> deduplicated in C, no 4th file.
            try (JdbcTransferStore reopened = new JdbcTransferStore(dbFile);
                 SmbComputer rw = SmbComputer.open("127.0.0.1", smbPort, javax.net.SocketFactory.getDefault(),
                         "images", smbShareRoot, smbUser, "synthetic".toCharArray(), "")) {
                TransferEngine engine = new TransferEngine(reopened, 0L);
                final boolean[] dropOnce = {true};
                TransferTarget dropOnC = (jobId, dir, name, sha, bytes, content) -> {
                    TransferTarget.WriteReceipt r = rw.writeVerified(jobId, dir, name, sha, bytes, content);
                    if ("C".equals(dir) && dropOnce[0]) {
                        dropOnce[0] = false;
                        throw new TransferTarget.TransferException(TransferTarget.FailureKind.OFFLINE, "写完后断线");
                    }
                    return r;
                };
                TransferEngine.FlushResult partial = engine.flush(t0 + 9000, opener, dropOnC, null);
                assertTrue(partial.offline);
                assertEquals(1, partial.saved);
                assertEquals(1, engine.snapshot(20).waiting);

                TransferEngine.FlushResult retry = engine.flush(t0 + 9500, opener, rw, null);
                assertFalse(retry.offline);
                assertEquals(1, retry.saved);
                assertEquals(0, retry.failed);
                assertEquals(5, engine.snapshot(20).saved);
                assertEquals("A/1.png", reopened.findByEntryId(1001L).remotePath);
                assertEquals("B/1.png", reopened.findByEntryId(1002L).remotePath);
                assertEquals("C/1.png", reopened.findByEntryId(1003L).remotePath);
            }
            if (!verifyDiskRoot.isEmpty()) {
                Path disk = Path.of(verifyDiskRoot);
                for (String dir : List.of("A", "B", "C")) {
                    Path file = disk.resolve(dir).resolve("1.png");
                    assertTrue("Missing " + file, Files.isRegularFile(file));
                    assertArrayEquals(multi, Files.readAllBytes(file));
                    assertEquals(1L, Files.list(disk.resolve(dir)).count());
                }
            }
            System.out.println("TransferEngine + SmbComputer E2E Samba (including DEA-999 A/B/C) passed");
        } finally {
            Files.deleteIfExists(dbFile.toPath());
            Files.deleteIfExists(tmp);
        }
    }
}
