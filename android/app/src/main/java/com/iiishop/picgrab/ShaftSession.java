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

    static String sanitizePath(String path) {
        if (path == null || path.isEmpty()) return "(空)";
        String normalized = path.replace('\\', '/');
        String[] raw = normalized.split("/");
        StringBuilder out = new StringBuilder();
        int kept = 0;
        boolean masked = false;
        for (String part : raw) {
            if (part.isEmpty()) continue;
            if (kept < 2) {
                if (out.length() > 0) out.append('/');
                out.append(part);
                kept++;
            } else {
                masked = true;
                break;
            }
        }
        if (out.length() == 0) return "(空)";
        if (masked) out.append("/<子目录>");
        if (normalized.endsWith("/")) out.append('/');
        return out.toString();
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
                while (i < base.length() && Character.isDigit(base.charAt(i))) i++;
                out.append("<数字>");
            } else if (Character.isDigit(ch)) {
                while (i < base.length() && Character.isDigit(base.charAt(i))) i++;
                out.append("<数字>");
            } else {
                while (i < base.length()) {
                    char next = base.charAt(i);
                    if (next == '_' || next == '-' || next == '.' || next == ' ' || Character.isDigit(next)) break;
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
