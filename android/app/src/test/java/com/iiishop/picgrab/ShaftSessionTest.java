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
}
