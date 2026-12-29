package com.iiishop.picgrab;

import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

final class ShaftSession {
    static final String OWNER = "ceui.pixiv";
    static final String DIRECTORY = "Pictures/ShaftImages/";
    static final String PICTURES_ROOT = "Pictures/";
    static final String DCIM_DIRECTORY = "DCIM/ShaftImages/";
    static final String EXPECTED_PATH_LABEL = "Pictures/ 及 ShaftImages";
    static final String EXPECTED_OWNER_LABEL = "空 / Shaft / vivo.xspace";
    static final String[] PATH_WHERE_ARGS = {
            PICTURES_ROOT,
            DIRECTORY,
            DCIM_DIRECTORY,
            "Pictures/ShaftImages/%",
            "Pictures/ShaftImages-%",
            "DCIM/ShaftImages/%",
            "DCIM/ShaftImages-%"
    };
    private static final Pattern DEDICATED_ARTWORK = Pattern.compile("(?:^|_)[0-9]+(?:_p[0-9]+)?\\.[^.]+$");
    private static final Pattern ROOT_ARTWORK = Pattern.compile("(?:^|_)[0-9]{7,11}(?:_p[0-9]+)?\\.[^.]+$");
    private static final Pattern ILLUST_ARTWORK = Pattern.compile("^illust_[0-9]{7,11}(?:_[0-9]+)*\\.[^.]+$");
    private static final Pattern PAGE_SUFFIX = Pattern.compile("_p[0-9]+\\.[^.]+$");
    private static final Pattern NON_ARTWORK = Pattern.compile(
            "^(?i)(?:IMG|Screenshot|mmexport|wx_camera|PANO|MVIMG|VID|SVID|Camera|qq_pic)[_-]?[0-9]"
                    + "|_20[0-9]{6}_[0-9]{6}\\.[^.]+$");

    private final Set<Long> seen = new HashSet<>();
    private boolean ready;

    void finishBaseline() {
        ready = true;
    }

    static String pathWhere(String column) {
        return "(" + column + " IN (?,?,?) OR "
                + column + " LIKE ? OR "
                + column + " LIKE ? OR "
                + column + " LIKE ? OR "
                + column + " LIKE ?)";
    }

    static boolean isDedicatedShaftPath(String path) {
        if (path == null) return false;
        return DIRECTORY.equals(path)
                || path.startsWith(DIRECTORY)
                || path.startsWith("Pictures/ShaftImages-")
                || DCIM_DIRECTORY.equals(path)
                || path.startsWith(DCIM_DIRECTORY)
                || path.startsWith("DCIM/ShaftImages-");
    }

    static boolean matchesPath(String path) {
        return PICTURES_ROOT.equals(path) || isDedicatedShaftPath(path);
    }

    static boolean matchesOwner(String owner) {
        // Android 14+ / OEM ROMs (including vivo API 37) can return null or com.vivo.xspace for third-party writes.
        if (owner == null || owner.isEmpty()) return true;
        return OWNER.equals(owner)
                || owner.startsWith("ceui.pixiv.")
                || "ceui.lisa.pixiv".equals(owner)
                || "com.vivo.xspace".equals(owner);
    }

    static boolean matchesName(String name) {
        return matchesName(DIRECTORY, name);
    }

    static boolean matchesName(String path, String name) {
        if (name == null || name.isEmpty()) return false;
        if (ILLUST_ARTWORK.matcher(name).find()) return true;
        if (NON_ARTWORK.matcher(name).find() && !PAGE_SUFFIX.matcher(name).find()) return false;
        Pattern pattern = isDedicatedShaftPath(path) ? DEDICATED_ARTWORK : ROOT_ARTWORK;
        return pattern.matcher(name).find();
    }

    static boolean matchesReady(boolean pending, long size) {
        return !pending && size > 0;
    }

    static boolean looksLikeShaftPath(String path) {
        if (path == null || path.isEmpty()) return false;
        String lower = path.toLowerCase(Locale.ROOT);
        return lower.contains("shaft") || lower.contains("pixiv");
    }

