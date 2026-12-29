package com.iiishop.picgrab;

import static org.junit.Assert.*;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Debug;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.util.Random;
import org.junit.Test;

public class ImageCopyTest {
    @Test public void streamOnlyProviderAndEmptySource() throws IOException {
        byte[] bytes = new byte[131073];
        new Random(1).nextBytes(bytes);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageCopy.copy(new ByteArrayInputStream(bytes), out);
        assertArrayEquals(bytes, out.toByteArray());
        assertThrows(IOException.class, () -> ImageCopy.copy(new ByteArrayInputStream(new byte[0]), out));
    }

    @Test public void singlePngMatchesSerialAcrossBufferBoundaries() throws IOException {
        File dir = InstrumentationRegistry.getInstrumentation().getTargetContext().getCacheDir();
        File src = File.createTempFile("source", ".png", dir);
        File dst = File.createTempFile("target", ".png", dir);
        try {
            for (int edge : new int[]{64, 1537}) {
                Bitmap bmp = Bitmap.createBitmap(edge, edge, Bitmap.Config.ARGB_8888);
                Random random = new Random(1);
                int[] row = new int[edge];
                for (int y = 0; y < edge; y++) {
                    for (int x = 0; x < edge; x++) row[x] = random.nextInt() | 0xff000000;
                    bmp.setPixels(row, 0, edge, 0, y, edge, 1);
                }
                try (FileOutputStream out = new FileOutputStream(src)) {
                    assertTrue(bmp.compress(Bitmap.CompressFormat.PNG, 100, out));
                }
                bmp.recycle();
                for (int round = 0; round < 4; round++) {
                    for (boolean parallel : new boolean[]{false, true}) {
                        try (FileInputStream in = new FileInputStream(src);
                             FileOutputStream out = new FileOutputStream(dst)) {
                            long allocated = allocatedBytes();
                            long start = System.nanoTime();
                            if (parallel) ImageCopy.copy(in, out);
                            else {
                                byte[] buffer = new byte[65536];
                                for (int n; (n = in.read(buffer)) >= 0;) out.write(buffer, 0, n);
                            }
                            long elapsed = System.nanoTime() - start;
                            long bytes = allocatedBytes() - allocated;
                            android.util.Log.i("ImageCopyTest", src.length() + " parallel=" + parallel +
                                    " ns=" + elapsed + " allocated=" + bytes);
                        }
                        assertArrayEquals(Files.readAllBytes(src.toPath()), Files.readAllBytes(dst.toPath()));
                    }
                }
                Bitmap result = BitmapFactory.decodeFile(dst.getPath());
                assertEquals(edge, result.getWidth());
                result.recycle();
            }
        } finally {
            src.delete();
            dst.delete();
        }
    }

    private static long allocatedBytes() {
        return Long.parseLong(Debug.getRuntimeStat("art.gc.bytes-allocated"));
    }
}
