package com.iiishop.picgrab;

import java.nio.charset.StandardCharsets;

final class Ledger {
    private static final String DIRECTORY = "name TEXT NOT NULL,name_key TEXT NOT NULL,created_at_ms INTEGER NOT NULL";
    private static final String BY_FOLDER = "CREATE INDEX by_folder ON photos(assigned_subfolder_id,added_at_ms DESC,media_id DESC)";
    private static final String EXCLUSIONS = "CREATE TABLE photo_theme_exclusions(media_id INTEGER REFERENCES photos,theme_id INTEGER REFERENCES themes," +
            "excluded_at_ms INTEGER NOT NULL,PRIMARY KEY(media_id,theme_id)) WITHOUT ROWID";
    private static final String TRANSFERS = "CREATE TABLE transfers(media_id INTEGER PRIMARY KEY REFERENCES photos,uri TEXT NOT NULL,undo INTEGER NOT NULL)";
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
        BY_FOLDER,
        EXCLUSIONS,
        TRANSFERS
    };
    // V1 IDs remain authoritative for exclusions (themes) and copies (subfolders).
    // Every child also gets a theme identity. In themes, name/name_key are full paths.
    static final String[] DIRECTORY_V2 = {
        "ALTER TABLE themes ADD COLUMN subfolder_id INTEGER REFERENCES subfolders(id)",
        "CREATE UNIQUE INDEX theme_folder ON themes(subfolder_id)",
        "INSERT INTO themes(name,name_key,created_at_ms,subfolder_id) " +
            "SELECT t.name||'/'||s.name,t.name_key||'/'||s.name_key,s.created_at_ms,s.id " +
            "FROM subfolders s JOIN themes t ON t.id=s.theme_id ORDER BY s.id",
        "CREATE TRIGGER register_child AFTER INSERT ON subfolders BEGIN " +
            "INSERT INTO themes(name,name_key,created_at_ms,subfolder_id) " +
            "SELECT name||'/'||NEW.name,name_key||'/'||NEW.name_key,NEW.created_at_ms,NEW.id " +
            "FROM themes WHERE id=NEW.theme_id; END"
    };
    // Drop referencing tables first so foreign keys stay enabled throughout the upgrade.
    static final String[] DIRECTORY_V3 = {
        "ALTER TABLE themes ADD COLUMN sort_count INTEGER NOT NULL DEFAULT 0",
        "CREATE TEMP TABLE exclusions_backup AS SELECT * FROM photo_theme_exclusions",
        "CREATE TEMP TABLE transfers_backup AS SELECT * FROM transfers",
        "DROP TABLE photo_theme_exclusions",
        "DROP TABLE transfers",
        "ALTER TABLE photos RENAME TO photos_v2",
        "CREATE TABLE photos(media_id INTEGER PRIMARY KEY,uri TEXT NOT NULL,display_name TEXT NOT NULL," +
            "width INTEGER,height INTEGER,added_at_ms INTEGER NOT NULL,discovered_at_ms INTEGER NOT NULL," +
            "assigned_subfolder_id INTEGER REFERENCES subfolders,stored_uri TEXT UNIQUE," +
            "assigned_directory_id INTEGER REFERENCES themes(id)," +
            "CHECK(assigned_directory_id IS NULL OR stored_uri IS NOT NULL))",
        "INSERT INTO photos SELECT p.*,t.id FROM photos_v2 p LEFT JOIN themes t ON t.subfolder_id=p.assigned_subfolder_id",
        "DROP TABLE photos_v2",
        BY_FOLDER, EXCLUSIONS, TRANSFERS,
        "INSERT INTO photo_theme_exclusions SELECT * FROM exclusions_backup",
        "INSERT INTO transfers SELECT * FROM transfers_backup",
        "DROP TABLE exclusions_backup",
        "DROP TABLE transfers_backup",
        "CREATE INDEX by_directory ON photos(assigned_directory_id,added_at_ms DESC,media_id DESC)",
        "CREATE TABLE root_deferrals(media_id INTEGER PRIMARY KEY REFERENCES photos,deferred_at_ms INTEGER NOT NULL)",
        "CREATE TABLE location_changes(media_id INTEGER PRIMARY KEY REFERENCES photos)"
    };
    // V4 separates source-media discovery (discovered_media) from independent sorting entries (photos.entry_id).
    // Migrated rows keep entry_id = media_id so existing transfer_jobs rows align 1:1 with zero cross-DB guesswork.
    static final String[] ENTRY_V4 = {
        "CREATE TABLE IF NOT EXISTS archive_paths(media_id INTEGER PRIMARY KEY REFERENCES photos)",
        "CREATE TEMP TABLE exclusions_v3 AS SELECT * FROM photo_theme_exclusions",
        "CREATE TEMP TABLE transfers_v3 AS SELECT * FROM transfers",
        "CREATE TEMP TABLE deferrals_v3 AS SELECT * FROM root_deferrals",
        "CREATE TEMP TABLE location_changes_v3 AS SELECT * FROM location_changes",
        "CREATE TEMP TABLE archive_paths_v3 AS SELECT * FROM archive_paths",
        "DROP TABLE photo_theme_exclusions",
        "DROP TABLE transfers",
        "DROP TABLE root_deferrals",
        "DROP TABLE location_changes",
        "DROP TABLE archive_paths",
        "ALTER TABLE photos RENAME TO photos_v3",
        "CREATE TABLE discovered_media(media_id INTEGER PRIMARY KEY,uri TEXT NOT NULL,display_name TEXT NOT NULL," +
            "width INTEGER,height INTEGER,added_at_ms INTEGER NOT NULL,discovered_at_ms INTEGER NOT NULL)",
        "INSERT INTO discovered_media(media_id,uri,display_name,width,height,added_at_ms,discovered_at_ms) " +
            "SELECT media_id,uri,display_name,width,height,added_at_ms,discovered_at_ms FROM photos_v3",
        "CREATE TABLE photos(entry_id INTEGER PRIMARY KEY AUTOINCREMENT," +
            "media_id INTEGER NOT NULL REFERENCES discovered_media(media_id)," +
            "uri TEXT NOT NULL,display_name TEXT NOT NULL," +
            "width INTEGER,height INTEGER,added_at_ms INTEGER NOT NULL,discovered_at_ms INTEGER NOT NULL," +
            "assigned_subfolder_id INTEGER REFERENCES subfolders,stored_uri TEXT UNIQUE," +
            "assigned_directory_id INTEGER REFERENCES themes(id),copied_at_ms INTEGER,deleted_at_ms INTEGER," +
            "CHECK(assigned_directory_id IS NULL OR stored_uri IS NOT NULL))",
        "INSERT INTO photos(entry_id,media_id,uri,display_name,width,height,added_at_ms,discovered_at_ms," +
            "assigned_subfolder_id,stored_uri,assigned_directory_id,copied_at_ms,deleted_at_ms) " +
            "SELECT media_id,media_id,uri,display_name,width,height,added_at_ms,discovered_at_ms," +
            "assigned_subfolder_id,stored_uri,assigned_directory_id,NULL,NULL FROM photos_v3",
        "DROP TABLE photos_v3",
        "CREATE INDEX by_folder ON photos(assigned_subfolder_id,added_at_ms DESC,entry_id DESC)",
        "CREATE INDEX by_directory ON photos(assigned_directory_id,deleted_at_ms,added_at_ms DESC,entry_id DESC)",
        "CREATE INDEX by_media ON photos(media_id)",
        "CREATE TABLE photo_theme_exclusions(media_id INTEGER REFERENCES discovered_media(media_id)," +
            "theme_id INTEGER REFERENCES themes,excluded_at_ms INTEGER NOT NULL,PRIMARY KEY(media_id,theme_id)) WITHOUT ROWID",
        "CREATE TABLE transfers(entry_id INTEGER PRIMARY KEY REFERENCES photos(entry_id),uri TEXT NOT NULL,undo INTEGER NOT NULL)",
        "CREATE TABLE root_deferrals(entry_id INTEGER PRIMARY KEY REFERENCES photos(entry_id),deferred_at_ms INTEGER NOT NULL)",
        "CREATE TABLE location_changes(entry_id INTEGER PRIMARY KEY REFERENCES photos(entry_id))",
        "CREATE TABLE archive_paths(entry_id INTEGER PRIMARY KEY REFERENCES photos(entry_id))",
        "INSERT INTO photo_theme_exclusions SELECT * FROM exclusions_v3",
        "INSERT INTO transfers SELECT media_id,uri,undo FROM transfers_v3",
        "INSERT INTO root_deferrals SELECT media_id,deferred_at_ms FROM deferrals_v3",
        "INSERT INTO location_changes SELECT media_id FROM location_changes_v3",
        "INSERT INTO archive_paths SELECT media_id FROM archive_paths_v3",
        "DROP TABLE exclusions_v3",
        "DROP TABLE transfers_v3",
        "DROP TABLE deferrals_v3",
        "DROP TABLE location_changes_v3",
        "DROP TABLE archive_paths_v3"
    };
    static final String MOVE = "UPDATE photos SET assigned_directory_id=?,assigned_subfolder_id=" +
        "(SELECT subfolder_id FROM themes WHERE id=?),stored_uri=? WHERE entry_id=?";
    private static final String DIRECTORY_FIELDS = "SELECT t.id,COALESCE(s.name,t.name) AS name,t.name AS relativePath," +
        "t.created_at_ms AS createdAtMs,s.theme_id AS parentId,t.subfolder_id AS subfolderId ";
    private static final String DIRECTORY_FROM =
        "FROM themes t LEFT JOIN subfolders s ON t.subfolder_id=s.id ";
    static final String THEMES = DIRECTORY_FIELDS + DIRECTORY_FROM;
    static final String DIRECTORIES = DIRECTORY_FIELDS + ",t.sort_count AS sortCount," +
        "(SELECT count(*) FROM photos WHERE assigned_directory_id=t.id AND deleted_at_ms IS NULL) AS photoCount " + DIRECTORY_FROM;
    static final String PATH = "SELECT name AS relativePath FROM themes WHERE subfolder_id=?";

    static String[] segments(String path) {
        String[] parts = path.split("/", -1);
        for (String part : parts)
            if (!name(part).equals(part)) throw new IllegalArgumentException("目录首尾不能有空格");
        return parts;
    }

    static final String FOLDERS = "SELECT id,theme_id AS themeId,name,created_at_ms AS createdAtMs " +
        "FROM subfolders WHERE theme_id=? ORDER BY created_at_ms DESC,id DESC";
    static final String CONFIG = "UPDATE app_config SET initial_time_ms=?,last_scan_end_ms=?";
    static final String DISCOVER = "INSERT OR IGNORE INTO photos(media_id,uri,display_name,width,height,added_at_ms,discovered_at_ms) VALUES(?,?,?,?,?,?,?)";
    static final String DISCOVER_MEDIA = "INSERT OR IGNORE INTO discovered_media(media_id,uri,display_name,width,height,added_at_ms,discovered_at_ms) VALUES(?,?,?,?,?,?,?)";
    static final String INSERT_ENTRY = "INSERT INTO photos(media_id,uri,display_name,width,height,added_at_ms,discovered_at_ms) VALUES(?,?,?,?,?,?,?)";
    static final String DUPLICATE_ENTRY = "INSERT INTO photos(media_id,uri,display_name,width,height,added_at_ms,discovered_at_ms,stored_uri,copied_at_ms) VALUES(?,?,?,?,?,?,?,?,?)";
    static final String EXCLUDE = "INSERT OR IGNORE INTO photo_theme_exclusions VALUES(?,?,?)";
    static final String UNEXCLUDE = "DELETE FROM photo_theme_exclusions WHERE media_id=? AND theme_id=?";
    static final String ASSIGN = "UPDATE photos SET assigned_subfolder_id=?,stored_uri=? WHERE media_id=?";
    static final String UNASSIGN = "UPDATE photos SET assigned_subfolder_id=NULL,stored_uri=NULL WHERE media_id=?";
    static final String LEGACY_PHOTO = "SELECT media_id AS mediaId,uri,display_name AS displayName,width,height," +
        "added_at_ms AS addedAtMs,discovered_at_ms AS discoveredAtMs," +
        "assigned_subfolder_id AS assignedSubfolderId,stored_uri AS storedUri FROM photos ";
    static final String LEGACY_ORDER = " ORDER BY added_at_ms DESC,media_id DESC";
    static final String LEGACY_INBOX = LEGACY_PHOTO + "WHERE assigned_subfolder_id IS NULL AND NOT EXISTS " +
        "(SELECT 1 FROM photo_theme_exclusions e WHERE e.media_id=photos.media_id AND e.theme_id=?)" + LEGACY_ORDER;
    static final String LEGACY_ARCHIVED = LEGACY_PHOTO + "WHERE assigned_subfolder_id=?" + LEGACY_ORDER;

    static final String ORDER = " ORDER BY COALESCE(copied_at_ms,added_at_ms) DESC,entry_id DESC";
    static final String PHOTO = "SELECT entry_id AS entryId,media_id AS mediaId,uri,display_name AS displayName,width,height," +
        "added_at_ms AS addedAtMs,discovered_at_ms AS discoveredAtMs,assigned_directory_id AS assignedDirectoryId," +
        "(SELECT deferred_at_ms FROM root_deferrals d WHERE d.entry_id=photos.entry_id) AS deferredAtMs," +
        "assigned_subfolder_id AS assignedSubfolderId,stored_uri AS storedUri FROM photos ";
    static final String ROOT = PHOTO + "WHERE assigned_directory_id IS NULL AND deleted_at_ms IS NULL ";
    static final String INBOX = ROOT + "AND deferredAtMs IS NULL AND NOT EXISTS " +
        "(SELECT 1 FROM photo_theme_exclusions e WHERE e.media_id=photos.media_id AND e.theme_id=?)" + ORDER;
    static final String ARCHIVED = PHOTO + "WHERE assigned_subfolder_id=? AND deleted_at_ms IS NULL" + ORDER;

    static String name(String raw) {
        String name = raw == null ? "" : raw.replaceAll("^[\\s\\p{Z}]+|[\\s\\p{Z}]+$", "");
        if (name.isEmpty() || name.startsWith(".") || name.endsWith(".") || name.contains("..")
                || name.matches(".*[\\p{Cc}/\\\\:*?\"<>|].*") || name.chars().anyMatch(Character::isISOControl)
                || name.getBytes(StandardCharsets.UTF_8).length > 255)
            throw new IllegalArgumentException("目录名称无效");
        return name;
    }
}
