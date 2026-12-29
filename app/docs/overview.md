# Kotana 说明

## 是什么

Kotana 是一个本地优先、模型解耦的个人管家运行时。

它的定位是「派活的人」与轻动作执行者：接收任务、判断自己做还是派给下属、生成工单、等结果、验收、汇报。简单确定性动作（打开/关闭软件、简单命令行等）可由 Kotana 自己执行；复杂任务（代码编辑、办公文档处理等）全部交由外部 agent（如 `dsh headless`、豆包等，按本机已安装软件调整）。

## 项目分工

- `app/`：Kotana 的唯一核心（骨架拼接 + CLI 共享消息处理）。负责解析配置、构造端口适配器、组装应用服务、管理进程生命周期，并提供 CLI、SDK 与值班台接口层；工具内部实现不并入核心。见 [app/README.md](../README.md)。
- `launcher/`：轻量启动器，纯 Win32 托盘，负责 Runtime 启停、设置与 Windows 凭据，并向值班台提供本机控制 API。见 [launcher/README.md](../../launcher/README.md)。
- `surfaces/web-console/`：表达出口之一（Tauri 壳 + React 分级权限本地控制台），由 Kotana `/web` 或启动器启停，数据与交互由 `WebConsoleService` 提供，设置写操作经启动器控制面。见 [web-console/README.md](../../surfaces/web-console/README.md)。
- `surfaces/qq-channel/`：表达出口之一（QQ 外接进程），只负责连接、凭据、扫码、消息收发与主动推送 outbox，与 CLI 共用同一套消息处理。见 [qq-channel/README.md](../../surfaces/qq-channel/README.md)。
- `surfaces/kotana-pet/`：表达出口之一（自研轻量原生桌宠，纯 Rust + Win32 分层窗口 + VP9-alpha 实时解码，零 WebView2）；形象素材通过 `pnpm pet:sync-skins` 同步，不入 Git。支持 `desktop` / `headless` / `development` 模式，异常默认降级运行不杀死核心。
- 领域库（`packages/`）：`persistent-memory/`、`companion-presence/`、`usage-metering/`、`watch-dispatch/`、`data-backup/`、`runtime-doctor/`，作为纯 TS 库由 `app/` 装配使用。见 [packages/README.md](../../packages/README.md)。
- 独立工具（`tools/`）：`agent-scanner/`、`software-scanner/`、`task-analyzer/`、`host-actions/`、`behavior-collector/`、`butler/`，遵守 [工具 API 暴露规范](../../docs/TOOLS_API.md)。见 [tools/README.md](../../tools/README.md)。

工具类的子项目都必须遵守仓库根目录的 [工具 API 暴露规范](../../docs/TOOLS_API.md)：基础配置显式传入，工具不自行发现数据目录或兄弟仓库路径。各子项目的负责与不负责范围以各自 README 为准。

## 分层

```text
src/domain         领域模型和领域规则（含不可执行动作风控策略）
src/ports          核心端口和抽象接口
src/application    应用服务（对话、派活、审批、记忆抽取、活动上下文等）
src/message        消息流程层（意图分类、任务规划、能力路由、派活准备、模型风控分类）
src/control-plane  控制面治理（白名单策略、确认机制、限流、脱敏与审计）
src/adapters       文件存储、Provider、执行器与工具适配器等具体实现
src/runtime        运行时配置、启动组装、控制面 HTTP 服务与值班台接口层
src/sdk            对外稳定门面与 Transport
src/cli            命令行入口、无头常驻入口与共享消息处理
```

依赖方向：

```text
adapters       → ports/domain
application    → ports/domain
message        → domain/ports
control-plane  → domain/ports
runtime        → application/message/control-plane/ports/adapters/domain
```

领域层不能依赖 DeepSeek SDK、文件系统适配器、CLI、数据库或具体 Rust 工具。

## 职责边界：骨架拼接与消息处理

`app/` 只负责骨架拼接。它把配置、端口实现、应用服务和工具适配器接在一起，让 Runtime 能启动、停止并对外提供能力；它不决定一条输入该走聊天、派活还是桌面操作，也不实现采集、分析、扫描、QQ 传输等工具内部逻辑。

消息处理是运行在骨架之上的一层流程逻辑：从收到一条用户输入，到判断用途、路由到具体执行者，再把结果变成回复。CLI 与 QQ 共用这一层，渠道不是权限边界。

