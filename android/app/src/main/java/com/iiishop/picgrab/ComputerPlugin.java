package com.iiishop.picgrab;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.util.AtomicFile;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(name = "Computer")
public class ComputerPlugin extends Plugin {
    private static final class Config {
        final String address;
        final String share;
        final String root;
        final String username;
        final String domain;
        final char[] password;

        Config(String address, String share, String root, String username, String domain, char[] password) {
            this.address = address;
            this.share = share;
            this.root = root;
            this.username = username;
            this.domain = domain;
            this.password = password;
        }

        boolean hasPassword() { return password.length > 0; }

        boolean configured() {
            return SmbComputer.tailAddress(address) && !share.isEmpty()
                    && !username.isEmpty() && password.length > 0;
        }

        String targetKey() {
            return address + "\n" + share + "\n" + root;
        }

        void wipe() {
            Arrays.fill(password, '\0');
        }

        JSObject toPublicJson() {
            return new JSObject()
                    .put("address", address)
                    .put("share", share)
                    .put("root", root)
                    .put("username", username)
                    .put("domain", domain)
                    .put("hasPassword", hasPassword())
                    .put("configured", configured());
        }
    }

    private AtomicFile configFile;
    private AtomicFile legacyFile;
    private TransferHub transfers;
    private ScheduledExecutorService worker;
    private final AtomicBoolean syncing = new AtomicBoolean(false);
    private ConnectivityManager.NetworkCallback vpnCallback;

    @Override public void load() {
        File dir = getContext().getNoBackupFilesDir();
        configFile = new AtomicFile(new File(dir, "computer-config.json"));
        legacyFile = new AtomicFile(new File(dir, "computer-ipv4"));
        transfers = TransferHub.get(getContext());
        worker = Executors.newSingleThreadScheduledExecutor();
        transfers.setOnQueueChanged(() -> {
            emitStatus();
            scheduleAutoSyncIfDue();
        });
        registerVpnObserver();
    }

    @Override protected void handleOnResume() {
        if (worker != null && !worker.isShutdown()) {
            worker.execute(() -> {
                transfers.recoverOnBoot();
                emitStatus();
                runAutoSyncIfEligible();
            });
        }
    }

    @Override protected void handleOnDestroy() {
        if (transfers != null) transfers.setOnQueueChanged(null);
        unregisterVpnObserver();
        if (worker != null) worker.shutdownNow();
    }

    private void registerVpnObserver() {
        try {
            ConnectivityManager cm = getContext().getSystemService(ConnectivityManager.class);
            if (cm == null) return;
            NetworkRequest req = new NetworkRequest.Builder()
                    .addTransportType(NetworkCapabilities.TRANSPORT_VPN)
                    .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                    .build();
            vpnCallback = new ConnectivityManager.NetworkCallback() {
                @Override public void onAvailable(Network network) {
                    scheduleAutoSync(800L);
                }
            };
            cm.registerNetworkCallback(req, vpnCallback);
        } catch (RuntimeException ignored) {
            vpnCallback = null;
        }
    }

    private void unregisterVpnObserver() {
        if (vpnCallback == null) return;
        try {
            ConnectivityManager cm = getContext().getSystemService(ConnectivityManager.class);
            if (cm != null) cm.unregisterNetworkCallback(vpnCallback);
        } catch (RuntimeException ignored) {
        } finally {
            vpnCallback = null;
        }
    }

    private synchronized Config readConfig() throws IOException {
        try {
            byte[] bytes = configFile.readFully();
            JSONObject obj = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
            String pass = obj.optString("password", "");
            return new Config(
                    obj.optString("address", ""),
                    obj.optString("share", ""),
                    obj.optString("root", ""),
                    obj.optString("username", ""),
                    obj.optString("domain", ""),
                    pass.toCharArray());
        } catch (FileNotFoundException missing) {
            // Migrate legacy address-only config from 5fc18b8.
            try {
                String legacy = new String(legacyFile.readFully(), StandardCharsets.US_ASCII).trim();
                return new Config(legacy, "", "", "", "", new char[0]);
            } catch (FileNotFoundException ignored) {
                return new Config("", "", "", "", "", new char[0]);
            }
        } catch (JSONException bad) {
            throw new IOException("电脑配置损坏", bad);
        }
    }

