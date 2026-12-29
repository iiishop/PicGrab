package com.iiishop.picgrab;

/** Inclusive millisecond interval and the config to commit ONLY after a complete query. */
final class Scan {
    final long initial, watermark, from, to;
    final boolean scan;
    enum Commit { WATERMARK, INITIAL_ONLY, NONE }
    final Commit commit;

    private Scan(long initial, long watermark, long from, long to, boolean scan, Commit commit) {
        this.initial = initial;
        this.watermark = watermark;
        this.from = from;
        this.to = to;
        this.scan = scan;
        this.commit = commit;
    }

    boolean includes(long ms) { return scan && ms >= from && ms <= to; }

    static long added(long addedSeconds, long modifiedSeconds) {
        return (addedSeconds == 0 ? modifiedSeconds : addedSeconds) * 1000L;
    }

    private static long minute(long ms) {
        if (ms < 0) throw new IllegalArgumentException("初始时间无效");
        return ms - ms % 60000;
    }

    static Scan initialize(long ms, long now) {
        return new Scan(minute(ms), now, minute(ms), now, true, Commit.WATERMARK);
    }

    static Scan boot(long initial, long previous, long now) {
        return new Scan(initial, now, Math.max(initial, previous - 60000), now, true, Commit.WATERMARK);
    }

    static Scan event(long initial, long previous, long now) {
        return new Scan(initial, previous, Math.max(initial, previous - 60000), now, true, Commit.NONE);
    }

    static Scan change(long initial, long previous, long ms) {
        long next = minute(ms);
        return new Scan(next, previous, next, initial, next < initial, Commit.INITIAL_ONLY);
    }
}
