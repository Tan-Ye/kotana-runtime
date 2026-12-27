# Kotana 当前状态与整体推进计划

> 更新时间：2026-12-08（Asia/Shanghai）
> 适用目录：`D:\code-tasks\kotana-runtime`
> 本文用于统一记录当前已经做过的能力、生产级边界、验证状态和后续推进顺序。它是项目状态与计划总览，不替代各模块的详细规格、测试说明和工具 API 契约。

## 1. 项目定位

Kotana 是本地优先、模型解耦、带长期记忆和人格的个人管家运行时。

它的核心定位是“派活的人”：

1. 接收用户输入；
2. 判断是 Kotana 自己处理、交给宿主机结构化动作，还是生成工单派给下属；
3. 记录任务、会话、记忆、审批和运行日志；
4. 等待结果并验收；
5. 以 CLI、QQ、值班台和桌宠等入口向用户汇报。

Kotana 不直接执行任意 shell 或不可审计的外部副作用。文件读写、命令执行、桌面操作、打开软件和发送消息等能力必须经过明确的工具端口、白名单、确认或下属执行器。

## 2. 架构与边界

### 2.1 Runtime 核心

`app/` 负责骨架拼接：解析配置、构造端口与适配器、组装应用服务、管理生命周期，并提供 CLI、SDK 和值班台接口层。

主要分层保持为：

```tex
src/domain       领域模型和领域规则
src/ports        核心端口和抽象接口
src/application  应用服务与编排
src/adapters     文件存储、Provider、工具适配器
src/runtime      配置、启动组装和生命周期
```

依赖方向：

```tex
adapters → ports/domain
application → ports/domain
runtime → application/ports/adapters/domain
```

领域层不能依赖文件系统适配器、具体 Provider SDK、CLI、数据库或 Rust 工具。

### 2.2 独立工具

以下能力保持为独立工具或独立应用，由 `app/` 通过统一规范接入：

- `agent-scanner/`：检测本机 CLI agent、桌面客户端和本地模型服务；
- `software-scanner/`：检测可调用软件和常见 GUI 安装；
- `task-analyzer/`：分析任务类型、复杂度、岗位和验收建议；
- `host-actions/`：执行结构化宿主机动作，不接受 shell 字符串；
- `tools/agent-desktop/`：桌面操作私有工具，按 `agent-desktop.source.json` 锁定官方 win-x64 版本、平台和 SHA-256；
- `behavior-collector/`：行为采集器；
- `butler/`：行为分析库；
- `qq-channel/`：QQ 外接进程；
- `persistent-memory/`：持久化记忆、排序和嵌入适配器；
- `web-console/`：Tauri + React 值班台；
- `dsh-pet-main/`：桌宠源码，按 `pet.source.json` 的固定 tag 拉取，源码目录不入库；
- `launcher/`：纯 Win32 Rust 启动器、托盘、本机控制面和便携包能力。

工具不自行猜测数据目录、程序路径或端口；这些基础配置由 Runtime 显式传入。运行数据和源码分离，正式环境默认使用安装目录下的 `data/`，开发环境默认使用启动目录下的 `.kotana-dev/`。

## 3. 当前已经完成的内容

### 3.1 Runtime 基础能力

已具备：

- Message、Session、Mode、Task、Memory 等领域模型；
- 本地 JSON 会话、记忆、运行状态和 JSONL 日志；
- 共享文件写入队列，重要状态可从本地文件恢复；
- Provider 端口、FakeProvider、DeepSeek 和 OpenAI 兼容适配器；
- Runtime 单轮流式/非流式交互、取消、失败终态；
- PromptAssembler、MemoryService、MemoryRetriever；
- SessionService、ModeTaskService、RunLogger；
- SDK 稳定门面和 `LocalKotanaTransport`；
- 无 API Key 时 Runtime 仍可启动，真正调用模型时返回结构化配置错误。