    private synchronized void writeConfig(Config cfg) throws IOException {
        JSONObject obj = new JSONObject();
        try {
            obj.put("address", cfg.address);
            obj.put("share", cfg.share);
            obj.put("root", cfg.root);
            obj.put("username", cfg.username);
            obj.put("domain", cfg.domain);
            obj.put("password", new String(cfg.password));
        } catch (JSONException impossible) {
            throw new IOException(impossible);
        }
        FileOutputStream out = null;
        try {
            out = configFile.startWrite();
            out.write(obj.toString().getBytes(StandardCharsets.UTF_8));
            configFile.finishWrite(out);
            legacyFile.delete();
        } catch (IOException error) {
            configFile.failWrite(out);
            throw error;
        }
    }

    private static String normalizeRoot(String raw) {
        if (raw == null) return "";
        String cleaned = raw.trim().replace('\\', '/');
        while (cleaned.startsWith("/")) cleaned = cleaned.substring(1);
        while (cleaned.endsWith("/")) cleaned = cleaned.substring(0, cleaned.length() - 1);
        return cleaned;
    }

    private void emitStatus() {
        notifyListeners("transferChanged", TransferHub.toJson(transfers.snapshot(50)));
    }

    private void scheduleAutoSyncIfDue() {
        TransferEngine.Snapshot snap = transfers.snapshot(1);
        if (snap.waiting <= 0) return;
        long delay = snap.nextEligibleAtMs == null
                ? 200L : Math.max(200L, snap.nextEligibleAtMs - System.currentTimeMillis() + 150L);
        scheduleAutoSync(delay);
    }

    private void scheduleAutoSync(long delayMs) {
        if (worker == null || worker.isShutdown()) return;
        worker.schedule(this::runAutoSyncIfEligible, delayMs, TimeUnit.MILLISECONDS);
    }

    private void runAutoSyncIfEligible() {
        if (!transfers.hasEligibleWaiting()) return;
        Config cfg = null;
        try {
            cfg = readConfig();
            if (!cfg.configured()) return;
            executeSyncLocked(cfg, true);
        } catch (IOException ignored) {
        } finally {
            if (cfg != null) cfg.wipe();
        }
    }

    private JSObject executeSyncLocked(Config cfg, boolean silentWhenEmpty) {
        if (!syncing.compareAndSet(false, true)) {
            return new JSObject()
                    .put("attempted", 0)
                    .put("saved", 0)
                    .put("failed", 0)
                    .put("offline", false)
                    .put("message", "传输正在进行中")
                    .put("snapshot", TransferHub.toJson(transfers.snapshot(50)));
        }
        try {
            if (!cfg.configured()) {
                return new JSObject()
                        .put("attempted", 0)
                        .put("saved", 0)
                        .put("failed", 0)
                        .put("offline", true)
                        .put("message", "请先在电脑设置中填写地址、共享名、用户名和密码")
                        .put("snapshot", TransferHub.toJson(transfers.snapshot(50)));
            }
            if (silentWhenEmpty && !transfers.hasEligibleWaiting()) {
                return new JSObject()
                        .put("attempted", 0)
                        .put("saved", 0)
                        .put("failed", 0)
                        .put("offline", false)
                        .put("message", "")
                        .put("snapshot", TransferHub.toJson(transfers.snapshot(50)));
            }
            TransferEngine.Snapshot before = transfers.snapshot(1);
            if (before.waiting == 0 && before.sending == 0) {
                return new JSObject()
                        .put("attempted", 0)
                        .put("saved", 0)
                        .put("failed", 0)
                        .put("offline", false)
                        .put("message", "")
                        .put("snapshot", TransferHub.toJson(transfers.snapshot(50)));
            }
            if (!transfers.hasEligibleWaiting()) {
                scheduleAutoSyncIfDue();
                return new JSObject()
                        .put("attempted", 0)
                        .put("saved", 0)
                        .put("failed", 0)
                        .put("offline", false)
                        .put("message", "新归档图片正在撤销窗口内，稍后自动补传")
                        .put("snapshot", TransferHub.toJson(transfers.snapshot(50)));
            }
            char[] passCopy = Arrays.copyOf(cfg.password, cfg.password.length);
            TransferEngine.FlushResult res;
            try (SmbComputer pc = SmbComputer.connect(
                    getContext(), cfg.address, cfg.share, cfg.root, cfg.username, passCopy, cfg.domain)) {
                res = transfers.flush(pc, snap -> notifyListeners("transferChanged", TransferHub.toJson(snap)));
            } catch (TransferTarget.TransferException connectErr) {
                res = transfers.flush((jobId, dir, name, sha, bytes, content) -> {
                    throw connectErr;
                }, snap -> notifyListeners("transferChanged", TransferHub.toJson(snap)));
            } catch (IOException connectErr) {
                TransferTarget.TransferException wrapped = new TransferTarget.TransferException(
                        TransferTarget.FailureKind.OFFLINE, "无法连接电脑，恢复连接后自动补传", connectErr);
                res = transfers.flush((jobId, dir, name, sha, bytes, content) -> {
                    throw wrapped;
                }, snap -> notifyListeners("transferChanged", TransferHub.toJson(snap)));
            } finally {
                Arrays.fill(passCopy, '\0');
            }
            JSObject snap = TransferHub.toJson(transfers.snapshot(50));
            notifyListeners("transferChanged", snap);
            return new JSObject()
                    .put("attempted", res.attempted)
                    .put("saved", res.saved)
                    .put("failed", res.failed)
                    .put("offline", res.offline)
                    .put("message", res.message)
                    .put("snapshot", snap);
        } finally {
            syncing.set(false);
        }
    }

