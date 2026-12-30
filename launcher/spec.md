# 模块 2 规格（修订）：轻量启动器 + 主界面设置中心 + 便携包

## 1. 目标

- `kotana-launcher.exe`：小型 Rust 常驻进程，**不使用 Tauri / WebView2**。
  - 纯 Win32 托盘。
  - 启停、重启 Runtime。
  - 管理 `config.json` 与 Windows 凭据管理器。
  - 向主界面提供本机 JSON 控制 API。
  - 单实例、隐藏控制台。
- 现有主界面（Tauri + React）新增「设置中心」：
  - Provider / 模型 / BaseUrl / API Key。
  - Runtime 状态与启动、停止、重启。
  - QQ 扫码二维码内嵌展示。
  - 会话、记忆、任务、日志仍然只读。
- Runtime 调整：
  - 没有 API Key 也能正常启动；调用模型时才返回「未配置 API Key」。
  - 主界面由启动器管理时传 `--no-tray`，关闭窗口改为隐藏。
- 便携包：
ode.exe + kotana-launcher.exe + app + pet + web-console + data + portable-manifest.json`。

## 2. 非目标

- 不提供浏览器管理页。
- 不做 Runtime 热重载；设置保存后由用户手动重启 Runtime 生效。
- 主界面不新增派活、建任务、写记忆等业务写入。
- 不做自动更新、数字签名、信任链、覆盖升级或失败回滚；提供便携包全新目录安装脚本（不含 UI），实现 Windows 当前用户级开机自启（HKCU Run），不做系统级服务。

## 3. 架构

```text
kotana-launcher.exe（常驻、无控制台）
  ├─ 纯 Win32 托盘
  ├─ 本机控制 API（127.0.0.1 + Bearer 令牌）
  │    └─ 只给主界面的 launcher_request 调用
  ├─ config.json + Windows 凭据管理器
  ├─ node app/dist/cli/entry.js run（子进程）
  └─ 需要时调用 Runtime /web/start 拉起主界面

主界面（现有 Tauri + React）
  ├─ kotana_request → Runtime（16 个只读方法，保持不变）
  └─ launcher_request → 启动器控制 API（仅设置中心）
       ├─ 设置、启停、重启
       └─ QQ 扫码
```

边界：

- 启动器拥有配置、凭据和 Runtime 生命周期。
- 主界面不直接读写 `config.json` 或凭据；只通过启动器 API。
- Runtime 不认识启动器，仍只暴露原有 `control.json` 控制接口。

## 4. 启动器目录

把原来的 `launcher/src-tauri` 改为普通 Rust crate：

```text
launcher/
  package.json                 # 仅保留脚本入口
  Cargo.toml
  Cargo.lock
  build.rs                     # 嵌入托盘图标
  launcher.rc
  icons/icon.ico
  src/
    main.rs                    # 参数、启动流程、退出
    layout.rs                  # 复用：根目录/node/pet/主界面路径
    settings.rs                # 复用：config.json 读写
    secrets.rs                 # 复用：Windows 凭据管理器
    control.rs                 # 复用：Runtime control.json 客户端
    runtime.rs                 # 复用：Runtime 启停与日志
    instance.rs                # 复用：启动器单实例
    launcher_server.rs         # 新增：本机 JSON 控制 API
    tray.rs                    # 新增：纯 Win32 托盘
  scripts/
    dev.mjs
    pack.mjs
  spec.md
  tasks.md