| 关注点 | 骨架拼接侧（`src/runtime`、`src/ports`、`src/adapters`、`src/control-plane`） | 消息处理侧（`src/cli/message-handler.ts`、`src/message` 与 `src/application` 中的流程服务） |
| --- | --- | --- |
| 基础配置 | 解析环境变量、`config.json`、工具路径与数据目录 | 不解析基础配置，只使用已装配组件 |
| 组件构造 | 选择 Provider、存储、执行器与工具适配器，构造应用服务 | 不构造组件，不启动进程 |
| 输入接入 | 把 CLI / QQ / 值班台入口接到共享消息处理上 | 解析命令、判断聊天/任务、维护会话 |
| 任务路由 | 只提供服务与执行器注册表 | `src/message/dispatch-planner.ts` 规划直接动作、软件启动或 agent 工单；`src/message/capability-routing.ts` 选择执行者或明确拒绝；`dispatch-service` / `steward-service` 编排与验收 |
| 失败处理 | 启动失败、配置非法、工具不可达时显式报错 | 把错误转成可读回复；不静默降级，不按渠道裁剪能力 |

规则：

1. `createRuntime()` 只做组装，不判断输入用途、不选择执行者、不执行任务。任务路由这类流程逻辑放消息处理侧，不要塞进组装函数。
2. 消息处理侧只通过已装配的端口与组件工作：不直接读写工具数据目录，不直接打开采集器数据库，不自行发现兄弟仓库路径。
3. 新增执行者或能力时，消息处理侧声明能力与路由规则，骨架侧提供对应适配器或执行器并注册；两边都不越界。
4. `src/cli/message-handler.ts` 是 CLI 与 QQ 的唯一共享入口；`ChannelRouter` 只负责渠道侧的去重、分片与审批，不复制业务判断。

## 核心流程

### 普通对话

1. `RuntimeService` 读取会话、长期记忆和当前模式/任务上下文。
2. `PromptAssembler` 把这些内容装配成系统提示。
3. Provider 返回文本或工具调用。
4. 用户与助手消息写入会话文件，运行日志写入 JSONL。

### 多入口收发与派活边界

- **主人本人多入口收发**：CLI、QQ 私聊、值班台对话与桌宠/主动提醒，都是主人与 Kotana 之间的交互通道，统一由 Kotana 核心收发并共享同一份活动会话与记忆。
- **高危动作直接阻断**：删除/清空数据、支付转账、**向第三方发送消息**、修改系统设置、安装卸载、关机重启由 `src/domain/risk-policy.ts`（词表规则）与 `src/message/risk-classifier.ts`（模型复核）直接阻断，不进入审批也不作为派活能力。

### 派活

1. 输入先经过消息处理层：`/task`，或被 `src/message/message-intent.ts` 判为任务的普通输入，由 `src/message/dispatch-planner.ts` 规划成直接动作、具名软件启动或 agent 工单。
2. `task-analyzer` 分析任务文字；`src/message/capability-routing.ts` 按能力选择执行者：简单确定性动作由 Kotana 自己做，代码开发优先 dsh，文档处理找豆包；向第三方发消息直接阻断，不再作为能力声明；没有执行者具备该能力（含当前未内置的桌面 GUI 操作）时明确拒绝，不退回 dsh。
3. 选中 agent 时，`src/message/dispatch-preparation.ts` 扫描本机 agent、读取岗位（仅用于展示，不再决定能力路由），并用 `software-scanner` 生成可用工具与替代方案清单写进工单。
4. `dispatch-service` / `StewardService` 执行工单：dsh 走 `DshHeadlessExecutor`，Claude Code / Antigravity / 豆包走 `AgentCliExecutor`；直接动作走 `host-actions`。
5. 执行者返回结果后，`StewardService` 验收并生成一句话汇报。

### 工具接入

