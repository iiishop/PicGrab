# PicGrab

Android 手机选图应用。当前脚手架只显示 PicGrab 启动页和运行平台，尚未接入图站或文件传输。

## 在 Windows 上运行

准备 Node.js 24 或更高版本、npm 和 Android Studio，安装 Android SDK Platform 37。使用 Android 8.0（API 26）或更高版本的手机或模拟器。

在仓库根目录打开 Git Bash，运行

```bash
npm ci
npm run android
```

等待 Android Studio 完成 Gradle 同步，选择设备，点击 Run。启动后应看到 PicGrab 和 Android。

## 开发

- 修改 `src/` 下的 React 页面后，执行 `npm run sync` 再在 Android Studio 中重新运行。该命令会做 TypeScript 类型检查、Vite 构建并将资源和插件同步到 `android/`。
- `npm run dev` 仅供本地快速预览，页面显示“开发预览”。原生功能需在 Android 上验证。
- 如需从 Git Bash 构建调试包，先配置 JDK 21 或更高版本和 `ANDROID_HOME`，再运行 `npm run sync && ./android/gradlew -p android assembleDebug`。产物在 `android/app/build/outputs/apk/debug/app-debug.apk`。

应用 ID 为 `com.iiishop.picgrab`。原生工程已纳入版本管理，无需再次运行 `cap add`。

## 合并后自动发版

PR 合入 `main` 后，Android Release 工作流构建合并提交，签名并验签，然后在 [GitHub Releases](https://github.com/iiishop/PicGrab/releases) 发布 `PicGrab-0.1.N.apk`，标签为 `v0.1.N`。N 取工作流运行编号，Android versionCode 为 N + 1。关闭未合并的 PR 不发版，编号可能跳号。直接推送不触发。

发布使用仓库 Actions Secrets 中的 `PICGRAB_KEYSTORE_BASE64`（PKCS12，别名 picgrab）和 `PICGRAB_STORE_PASSWORD`。请保留同一签名和递增的版本号，避免影响覆盖安装。本地 debug 包签名不同，切换到发布包前需要卸载同包名的调试版，卸载会清除应用数据。
