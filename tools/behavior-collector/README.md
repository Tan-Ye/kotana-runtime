# BehaviorCollector

本机行为采集工具：把「用户在自己电脑上做了什么」记录成结构化事件，存进本地 SQLite。
只做采集，不做分析、不上传、不联网。

本工具遵守 [工具 API 暴露规范](../../docs/TOOLS_API.md)：作为 Kotana 工具集成调用时，调用方必须显式传入 `--data-dir`；未传入时仅沿用程序级 `config.json` 的默认实例用于独立调试或人工直接启动，不去用户目录或兄弟仓库推断路径。

## 项目定位

负责：

1. **做用户操作信息采集**：应用启停、前台窗口、键盘/鼠标输入、空闲区间、Chrome 标签页与 URL。
2. **跨平台**：同一套核心采集与数据模型，Windows / macOS / Linux 共用；目标框架由 `Directory.Build.props` 按当前操作系统选择（Windows `net10.0-windows`，其它 `net10.0`）。
3. **核心功能不变，变的只是不同平台的调用方法**：事件类型、存储结构、配置项、CLI/控制协议都一致；平台差异只封在采集器的实现层（窗口枚举、全局钩子、空闲检测、控制管道）。

不负责：

- 不做分析、画像、报表、提醒与记忆写入；这些由 `butler` 与 `app/` 负责。
- 不做云同步、上传或 AI 调用；程序不发起任何网络请求。
- 不安装软件、不注册开机自启、不自做守护；启停与暂停由调用方编排。
- 不把 SQLite 表结构当对外契约；下游只使用 `query` / `stats` 接口。

与其他子项目：

- 由 `app/` 通过 `CollectorProcess` 适配器启动、暂停与停止；实例数据目录由 `app/` 显式传给 `<dataDir>/collector`。
- `butler` 通过 `query` / `stats` 取数做分析，不直接打开本项目的数据库。
- 遵守 [工具 API 暴露规范](../../docs/TOOLS_API.md)：基础配置由调用方传入，只写给定目录。

当前状态（2026-11-29）：

| 平台 | 构建 | 采集能力 |
| --- | --- | --- |
| Windows 10/11 | 可用（`net10.0-windows`，WinExe） | 全量：应用启停、窗口、键鼠、空闲、Chrome |
| macOS / Linux | 可编译（`net10.0`，普通 Exe） | 进程、浏览器、生命周期可用；窗口采集跳过、空闲检测无输出、键鼠钩子仍是 Win32 实现，尚未真机验证 |

跨平台的落点是把「窗口枚举、空闲检测、输入钩子、控制管道权限」这 4 个平台适配点各实现一版，事件模型、存储、配置与 CLI 协议不变。采集器不注册开机自启，生命周期完全由调用方从外部编排。

## 采集内容

| 类别 | 事件 | 采集方式 | 说明 |
| --- | --- | --- | --- |
| 应用启停 | `process.start` / `process.stop` | 系统采集器 · ProcessCollector（Toolhelp32 快照 diff） | 默认关闭，`collectors.process=true` 打开 |
| 前台窗口 | `window.foreground` / `window.title` | 系统采集器 · WindowCollector（SetWinEventHook + 1s 轮询兜底） | 标题、进程、窗口类、位置、显示器、全屏 |
| 键盘 | `input.key` | 输入钩子 · InputCollector（SharpHook 全局钩子） | 默认只存 HMAC 指纹，不存明文 |
| 鼠标 | `input.click` / `input.wheel` / `input.move` | 输入钩子 · InputCollector | 点击与滚轮全记；移动降采样到 ≤20Hz，默认关 |
| 鼠标轨迹（预留） | 不产生 `kind` | 轨迹采集器 · TrajectoryCollector（仅插槽，默认关） | 独立 `ITrajectorySink`，不写 `events.db`；启用也暂无采样实现 |
| 空闲 | `idle.start` / `idle.end` | 系统采集器 · IdleDetector（GetLastInputInfo） | 阈值默认 60 秒 |
| 浏览器 | `browser.nav` / `browser.activate` | 浏览器扩展 · Chrome MV3 → Native Messaging 宿主 → BrowserPipeServer | Chrome 扩展上报的标签页/URL；SPA 路由也算导航 |
| 生命周期 | `app.start` / `app.stop` / `pause.start` / `pause.end` | 宿主 · Program（启动/退出）与 ControlPipeServer（暂停） | 服务启停与暂停边界；`app.*` 不依赖任何采集器 |

