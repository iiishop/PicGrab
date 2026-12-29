package com.iiishop.picgrab;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.List;
import java.security.MessageDigest;
import javax.net.SocketFactory;
import org.junit.Test;
import static org.junit.Assert.*;

public class SmbComputerTest {
    @Test public void rejectsOtherNetworksAndAmbiguousPaths() throws Exception {
        for (String host : List.of("localhost", "100.63.0.1", "100.128.0.1", "100.64.00.1",
                "100.64.2.256", "100.100.100.100", "100.64.0.1:445"))
            assertFalse(SmbComputer.tailAddress(host));
        assertTrue(SmbComputer.tailAddress("100.64.1.2"));
        for (String path : List.of("../foo", "a/../b", "/foo", "a//b", "a\\b", "C:/", "a:ads",
                "a/CON.jpg", "a/.. ", "a/dir.", "a/*", "foo/"))
            assertThrows(IOException.class, () -> SmbComputer.path(path));
        assertEquals("收藏\\角色\\甲\\立绘", SmbComputer.path("收藏/角色/甲/立绘"));
    }

    // Run explicitly in a disposable network namespace with the loopback Samba fixture.
    public static void main(String[] args) throws Exception {
        String dir = "收藏/角色/甲/立绘";
        byte[] first = new byte[150000];
        byte[] other = first.clone();
        other[149999] = 1;
        try (SmbComputer pc = fixture("images")) {
            List<String> folders = pc.listDirectories();
            assertEquals(6, folders.size());
            assertTrue(folders.containsAll(List.of(dir, "收藏/角色/乙/立绘")));
            assertEquals("picgrab-test.png", pc.probe());
            assertEquals(TransferTarget.FailureKind.VERIFY_FAILED, assertThrows(TransferTarget.TransferException.class,
                    () -> pc.writeVerified("job", dir, "changed.png", "0000000000000000000000000000000000000000000000000000000000000000", first.length,
                            new ByteArrayInputStream(first))).kind);
            assertEquals("a.png", write(pc, dir, "a.png", first));
            assertThrows(IOException.class, () -> write(pc, dir, "bad.png", new byte[0]));
        }
        // Discard the first receipt and reconnect.
        try (SmbComputer pc = fixture("images")) {
            assertEquals("picgrab-test.png", pc.probe());
            TransferTarget.WriteReceipt retry = pc.writeVerified("job", dir, "a.png",
                    SmbComputer.hex(MessageDigest.getInstance("SHA-256").digest(first)), first.length,
                    new ByteArrayInputStream(new byte[0]));
            assertTrue(retry.verified && retry.deduplicated);
            assertEquals("a.png", write(pc, dir, "a.png", first));
            String second = write(pc, dir, "a.png", other);
            assertNotEquals("a.png", second);
            assertEquals(second, write(pc, dir, "a.png", other));
            assertEquals("x.png", write(pc, "新建/图", "x.png", other));
        }
        try (SmbComputer pc = fixture("readonly")) {
            TransferTarget.TransferException denied = assertThrows(TransferTarget.TransferException.class, () -> write(pc, dir, "deny.png", first));
            assertEquals(TransferTarget.FailureKind.ACCESS_DENIED, denied.kind);
            assertTrue(denied.getMessage(), denied.getMessage().contains("权限"));
        }
    }

    private static String write(SmbComputer pc, String dir, String name, byte[] content) throws Exception {
        String hash = SmbComputer.hex(MessageDigest.getInstance("SHA-256").digest(content));
        TransferTarget.WriteReceipt r = pc.writeVerified("job", dir, name, hash, content.length,
                new ByteArrayInputStream(content));
        assertTrue(r.verified);
        assertTrue(r.remotePath.startsWith(dir + "/"));
        assertEquals(content.length, r.writtenBytes);
        return r.remotePath.substring(dir.length() + 1);
    }

    private static SmbComputer fixture(String share) throws IOException {
        return SmbComputer.open("127.0.0.1", 1445, SocketFactory.getDefault(), share, "root",
                "root", "synthetic".toCharArray(), "");
    }
}
