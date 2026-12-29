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
        ContentValues values = new ContentValues();
        values.put(Media.DISPLAY_NAME, "directory-test.png");
        values.put(Media.MIME_TYPE, "image/png");
        values.put(Media.RELATIVE_PATH, path);
        Uri uri = resolver.insert(Media.EXTERNAL_CONTENT_URI, values);
        assertNotNull(uri);
        fixtures.add(uri);
        try (OutputStream out = resolver.openOutputStream(uri)) {
            assertTrue(Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, out));
        }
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
        Uri uri = Uri.parse(store.one(Ledger.PHOTO + "WHERE media_id=?", id).getString("storedUri"));
        fixtures.add(uri);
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
                db.execSQL(TransferLedger.SCHEMA[0].replace(",phone_relative_dir TEXT", ""));
                db.execSQL("INSERT INTO transfer_jobs(job_id,media_id,relative_dir,file_name,source_uri,state," +
                        "eligible_at_ms,created_at_ms,updated_at_ms,remote_path) VALUES('j',1,'甲','a.png'," +
                        "'src','saved',0,0,0,'甲/a.png')");
                db.setVersion(1);
            }
            try (PhotoStore photos = new PhotoStore(isolated)) {
                photos.createDirectory(null, "乙");
                photos.db().execSQL(Ledger.DISCOVER, new Object[]{1, "src", "a.png", 1, 1, 1, 1});
                photos.db().execSQL(Ledger.MOVE, new Object[]{1, 1, "copy", 1});
                photos.db().execSQL("INSERT INTO location_changes VALUES(1)");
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

    @Test public void twoPhotosMoveBackUndoAndReopenWithoutOriginal() throws Exception {
        File dir = Files.createTempDirectory(app.getCacheDir().toPath(), "moves-").toFile();
        Context isolated = new ContextWrapper(app) {
            @Override public File getNoBackupFilesDir() { return dir; }
        };
        try {
            Uri a = image("Pictures/"), b = image("Pictures/");
            String id = a.getLastPathSegment(), second = b.getLastPathSegment();
            String top, child;
            try (PhotoStore store = new PhotoStore(isolated); TransferHub hub = new TransferHub(isolated)) {
                Archives archives = new Archives(isolated, store, hub);
                for (Uri uri : fixtures) store.db().execSQL(Ledger.DISCOVER,
                        new Object[]{uri.getLastPathSegment(), uri.toString(), "fixture.png", 8, 8, 1, 1});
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
                    assertEquals("甲/头像", queue.findByMediaId(Long.parseLong(id)).relativeDir);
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
                assertTrue(store.one(Ledger.PHOTO + "WHERE media_id=?", second).isNull("storedUri"));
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
                    Uri copy = Uri.parse(store.one(Ledger.PHOTO + "WHERE media_id=?", id).getString("storedUri"));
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
            String id = a.getLastPathSegment();
            long now = System.currentTimeMillis();
            Scan event = Scan.event(now, now, now);
            try (PhotoStore store = new PhotoStore(isolated)) {
                store.create(null, "A");
                store.create("1", "B");
                for (Uri uri : fixtures)
                    store.db().execSQL(Ledger.DISCOVER, new Object[]{uri.getLastPathSegment(),
                            uri.toString(), "fixture.png", 8, 8, 1, 1});
                store.db().execSQL(Ledger.EXCLUDE, new Object[]{id, 1, 1});
                store.apply(Scan.initialize(now, now), null);
                assertEquals(2, store.state(true).getJSONArray("photos").length());
                ContentValues trash = new ContentValues();
                trash.put(Media.IS_TRASHED, 1);
                assertEquals(1, resolver.update(a, trash, null, null));
                store.apply(event, new ArrayList<>());
                assertEquals(1, store.state(true).getJSONArray("photos").length());
                assertThrows(java.io.IOException.class, () -> new Archives(isolated, store).archive(id, "1"));
                assertEquals(0, store.list("SELECT * FROM transfers").length());
                readable(b);
                new Archives(isolated, store).archive(b.getLastPathSegment(), "1");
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
}
