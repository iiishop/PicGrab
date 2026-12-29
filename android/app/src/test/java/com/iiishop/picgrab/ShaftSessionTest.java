package com.iiishop.picgrab;

import static org.junit.Assert.*;

import org.junit.Test;

public class ShaftSessionTest {
    private final ShaftSession session = new ShaftSession();
    private static final String DIR = "Pictures/ShaftImages/";
    private static final String APP = "ceui.pixiv";

    @Test public void onlyNewPublishedRowsSignalOncePerSession() {
        assertFalse(session.accept(1, APP, DIR, "old_1.jpg", false, 123));
        session.finishBaseline();
        assertFalse(session.accept(1, APP, DIR, "old_1.jpg", false, 123));
        assertFalse(session.accept(2, APP, DIR, "a_2_p1.png", true, 123));
        assertFalse(session.accept(2, APP, DIR, "a_2_p1.png", false, 0));
        assertTrue(session.accept(2, APP, DIR, "a_2_p1.png", false, 123));
        assertFalse(session.accept(2, APP, DIR, "a_2_p1.png", false, 123));
        assertTrue(session.accept(3, APP, DIR, "a_2_p2.png", false, 123));
    }

    @Test public void rejectsCopiesUnknownOwnerAndUnrelatedExports() {
        session.finishBaseline();
        assertFalse(session.accept(1, null, DIR, "a_1.jpg", false, 123));
        assertFalse(session.accept(2, "other", DIR, "a_1.jpg", false, 123));
        assertFalse(session.accept(3, APP, "Pictures/", "report_2026.jpg", false, 123));
        assertFalse(session.accept(4, APP, DIR, "report.jpg", false, 123));
        assertTrue(session.accept(5, APP, DIR, "作品_123.gif", false, 123));
    }

    @Test public void diagnosticSanitizesPathsAndNameShapes() {
        assertEquals("(空)", ShaftSession.sanitizePath(null));
        assertEquals("Pictures/ShaftImages/", ShaftSession.sanitizePath("Pictures/ShaftImages/"));
        assertEquals("Pictures/ShaftImages-R18/", ShaftSession.sanitizePath("Pictures/ShaftImages-R18/"));
        assertEquals("Pictures/ShaftImages/<子目录>/<子目录>/", ShaftSession.sanitizePath("Pictures/ShaftImages/私密画师/合集/"));
        assertEquals("/storage/emulated/0/Pictures/QQ/IMG_<8位>_<6位>.jpg",
                ShaftSession.sanitizeDataPath("/storage/emulated/0/Pictures/QQ/IMG_20261229_132011.jpg"));
        assertTrue(ShaftSession.looksLikeShaftPath("Pictures/ShaftImages-R18/"));
        assertTrue(ShaftSession.looksLikeShaftPath("Pictures/Pixiv/"));
        assertFalse(ShaftSession.looksLikeShaftPath("DCIM/Camera/"));

        assertEquals("(空)", ShaftSession.nameShape(null));
        assertEquals("<文本>_<9位>_p<1位>.jpg", ShaftSession.nameShape("秘密标题_123456789_p0.JPG"));
        assertEquals("IMG_<8位>_<6位>.jpg", ShaftSession.nameShape("IMG_20261229_132011.jpg"));
        assertEquals("<9位>_p<1位>.png", ShaftSession.nameShape("123456789_p0.png"));
        assertEquals("<9位>.png", ShaftSession.nameShape("123456789.png"));
        assertEquals("<文本>_<3位>_p<1位>_master<4位>.jpg", ShaftSession.nameShape("作品_123_p0_master1200.jpg"));
        assertFalse(ShaftSession.matchesName("123456789_p0.png"));
        assertTrue(ShaftSession.matchesName("秘密标题_123456789_p0.jpg"));
    }
}
