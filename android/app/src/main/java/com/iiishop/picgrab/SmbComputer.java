package com.iiishop.picgrab;

import android.content.Context;
import com.hierynomus.msfscc.fileinformation.FileBasicInformation;
import com.hierynomus.msfscc.fileinformation.FileIdBothDirectoryInformation;
import com.hierynomus.mssmb2.SMBApiException;
import com.hierynomus.smbj.SMBClient;
import com.hierynomus.smbj.SmbConfig;
import com.hierynomus.smbj.auth.AuthenticationContext;
import com.hierynomus.smbj.session.Session;
import com.hierynomus.smbj.share.Directory;
import com.hierynomus.smbj.share.DiskEntry;
import com.hierynomus.smbj.share.DiskShare;
import com.hierynomus.smbj.share.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.ByteArrayInputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import java.util.concurrent.TimeUnit;
import javax.net.SocketFactory;
import static com.hierynomus.msdtyp.AccessMask.*;
import static com.hierynomus.mserref.NtStatus.*;
import static com.hierynomus.msfscc.FileAttributes.*;
import static com.hierynomus.mssmb2.SMB2CreateDisposition.*;
import static com.hierynomus.mssmb2.SMB2CreateOptions.FILE_OPEN_REPARSE_POINT;
import static com.hierynomus.mssmb2.SMB2ShareAccess.*;
import static java.util.EnumSet.of;

/** Single worker, one authenticated share. Caller closes the session and the source stream. */
final class SmbComputer implements AutoCloseable, TransferTarget {
    private final SMBClient client;
    private final DiskShare share;
    private final String root;

    private SmbComputer(SMBClient client, DiskShare share, String root) {
        this.client = client;
        this.share = share;
        this.root = root;
    }

    static boolean tailAddress(String host) {
        if (host == null || !host.matches("100\\.[0-9]{2,3}\\.(0|[1-9][0-9]{0,2})\\.(0|[1-9][0-9]{0,2})")
                || host.equals("100.100.100.100")) return false;
        String[] parts = host.split("\\.");
        int network = Integer.parseInt(parts[1]);
        return !parts[1].startsWith("0") && network >= 64 && network <= 127
                && Integer.parseInt(parts[2]) <= 255 && Integer.parseInt(parts[3]) <= 255;
    }

    static SmbComputer connect(Context context, String address, String share, String root,
                               String user, char[] password, String domain) throws IOException {
        if (!tailAddress(address)) throw new TransferException(FailureKind.INVALID_TARGET, "请填写电脑的 Tailscale IPv4 地址");
        try {
            return open(address, 445, TailSockets.forPeer(context, address), share, root, user, password, domain);
        } catch (TransferException e) {
            throw e;
        } catch (IOException | SecurityException e) {
            throw new TransferException(FailureKind.OFFLINE, "请检查 Tailscale 是否已连接且可访问电脑");
        }
    }

    static SmbComputer open(String host, int port, SocketFactory sockets, String name, String root,
                            String user, char[] password, String domain) throws IOException {
        segment(name);
        path(root);
        if (user.trim().isEmpty() || password.length == 0) throw new TransferException(FailureKind.AUTH_FAILED, "请填写 Windows 用户名和密码");
        SMBClient client = new SMBClient(SmbConfig.builder().withSocketFactory(sockets)
                .withSigningRequired(true).withDfsEnabled(false).withDirectoryLeasingEnabled(false)
                .withTimeout(20, TimeUnit.SECONDS).withSoTimeout(25, TimeUnit.SECONDS).build());
        try {
            Session session = client.connect(host, port)
                    .authenticate(new AuthenticationContext(user, password, domain));
            if (session.isGuest() || session.isAnonymous())
                throw new TransferException(FailureKind.AUTH_FAILED, "共享不允许使用访客身份");
            DiskShare disk = (DiskShare) session.connectShare(name);
            SmbComputer pc = new SmbComputer(client, disk, root);
            try (Folders ignored = pc.folders("", false)) {
                return pc;
            }
        } catch (IOException | RuntimeException error) {
            client.close();
            throw failure(error);
        }
    }

    @Override public void close() { client.close(); }