### 3.2 消息分流、派活和桌面能力

已具备：

- 普通聊天、CLI、QQ 和值班台复用共享输入处理；
- `/task` 先分流浏览器/URL 和具名软件动作，再按能力路由；
- 代码任务优先交给 dsh，文档任务交给豆包，桌面 GUI 和发消息经 agent-desktop 执行；
- 没有声明能力且不可真实调用的执行者时明确拒绝，不盲目回退到 dsh；
- `StewardService`、`DshHeadlessExecutor` 和 `AgentCliExecutor` 端到端派活与验收；
- 桌面操作只有白名单工具，写操作逐次确认，快照、剪贴板和截图不写入普通日志；
- agent-desktop 使用仓库内锁定版本、平台和 SHA-256 的官方副本，不从全局 PATH 或 npm/pnpm 猜测。

### 3.3 QQ 通道和值班台

已具备：

- QQ 私聊独立进程、入站幂等、出站合并和扫码绑定；
- CLI、QQ、值班台共享长期聊天会话和消息处理；
- 值班台业务数据默认只读，但 `WebConsoleService` 的白名单允许以下写操作：`chat.send`（复用共享消息处理）、`session.activate`（切换全局活动会话）、`dispatch.cancel`、`dispatch.retry`、`approval.respond` 和 `onboarding.*`；白名单外的方法在进入 Runtime 之前就被拒绝；
- 设置中心通过启动器控制面修改 Provider、模型、Base URL、API Key、Runtime 生命周期、QQ 绑定和桌宠开关；
- 采集页通过 Runtime/启动器控制采集器启停、暂停和继续；
- `--no-tray` 模式，启动器管理的值班台不创建第二个托盘图标，关闭窗口只隐藏；
- `WebConsoleService` 通过子进程 JSONL 提供数据，不让值班台直接读取业务文件或调用兄弟工具。

### 3.4 桌宠与启动器

已具备：

