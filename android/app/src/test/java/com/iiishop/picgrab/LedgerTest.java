package com.iiishop.picgrab;

import static org.junit.Assert.*;
import java.sql.*;
import org.junit.*;

public class LedgerTest {
    private Connection db;

    @Before public void open() throws Exception {
        db = DriverManager.getConnection("jdbc:sqlite::memory:");
        for (String sql : Ledger.SCHEMA) execute(sql);
    }

    @After public void close() throws Exception { db.close(); }

    private int execute(String sql, Object... values) throws SQLException {
        try (PreparedStatement s = db.prepareStatement(sql)) {
            for (int i = 0; i < values.length; i++) s.setObject(i + 1, values[i]);
            return s.executeUpdate();
        }
    }

    private int first(String sql, int id) throws SQLException {
        try (PreparedStatement s = db.prepareStatement(sql)) {
            s.setInt(1, id);
            try (ResultSet rows = s.executeQuery()) {
                return rows.next() ? rows.getInt(1) : -1;
            }
        }
    }

    @Test public void windowsAndPendingOverlap() throws Exception {
        Scan initial = Scan.initialize(121999, 240123);
        assertEquals(120000, initial.from);
        assertEquals(240123, initial.watermark);
        assertEquals(180123, Scan.boot(initial.from, initial.watermark, 300000).from);
        Scan event = Scan.event(initial.from, initial.watermark, 300000);
        assertEquals(240123, event.watermark);
        assertEquals(Scan.Commit.NONE, event.commit);
        assertEquals(Scan.Commit.WATERMARK, initial.commit);
        assertEquals(220000, Scan.added(220, 5));
        assertEquals(220000, Scan.added(0, 220));
        ShaftSession rows = new ShaftSession();
        rows.finishBaseline();
        assertFalse(rows.accept(1, ShaftSession.OWNER, ShaftSession.DIRECTORY, "a_1.jpg", true, 1));
        assertTrue(rows.accept(1, ShaftSession.OWNER, ShaftSession.DIRECTORY, "a_1.jpg", false, 1));
        assertEquals(1, discover());
        assertEquals(0, discover());
        assertEquals(1, first(Ledger.LEGACY_INBOX, 0));
    }

    private int discover() throws SQLException {
        return execute(Ledger.DISCOVER, 1,"uri","a_1.jpg",10,20,220000,300000);
    }

    @Test public void settingsOnlyScanEarlierAndKeepWatermark() {
        Scan earlier = Scan.change(120000, 240123, 65000);
        assertEquals(60000, earlier.from);
        assertEquals(120000, earlier.to);
        assertEquals(240123, earlier.watermark);
        assertEquals(Scan.Commit.INITIAL_ONLY, earlier.commit);
        assertFalse(Scan.change(120000,240123,120999).scan);
        Scan later = Scan.change(120000,240123,300001);
        assertFalse(later.scan);
        assertEquals(240123, later.watermark);
        assertEquals(300000, Scan.boot(later.initial, later.watermark, 310000).from);
    }

    @Test public void exclusionsArchiveUndoAndFolderOrder() throws Exception {
        execute("INSERT INTO themes VALUES (1,'A','a',1),(2,'B','b',2)");
        execute("INSERT INTO subfolders VALUES (1,1,'X','x',5),(2,1,'Y','y',9),(3,2,'X','x',6)");
        assertEquals(2, first(Ledger.FOLDERS, 1));
        assertThrows(SQLException.class, () -> execute("INSERT INTO themes VALUES (3,'a','a',2)"));
        discover();
        execute(Ledger.EXCLUDE,1,1,10);
        assertEquals(-1, first(Ledger.LEGACY_INBOX,1));
        assertEquals(1, first(Ledger.LEGACY_INBOX,2));
        execute(Ledger.UNEXCLUDE,1,1);
        assertEquals(1, first(Ledger.LEGACY_INBOX,1));
        execute(Ledger.ASSIGN,1,"copy",1);
        assertEquals(0, discover());
        for (int i = 0; i <= 2; i++) assertEquals(-1, first(Ledger.LEGACY_INBOX,i));
        assertEquals(1, first(Ledger.LEGACY_ARCHIVED,1));
        execute(Ledger.UNASSIGN,1);
        assertEquals(1, first(Ledger.LEGACY_INBOX,2));
    }

    @Test public void upgradePreservesLegacyIdsAndRegistersEveryNewChild() throws Exception {
        execute("PRAGMA foreign_keys=ON");
        execute("INSERT INTO themes VALUES(7,'收藏','收藏',1)");
        execute("INSERT INTO subfolders VALUES(7,7,'角色','角色',2)");
        discover();
        execute(Ledger.ASSIGN,7,"copy",1);
        for (String sql : Ledger.DIRECTORY_V2) execute(sql);
        assertEquals(1, first(Ledger.LEGACY_ARCHIVED,7));
        int parent = first(Ledger.THEMES + "WHERE t.subfolder_id=?",7);
        assertTrue(parent > 7);
        execute("INSERT INTO subfolders VALUES(8,?,'甲','甲',3)",parent);
        int theme = first(Ledger.THEMES + "WHERE t.subfolder_id=?",8);
        execute("INSERT INTO subfolders VALUES(9,?,'立绘','立绘',4)",theme);
        assertEquals(9, first(Ledger.FOLDERS,theme));
        try (Statement s = db.createStatement();
             ResultSet rows = s.executeQuery(Ledger.PATH.replace("?", "9"))) {
            assertTrue(rows.next());
            assertEquals("收藏/角色/甲/立绘", rows.getString(1));
        }
    }