    private static TransferException failure(Exception e) {
        if (e instanceof TransferException) return (TransferException)e;
        if (e instanceof SMBApiException) {
            switch (((SMBApiException) e).getStatus()) {
                case STATUS_LOGON_FAILURE:
                case STATUS_PASSWORD_EXPIRED:
                case STATUS_ACCOUNT_DISABLED: return new TransferException(FailureKind.AUTH_FAILED, "Windows 登录失败，请检查账户、域和密码");
                case STATUS_BAD_NETWORK_NAME: return new TransferException(FailureKind.INVALID_TARGET, "找不到 Windows 共享，请检查共享名");
                case STATUS_ACCESS_DENIED: return new TransferException(FailureKind.ACCESS_DENIED, "电脑拒绝访问，请检查共享和文件夹的读取、创建及重命名权限");
                case STATUS_DISK_FULL: return new TransferException(FailureKind.IO_ERROR, "电脑磁盘空间不足");
                case STATUS_OBJECT_PATH_NOT_FOUND:
                case STATUS_OBJECT_NAME_NOT_FOUND: return new TransferException(FailureKind.INVALID_TARGET, "电脑目录或文件不存在，请检查根目录并重试");
                default: return new TransferException(FailureKind.IO_ERROR, "电脑共享操作失败，状态码 " + Long.toHexString(((SMBApiException)e).getStatusCode()));
            }
        }
        return new TransferException(FailureKind.OFFLINE, "无法访问电脑，请检查 Tailscale、电脑和共享状态后重试", e);
    }

    private static void segment(String s) throws IOException {
        if (s.isEmpty() || s.length() > 255 || s.endsWith(".") || s.endsWith(" ")
                || s.matches("(?i)(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]) *(\\..*)?"))
            throw new TransferException(FailureKind.INVALID_TARGET, "目录或文件名不适用于 Windows");
        for (int i = 0; i < s.length(); i++)
            if (s.charAt(i) < 32 || "\\/:*?\"<>|".indexOf(s.charAt(i)) >= 0)
                throw new TransferException(FailureKind.INVALID_TARGET, "目录或文件名含 Windows 禁用字符");
    }

    static String path(String relative) throws IOException {
        if (relative.isEmpty()) return "";
        for (String s : relative.split("/", -1)) segment(s);
        return relative.replace('/', '\\');
    }

    private static String join(String parent, String child) {
        return parent.isEmpty() ? child : parent + "\\" + child;
    }

    private static void check(DiskEntry entry) throws IOException {
        long flags = entry.getFileInformation(FileBasicInformation.class).getFileAttributes();
        if ((flags & FILE_ATTRIBUTE_REPARSE_POINT.getValue()) != 0)
            throw new TransferException(FailureKind.INVALID_TARGET, "不能通过链接或联接点访问电脑目录");
    }

    // Keep ancestors open without FILE_SHARE_DELETE until the operation finishes.
    private static final class Folders implements AutoCloseable {
        final Deque<Directory> handles = new ArrayDeque<>();
        String current = "";
        @Override public void close() {
            while (!handles.isEmpty()) handles.pop().closeSilently();
        }
    }

    private Folders folders(String relative, boolean create) throws IOException {
        path(relative);
        Folders dirs = new Folders();
        try {
            boolean inside = false;
            for (String path : new String[]{root, relative}) {
                if (!path.isEmpty()) {
                    for (String component : path.split("/")) {
                        dirs.current = join(dirs.current, component);
                        Directory dir = share.openDirectory(dirs.current, of(FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES),
                                null, of(FILE_SHARE_READ, FILE_SHARE_WRITE), create && inside ? FILE_OPEN_IF : FILE_OPEN,
                                of(FILE_OPEN_REPARSE_POINT));
                        dirs.handles.push(dir);
                        check(dir);
                    }
                }
                inside = true;
            }
            if (dirs.handles.isEmpty())
                dirs.handles.push(share.openDirectory("", of(FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES),
                        null, ALL, FILE_OPEN, of(FILE_OPEN_REPARSE_POINT)));
            return dirs;
        } catch (RuntimeException | IOException e) {
            dirs.close();
            throw failure(e);
        }
    }

    List<String> listDirectories() throws IOException {
        List<String> result = new ArrayList<>();
        Deque<String> queue = new ArrayDeque<>();
        queue.add("");
        while (!queue.isEmpty()) {
            String parent = queue.remove();
            try (Folders dirs = folders(parent, false)) {
                for (FileIdBothDirectoryInformation info : dirs.handles.peek()) {
                    long flags = info.getFileAttributes();
                    String name = info.getFileName();
                    if ((flags & FILE_ATTRIBUTE_DIRECTORY.getValue()) == 0 || name.equals(".") || name.equals("..")
                            || (flags & FILE_ATTRIBUTE_REPARSE_POINT.getValue()) != 0) continue;
                    segment(name);
                    String child = parent.isEmpty() ? name : parent + "/" + name;
                    result.add(child);
                    queue.add(child);
                }
            } catch (RuntimeException e) { throw failure(e); }
        }
        return result;
    }

