# Kotana Runtime 基本架构

## 1. 目标与范围

Kotana Runtime 是一个本地优先、模型解耦的个人管家运行时。
它的定位是「派活的人」：接收任务、判断派给哪个下属、生成工单、等结果、验收、汇报。它自己不执行有外部副作用的动作。

第一阶段关注本地运行时基础能力：会话、长期记忆、人格、模型 Provider 抽象、本地文件持久化，以及把任务派给 `dsh headless` 的编排层。

第一阶段不包含 QQ、抖音、B 站接入，也不要求向量数据库或 Web UI。

## 2. 分层结构

```text
┌──────────────────────────────┐
│ CLI / Tauri 桌面 / 未来渠道    │
└──────────────┬───────────────┘
               │
┌──────────────▼───────────────┐
│ Application                   │
│ 会话编排、记忆、管家派活       │
└──────────────┬───────────────┘
               │ 依赖抽象
┌──────────────▼───────────────┐
│ Domain + Ports               │
│ 领域模型、Provider、Store 接口 │
└──────────────┬───────────────┘
               │ 由适配器实现
┌──────────────▼───────────────┐
│ Adapters                     │
│ 文件存储、模型 Provider、     │
│ dsh headless 执行器、桌宠桥接  │
└──────────────────────────────┘
```

核心规则：领域层和应用层不能直接依赖具体模型供应商、具体存储实现或具体下属实现。

## 3. 当前代码映射

```text
src/domain/message.ts        消息模型
src/domain/session.ts        会话模型（普通会话与长期伴侣聊天）
src/domain/mode.ts           模式模型
src/domain/task.ts           任务模型
src/domain/persona.ts        人格模型与默认人格
src/domain/runtime-command.ts 应用命令提案模型
src/domain/time.ts           统一时间处理
src/domain/run-log.ts        运行日志事件模型
src/domain/runtime-state.ts 运行状态快照模型
src/domain/memory.ts        长期记忆领域模型

src/ports/provider.ts         模型 Provider 抽象
src/ports/session-store.ts    会话存储抽象
src/ports/memory-store.ts     记忆存储抽象
src/ports/memory-ranker.ts    记忆检索排序抽象
src/ports/agent-executor.ts   下属执行者抽象（派活端口）
src/ports/run-logger.ts       运行日志持久化抽象
src/ports/runtime-state-store.ts 运行状态持久化抽象

src/application/              Runtime、Session、Memory、Mode/Task 和管家编排应用服务
src/adapters/persistence/     本地会话、记忆和运行状态文件存储实现
src/adapters/providers/       Provider 适配器（FakeProvider、DeepSeekProvider）
src/adapters/execution/       dsh headless 执行器
src/adapters/logging/         本地 JSONL 运行日志实现
src/runtime/config.ts         运行环境和数据目录解析
src/runtime/provider-config.ts Provider 配置解析
src/runtime/create-runtime.ts  Runtime 统一组装入口
```

> 已移除：`domain/skill.ts`、`domain/tool-schema.ts`、`domain/tool-permission.ts`、`ports/skill-registry.ts`、`ports/tool-dispatcher.ts`、`adapters/skills/`、`adapters/approvals/`、MCP 适配器与 `mcp-service`。原因见文末「瘦身记录」。

## 4. 一次交互的目标流程

```text
用户输入
  ↓
加载或创建 Session
  ↓
读取当前 Mode 和 Task 状态
  ↓
检索 active 记忆并装配系统提示
  ↓
把规范化 Message 交给 Provider
  ↓
Provider 返回文本（可能附带 RuntimeCommand 提案）
  ↓
RuntimeCommandService 直接执行命令
  ↓
保存消息、任务状态和运行事件
  ↓
返回结果
```

## 4.1 一次派活的流程

```text
用户说 /task <要做的事>（或后续的 watch 规则、定时任务）
  ↓
StewardService.submit() 规范化成 StewardTask
  ↓
buildWorkOrder() 拼人格摘要 + 任务原文 + 汇报要求
  ↓
DshHeadlessExecutor 起 dsh headless --json -，工单走 stdin
  ↓
逐行解析 NDJSON：status / tool_call / text / final
  ↓
classifyHeadlessResult() 判定 done / failed / needs-approval / timed-out
  ↓
buildSpeech() 生成一句汇报，返回 StewardReport
```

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
- `ProviderUsage`
- `RuntimeCommand`（应用命令提案）

Provider 端口仍保留 `ProviderToolDefinition` / `ProviderToolCall` / `ProviderStreamToolCallDelta` 等类型，但当前 Runtime 不向 Provider 发送工具定义、也不处理工具调用——这些类型是为将来重新需要工具时预留的，不代表已经启用。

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
## 8.2 应用命令边界

Provider 可以在 `ProviderResponse.commands` 中返回结构化的 `RuntimeCommand`，例如切换模式、创建/启动/暂停/恢复任务，或创建、更新、归档记忆。
这些命令只是提案，不代表已经执行：