- 桌宠版本检测；开发环境在源码缺失或版本不一致时按 `pet.source.json` 拉取固定 tag 源码，再打包（不是通用前端构建）；生产环境随包运行并提供在线更新入口；
- 桌宠一级菜单接入值班台打开/关闭；
- Kotana 统一管理桌宠和托盘职责；
- 纯 Win32 启动器、单实例、托盘菜单、Runtime 启停和 `--stop`/`--status`；
- `<dataDir>/runtime.lock` 单实例锁和僵尸锁清理；
- `config.json` 保存非敏感 Provider 设置；
- Windows 凭据管理器保存 Provider API Key；
- 启动器本机控制 API 使用回环地址和 Bearer 令牌；
- 用户级开机自启使用当前用户 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`，开发环境不写入自启项；
- Runtime 无 Key 仍可启动，设置中心可在首次运行时打开。

托盘相关实现不在当前整理范围内。已知托盘图标编译/运行卡住属于当前环境权限问题，不能据此修改 `launcher/build.rs`、托盘资源编译逻辑或图标加载逻辑。

### 3.5 便携包发布完整性

已具备：

- `pnpm pack:portable` 组装 `node.exe`、启动器、Runtime、桌宠、值班台、工具和 `data/`；
- `portable-manifest.json` 固定 schema、产品、平台、版本、文件大小和 SHA-256；
- Node 侧生成和校验清单；
- Rust 启动器在 production 启动 Runtime 前再次校验清单；
- 拒绝缺失、篡改、未知 schema、版本不一致、路径逃逸、符号链接和未列入清单的固定文件；
- `data/` 不进入清单，因为它是运行时可变数据。

### 3.6 便携包全新目录安装（当前已完成模块）

当前模块只做“经过完整性校验的便携包安装到全新目标目录”，不做覆盖升级。

实现文件：

- `launcher/scripts/install-portable.mjs`；
- `launcher/scripts/install-kotana.cmd`；
- `launcher/scripts/portable-manifest.mjs`；
- `launcher/test/install-portable.test.mjs`；
- `launcher/test/portable-manifest.test.mjs`。

安装边界：

1. 先完整校验 source 的 `portable-manifest.json`；
2. target 必须不存在，目录、文件、符号链接和 dangling junction/reparse point 都拒绝；
3. source、target、dataFrom 不能相等或互相包含；
4. 在 target 同一父目录创建本次安装专属 staging；
5. 只复制清单固定文件和可选旧安装 `data/`；
6. 拒绝旧 data 中的符号链接、junction/reparse point、路径逃逸、非普通文件和循环；
7. 对 staging 再次执行完整 manifest 校验；
8. 通过同一父目录的 `rename` 原子落地；
9. 安装成功后确认 target 中存在 `portable-manifest.json`；
10. 复制、迁移、二次校验或 rename 失败时只清理本次创建且身份未变化的 staging。

能力矩阵：

| 能力 | 状态 |
| --- | --- |
| 用户级开机自启 | 已实现 |
| 便携包全新目录安装，可选迁移旧 `data/` | 当前模块，已实现 |
| 自动更新 | 未实现 |
| 签名与信任链 | 未实现 |
| 覆盖升级与失败回滚 | 未实现 |
| 安装器 UI | 未实现 |

### 3.7 生产级安全与状态一致性

已完成或已落地的生产级基础约束还包括：

- 宿主机动作具有稳定错误码、超时、取消、权限拒绝和入口缺失分类；
- 派活取消、重试和终态通过持久化事件与串行状态迁移保持一致；
- 审批请求绑定 `taskId`（桌面任务写入的是本次运行 ID）和渠道身份，QQ 不能越权答复其他入口发起的审批；
- 控制面保持回环监听和 Bearer 校验，并具备默认请求体上限、来源限流和敏感信息不入普通日志的约束；
- 值班台工单、任务、记忆、日志和对话数据由 Runtime 提供，避免 UI 直接读取业务文件；
- 旧 JSON/JSONL 数据以可选字段和 schema 版本保持兼容，损坏数据不静默吞掉。

桌宠自身的生产环境在线更新入口是桌宠能力，不等同于 Kotana 便携包的自动更新。后者仍未实现，不能把桌宠更新能力当作 Runtime 或便携包升级能力。

### 3.8 急停与 dsh 侧任务边界（调研结论）

已核实 dsh `0.2.2-rc.1` 不提供终止会话或终止任务的 API：

- `dsh --help` 只有 profile 启动器和 `dsh plugin`，没有 session/task 管理子命令；
- `dsh headless --help` 只有 `--json`、`--session-id`、`--permission-mode`、`--approval-policy`、`--add-dir`，没有 cancel/stop；
- `dsh-headless` 的 `cordis.patch.yml` 明确不挂 Host、HTTP server、Web runtime 或浏览器插件，一次调用只跑一个任务，进程结束即离开；
- `dsh-sdk-protocol` 写明 “No cancel or session-close methods”，`dsh-sdk-jsonrpc-server` 写明 “The wire has no per-session close or prompt-cancel method — SDK-created agents remain live until process shutdown”；
- dsh 内部的 `agent.cancel({ kind: 'user' })` 与 `workspace/session-stop` 属于 dsh 进程内 API 或 Web 控制面能力，headless 集成没有可调用的控制通道。

因此 `/stop`、值班台急停和 QQ 急停都无法向 dsh 发送“取消会话”的请求。Kotana 现有实现只能沿 `AbortSignal → DshHeadlessExecutor.onAbort → killTree` 结束自己拉起的 dsh 子进程树（Windows 上为 `taskkill /T /F`），这与 dsh 文档描述的外部中断方式一致；不属于 Kotana 子进程的 dsh 会话无法从 Kotana 侧停止，只能由用户在对应界面手动停止。

## 4. 当前验证状态

### 4.1 当前模块最近实际验证

2026-12-08 在 Windows 环境实际通过：

```powershell
node --check launcher/scripts/install-portable.mjs
node --check launcher/scripts/pack.mjs
node --check launcher/scripts/portable-manifest.mjs
node --test launcher/test/install-portable.test.mjs
node --test launcher/test/portable-manifest.test.mjs
```

结果：

- 3 条 Node 语法检查通过；
- 安装器测试 7/7 通过；
- 清单测试 7/7 通过；
- Windows junction 逃逸、循环和 dangling junction 目标用例已实际执行并通过。

2026-12-08 同步本文时，在同一 Windows 环境复跑全仓命令，结果如下：

- `pnpm typecheck`、`pnpm build`、`pnpm web:build`、`pnpm launcher:build:debug` 通过；
- `pnpm test` 通过：75 个测试文件、513 条测试全部通过；
- `node --test launcher/test/install-portable.test.mjs launcher/test/portable-manifest.test.mjs` 通过：14/14；
- `pnpm launcher:test` 与 `cargo test --manifest-path web-console/src-tauri/Cargo.toml` 能正常启动，但 Rust 测试在当前受限环境因临时目录 `PermissionDenied`（Os error 5）失败，不是断言失败；需在非受限 Windows 环境复跑后记录最终结果。

代码整理时已使用 Prettier 检查以下 JavaScript 文件，结果全部通过：

```powershell
node dsh-pet-main/dsh-pet/node_modules/prettier/bin/prettier.cjs --check `
  launcher/scripts/install-portable.mjs `
  launcher/scripts/portable-manifest.mjs `
  launcher/test/install-portable.test.mjs `
  launcher/test/portable-manifest.test.mjs
