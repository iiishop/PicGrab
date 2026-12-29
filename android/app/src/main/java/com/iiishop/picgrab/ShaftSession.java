package com.iiishop.picgrab;

import java.util.HashSet;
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

    boolean accept(long id, String owner, String path, String name, boolean pending, long size) {
        if (pending || size <= 0 || !OWNER.equals(owner) || !DIRECTORY.equals(path)
                || name == null || !ARTWORK.matcher(name).find()) {
            return false;
        }
        // Seed the same set during the initial query without reporting history.
        return seen.add(id) && ready;
    }
}