    @PluginMethod public void read(PluginCall call) {
        Config cfg = null;
        try {
            cfg = readConfig();
            call.resolve(cfg.toPublicJson());
        } catch (IOException error) {
            call.reject("无法读取电脑设置");
        } finally {
            if (cfg != null) cfg.wipe();
        }
    }

    @PluginMethod public void save(PluginCall call) {
        Config existing = null;
        Config next = null;
        try {
            existing = readConfig();
            String address = call.getString("address", "").trim();
            String share = call.getString("share", "").trim();
            String root = normalizeRoot(call.getString("root", ""));
            String username = call.getString("username", "").trim();
            String domain = call.getString("domain", "").trim();
            String rawPassword = call.getString("password", null);
            boolean clearPassword = Boolean.TRUE.equals(call.getBoolean("clearPassword", false));

            if (address.isEmpty()) {
                next = new Config("", "", "", "", "", new char[0]);
                writeConfig(next);
                call.resolve(next.toPublicJson());
                return;
            }
            if (!SmbComputer.tailAddress(address)) {
                call.reject("请填写 Tailscale 中这台电脑的 IPv4 地址");
                return;
            }
            if (!share.isEmpty()) {
                if (share.contains("/") || share.contains("\\")) {
                    call.reject("共享名不能包含路径分隔符，子目录请填在根目录");
                    return;
                }
                SmbComputer.path(share);
            }
            if (!root.isEmpty()) {
                SmbComputer.path(root);
            }
            char[] password;
            if (clearPassword) {
                password = new char[0];
            } else if (rawPassword != null && !rawPassword.isEmpty()) {
                password = rawPassword.toCharArray();
            } else if (existing.hasPassword()
                    && address.equals(existing.address)
                    && share.equals(existing.share)
                    && username.equals(existing.username)
                    && domain.equals(existing.domain)) {
                password = Arrays.copyOf(existing.password, existing.password.length);
            } else {
                password = new char[0];
            }

            next = new Config(address, share, root, username, domain, password);
            boolean targetChanged = !existing.address.isEmpty() && !existing.targetKey().equals(next.targetKey());
            writeConfig(next);
            if (targetChanged) {
                transfers.pauseWaitingForTargetChange();
            }
            call.resolve(next.toPublicJson());
        } catch (TransferTarget.TransferException error) {
            call.reject(error.userMessage);
        } catch (IOException error) {
            call.reject("无法保存电脑设置");
        } finally {
            if (existing != null) existing.wipe();
            if (next != null) next.wipe();
        }
    }

    @PluginMethod public void openTailscale(PluginCall call) {
        Intent intent = getContext().getPackageManager().getLaunchIntentForPackage("com.tailscale.ipn");
        if (intent == null) {
            call.reject("请在 PicGrab 所在空间安装或启用 Tailscale");
            return;
        }
        try {
            getActivity().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException | SecurityException error) {
            call.reject("请手动打开 Tailscale");
        }
    }

