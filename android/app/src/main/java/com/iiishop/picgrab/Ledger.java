package com.iiishop.picgrab;

import java.nio.charset.StandardCharsets;

final class Ledger {
    private static final String DIRECTORY = "name TEXT NOT NULL,name_key TEXT NOT NULL,created_at_ms INTEGER NOT NULL";
    static final String[] SCHEMA = {
        "CREATE TABLE themes(id INTEGER PRIMARY KEY," + DIRECTORY + ",UNIQUE(name_key))",
        "CREATE TABLE subfolders(id INTEGER PRIMARY KEY,theme_id INTEGER NOT NULL REFERENCES themes," +
            DIRECTORY + ",UNIQUE(theme_id,name_key))",
        "CREATE INDEX by_theme ON subfolders(theme_id,created_at_ms DESC,id DESC)",
        "CREATE TABLE app_config(id INTEGER PRIMARY KEY CHECK(id=1),initial_time_ms INTEGER," +
            "last_scan_end_ms INTEGER,active_theme_id INTEGER REFERENCES themes)",
        "INSERT INTO app_config(id) VALUES(1)",
        "CREATE TABLE photos(media_id INTEGER PRIMARY KEY,uri TEXT NOT NULL,display_name TEXT NOT NULL," +
            "width INTEGER,height INTEGER,added_at_ms INTEGER NOT NULL,discovered_at_ms INTEGER NOT NULL," +
            "assigned_subfolder_id INTEGER REFERENCES subfolders,stored_uri TEXT UNIQUE," +
            "CHECK((assigned_subfolder_id IS NULL)=(stored_uri IS NULL)))",
        "CREATE INDEX by_folder ON photos(assigned_subfolder_id,added_at_ms DESC,media_id DESC)",
        "CREATE TABLE photo_theme_exclusions(media_id INTEGER REFERENCES photos,theme_id INTEGER REFERENCES themes," +
            "excluded_at_ms INTEGER NOT NULL,PRIMARY KEY(media_id,theme_id)) WITHOUT ROWID",
        "CREATE TABLE transfers(media_id INTEGER PRIMARY KEY REFERENCES photos,uri TEXT NOT NULL,undo INTEGER NOT NULL)"
    };
    static final String FOLDERS = "SELECT id,theme_id AS themeId,name,created_at_ms AS createdAtMs " +
        "FROM subfolders WHERE theme_id=? ORDER BY created_at_ms DESC,id DESC";
    static final String CONFIG = "UPDATE app_config SET initial_time_ms=?,last_scan_end_ms=?";
    static final String DISCOVER = "INSERT OR IGNORE INTO photos VALUES(?,?,?,?,?,?,?,NULL,NULL)";
    static final String EXCLUDE = "INSERT OR IGNORE INTO photo_theme_exclusions VALUES(?,?,?)";
    static final String UNEXCLUDE = "DELETE FROM photo_theme_exclusions WHERE media_id=? AND theme_id=?";
    static final String ASSIGN = "UPDATE photos SET assigned_subfolder_id=?,stored_uri=? WHERE media_id=?";
    static final String UNASSIGN = "UPDATE photos SET assigned_subfolder_id=NULL,stored_uri=NULL WHERE media_id=?";
    static final String PHOTO = "SELECT media_id AS mediaId,uri,display_name AS displayName,width,height," +
        "added_at_ms AS addedAtMs,discovered_at_ms AS discoveredAtMs," +
        "assigned_subfolder_id AS assignedSubfolderId,stored_uri AS storedUri FROM photos ";
    private static final String ORDER = " ORDER BY added_at_ms DESC,media_id DESC";
    static final String INBOX = PHOTO + "WHERE assigned_subfolder_id IS NULL AND NOT EXISTS " +
        "(SELECT 1 FROM photo_theme_exclusions e WHERE e.media_id=photos.media_id AND e.theme_id=?)" + ORDER;
    static final String ARCHIVED = PHOTO + "WHERE assigned_subfolder_id=?" + ORDER;

    static String name(String raw) {
        String name = raw == null ? "" : raw.replaceAll("^[\\s\\p{Z}]+|[\\s\\p{Z}]+$", "");
        if (name.isEmpty() || name.startsWith(".") || name.endsWith(".") || name.contains("..")
                || name.matches(".*[\\p{Cc}/\\\\:*?\"<>|].*") || name.chars().anyMatch(Character::isISOControl)
                || name.getBytes(StandardCharsets.UTF_8).length > 255)
            throw new IllegalArgumentException("目录名称无效");
        return name;
    }
}
