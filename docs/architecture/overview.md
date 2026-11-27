# Kotana Runtime 基本架构

## 1. 目标与范围

Kotana Runtime 是一个本地优先、模型解耦的个人智能体运行时。
第一阶段关注本地运行时基础能力：会话、模式、任务、模型 Provider 抽象、本地文件持久化，以及技能和工具调用。

第一阶段不包含 QQ、抖音、B 站接入，也不要求向量数据库或 Web UI。

## 2. 分层结构

```text
┌──────────────────────────────┐
│ CLI / 未来的其他入口          │
└──────────────┬───────────────┘
               │
┌──────────────▼───────────────┐
│ Application                   │
│ 会话编排、模式切换、任务服务   │
└──────────────┬───────────────┘
               │ 依赖抽象
┌──────────────▼───────────────┐
│ Domain + Ports               │
│ 领域模型、Provider、Store 接口 │
└──────────────┬───────────────┘
               │ 由适配器实现
┌──────────────▼───────────────┐
│ Adapters                     │
│ 文件存储、模型 Provider、Rust 工具 │
└──────────────────────────────┘
```

核心规则：领域层和应用层不能直接依赖具体模型供应商或具体存储实现。

## 3. 当前代码映射

```text
src/domain/message.ts        消息模型
src/domain/session.ts        会话模型（普通会话与长期伴侣聊天）
src/domain/mode.ts           模式模型
src/domain/task.ts           任务模型
src/domain/skill.ts          技能和工具描述
src/domain/tool-schema.ts    工具参数 Schema 校验
src/domain/time.ts           统一时间处理
src/domain/run-log.ts        运行日志事件模型
src/domain/runtime-state.ts 运行状态快照模型
src/domain/memory.ts        长期记忆领域模型

src/ports/provider.ts         模型 Provider 抽象
src/ports/session-store.ts    会话存储抽象
src/ports/skill-registry.ts   技能注册抽象
src/ports/tool-dispatcher.ts  工具调度抽象
src/ports/run-logger.ts       运行日志持久化抽象
src/ports/runtime-state-store.ts 运行状态持久化抽象

src/application/              Runtime、Session、Memory 和 Mode/Task 应用服务
SessionService                  会话生命周期应用服务
src/adapters/persistence/     本地会话、记忆和运行状态文件存储实现
src/adapters/providers/       Provider 适配器（FakeProvider、DeepSeekProvider）
src/adapters/skills/          技能注册表和工具调度实现
src/adapters/logging/         本地 JSONL 运行日志实现
src/runtime/config.ts         运行环境和数据目录解析
src/runtime/provider-config.ts Provider 配置解析
src/runtime/create-runtime.ts  Runtime 统一组装入口
src/adapters/approvals/        本地命令审批策略适配器
```

## 4. 一次交互的目标流程

```text
用户输入
  ↓
加载或创建 Session
  ↓
读取当前 Mode 和 Task 状态
  ↓
把规范化 Message 交给 Provider
  ↓
Provider 返回文本或 Tool Call
  ↓
应用层决定是否调度工具
  ↓
保存消息、任务状态和运行事件
  ↓
返回结果
```

当前已经完成领域模型、会话存储、Provider 端口、技能注册、基础工具调度、运行日志、运行状态快照、Mode/Task 应用服务、运行上下文传递、命令审批执行、统一 Runtime 组装入口、DeepSeek 非流式/流式适配器、Provider 请求限流和最小本地 CLI。

## 5. 数据目录

```text
KOTANA_DATA_DIR/
├── sessions/
│   └── kotana-companion.json   长期保留的一对一聊天（首次使用时创建）
├── memories/
├── tasks/
├── runtime/
│   └── state.json
└── logs/
    └── run-events.jsonl
```

当前已经实现 `sessions/`、`memories/`、`runtime/state.json` 和 `logs/run-events.jsonl`。`memories/` 中每条记忆使用带 schema 版本的独立 JSON 文件保存。

开发环境默认：

```text
工作区/.kotana-dev/
```

正式环境默认：

```text
安装目录/data/
```

## 6. Provider 边界

Runtime 只使用 `src/ports/provider.ts` 中的规范化类型：

- `ProviderRequest`
- `ProviderResponse`
- `ProviderToolDefinition`
- `ProviderToolCall`
- `ProviderUsage`
- `RuntimeCommand`（应用命令提案）

DeepSeek、其他模型或本地模型的 SDK 类型只能存在于各自适配器中，不能渗透到 `domain/` 或 `application/`。

## 7. 运行日志边界

运行日志使用模型无关的 `RunLogEvent` 表示，并由 `RunLogger` 端口持久化。
第一阶段本地实现使用 JSON Lines 文件：

```text
logs/run-events.jsonl
```

文件是原始日志事实来源；查询时按 `runId`、`sessionId`、`taskId` 或 `eventType` 顺序扫描并筛选。日志损坏时显式报错，不静默跳过。

## 8.1 Provider 运行上下文

RuntimeService 会在每次交互开始时读取当前 RuntimeState，并将以下精简信息放入 Provider 请求的 `metadata.runtimeContext`：

- 当前模式：`leisure` 或 `work`
- 任务 ID、标题和状态

原始任务元数据、模式内部字段和状态文件不会直接拼进消息正文。Provider 只能读取这些上下文，当前阶段不能通过 metadata 直接修改 Mode 或 Task。
## 8.2 应用命令提案边界

Provider 可以在 `ProviderResponse.commands` 中返回结构化的 `RuntimeCommand`，例如切换模式、创建任务、暂停任务，或创建、更新、归档记忆。
这些命令只是提案，不代表已经执行：