```

该命令的前提是本机已按 `pet.source.json` 拉取 `dsh-pet-main/dsh-pet` 并安装依赖；这两个目录都不入库。全新克隆未准备桌宠源码时，命令不可复现，需先执行 `pnpm pet:build`（会拉取源码并安装依赖）。

### 4.2 全仓验证命令

按模块完成后，仍需逐步执行：

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm web:build
pnpm launcher:build:debug
pnpm launcher:test
node --test launcher/test/install-portable.test.mjs
cargo test --manifest-path launcher/Cargo.toml
cargo test --manifest-path web-console/src-tauri/Cargo.toml
```

命令覆盖范围需要区分：

- 根目录 `pnpm launcher:test` 实际执行 `cargo test --manifest-path launcher/Cargo.toml` 和 `node --test launcher/test/portable-manifest.test.mjs`，不包含 `install-portable.test.mjs`；
- 当前安装模块必须额外执行 `node --test launcher/test/install-portable.test.mjs`，或把两个 Node 测试文件一起传给 `node --test`；
- `cargo test --manifest-path launcher/Cargo.toml` 已包含在 `pnpm launcher:test` 中，单独列出只为排障时重跑。

全仓命令不能因为某一个环境权限问题被默认为通过。特别是托盘资源编译、Windows 资源工具链和受限沙箱中的删除/进程行为，应单独记录实际结果。

## 5. 尚未完成和明确不做

### 5.1 明确不在当前安装模块实现

以下能力必须另立模块，不得混入便携包全新目录安装：

- 自动更新；
- 数字签名与信任链；
- 覆盖升级；
- 失败回滚；
- 安装器 UI。

### 5.2 Runtime/产品侧仍需补齐

2026-12-08 逐条核对代码后，原 5.2 中的以下能力已经落地，从缺口清单移出：

