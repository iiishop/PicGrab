# PicGrab

Android 手机选图应用。可监听 Shaft 保存的新图片，支持多级目录分拣、经 Tailscale 连接 Windows 共享目录导入分类与离线补传。

## 在 Windows 上运行

准备 Node.js 24 或更高版本、npm 和 Android Studio，安装 Android SDK Platform 37。使用 Android 8.0（API 26）或更高版本的手机或模拟器。

在仓库根目录打开 Git Bash，运行

```bash
npm ci
npm run android
```

等待 Android Studio 完成 Gradle 同步，选择设备，点击 Run。首次启动时设定本地初始时间，精确到分钟。

## 监听 Shaft 保存

在 Android 10 及以上，将 PicGrab 和 Shaft 放在同一个系统空间。点「开始扫描」并允许访问所有照片。以后冷启动会自动补扫，前台监听新图。设置里把初始时间调早会补扫差值，调晚不会清理已入库图片。

选择或新建主题，长按图片后拖向文件夹，或松手再点选。向下只从当前主题隐藏。手机副本写入 `Pictures/PicGrab/<相对目录>/` 并从所有主题的待分拣列表移除。两种操作均可在 3 秒内撤销，保留 Shaft 原图。文件夹页可逐层新建、浏览并查看已归档副本。任一目录可设为主题，水滴对应其直接子目录。选择主题时显示完整相对路径。空目录在首次归档时才实际落盘。

- 监听时查询系统图库中 `Pictures/` 根目录、`Pictures/ShaftImages*` 与 `DCIM/ShaftImages*` 下的元数据。来源放行空值（Android 14+ / 国产 ROM 隐藏第三方包名时）、`ceui.pixiv*`、`ceui.lisa.pixiv` 与 `com.vivo.xspace`，排除无关来源；`Pictures/` 根目录要求匹配 7–11 位 Pixiv 作品 ID 命名（排除 `IMG_`、`Screenshot_`、`mmexport` 等非作品图），尚未发布或大小为零的图片不会触发。
- `src/useLibrary.ts` 在启动前订阅 `shaftSaved` 和 `watchFailed`，按媒体 ID 去重，以 Android SQLite 账本为准。图片通过 Capacitor 在本机读取，不上传。

## 传输

底栏「传输」集中显示电脑设置、Tailscale 入口、连接测试、电脑目录导入和实时传输队列。

- 在 Android 上配置电脑的 Tailscale IPv4、Windows 共享名、共享内可选根目录以及建议仅限该目录权限的本地账户，配置与凭据仅保存在本机 `noBackupFilesDir`，不随应用备份、不入仓。
- 点「测试连接并试写」可验证只经 Tailscale 私网连到电脑共享、读取目录列表并在根下试写核对一张 1×1 合成图 `picgrab-test.png`；点「导入电脑目录」可按完整相对路径幂等导入任意层级目录，不清除本地分类。
- 手机分拣不等待网络，仅新归档图片进入独立持久化队列（带 3.5 秒撤销窗，3 秒内撤销不传），不上传历史归档。电脑休眠、离线或重启后保留待传任务，切回 Tailscale 回到 PicGrab 自动补传或手动点「立即补传」；仅在回读校验并禁止覆盖重命名成功后记为「已存电脑」，拒绝写入等失败保留原因并支持重试。更换电脑目标时自动暂停旧待传任务，避免误传到新目标。

## 开发

- 运行 `node --test tests/*.mjs` 检查去重和分列。界面采用 [StyleKit Apple 风格](https://www.stylekit.top/api/design/apple-style/design.md?locale=zh)，常规过渡 500 ms。系统减弱动态时保留文字提示与短淡换。
- 可选的浏览器回归用 `uv run --with playwright playwright install chromium` 准备浏览器，再运行 `uv run tests/browser.py`。脚本启动本地 Vite，使用内存 Mock 验证来图、长按点选、重复提交和失败复位。

- 修改 `src/` 下的 React 页面后，执行 `npm run sync` 再在 Android Studio 中重新运行。该命令会做 TypeScript 类型检查、Vite 构建并将资源和插件同步到 `android/`。
- `npm run dev` 仅供本地快速预览，使用空的内存 Mock，刷新会重置。原生功能需在 Android 上验证。
- 如需从 Git Bash 构建调试包，先配置 JDK 21 或更高版本和 `ANDROID_HOME`，再运行 `npm run sync && ./android/gradlew -p android assembleDebug`。产物在 `android/app/build/outputs/apk/debug/app-debug.apk`。

应用 ID 为 `com.iiishop.picgrab`。原生工程已纳入版本管理，无需再次运行 `cap add`。

## 合并后自动发版

PR 合入 `main` 后，Android Release 工作流构建合并提交，签名并验签，然后在 [GitHub Releases](https://github.com/iiishop/PicGrab/releases) 发布 `PicGrab-0.1.N.apk`，标签为 `v0.1.N`。N 取工作流运行编号，Android versionCode 为 N + 1。关闭未合并的 PR 不发版，编号可能跳号。推送到 `main` 后按提交 SHA 查询本仓库已合入该分支的 PR。直接推送无匹配时只运行检查，最多等待 35 秒重查。查询出错时工作流失败，不签名或发布。

发布使用仓库 Actions Secrets 中的 `PICGRAB_KEYSTORE_BASE64`（PKCS12，别名 picgrab）和 `PICGRAB_STORE_PASSWORD`。请保留同一签名和递增的版本号，避免影响覆盖安装。本地 debug 包签名不同，切换到发布包前需要卸载同包名的调试版，卸载会清除应用数据。
