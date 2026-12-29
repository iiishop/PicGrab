package com.iiishop.picgrab;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.pm.PackageManager;
import android.database.ContentObserver;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore.Images.Media;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(name = "ShaftWatcher", permissions = {
    @Permission(alias = "legacy", strings = { Manifest.permission.READ_EXTERNAL_STORAGE }),
    @Permission(alias = "images", strings = { Manifest.permission.READ_MEDIA_IMAGES,
            Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED }),
    @Permission(alias = "photos", strings = { Manifest.permission.READ_MEDIA_IMAGES })
})
public class ShaftWatcherPlugin extends Plugin {
    private static final Uri IMAGES = Media.EXTERNAL_CONTENT_URI;
    private static final String[] COLUMNS = { Media._ID, Media.OWNER_PACKAGE_NAME,
            Media.RELATIVE_PATH, Media.DISPLAY_NAME, Media.IS_PENDING, Media.SIZE,
            Media.WIDTH, Media.HEIGHT, Media.ORIENTATION };

    // Session mutations and queries run on Capacitor's serial plugin thread.
    private ContentObserver observer;
    private ShaftSession session;

    private boolean hasAccess() {
        String permission = Build.VERSION.SDK_INT >= 33
                ? Manifest.permission.READ_MEDIA_IMAGES : Manifest.permission.READ_EXTERNAL_STORAGE;
        return getContext().checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void start(PluginCall call) {
        int sdk = Build.VERSION.SDK_INT;
        if (sdk < 29) {
            call.reject("监听需要 Android 10 或更高版本");
        } else if (hasAccess()) {
            begin(call);
        } else {
            requestPermissionForAlias(sdk >= 34 ? "images" : sdk == 33 ? "photos" : "legacy",
                    call, "afterPermission");
        }
    }

    @PermissionCallback
    private void afterPermission(PluginCall call) {
        if (!hasAccess()) {
            call.reject("请在系统设置中允许访问所有照片，才能识别新保存的图片");
            return;
        }
        bridge.execute(() -> begin(call));
    }

    private void begin(PluginCall call) {
        if (observer != null) {
            call.resolve();
            return;
        }
        session = new ShaftSession();
        observer = new ContentObserver(new Handler(Looper.myLooper())) {
            @Override public void onChange(boolean selfChange) {
                if (observer == this) refresh();
            }
        };
        try {
            resolver().registerContentObserver(IMAGES, true, observer);
            scan();
            session.finishBaseline();
            call.resolve();
        } catch (RuntimeException failure) {
            close();
            call.reject("无法读取图库，请检查照片权限后重试");
        }
    }

    private ContentResolver resolver() {
        return getContext().getContentResolver();
    }

    private void scan() {
        // Android 14+ can restrict owner predicates to our own rows. Check the projected owner in Java.
        String where = Media.RELATIVE_PATH + "=?";
        String[] args = { ShaftSession.DIRECTORY };
        try (Cursor rows = resolver().query(IMAGES, COLUMNS, where, args, null)) {
            if (rows == null) throw new IllegalStateException("MediaStore unavailable");
            while (rows.moveToNext()) {
                long id = rows.getLong(0);
                if (session.accept(id, rows.getString(1), rows.getString(2), rows.getString(3),
                        rows.getInt(4) != 0, rows.getLong(5))) {
                    JSObject event = new JSObject();
                    event.put("uri", ContentUris.withAppendedId(IMAGES, id).toString());
                    boolean rotated = rows.getInt(8) % 180 != 0;
                    event.put("width", rows.getInt(rotated ? 7 : 6));
                    event.put("height", rows.getInt(rotated ? 6 : 7));
                    notifyListeners("shaftSaved", event);
                }
            }
        }
    }

    private void refresh() {
        if (observer == null) return;
        try {
            if (!hasAccess()) throw new SecurityException();
            scan();
        } catch (RuntimeException failure) {
            close();
            notifyListeners("watchFailed", new JSObject());
        }
    }

    @Override protected void handleOnResume() {
        bridge.execute(this::refresh);
    }

    @Override protected void handleOnDestroy() {
        bridge.execute(this::close);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        close();
        call.resolve();
    }

    private void close() {
        if (observer != null) resolver().unregisterContentObserver(observer);
        observer = null;
        session = null;
    }
}