    static String sanitizeText(String raw) {
        if (raw == null || raw.isEmpty()) return "";
        StringBuilder out = new StringBuilder();
        int i = 0;
        while (i < raw.length()) {
            char ch = raw.charAt(i);
            if (ch < 128 && !Character.isISOControl(ch)) {
                out.append(ch);
                i++;
            } else {
                while (i < raw.length() && (raw.charAt(i) >= 128 || Character.isISOControl(raw.charAt(i)))) i++;
                out.append("<文本>");
            }
        }
        return out.toString();
    }

    static String sanitizePath(String path) {
        if (path == null || path.isEmpty()) return "(空)";
        String normalized = path.replace('\\', '/');
        String[] raw = normalized.split("/");
        StringBuilder out = new StringBuilder();
        int kept = 0;
        for (String part : raw) {
            if (part.isEmpty()) continue;
            if (out.length() > 0) out.append('/');
            if (kept < 2) {
                out.append(part);
            } else {
                boolean ascii = part.chars().allMatch(c -> c < 128 && !Character.isISOControl(c));
                out.append(ascii ? part : "<子目录>");
            }
            kept++;
        }
        if (out.length() == 0) return "(空)";
        if (normalized.startsWith("/")) out.insert(0, '/');
        if (normalized.endsWith("/")) out.append('/');
        return out.toString();
    }

    static String sanitizeDataPath(String dataPath) {
        if (dataPath == null || dataPath.isEmpty()) return "(空)";
        String normalized = dataPath.replace('\\', '/');
        int slash = normalized.lastIndexOf('/');
        if (slash < 0) return nameShape(normalized);
        String dir = sanitizePath(normalized.substring(0, slash + 1));
        String file = nameShape(normalized.substring(slash + 1));
        return dir + file;
    }

    static String nameShape(String name) {
        if (name == null || name.isEmpty()) return "(空)";
        int dot = name.lastIndexOf('.');
        String ext = "";
        String base = name;
        if (dot > 0 && name.length() - dot <= 10 && name.substring(dot + 1).matches("[A-Za-z0-9]+")) {
            ext = name.substring(dot).toLowerCase(Locale.ROOT);
            base = name.substring(0, dot);
        }
        StringBuilder out = new StringBuilder();
        int i = 0;
        while (i < base.length()) {
            char ch = base.charAt(i);
            if (ch == '_' || ch == '-' || ch == '.' || ch == ' ') {
                out.append(ch);
                i++;
            } else if ((ch == 'p' || ch == 'P')
                    && (i == 0 || base.charAt(i - 1) == '_' || base.charAt(i - 1) == '-')
                    && i + 1 < base.length() && Character.isDigit(base.charAt(i + 1))) {
                out.append(Character.toLowerCase(ch));
                i++;
                int start = i;
                while (i < base.length() && Character.isDigit(base.charAt(i))) i++;
                out.append('<').append(i - start).append("位>");
            } else if (Character.isDigit(ch)) {
                int start = i;
                while (i < base.length() && Character.isDigit(base.charAt(i))) i++;
                out.append('<').append(i - start).append("位>");
            } else if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) {
                int start = i;
                while (i < base.length()) {
                    char next = base.charAt(i);
                    if (!((next >= 'A' && next <= 'Z') || (next >= 'a' && next <= 'z'))) break;
                    i++;
                }
                String word = base.substring(start, i);
                out.append(word.length() <= 12 ? word : "<英文" + word.length() + ">");
            } else {
                while (i < base.length()) {
                    char next = base.charAt(i);
                    if (next == '_' || next == '-' || next == '.' || next == ' '
                            || Character.isDigit(next)
                            || (next >= 'A' && next <= 'Z') || (next >= 'a' && next <= 'z')) break;
                    i++;
                }
                out.append("<文本>");
            }
        }
        return out.append(ext).toString();
    }

    boolean accept(long id, String owner, String path, String name, boolean pending, long size) {
        if (!matchesReady(pending, size) || !matchesOwner(owner) || !matchesPath(path)
                || !matchesName(path, name)) {
            return false;
        }
        // Seed the same set during the initial query without reporting history.
        return seen.add(id) && ready;
    }
}
