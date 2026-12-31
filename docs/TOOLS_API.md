# 工具 API 暴露规范

调用方集成时，工具不拥有自己的基础配置。数据放哪、连哪个服务、开哪个端口，由调用方在调用时显式给出；工具负责校验、使用，失败即报错。目的只有一个：同一份工具能被不同宿主、不同数据目录、不同测试环境复用，而不会把状态漏到用户目录、安装目录或兄弟仓库里。

## 适用范围

本规范区分 **独立工具（Tools）**、**Workspace 领域包（Libraries）** 与 **表达出口/启动器（Surfaces & Launcher）** 三类子项目：

### 1. 独立工具（Tools，适用本规范全部严格规则）

- `tools/agent-scanner/`：进程型 + 类式库 API，`new AgentScanner()` 提供 `scan()` / `invoke()`。
- `tools/software-scanner/`：进程型 + 类式库 API，`new SoftwareScanner()` 提供 `scan()`；扫描盘通过 `scan({ drives: ["C:", "D:"] })` 显式传入，默认系统盘；默认只返回可调用软件，`scan({ includeUncallable: true })` 追加目录内的不可调用条目，`scan({ includeAll: true })` 再追加注册表里未收录的其他已安装程序。
- `tools/task-analyzer/`：进程型 + 类式库 API，`new TaskAnalyzer()` 提供 `analyze()`。
- `tools/host-actions/`：进程型 + 类式库 API，`new HostActionExecutor()` 执行结构化的 `app.launch` / `browser.open` 等宿主机动作。
- `tools/dialog-evaluator/`：进程型 + 类式库 API，`new DialogEvaluator()` 提供场景校验、断言评估（延续 `EVAL-001~004`）、报告对比与超时/取消控制；CLI 支持 `validate` / `run` / `compare`（全部路径必须绝对路径，输出 `schemaVersion: 1`）。
- `tools/retrieval-evaluator/`：进程型 + 类式库 API，`new RetrievalEvaluator()` 提供 Recall@K、Precision@K、NDCG@K、MRR、违禁召回、延迟分位统计与多策略/报告对比（直接接入宿主真实检索器避免算法漂移）；CLI 支持 `validate` / `run` / `compare`。
- `tools/web-explorer/`：进程型 + 类式库 API，`new WebExplorer(options)` 提供只读、防 SSRF 的 `inspectUrl`、`readPage`、`extractLinks`、`readFeed`、`search`；磁盘缓存目录 `cacheDir`（绝对路径）、TUN Fake-IP 显式开关 `allowProxyFakeIp`（默认 `false`）与搜索适配器/可信 `endpoint` 均须由调用方显式传入（不读取环境变量，不依赖 `app/` 或兄弟仓库）；CLI 入口 `./entry` 支持 `inspect` / `read` / `links` / `feed` / `search`，输出 `schemaVersion: 1`。
- `tools/desktop-observer/`：进程型 + 类式库 API（零 npm 运行时依赖 + 独立 Rust 原生辅助程序 `native/`），`new DesktopObserver(options)` 提供只读、零焦点干扰、强绑定校验（`hwnd + pid + processStartTime`，禁按名盲抓与禁全屏截图）的 `listWindows`、`inspectWindow`、`capture`（`PrintWindow(PW_RENDERFULLCONTENT)` + `PER_MONITOR_AWARE_V2` + 帧指纹）、`diff`（像素差 + dHash + 外接框）、`ocrImage` / `ocrWindow`（WinRT OCR 本地粗筛，默认 `zh-Hans-CN` + 2x）与可选只读 `uiaTree`；`outputDir` / `helperPath` 均须显式传入绝对路径且严格拦截路径穿越与符号链接逃逸；CLI 入口 `./entry` 支持 `list-windows` / `inspect-window` / `capture` / `diff` / `ocr` / `uia-tree`，输出 `schemaVersion: 1`。
- `tools/desktop-operator/`：进程型 + 类式库 API（零 npm 运行时依赖 + 独立 Rust 原生辅助程序 `native/`，与只读 `desktop-observer` 物理隔离），`new DesktopOperator(options)` 提供强绑定三元组前/后双验、默认严格 `require_foreground`（可选 `allow_activate` 但禁还原最小化窗口）、非空允许区域与像素防遮挡（`WindowFromPoint + GA_ROOT`）、零剪贴板 `SendInput(KEYEVENTF_UNICODE)`（硬拒控制符/换行）与双端白名单热键的 `preflight`、`click`、`scroll`、`typeText`、`pressKey`；`helperPath` 可选绝对路径（不读环境变量或 PATH），`SendInput` 注入计数不足即显式报 `INPUT_INJECTION_BLOCKED`；CLI 入口 `./entry` 支持 `preflight` / `click` / `scroll` / `type-text` / `press-key`，输出 `schemaVersion: 1`。

