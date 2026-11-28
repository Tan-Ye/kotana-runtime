# Kotana Tauri 桌面壳

## 目录

```text
web/                React + Vite 前端（页面、状态和 Tauri IPC 适配）
src/host/desktop.ts Node 侧桌面宿主（JSONL 协议，转发 Runtime 请求）
src-tauri/          Rust 桌面壳、JSONL 桥接和安装配置
```

依赖边界保持为：

```text
WebView → SDK TauriKotanaTransport → Tauri invoke → Rust JSONL Bridge → Node Runtime → RuntimeFacade
```

Rust 只负责窗口、IPC、子进程生命周期和事件转发，不实现领域规则、记忆规则、Provider 逻辑或任务状态机。

## 开发

首次安装依赖：

```powershell
pnpm install
```

只构建前端：

```powershell
pnpm web:build
```

启动 Tauri 开发窗口：

```powershell
pnpm tauri:dev
```

Tauri 开发壳会先执行 Runtime 构建，再启动 `pnpm web:dev`；Rust 侧启动 `dist/host/desktop.js`。

## 生产打包

```powershell
pnpm tauri:build
```

构建前会依次完成 Runtime 构建、Vite UI 构建和 Node.js 随包准备。最终 MSI/NSIS 安装包包含：

- Tauri WebView UI
- 编译后的 `dist/` Runtime
- 当前构建环境的 Node.js 可执行文件

## Runtime 后端路径

Rust 通过以下环境变量定位 Node Runtime：

- `KOTANA_RUNTIME_ROOT`：Runtime 项目根目录，开发时可显式覆盖。
- `KOTANA_NODE_PATH`：Node 可执行文件，开发时可显式覆盖。
- `KOTANA_DATA_DIR`：由 Rust 解析后显式传给 Node 子进程，保证桌面壳和 Runtime 使用同一个数据根。

`KOTANA_RUNTIME_ROOT` 未设置时，Rust 按以下顺序探测「包含 `dist/host/desktop.js` 的 Runtime 根目录」：

1. 开发构建：源码仓库根目录（`target/debug/_up_/` 下只是编译期复制的资源，可能已过期）。
2. 打包运行：资源目录下的 `_up_/` 与资源目录本身（Tauri 用 `_up_` 表示 `../dist` 这类指向上级的资源）。
3. 兜底：可执行文件所在目录及其 `_up_/`。

Node 子进程以该根目录作为工作目录启动；全部探测失败时直接报错，并列出已尝试的路径。

Node 侧入口源码位于 `src/host/desktop.ts`，构建产物是 `dist/host/desktop.js`。Rust 只负责拉起进程和转发 JSONL，不解析任何领域数据。

数据目录解析规则与 `src/runtime/config.ts` 的 `resolveDataDirectory` 保持一致：

1. `KOTANA_DATA_DIR`（相对路径按当前工作目录解析）。
2. 开发环境（`KOTANA_ENV=development`）：仓库根目录下的 `.kotana-dev/`。
3. 正式环境（`KOTANA_ENV=production`）：`KOTANA_INSTALL_DIR` 或可执行文件所在目录下的 `data/`。

`KOTANA_ENV` 未设置时，调试构建按 development、发布构建按 production 处理，避免发布版把数据写进当前工作目录；非法值直接报错并终止启动。

正式运行时 Rust 还会设置 `KOTANA_ENV=production` 和 `KOTANA_INSTALL_DIR`。用户卸载时是否保留数据由安装器策略决定。

WebView2 的 user data folder 如果不特殊处理，会落在 `%LOCALAPPDATA%\<identifier>`。桌面壳通过 `app_directories_override` 把 `local_data` 指向 `<dataDir>/webview`，因此 WebView2 缓存实际位于 `<dataDir>/webview/EBWebView`，不写用户数据目录。

## 单实例

同一数据目录只允许一个实例运行，避免两个进程同时创建 webview 争抢 WebView2 的 user data folder（表现为 `HRESULT 0x800700AA`，请求的资源在使用中）：

- 进程启动时用 `create_new` 独占创建 `<dataDir>/runtime/instance.json`，并监听一个本机回环端口。
- 后续启动的实例读到锁文件后，通过该端口通知已有实例聚焦主窗口，然后自行退出。
- 锁文件里的端口连不上，视为异常退出遗留的僵尸锁，删除后重新竞争。

该守卫不引入第三方依赖，只用标准库实现。

## 桌面形象（外部桌宠）

Kotana 自己不再创建第二个 WebView：

