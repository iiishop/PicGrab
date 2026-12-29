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
                    rs.getString("last_error_code"), rs.getString("phone_relative_dir"));
        }

        @Override public TransferEngine.Job findByMediaId(long mediaId) {
            try (PreparedStatement ps = db.prepareStatement("SELECT * FROM transfer_jobs WHERE media_id=?")) {
                ps.setLong(1, mediaId);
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
                    "job_id,media_id,relative_dir,file_name,stored_uri,source_uri,sha256,size_bytes," +
                    "state,eligible_at_ms,created_at_ms,updated_at_ms,attempts,remote_path,last_error,last_error_code,phone_relative_dir) " +
                    "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")) {
                ps.setString(1, j.jobId);
                ps.setLong(2, j.mediaId);
                ps.setString(3, j.relativeDir);
                ps.setString(4, j.fileName);
                ps.setString(5, j.storedUri);
                ps.setString(6, j.sourceUri);
                ps.setString(7, j.sha256);
                ps.setLong(8, j.sizeBytes);
                ps.setString(9, j.state);
                ps.setLong(10, j.eligibleAtMs);
                ps.setLong(11, j.createdAtMs);
                ps.setLong(12, j.updatedAtMs);
                ps.setInt(13, j.attempts);
                ps.setString(14, j.remotePath);
                ps.setString(15, j.lastError);
                ps.setString(16, j.lastErrorCode);
                ps.setString(17, j.phoneRelativeDir);
                ps.executeUpdate();
            } catch (SQLException e) {
                throw new RuntimeException(e);
            }
        }

        @Override public int deleteWaitingByMediaId(long mediaId) {
            try (PreparedStatement ps = db.prepareStatement(
                    "DELETE FROM transfer_jobs WHERE media_id=? AND state IN ('waiting','failed')")) {
                ps.setLong(1, mediaId);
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
                    "SELECT * FROM transfer_jobs WHERE state='waiting' AND eligible_at_ms<=? " +
                    "ORDER BY created_at_ms ASC, media_id ASC")) {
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
                        "SELECT * FROM transfer_jobs ORDER BY updated_at_ms DESC, media_id DESC LIMIT ?")) {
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
                assertEquals("sending", store.findByMediaId(1).state);
                throw new TransferTarget.TransferException(TransferTarget.FailureKind.OFFLINE, "离线");
            },null).offline);
            assertEquals("甲/旧",store.findByMediaId(1).relativeDir);
            engine.updatePhoneLocation(1,"甲/新","c",14);
            assertEquals(jobId,store.findByMediaId(1).jobId);
            assertNull(store.findByMediaId(1).sha256);
            assertFalse(engine.hasEligibleWaiting(23));
            engine.enqueue(2,"乙","b.png","b","src2",0);
            store.markFailed(store.findByMediaId(2).jobId,"失败","IO_ERROR",2);
            engine.updatePhoneLocation(2,null,null,15);
            assertNull(store.findByMediaId(2));
        }
        try (JdbcTransferStore store = new JdbcTransferStore(db)) {
            TransferEngine engine = new TransferEngine(store, 10);
            assertEquals(1,engine.flush(24,opener,target,null).saved);
            engine.updatePhoneLocation(1,"乙","d",25);
            assertEquals(0,engine.flush(50,opener,target,null).attempted);
            assertEquals("甲/新/a.png",store.findByMediaId(1).remotePath);
            assertEquals("乙",store.findByMediaId(1).phoneRelativeDir);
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
            assertEquals("乙/末/头像",store.findByMediaId(2).relativeDir);
            store.markSending(job,6);
            engine.updatePhoneLocation(2,null,null,7);
            engine.recoverOnBoot(8);
            assertNull(store.findByMediaId(2));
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
            TransferEngine.Job job = store.findByMediaId(1);
            assertEquals("saved",job.state);
            assertEquals("甲/a.png",job.remotePath);
            assertEquals("乙",job.phoneRelativeDir);
            engine.updatePhoneLocation(1,null,null,4);
            assertEquals("",store.findByMediaId(1).phoneRelativeDir);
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
                if (store.findByMediaId(1L).sizeBytes > 0) return denied.open(copy, source);
                return new ByteArrayInputStream(new byte[]{1});
            }, target, null);
            assertEquals(0, engine.snapshot(10).saved);
            assertEquals(1, engine.snapshot(10).failed);
            assertEquals("SOURCE_MISSING", store.findByMediaId(1L).lastErrorCode);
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

    /**
     * End-to-end integration harness run inside an isolated Samba namespace (127.0.0.1:1445):
     * real on-disk SQLite TransferEngine (across restart) + real SmbComputer + real smbd.
     */
    public static void main(String[] args) throws Exception {
        Path tmp = Files.createTempDirectory("picgrab-e2e-queue-");
        File dbFile = tmp.resolve("transfer_queue.db").toFile();
        try {
            String jia = "收藏/角色/甲/立绘";
            String yi = "收藏/角色/乙/立绘";
            byte[] img1 = "e2e-synthetic-alpha-image-payload".getBytes(StandardCharsets.UTF_8);
            byte[] img2 = "e2e-synthetic-beta-undone-payload".getBytes(StandardCharsets.UTF_8);
            byte[] img3 = "e2e-synthetic-gamma-denied-payload".getBytes(StandardCharsets.UTF_8);
            Map<String, byte[]> local = new HashMap<>();
            local.put("u1", img1);
            local.put("u2", img2);
            local.put("u3", img3);
            TransferTarget.ContentOpener opener = (s, o) -> new ByteArrayInputStream(local.get(s));

            // 1. Read 4-level directories from real smbd.
            try (SmbComputer pc = SmbComputer.open("127.0.0.1", 1445, javax.net.SocketFactory.getDefault(),
                    "images", "root", "root", "synthetic".toCharArray(), "")) {
                List<String> dirs = pc.listDirectories();
                assertTrue(dirs.containsAll(Arrays.asList(jia, yi)));
            }

            // 2. Offline sort 2 images into 甲/立绘, undo 1 within 3s, close DB (simulate restart).
            long t0 = 5_000_000L;
            try (JdbcTransferStore store = new JdbcTransferStore(dbFile)) {
                TransferEngine engine = new TransferEngine(store, 3500L);
                engine.enqueue(901L, jia, "e2e_1.png", "u1", "u1", t0);
                engine.enqueue(902L, jia, "e2e_2.png", "u2", "u2", t0 + 500);
                assertTrue(engine.cancelForUndo(902L));
                assertEquals(1, engine.snapshot(20).waiting);
            }

            // 3. Reopen DB after restart, connect to real smbd, flush -> strictly 1 verified file in 甲/立绘.
            try (JdbcTransferStore reopened = new JdbcTransferStore(dbFile);
                 SmbComputer pc = SmbComputer.open("127.0.0.1", 1445, javax.net.SocketFactory.getDefault(),
                         "images", "root", "root", "synthetic".toCharArray(), "")) {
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
                engine.enqueue(903L, jia, "e2e_3.png", "u3", "u3", t0 + 6000);
                try (SmbComputer ro = SmbComputer.open("127.0.0.1", 1445, javax.net.SocketFactory.getDefault(),
                        "readonly", "root", "root", "synthetic".toCharArray(), "")) {
                    TransferEngine.FlushResult roRes = engine.flush(t0 + 6000, opener, ro, null);
                    assertEquals(0, roRes.saved);
                    assertEquals(1, roRes.failed);
                    assertEquals(1, engine.snapshot(20).failed);
                    assertEquals(1, engine.snapshot(20).saved);
                }
                assertEquals(1, engine.retryFailed(t0 + 7000));
                try (SmbComputer rw = SmbComputer.open("127.0.0.1", 1445, javax.net.SocketFactory.getDefault(),
                        "images", "root", "root", "synthetic".toCharArray(), "")) {
                    TransferEngine.FlushResult okRes = engine.flush(t0 + 7000, opener, rw, null);
                    assertEquals(1, okRes.saved);
                    assertEquals(0, okRes.failed);
                    assertEquals(2, engine.snapshot(20).saved);
                }
            }
            System.out.println("TransferEngine + SmbComputer E2E Samba passed");
        } finally {
            Files.deleteIfExists(dbFile.toPath());
            Files.deleteIfExists(tmp);
        }
    }
}