不采集：截屏/录屏/OCR、聊天内容、文件操作、游戏内操作；不做报表、画像、云同步、AI 调用。

## 架构

```
Chrome 扩展 ──Native Messaging──► BehaviorCollector.exe --browser-host
                                        │ 管道 behaviorcollector-browser-<dataDir 哈希>
                                        ▼
Window / Process / Input / Idle / Browser collectors
（Trajectory 为预留空转，不产生事件）
                    │ Emit
                    ▼
        Channel（有界 50k，满则丢最旧并计数）
                    ▼
   BatchWriter（500 条或 1s 单事务）──► events.db（SQLite WAL）
   RetentionService（独立连接，启动 1 分钟后首次，之后每 6h）

CLI ──► 控制管道 behaviorcollector-ctrl-<dataDir 哈希>（Windows Named Pipe / macOS、Linux UDS）
```

管道名由实例数据目录派生，不同 `--data-dir` 的实例互不串台；同一 dataDir 只允许一个 daemon（`<dataDir>/daemon.lock`）。

- **单写者**：只有 `BatchWriter` 写库，避免 SQLite 多线程锁竞争。
- **无头常驻**：没有托盘、没有主窗口；启停/暂停/查状态全部走控制管道，CLI 只是管道客户端。
- **保留期清理独立进程内服务**：`RetentionService` 用自己的连接跑，不阻塞写入，停机可取消。

## 隐私设计

- 按键默认只存 `HMAC-SHA256(install_salt, vk|mods)` 的前 16 hex，不存明文。
- 明文按键需要两个条件同时成立：实例配置 `privacy.plaintextKeys=true` **且** 存在 `<dataDir>/plaintext-consent` 标记（由 `--enable-plaintext --data-dir ...` 写入）。
- 应用排除名单（glob，匹配进程名/标题）命中后只记窗口级事件，不记输入与浏览器明细。
- 暂停开关走 CLI/控制管道，暂停期间只记 `pause.start` / `pause.end`。
- 数据只落本机，程序不发起任何网络请求。
- 已知限制：HMAC 盐与数据库同存，拿到 db 的人可枚举还原 6 字节输入；密码框的 UIA 级跳过尚未实现，目前依赖排除名单。

## 构建与运行

需要 .NET 10 SDK。Windows 上构建为 `net10.0-windows` 的 WinExe（后台进程，无窗口）；macOS / Linux 上构建为 `net10.0` 的普通可执行文件。不依赖 Windows Desktop 运行时。以下命令以 Windows PowerShell 为例。

```powershell
cd tools/behavior-collector

# 编译
dotnet build BehaviorCollector.slnx

# 启动一个实例（前台常驻、无窗口；Ctrl+C 退出；同一 dataDir 已有实例时返回 1）
src\BehaviorCollector.App\bin\Debug\net10.0-windows\BehaviorCollector.exe `
  --data-dir "D:\data\behavior-collector"
```

不传 `--data-dir` 时使用程序级配置里的默认实例（本机当前为 `data-v2`）；生产/多实例调用应始终显式传绝对路径。

> 若本机已有实例在跑，`bin` 下的 dll 会被占用，编译时报 MSB3027。先 `--quit`，或加 `--artifacts-path artifacts-review` 输出到别处。

### 控制命令

```powershell
$exe = "src\BehaviorCollector.App\bin\Debug\net10.0-windows\BehaviorCollector.exe"
$data = "D:\data\behavior-collector"

& $exe --status --data-dir $data   # JSON：schemaVersion/version/running/paused/dataDir/dataDirSource/...
& $exe --pause --data-dir $data
& $exe --resume --data-dir $data
& $exe --toggle-pause --data-dir $data
& $exe --quit --data-dir $data

& $exe --enable-plaintext --data-dir $data    # 写 <dataDir>\plaintext-consent 并同步实例 config.json
& $exe --disable-plaintext --data-dir $data

