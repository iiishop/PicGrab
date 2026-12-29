package com.iiishop.picgrab;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.util.AtomicFile;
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

@CapacitorPlugin(name = "Computer")
public class ComputerPlugin extends Plugin {
    private AtomicFile target;

    @Override public void load() {
        target = new AtomicFile(new File(getContext().getNoBackupFilesDir(), "computer-ipv4"));
    }

    @PluginMethod public void read(PluginCall call) {
        try {
            String address = new String(target.readFully(), StandardCharsets.US_ASCII);
            call.resolve(new JSObject().put("address", address));
        } catch (FileNotFoundException missing) {
            call.resolve(new JSObject().put("address", ""));
        } catch (IOException error) {
            call.reject("无法读取电脑设置");
        }
    }

    @PluginMethod public void save(PluginCall call) {
        String address = call.getString("address", "");
        if (!address.matches("[0-9.]{0,15}")) {
            call.reject("地址格式有误");
            return;
        }
        FileOutputStream out = null;
        try {
            out = target.startWrite();
            out.write(address.getBytes(StandardCharsets.US_ASCII));
            target.finishWrite(out);
            call.resolve();
        } catch (IOException error) {
            target.failWrite(out);
            call.reject("无法保存电脑设置");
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
}