```text
Provider 返回命令提案
  ↓
RuntimeService 保存 Assistant 响应
  ↓
RuntimeCommandService 直接执行
  ↓
ModeTaskService / MemoryService 执行受控状态变更
  ↓
保存 RuntimeState
```

`RuntimeService` 是否执行命令由是否注入 `RuntimeCommandService` 决定：未注入时只返回 Provider 命令提案；注入后按返回顺序逐条执行，并将结果放入 `RuntimeRunResult.commandResults`。命令执行不会由 Provider 直接修改状态。

命令生命周期使用以下模型无关日志事件记录：

- `command.executed`（payload 带 `kind`）
- `command.failed`

`memory.create`、`memory.update` 和 `memory.archive` 命令由 `MemoryService` 执行，仍然经过领域函数和 `MemoryStore`，Provider 不能绕过应用服务直接写入记忆。

早先版本在这里还有一层人工审批（`command.approval_requested` / `approved` / `rejected`），瘦身后已移除：记忆和任务属于 Kotana 自己的数据，真正危险的动作全部派给下属执行。

## 8.3 Runtime 组装入口

`createRuntime()` 负责组装以下依赖：

```text
RuntimeConfig
  ↓
FileSessionStore / FileMemoryStore / FileRuntimeStateStore / FileRunLogger
  ↓
ModeTaskService / MemoryService
  ↓
RuntimeCommandService（直接执行）
  ↓
Provider → RuntimeService
  ↓
DshHeadlessExecutor → StewardService
  ↓
RuntimeFacade
```

默认 Provider 是离线 `FakeProvider`，正式接入模型时通过 `CreateRuntimeOptions.provider` 替换，不修改应用层。`CreateRuntimeOptions.stewardWorkDir` 决定派活时下属在哪个工作区干活，默认 `process.cwd()`。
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
- 支持 `/task <要做的事> [--work-dir <目录>]` 把任务派给 dsh headless
- Provider 的命令提案直接执行，不再询问 `[y/N]`
- API Key 只存在于进程内，不保存到 Runtime 数据目录

正式发布时，模型和 API Key 由设置面板输入并注入 `createRuntime({ providerConfig })`；面板不属于当前 Runtime 核心层。CLI 通过 `kotana cli` 启动，并可使用 `kotana help` 查看顶层帮助。

## 9. 实现顺序

已完成：

1. FakeProvider
2. Provider contract tests
3. Runtime/Application 最小编排服务
4. 运行日志端口和本地 JSONL 实现
5. RuntimeState 快照端口和本地 JSON 存储
6. ModeTaskService 模式和任务状态应用服务
7. RuntimeCommandService 命令执行服务
8. Runtime 统一组装入口
9. MemoryService 记忆应用服务
10. SessionService 和 ProviderConfig
11. DeepSeek Provider 非流式/流式适配器
12. 最小本地 CLI
13. 记忆检索（主题词 / 硅基流动嵌入）
14. 管家编排：`AgentExecutor` 端口 + `DshHeadlessExecutor` + `StewardService`
15. CLI `/task` 派活
16. 瘦身：移除 MCP、技能、工具调度、命令审批

后续：

1. 界面派活入口
2. watch 规则命中自动派单 + 派发记录落盘
3. dsh-pet 说话出口
4. QQ / 微信等长期在线渠道

## 瘦身记录

| 批次 | 内容 | 提交 |
| --- | --- | --- |
| 第 1 批 | 移除 MCP（服务 / 适配器 / 端口 / 事件 + 前端面板与 store 状态），−3898 行 | `3688513` |
| 第 2 批 | 移除技能 / 工具 / 命令审批链（保留记忆命令，命令直接执行），−3868 行 | `51de777` |
| 第 3 批 | 任务 / 模式（暂缓，等体验后再定） | — |

瘦身后的 `RuntimeService` 只有单轮循环：读记忆 → 调 Provider → 存消息 → 执行命令。这也是将来接 QQ / 微信时复用的内核。


















## SDK 与 UI 边界

SDK 和 UI 不直接依赖 Runtime 内部应用服务。`RuntimeFacade` 组合稳定的
会话、记忆、模式任务、命令、日志和派活能力，`KotanaTransport` 再把门面转换为
可被本地、IPC 或 HTTP 实现的调用协议。

```text
DOM / React / Tauri WebView
          ↓
KotanaClient
          ↓
KotanaTransport
          ↓
RuntimeFacade
          ↓
Runtime 应用服务 / StewardService
```

Provider 设置通过 SDK 的 `updateProviderConfig()` 重新组装本地 Runtime。
API Key 只存在于进程内 Provider 配置，不进入会话、记忆或运行日志。
命令提案由 `RuntimeCommandService` 直接执行，不再有 UI 审批环节。