```

删除：`src-tauri`、`tauri.conf.json`、`capabilities`、`lib.rs` 的 Tauri 代码、`launcher/web/` 浏览器资源。

Cargo 依赖：`serde`、`serde_json`、`windows-sys`（Foundation、Credentials、
UI_Shell、UI_WindowsAndMessaging、System_LibraryLoader、Graphics_Gdi）；
构建依赖 `embed-resource` 用于嵌入 `.ico`。不依赖 Tauri。

## 5. 启动器控制 API

- 监听 `127.0.0.1` 随机端口，32 字节随机令牌。
- 写入 `<dataDir>/launcher/control.json`：
  `{ schemaVersion: 1, pid, port, token, startedAt }`。
- 所有请求带 `Authorization: Bearer <token>`，响应信封
  `{ok:true,data}` / `{ok:false,error}`。
- 端点：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/status` | 启动器、Runtime、设置、QQ 状态 |
| POST | `/settings` | 保存 Provider/模型/BaseUrl/API Key，不重启 |
| POST | `/runtime/start` | 启动 Runtime |
| POST | `/runtime/stop` | 停止 Runtime |
| POST | `/runtime/restart` | 停止后重新启动 |
| POST | `/web/start` | 确保 Runtime 运行并拉起主界面 |
| POST | `/qq/bind` | 调 Runtime `/qq/bind` |
| GET | `/qq/status` | 调 Runtime `/qq/bind` 读取阶段 |
| POST | `/quit` | 停止 Runtime、退出启动器 |

`GET /status` 返回：

```json
{
  "root": "...",
  "dataDir": "...",
  "environment": "development|production",
  "configured": false,
  "runtime": {
    "running": true,
    "pid": 1234,
    "provider": "deepseek",
    "model": "deepseek-chat",
    "webRunning": false,
    "qqBound": false,
    "qqState": "idle"
  },
  "settings": {
    "provider": "deepseek",
    "model": "deepseek-chat",
    "baseUrl": "https://api.deepseek.com",
    "hasApiKey": false
  },
  "lastError": null
}
```

`configured = provider 已选择且（provider == fake 或 hasApiKey）`；仅用于决定
首次启动是否打开设置中心，不阻止 Runtime 启动。

`POST /settings`：

- provider 白名单：`deepseek`、`openai`、`fake`。
- 留空模型/BaseUrl 时使用默认值。
- `apiKey` 非空才覆盖凭据；空白表示保留原值。
- 保留 `config.json` 未识别字段，原子写入。
- 不返回密钥，只返回 `hasApiKey`。

## 6. Runtime 调整

1. `DeepSeekProvider` 构造时不再因为缺少 `apiKey` 抛错；
   在真正发起模型请求前检查，缺失时抛出
   `DeepSeekProviderError("configuration", "... 缺少 apiKey，请在主界面设置中心配置")`。
   `OpenAICompatibleProvider` 继承同一行为。
2. 更新对应测试：缺少 Key 可构造；调用 `complete` / `stream` 时报配置错误。
3. `WebConsoleProcess.start()` 在环境变量 `KOTANA_WEB_CONSOLE_NO_TRAY=1` 时
   追加 `--no-tray`。启动器在拉起 Runtime 时设置该变量。
4. 主界面 `--no-tray`：跳过托盘创建；关闭主窗口时只隐藏，不退出进程。
5. 不改 Runtime 控制接口；启动器复用 `/status`、`/web/start`、`/qq/bind`、
   `/shutdown`。

## 7. 主界面设置中心

Rust：

- 新增 `launcher_request(method, path, payload)` 命令。
  - 读取 `<dataDir>/launcher/control.json`；缺失或不可达时返回「启动器未运行」。
  - 只允许第 5 节列出的路径，方法匹配。
  - 3 秒超时，JSON 信封解包。
- `kotana_request` 只读白名单保持不变。
- `--no-tray` 参数与关闭隐藏行为。

React：

- `views.ts` 增加 `settings`；`rail.tsx` 增加「设置」入口（齿轮图标）。
- 新增 `settings-view.tsx`：
  - 状态：Runtime 运行/停止、PID、Provider、主界面、QQ、数据目录。
  - 表单：Provider 下拉（DeepSeek/OpenAI 兼容）、模型、BaseUrl、API Key。
  - `hasApiKey` 时占位「已保存，留空表示不修改」。
  - 无 Key 提示：「Kotana 仍会运行；派活与人格记忆在配置 Key 前不可用」。
  - 保存后提示「已保存，重启 Runtime 后生效」，并提供「重启 Runtime」按钮。
  - 启动/停止 Runtime、重启 Runtime、QQ 扫码、退出 Kotana。
  - QQ 扫码轮询 `/qq/status`，SVG 内嵌展示。