1. `createRuntime()` 统一解析独立工具路径与数据目录：环境变量优先，开发环境用仓库根 `tools/` 下的 `butler/`、`behavior-collector/`、`host-actions/`，正式环境用 `<installDir>/tools/…`；不再从运行数据目录 `<dataDir>/tools` 猜测。采集器实例数据属于运行数据，固定放在 `<dataDir>/collector`（启动器下开发环境即仓库根 `.kotana-dev/collector`，正式环境即 `<installDir>/data/collector`）。
2. 适配器只在被调用时启动进程或加载库，不阻塞 Runtime 启动。
3. QQ 通道由独立工具进程 `surfaces/qq-channel` 提供：Kotana 拉起子进程后通过 stdio JSONL 收发，连接、凭据、扫码与 outbox 都在工具内，Runtime 只保留 `ChannelRouter` 编排。
4. 本机 agent 检测由 `agent-scanner` 提供：每次 `/agents` 起一次短命进程读取 JSON，不在 Runtime 内扫描 PATH；除 CLI 智能体和本地模型服务外，也会列出已安装的桌面客户端（仅展示、不可调用）。检测结果同时包含连接测试：CLI 执行版本或帮助命令，服务请求元数据接口，失败时返回错误与可能原因，不发起模型对话。`/agents test <id>` 会在用户确认后真实调用一次 dsh、Claude Code、Antigravity 或豆包，并展示输出、耗时与失败原因。
5. agent 岗位保存在 `<dataDir>/agents/roles.json`，由 `/agents role` 读写；岗位仅用于展示与排查，不再决定能力路由。
6. 派活任务文字分析由 `task-analyzer` 提供：`/analyze` 把文本通过 stdin 交给工具，取回任务类型、复杂度、建议岗位与验收建议；`/task` 也复用该分析辅助规划与验收建议。
7. 本机软件清单由 `software-scanner` 提供：`/tools` 默认只列可调用软件；`/tools --include-uncallable` 追加目录内的不可调用条目，`/tools --all` 再追加注册表里未收录的其他已安装程序。结果按「可调用 / 不可调用」分组，逐项列出软件功能、可执行任务、调用或启动方式、连接状态和替代方案；未收录程序只给名称、版本、发布者和路径，不编造功能。常见 GUI 安装（Steam、微信、抖音、QQ、夸克网盘、OneDrive 等）通过注册表卸载项定位非标准安装目录，标记为「仅 GUI」，不冒充命令行工具。文件系统搜索默认系统盘，可用 `/tools --drives C,D` 或库 API `scan({ drives })` 追加盘符；注册表安装清单不受盘符限制。`/task` 在内部以 `scan({ includeUncallable: true })` 把可用工具、GUI 启动方式和替代方案写进工单，但不追加未收录的全量程序。只做检测，不安装软件。
8. 值班台由独立出口 `surfaces/web-console` 提供：Kotana CLI 的 `/web start|stop|status` 或启动器控制进程生命周期，`WebConsoleService` 通过子进程 stdin/stdout JSONL 并经 `ControlPlaneService`（白名单、确认、限流与审计）提供业务历史查询与白名单内的控制/交互操作（记忆编辑删除、陪伴与主动关心配置、成本单价与导出、备份清理、工单取消重试、审批处理与对话发送）；值班台不直接读业务文件，也不直接调用兄弟工具。设置中心与采集页写操作通过启动器控制面完成。
9. 工具失败时显式报错，Runtime 保留原始数据与运行日志。

## 派活记录的可靠性约束

派活生命周期事实保存在 `<dataDir>/steward/dispatch-events.jsonl`，中间步骤保存在
`dispatch-steps.jsonl`。读取时只有文件不存在被视为空；权限错误、磁盘读取错误、坏 JSON、
字段非法或不支持的 schema 版本都会抛出 `DispatchJournalError`，不会静默显示为空列表。

Runtime 必须先获取单实例锁，再执行 `recoverInterrupted()`。这样第二个启动中的 Runtime
不会把第一个仍在运行的派活误标为「重启中断」。恢复失败时启动失败，但锁仍在入口的
`try/finally` 中释放。

步骤数量上限为每单 200 条，计数从 JSONL 重新计算并与写入放在同一个 `FileWriteQueue`
操作中，Runtime 重启后仍然生效。派活列表的 `limit=0` 保持为空列表；负数或非整数直接报错。

`recoverInterrupted()` 只负责把上次进程遗留的非终态记录收敛为失败；取消、重试与审批的状态语义由应用服务另行编排，不能通过修改日志文件绕过应用层规则。取消会先落盘 `cancellation-requested`，再与终态事件在同一写队列中仲裁；因此即使下属忽略 `AbortSignal`，完成结果也不能覆盖用户已经确认的取消。Runtime 重启时，遗留的取消请求会收敛为 `cancelled`，其他遗留非终态收敛为 `failed`。同一失败任务的并发重试在进程内共享一个新派活 ID，避免重复派发。
## 数据与配置

