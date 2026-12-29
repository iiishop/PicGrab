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
                assertEquals(0, store.state(true).getJSONArray("photos").length());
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