- `tools/butler/`：库型，`new Butler({ collector, dataDir })`；同时保留独立 CLI（`./entry`）。
- `tools/behavior-collector/`：.NET 进程型，命令行与控制管道是调用方 API；不适用 Node 包的双入口约定。作为 Kotana 工具集成时必须由宿主显式传入 `--data-dir`；程序级默认实例仅用于独立调试或人工直接启动。

### 2. Workspace 领域包（Libraries）

- 包括：`packages/persistent-memory/`、`packages/companion-presence/`、`packages/usage-metering/`、`packages/watch-dispatch/`、`packages/data-backup/`、`packages/runtime-doctor/`。
- 契约特点：不设独立进程入口（无 `./entry`）；分为 `"."`（稳定领域模型、端口、纯函数与用例服务，导入零副作用）和 `"./adapters"`（文件持久化、渠道或平台适配器，供 `app/` 装配层引入）。
- 同样遵守**基础配置显式传入**（不默认读取 `KOTANA_DATA_DIR` 或 `KOTANA_EMBEDDING_*`）与**只写给定 `dataDir`** 原则；环境变量解析统一归宿主 `app/` 配置层。

### 3. 表达出口与启动器（Surfaces & Launcher）

- `surfaces/qq-channel/`：长驻进程型表达通道，提供 `new QqChannelServer(options).start()` 与 stdio JSONL 协议，不裁剪 Kotana 能力。
- `surfaces/web-console/`：Tauri 壳 + React 控制台，由 `app/` 通过 `WebConsoleService`（stdio JSONL）供数，配置写操作经 `launcher/` 控制面。
  - 双向管道协议除 `hello` 与 `request`/`response` 外，支持 Kotana 主动推送 `event` 帧：`{"kind":"event","schemaVersion":1,"topic":"...","seq":1,"at":"<ISO>","payload":{...}}`，白名单主题为 `approvals.changed`、`execution-control.changed`、`sessions.changed`、`dispatches.changed`、`watch.changed`、`storage.warning`、`chat.stream`，由 Tauri 壳校验后经 `kotana:event` 转发给 WebView；`hello` 同步触发 `kotana:connected`。
  - 新增容量治理接口：只读 `storage.health.get`（返回 7 个只增不减 JSONL 事实日志的流式行数/体积统计与阈值评估）与危险操作 `storage.logs.clear`（需 `confirm: true` 二次确认，按白名单标识选择性清理，不触碰会话、记忆、配置与凭据）。
- `surfaces/kotana-pet/`：自研轻量原生桌宠（纯 Rust + Win32 单进程，无 WebView2），无业务落盘；由宿主显式传入 `--runtime-dir`（仅隔离单实例锁）与 `--skins-dir`（动态扫描生成多皮肤形象与动作列表），采用「宿主下发命令（stdin）+ 桌宠发射事件流（stdout，含 `custom` 自定义事件与 `settings.changed` 偏好同步事件）」的单向解耦协议；支持 `layerMode`（`topmost` / `normal` / `bottom`）图层优先级热生效与右键子菜单切换。
- `launcher/`：Win32 托盘启动器，负责 Runtime 启停、凭据管理与便携包完整性校验。

`app/` 不是工具，而是 Kotana 的核心与集成方：它决定工具的数据目录、程序路径与生命周期，并按本规范调用工具。采集器和分析器都不能在自身实现里持有默认数据目录、程序路径或端口。

## 独立执行与 API 暴露

工具必须能独立执行：不依赖 `app/`、不依赖兄弟仓库的相对路径，运行时只使用 Node 内置模块或自身声明的依赖；换一个宿主、换一个工作目录仍能启动。

独立执行不等于不暴露 API。API 是给调用方的，两者并不冲突：

- **进程入口**：`package.json` 的 `exports["./entry"]` 指向可执行入口。调用方通过子进程、stdin/stdout 或命令行参数调用；命令、参数、JSON 字段、退出码是对外契约。
- **库入口**：`exports["."]` 指向 `src/index.*`，只导出类型与类（构造函数），导入不产生副作用：不读取 `process.argv`，不扫描、不启动服务、不读写文件。
- **共享实现**：两个入口调用同一套实现。CLI 应调用库入口的类或同一内部实现，不得复制业务逻辑，避免行为漂移。
- **只为进程设计的工具**：可以只提供 `./entry`；不得把有副作用的 CLI 放到 `"."` 冒充库 API。
- **只为库设计的工具**：可以只提供 `"."`；如果同时保留独立 CLI，用 `./entry` 暴露，不要复用 `"."`。

## 原则

