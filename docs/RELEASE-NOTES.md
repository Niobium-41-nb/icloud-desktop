## v1.0.5 更新

- 修复任务栏显示 Electron 原子图标和「Electron」名称的问题：早期开发留在开始菜单的
  `Electron.lnk` 指向 `node_modules\electron\dist\electron.exe`，却带着正式的
  AppUserModelID `com.icloud.desktop`，Windows 因此用它的名称与图标作为任务栏分组。
  安装脚本与应用启动时会清理这一残留快捷方式；若启动时才发现残留，应用会在创建窗口前
  自动重启一次，让任务栏立即恢复显示 iCloud 云图标，无需手动退出再打开。
- 未打包的开发运行改用独立的 `com.icloud.desktop.dev`，不再占用正式版本的身份，
  避免再次污染任务栏分组、通知归属与跳转列表。
- 修复 AUMID 图标仍指向旧开发构建目录的问题：每个版本首次启动时把图标复制到
  `%APPDATA%\iCloudDesktop` 下的版本化文件，并让 AppUserModelID 指向该副本，
  不再依赖可能被清理或升级替换的构建目录；安装脚本也会写入正确图标。
- 测试：新增 12 条应用身份断言，`npm test` 覆盖 25 个源码文件、141 项断言。

## v1.0.4 更新

- 深链接冷启动直接打开目标模块（`icloud://photos` 等），不再先加载首页再跳转；
  同时避免启动未完成时第二个实例或 `open-url` 创建重复窗口。
- 启动页恢复更严格：只恢复 CloudOS 的 HTTPS 页面，登录 iframe、`about:blank`、
  Blob 与带凭据/非标准端口的地址不再被记住。
- 权限按来源白名单授予：只有 Apple 白名单来源可获得通知、全屏、剪贴板写入等能力，
  外部来源一律拒绝。
- 外链统一校验：`javascript:`、`data:`、`file:` 等协议不再交给系统处理，右键菜单
  同步隐藏不安全的「在默认浏览器中打开」入口。
- 下载文件名过滤双向文本控制符，避免扩展名伪装，并兼容 `CON .txt` 等保留设备名写法。
- 缩放滚轮设置合并写盘并在退出前落盘；补齐页面加载、对话框与设置保存的失败处理，
  修复设置窗口最小化后无法唤起。
- 安装脚本覆盖安装前结束占用旧文件的进程；卸载脚本安全枚举进程，避免单个受保护
  进程导致卸载中断。
- 测试：新增全部源码语法预检，`npm test` 覆盖 23 个源码文件，以及 64 条跳转/启动页/
  深链接断言、18 条下载断言、47 条外壳断言，共 129 项断言通过。

## v1.0.3 更新

- 发行方式改为 **NSIS 安装包**：下载 `iCloud-1.0.3-Setup-x64.exe` 双击安装，
  按用户安装到 `%LOCALAPPDATA%\Programs\iCloud`，不需要管理员权限，可改安装目录。
- 安装过程自动创建开始菜单与桌面快捷方式并写入 AppUserModelID（系统通知归属为
  iCloud 的前提）、注册 `icloud://` 深链接，并在「应用和功能」中登记卸载项。
- 卸载默认保留登录状态与设置；要清空数据，卸载后删除 `%APPDATA%\iCloudDesktop`。
- 安装包约 121 MB，比便携 ZIP（约 151 MB）小 30 MB。
- 便携 ZIP 仍然提供：解压即用，但需要手动运行目录内的 `install.ps1` 才能获得
  正确的通知归属。
- 打包配置移到 `electron-builder.yml`；`npm run dist` 生成安装包，
  `npm run package` 继续生成便携目录，CI 两个都产出。

## v1.0.2 更新

- 新增右键菜单：撤销 / 重做 / 剪切 / 复制 / 粘贴 / 全选、拼写建议、复制链接地址、
  复制图片、检查元素。此前站内输入框无法用鼠标粘贴，链接也无法复制。
- 新增前进 / 后退：`Alt` `←` `→` 与鼠标侧键，菜单项随浏览历史自动灰显；
  另补 `F5` / `Shift+F5` 刷新。
- 安全加固：外部域名在 30x 重定向时同样被拦下并交给默认浏览器，此前只拦点击导航。
- 修复缩放跳档：从非整数档位（如 105%）缩小时会跳过 100%。
- 修复第 11 个模块的 `Alt+10` 快捷键静默失效（Chromium 只解析单数字键）。
- 修复通知对象被回收后「下载完成 → 定位文件」点击无响应。
- 窗口几何按显示器工作区收缩，拔掉副屏不再留下屏幕外的窗口；设置窗口在
  768p 屏幕上不再溢出。
- 性能：下载进度刷新节流到 10 Hz，日志轮转不再逐行 `stat`，`icloud://`
  协议不再每次启动重写注册表。
- 设置页「清除网站数据」改为二次确认，并一并清除 HTTP 认证缓存。
- 测试：新增缩放、窗口几何、右键菜单与加速键断言，`npm test` 共 85 项通过。

## v1.0.1 更新

- 加固应用内导航边界，仅允许可信 HTTPS 来源及同源 Blob，拒绝不安全协议、
  内嵌凭据和非标准端口。
- 修复并发下载重名路径冲突，兼容 Windows 保留文件名，并修正多任务下载进度。
- 优化任务栏与托盘图标，提供 16–256 px 多档 ICO，适配 100%–200% 缩放。
- 新增下载回归测试，导航与下载共 48 项断言全部通过。

## 安装

下载 `iCloud-<tag>-win32-x64.zip`，解压后在目录内执行：

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1
```

脚本会复制到 `%LOCALAPPDATA%\Programs\iCloud`、创建开始菜单与桌面快捷方式
（写入 AppUserModelID，这是系统通知显示为 iCloud 的前提）、注册 `icloud://`
协议，并启动应用。不需要管理员权限。

也可以直接双击解压目录里的 `iCloud.exe` 便携运行，代价是通知归属会显示为
`Electron`（没有带 AUMID 的快捷方式）。

## 包含内容

- `iCloud.exe` + Electron 运行时（Chromium 152 / Electron 44）
- `install.ps1` / `uninstall.ps1`
- 完整源码见仓库，`npm run package` 可本地复现同样的构建

## 卸载

```powershell
powershell -ExecutionPolicy Bypass -File uninstall.ps1           # 保留登录状态
powershell -ExecutionPolicy Bypass -File uninstall.ps1 -PurgeData # 一并删除数据
```

## 须知

- 需要 Windows 10/11 x64 与 Apple 账户；iCloud 中国区由云上贵州运营。
- 本项目与 Apple Inc. 无关联，不含 Apple 的代码或素材，运行时加载公开的
  `https://www.icloud.com.cn/` 页面，登录在 Apple 官方页面内完成。
- 应用完全退出后收不到后台推送（Electron 不具备浏览器级 Web Push 服务），
  在托盘常驻期间更新正常到达。