    @PluginMethod public void testConnection(PluginCall call) {
        boolean probeWrite = !Boolean.FALSE.equals(call.getBoolean("probeWrite", true));
        worker.execute(() -> {
            Config cfg = null;
            try {
                cfg = readConfig();
                if (!cfg.configured()) {
                    call.resolve(new JSObject()
                            .put("ok", false)
                            .put("connected", false)
                            .put("kind", TransferTarget.FailureKind.INVALID_TARGET.name())
                            .put("message", "请先填全 Tailscale 地址、共享名、用户名和密码")
                            .put("checkedAtMs", System.currentTimeMillis()));
                    return;
                }
                char[] passCopy = Arrays.copyOf(cfg.password, cfg.password.length);
                try (SmbComputer pc = SmbComputer.connect(
                        getContext(), cfg.address, cfg.share, cfg.root, cfg.username, passCopy, cfg.domain)) {
                    List<String> dirs = pc.listDirectories();
                    String probeFile = probeWrite ? pc.probe() : null;
                    call.resolve(new JSObject()
                            .put("ok", true)
                            .put("connected", true)
                            .put("directoryCount", dirs.size())
                            .put("probeFile", probeFile == null ? JSONObject.NULL : probeFile)
                            .put("kind", JSONObject.NULL)
                            .put("message", probeWrite
                                    ? "连接正常，已读取 " + dirs.size() + " 个目录并核对试写文件 " + probeFile
                                    : "连接正常，已读取 " + dirs.size() + " 个目录")
                            .put("checkedAtMs", System.currentTimeMillis()));
                } finally {
                    Arrays.fill(passCopy, '\0');
                }
            } catch (TransferTarget.TransferException error) {
                call.resolve(new JSObject()
                        .put("ok", false)
                        .put("connected", false)
                        .put("kind", error.kind.name())
                        .put("message", error.userMessage)
                        .put("checkedAtMs", System.currentTimeMillis()));
            } catch (IOException error) {
                call.resolve(new JSObject()
                        .put("ok", false)
                        .put("connected", false)
                        .put("kind", TransferTarget.FailureKind.OFFLINE.name())
                        .put("message", "无法连接电脑，请检查 Tailscale 与共享权限")
                        .put("checkedAtMs", System.currentTimeMillis()));
            } finally {
                if (cfg != null) cfg.wipe();
            }
        });
    }

    @PluginMethod public void listRemoteDirectories(PluginCall call) {
        worker.execute(() -> {
            Config cfg = null;
            try {
                cfg = readConfig();
                if (!cfg.configured()) {
                    call.reject("请先填全电脑共享设置", TransferTarget.FailureKind.INVALID_TARGET.name());
                    return;
                }
                char[] passCopy = Arrays.copyOf(cfg.password, cfg.password.length);
                try (SmbComputer pc = SmbComputer.connect(
                        getContext(), cfg.address, cfg.share, cfg.root, cfg.username, passCopy, cfg.domain)) {
                    List<String> dirs = pc.listDirectories();
                    JSArray array = new JSArray();
                    for (String dir : dirs) array.put(dir);
                    call.resolve(new JSObject().put("paths", array));
                } finally {
                    Arrays.fill(passCopy, '\0');
                }
            } catch (TransferTarget.TransferException error) {
                call.reject(error.userMessage, error.kind.name());
            } catch (IOException error) {
                call.reject("无法读取电脑目录，请检查 Tailscale 连接和共享权限", TransferTarget.FailureKind.OFFLINE.name());
            } finally {
                if (cfg != null) cfg.wipe();
            }
        });
    }

    @PluginMethod public void transferStatus(PluginCall call) {
        call.resolve(TransferHub.toJson(transfers.snapshot(50)));
    }

    @PluginMethod public void syncNow(PluginCall call) {
        worker.execute(() -> {
            Config cfg = null;
            try {
                cfg = readConfig();
                call.resolve(executeSyncLocked(cfg, false));
            } catch (IOException error) {
                call.reject("无法读取电脑配置");
            } finally {
                if (cfg != null) cfg.wipe();
            }
        });
    }

    @PluginMethod public void retryFailed(PluginCall call) {
        worker.execute(() -> {
            transfers.retryFailed();
            Config cfg = null;
            try {
                cfg = readConfig();
                call.resolve(executeSyncLocked(cfg, false));
            } catch (IOException error) {
                call.reject("无法读取电脑配置");
            } finally {
                if (cfg != null) cfg.wipe();
            }
        });
    }
}