& $exe export --data-dir $data --from 2026-11-28 --to 2026-11-28 --out export.jsonl

# 给 butler 的统一查询接口：时间区间为 [from-ms, to-ms)
& $exe query --data-dir $data --from-ms 1795764882615 --to-ms 1795764883615 --format jsonl
& $exe query --data-dir $data --from-ms 1795764882615 --to-ms 1795764883615 --kind browser.nav --app chrome.exe --format jsonl

# 给 butler kinds 使用的统计接口
& $exe stats --data-dir $data --format json
```

`--status` 优先走控制管道，服务未运行时回退到该 dataDir 的数据库；返回里的 `source` 是状态来源，`dataDirSource` 标明 dataDir 来自 `cli` 还是 `program`。status 的 `ok` 沿用旧语义，等于 `running`。

控制命令必须带发起操作时使用的同一个 `--data-dir`；不传时操作程序级默认实例。

## 配置与数据

配置分两层，互不覆盖：

1. **程序级配置**：`AppPaths.FindRoot()/config.json`（开发时仓库根，发布后 exe 同目录；已 gitignore）。保存默认数据目录、新实例的默认采集/隐私/保留设置。只在启动时读取，不热重载。
2. **实例级配置**：`<dataDir>/config.json`。首次创建实例时从程序级 `defaults` 复制，之后独立热重载（300ms 防抖）；不含 `dataDir`。

优先级：显式 `--data-dir <绝对路径>` > 程序级 `dataDir`。程序级配置缺失会自动创建；损坏则直接报错，不猜 cwd、注册表或安装目录。

程序级常用项：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `dataDir` | `data-v2` | 默认实例数据目录；显式 `--data-dir` 可覆盖 |
| `defaults.storage.retentionDays` | 90 | 新实例默认保留天数 |
| `defaults.storage.maxDbSizeMb` | 2048 | 新实例默认库大小上限，超出优先删最旧 `input.move` |
| `defaults.collectors.*` | 见下 | 新实例默认采集开关 |
| `defaults.input.*` / `defaults.privacy.*` | 见下 | 新实例默认输入/隐私设置 |

实例级常用项（`<dataDir>/config.json`）：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `storage.retentionDays` | 90 | 保留天数 |
| `storage.maxDbSizeMb` | 2048 | 库大小上限，超出优先删最旧 `input.move` |
| `collectors.process` | `false` | 进程启停采集（ProcessCollector） |
| `collectors.browser` | `true` | 浏览器事件（扩展上报） |
| `collectors.trajectory` | `false` | 鼠标轨迹采集（预留，见下） |
| `trajectory.sampleHz` | `60` | 轨迹采样上限，1–240 |
| `trajectory.flushSeconds` | `5` | 轨迹攒批间隔，1–60 |
| `trajectory.maxSegmentMb` | `16` | 轨迹分段上限，1–256 |
| `input.collectMouseMove` | `false` | 鼠标移动是否入库 |
| `input.collectKeys` | `false` | 键盘指纹（默认关闭） |
| `privacy.plaintextKeys` | `false` | 明文按键（还需 `<dataDir>/plaintext-consent` 标记） |
| `privacy.excludedApps` | 5 条 glob | 排除的进程名/窗口标题 |

数据目录内容：`config.json`、`events.db`、`logs/`、`native-host/`、`browser-spool.jsonl`、`plaintext-consent`、`input-hook-status.json`、`daemon.lock`。整个 `data*/` 已在 `.gitignore` 中。

同一 dataDir 的单实例由 `<dataDir>/daemon.lock` 文件锁保证；不同 dataDir 的实例可并行运行，控制管道按 dataDir 派生，互不影响。

## 数据模型

数据库 `events.db`（SQLite WAL），schema v2：

- `os_events`：操作系统层行为——应用的打开/关闭/聚焦、窗口切换、空闲、暂停、进程启停（`window.*`、`process.*`、`idle.*`、`pause.*`、`app.*`）。
- `apps`：应用注册表——`name`（exe 名）、`slug`、`table_name`、`collector`、`schema_version`、`first_seen`、`last_seen`。
- `app_<slug>`：每个应用一张表，存该应用的输入与浏览器行为（`input.*`、`browser.*`）；无法确定身份的事件直接丢弃，不建表（`window.*`/`process.*` 同样丢弃，`idle.*`/`pause.*`/`app.*` 本来就没有应用身份）。
- 表结构由 `AppSchema` 描述：默认 `generic`（11 列）；Chrome 使用 `chrome-extension` 列（额外 `eid`/`tab_id`/`window_id`/`transition`/`spa`）。`apps.schema_version` 落后时只迁移对应那一张表。
- 旧版 `events` 表在升级后按 app 路由进新表，原表改名 `events_v1` 保留。
- `export` 是面向人工/迁移的旧导出格式，每行 JSON 带 `table` 字段，标明来自 `os_events` 还是某张应用表。
- `query --data-dir <abs> --format jsonl` 是给 butler 等下游调用的稳定接口：读取该实例的 `events.db`，跨 `os_events` 与所有已登记应用表合并，按时间升序输出 `ts`、`kind`、`source`、`pid`、`hwnd`、`app`、`title`、`url`、`session`、`data`；时间区间为 `[from-ms, to-ms)`，不暴露 `table`、`id`、`key_plain` 等存储细节。`data` 不是对象或解析失败时统一为 `{}`。支持重复 `--kind` 和精确 `--app` 过滤。
- `stats --data-dir <abs> --format json` 输出跨表的 `schemaVersion`、`total`、`minTs`、`maxTs` 与 `kinds` 分布，供下游诊断；查询和统计的错误写 stderr，失败返回非零退出码。
- butler 只调用 `query/stats`，不直接打开 SQLite，也不依赖 v1/v2 表结构。完整命令、字段、错误和兼容性约束见 [docs/QUERY_API.md](./docs/QUERY_API.md)。
- 鼠标轨迹是第二种采集方式，走独立 `ITrajectorySink`，不写上面任何一张表；当前只有插槽（`TrajectoryCollector` 默认关闭），采样与落盘格式未实现。

## Chrome 扩展

1. 显式注册一次 Native Messaging manifest：`BehaviorCollector.exe --register-browser-host --data-dir "D:\data\behavior-collector"`。daemon 启动不再自动注册；多实例时一次只能注册一个 dataDir。
2. 打开 `chrome://extensions` → 开启开发者模式 → 「加载已解压的扩展程序」→ 选择 `extension/chrome`。
3. 扩展 ID 固定为 `lnfkkjhbfaacbbpkeiepmkphniphdjie`（`manifest.json` 的 `key` 与 `Core/Browser/BrowserConstants.cs` 必须同步）。

