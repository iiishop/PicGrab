package com.iiishop.picgrab;

import static org.junit.Assert.*;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.ContextWrapper;
import android.database.sqlite.SQLiteDatabase;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.provider.MediaStore.Images.Media;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
@SdkSuppress(minSdkVersion = 29)
public class DirectoryTest {
    private final Context app = InstrumentationRegistry.getInstrumentation().getTargetContext();
    private final ContentResolver resolver = app.getContentResolver();
    private final List<Uri> fixtures = new ArrayList<>();

    private Uri image(String path) throws Exception {
        return image(path, 0);
    }

    private Uri image(String path, int color) throws Exception {
        ContentValues values = new ContentValues();
        values.put(Media.DISPLAY_NAME, "directory-test.png");
        values.put(Media.MIME_TYPE, "image/png");
        values.put(Media.RELATIVE_PATH, path);
        values.put(Media.IS_PENDING, 1);
        Uri uri = resolver.insert(Media.EXTERNAL_CONTENT_URI, values);
        assertNotNull(uri);
        fixtures.add(uri);
        try (OutputStream out = resolver.openOutputStream(uri)) {
            Bitmap bitmap = Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888);
            bitmap.eraseColor(color);
            assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG, 100, out));
        }
        ContentValues publish = new ContentValues();
        publish.put(Media.IS_PENDING, 0);
        assertEquals(1, resolver.update(uri, publish, null, null));
        return uri;
    }

    private boolean exists(Uri uri) {
        try (android.database.Cursor rows = resolver.query(Media.EXTERNAL_CONTENT_URI, new String[]{Media._ID},
                Media._ID + "=?", new String[]{uri.getLastPathSegment()}, null)) {
            return rows.moveToFirst();
        }
    }

    private void readable(Uri uri) throws Exception {
        try (InputStream in = resolver.openInputStream(uri)) {
            assertEquals(8, BitmapFactory.decodeStream(in).getWidth());
        }
    }

    private Uri copy(PhotoStore store, String id) throws Exception {
        Uri uri = Uri.parse(store.one(Ledger.PHOTO + "WHERE entry_id=?", id).getString("storedUri"));
        if (!"file".equals(uri.getScheme())) fixtures.add(uri);
        readable(uri);
        return uri;
    }

    @Test public void upgradeSavedQueueAndReplayPhoneChangeBeforeFlush() throws Exception {
        File dir = Files.createTempDirectory(app.getCacheDir().toPath(), "queue-").toFile();
        Context isolated = new ContextWrapper(app) {
            @Override public File getNoBackupFilesDir() { return dir; }
        };
        File queue = new File(dir, "transfer_queue.db");
        try {
            try (SQLiteDatabase db = SQLiteDatabase.openOrCreateDatabase(queue, null)) {
                db.execSQL(TransferLedger.SCHEMA_V2.replace(",phone_relative_dir TEXT", ""));
                db.execSQL("INSERT INTO transfer_jobs(job_id,media_id,relative_dir,file_name,source_uri,state," +
                        "eligible_at_ms,created_at_ms,updated_at_ms,remote_path) VALUES('j',1,'甲','a.png'," +
                        "'src','saved',0,0,0,'甲/a.png')");
                db.setVersion(1);
            }
            try (PhotoStore photos = new PhotoStore(isolated)) {
                photos.createDirectory(null, "乙");
                long entryId = photos.registerDiscovered(1, "src", "a.png", 1, 1, 1, 1);
                assertEquals(1L, entryId);
                photos.db().execSQL(Ledger.MOVE, new Object[]{1, 1, "copy", entryId});
                photos.db().execSQL("INSERT INTO location_changes VALUES(?)", new Object[]{entryId});
            }
            try (TransferHub hub = new TransferHub(isolated)) {
                assertNull(hub.snapshot(1).items.get(0).phoneRelativeDir);
                assertEquals(0, hub.flush((job,path,name,h,n,in) -> {
                    throw new AssertionError("已传文件不应重传");
                }, null).attempted);
                TransferEngine.Job saved = hub.snapshot(1).items.get(0);
                assertEquals("saved", saved.state);
                assertEquals("甲/a.png", saved.remotePath);
                assertEquals("乙", saved.phoneRelativeDir);
            }
        } finally {
            SQLiteDatabase.deleteDatabase(new File(dir, "picgrab.db"));
            SQLiteDatabase.deleteDatabase(queue);
            dir.delete();
        }
    }

    @Test public void directChildDropUndoRetargetAndReopenOffline() throws Exception {
        File dir = Files.createTempDirectory(app.getCacheDir().toPath(), "drop-").toFile();
        Context isolated = new ContextWrapper(app) {
            @Override public File getNoBackupFilesDir() { return dir; }
        };
        try {
            Uri a = image("Pictures/", 0xffff0000), b = image("Pictures/", 0xff0000ff);
            String first, second, left, right, avatar, other;
            try (PhotoStore store = new PhotoStore(isolated); TransferHub hub = new TransferHub(isolated)) {
                Archives archives = new Archives(isolated, store, hub);
                first = Long.toString(store.registerDiscovered(
                        Long.parseLong(a.getLastPathSegment()), a.toString(), "one.png", 8, 8, 1, 1));
                second = Long.toString(store.registerDiscovered(
                        Long.parseLong(b.getLastPathSegment()), b.toString(), "two.png", 8, 8, 1, 1));
                left = store.createDirectory(null, "甲").getString("id");
                right = store.createDirectory(null, "乙").getString("id");
                avatar = store.createDirectory(left, "头像").getString("id");
                other = store.createDirectory(right, "头像").getString("id");
                archives.sort(first, left);
                copy(store, first);
                assertThrows(IllegalArgumentException.class, () -> archives.sort(second, avatar, right));
                archives.sort(second, avatar, left);
                Uri previous = copy(store, second);
                assertEquals(1, store.directory(left).getInt("sortCount"));
                assertEquals(1, store.directory(left).getInt("photoCount"));
                assertEquals(2, hub.snapshot(10).waiting);
                assertThrows(IllegalArgumentException.class,
                        () -> archives.undoMove(second, avatar, null, false, avatar, right));
                archives.undoMove(second, avatar, null, false, avatar, left);
                assertFalse(exists(previous));
                assertEquals(1, store.state(true).getJSONArray("photos").length());
                assertEquals(0, store.directory(avatar).getInt("sortCount"));
                assertEquals(1, hub.snapshot(10).waiting);
                archives.sort(second, other, right);
                copy(store, second);
            }
            try (PhotoStore store = new PhotoStore(isolated); TransferHub hub = new TransferHub(isolated)) {
                new Archives(isolated, store, hub).recover();
                assertEquals(1, store.directory(left).getInt("photoCount"));
                assertEquals(0, store.directory(avatar).getInt("photoCount"));
                assertEquals(0, store.directory(right).getInt("sortCount"));
                assertEquals(1, store.directory(other).getInt("photoCount"));
                assertEquals(1, store.directory(other).getInt("sortCount"));
                assertEquals(2, hub.snapshot(10).waiting);
                List<String> paths = new ArrayList<>();
                try (TransferStore queue = new TransferStore(isolated)) {
                    queue.getWritableDatabase().execSQL("UPDATE transfer_jobs SET eligible_at_ms=0");
                    TransferTarget receiver = (job, path, name, hash, size, in) -> {
                        int color = BitmapFactory.decodeStream(in).getPixel(0, 0);
                        assertEquals("甲".equals(path) ? 0xffff0000 : 0xff0000ff, color);
                        paths.add(path);
                        return new TransferTarget.WriteReceipt(true, path + "/" + name, false, size);
                    };
                    assertEquals(2, hub.flush(receiver, null).saved);
                    assertEquals(0, hub.flush(receiver, null).saved);
                    assertEquals(2, paths.size());
                    assertTrue(paths.contains("甲") && paths.contains("乙/头像"));
                    assertEquals(2, hub.snapshot(10).saved);
                }
            }
        } finally {
            for (Uri uri : fixtures) if (exists(uri)) resolver.delete(uri, null, null);
            SQLiteDatabase.deleteDatabase(new File(dir, "picgrab.db"));
            SQLiteDatabase.deleteDatabase(new File(dir, "transfer_queue.db"));
            dir.delete();
        }
    }

    @Test public void twoPhotosMoveBackUndoAndReopenWithoutOriginal() throws Exception {
        File dir = Files.createTempDirectory(app.getCacheDir().toPath(), "moves-").toFile();
        Context isolated = new ContextWrapper(app) {
            @Override public File getNoBackupFilesDir() { return dir; }
        };
        try {
            Uri a = image("Pictures/"), b = image("Pictures/");
            String id, second;
            String top, child;
            try (PhotoStore store = new PhotoStore(isolated); TransferHub hub = new TransferHub(isolated)) {
                Archives archives = new Archives(isolated, store, hub);
                id = Long.toString(store.registerDiscovered(
                        Long.parseLong(a.getLastPathSegment()), a.toString(), "fixture.png", 8, 8, 1, 1));
                second = Long.toString(store.registerDiscovered(
                        Long.parseLong(b.getLastPathSegment()), b.toString(), "fixture.png", 8, 8, 1, 1));
                top = store.createDirectory(null, "甲").getString("id");
                archives.defer(id, true);
                assertEquals(1, store.state(true).getInt("deferredCount"));
                assertEquals(1, store.state(true).getJSONArray("photos").length());
                assertEquals(2, store.directoryPhotos(null, true).getJSONArray("photos").length());
                assertTrue(archives.sort(id, top).getBoolean("wasDeferred"));
                archives.undoMove(id, top, null, true, top);
                assertEquals(0, store.directory(top).getInt("sortCount"));
                assertEquals(1, store.state(true).getInt("deferredCount"));
                archives.defer(id, false);
                archives.sort(id, top);
                archives.sort(second, top);
                assertEquals(2, store.directory(top).getInt("photoCount"));
                Uri before = copy(store, id);
                assertEquals(1, resolver.delete(a, null, null));
                child = store.createDirectory(top, "头像").getString("id");
                archives.sort(id, child);
                assertFalse(exists(before));
                Uri nested = copy(store, id);
                assertFalse(archives.back(id).getBoolean("countedSort"));
                assertFalse(exists(nested));
                assertThrows(IllegalArgumentException.class, () -> archives.undoMove(id, child, top, false, child));
                archives.undoMove(id, top, child, false, null);
                copy(store, id);
                assertEquals(2, store.directory(top).getInt("sortCount"));
                assertEquals(1, store.directory(child).getInt("sortCount"));
                assertEquals(2, hub.snapshot(10).waiting);
            }
            try (PhotoStore store = new PhotoStore(isolated); TransferHub hub = new TransferHub(isolated)) {
                Archives archives = new Archives(isolated, store, hub);
                archives.recover();
                assertEquals(1, store.directory(top).getInt("photoCount"));
                assertEquals(1, store.directory(child).getInt("photoCount"));
                try (TransferStore queue = new TransferStore(isolated)) {
                    assertEquals("甲/头像", queue.findByEntryId(Long.parseLong(id)).relativeDir);
                }
                for (int mode : new int[]{0, 2}) {
                    Uri orphan = image("Pictures/PicGrab/甲/");
                    store.db().execSQL("INSERT INTO transfers VALUES(?,?,?)", new Object[]{id, orphan.toString(), mode});
                    archives.recover();
                    assertFalse(exists(orphan));
                    copy(store, id);
                }
                archives.undoMove(id, child, top, false, child);
                assertEquals(0, store.directory(child).getInt("sortCount"));
                archives.back(id);
                Uri root = copy(store, id);
                try (android.database.Cursor c = resolver.query(root, new String[]{Media.RELATIVE_PATH}, null, null, null)) {
                    assertTrue(c.moveToFirst());
                    assertEquals("Pictures/PicGrab/", c.getString(0));
                }
                long now = System.currentTimeMillis();
                store.apply(Scan.boot(now, now, now), null);
                assertEquals(1, store.state(true).getJSONArray("photos").length());
                assertEquals(1, hub.snapshot(10).waiting);
                archives.sort(id, top);
                assertFalse(exists(root));
                copy(store, id);
                archives.back(second);
                assertTrue(store.one(Ledger.PHOTO + "WHERE entry_id=?", second).isNull("storedUri"));
                readable(b);
                assertEquals(1, hub.snapshot(10).waiting);
                assertEquals(0, store.list("SELECT * FROM transfers").length());

                // A crash after returning to root can outlive the original.
                Uri last = image("Pictures/PicGrab/甲/");
                store.db().execSQL("INSERT INTO transfers VALUES(?,?,1)", new Object[]{second, last.toString()});
                assertEquals(1, resolver.delete(b, null, null));
                archives.recover();
                copy(store, second);
                assertFalse(exists(last));
                assertEquals(0, store.list("SELECT * FROM transfers").length());
            }
        } finally {
            for (Uri uri : fixtures) if (exists(uri)) resolver.delete(uri, null, null);
            SQLiteDatabase.deleteDatabase(new File(dir, "picgrab.db"));
            SQLiteDatabase.deleteDatabase(new File(dir, "transfer_queue.db"));
            dir.delete();
        }
    }

    @Test public void upgradeImportArchiveAndReopen() throws Exception {
        File dir = Files.createTempDirectory(app.getCacheDir().toPath(), "directory-").toFile();
        Context isolated = new ContextWrapper(app) {
            @Override public File getNoBackupFilesDir() { return dir; }
        };
        File file = new File(dir, "picgrab.db");
        try {
            Uri original = image("Pictures/");
            Uri old = image("Pictures/PicGrab/旧/立绘/");
            try (SQLiteDatabase db = SQLiteDatabase.openOrCreateDatabase(file, null)) {
                db.setForeignKeyConstraintsEnabled(true);
                for (String sql : Ledger.SCHEMA) db.execSQL(sql);
                db.execSQL("INSERT INTO themes VALUES(1,'旧','旧',1)");
                db.execSQL("INSERT INTO subfolders VALUES(1,1,'立绘','立绘',2)");
                db.execSQL("UPDATE app_config SET active_theme_id=1");
                for (int id = 1; id <= 3; id++)
                    db.execSQL(Ledger.DISCOVER, new Object[]{id, original.toString(), "fixture.png", 8, 8, 1, 1});
                db.execSQL(Ledger.ASSIGN, new Object[]{1, old.toString(), 1});
                db.execSQL(Ledger.EXCLUDE, new Object[]{2, 1, 1});
                db.setVersion(1);
            }
            String a = "收藏/角色/甲/立绘", b = "收藏/角色/乙/立绘";
            String folder;
            try (PhotoStore store = new PhotoStore(isolated)) {
                assertEquals(1, store.config().getInt("activeThemeId"));
                assertEquals("旧/立绘", store.relativePath("1"));
                assertEquals(old.toString(), store.one(Ledger.ARCHIVED, "1").getString("storedUri"));
                readable(old);
                assertEquals(1, store.list(Ledger.INBOX, "1").length());
                JSONArray paths = new JSONArray().put(a).put(b).put("旧/立绘");
                assertEquals(6, store.importDirectories(paths));
                assertEquals(0, store.importDirectories(paths));
                try {
                    store.importDirectories(new JSONArray().put("临时").put("非法/../逃逸"));
                    fail("Invalid path accepted");
                } catch (IllegalArgumentException expected) {
                    assertEquals(8, store.themes().length());
                }
                String parent = store.one(Ledger.THEMES + "WHERE t.name=?", "收藏/角色/甲").getString("id");
                assertEquals(2, store.list(Ledger.INBOX, parent).length());
                folder = store.one(Ledger.FOLDERS, parent).getString("id");
                assertEquals(a, store.relativePath(folder));
                Archives archive = new Archives(isolated, store);
                for (String id : new String[]{"2","3"}) {
                    archive.archive(id, folder);
                    Uri copy = Uri.parse(store.one(Ledger.PHOTO + "WHERE entry_id=?", id).getString("storedUri"));
                    fixtures.add(copy);
                    readable(copy);
                }
                archive.undo("3");
                assertFalse(exists(fixtures.get(3)));
                store.create(store.one(Ledger.THEMES + "WHERE t.name=?", a).getString("id"), "第五层");
            }
            try (PhotoStore store = new PhotoStore(isolated)) {
                assertEquals(1, store.list(Ledger.ARCHIVED, folder).length());
                assertEquals(2, store.one(Ledger.ARCHIVED, folder).getInt("mediaId"));
                assertEquals(0, store.list(Ledger.ARCHIVED,
                        store.one(Ledger.THEMES + "WHERE t.name=?", b).getString("subfolderId")).length());
                assertEquals(0, store.list("PRAGMA foreign_key_check").length());
                assertEquals(0, store.importDirectories(new JSONArray().put(a + "/第五层")));
                new Archives(isolated, store).undo("2");
                assertFalse(exists(fixtures.get(2)));
                assertEquals(1, store.list(Ledger.INBOX, "1").length());
                store.db().execSQL(Ledger.UNEXCLUDE, new Object[]{2, 1});
                assertEquals(2, store.list(Ledger.INBOX, "1").length());
                readable(original);
                readable(old);
            }
        } finally {
            for (Uri uri : fixtures) if (exists(uri)) resolver.delete(uri, null, null);
            SQLiteDatabase.deleteDatabase(file);
            dir.delete();
        }
    }

    @Test @SdkSuppress(minSdkVersion = 30)
    public void reconcileOutsideWindowAndPreserveCopy() throws Exception {
        File dir = Files.createTempDirectory(app.getCacheDir().toPath(), "inbox-").toFile();
        Context isolated = new ContextWrapper(app) {
            @Override public File getNoBackupFilesDir() { return dir; }
        };
        try {
            Uri a = image("Pictures/"), b = image("Pictures/");
            String mediaA = a.getLastPathSegment();
            String entryA, entryB;
            long now = System.currentTimeMillis();
            Scan event = Scan.event(now, now, now);
            try (PhotoStore store = new PhotoStore(isolated)) {
                store.create(null, "A");
                store.create("1", "B");
                entryA = Long.toString(store.registerDiscovered(
                        Long.parseLong(mediaA), a.toString(), "fixture.png", 8, 8, 1, 1));
                entryB = Long.toString(store.registerDiscovered(
                        Long.parseLong(b.getLastPathSegment()), b.toString(), "fixture.png", 8, 8, 1, 1));
                store.db().execSQL(Ledger.EXCLUDE, new Object[]{mediaA, 1, 1});
                store.apply(Scan.initialize(now, now), null);
                assertEquals(2, store.state(true).getJSONArray("photos").length());
                ContentValues trash = new ContentValues();
                trash.put(Media.IS_TRASHED, 1);
                assertEquals(1, resolver.update(a, trash, null, null));
                store.apply(event, new ArrayList<>());
                assertEquals(1, store.state(true).getJSONArray("photos").length());
                assertThrows(java.io.IOException.class, () -> new Archives(isolated, store).archive(entryA, "1"));
                assertEquals(0, store.list("SELECT * FROM transfers").length());
                readable(b);
                new Archives(isolated, store).archive(entryB, "1");
                Uri copy = Uri.parse(store.one(Ledger.ARCHIVED, "1").getString("storedUri"));
                fixtures.add(copy);
                assertEquals(1, resolver.delete(b, null, null));
                trash.put(Media.IS_TRASHED, 0);
                assertEquals(1, resolver.update(a, trash, null, null));
                store.apply(event, new ArrayList<>());
                store.apply(event, new ArrayList<>());
                assertEquals(1, store.state(true).getJSONArray("photos").length());
                store.db().execSQL("UPDATE app_config SET active_theme_id=1");
                assertEquals(0, store.inbox("1").length());
                assertEquals(1, store.state(true).getJSONArray("photos").length());
                store.db().execSQL("UPDATE app_config SET active_theme_id=NULL");
                assertEquals(1, resolver.delete(a, null, null));
            }
            try (PhotoStore store = new PhotoStore(isolated)) {
                store.apply(Scan.boot(now, now, now), null);
                assertEquals(0, store.state(true).getJSONArray("photos").length());
                readable(Uri.parse(store.one(Ledger.ARCHIVED, "1").getString("storedUri")));
            }
        } finally {
            for (Uri uri : fixtures) if (exists(uri)) resolver.delete(uri, null, null);
            SQLiteDatabase.deleteDatabase(new File(dir, "picgrab.db"));
            dir.delete();
        }
    }
    @Test public void folderTreeMovesAtomicallyAndReplaysCopiesAndQueue() throws Exception {
        File dir = Files.createTempDirectory(app.getCacheDir().toPath(), "tree-").toFile();
        Context isolated = new ContextWrapper(app) {
            @Override public File getNoBackupFilesDir() { return dir; }
        };
        try {
            Uri a = image("Pictures/", 0xffff0000), b = image("Pictures/", 0xff0000ff);
            String first, second;
            String source, parent, nested, empty, destination, leaf;
            Uri archived, existing;
            try (PhotoStore store = new PhotoStore(isolated); TransferHub hub = new TransferHub(isolated)) {
                Archives archives = new Archives(isolated, store, hub);
                first = Long.toString(store.registerDiscovered(
                        Long.parseLong(a.getLastPathSegment()), a.toString(), "same.png", 8, 8, 1, 1));
                second = Long.toString(store.registerDiscovered(
                        Long.parseLong(b.getLastPathSegment()), b.toString(), "same.png", 8, 8, 1, 1));
                source = store.createDirectory(null, "A").optString("id");
                nested = store.createDirectory(source, "X").optString("id");
                empty = store.createDirectory(nested, "空").optString("id");
                parent = store.createDirectory(null, "B").optString("id");
                archives.sort(first, source);
                archives.sort(first, nested);
                archived = copy(store, first);
                assertEquals(1, resolver.delete(a, null, null));
                assertThrows(IllegalArgumentException.class, () -> archives.moveDirectory(source, empty, null, null));
                store.db().execSQL("CREATE TEMP TRIGGER fail_move BEFORE UPDATE ON themes WHEN OLD.name='A/X' " +
                        "BEGIN SELECT RAISE(ABORT,'injected'); END");
                assertThrows(android.database.sqlite.SQLiteException.class,
                        () -> archives.moveDirectory(source, parent, null, null));
                assertEquals("A/X/空", store.directory(empty).optString("relativePath"));
                assertTrue(store.directory(source).isNull("parentId"));
                store.db().execSQL("DROP TRIGGER fail_move");
                archives.moveDirectory(source, parent, null, null);
                assertEquals("B/A/X/空", store.directory(empty).optString("relativePath"));
                assertEquals("B/A/X", hub.snapshot(1).items.get(0).relativeDir);
                archives.moveDirectory(source, null, null, null);
                assertTrue(store.directory(source).isNull("subfolderId"));
                destination = store.createDirectory(parent, "a").optString("id");
                leaf = store.createDirectory(destination, "x").optString("id");
                archives.sort(second, parent);
                archives.sort(second, destination);
                archives.sort(second, leaf);
                existing = copy(store, second);
                String token = archives.moveDirectory(source, parent, null, null)
                        .getJSONObject("conflict").getString("token");
                store.createDirectory(destination, "新增");
                assertTrue(archives.moveDirectory(source, parent, "replace", token).has("conflict"));
                assertEquals("A/X", store.directory(nested).optString("relativePath"));
                token = archives.moveDirectory(source, parent, null, null).getJSONObject("conflict").getString("token");
                // Stop immediately after the database commit, before either outbox has run.
                new DirectoryMove(store).apply(source, parent, "merge", token);
            }
            try (PhotoStore store = new PhotoStore(isolated); TransferHub hub = new TransferHub(isolated)) {
                Archives archives = new Archives(isolated, store, hub);
                archives.recover();
                assertEquals("B/a/x/空", store.directory(empty).optString("relativePath"));
                assertEquals(2, store.directory(leaf).optInt("photoCount"));
                assertEquals(2, hub.snapshot(10).waiting);
                for (TransferEngine.Job j : hub.snapshot(10).items) assertEquals("B/a/x", j.relativeDir);
                for (Uri uri : new Uri[]{archived, existing}) {
                    try (InputStream in = resolver.openInputStream(uri)) {
                        assertEquals(uri.equals(archived) ? 0xffff0000 : 0xff0000ff, BitmapFactory.decodeStream(in).getPixel(0, 0));
                    }
                    try (android.database.Cursor c = resolver.query(uri, new String[]{Media.RELATIVE_PATH}, null, null, null)) {
                        assertTrue(c.moveToFirst());
                        assertEquals("pictures/picgrab/b/a/x/", c.getString(0).toLowerCase(java.util.Locale.ROOT));
                    }
                }
                String old = store.createDirectory(null, "A").optString("id");
                String token = archives.moveDirectory(destination, null, null, null).getJSONObject("conflict").getString("token");
                String backup = archives.moveDirectory(destination, null, "replace", token).getString("backup");
                assertEquals(backup, store.directory(old).optString("relativePath"));
                assertEquals("a/x/空", store.directory(empty).optString("relativePath"));
                assertTrue(exists(b));
                // Make the offline jobs eligible without waiting on the undo timer.
                try (TransferStore queue = new TransferStore(isolated)) {
                    queue.getWritableDatabase().execSQL("UPDATE transfer_jobs SET eligible_at_ms=0");
                    assertEquals(1, hub.flush((job, path, name, hash, size, in) -> {
                        assertEquals("a/x", path);
                        assertEquals(8, BitmapFactory.decodeStream(in).getWidth());
                        archives.moveDirectory(destination, parent, null, null);
                        return new TransferTarget.WriteReceipt(true, path + "/" + name, false, size);
                    }, null).saved);
                    queue.getWritableDatabase().execSQL("UPDATE transfer_jobs SET eligible_at_ms=0");
                    assertEquals(1, hub.flush((job, path, name, hash, size, in) -> {
                        assertEquals("B/a/x", path);
                        return new TransferTarget.WriteReceipt(true, path + "/" + name, false, size);
                    }, null).saved);
                    assertEquals(2, hub.snapshot(10).saved);
                    for (TransferEngine.Job j : hub.snapshot(10).items) assertEquals("B/a/x", j.phoneRelativeDir);
                    assertEquals(0, hub.flush((job, path, name, hash, size, in) -> {
                        throw new AssertionError("unexpected duplicate");
                    }, null).attempted);
                }
                assertEquals(0, store.list("PRAGMA foreign_key_check").length());
            }
        } finally {
            for (Uri uri : fixtures) if (exists(uri)) resolver.delete(uri, null, null);
            SQLiteDatabase.deleteDatabase(new File(dir, "picgrab.db"));
            SQLiteDatabase.deleteDatabase(new File(dir, "transfer_queue.db"));
            dir.delete();
        }
    }

    private byte[] readBytes(Uri uri) throws Exception {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        try (InputStream in = "file".equals(uri.getScheme())
                ? new java.io.FileInputStream(new File(uri.getPath()))
                : resolver.openInputStream(uri)) {
            assertNotNull(in);
            byte[] buf = new byte[4096];
            for (int n; (n = in.read(buf)) != -1;) out.write(buf, 0, n);
        }
        return out.toByteArray();
    }

    private int galleryCount(String relativePath) {
        try (android.database.Cursor c = resolver.query(Media.EXTERNAL_CONTENT_URI, new String[]{Media._ID},
                Media.RELATIVE_PATH + "=?", new String[]{relativePath}, null)) {
            assertNotNull(c);
            return c.getCount();
        }
    }

    @Test public void copyTwiceToABCDeleteBUndoDeleteLastAndFolderMove() throws Exception {
        File dir = Files.createTempDirectory(app.getCacheDir().toPath(), "dea999-").toFile();
        Context isolated = new ContextWrapper(app) {
            @Override public File getNoBackupFilesDir() { return dir; }
        };
        try {
            ContentValues values = new ContentValues();
            values.put(Media.DISPLAY_NAME, "12345678_p0.png");
            values.put(Media.MIME_TYPE, "image/png");
            values.put(Media.RELATIVE_PATH, "Pictures/ShaftImages/");
            values.put(Media.IS_PENDING, 1);
            Uri orig = resolver.insert(Media.EXTERNAL_CONTENT_URI, values);
            assertNotNull(orig);
            fixtures.add(orig);
            try (OutputStream out = resolver.openOutputStream(orig)) {
                assertTrue(Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, out));
            }
            ContentValues publish = new ContentValues();
            publish.put(Media.IS_PENDING, 0);
            assertEquals(1, resolver.update(orig, publish, null, null));
            byte[] origBytes = readBytes(orig);
            int beforeShaftCount = galleryCount("Pictures/ShaftImages/");
            long now = System.currentTimeMillis();
            long origMediaId = Long.parseLong(orig.getLastPathSegment());

            String dirA, dirB, dirC, dirY, dirX, entryA, entryB, entryC;
            try (PhotoStore store = new PhotoStore(isolated); TransferHub hub = new TransferHub(isolated)) {
                Archives archives = new Archives(isolated, store, hub);
                store.apply(Scan.initialize(now - 120_000L, now + 60_000L), null);
                dirA = store.createDirectory(null, "A").getString("id");
                dirB = store.createDirectory(null, "B").getString("id");
                dirC = store.createDirectory(null, "C").getString("id");
                dirY = store.createDirectory(null, "Y").getString("id");
                dirX = store.createDirectory(null, "X").getString("id");

                entryA = Long.toString(store.registerDiscovered(
                        origMediaId, orig.toString(), "1.png", 8, 8, now - 10_000L, now));
                assertEquals(-1L, store.registerDiscovered(
                        origMediaId, orig.toString(), "1.png", 8, 8, now - 10_000L, now));
                archives.sort(entryA, dirA);
                Uri copyA = copy(store, entryA);

                // Duplicate twice to root (+ one extra copy to test undoDuplicate removes only that copy).
                int beforePicGrabCount = galleryCount("Pictures/PicGrab/");
                entryB = Long.toString(archives.duplicateToRoot(entryA).getLong("entryId"));
                entryC = Long.toString(archives.duplicateToRoot(entryA).getLong("entryId"));
                String extra = Long.toString(archives.duplicateToRoot(entryA).getLong("entryId"));
                assertEquals(1, store.directoryPhotos(dirA, false).getJSONArray("photos").length());
                assertEquals(beforeShaftCount, galleryCount("Pictures/ShaftImages/"));
                assertEquals(beforePicGrabCount, galleryCount("Pictures/PicGrab/"));
                assertEquals(1, hub.snapshot(20).waiting);

                // Undo only the extra copy; B and C stay in root.
                archives.undoDuplicate(extra);
                assertEquals(1, store.directoryPhotos(dirA, false).getJSONArray("photos").length());
                assertEquals(0, store.list(Ledger.PHOTO + "WHERE entry_id=?", extra).length());
                assertEquals(2, store.list(Ledger.ROOT + "AND media_id=?", Long.toString(origMediaId)).length());

                // Sort B and C independently -> 3 independent transfer jobs sharing mediaId!
                archives.sort(entryB, dirB);
                archives.sort(entryC, dirC);
                Uri copyB = copy(store, entryB);
                Uri copyC = copy(store, entryC);
                assertArrayEquals(origBytes, readBytes(copyA));
                assertArrayEquals(origBytes, readBytes(copyB));
                assertArrayEquals(origBytes, readBytes(copyC));
                assertEquals(3, hub.snapshot(20).waiting);

                // Real DEA-998 moveDirectory(X -> Y/X) with a fourth copy in X: only X's copy & job move!
                String entryX = Long.toString(archives.duplicateToRoot(entryA).getLong("entryId"));
                archives.sort(entryX, dirX);
                Uri copyX = copy(store, entryX);
                archives.moveDirectory(dirX, dirY, null, null);
                try (TransferStore ts = new TransferStore(isolated)) {
                    assertEquals("Y/X", ts.findByEntryId(Long.parseLong(entryX)).relativeDir);
                    assertEquals("A", ts.findByEntryId(Long.parseLong(entryA)).relativeDir);
                    assertEquals("B", ts.findByEntryId(Long.parseLong(entryB)).relativeDir);
                    assertEquals("C", ts.findByEntryId(Long.parseLong(entryC)).relativeDir);
                }
                assertArrayEquals(origBytes, readBytes(copyX));
                // Copy inside moved folder X can still be independently duplicated and deleted!
                String entryFromMoved = Long.toString(archives.duplicateToRoot(entryX).getLong("entryId"));
                archives.undoDuplicate(entryFromMoved);
                assertEquals("cancelled", archives.softDelete(entryX).getString("transferOutcome"));

                // Soft-delete B while waiting -> cancelled, A & C untouched, original gallery count & bytes unchanged!
                org.json.JSONObject delB = archives.softDelete(entryB);
                assertEquals("cancelled", delB.getString("transferOutcome"));
                assertEquals(0, store.directory(dirB).getInt("photoCount"));
                assertEquals(1, store.directory(dirA).getInt("photoCount"));
                assertEquals(1, store.directory(dirC).getInt("photoCount"));
                assertEquals(2, hub.snapshot(20).waiting);
                assertEquals(beforeShaftCount, galleryCount("Pictures/ShaftImages/"));
                assertArrayEquals(origBytes, readBytes(orig));

                // Undo delete of B -> restores B and its waiting transfer job!
                archives.undoDelete(entryB, delB.getString("transferOutcome"));
                assertEquals(1, store.directory(dirB).getInt("photoCount"));
                assertEquals(3, hub.snapshot(20).waiting);

                // Delete B again, and delete A & C (last copies!) -> rescan & restart must NOT resurrect!
                archives.softDelete(entryB);
                archives.softDelete(entryA);
                archives.softDelete(entryC);
                assertEquals(0, store.directory(dirA).getInt("photoCount"));
                assertEquals(0, store.directory(dirB).getInt("photoCount"));
                assertEquals(0, store.directory(dirC).getInt("photoCount"));
                assertEquals(0, hub.snapshot(20).waiting);
            }

            // Reopen after restart and run boot scan + event scan + earlier initialTime + repeat discovery -> 0 resurrections!
            try (PhotoStore store = new PhotoStore(isolated)) {
                long after = System.currentTimeMillis();
                List<com.getcapacitor.JSObject> events = new ArrayList<>();
                assertEquals(0, store.apply(Scan.boot(now - 120_000L, now, after), events));
                assertEquals(0, store.apply(Scan.event(now - 120_000L, after, after + 1000L), events));
                assertEquals(0, store.apply(Scan.change(now - 120_000L, after, now - 600_000L), events));
                assertEquals(-1L, store.registerDiscovered(
                        origMediaId, orig.toString(), "1.png", 12, 12, now - 10_000L, after));
                assertEquals(0, events.size());
                assertEquals(0, store.list(Ledger.PHOTO + "WHERE media_id=? AND deleted_at_ms IS NULL",
                        Long.toString(origMediaId)).length());
                assertEquals(beforeShaftCount, galleryCount("Pictures/ShaftImages/"));
                assertArrayEquals(origBytes, readBytes(orig));
                assertEquals(0, store.list("PRAGMA foreign_key_check").length());
            }
        } finally {
            for (Uri uri : fixtures) if (exists(uri)) resolver.delete(uri, null, null);
            SQLiteDatabase.deleteDatabase(new File(dir, "picgrab.db"));
            SQLiteDatabase.deleteDatabase(new File(dir, "transfer_queue.db"));
            dir.delete();
        }
    }

    @Test public void copySurvivesDeletedOriginalAndDeletedSourceEntry() throws Exception {
        File dir = Files.createTempDirectory(app.getCacheDir().toPath(), "dea999-indep-").toFile();
        Context isolated = new ContextWrapper(app) {
            @Override public File getNoBackupFilesDir() { return dir; }
        };
        try {
            Uri orig = image("Pictures/");
            byte[] origBytes = readBytes(orig);
            try (PhotoStore store = new PhotoStore(isolated); TransferHub hub = new TransferHub(isolated)) {
                Archives archives = new Archives(isolated, store, hub);
                String dirA = store.createDirectory(null, "A").getString("id");
                String dirB = store.createDirectory(null, "B").getString("id");
                String entryA = Long.toString(store.registerDiscovered(
                        Long.parseLong(orig.getLastPathSegment()), orig.toString(), "1.png", 8, 8, 1, 1));
                archives.sort(entryA, dirA);
                Uri copyA = copy(store, entryA);

                // Delete original from system gallery before copying!
                assertEquals(1, resolver.delete(orig, null, null));
                assertFalse(exists(orig));

                // Duplicate Entry A -> gets an app-private file:// copy without touching MediaStore.
                String entryB = Long.toString(archives.duplicateToRoot(entryA).getLong("entryId"));
                String privateUriStr = store.one(Ledger.PHOTO + "WHERE entry_id=?", entryB).getString("storedUri");
                assertTrue(privateUriStr.startsWith("file://"));

                // Soft-delete Entry A and even remove Entry A's MediaStore copy -> Entry B STILL opens & sorts to B!
                archives.softDelete(entryA);
                assertEquals(1, resolver.delete(copyA, null, null));
                assertArrayEquals(origBytes, readBytes(Uri.parse(privateUriStr)));
                long now = System.currentTimeMillis();
                store.apply(Scan.boot(now, now, now), null);
                assertEquals(1, store.state(true).getJSONArray("photos").length());

                archives.sort(entryB, dirB);
                Uri copyB = copy(store, entryB);
                assertArrayEquals(origBytes, readBytes(copyB));
                // Private temp file cleaned up after sorting into B!
                assertFalse(new File(Uri.parse(privateUriStr).getPath()).exists());
            }
        } finally {
            for (Uri uri : fixtures) if (exists(uri)) resolver.delete(uri, null, null);
            SQLiteDatabase.deleteDatabase(new File(dir, "picgrab.db"));
            SQLiteDatabase.deleteDatabase(new File(dir, "transfer_queue.db"));
            dir.delete();
        }
    }
}