- 任务步骤、耗时、产物和错误原因可见：`DispatchRecord` 持久化 `steps`、`durationMs`、`artifacts` 和 `actionableError`，值班台工单详情已展示；
- Web/QQ/CLI 统一活动会话：`ActiveSessionStore` 保存活动会话指针，`session.activate`、CLI `--session` 和 QQ 共享消息处理使用同一会话；
- 错误码到可操作下一步：`error-catalog.ts` 和 `ActionableError` 提供稳定错误码与建议动作，值班台错误卡片可执行；
- Web 工单取消、重试和审批：`dispatch.cancel`、`dispatch.retry`、`approval.list`、`approval.respond` 与对应页面已接通；
- 审批绑定：审批记录绑定 `taskId`（桌面任务写入的是本次运行 ID）和 QQ `requesterId`，终态审计先落盘再答复，跨渠道竞态先到先得；
- 首次使用向导：`onboarding.*` 与值班台引导页已实现，Provider 和第一句为必需，Agent/QQ 可跳过；
- 能力分工和执行者状态：`capabilities.get` 与值班台 Agents 页已展示。

控制面安全收口已完成：写操作审计与更细的白名单均已落地（见阶段 2 第 4、5 条），审计文件为 `<dataDir>/control/audit.jsonl`，值班台通过只读 `audit.query` / `audit.export` 查看。

2026-12-27 已落地能力（模块二）：

- **桌宠图层优先级设置**：`surfaces/kotana-pet`、`app/` 宿主偏好（`<dataDir>/pet.json`）与值班台设置页同步新增 `layerMode`（`topmost` 始终置顶 / `normal` 普通窗口 / `bottom` 贴近桌面底层，默认 `topmost` 兼容旧配置）。支持 `settings.apply` 热生效、右键菜单内置「图层优先级」子菜单切换并经 `settings.changed` 事件回写宿主；`bottom` 模式在 Win32 `WM_WINDOWPOSCHANGING` 与右键菜单关闭后保持沉底，不遮挡日常工作窗口。
- **控制面 `pet.*` 白名单修复**：补齐 `app/src/control-plane/method-policy.ts` 中漏登的 `pet.get`（只读）与 `pet.update` / `pet.skins.refresh` / `pet.action.play`（写操作），与 Tauri 壳 `ALLOWED_METHODS` 及 `web-console-service.ts` 对齐。

2026-12-27 已落地能力（模块一）：

- **控制面管道主动推送**：`WebConsoleProcess` 新增 `publishEvent(topic, payload)` 与 `attachWebConsoleEvents` 事件桥（覆盖 `approvals.changed`、`execution-control.changed`、`sessions.changed`、`dispatches.changed`、`watch.changed`、`storage.warning`），Tauri 壳校验白名单后通过 `kotana:event` / `kotana:connected` 转发给 WebView；前端移除 4 处常驻 1s/3s 轮询与自动派单 2.5s 轮询，仅保留首屏拉取、重连/切回前台校对、60s 低频一致性保底以及采集页（独立进程）3s 状态拉取。
- **JSONL 事实日志容量阈值预警与选择性清理**：新增 `StorageHealthService` 与 `FileFactLogProbe`（流式分块统计 7 个只增不减 JSONL：`steward/dispatch-events.jsonl`、`steward/dispatch-steps.jsonl`、`steward/dispatches.jsonl`、`approvals/approvals.jsonl`、`control/audit.jsonl`、`risk/blocked-actions.jsonl`、`watch/records.jsonl`）。默认阈值：单文件 `10 MiB / 10,000 条`、总计 `50 MiB / 50,000 条`，每 `60 分钟` 巡检一次，同批超阈值项 `24 小时` 冷却（新增超阈值项或占用翻倍可再提醒）；可通过 `KOTANA_FACT_LOG_MAX_FILE_BYTES`、`KOTANA_FACT_LOG_MAX_FILE_LINES`、`KOTANA_FACT_LOG_MAX_TOTAL_BYTES`、`KOTANA_FACT_LOG_MAX_TOTAL_LINES`、`KOTANA_FACT_LOG_CHECK_INTERVAL_MINUTES`、`KOTANA_FACT_LOG_COOLDOWN_HOURS` 覆盖。超阈值时仅主动通知建议前往值班台清理，不自动静默删数据；`data-backup` 已补入 `control-audit`（`backup: false, clear: true`）；值班台「系统 → 数据与备份」新增独立清理面板（`storage.health.get` / `storage.logs.clear` 需 `confirm=true`）。
- 已知限制：采集器（`BehaviorCollector`）是独立外部托盘进程且无推送接口，打开采集页时仍保留 3s 状态轮询与 10s 分析刷新；QQ 扫码绑定仍保留扫码期间 1.5s HTTP 轮询。