宿主把事件写进管道或 spool 成功后回 `{"type":"ack","eid":...}`，扩展收到 ack 才从待确认队列移除；主程序离线时宿主写 `browser-spool.jsonl`（上限 16MB，超出轮转为 `.old`），下次启动由 `BrowserSpoolImporter` 补录。

## 测试

一般情况下直接运行：

```powershell
dotnet test BehaviorCollector.slnx
```

若在受限环境遇到 VSTest testhost 启动失败（如 `Win32Exception (5)`，`OpenProcess` 被拒），可改用 `xunit.console` 直接执行构建出的测试程序集：

```powershell
$env:DOTNET_ROLL_FORWARD='LatestMajor'
dotnet <xunit-console-path>\xunit.console.dll `
  <artifacts-path>\bin\BehaviorCollector.Tests\debug\BehaviorCollector.Tests.dll -nocolor -parallel none
```

测试覆盖哈希、排除匹配、Native Messaging 协议、浏览器映射、存储路由与 v1→v2 迁移、Chrome 专用表、管道、spool 导入、进程枚举/启停、钩子状态、明文授权、暂停/状态报告、轨迹预留配置、程序/实例配置与 dataDir 管道隔离。

## 文档

- [PLAN.md](./PLAN.md)：方案、采集器规格、数据模型、里程碑与验收标准。
- [docs/QUERY_API.md](./docs/QUERY_API.md)：面向 butler 等下游的 `query` / `stats` 接口契约。