- 原始文件是事实来源，索引和缓存都是派生数据。
- 运行数据与源码分离，默认开发目录是启动目录下的 `.kotana-dev/`（启动器从仓库根启动即仓库根 `.kotana-dev/`），可用 `KOTANA_DATA_DIR` 覆盖。
- 会话、任务、记忆和运行日志都持久化到本地文件，并带 schema 版本。
- Provider API Key 只存在于进程内配置对象，不写入运行数据。
- 本地开发配置默认从当前工作目录的 `.env` 读取（在仓库根通过 `pnpm kotana cli` 启动时即仓库根 `.env`），示例见 `app/.env.example`。

## 当前范围

- 已实现：会话、记忆、模式与任务、Provider、命令、运行日志、CLI、SDK、托管派活、采集与分析的只读接入、QQ 私聊通道（qq-channel 外接工具）、本机 agent 检测（agent-scanner）、agent 真实调用测试、agent 岗位配置、任务文字分析（task-analyzer）、本机软件检测（software-scanner，含 GUI 应用），嵌入语义检索、人格与主动关心（companion-presence）、成本计量（usage-metering）、自动派单（watch-dispatch）、数据备份与清理（data-backup）、启动自检与诊断（runtime-doctor）。
- 值班台是分级权限的本地控制台（表达出口之一），定位见 [web-console/docs/positioning.md](../../surfaces/web-console/docs/positioning.md)。
- 桌宠由 `PetRuntime` 拉起自研 `surfaces/kotana-pet` 可执行文件，是 Kotana 的可选桌面表达出口（支持 `desktop` / `headless` / `development` 模式，异常默认降级运行不杀死核心）；生产便携包下随整包升级。
- 第一阶段的渠道重点是 QQ；抖音、B 站尚未接入。
- 会话策略：面向个人单用户，使用全局单一活动会话指针，保证 CLI 消息正确落盘且值班台完整展示即可。
- 数据与控制面运维：数据清理由用户在值班台触发，但对只增不减的 JSONL 日志（`dispatch-events`、`dispatch-steps`、`approvals`、`audit` 等）应在记录条数或磁盘占用超阈值时主动通知用户建议清理；控制面采用超时分级预算（`/status` 读缓存不阻塞子进程）并预留双向管道主动推送替代多路轮询；有外部副作用或取消中的派活任务在重试前需二次确认。

## 审批与控制面安全契约（2026-12-06）

审批请求由 `ApprovalService` 统一登记。QQ 请求必须带 `requesterId`，QQ 答复必须使用同一 `userId`；CLI/Web 是本机可信入口，可跨渠道处理。桌面任务的运行 ID通过 `taskId` 传入审批提示和 JSONL 审计，避免审批脱离原运行复用。

状态迁移遵循“先事实、后通知”：请求、批准/拒绝、过期都先追加审计事件，再更新内存状态并 resolve 等待 Promise。相同审批 ID 的答复、超时和重启恢复串行化，重复答复返回 `already-handled`，身份不匹配返回 `forbidden`。Runtime 重启不会恢复旧 Promise，而是写入 `expired(reason=recovered)`；这是安全边界，不能把旧审批当成仍然有效。

审批展示字段由服务统一校验、脱敏和截断；损坏 JSONL 或超长字段会报错，不静默跳过。控制接口仍只监听回环并使用 timing-safe Bearer 校验，另有默认 64 KiB 请求体上限和每来源固定窗口限流（60 秒 120 次，超限 413/429）。

验证细节、已知限制和生产发布门禁见 [`docs/production-audit.md`](../../docs/production-audit.md)。

## 派活值班台详情契约（2026-12-06）

`dispatch.list` 只返回最近派活的生命周期摘要，避免读取大量中间步骤；`dispatch.get` 返回单条派活的完整
生命周期事件、步骤、结构化错误、产物和验收回传。值班台打开工单时必须调用 `dispatch.get`，活动工单继续按秒
刷新详情；取消中的派活状态为 `cancellation-requested`，展示为“取消中”，不能重复提交取消。

取消接口返回“取消请求是否已提交”，不等价于执行器已经停止；重试接口返回新工单记录并保留 `retryOf`，前端
必须保留原单与新单的关系。详情读取失败必须在值班台显示可读错误，不能把“尚未读取”伪装成“没有回传内容”。
