package com.iiishop.picgrab;

import android.os.Trace;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import java.io.FileDescriptor;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Called on the serial archive worker, before publishing a pending row or renaming a .part. */
final class ImageCopy {
    private static final int BUFFER = 64 * 1024;
    // Dedicated lanes ensure even a tiny second range runs on a different thread.
    private static final ExecutorService first = Executors.newSingleThreadExecutor(
            task -> new Thread(task, "PicGrabCopy-1"));
    private static final ExecutorService second = Executors.newSingleThreadExecutor(
            task -> new Thread(task, "PicGrabCopy-2"));

    static void copy(InputStream in, OutputStream out) throws IOException {
        if (in == null || out == null) throw new IOException("无法打开图片");
        try {
            if (in instanceof FileInputStream source && out instanceof FileOutputStream target) {
                FileDescriptor src = source.getFD(), dst = target.getFD();
                var stat = Os.fstat(src);
                if (OsConstants.S_ISREG(stat.st_mode) && stat.st_size > 0 &&
                        OsConstants.S_ISREG(Os.fstat(dst).st_mode)) {
                    long size = stat.st_size;
                    long mid = size / 2;
                    // Join both even on failure. Recovery must never delete a target still being written.
                    CompletableFuture.allOf(range(first, src, dst, 0, mid),
                            range(second, src, dst, mid, size)).join();
                    if (Os.fstat(src).st_size != size || Os.fstat(dst).st_size != size)
                        throw new IOException("图片长度已变化");
                    return;
                }
            }
        } catch (ErrnoException | CompletionException failure) {
            throw new IOException("分片复制失败", failure);
        }
        // A pipe or lengthless provider cannot seek. Never restart a partially written range as a stream.
        byte[] buffer = new byte[BUFFER];
        long written = 0;
        for (int n; (n = in.read(buffer)) != -1;) {
            if (n == 0) throw new IOException("图片读取中断");
            out.write(buffer, 0, n);
            written += n;
        }
        if (written == 0) throw new IOException("图片为空");
    }

    private static CompletableFuture<Void> range(ExecutorService lane, FileDescriptor src,
            FileDescriptor dst, long start, long end) {
        return CompletableFuture.runAsync(() -> {
            Trace.beginSection("PicGrab.copy " + start + ".." + end);
            try {
                byte[] buffer = new byte[(int) Math.min(BUFFER, end - start)];
                for (long pos = start; pos < end;) {
                    int n = Os.pread(src, buffer, 0, (int) Math.min(buffer.length, end - pos), pos);
                    if (n <= 0) throw new IOException("图片读取不完整");
                    for (int written = 0; written < n;) {
                        int count = Os.pwrite(dst, buffer, written, n - written, pos + written);
                        if (count <= 0) throw new IOException("图片写入不完整");
                        written += count;
                    }
                    pos += n;
                }
            } catch (ErrnoException | IOException failure) {
                throw new CompletionException(failure);
            } finally {
                Trace.endSection();
            }
        }, lane);
    }
}