- 首次加载时调用 `/status`；`configured=false` 时自动切到设置中心。
- 业务数据仍通过原 `TauriReadOnlyTransport` 读取。

## 8. 启动器启动流程

1. 解析布局；获取单实例锁；第二个实例打开/聚焦主界面后退出。
2. 启动本机控制 API，写 `launcher/control.json`。
3. 创建 Win32 托盘。
4. 读取设置；
   - 若 Runtime 已在运行，直接接管状态。
   - 否则启动 Runtime；没有 Key 也启动，仅注入 provider/model/baseUrl。
5. `configured=false`：调用 Runtime `/web/start` 拉起主界面，前端自动进入设置中心。
6. `configured=true`：只驻留托盘，不主动打开主界面。
7. 退出（托盘、`/quit`、`--stop`）：停止 Runtime、关闭控制 API、删除记录文件。

托盘菜单：

- Runtime 状态（disabled，显示运行中/已停止）
- 打开主界面
- 设置中心
- 启动/停止 Runtime
- 重启 Runtime
- 退出

左键托盘打开主界面；右键显示菜单。3 秒定时刷新 tooltip/状态。

模式参数：

- 无参数：常驻启动。
- `--stop`：读取 `launcher/control.json` 调 `/quit`；不可达时尝试 Runtime `/shutdown`。
- `--status`：打印启动器状态后退出（可选，便于排障）。
- --verify：只校验布局和 production portable-manifest，不启动 Runtime；development 只校验布局。

## 9. 便携包

布局不变：

```text
dist-portable/
  node.exe
  kotana-launcher.exe
  app/{dist,node_modules,package.json}
  pet/{win-unpacked,version.json}
  web-console/kotana-web-console.exe
  data/
  portable-manifest.json
  LICENSE / NOTICE.md
```

`pack.mjs` 调整：

- 启动器 exe：`launcher/target/release/kotana-launcher.exe` > `target/debug` > `--launcher-exe`。
- 主界面、桌宠、`pnpm deploy` 流程不变。
- 保留 `data/`。
- 缺件时给出对应构建命令。

## Windows 用户级开机自启