    String probe() throws IOException {
        byte[] pixel = Base64.getDecoder().decode(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
        return writeVerified("probe", "", "picgrab-test.png", hex(sha().digest(pixel)), pixel.length,
                new ByteArrayInputStream(pixel)).remotePath;
    }

    private static MessageDigest sha() {
        try { return MessageDigest.getInstance("SHA-256"); }
        catch (NoSuchAlgorithmException impossible) { throw new AssertionError(impossible); }
    }

    private static boolean matches(File file, String expected, long size) {
        MessageDigest digest = sha();
        byte[] buffer = new byte[65536];
        long offset = 0;
        while (offset <= size) {
            int n = file.read(buffer, offset);
            if (n < 0) return offset == size && expected.equals(hex(digest.digest()));
            if (n == 0) return false;
            digest.update(buffer, 0, n);
            offset += n;
        }
        return false;
    }

    private boolean existing(String target, String hash, long size) throws IOException {
        try (File file = share.openFile(target, of(FILE_READ_DATA, FILE_READ_ATTRIBUTES), null,
                of(FILE_SHARE_READ), FILE_OPEN, of(FILE_OPEN_REPARSE_POINT))) {
            check(file);
            return matches(file, hash, size);
        } catch (SMBApiException e) {
            if (e.getStatus() == STATUS_OBJECT_NAME_NOT_FOUND) return false;
            throw e;
        }
    }

    static String hex(byte[] bytes) {
        StringBuilder result = new StringBuilder();
        for (byte b : bytes) result.append(String.format(Locale.ROOT, "%02x", b));
        return result.toString();
    }

    private static WriteReceipt receipt(String directory, String name, long size, boolean duplicate) {
        return new WriteReceipt(true, directory.isEmpty() ? name : directory + "/" + name, duplicate, size);
    }

    @Override public WriteReceipt writeVerified(String jobId, String directory, String name, String expected,
                                                 long bytes, InputStream source) throws TransferException {
        if (expected == null || !expected.matches("[0-9a-fA-F]{64}") || bytes <= 0)
            throw new TransferException(FailureKind.VERIFY_FAILED, "缺少图片校验信息");
        expected = expected.toLowerCase(Locale.ROOT);
        try {
            segment(name);
            try (Folders dirs = folders(directory, true)) {
                int dot = name.lastIndexOf('.');
                String ext = dot > 0 && name.length() - dot <= 12 ? name.substring(dot) : "";
                String[] names = {name, "picgrab-" + expected + ext};
                // A lost acknowledgement must not require another upload or even write permission.
                for (String candidate : names)
                    if (existing(join(dirs.current, candidate), expected, bytes))
                        return receipt(directory, candidate, bytes, true);
                return publish(dirs, directory, names, expected, bytes, source);
            }
        } catch (IOException | RuntimeException e) { throw failure(e); }
    }

    private WriteReceipt publish(Folders dirs, String directory, String[] names, String expected, long bytes,
                                 InputStream source) throws IOException {
        try (File temp = share.openFile(join(dirs.current, ".picgrab-" + UUID.randomUUID() + ".part"),
                     of(FILE_READ_DATA, FILE_WRITE_DATA, FILE_READ_ATTRIBUTES, DELETE), null,
                     of(FILE_SHARE_READ), FILE_CREATE, of(FILE_OPEN_REPARSE_POINT))) {
            boolean cleanup = true;
            try {
                MessageDigest digest = sha();
                byte[] buffer = new byte[65536];
                long size = 0;
                while (true) {
                    int n;
                    try { n = source.read(buffer); }
                    catch (IOException e) {
                        throw new TransferException(FailureKind.SOURCE_MISSING, "手机图片读取失败，请检查归档副本");
                    }
                    if (n < 0) break;
                    if (n == 0 || size + n > bytes || temp.write(buffer, size, 0, n) != n) throw new TransferException(FailureKind.VERIFY_FAILED, "电脑未完整写入图片");
                    digest.update(buffer, 0, n);
                    size += n;
                }
                if (size != bytes || !hex(digest.digest()).equals(expected))
                    throw new TransferException(FailureKind.VERIFY_FAILED, "手机图片内容已变化，未传入目标文件");
                temp.flush();
                if (!matches(temp, expected, size)) throw new TransferException(FailureKind.VERIFY_FAILED, "电脑回读内容不一致，请重试");
                for (String candidate : names) {
                    String target = join(dirs.current, candidate);
                    try {
                        // If the rename reply is lost the handle may already name the final image.
                        cleanup = false;
                        temp.rename(target, false);
                        check(temp);
                        return receipt(directory, candidate, size, false);
                    } catch (SMBApiException collision) {
                        cleanup = true;
                        if (collision.getStatus() != STATUS_OBJECT_NAME_COLLISION) throw collision;
                        if (existing(target, expected, size)) return receipt(directory, candidate, size, true);
                    }
                }
                throw new TransferException(FailureKind.INVALID_TARGET, "目标文件名冲突，未覆盖已有文件");
            } finally {
                if (cleanup) temp.deleteOnClose();
            }
        }
    }
}