1. **基础配置显式传入。** 工具不得从用户目录、安装目录、当前工作目录、注册表、自己的配置文件或兄弟仓库相对路径推断基础配置。可独立运行的工具没有缺省路径：关键参数缺失、为空或非法时直接报错，不予启动。
2. **一个工具一个入口，库用构造函数。** 进程用命令行参数；独立工具（`tools/`）的库型 API 用类或等价的构造函数，调用方通过 `new Tool(options)` 创建实例后调用方法，模块顶层只导出类型与构造函数（`packages/` 下的 Workspace 领域包例外：允许在 `"."` 导出零副作用的领域纯函数与类型，并将 I/O 适配器隔离在 `"./adapters"`）。包入口按「独立执行与 API 暴露」执行：`"."` 必须是副作用为零的库入口，`"./entry"` 是进程入口。
3. **构造 / 启动即校验。** 缺参、为空、类型不对、目录不可写、端口非法，在产生任何副作用之前失败；不先建目录、开库或绑定端口。
4. **只写给定目录。** 工具只写调用方给的 `dataDir` 之下；不跨目录写，不回落用户目录。系统临时目录只用于短生命周期文件，退出前清理。
5. **运行中不换基础配置。** 不提供 `setDataDir` / `setPort` 之类的接口；换目录 = 停旧实例、建新实例。可执行文件升级不属于基础配置。
6. **状态可校验。** 进程型工具的 `status` / `/health` 回显最终生效的 `dataDir`、由它派生的路径，以及实际监听端口（有网络监听时）。对外 JSON 带 `schemaVersion`，字段只增不减；实例未运行时状态查询返回 `running: false`。
7. **失败显式。** 不猜、不兜底、不静默降级；诊断写 stderr，非零退出，stdout 只放数据。库入口抛类型化错误，错误对象带稳定 `code` 与人类可读的 `message`，调用方不解析 message 文本。
8. **生命周期归调用方。** 拉起、重启、停止由调用方编排；工具不自做守护、不自我重启、不默认开机自启。同一 `dataDir` 只允许一个写实例，重复启动与停止都幂等。
9. **入口向后兼容。** 可独立运行的工具，已有命令、参数、HTTP 路径、状态字段、退出码只增不改；新增能力走新命令、可选参数或新字段；关键参数缺失不设回退。纯函数库没有进程入口，以构造参数与方法签名为兼容基线；同时提供进程入口与库入口时，两者共享同一兼容基线。
10. **路径与环境无关。** 任意工作目录可运行；路径参数必须是绝对路径，相对路径直接报错；支持含空格与非 ASCII 字符的路径。
11. **只监听回环。** HTTP / WebSocket 只绑 `127.0.0.1` / `::1`；命名管道等本地 IPC 只在本机可用，其名称不是契约。
12. **多入口同一配置。** 同一工具存在多个入口时，每个入口都用同一组显式参数接收基础配置；不得一个入口传参、另一个入口从环境变量或配置文件补齐。

## 基础配置 vs 工具自有配置

| | 基础配置 | 工具自有配置 |
| --- | --- | --- |
| 谁决定 | 调用方 | 工具 / 用户 |
| 例子 | `dataDir`、外部命令路径、端口 | 保留天数、功能开关、界面偏好 |
| 默认值 | 不允许 | 允许 |
| 存放位置 | 调用方传入 | `dataDir` 内，由基础配置推导 |
| 运行中修改 | 不允许 | 允许（工具自行决定是否热加载） |

判断标准：换一个值会不会导致工具读写到另一个位置或连到另一个服务？会，就是基础配置。

## 明确不允许

- 用环境变量、用户目录或旧配置文件兜底，代替显式参数；关键参数缺失时报错。
- 工具依赖 `app/` 或兄弟仓库的相对路径才能运行。
- 把有副作用的 CLI 入口放到 `"."`，或导入 `"."` 时执行扫描、启动服务、读写文件。
- 模块级 `let dataDir` / `let db` 单例，或 `setDataDir()` / `setPort()`。
- 从当前工作目录、注册表、安装目录或环境变量推断基础配置。
- 自动换端口、自动换目录、找不到就创建到用户目录。
- 在 `dataDir` 之外落盘（系统临时目录除外，退出前清理）。
- 状态字段改名或删除；调用方靠解析 stderr 判断成功。
- 工具自注册开机自启、自做守护、自我重启。
- 把关键参数设计成可选、设缺省回退，或缺失时先启动再补配置。
- 先创建目录、打开数据库或绑定端口，再校验关键参数。
- 独立工具（`tools/`）的 `"."` 入口直接导出业务函数、工厂函数或单例作为公共 API（`packages/` 领域包的零副作用纯领域函数除外）。