    @Test public void v2MigrationKeepsReferencesAndCopies() throws Exception {
        execute("PRAGMA foreign_keys=ON");
        execute("INSERT INTO themes VALUES(7,'甲','甲',1)");
        for (String sql : Ledger.DIRECTORY_V2) execute(sql);
        execute("INSERT INTO subfolders VALUES(42,7,'头像','头像',2)");
        discover();
        execute(Ledger.ASSIGN,42,"copy",1);
        execute(Ledger.EXCLUDE,1,7,99);
        execute("INSERT INTO transfers VALUES(1,'pending',0)");
        for (String sql : Ledger.DIRECTORY_V3) execute(sql);
        assertEquals(8, first("SELECT assigned_directory_id FROM photos WHERE stored_uri='copy' AND media_id=?",1));
        assertEquals(99, first("SELECT excluded_at_ms FROM photo_theme_exclusions WHERE media_id=?",1));
        assertEquals(0, first("SELECT undo FROM transfers WHERE media_id=?",1));
        assertEquals(0, first("SELECT count(*) FROM pragma_foreign_key_check WHERE ?=1",1));
    }

    @Test public void v3ToV4MigrationAndMultiCopyNonResurrection() throws Exception {
        execute("PRAGMA foreign_keys=ON");
        execute("INSERT INTO themes VALUES(7,'甲','甲',1)");
        for (String sql : Ledger.DIRECTORY_V2) execute(sql);
        execute("INSERT INTO subfolders VALUES(42,7,'头像','头像',2)");
        discover();
        execute(Ledger.ASSIGN,42,"copy",1);
        execute(Ledger.EXCLUDE,1,7,99);
        execute("INSERT INTO transfers VALUES(1,'pending',0)");
        for (String sql : Ledger.DIRECTORY_V3) execute(sql);
        execute("UPDATE themes SET sort_count=3 WHERE id=8");
        execute("INSERT INTO root_deferrals VALUES(1,123)");
        execute("INSERT INTO location_changes VALUES(1)");
        for (String sql : Ledger.ENTRY_V4) execute(sql);

        assertEquals(1, first("SELECT entry_id FROM photos WHERE media_id=?", 1));
        assertEquals(8, first("SELECT assigned_directory_id FROM photos WHERE entry_id=?", 1));
        assertEquals(3, first("SELECT sort_count FROM themes WHERE id=?", 8));
        assertEquals(99, first("SELECT excluded_at_ms FROM photo_theme_exclusions WHERE media_id=?", 1));
        assertEquals(0, first("SELECT undo FROM transfers WHERE entry_id=?", 1));
        assertEquals(123, first("SELECT deferred_at_ms FROM root_deferrals WHERE entry_id=?", 1));
        assertEquals(1, first("SELECT entry_id FROM location_changes WHERE entry_id=?", 1));
        assertEquals(0, first("SELECT count(*) FROM pragma_foreign_key_check WHERE ?=1", 1));

        // Duplicate twice in root -> 3 entries sharing media_id=1.
        execute(Ledger.DUPLICATE_ENTRY, 1, "uri", "a_1.jpg", 10, 20, 220000, 300001, null, 300001);
        execute(Ledger.DUPLICATE_ENTRY, 1, "uri", "a_1.jpg", 10, 20, 220000, 300002, null, 300002);
        assertEquals(3, first("SELECT count(*) FROM photos WHERE media_id=? AND deleted_at_ms IS NULL", 1));
        assertEquals(2, first("SELECT count(*) FROM photos WHERE assigned_directory_id IS NULL AND media_id=?", 1));

        // Soft-delete all 3 entries -> directory count drops to 0 and rescan never resurrects.
        execute("UPDATE photos SET deleted_at_ms=400000 WHERE media_id=?", 1);
        assertEquals(0, first("SELECT count(*) FROM photos WHERE assigned_directory_id=? AND deleted_at_ms IS NULL", 8));
        assertEquals(0, execute(Ledger.DISCOVER_MEDIA, 1, "uri", "a_1.jpg", 10, 20, 220000, 500000));
        assertEquals(0, first("SELECT count(*) FROM photos WHERE deleted_at_ms IS NULL AND media_id=?", 1));
    }

    @Test public void pathSafety() {
        assertEquals("青", Ledger.name(" 青 "));
        for (String name : new String[]{" ", ".", "..", "a..b", "a/b", "a\\b", "a:b"})
            assertThrows(IllegalArgumentException.class, () -> Ledger.name(name));
    }

    @Test public void failedScanRollsBackPhotosAndWatermark() throws Exception {
        execute(Ledger.CONFIG, 60000, 120000);
        db.setAutoCommit(false);
        discover();
        execute(Ledger.CONFIG, 60000, 240000);
        db.rollback();
        assertEquals(-1, first(Ledger.LEGACY_INBOX,0));
        assertEquals(120000, first("SELECT last_scan_end_ms FROM app_config WHERE id=?",1));
    }

    @Test public void onlyWholeSecondsInsideClosedIntervalQualify() {
        Scan boot = Scan.boot(0, 240123, 300100);
        assertFalse(boot.includes(180000));
        assertTrue(boot.includes(181000));
        assertTrue(boot.includes(300000));
        assertFalse(boot.includes(301000));
        Scan earlier = Scan.change(120000, 240123, 60000);
        assertTrue(earlier.includes(60000));
        assertTrue(earlier.includes(120000));
        assertFalse(Scan.change(120000, 240123, 120000).includes(120000));
    }
}
