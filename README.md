# PicGrab

Android 手机选图应用。可监听 Shaft 保存的新图片，尚未接入文件传输。

## 在 Windows 上运行

准备 Node.js 24 或更高版本、npm 和 Android Studio，安装 Android SDK Platform 37。使用 Android 8.0（API 26）或更高版本的手机或模拟器。

在仓库根目录打开 Git Bash，运行

```bash
npm ci
npm run android
```

等待 Android Studio 完成 Gradle 同步，选择设备，点击 Run。启动后应看到 PicGrab 和「开始监听」。

## 监听 Shaft 保存

在 Android 10 及以上，将 PicGrab 和 Shaft 放在同一个系统空间。点「开始监听」，允许访问所有照片，等页面显示「监听中」。切换到 Shaft，用默认设置保存两张有权保存的插画，再用别的应用保存一张。返回 PicGrab 应看到 2 张图片的双列瀑布流。停止后保留本轮预览，重新开始时清空。点「停止监听」后保存的图片，在下次开始时也不会计入。

- 监听时查询系统图库中 `Pictures/ShaftImages/` 下的元数据。来源须为 `ceui.pixiv`，文件名以 `_作品ID` 或 `_作品ID_p页码` 加扩展名结尾。自定义模板、来源被隐藏、尚未发布或大小为零的图片不会触发。
- 每个新的媒体行在本次监听内发一次应用内事件 `shaftSaved`，参数为 `{ uri: string, width: number, height: number }`，订阅入口见 `src/ShaftMonitor.tsx`。重复通知和同一行的覆盖写入不会重复计数。瀑布流按收到顺序追加，用宽高预留版面，尺寸缺失时用方形框完整显示。通过 Capacitor 在本机按需读取图片，不上传。
- 监听期间会在回到前台时补查。页面所属的 Activity 被销毁或进程被清理后，需要重新开始，不补发历史图片。

## 开发

- 运行 `node --test tests/layout.test.mjs` 检查去重和分列。图片入场参考 KitesMotion #42，使用 260/26 弹簧和 40 ms 错峰，系统减少动态效果时直接显示。

- 修改 `src/` 下的 React 页面后，执行 `npm run sync` 再在 Android Studio 中重新运行。该命令会做 TypeScript 类型检查、Vite 构建并将资源和插件同步到 `android/`。
- `npm run dev` 仅供本地快速预览，页面显示“开发预览”。原生功能需在 Android 上验证。
- 如需从 Git Bash 构建调试包，先配置 JDK 21 或更高版本和 `ANDROID_HOME`，再运行 `npm run sync && ./android/gradlew -p android assembleDebug`。产物在 `android/app/build/outputs/apk/debug/app-debug.apk`。

应用 ID 为 `com.iiishop.picgrab`。原生工程已纳入版本管理，无需再次运行 `cap add`。

## 合并后自动发版

PR 合入 `main` 后，Android Release 工作流构建合并提交，签名并验签，然后在 [GitHub Releases](https://github.com/iiishop/PicGrab/releases) 发布 `PicGrab-0.1.N.apk`，标签为 `v0.1.N`。N 取工作流运行编号，Android versionCode 为 N + 1。关闭未合并的 PR 不发版，编号可能跳号。推送到 `main` 后按提交 SHA 查询本仓库已合入该分支的 PR。直接推送无匹配时只运行检查，最多等待 35 秒重查。查询出错时工作流失败，不签名或发布。

发布使用仓库 Actions Secrets 中的 `PICGRAB_KEYSTORE_BASE64`（PKCS12，别名 picgrab）和 `PICGRAB_STORE_PASSWORD`。请保留同一签名和递增的版本号，避免影响覆盖安装。本地 debug 包签名不同，切换到发布包前需要卸载同包名的调试版，卸载会清除应用数据。