```text
Provider 返回命令提案
  ↓
RuntimeService 保存 Assistant 响应
  ↓
RuntimeCommandService 请求审批
  ↓
审批器返回 approved / rejected
  ↓
approved → ModeTaskService / MemoryService 执行受控状态变更
  ↓
保存 RuntimeState
```

`RuntimeService` 是否执行命令由是否注入 `RuntimeCommandService` 决定：未注入时只返回 Provider 命令提案；注入后按返回顺序逐条审批和执行，并将结果放入 `RuntimeRunResult.commandResults`。命令执行不会由 Provider 直接修改状态。

命令生命周期使用以下模型无关日志事件记录：

- `command.approval_requested`
- `command.approved`
- `command.rejected`
- `command.executed`
- `command.failed`
批准后的 `memory.create`、`memory.update` 和 `memory.archive` 命令由 `MemoryService` 执行，仍然经过领域函数和 `MemoryStore`，Provider 不能绕过审批直接写入记忆。
本地审批器当前为确定性策略：默认 `reject-all`，只有显式配置 `approve-all` 才会批准命令。可通过 `KOTANA_COMMAND_APPROVAL_MODE` 设置，也可以在 `createRuntime()` 中注入自定义 `RuntimeCommandApprover`。CLI 使用交互式审批器，默认拒绝，输入 `y` 或 `yes` 才批准。

## 8.3 Runtime 组装入口

`createRuntime()` 负责组装以下依赖：

```text
RuntimeConfig
  ↓
FileSessionStore / FileRuntimeStateStore / FileRunLogger
  ↓
ModeTaskService
  ↓
LocalCommandApprover → RuntimeCommandService
  ↓
SkillRegistry → ToolDispatcher
  ↓
Provider → RuntimeService
```

默认 Provider 是离线 `FakeProvider`，正式接入模型时通过 `CreateRuntimeOptions.provider` 替换，不修改应用层。
## 8.4 记忆存储和 Runtime 接入

长期记忆的原始事实由 `MemoryStore` 保存，当前文件实现使用：

```text
memories/<memory-id>.json
```

`MemoryService` 负责调用记忆领域函数并通过 `MemoryStore` 持久化创建、更新和归档操作。`RuntimeService` 在交互开始时只检索 `active` 记忆，把排序后的记忆放进系统提示，最多 5 条。Provider 不能直接修改记忆文件。

排序走 `MemoryRanker` 端口，当前有两个实现：

- `TopicMemoryRanker`：默认实现，按主题词重叠打分，完全离线；
- `EmbeddingMemoryRanker`：设置 `KOTANA_EMBEDDING_PROVIDER=siliconflow` 后启用，调用 SiliconFlow 的 `BAAI/bge-m3` 取向量、按余弦相似度排序，向量按「记忆 id + 更新时间」缓存在进程内。

嵌入服务不可用时，`RuntimeService` 自动退回主题词排序，并写一条 `memory.rank.degraded` 运行日志，不会让这一轮对话失败。原始记忆仍然只是本地 JSON 文件，向量既不落盘也不进上下文。
## 8.5 本地 CLI 和配置来源

第一阶段提供最小本地 CLI：

- 启动时从 `.env` 读取开发配置
- 支持会话恢复、会话列表、创建和关闭
- 支持 active 记忆搜索
- Provider 命令通过交互式审批器确认，默认拒绝
- API Key 只存在于进程内，不保存到 Runtime 数据目录

正式发布时，模型和 API Key 由设置面板输入并注入 `createRuntime({ providerConfig })`；面板不属于当前 Runtime 核心层。CLI 通过 `kotana cli` 启动，并可使用 `kotana help` 查看顶层帮助。

## 9. 后续实现顺序

已完成：

1. FakeProvider
2. Provider contract tests
3. Skill Registry
4. Tool Dispatcher
5. Runtime/Application 最小编排服务
6. 运行日志端口和本地 JSONL 实现
7. RuntimeState 快照端口和本地 JSON 存储
8. ModeTaskService 模式和任务状态应用服务
9. RuntimeCommandService 命令审批和执行服务
10. RuntimeService 接入命令审批、执行和生命周期日志
11. Runtime 统一组装入口和本地策略审批器
12. MemoryService 记忆应用服务
13. SessionService 和 ProviderConfig
14. DeepSeek Provider 非流式适配器
15. 最小本地 CLI 和交互式命令审批
16. 工具超时、取消、权限边界和文件写入队列

后续：

1. 桌面设置面板和正式发布配置注入
2. 更丰富的内置技能和外部工具协议


















## SDK 与 UI 边界

SDK 和 UI 不直接依赖 Runtime 内部应用服务。`RuntimeFacade` 组合稳定的
会话、记忆、模式任务、命令和日志能力，`KotanaTransport` 再把门面转换为
可被本地、IPC 或 HTTP 实现的调用协议。

```text
DOM / React / Tauri WebView
          ↓
KotanaUiController
          ↓
KotanaClient
          ↓
KotanaTransport
          ↓
RuntimeFacade
          ↓
Runtime 应用服务
```

当前实现提供无框架 DOM UI，便于先验证交互和边界，不提前锁定 React、Tauri
或 Electron。正式桌面壳可以复用 `KotanaUiController` 和 SDK，只替换渲染层
或 Transport。

Provider 设置通过 SDK 的 `updateProviderConfig()` 重新组装本地 Runtime。
API Key 只存在于进程内 Provider 配置，不进入会话、记忆或运行日志。
命令审批使用 `UiCommandApprover`：Runtime 等待 Promise，只有 UI 明确批准后
才进入 `RuntimeCommandService` 执行。