仍需继续推进的真实缺口：

- **控制面状态缓存**：`GET /status` 等高频接口采用缓存状态与分级超时预算，避免阻塞子进程探测（管道推送部分已完成）；
- **watch 自动派单**：`StewardTaskSource` 只预留了 `watch` 类型，没有 watch 触发器和自动派单流程；派发记录本身已落盘到 `<dataDir>/steward/dispatches.jsonl`，不再列为缺口。

### 5.3 发布工程仍需补齐

- 自动更新协议和发布源；
- 发布包数字签名、证书轮换和信任链；
- 覆盖升级前检查、进程协调和数据兼容；
- 失败回滚和可恢复升级状态；
- 安装后启动自检与诊断报告；
- 最终的发布包手工冒烟测试。

## 6. 整体推进计划

### 阶段 0：工作区整理与基线确认

目标：让每一次提交都能对应一个清晰能力，不把历史混合修改误提交。

步骤：

1. 当前模块只整理便携包安装、清单、相关测试和本文档同步；
2. 使用 `git add <明确文件>` 或补丁方式选择性暂存；
3. 不使用 `git reset`、`git clean`、`git checkout -- .`；
4. 提交前运行模块测试、语法检查和 `git diff --cached --check`；
5. 提交后记录 commit、验证命令和未完成项。

### 阶段 1：Runtime 生产闭环

建议顺序：

1. 统一活动会话：CLI、QQ、Web 共用活动会话指针，重启后可恢复；
2. 统一结构化错误：错误码、原因、下一步动作和前端展示契约；
3. 派活过程可见：步骤事件、耗时、产物、执行者和失败阶段；
4. 任务控制：终态任务可重试，运行中任务可取消，所有状态落盘；
5. 兼容旧 JSON/JSONL，新增字段默认可选，禁止静默丢数据。

当前状态：第 1–5 项已实现并有测试覆盖，阶段 1 视为基本完成。每个子模块仍应单独完成接口、实现、测试、文档和验证，不跨模块混做。

### 阶段 2：安全与控制面闭环

1. 审批请求绑定 requester、task、run 和渠道身份（已实现：`taskId`/`requesterId` 与审计记录）；
2. 审批状态转移先落盘，再通知内存等待者（已实现）；
3. QQ、CLI、Web 的审批竞态采用先到先得（已实现，按审批 ID 串行迁移）；
4. 控制接口增加请求体上限、来源限流和写操作审计（已实现：控制面模块统一落盘审计，超限与限流命中也有记录）；
5. 按白名单收敛 Web 写操作，所有高风险动作保留逐次确认（已实现：方法级白名单带风险分级，危险方法要求确认参数）。

### 阶段 3：值班台和首次使用体验

1. 首次运行向导只阻塞必要的 Provider 配置；
2. 第一条真实消息作为最小可用验证；
3. Agent 和 QQ 配置可跳过，不阻塞第一句；桌宠不是向导步骤，不参与首句阻塞；
4. 值班台补齐会话选择、工单时间线、错误卡片、取消/重试和审批收件箱；
5. 桌宠只承担表达和入口，不承担核心业务状态事实来源。

当前状态：第 1–5 项已落地，阶段 3 视为基本完成。

### 阶段 3.5：便携包全新目录安装（当前已完成模块）

目标：只把已经通过 `portable-manifest.json` 校验的便携包安装到一个全新目录，不做覆盖升级。

