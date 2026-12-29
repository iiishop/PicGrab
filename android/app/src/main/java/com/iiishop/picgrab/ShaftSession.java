package com.iiishop.picgrab;

import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

final class ShaftSession {
    static final String OWNER = "ceui.pixiv";
    static final String DIRECTORY = "Pictures/ShaftImages/";
    private static final Pattern ARTWORK = Pattern.compile("_[0-9]+(?:_p[0-9]+)?\\.[^.]+$");

    private final Set<Long> seen = new HashSet<>();
    private boolean ready;

    void finishBaseline() {
        ready = true;
    }

    static boolean matchesPath(String path) {
        return DIRECTORY.equals(path);
    }

    static boolean matchesOwner(String owner) {
        return OWNER.equals(owner);
    }

    static boolean matchesName(String name) {
        return name != null && ARTWORK.matcher(name).find();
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
        if (!matchesReady(pending, size) || !matchesOwner(owner) || !matchesPath(path) || !matchesName(name)) {
            return false;
        }
        // Seed the same set during the initial query without reporting history.
        return seen.add(id) && ready;
    }
}
