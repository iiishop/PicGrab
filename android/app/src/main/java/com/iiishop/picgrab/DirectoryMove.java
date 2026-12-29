package com.iiishop.picgrab;

import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import com.getcapacitor.JSObject;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Objects;

/** One transaction for both directory identities, photo references and the two outboxes. */
final class DirectoryMove {
    private final PhotoStore store;
    private final SQLiteDatabase db;

    DirectoryMove(PhotoStore store) {
        this.store = store;
        db = store.db();
    }

    private static String field(JSObject row, String key) {
        return row.isNull(key) ? null : row.optString(key);
    }

    private void sql(String statement, Object... args) {
        db.execSQL(statement, args);
    }

    private String lookup(String key) {
        try (Cursor c = db.rawQuery("SELECT id FROM themes WHERE name_key=?", new String[]{key})) {
            return c.moveToFirst() ? c.getString(0) : null;
        }
    }

    private String prefix(String parent, String column) {
        return parent == null ? "" : store.one("SELECT name,name_key FROM themes WHERE id=?", parent)
                .optString(column) + "/";
    }

    private static boolean contains(String root, String path) {
        return root.equals(path) || path.startsWith(root + "/");
    }

    JSObject apply(String source, String parent, String action, String token) {
        db.beginTransaction();
        try {
            JSObject row = store.directory(source);
            String from = row.optString("relativePath");
            if (Objects.equals(parent, field(row, "parentId")) ||
                    parent != null && contains(from, store.directory(parent).optString("relativePath")))
                throw new IllegalArgumentException("不能移到原位置、自身或后代");
            String name = row.optString("name");
            String base = prefix(parent, "name_key");
            String other = lookup(base + name.toLowerCase(Locale.ROOT));
            JSObject result = new JSObject();
            if (other != null) {
                String target = store.directory(other).optString("relativePath");
                if (contains(target, from)) throw new IllegalArgumentException("不能覆盖当前上级目录");
                JSObject conflict = conflict(from, target);
                if (action == null || !conflict.optString("token").equals(token))
                    return result.put("conflict", conflict);
                if ("replace".equals(action)) {
                    int n = 1;
                    String backup;
                    do { backup = "替换备份 " + n++; } while (lookup(base + backup) != null || backup.equals(name));
                    result.put("backup", relocate(other, parent, backup));
                } else if (!"merge".equals(action)) throw new IllegalArgumentException("请选择重名处理方式");
            } else if (action != null) throw new IllegalArgumentException("目录已变化，请重新拖动");
            result.put("path", relocate(source, parent, name));
            db.setTransactionSuccessful();
            return result;
        } finally {
            db.endTransaction();
        }
    }

    // Include membership, not just counts: even exchanging two photos invalidates confirmation.
    private JSObject conflict(String from, String to) {
        MessageDigest digest;
        try { digest = MessageDigest.getInstance("SHA-256"); }
        catch (NoSuchAlgorithmException e) { throw new AssertionError(e); }
        int photos = 0, folders = 0, incoming = 0, children = 0;
        try (Cursor c = db.rawQuery("SELECT t.id,t.name,t.created_at_ms,p.entry_id,p.stored_uri FROM themes t " +
                "LEFT JOIN photos p ON p.assigned_directory_id=t.id AND p.deleted_at_ms IS NULL WHERE t.name IN (?,?) OR " +
                "instr(t.name,?||'/')=1 OR instr(t.name,?||'/')=1 ORDER BY t.id,p.entry_id",
                new String[]{from, to, from, to})) {
            long last = -1;
            while (c.moveToNext()) {
                String path = c.getString(1);
                boolean source = contains(from, path);
                if (last != c.getLong(0) && !path.equals(from) && !path.equals(to)) {
                    if (source) children++; else folders++;
                }
                last = c.getLong(0);
                if (!c.isNull(3)) {
                    if (source) incoming++; else photos++;
                }
                for (int i = 0; i < c.getColumnCount(); i++) {
                    digest.update(String.valueOf(c.getString(i)).getBytes(StandardCharsets.UTF_8));
                    digest.update((byte) 0);
                }
            }
        }
        return new JSObject().put("source", from).put("target", to).put("folders", folders)
                .put("photos", photos).put("children", children).put("incoming", incoming)
                .put("token", Base64.getEncoder().encodeToString(digest.digest()));
    }