当前状态：已完成，并通过 4.1 记录的 Node 语法检查、安装器测试和清单测试。阶段 4、阶段 5 都以本阶段完成为前提；不得把本模块改造成自动更新器或覆盖升级器。

### 阶段 4：发布工程

前置条件：阶段 3.5 的便携包全新目录安装与清单校验已完成，4.1 的验证结果有效。阶段 4 不重复实现全新目录安装，只做下列能力。

按独立模块拆分，推荐顺序：

1. 启动后自检和诊断报告；
2. 自动更新协议（先只读检查和下载，不立即覆盖）；
3. 数字签名和信任链；
4. 覆盖升级协调与升级期数据迁移（不重复全新目录安装的旧 `data/` 迁移）；
5. 失败回滚和升级状态恢复；
6. 安装器 UI。

自动更新、签名、覆盖升级和回滚必须分别定义契约和失败语义，不能一次混成“大升级模块”。

### 阶段 5：发布验收

前提与范围：

- 阶段 4 完成前，只能执行“现有能力冒烟”——重新组装便携包、`--verify`、全新目录安装/旧 data 迁移/路径边界，以及启动器、Runtime、值班台、QQ、桌宠和单实例的手工冒烟；
- 涉及数字签名、覆盖升级、失败回滚和安装器 UI 的验收必须等阶段 4 完成后再做。

验收步骤：

1. 重新组装真实 release portable 包；
2. 使用启动器 `--verify` 校验正常包、篡改包、缺失文件和错误清单；
3. 验证新目录安装、旧 data 迁移、目标已存在、路径重叠、junction 逃逸和循环；
4. 在非受限 Windows 环境执行启动器、Runtime、值班台、QQ、桌宠和单实例手工冒烟；
5. 发布前检查文档、版本、清单、签名和产物目录；
6. 只在当前阶段验收通过后进入下一阶段。

## 7. 单模块开发验收规则

每个模块必须同时满足：

- **代码**：实现清晰，边界和错误语义明确；
- **测试**：正常、失败、空值、并发/竞态或路径边界有测试；
- **文档**：中文说明契约、限制和复现命令；
- **验证**：命令真实执行并记录结果；
- **提交**：只提交当前模块相关文件，提交信息说明能力和边界；
- **交棒**：完成后停下来汇报，不自动进入下一个模块。

禁止：

- 用旧测试结果代替重新验证；
- 把“未实现”写成“已实现”；
- 把自动更新、签名、升级和回滚混入全新目录安装；
- 因托盘环境权限问题修改无关的托盘代码；
- 在混合工作区执行 destructive git 清理命令。

## 8. 当前建议的下一步

便携包全新目录安装（阶段 3.5）已完成，本次状态文档也已按代码同步。当前最合适的下一步不是继续扩大安装器范围，而是：

> **先按阶段 0 对便携包清单、全新目录安装、相关测试和本文档做选择性提交；然后在非受限 Windows 环境复跑 4.2 中失败的 Rust 测试，再单独开始阶段 5 的“现有能力冒烟”。**

手工冒烟只验证已经存在的能力，不新增自动更新、签名、覆盖升级或回滚逻辑。托盘若受环境权限限制，只记录阻塞证据，不修改托盘实现。

## 9. 工作区与提交注意事项

当前工作区既有已暂存的修改，也有大量未暂存修改和未跟踪文件，不能将整个工作区视为本次模块的变更集合。本文档本身也在已暂存文件中，提交时应和当前模块一起复核。

提交时必须：

- 只暂存当前模块文件；
- 通过 `git diff --cached --name-only` 复核文件清单；
- 通过 `git diff --cached --check` 检查空白错误；
- 提交后用 `git status --short` 确认其它历史修改仍然保留；
- 不执行 `git reset`、`git clean`、`git checkout -- .`。

本文本身不代表自动更新、签名、升级或回滚已经实现；这些能力仍在计划中。