- 主窗口是唯一的 WebView，`capabilities/default.json` 的 `windows` 只有 `["main"]`。
- 桌面形象交给外部桌宠 dsh-pet（独立进程，不是 Tauri 窗口）。Kotana 通过 npm 包 `@ty-toolbox/pet` 的 `PetCompanion` 端口调用它：启动时随机挑一个回环调试端口（`--remote-debugging-port`），从它页面 `configUrl` 读出真实 HTTP 端口，再用包内 `cdp` 模块（`evaluatePetPage` / `findPetPage`）在它自己的渲染页里 `fetch`，完成「取锁 → `broadcast` 一句台词 → 释放锁」。写接口要求令牌，令牌由 dsh-pet 的 `installDesktopAuth` 自动注入页面，Kotana 不保存、也不猜端口。
- 启动前会解包 `<桌宠目录>/resources/app.asar` 成 `resources/app`，并把原包改名成 `app.asar.bak-kotana`。原因是 Electron 43 的 `createReadStream` 打不开 asar 里的文件，桌宠的 `/thumb/*` 会直接断连接，表现成「窗口在但全透明」；Electron 又优先加载 `app.asar`，所以必须改名。官方没有关闭 asar 读取的接口。
- `<dataDir>/pet/owned.json` 记录 `{schemaVersion,pid,debugPort,port,startedAt}`：宿主重启后靠它认领已经在跑的桌宠，避免重复拉起；关闭时按 pid 做进程树杀（Windows 用 `taskkill /PID <pid> /T /F`），结束不掉才报错。
- 桌宠的窗口样式、拖拽、右键菜单、动画都由它自己负责，Kotana 不注入 UI，也不解析它的素材与记忆。
- 碎碎念是 Kotana 自己加的：包内 `PetChatterService` 在桌宠启动后随机等 3–8 分钟说一句，主要说本地台词池，每 4 句让模型按当前人格现编一句；桌宠退出或连续失败 3 次就停。`KOTANA_PET_CHATTER=off` 可关闭。
- 之前的内置悬浮窗（label `pet`、`<dataDir>/runtime/pet-window.json`、`kotana_pet_toggle` / `kotana_main_focus`）已删除；旧数据文件即使残留也不会被读取。

## 托盘、关窗与自启

- 托盘常驻：`create_tray` 建立 id 为 `kotana-tray` 的托盘图标，菜单是「打开主界面 / 退出 Kotana」，左键单击直接回到主窗口。图标复用 `app.default_window_icon()`，所以不需要 `image-png` 特性。
- 关窗只是收起：主窗口的 `CloseRequested` 一律 `prevent_close()` + `hide()`，进程继续在托盘里跑；真正退出只能走托盘菜单。
- 开机自启：`kotana_autostart_get` / `kotana_autostart_set` 读写 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的 `Kotana` 值，走 `reg` 命令，不需要管理员权限。开发构建（`cfg!(debug_assertions)`）下 `set` 直接返回错误，因为 `target/debug/kotana.exe` 没有写进注册表的意义。
- 后端自动重启：Node 子进程退出后，Rust 侧按 0.5s / 1s / 1.5s 退避最多重启三次，成功后替换同一份 `BridgeState` 并发出 `kotana://runtime-restarted`；三次都失败则发出 `kotana://runtime-failed`。前端收到前者会重新 hydrate 并刷新会话，收到后者只显示错误。

## IPC 协议
普通调用统一使用：

```json
{"id":"...","method":"session.list","payload":null}
```

流式聊天使用：

```text
WebView invoke kotana_chat_start
Rust → Node chat.start
Node → Rust event
Rust → WebView kotana://chat-event
```

事件只传流式文本、工具状态和完成结果。API Key 只在 Node 进程内存配置对象中存在，不进入 JSONL 事件、会话、记忆或运行日志。

命令审批通过 `kotana://approval-event` 进入 UI，用户决定再通过 `kotana_command_decide` 回到 Node Runtime 的审批器。

## 当前验证

已验证：

- Runtime TypeScript 类型检查
- Runtime TypeScript 构建
- Vite UI 构建
- Rust `cargo check`
- Rust `cargo test`（实例守卫、数据目录解析、随包桌宠路径解析）
- `pnpm tauri:build`，成功生成 Windows MSI 与 NSIS 安装包
- 开发环境下桌宠的启动、asar 解包、说话、关闭与「不重复启动」实测通过（`owned.json` + CDP）
- `@ty-toolbox/pet` 真实链路：用 `createRuntime()` 组装后对 dsh-pet 0.4.9 跑 `startPet → sayPet → petWork → 设置读写 → stopPet`，全部通过；进程与 `owned.json` 均已回收

已知问题：

- `@ty-toolbox/pet@0.1.0` 的 `clearWork()` 在 dsh-pet 对 `DELETE /work-status` 返回 204 空 body 时会抛 `Unexpected end of JSON input`；当前 Kotana 没有调用该 API，待包 0.1.1 修复。
- `bundledPetVersion()` 返回 `0.4.9-win-x64` 而不是 `0.4.9`，只影响界面「当前版本」显示，更新判断不受影响。

尚未验证：

- 托盘菜单的实际观感，需要 `pnpm tauri:dev` 目视确认
- 碎碎念在默认 3–8 分钟节奏下的长时间表现（只有缩短间隔的短期实测）
- `nsis-hooks.nsh` 的卸载策略，需要重新构建安装包后实测