    private record Step(String id, String parent, String name) {}

    // Visit parents first to resolve collisions against the surviving parent's actual spelling.
    // Delete absorbed nodes last, once all of their children have been rebound.
    private String relocate(String root, String parent, String name) {
        List<Step> work = new ArrayList<>();
        List<String> absorbed = new ArrayList<>();
        work.add(new Step(root, parent, name));
        String destination = null;
        for (int i = 0; i < work.size(); i++) {
            Step step = work.get(i);
            String id = step.id;
            String key = step.name.toLowerCase(Locale.ROOT);
            String fullKey = prefix(step.parent, "name_key") + key;
            String survivor = lookup(fullKey);
            sql("INSERT OR IGNORE INTO location_changes SELECT entry_id FROM photos WHERE assigned_directory_id=? AND deleted_at_ms IS NULL", id);
            sql("INSERT OR IGNORE INTO archive_paths SELECT entry_id FROM photos WHERE assigned_directory_id=? AND deleted_at_ms IS NULL", id);
            if (survivor == null) {
                survivor = id;
                reparent(step, key, fullKey);
            } else {
                absorb(id, survivor);
                absorbed.add(id);
            }
            if (i == 0) destination = store.directory(survivor).optString("relativePath");
            try (Cursor c = db.rawQuery("SELECT t.id,s.name FROM subfolders s JOIN themes t ON t.subfolder_id=s.id " +
                    "WHERE s.theme_id=?", new String[]{id})) {
                while (c.moveToNext()) work.add(new Step(c.getString(0), survivor, c.getString(1)));
            }
        }
        Collections.reverse(absorbed);
        for (String id : absorbed) {
            String sub = field(store.directory(id), "subfolderId");
            sql("DELETE FROM themes WHERE id=?", id);
            if (sub != null) sql("DELETE FROM subfolders WHERE id=?", sub);
        }
        return destination;
    }

    private void reparent(Step step, String key, String fullKey) {
        String id = step.id;
        JSObject row = store.directory(id);
        String old = field(row, "subfolderId");
        String sub = old;
        if (step.parent == null) sub = null;
        else if (old == null) {
            // register_child creates a fresh theme. Keep the original theme ID and its references.
            sub = store.create(step.parent, step.name).optString("id");
            sql("DELETE FROM themes WHERE subfolder_id=?", sub);
        } else {
            sql("UPDATE subfolders SET theme_id=?,name=?,name_key=? WHERE id=?", step.parent, step.name, key, sub);
        }
        sql("UPDATE themes SET name=?,name_key=?,subfolder_id=? WHERE id=?",
                prefix(step.parent, "name") + step.name, fullKey, sub, id);
        if (!Objects.equals(old, sub)) {
            sql("UPDATE photos SET assigned_subfolder_id=? WHERE assigned_directory_id=?", sub, id);
            if (old != null) sql("DELETE FROM subfolders WHERE id=?", old);
        }
    }

    private void absorb(String id, String survivor) {
        sql("UPDATE photos SET assigned_directory_id=?,assigned_subfolder_id=(SELECT subfolder_id FROM themes WHERE id=?) " +
                "WHERE assigned_directory_id=?", survivor, survivor, id);
        sql("UPDATE themes SET sort_count=sort_count+(SELECT sort_count FROM themes WHERE id=?) WHERE id=?", id, survivor);
        sql("UPDATE app_config SET active_theme_id=? WHERE active_theme_id=?", survivor, id);
        sql("INSERT OR IGNORE INTO photo_theme_exclusions SELECT media_id,?,excluded_at_ms " +
                "FROM photo_theme_exclusions WHERE theme_id=?", survivor, id);
        sql("DELETE FROM photo_theme_exclusions WHERE theme_id=?", id);
    }
}