- 仅 production 便携包允许通过设置中心或 `kotana-launcher --autostart` 修改自启。
- 注册表位置为 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`，值名为
  `Kotana`，值内容为带引号的当前启动器绝对路径，不带额外参数。
- `status` 读取值是否存在以及是否精确指向当前启动器；旧 Kotana 路径视为可迁移，
  明显属于其它程序的同名值拒绝覆盖。设置状态同时返回 `autostartConfigured`、
  `autostartEnabled`、`autostartConflict` 和 `autostartSupported`，前端不得把冲突项
  误显示为可迁移的旧 Kotana 路径。
- `disable` 只删除精确指向当前启动器的值；同名其它程序值不删除并返回可读错误。
- 开发源码树显示功能不可用，不修改开发机注册表；不提供管理员权限提权。
- 用户级 Run 项不能保证应用崩溃恢复、后台服务或所有企业策略下的登录启动；这些属于
  后续安装器/服务方案，不由本模块伪装提供。

命令：

```powershell
kotana-launcher.exe --autostart status
kotana-launcher.exe --autostart enable
kotana-launcher.exe --autostart disable
```
## 9.1 便携包完整性清单

打包完成后生成 `portable-manifest.json`，清单本身不列入 `files`，`data/` 也不
列入，因为它们分别是清单元数据和运行时可变数据。schema `1` 固定如下：

```json
{
  "schemaVersion": 1,
  "product": "kotana",
  "version": "0.1.0",
  "platform": "win32-x64",
  "createdAt": "2026-12-06T00:00:00.000Z",
  "files": [
    { "path": "app/package.json", "size": 123, "sha256": "<64 位小写十六进制>" }
  ]
}
```

约束：

- 根 `package.json` 的 `version` 是发布版本唯一权威来源；打包脚本会检查
  `app`、`launcher`、`web-console` 的 package/Cargo 版本一致后再继续。
- `path` 只能使用便携包根目录下的 POSIX 相对路径；禁止绝对路径、`..`、反斜杠、
  重复项、清单自身和符号链接/Windows reparse point。
- `files` 按 `path` 确定性升序排列；校验文件存在、普通文件类型、大小和 SHA-256。
- 打包脚本写入临时文件后 rename，并立即回读校验；任何错误都以非零状态退出。
- 启动器在 production 环境拉起 Runtime 前执行同一门禁；缺失、损坏、未知 schema、
  版本/平台不匹配或文件篡改都会拒绝启动。development 环境不要求清单。
- 这不是代码签名，也不提供自动更新、覆盖升级或失败回滚；这些能力仍是后续模块。

根脚本：

```text
launcher:dev        node launcher/scripts/dev.mjs
launcher:build      cargo build --manifest-path launcher/Cargo.toml --release
launcher:build:debug cargo build --manifest-path launcher/Cargo.toml
launcher:test       cargo test --manifest-path launcher/Cargo.toml
pack:portable       node launcher/scripts/pack.mjs
```

## 9.2 便携包全新目录安装

`launcher/scripts/install-portable.mjs` 和随包的 `install-kotana.cmd` 只实现一次性全新目录安装，
不覆盖已有安装，不删除 source 或旧安装，不实现安装器 UI。调用契约如下：

```text
install-portable.mjs --source <便携包目录> --target <不存在的目标目录>
install-portable.mjs --source <便携包目录> --target <不存在的目标目录> --data-from <旧安装目录>
```

### 安全前置条件

- source 必须是普通目录，并先完整通过 9.1 的 `portable-manifest.json` 校验；
- target 必须不存在。普通目录、文件、符号链接以及指向不存在位置的 dangling
  junction/reparse point 都视为已存在；
- source、target、dataFrom 不能相等或互相包含；已存在路径的父级不能经过符号链接或
  Windows reparse point；
- `dataFrom` 必须是普通旧安装目录，迁移内容仅为 `data/`。data 树中的符号链接、junction/
  reparse point、路径逃逸、非普通文件和真实目录循环均拒绝；旧安装只读。

### 安装事务边界

1. 在 target 的同一父目录创建本次安装专属 staging；如果创建失败，不清理已有同名目录。
2. 复制 manifest 本身和 manifest `files` 列出的固定文件；创建空的 staging/data/。
3. 如果提供 `dataFrom`，递归复制旧安装 data/，但只写 staging。
4. 对 staging 再次执行完整 manifest 校验，版本必须与 source 相同。
5. 通过同一父目录的 `rename(staging, target)` 作为唯一落地点；成功后 target 必须存在
   `portable-manifest.json`。

复制、data 迁移、staging 二次校验或 rename 失败时，安装器只清理本次创建且身份未变化的
staging，source、旧安装和已存在目标保持不变。当前模块不提供覆盖升级、失败回滚、自动更新、
数字签名或信任链。

稳定错误码包括 `SOURCE_MANIFEST_INVALID`、`TARGET_EXISTS`、`PATH_OVERLAP`、
`REPARSE_POINT_NOT_ALLOWED`、`DATA_SOURCE_LINK_NOT_ALLOWED`、`DATA_SOURCE_PATH_ESCAPE`、
`DATA_SOURCE_CYCLE`、`STAGING_CREATE_FAILED`、`COPY_FAILED`、`STAGING_VERIFY_FAILED` 和
`TARGET_COMMIT_FAILED`。
## 10. 文档与规则

`AGENTS.md`：

- 仓库结构把 `launcher/` 描述为轻量 Rust 启动器，不是 Tauri 应用。
- 主界面规则改为：「业务数据只读；设置中心可通过启动器控制面修改
  Provider/模型/BaseUrl/API Key、启停 Runtime 和 QQ 绑定。」
- 删除「启动器尚未实现」的约束，补充便携包布局与凭据位置。

`README.md`：启动器命令、首次运行流程、便携包说明。

## 11. 验证

1. `cargo test --manifest-path launcher/Cargo.toml`
   若 Windows 资源编译或 Cargo build script 在受限环境失败，不能降级为通过；
   必须在可正常运行 Windows 工具链的环境复跑。
2. `cargo test --manifest-path web-console/src-tauri/Cargo.toml`
3. `pnpm typecheck`
4. `pnpm test`
5. `pnpm build`
6. `pnpm web:build`（主界面前端新视图）
7. `pnpm launcher:build:debug`
8. 临时目录跑 `pack.mjs` 冒烟
9. 手工冒烟：
   - 无配置：启动器拉起 Runtime + 主界面设置中心。
   - 无 Key：Runtime 正常运行，模型调用报配置错误，设置中心仍可打开。
   - 保存 Key：提示手动重启；重启后 Provider 生效。
   - QQ 扫码二维码在设置中心显示。
   - 托盘启停、单实例、`--stop`。
   - 主界面关闭窗口只隐藏，不产生第二个托盘图标。

## 12. 已知限制

- 重启 Runtime 会关闭主界面；启动器随后重新拉起。
- 设置不会热重载，保存后必须手动重启。
- 没有 Key 时 QQ 对话和派活会返回「未配置 API Key」，但 Runtime 不退出。
- 启动器 exe 未签名，可能出现 SmartScreen 提示。

## 13. 修订 R1：先把托盘与入口功能展示做好

### 13.1 根因

1. **桌宠菜单 403**：dsh-pet 0.4.9 的 `request-security` 只放行 GET/HEAD 的
   `/dsh-pet-<n>/...`；`POST/DELETE /menu/item` 必须带 `x-dsh-pet-token`
   （32 字节 base64url）。Electron 应用入口 `src/app/main.ts` 只把令牌交给渲染端与
   Helper，没有像 standalone CLI 那样写 `standalone-runtime.json`，Kotana 的
   `PetMenuClient` 取不到令牌，注册被 403。
2. **主界面窗口不可见**：`tauri.conf.json` 主窗口 `visible: false`，Rust 侧只在托盘
   「显示」或第二实例 focus 时调用 `window.show()`；Runtime/启动器拉起后窗口一直隐藏。
3. **托盘失败无兜底**：受限 IDE 终端会把工作区里的 exe 固定为 Low 完整性；
   Low IL 向 Medium 的 Explorer 发送托盘消息会被 UIPI 拒绝，
   `Shell_NotifyIconW(NIM_ADD)` 返回错误 5。启动器原先只打印一次，用户看不到托盘；
   `pnpm launcher:dev` 从 IDE 终端启动时正好命中。
   已用临时目录副本验证：同一 exe 以 Medium 完整性运行时可成功添加托盘图标。

### 13.2 桌宠菜单怎么做（不放宽鉴权）

不把 `/menu/item` 改成公开接口，而是补齐 dsh-pet 自己已有的令牌交接：

1. `app/scripts/pet.mjs` 给 dsh-pet 应用入口 `src/app/main.ts` 注入
   `KOTANA_RUNTIME_STATE` 补丁：服务监听成功后调用
   `writeStandaloneRuntime(dshHomeDir(), { port, token, settingsUrl, pluginRoot })`，
   在 `will-quit` 时释放。这与 dsh-pet 的 standalone CLI 行为一致。
2. Runtime 启动桌宠后从 `<petHome>/dsh-pet/standalone-runtime.json` 读取与
   pid/port 匹配的 `token`。
3. `PetMenuClient` 注册、长轮询、注销都带 `x-dsh-pet-token`，通过原有鉴权。
4. 已有的一级菜单补丁继续生效：`kotana` owner 的项不进入「更多」，点击事件仍由
   `syncWebMenu()` / `handleWebMenuClick()` 切换主界面。

### 13.3 本轮改动（只做这些）

- **托盘显示**
  - `launcher/src/tray.rs`：抽出 `add_icon(hwnd)`；失败后每 3 秒重试；
    成功/失败写入 `<dataDir>/launcher/tray.log`；`NIM_DELETE` 后复位状态。
  - `launcher/scripts/dev.mjs`：把 debug 启动器复制到
    `%TEMP%/kotana-launcher-dev/` 再启动，避开 IDE 终端对工作区 exe 的 Low 完整性
    标记；继承终端环境与输出，退出后清理副本。正常桌面会话直接运行原 exe 不受影响。
- **托盘功能**
  - 现有菜单保持：状态行、打开主界面、设置中心、启动/停止、重启、退出。
  - 状态仍来自 `Launcher::status()`（内部读取 Runtime `control.json` 的 `/status`）。
  - 单实例与生命周期保持现状：启动器唯一属主，退出或 `--stop` 停止 Runtime；
    托盘启动失败不阻止 Runtime 与主界面运行。
- **主界面首屏**
  - `web-console/src-tauri/src/lib.rs`：`setup` 末尾
    `focus_main_window(app.handle())`；第二实例在 `InstanceGuard::acquire`
    返回 `None` 时提前退出，不会闪空窗口。
- **桌宠菜单令牌**
  - `app/scripts/pet.mjs`：新增 `ensureKotanaRuntimeStateFix()`，补丁锚点缺失时
    抛出「dsh-pet 应用入口结构已变化」。
  - `app/src/runtime/pet-launcher.ts`：`RunningPet` 增加 `token`；新增
    `readPetToken(petHome, pid, port)`，最多等 3 秒。
  - `app/src/runtime/pet-runtime.ts`：暴露 `get token()`。
  - `app/src/runtime/pet-menu-client.ts`：选项增加 `token`；
    注册/长轮询/注销带 `x-dsh-pet-token`。
  - `app/src/cli/main.ts`、`app/src/cli/headless.ts`：传入 `petRuntime.token`。

### 13.4 测试与验证

- `app/tests/pet-menu-client.test.ts`：令牌存在时三个请求都带 `x-dsh-pet-token`。
- `cargo test --manifest-path launcher/Cargo.toml`
- `pnpm typecheck`、`pnpm test`、`pnpm build`
- `cargo build --manifest-path web-console/src-tauri/Cargo.toml`
- `pnpm pet:build`（由我执行）；确认
  `<dataDir>/pet/home/dsh-pet/standalone-runtime.json` 生成。
- 手工冒烟：
  - `pnpm launcher:dev` 从受限终端启动时，临时副本以 Medium 完整性运行，
    `tray.log` 记录「托盘图标已添加」；菜单项可点；主界面窗口立即显示。
  - 桌宠右键一级出现「打开主界面」，点击可开关主界面；日志无菜单 403。
  - 托盘退出与 `--stop` 停止整个 Kotana。

### 13.5 下一轮再补（本轮不做）

- Runtime `/status` 增加 `pet` 字段并在托盘展示桌宠/QQ 细分状态。
- 无 Key 时跳过桌宠、只显示设置中心。
- Runtime 异常退出时启动器/托盘的生命周期策略调整。
- 自动更新、数字签名与信任链、覆盖升级和失败回滚；便携包全新目录安装见 9.2，用户级开机自启见前述自启小节。
