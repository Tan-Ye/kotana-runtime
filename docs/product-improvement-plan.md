# Kotana 产品改进方案

> **[已归档 / 已被覆盖]**：本文第一至三阶段的核心方案（统一活动会话、结构化错误码、派活步骤时间线、能力边界、审批收件箱、首次使用向导）均已落地；最新有效状态与规范请以 [AGENTS.md](../AGENTS.md) 和 [docs/kotana-status-and-plan.md](kotana-status-and-plan.md) 为准。
> 文档性质：产品与技术改造方案；本轮已落地的模块与验证证据见 `docs/production-audit.md`。
> 核对基线：2026-12-05 的仓库当前实现。
> 目标读者：产品、Runtime、值班台、启动器维护者。
> 配套约束：必须继续遵守 `AGENTS.md` 的架构边界与 `docs/TOOLS_API.md` 的工具接入规范。

---

## 0. 一页结论

七个问题不是七个孤立的功能点，背后有三条共同主线：

1. **入口没有共享“当前会话”**：会话文件是共享的，但“当前在用哪一条会话”由每个入口各自持有，导致 CLI 切了会话、QQ 和值班台仍停在 companion。
2. **错误没有成为一等数据**：错误大多被压成一段字符串，缺少稳定错误码、可执行动作和直达入口，所以只能“说明原因”，不能“带着用户去修”。
3. **过程数据已经存在，但没有被用起来**：`dispatch-events.jsonl` 已经记录生命周期，`AgentEvent` 已经有工具调用和耗时，但中间步骤没有落盘，Web 工单又把有 `stewardTaskId` 的派活记录过滤掉，最终只看到状态和结论。

建议按三阶段推进：

| 阶段 | 范围 | 目标 |
| --- | --- | --- |
| 第一阶段 | 问题 1–3 | 先做到“同一份会话、失败能修、任务可见可控” |
| 第二阶段 | 问题 4–5 | 让能力边界可解释，审批有统一收件箱 |
| 第三阶段 | 问题 6–7 | 补齐首次使用引导与桌宠定位 |

第一阶段是三块可以并行、但需要先统一数据契约的工作：**会话指针、可操作错误、派活步骤**。建议先定契约（错误对象、步骤事件、API 白名单），再分别落实现，避免三次改同一批文件。

---

## 1. 现状核对

### 1.1 会话与渠道绑定

**已确认的事实：**

- 会话领域模型只有 `id/title/kind/status/messages/createdAt/updatedAt/metadata`，`kind` 区分 `standard` 与 `companion`，**没有渠道来源字段**（`app/src/domain/session.ts:8-52`）。
- 长期聊天会话使用固定 ID `kotana-companion`，首次使用时自动创建（`app/src/domain/session.ts:11-15`、`app/src/application/session-service.ts:55-80`）。
- 会话文件保存在 `<dataDir>/sessions/<encodeURIComponent(id)>.json`；列表按文件名排序，不按 `updatedAt`（`app/src/adapters/persistence/file-session-store.ts:33-68`、`165-181`）。
- CLI 启动时如果没有 `--session`，默认取 companion；`/new` 创建普通会话并切换，`/close` 关闭当前会话后回到 companion（`app/src/cli/main.ts:173-185`、`app/src/cli/message-handler.ts:103-149`）。
- QQ 与值班台共用 `createChannelMessageHandler`，该处理器在第一次消息时取 companion，之后把 `sessionId` 保存在闭包里（`app/src/cli/message-handler.ts:684-712`）。
- QQ 只处理 `scope === "c2c"` 的私聊消息，不按渠道创建独立会话（`app/src/application/channel-router.ts:117-144`）。
- 值班台只通过 `session.list/session.get` 读取会话，`chat.send` 走共享消息处理；没有“当前会话”接口，也没有切换会话的写接口（`app/src/runtime/web-console-service.ts:17-36`、`86-109`）。
- 值班台对话页优先选 companion，缺失时回退到 `updatedAt` 最新的会话；没有会话选择器（`web-console/web/src/components/chat-view.tsx:11-28`、`185-205`）。
- 消息模型有 `metadata` 字段，可用于记录渠道来源，但 Runtime 创建用户消息时没有写入（`app/src/domain/message.ts:27-28`、`39-54`；`app/src/application/runtime-service.ts:224-232`、`367-375`）。

**根因：** 会话存储是共享的，但“活动会话”是入口私有状态。CLI 用局部变量 `sessionId`，QQ/Web 用处理器闭包里的 `sessionId`，三者互不知道对方切换了会话。

### 1.2 错误码与前端展示

**已确认的事实：**

- SDK 层已有稳定错误码载体 `KotanaSdkError.code` 和取消错误 `KotanaCancellationError`（`app/src/sdk/errors.ts:2-37`）。
- 但 Runtime 内部大量错误仍是普通 `Error` 或字符串：派活失败只写 `DispatchRecordEvent.message`，`DispatchRunOutcome.error` 也是字符串（`app/src/application/dispatch-service.ts:97-107`、`228-260`）。
- 唯一带 code 的业务拒绝是 `DispatchRefusalError`，code 为 `NO_CAPABLE_EXECUTOR`，但只在进程内使用，没有持久化（`app/src/message/dispatch-preparation.ts:39-48`）。
- 具体失败场景的产出位置：
  - 豆包未登录：`AgentsService` 的卡片状态 `needs_login` + `loginHint`（`app/src/runtime/agents-service.ts:20-31`、`117-162`、`695-735`）。
  - 软件不在名单：`DispatchService` 直接写 `failed`，原因是“当前没有可用的软件清单 / 无法确认是否可启动”（`app/src/application/dispatch-service.ts:301-328`）。
  - 没有执行者具备能力：`DispatchRefusalError`，文案列出缺的能力与不可调用的执行者（`app/src/message/capability-routing.ts:409-446`）。
  - 执行超时：下游返回 `timed-out`，派活记录写终态（`app/src/adapters/execution/dsh-headless-executor.ts:135-140`、`app/src/application/dispatch-service.ts:568-582`）。
  - Provider 缺少 API Key：调用模型时才抛“缺少 apiKey，请在值班台设置中心配置后重启 Runtime”（`app/src/adapters/providers/deepseek-provider.ts:318-331`）。
- 值班台展示：
  - 对话页把错误压成系统消息文本，仅按 `错误/无法执行/失败` 正则判断色调（`web-console/web/src/components/chat-view.tsx:289-312`）。
  - 工单详情展示验收摘录、岗位、耗时、来源、时间；明确写“桌面端只读，不提供重派或改状态”（`web-console/web/src/components/orders-view.tsx:135-180`）。
  - Agents 页有状态筛选、安装、测试、指定路径，但没有把错误码与“去修复”动作统一起来（`web-console/web/src/components/agents-view.tsx:24-110`）。
- 值班台前端没有 URL 路由或深链，只有 `view` 与 `selectedId` 两个本地状态（`web-console/web/src/app.tsx:21-28`、`97-168`）。已有“从对话跳工单”的单点能力（`chat-view.tsx:257-286`、`319-358`）。

**根因：** 错误是“日志文本”，不是“带动作的数据”。前端只能显示原因，无法根据错误类型决定展示哪个按钮、跳到哪个页面。

### 1.3 派活过程、dispatch-events 与工单

**已确认的事实：**

- `DispatchRecordStatus` 已有 `submitted/planned/dispatched/running/needs-approval/completed/failed/timed-out/cancelled`；`DispatchRecordEvent` 已有时间、计划、执行者、工单 ID、cwd、message、exitCode、stdout/stderr、toolCalls、conclusion（`app/src/ports/dispatch-record-store.ts:8-63`）。
- `dispatch-events.jsonl` 是状态事实来源，`dispatches.jsonl` 保存验收报告（`app/src/adapters/persistence/file-dispatch-record-store.ts:27-58`）。
- 归并后的 `DispatchRecord` 带 `events` 数组（`app/src/ports/dispatch-record-store.ts:43-63`、`file-dispatch-record-store.ts:169-225`）。
- 派活执行确实在写生命周期：`submitted -> planned -> dispatched -> running -> terminal`（`app/src/application/dispatch-service.ts:228-263`）。
- 执行器已经有进度事件 `AgentEvent`（`status/thinking/tool_call/tool_result/text/final`）和 `durationMs`（`app/src/ports/agent-executor.ts:41-92`）。
- 但 `onEvent` 只用于实时输出：CLI 会打印工具调用（`app/src/cli/message-handler.ts:416-421`），**没有写入派活记录**；值班台调用共享处理器时也没有提供 `onEvent`。
- 取消能力已经存在：`DispatchService.cancel(id)` 优先中止进程内 `AbortController`，否则追加 `cancelled` 事件（`app/src/application/dispatch-service.ts:194-226`）；CLI 有 `/task cancel`（`app/src/cli/message-handler.ts:489-506`）。
- 重试没有对外语义：只有 `start(text)` 重新起一单，没有 `retry(id)`，也没有记录“重试自哪一单”。
- 值班台只读接口有 `dispatch.list`，没有 `dispatch.get/dispatch.cancel/dispatch.retry`（`app/src/runtime/web-console-service.ts:17-36`）。
- 值班台前端会把带 `stewardTaskId` 的派活记录过滤掉，改用管家验收报告展示（`web-console/web/src/lib/orders.ts:46-79`）。这意味着 agent 工单的派活事件即使已经返回，也不会进入工单详情。
- 前端 `DispatchRecord` 类型没有声明 `events`，当前只展示汇总字段（`web-console/web/src/lib/types.ts:289-312`；`orders.ts:176-202`）。
- 值班台只在初始化/手动刷新时拉数据，没有运行中轮询（`web-console/web/src/lib/store.ts:96-151`）。

**根因：** 过程数据有“骨架”，但缺少“步骤事件落盘 + 工单聚合 + 控制接口 + 前端时间线”四段连线。取消已有后端能力，缺的是 Web 入口；重试需要新增语义。

### 1.4 能力边界

**已确认的事实：**

- 能力路由表集中声明在 `EXECUTOR_CAPABILITIES`：Kotana 自身负责 `app.launch/browser.open/desktop.gui/im.send`，dsh 负责 `code.dev/ops/general`，豆包负责 `doc.process/research/data`（`app/src/message/capability-routing.ts:72-111`）。
- 路由只选“声明了该能力、已安装、可真实调用、连接未失败”的 agent，找不到就明确拒绝，不回退 dsh（`capability-routing.ts:341-407`）。
- CLI `/agents` 会打印能力表（`capability-routing.ts:483+`；`app/src/cli/message-handler.ts:210-212`）。
- Agents 页展示每个 agent 的能力、状态、登录提示、安装/测试入口（`app/src/runtime/agents-service.ts:117-162`；`agents-view.tsx:24-110`）。
- 但用户在日常对话、工单详情、总览里看不到“这件事为什么交给他 / 为什么被拒 / Kotana 自己做什么”的稳定视图；能力表只在 `/agents` 和 Agents 页出现。
- 派活记录的计划里没有显式的 `capability` 字段；能力信息只在 `DispatchPreparation` 中存在，终端事件没有持久化（`app/src/message/dispatch-preparation.ts:14-37`；`dispatch-service.ts:471-483`）。

**根因：** 能力路由是“执行期内部判断”，没有变成“执行前可解释、执行后可追溯”的产品信息。

### 1.5 审批通道

**已确认的事实：**

- 桌面写操作由 `DesktopTaskService` 判断：`risk === "write"` 且 `allowWrites === false` 时直接拒绝；否则调用 `input.approve`，未提供审批器默认拒绝（`app/src/application/desktop-task-service.ts:288-325`）。
- CLI 在终端用 `[y/N]` 确认（`app/src/cli/main.ts:243-257`）。
- QQ 通过 `ChannelRouter.requestApproval` 发问题，下一条同一发送者的消息作为答复；有 120 秒超时，同一时刻只保留一个待确认（`app/src/application/channel-router.ts:13-22`、`43-48`、`69-73`、`181-237`）。
- 值班台的 `chat.send` 走 `createChannelMessageHandler(runtime)`，没有传入 `approveDesktopWrite`，所以 `allowWrites=false`，桌面写操作被直接拒绝（`app/src/cli/main.ts:57-66`；`app/src/cli/message-handler.ts:684-712`；`desktop-task-service.ts:158-162`）。
- 审批没有持久化：QQ 的 pending 只在 `ChannelRouter` 内存里；Runtime 重启即丢。
- 值班台接口白名单没有 `approval.*`，Tauri 壳白名单同样没有（`app/src/runtime/web-console-service.ts:17-36`；`web-console/src-tauri/src/lib.rs:37-65`）。
- 值班台 Web 进程对每个请求独立处理，不串行阻塞（`app/src/adapters/web-console/web-console-process.ts:320-322`），因此在 `chat.send` 等待审批时，另开 `approval.list/respond` 请求在协议上可行。

**根因：** 审批能力绑定在“渠道的交互方式”上，而不是一个独立的应用服务。CLI 有终端、QQ 有下一条消息、Web 没有通道，于是 Web 直接失去写能力。

### 1.6 首次使用

**已确认的事实：**

- 启动器在 `!configured` 时会自动打开值班台（`launcher/src/main.rs:70-76`）；`configured` 的判定是“fake Provider 或已保存 API Key”（`launcher/src/launcher_server.rs:128-152`）。
- 值班台在首次运行且未配置 Provider 时自动切到设置页（`web-console/web/src/app.tsx:33-50`）。
- 设置页负责 Provider/模型/BaseUrl/API Key、Runtime 启停、QQ 扫码、桌宠开关；保存后由启动器自动重启 Runtime 使配置生效，值班台重新拉起并回到未完成的引导（`web-console/web/src/components/settings-view.tsx`、`launcher/src/launcher_server.rs`）。
- 没有 onboarding 状态文件、步骤清单、跳过/恢复逻辑；搜索 `first-run/onboard/setup/welcome` 没有找到引导实现。
- 未安装 agent 不会阻止聊天；Agents 页是独立一级页面，需要用户自己发现（`web-console/web/src/components/rail.tsx:18-35`）。
- CLI 启动只打印“已启动，输入 /help”，没有首启引导（`app/src/cli/main.ts:156`）。

**根因：** “首次可用”被拆成多个设置页能力，缺少一条从“填 Provider”到“发出第一句”的连续路径。

### 1.7 桌宠定位

**已确认的事实：**

- 桌宠是 Kotana 启动期的关键依赖，启动失败会让整个 Kotana 退出（`app/src/runtime/pet-runtime.ts:32-37`、`80-104`）。
- `pet.autostart` 决定是否随 Kotana 启动，默认开启；旧的 `pet.enabled` 不再参与启动判断（`app/src/runtime/settings.ts:14-25`、`105-112`；`launcher/src/settings.rs:155-181`）。
- 设置中心把桌宠分成“本次运行”和“随 Kotana 启动”，文案解释了进程差异，但没有解释“桌宠与任务/会话/审批是什么关系”（`web-console/web/src/components/settings-view.tsx:605-665`）。
- 桌宠右键菜单当前只注册“打开/关闭值班台”，文案随运行状态切换（`app/src/runtime/pet-menu-client.ts:39-48`、`121-189`；`app/src/cli/main.ts:84-111`）。
- 桌宠没有和任务状态、待审批数量联动；它目前是“值班台开关入口”，不是任务状态入口。

**根因：** 产品没有把桌宠的定位写成一句话，界面自然只能解释“开关行为”，解释不了“它和任务的关系”。

---

## 2. 问题一：会话不统一

### 2.1 目标

**一个助手、多个入口、同一份会话与上下文。**

- 任一入口切换会话，其他入口下一条消息就进入同一会话。
- Web 可以看到并切换所有会话，而不是只能看 companion。
- 每条消息能看出从哪个入口来，但渠道不改变人格、记忆和上下文。
- 重启后仍回到上次的活动会话。

### 2.2 方案

采用**单一活动会话指针**，而不是“按渠道各建一套会话”。

**领域与端口**

- 新增 `app/src/ports/active-session-store.ts`：
  - `read(): Promise<string | null>`
  - `write(sessionId: string | null): Promise<void>`
- 新增 `app/src/adapters/persistence/file-active-session-store.ts`：
  - 文件 `<dataDir>/sessions/active.json`，结构 `{ schemaVersion: 1, activeSessionId, updatedAt }`。
  - 与 `FileSessionStore` 共用 `FileWriteQueue`，避免并发写坏。
- 不修改 `RuntimeState` 文件，避免影响 mode/task 快照的 schema 校验（`file-runtime-state-store.ts:12`、`110-136`）。

**应用层**

- 扩展 `app/src/application/session-service.ts`：
  - 注入 `activeSessionStore`。
  - `getActive(): Promise<Session>`：读取指针；不存在、已关闭或找不到时回退到 `getOrCreateCompanion()`，并把回退结果写回指针。
  - `activate(sessionId): Promise<Session>`：校验存在且 `status === "active"`，写指针。
  - `createAndActivate(input?): Promise<Session>`：创建普通会话并激活。
  - `closeAndFallback(sessionId): Promise<Session>`：关闭后回退 companion 并激活。
  - `activeSessionId(): Promise<string>`。
- 保留 `getOrCreateCompanion()` 作为“兜底会话”，不改变现有语义。

**入口层**

- `app/src/cli/message-handler.ts`：
  - `HandleMessageOptions` 增加 `origin?: "cli" | "qq" | "web"`。
  - `createChannelMessageHandler(runtime, origin)` 不再在闭包里保存 `sessionId`；每条消息先 `runtime.sessionService.getActive()`，处理完把返回的 sessionId `activate()`。
  - 新增共享命令 `/switch <id>`（或 `/use <id>`）：校验后激活并回复会话标题；`/sessions` 输出增加 `(当前)` 标记。
  - `/new` 改为 `createAndActivate`；`/close` 改为 `closeAndFallback`。
- `app/src/cli/main.ts`：
  - 启动时 `getActive()`，提示符使用活动会话。
  - 每轮循环开始时重新读取活动会话，保证其他入口切换后 CLI 跟随。
  - `--session <id>` 保留为显式覆盖：启动时 `activate(id)`，并在输出里说明“已切换全局活动会话”。
  - 调用 `handleMessage` 时传 `origin: "cli"`。
- QQ：`createChannelMessageHandler(runtime, "qq")`，不改变私聊模型。
- 值班台：`createChannelMessageHandler(runtime, "web")`；`chat.send` 前由共享处理器读取活动会话。

**渠道来源标注**

- `app/src/application/runtime-service.ts` 的 `RuntimeRunInput` 增加 `origin?: MessageOrigin`。
- 创建用户消息时写入 `metadata: { origin }`（`runtime-service.ts:224-232`、`367-375`）。
- 值班台消息气泡显示来源徽标（CLI / QQ / Web）；现有消息没有来源时显示“未知”，不阻断。
- 只记录来源，不把来源拼进系统提示，避免人格按渠道变化。

**值班台接口与 UI**

- `metadata.get` 返回值增加 `activeSessionId`（`app/src/runtime/web-console-service.ts:102-105`），前端首屏即可知道当前会话。
- 新增 `session.activate` 方法：payload `{ sessionId }`，返回更新后的活动会话。
- 两个白名单同步：
  - `app/src/runtime/web-console-service.ts:17-36`
  - `web-console/src-tauri/src/lib.rs:41-60`
- `web-console/web/src/components/chat-view.tsx`：
  - 会话选择器放在对话页顶部，展示标题、`kind`、最后更新时间、消息数。
  - 选择后调用 `session.activate`，再刷新会话列表。
  - 当前会话没有消息时，空态文案改为“这是你当前的活动会话，发第一条消息即可开始”。
- `web-console/web/src/lib/tauri-transport.ts` 增加 `activateSession(sessionId)`；`types.ts` 增加对应类型。
- `web-console/web/src/lib/store.ts` 保存 `activeSessionId`，`refreshAll` 时读取。

**兼容与迁移**

- 首次没有 `active.json`：读取 companion 并写入指针。
- 指针指向已关闭或不存在的会话：回退 companion。
- 旧会话文件没有 `kind`：按 `isCompanionSession` 的 ID 规则识别，不迁移文件。

### 2.3 依赖

- 依赖现有 `SessionService`、`FileSessionStore`、`FileWriteQueue`。
- 不依赖问题 2/3；但和问题 3 的 Web 刷新、问题 2 的“会话不存在”错误码有交集。
- Web 切换会话需要 Tauri 白名单同步，属于跨端契约改动。

### 2.4 风险

- **多入口同时切换**：最后写入者获胜，可能让另一个入口“被切走”。缓解：切换后在响应里明确提示“已切换全局活动会话”；UI 显示来源与当前会话；不追求实时广播。
- **CLI `--session` 语义变化**：原来只影响当前 CLI，改后会影响全局。缓解：保留显式参数但在启动提示里说明；如担心误伤，可加 `--session-local` 作为不切换全局的逃生口。
- **QQ 单私聊场景**：目前只有一个私聊用户，活动会话全局化风险低；未来多用户需要改为“按用户的活动会话”，本次不提前设计。
- **历史消息来源缺失**：旧消息没有 `origin`，前端需要兼容空值。

### 2.5 验收标准

1. CLI 执行 `/new` 后，Web 刷新看到新会话且当前会话切到新会话；QQ 下一条消息写入同一会话。
2. Web 选择另一条会话后，CLI 下一轮提示符和消息写入该会话。
3. 三个入口发送的消息都带来源标记，但系统提示、记忆注入和人格不因渠道变化。
4. 重启 Kotana 后，三个入口默认回到上次活动会话。
5. 活动会话被关闭或文件损坏时，自动回退 companion，并给出可读提示。
6. `session.activate` 只接受存在且 active 的会话，关闭会话返回可读错误。

### 2.6 工作量估计

**4–6 人日**（含端口/适配器、SessionService、三入口接线、Web 选择器、测试）。

---

## 3. 问题二：失败没有下一步

### 3.1 目标

**所有失败都返回同一个可操作错误对象：稳定错误码、人话解释、下一步动作、直达入口。**

- 豆包未登录：直接去 Agents 页豆包卡片，给登录命令。
- 软件不在名单：直接去 Software 页，或明确列出替代方案。
- 没有执行者：说明缺的能力、谁已声明但不可用、去 Agents 页。
- Provider 无 Key：直接去设置页 Provider 分区。
- 超时：显示已运行时间、可重试。
- CLI / QQ / Web 使用同一套错误码；Web 有按钮，CLI / QQ 有等价命令。

### 3.2 方案

**统一错误模型**

新增 `app/src/domain/actionable-error.ts`（纯类型，不依赖 UI）：

```ts
export type KotanaErrorCode =
  | "PROVIDER_NOT_CONFIGURED"
  | "PROVIDER_AUTH_FAILED"
  | "AGENT_NOT_INSTALLED"
  | "AGENT_NEEDS_LOGIN"
  | "AGENT_NOT_INVOKABLE"
  | "NO_CAPABLE_EXECUTOR"
  | "SOFTWARE_NOT_CALLABLE"
  | "DESKTOP_EXECUTOR_UNAVAILABLE"
  | "DESKTOP_WRITE_NOT_ALLOWED"
  | "EXECUTION_TIMEOUT"
  | "EXECUTION_FAILED"
  | "RUNTIME_NOT_RUNNING"
  | "QQ_NOT_BOUND"
  | "SESSION_NOT_FOUND";

export type ErrorAction =
  | { kind: "open-view"; view: "settings" | "agents" | "software" | "orders" | "chat" | "collector"; agentId?: string; orderId?: string }
  | { kind: "retry-dispatch"; dispatchId: string }
  | { kind: "cancel-dispatch"; dispatchId: string }
  | { kind: "copy-command"; command: string }
  | { kind: "open-url"; url: string };

export interface ActionableError {
  readonly code: KotanaErrorCode;
  readonly title: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly actions: readonly ErrorAction[];
  readonly detail?: string;
}
```

新增 `app/src/application/error-catalog.ts`：

- `toActionableError(error, context): ActionableError`：把 `DispatchRefusalError`、Provider 配置错误、Agent 未安装/未登录、超时、HTTP 错误等映射成稳定 code。
- `formatActionableError(error): string`：CLI / QQ 的纯文本渲染，包含标题、原因、编号步骤、可复制命令。
- 错误码到动作的映射集中在这里，避免每种错误各写一份 UI 文案。

**派活记录持久化错误**

- `app/src/ports/dispatch-record-store.ts` 的 `DispatchRecordEvent` 与 `DispatchRecord` 增加可选 `error?: ActionableError`，保持 `schemaVersion: 1` 兼容；旧记录没有该字段时按 `message` 回退展示。
- `app/src/application/dispatch-service.ts`：
  - `DispatchRunOutcome` 增加 `error?: ActionableError`，替换现在只给字符串的用法。
  - 所有 `catch` 与拒绝分支走 `toActionableError`：
    - `301-328` 软件拒绝 -> `SOFTWARE_NOT_CALLABLE`，动作打开 Software 页 + 复制 `/tools`。
    - `438-450` 能力拒绝 -> `NO_CAPABLE_EXECUTOR`，动作打开 Agents 页并带上能力说明。
    - `377-380` 桌面执行器未配置 -> `DESKTOP_EXECUTOR_UNAVAILABLE`。
    - 终态 `timed-out` -> `EXECUTION_TIMEOUT`，附带耗时与重试动作。
  - 记录里同时保留 `message` 字段，供旧前端和老日志阅读。
- `app/src/application/steward-service.ts:137-150` 的“未注册 agent”也生成 `AGENT_NOT_INSTALLED` / `AGENT_NOT_INVOKABLE`。

**对话错误不再被吞成纯文本**

当前 `handleMessage` 在 `catch` 里把错误写成文本并返回（`app/src/cli/message-handler.ts:75-89`），Web 拿不到结构。改法：

- `HandleMessageOptions` 增加 `onError?: (error: ActionableError) => void`。
- `handleMessage` 捕获后先 `toActionableError`，再 `onError?.(error)`，最后照旧写文本给 CLI/QQ。
- `createChannelMessageHandler` 增加 `takeLastError()`，与现有 `takeLastDispatch()` 同构。
- `chat.send` 返回值增加 `error?: ActionableError`（`app/src/runtime/web-console-service.ts:50-60`、`86-101`）。
- 前端 `ChatSendResult` 增加 `error?: ActionableError`（`web-console/web/src/lib/types.ts:314-318`）。

**Web 错误卡片与直达入口**

- 新增 `web-console/web/src/lib/actions.ts`：
  - `runErrorAction(action, ctx)`：把 `open-view` 映射到 `app.tsx` 的 `setView` + `selectedId`；`retry-dispatch` / `cancel-dispatch` 调用新接口；`copy-command` 用剪贴板；`open-url` 用系统打开。
- 新增 `web-console/web/src/components/actionable-error-card.tsx`：标题、错误码（小字）、解释、动作按钮。
- `chat-view.tsx`：
  - 发送返回 `error` 时渲染错误卡片，而不是只写“发送失败”。
  - 系统事件里的错误保留原文，同时附“去修复”按钮。
- `orders-view.tsx`：
  - 详情侧栏优先展示 `record.error`，动作按钮根据 `actions` 渲染。
- `agents-view.tsx`：
  - 豆包未登录时，卡片直接显示“复制登录命令”和“打开安装文档”；已有安装/测试/指定路径继续保持。
- `app.tsx`：
  - 把 `setView` 包装成 `openView(view, params?)`，支持带 `selectedId/agentId`；不引入 URL 路由，保持 Tauri 内部状态即可。
  - 新增 `viewRequest` 状态供子组件请求跳转，避免层层传 callback。

**CLI / QQ 渲染**

- `app/src/cli/format.ts` 增加 `formatActionableError`：
  - 例：`缺少 API Key` -> 下面给“1. 打开值班台设置 2. 填 Provider/Key 3. 保存并重启 Runtime”。
  - 命令类动作输出可复制的命令，例如 `doubao login`、`/agents`、`/tools`。
- QQ 不需要额外改：它复用 `handleMessage` 的文本输出；长文本已有 1200 字切段（`channel-router.ts:56`、`150-158`）。

**错误码清单与触发点**

| 错误码 | 触发点 | Web 动作 |
| --- | --- | --- |
| `PROVIDER_NOT_CONFIGURED` | Provider 缺 API Key | 打开 Settings，聚焦 Provider |
| `PROVIDER_AUTH_FAILED` | 401/403/凭据错误 | 打开 Settings，提示重新填 Key |
| `AGENT_NOT_INSTALLED` | 能力路由找不到已安装候选 | 打开 Agents，定位该 agent |
| `AGENT_NEEDS_LOGIN` | Agents 状态 `needs_login` | 打开 Agents，复制登录命令 |
| `AGENT_NOT_INVOKABLE` | 已安装但不可真实调用 | 打开 Agents，提示测试 |
| `NO_CAPABLE_EXECUTOR` | 能力路由拒绝 | 打开 Agents + 能力说明 |
| `SOFTWARE_NOT_CALLABLE` | 具名软件不在清单 | 打开 Software，展示替代方案 |
| `DESKTOP_EXECUTOR_UNAVAILABLE` | agent-desktop 未配置 | 打开 Agents 内置项 |
| `DESKTOP_WRITE_NOT_ALLOWED` | 渠道无审批能力 | 触发审批（问题五后） |
| `EXECUTION_TIMEOUT` | 下游超时 | 显示耗时 + 重试 |
| `SESSION_NOT_FOUND` | 会话被删/关闭 | 回到 companion |

### 3.3 依赖

- 依赖 `DispatchRecord` 增加可选 `error` 字段；问题三也会改同一数据结构，建议先定 schema。
- 依赖问题一的 `session.activate`/活动会话错误码（`SESSION_NOT_FOUND`）。
- Web 动作依赖问题三的 `dispatch.retry/cancel` 接口；在问题三完成前，`retry-dispatch` 动作可以先只显示不可点或隐藏。
- 审批相关错误码依赖问题五；第一阶段先预留 code，不实现审批动作。

### 3.4 风险

- **错误码膨胀**：先保持 13 个左右的核心 code，细分原因放 `detail`，不要为每个文案建 code。
- **兼容旧记录**：`error` 必须可选；旧 `message` 继续展示。
- **敏感信息**：错误 detail 不能包含 API Key、完整命令输出、桌面截图；统一走脱敏与长度截断。
- **Web 动作权限**：`open-view` 只是前端导航；`retry/cancel` 是写操作，必须走白名单和二次确认（重试失败任务是否需要确认可配置，默认直接重试）。
- **CLI/QQ 文案过长**：错误卡片文本要控制长度，长诊断放日志，聊天里给结论和下一步。

### 3.5 验收标准

1. 豆包未登录时，CLI / QQ / Web 都返回 `AGENT_NEEDS_LOGIN`；Web 卡片有“打开 Agents”和“复制登录命令”，CLI / QQ 有等价文字。
2. 软件不在可调用名单时返回 `SOFTWARE_NOT_CALLABLE`，不会派给任何 agent；Web 能直达 Software 页。
3. 没有执行者具备能力时返回 `NO_CAPABLE_EXECUTOR`，文案包含缺失能力和不可用执行者名单；Web 能直达 Agents 页。
4. Provider 缺 Key 时返回 `PROVIDER_NOT_CONFIGURED`，Web 直达设置页 Provider 分区。
5. 超时返回 `EXECUTION_TIMEOUT`，显示实际耗时和重试按钮。
6. 所有新失败记录都含 `error.code` 与至少一个动作；旧记录仍能正常展示。
7. 同一错误在三个入口的 code 一致，文案允许渠道差异。

### 3.6 工作量估计

**6–9 人日**（含错误模型、错误目录、派活记录改造、三入口渲染、Web 卡片、测试）。

---

## 4. 问题三：任务过程不可见、不可控

### 4.1 目标

- 工单详情能看到中间步骤、耗时、产物，而不是只有最终状态。
- 运行中的任务在 Web 上自动更新，不必手动刷新。
- Web 能取消运行中的任务，能重试失败/超时/取消的任务。
- Web 关闭不影响任务继续执行。

### 4.2 方案

**步骤事件落盘**

新增步骤事件，不污染生命周期状态机：

- `app/src/ports/dispatch-record-store.ts`：
  - 新增 `DispatchStepKind = "status" | "thinking" | "tool_call" | "tool_result" | "text" | "final"`。
  - 新增 `DispatchStepEvent { schemaVersion: 1; dispatchId; at; kind; title; detail?; toolName?; toolCallId?; durationMs? }`。
  - `DispatchRecord` 增加 `steps?: readonly DispatchStepEvent[]`、`durationMs?: number`、`artifacts?: readonly DispatchArtifact[]`。
  - 端口增加 `appendStep(event)`、`getSteps(dispatchId)`、`listSteps(dispatchIds)`。
- `app/src/adapters/persistence/file-dispatch-record-store.ts`：
  - 新文件 `<dataDir>/steward/dispatch-steps.jsonl`。
  - `get(id)` 同时读事件与步骤；`list()` 默认不读步骤，避免列表变重。
  - 步骤写入复用 `FileWriteQueue`。
  - 限制：每单最多 200 条步骤；单条 detail 截断到 500 字；`thinking` 可只保留摘要。
- `app/src/application/dispatch-service.ts`：
  - `executeAgentJob` 内部包一层 `recordStep`：把 `hooks.onEvent` 的 `AgentEvent` 转成 `DispatchStepEvent` 后落盘，再继续调用外部 `hooks.onEvent`。
  - 在 `dispatched` 事件里写入 `capability`、`capabilityLabel`、`agentName`，让执行者选择可追溯（与问题四共用）。
  - 终态写入 `durationMs`（来自 `StewardReport.durationMs` 或 `AgentResult.durationMs`）。
  - 桌面任务与直接动作也写入简化步骤（开始、执行、结束），保证所有工单时间线一致。
- 脱敏：复用 `app/src/adapters/desktop/desktop-result.ts` 的 `redactSensitiveText`，或抽到 `app/src/application/step-sanitizer.ts`；不写入截图、剪贴板、完整 stderr。

**产物**

- `app/src/application/steward-service.ts:254-260` 的回传格式增加一行：
  - `产物：<绝对路径或相对 cwd 的路径>`（可多行）。
- `dispatch-service` 解析 `report.text` / `conclusion` 中的 `产物：` 行，写入 `artifacts`：
  - `{ label: 文件名, path: string, kind: "file" | "directory" }`。
- 第一版只展示路径和“复制路径”，不自动打开文件，避免把“打开本机文件”变成新的写操作面；后续可由启动器提供“在资源管理器中显示”。
- 如果 agent 没有回传产物，产物区显示“未回传产物”，不猜测。

**控制接口**

在 `app/src/runtime/web-console-service.ts` 增加：

- `dispatch.get`：payload `{ id }`，返回带 `steps/artifacts` 的记录；不存在时返回 `null`。
- `dispatch.cancel`：调用 `runtime.dispatchService.cancel(id)`；返回 `{ canceled, reason? }`。
- `dispatch.retry`：调用新的 `DispatchService.retry(id)`；返回新记录 `{ id }` 或错误。
- `dispatch.list` 保持现状，供列表和轮询使用。

`DispatchService` 新增：

- `retry(id)`：
  - 读取原记录；只允许 `failed/timed-out/cancelled`。
  - 用原 `text` 调用 `start(text)`；新记录第一条事件带 `retryOf: id`。
  - 不复用原 id，保留审计链。
- 取消语义保持现有 `cancel`：进程内 `abort()`；不在进程内则追加 `cancelled`。

同步白名单：

- `app/src/runtime/web-console-service.ts:17-36`
- `web-console/src-tauri/src/lib.rs:41-60`

**Web 展示**

- `web-console/web/src/lib/types.ts`：
  - 增加 `DispatchStepEvent`、`DispatchArtifact`、`DispatchRecord.events/steps/error/artifacts/durationMs`。
- `web-console/web/src/lib/orders.ts`：
  - **不再过滤带 `stewardTaskId` 的派活记录**。改为按 `stewardTaskId` 把 `DispatchRecord` 与 `StewardRecord` 合并成一条 `DeskOrder`：派活记录提供时间线与状态，验收报告提供 `reportText/speech`。
  - `DeskOrder` 增加 `dispatchId`、`steps`、`artifacts`、`error`、`retryOf`、`startedAt/finishedAt`。
  - 耗时优先用 `durationMs`，否则用首尾事件时间差。
- `web-console/web/src/components/orders-view.tsx`：
  - 详情侧栏增加“时间线 / 产物 / 原始输出”三个区块。
  - 时间线按 `at` 正序，工具调用显示工具名和摘要，失败步骤红色。
  - 运行中显示实时耗时（前端每秒更新）；终态显示总耗时。
  - 底部按钮：
    - `running/submitted/planned/dispatched`：取消。
    - `failed/timed-out/cancelled`：重试。
    - `completed`：无控制按钮。
  - 取消/重试前二次确认，显示将执行的操作。
- `web-console/web/src/components/chat-view.tsx`：
  - 派活卡片对活动任务显示“取消”，对失败任务显示“重试”。
  - 点击“在工单中查看”继续复用现有跳转。
- 轮询：
  - `web-console/web/src/lib/store.ts` 增加 `refreshDispatches()`。
  - `app.tsx` 在存在非终态工单时每 1 秒调用；全部终态后停止。
  - 只轮询 `dispatch.list(40)`，不刷新日志/记忆等大块数据。

**执行与 Web 生命周期解耦**

- 现状已经是 Runtime 进程执行、Web 只是观察者；保持这一点。
- 明确验收：关闭 Web 后，派活继续，重新打开能看到中间步骤和终态。
- 取消只通过 `dispatch.cancel`，不依赖 Web 窗口存活。

### 4.3 依赖

- 依赖问题二先定 `ActionableError` 与 `DispatchRecord.error` 字段，避免二次改 schema。
- 依赖问题一的 `session.activate` 不直接相关，但 Web 刷新/活动会话展示可共用 store 改造。
- `dispatch.retry` 依赖问题二的错误动作模型（重试按钮与错误卡片共用）。
- 审批类任务的取消/重试在问题五完成后才能完整验证。

### 4.4 风险

- **事件量**：agent 可能产生大量 thinking/tool 事件。必须限流、截断、按单封顶；默认只持久化 `status/tool_call/tool_result/final`，`thinking` 可配置为摘要。
- **敏感信息**：工具参数和输出可能含路径、密钥、个人信息。统一脱敏，不落截图/剪贴板。
- **磁盘增长**：`dispatch-steps.jsonl` 需要按大小滚动或按天分文件；第一版至少提供单文件上限与清理策略。
- **重试副作用**：失败任务可能已经产生部分副作用（写文件、发消息）。重试前明确提示“可能重复执行”，默认不自动重试有外部副作用的桌面/发消息任务，或要求二次确认。
- **取消不彻底**：非 dsh CLI 通过 `raceWithAbort` 只能尽快返回，底层进程可能仍在运行；UI 要显示“已请求取消”，不能承诺进程立即消失。
- **Web 写权限扩大**：从“只读 + 聊天”扩大到“取消/重试”，需要在产品文案和权限白名单上明确这是本机控制面操作，不暴露到网络。

### 4.5 验收标准

1. 每个非终态工单在 Web 详情里能看到至少 `submitted/planned/dispatched/running` 时间线；agent 工单还能看到工具调用和最终回传。
2. 运行中工单的耗时每秒更新；结束后显示总耗时，且与 `StewardReport.durationMs` 或事件时间差一致。
3. 点击取消后 2 秒内状态变为 `cancelled`（或显示“已请求取消”并在进程结束后变终态）；Web 不再显示“运行中”。
4. 失败/超时/取消任务可以重试；重试生成新 id，旧记录保留，新记录显示 `retryOf`。
5. 产物区展示 agent 回传的 `产物：` 路径；没有产物时明确显示“未回传产物”。
6. 关闭 Web 后任务继续，重新打开能看到完整时间线和终态。
7. 旧派活记录（没有 steps/error）仍能展示，不报错。

### 4.6 工作量估计

**8–12 人日**（含步骤端口/存储、派活埋点、控制接口、白名单、工单聚合、时间线 UI、轮询、测试）。

---

## 5. 问题四：能力边界不透明

### 5.1 目标

用户能随时回答三个问题：

1. 这件事 Kotana 自己做什么？
2. 哪些事会派给 dsh / 豆包 / 其他 agent？
3. 哪些事会被拒绝，为什么？

### 5.2 方案

**能力视图接口**

新增 `capabilities.get`（只读）：

- 返回：
  - `self`：Kotana 自身能力（`app.launch/browser.open/desktop.gui/im.send`）与说明。
  - `executors`：每个执行者的 id/name/kind/声明能力/当前状态（`available/invokable/needs_login/missing`）/岗位。
  - `rules`：路由规则短句（代码优先 dsh、文档优先豆包、桌面由 Kotana、无执行者明确拒绝）。
  - `refusals`：最近拒绝记录摘要（可选，来自派活记录）。
- 复用 `EXECUTOR_CAPABILITIES`、`AgentScanner`、`AgentRoleStore`；不新写探测逻辑。
- 文件：
  - 新增 `app/src/application/capabilities-service.ts`（或直接在 `web-console-service.ts` 内聚合，但建议独立服务便于测试）。
  - `app/src/runtime/create-runtime.ts` 装配。
  - `app/src/runtime/web-console-service.ts` 加 `capabilities.get`。
  - Tauri 白名单同步。

**派活前可解释**

- `DispatchService` 在 `dispatched` 事件写入：
  - `capability`、`capabilityLabel`、`agentName`、`selectionReason`。
- 拒绝时 `ActionableError.detail` 带上：
  - 需要的能力；
  - 声明了该能力的执行者；
  - 每个执行者当前状态（未安装/未登录/不可调用）；
  - “不会退回 dsh 硬试”的说明。
- CLI / QQ 已经会输出“已选择 xxx（能力）”，保持；Web 工单卡片增加“为什么是他”一行。

**Web 展示**

- `agents-view.tsx` 顶部增加“能力分工”面板：
  - 三列：Kotana 自己做、交给 agent、会被拒绝。
  - 每个 agent 卡片显示声明能力与当前可用状态。
  - 未登录的 agent 显示登录命令入口。
- `overview-view.tsx` 增加一张“能力边界”小卡，点击跳到 Agents。
- 不在聊天里堆完整能力表；聊天只在拒绝时给结论 + “查看能力分工”按钮。

### 5.3 依赖

- 依赖问题二的 `ActionableError`（拒绝原因结构化）。
- 依赖问题三的 `dispatched` 事件（执行者/能力字段）。
- 不依赖问题五/六/七。

### 5.4 风险

- **能力表与真实实现漂移**：能力声明集中在 `capability-routing.ts`，但实际调用能力在 executor；需要测试保证“声明了但不可调用”会被状态过滤。
- **文案过度承诺**：能力表要显示“当前不可用”，不能只写“支持”。
- **信息过载**：默认只展示当前可用执行者与关键规则，完整表折叠。

### 5.5 验收标准

1. `capabilities.get` 返回的每个执行者能力与 `EXECUTOR_CAPABILITIES` 一致，状态与 `AgentsService` 一致。
2. Web Agents 页有“能力分工”面板，能看到 Kotana 自身、dsh、豆包、Claude、Antigravity 的能力与状态。
3. 派活成功时工单显示执行者、能力和选择原因；拒绝时显示缺失能力、候选状态和替代动作。
4. CLI `/agents` 与 Web 能力面板的信息不矛盾。
5. 未安装/未登录的 agent 在能力面板中明确标注，不会被描述成可用。

### 5.6 工作量估计

**3–4 人日**（含服务/接口、白名单、Agents 面板、工单展示、测试）。

---

## 6. 问题五：审批没有统一入口

### 6.1 目标

- 桌面写操作在 CLI、QQ、Web 都能审批，能力一致。
- Web 有统一的“待审批”收件箱，能看到来自任意渠道的待审批请求。
- 审批有超时、拒绝、审计记录，不因某个入口关闭而永久挂起。
- Web 不再“直接不执行”。

### 6.2 方案

**统一审批服务**

新增 `app/src/application/approval-service.ts`：

```ts
export interface ApprovalRequest {
  readonly id: string;
  readonly origin: "cli" | "qq" | "web";
  readonly title: string;
  readonly detail: string;
  readonly toolName?: string;
  readonly argsPreview?: string;
  readonly risk: "write";
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly status: "pending" | "approved" | "rejected" | "expired";
}
```

- `request(input, notify): Promise<boolean>`：
  - 生成 pending 记录，写入审计 JSONL `<dataDir>/approvals/approvals.jsonl`。
  - 调用 `notify(question)` 让渠道发提示。
  - 返回 Promise，等待 `respond` 或超时。
- `respond(id, approved, responder): boolean`：只允许 pending；写入结果事件并 resolve。
- `list(): ApprovalRequest[]`：只返回 pending，供 Web 收件箱。
- `expireAll()`：Runtime 启动时把上次遗留的 pending 标记 `expired`（进程内 Promise 无法恢复，避免假装还能批）。
- 超时默认 120 秒，与现有 QQ 行为一致（`channel-router.ts:43-44`）。
- 同一时刻允许多个 pending，但 UI 按时间排序；同一会话的桌面任务天然串行，不会同时产生多个。

**接入桌面写操作**

- `DesktopTaskService` 保持现有 `approve` 回调签名，不直接依赖 ApprovalService。
- 在各入口创建 `approve` 回调时统一走 ApprovalService：
  - CLI：`approvalService.request({origin:"cli"}, q => readline.question(q))`，终端答复后 `respond`。
  - QQ：`ChannelRouter` 保留“下一条消息答复”的解析，但把 pending 登记到 ApprovalService；`consumeApproval` 命中后调用 `approvalService.respond`。
  - Web：`handleMessage` 传入 `approveDesktopWrite`，内部调用 `approvalService.request({origin:"web"}, q => 发送到 Web 的待审批列表)`；`chat.send` 保持挂起，直到 Web 调 `approval.respond`。
- 关键点：`WebConsoleProcess` 每个请求独立处理（`web-console-process.ts:320-322`），所以 `chat.send` 挂起时，`approval.list/respond` 仍然能被处理。这是 Web 审批可行的前提，需要在实现中加并发测试。

**Web 审批收件箱**

- 新增接口：
  - `approval.list`：返回所有 pending。
  - `approval.respond`：payload `{ id, approved }`。
- 两个白名单同步：
  - `app/src/runtime/web-console-service.ts`
  - `web-console/src-tauri/src/lib.rs`
- 前端：
  - `web-console/web/src/lib/launcher-transport.ts` 或新 `runtime` 方法增加 `listApprovals/respondApproval`。
  - `chat-view.tsx` 在发送期间每 1 秒轮询 `approval.list`；有 pending 时显示审批卡，按钮“批准/拒绝”。
  - 新增一个全局“待审批”入口（顶栏或 Rail 徽标），显示 pending 数量；点击进入审批收件箱视图或聚焦聊天中的审批卡。
  - 审批卡显示来源（CLI/QQ/Web）、工具名、参数脱敏预览、超时倒计时。
- QQ/CLI 仍可按原方式答复；Web 也能批准 QQ 来源的请求。两条路径都调用同一个 `respond`，先到先得，后到返回“已处理”。

**审计与安全**

- 审计只记录审批元数据与结果，不记录完整参数中的敏感值；参数预览走脱敏。
- Runtime 退出时 `expireAll()`，所有等待 Promise resolve false，避免挂起。
- 审批只允许本机 WebView 通过 Tauri 白名单访问；不开放网络端口。
- 写操作仍然逐次确认，不提供“本次全部允许”。

### 6.3 依赖

- 依赖问题二的 `DESKTOP_WRITE_NOT_ALLOWED` 错误码与动作模型（Web 需要知道“缺审批能力”时该展示什么）。
- 依赖问题三的 Web 轮询机制（审批卡与任务时间线可以共用轮询节奏）。
- 依赖现有 `ChannelRouter` 的 QQ 答复解析，改造时保持行为兼容。

### 6.4 风险

- **并发与竞态**：同一审批被 QQ 和 Web 同时批准。`respond` 必须是原子状态迁移，先到先得，后到返回已处理。
- **Web 挂起体验**：`chat.send` 长时间 pending，前端要显示“等待审批”而不是无响应；超时后要恢复输入框。
- **权限扩大**：Web 从只读变成可批准写操作，属于产品权限变化，需要明确提示与审计。
- **跨渠道混淆**：用户在 QQ 看到审批，却在 Web 批准；需要显示来源和“已在其他入口处理”的状态。
- **持久化边界**：不要承诺重启后继续等待；启动时统一过期，避免“幽灵审批”。

### 6.5 验收标准

1. Web 发起桌面写操作时出现审批卡；批准后动作执行，拒绝后返回“用户拒绝”，不执行。
2. QQ 发起桌面写操作仍可用下一条消息答复；该 pending 同时出现在 Web 审批收件箱，可在 Web 批准。
3. CLI 终端确认行为不变。
4. 审批 120 秒超时自动拒绝，三个入口都收到可读结果。
5. Runtime 重启后旧的 pending 标记 expired，不会继续等待。
6. 同一审批被两个入口同时处理时，只有一个成功，另一个得到“已处理”。
7. 审计 JSONL 能查到请求、批准/拒绝、处理入口和时间。

### 6.6 工作量估计

**6–8 人日**（含审批服务、审计、三入口接入、Web 收件箱/轮询、并发测试）。

---

## 7. 问题六：首次使用没有引导

### 7.1 目标

从“全新安装”到“发出第一句并看到结果”是一条连续路径：

1. 配置 Provider 与 API Key。
2. 保存并重启 Runtime。
3. 可选：安装/登录一个 agent，知道它能做什么。
4. 可选：绑定 QQ。
5. 试第一句，成功或得到可操作错误。

### 7.2 方案

**Onboarding 状态**

新增 `app/src/application/onboarding-service.ts`：

- 状态文件 `<dataDir>/onboarding.json`：
  ```json
  {
    "schemaVersion": 1,
    "steps": {
      "provider": "done",
      "agent": "skipped",
      "qq": "pending",
      "firstChat": "pending"
    },
    "dismissed": false,
    "updatedAt": "..."
  }
  ```
- `getStatus()` 不只看文件，还实时校正：
  - `provider`：`launcher.status().configured` 或 Runtime Provider 配置有 Key。
  - `agent`：至少一个非内置 agent 为 `available` 或用户主动跳过。
  - `qq`：`qq_bound`。
  - `firstChat`：会话中有至少一条用户消息，且收到过成功回复。
- `markStep`, `skipAll`, `reset`。
- 该状态只用于引导，不参与任务执行。

**入口**

- 启动器：保持 `!configured` 自动打开值班台（`launcher/src/main.rs:73-76`）。
- 值班台 `app.tsx`：
  - 未完成引导且未 dismissed 时，首屏显示 `OnboardingView`，而不是直接落设置页。
  - 提供“稍后再说”；设置页保留“重新打开引导”入口。
- 新增 `web-console/web/src/components/onboarding-view.tsx`：
  - 步骤条：Provider → Agent（可选）→ QQ（可选）→ 第一句。
  - Provider 步骤复用 `settings-view.tsx` 的表单逻辑；保存后由启动器自动重启 Runtime，值班台重新拉起后回到未完成的引导。
  - Agent 步骤展示“装 dsh 能做代码、装豆包能做文档”，按钮跳 Agents 页；允许跳过。
  - QQ 步骤复用二维码绑定；允许跳过。
  - 第一句步骤：输入框 + 示例任务（“帮我看下今天有什么安排”“把这个文件整理成摘要”），调用 `chat.send`；成功显示回复，失败显示 `ActionableErrorCard`。
- CLI：
  - 无 API Key 时启动打印一行：“未配置 Provider，聊天会失败；在值班台设置中心配置，或设置 KOTANA_API_KEY。”
  - 不强行进入交互式向导，避免破坏脚本化使用。

**连接测试**

- 第一版不做额外 `provider.test` 接口，直接把“第一句”作为真实测试；成本可控，且覆盖完整链路。
- 如果产品要求“保存后立即验证”，再增加 `provider.test`，用最小 `max_tokens` 请求；作为可选增强，不列入第一阶段。

### 7.3 依赖

- 依赖问题一的“活动会话”与第一句写入。
- 依赖问题二的 `ActionableErrorCard`，否则第一步失败仍然只有文字。
- 依赖问题四的 Agents 能力说明，用于“装哪个 agent”的引导文案。
- 依赖启动器已有的打开值班台、重启 Runtime、QQ 绑定能力。

### 7.4 风险

- **引导阻塞老用户**：用 `dismissed` 和“已配置则跳过”双重判断，已配置用户不看到向导。
- **Provider 保存不热重载**：保存后由启动器自动重启 Runtime，避免用户停在“已保存但没生效”的半程状态；值班台重新拉起后继续未完成的引导。
- **无头/CLI 用户**：不能强制 Web 引导；CLI 只给一行提示。
- **Agent 安装耗时**：安装是可选步骤，不能阻塞第一句；默认跳过也能聊天。
- **状态误判**：`configured` 在启动器侧需要 API Key；Web 侧可能通过环境变量提供 Key，判定要以 Runtime 实际配置为准，避免“显示未配置但实际可用”。

### 7.5 验收标准

1. 全新 `dataDir` 启动，自动打开值班台并显示引导；已配置用户不显示。
2. 完成 Provider 保存 + 重启后，第一句能成功；失败时显示可操作错误。
3. Agent、QQ 步骤可跳过；跳过不影响第一句。
4. 关闭引导后可从设置页重新打开；重启后保留完成状态。
5. CLI 无 Key 时给出一行可操作提示，不进入交互式向导。
6. 引导不修改 `config.json` 之外的业务数据，不自动安装 agent。

### 7.6 工作量估计

**4–6 人日**（含状态服务、向导 UI、步骤复用、CLI 提示、测试）。

---

## 8. 问题七：桌宠定位模糊

### 8.1 目标

把桌宠定位说清楚，并让它和任务产生可见关系：

> 桌宠是 Kotana 的桌面入口和状态灯，不是另一个助手，也不持有会话。关闭桌宠只关闭这个入口，不停止任务、QQ 和值班台。

### 8.2 方案

**文案与状态**

- `settings-view.tsx` 的 `PetCard`（`605-665`）改为三段：
  1. 定位：桌宠是桌面快捷入口/状态灯，不持有会话。
  2. 本次运行：关闭只影响当前进程，任务和 QQ 继续。
  3. 随 Kotana 启动：决定下次是否自动拉起。
- 显示真实状态：`运行中/已停止` + `随 Kotana 启动：开/关`，数据来自 `LauncherStatus.runtime.petRunning` 与 `settings.petEnabled`（`launcher-transport.ts:13-31`、`103-112`）。
- 当 Runtime 未运行导致无法操作“本次运行”时，保留现有禁用与提示（`settings-view.tsx:639-640`）。

**桌宠菜单**

`PetMenuClient` 已支持多个 labels（`pet-menu-client.ts:76-92`），当前只注册一个。扩展为：

- `打开值班台` / `关闭值班台`（保留）。
- `进行中的任务（N）`：点击打开值班台并切到工单页的活动筛选。
- `待审批（N）`：点击打开值班台审批收件箱。

实现要点：

- `app/src/cli/main.ts` 的 `syncWebMenu()` 改为 `syncPetMenu()`，从 `dispatchService.list()` 统计非终态数量，从 `ApprovalService.list()` 统计 pending 数量。
- 点击处理从“只处理值班台开关”改为按 label 路由：
  - 打开/关闭值班台：现有 `handleWebMenuClick`。
  - 进行中任务：启动值班台后通过控制接口/启动参数把 `view=orders&filter=active` 传给 Web（或写入一个一次性 `web-menu-request.json`，由 Web 读取）。
  - 待审批：同理打开审批收件箱。
- 更新频率：任务/审批状态变化时更新菜单；避免每秒重注册，按 2–5 秒或事件驱动节流。
- 如果桌宠版本不支持多菜单项，降级为只显示“打开值班台”，并在设置页说明。

**与任务的关系**

- 不在桌宠上做复杂任务列表；桌宠只做“入口 + 数量提醒”。
- 审批仍在 Web/QQ/CLI 完成；桌宠只负责把用户带到审批收件箱。
- 任务完成/失败是否弹桌宠通知，第一版不做；避免和系统通知、QQ 提醒重复。可在后续用“桌宠气泡”单独评估。

### 8.3 依赖

- 依赖问题三的活动任务统计与 Web 工单筛选。
- 依赖问题五的审批收件箱与 pending 列表。
- 依赖桌宠菜单 API 的多 label 能力；当前客户端支持数组，但需要实际验证桌宠版本。

### 8.4 风险

- **桌宠 API 兼容性**：不同版本可能只支持单菜单项；需要检测/降级。
- **菜单频繁重注册**：数量变化会导致注册请求；节流并在失败时退避。
- **产品预期**：用户可能期待桌宠直接处理任务；文案必须明确它只是入口。
- **通知重复**：QQ 已是主通道，桌宠再加通知会造成打扰；第一版不做通知。

### 8.5 验收标准

1. 设置页明确写出“桌宠不持有会话；关闭只影响当前进程，任务/QQ/值班台继续”。
2. 设置页显示桌宠运行状态与“随 Kotana 启动”状态，且与实际一致。
3. 桌宠菜单至少包含打开/关闭值班台；支持多菜单时显示进行中任务数与待审批数。
4. 点击“进行中的任务”能打开值班台并落到活动工单；点击“待审批”能打开审批收件箱。
5. 关闭桌宠后派活继续完成，QQ 和 Web 不受影响；重新打开桌宠菜单状态正确。
6. 桌宠版本不支持多菜单时自动降级，不报错。

### 8.6 工作量估计

**3–5 人日**（含文案/状态、菜单扩展、跳转参数、降级、测试）。

---

## 9. 公共设计与接口契约

### 9.1 新增/变更的 API 白名单

Kotana 侧 `app/src/runtime/web-console-service.ts` 与 Tauri 侧 `web-console/src-tauri/src/lib.rs` 必须同步：

| 方法 | 阶段 | 说明 |
| --- | --- | --- |
| `session.activate` | 一 | 切换全局活动会话（写） |
| `dispatch.get` | 一 | 读取单条派活（含 steps/artifacts） |
| `dispatch.cancel` | 一 | 取消派活（写） |
| `dispatch.retry` | 一 | 重试派活（写） |
| `capabilities.get` | 二 | 能力分工（只读） |
| `approval.list` | 二 | 待审批列表（只读） |
| `approval.respond` | 二 | 批准/拒绝（写） |

原则：

- 白名单仍然显式枚举，不引入通配符。
- 写方法必须在 UI 二次确认，并在 Runtime 侧校验状态（例如只能取消非终态、只能重试失败）。
- 不把 `dispatch.retry` 做成“任意命令执行”；它只复用原任务文本。

### 9.2 数据文件

| 文件 | 用途 | 阶段 |
| --- | --- | --- |
| `<dataDir>/sessions/active.json` | 活动会话指针 | 一 |
| `<dataDir>/steward/dispatch-steps.jsonl` | 派活步骤事件 | 一 |
| `<dataDir>/approvals/approvals.jsonl` | 审批审计 | 二 |
| `<dataDir>/onboarding.json` | 首启进度 | 三 |

所有文件带 `schemaVersion`，读取失败不静默吞掉；按 `AGENTS.md` 数据原则处理。

### 9.3 兼容策略

- `DispatchRecord.error/steps/artifacts/durationMs` 全部可选；旧记录按现有字段展示。
- 旧消息没有 `metadata.origin`，前端显示“未知来源”，不报错。
- 旧 `active.json` 不存在时回退 companion。
- 审批旧 pending 不存在持久化，升级后不会出现“幽灵审批”。

### 9.4 测试策略

- 单元测试：
  - 活动会话回退、关闭、并发切换。
  - 错误映射：每个 code 至少一个用例。
  - 步骤落盘：截断、脱敏、上限、旧记录兼容。
  - 审批：批准/拒绝/超时/并发/重启过期。
  - onboarding：步骤判定与跳过。
- 集成测试：
  - CLI + QQ + Web 三入口共享会话。
  - Web `chat.send` 挂起时 `approval.list/respond` 可并发处理。
  - 关闭 Web 后任务继续，重开可见时间线。
- 手工验收：
  - 豆包未登录、软件不在名单、无执行者、无 Key、超时五条失败路径，三入口逐一走通。

---

## 10. 分阶段排期

> 估算单位为人日，按 1 名熟悉仓库的全栈开发计算，含测试与联调，不含 UI 视觉稿、安装器、跨平台适配。

### 第一阶段：会话统一 + 可操作错误 + 任务可见可控

| 顺序 | 工作项 | 估算 | 关键产出 |
| --- | --- | --- | --- |
| 1 | 契约先行：`ActionableError`、`DispatchRecord.error/steps`、API 白名单草案 | 1–2 | 三块工作共用 schema |
| 2 | 活动会话指针 + 三入口接线 + `/switch` + 渠道来源 | 4–6 | 问题一 |
| 3 | 错误目录 + 派活错误落盘 + Web 错误卡 + CLI/QQ 文案 | 5–7 | 问题二 |
| 4 | 步骤事件 + `dispatch.get/cancel/retry` + 工单时间线 + 轮询 | 7–10 | 问题三 |
| 5 | 三入口回归、失败路径验收、旧数据兼容 | 3–4 | 第一阶段验收 |

**第一阶段合计：20–29 人日。**

阶段出口标准：

- 三个入口共享活动会话。
- 五类高频失败都有 code + 下一步。
- Web 能看到时间线、耗时、产物，能取消/重试。
- 旧数据不报错。

### 第二阶段：能力边界 + 审批统一

| 顺序 | 工作项 | 估算 | 关键产出 |
| --- | --- | --- | --- |
| 1 | `capabilities.get` + 能力分工面板 + 工单选择原因 | 3–4 | 问题四 |
| 2 | `ApprovalService` + 审计 + Web 收件箱 + QQ/CLI 接入 | 6–8 | 问题五 |
| 3 | 跨渠道审批并发测试、权限文案、回归 | 2–3 | 第二阶段验收 |

**第二阶段合计：11–15 人日。**

阶段出口标准：

- 用户能看懂“谁来做/为什么被拒”。
- Web 能审批来自任意渠道的桌面写操作。
- 审批超时、重启、并发都有确定行为。

### 第三阶段：首次引导 + 桌宠定位

| 顺序 | 工作项 | 估算 | 关键产出 |
| --- | --- | --- | --- |
| 1 | `OnboardingService` + 四步向导 + 第一句 | 4–6 | 问题六 |
| 2 | 桌宠文案/状态 + 多菜单 + 跳转参数 + 降级 | 3–5 | 问题七 |
| 3 | 新装环境全流程验收、老用户跳过验收 | 2–3 | 第三阶段验收 |

**第三阶段合计：9–14 人日。**

### 总工作量

**约 40–58 人日**，不含视觉设计、安装器、自动更新、多用户/多租户。

建议第一阶段先做“契约先行”的 1–2 人日，把错误、步骤、会话指针的 schema 定下来，再并行推进三块实现；否则会在 `dispatch-service.ts`、`web-console-service.ts`、`types.ts` 三处反复改同一段代码。

---

## 11. 依赖关系

```text
问题一 会话统一
  ├─ 影响：问题二 SESSION_NOT_FOUND
  ├─ 影响：问题三 Web 活动会话展示
  └─ 影响：问题六 第一句写入活动会话

问题二 可操作错误（契约）
  ├─ 问题三 使用 error 字段与重试动作
  ├─ 问题四 使用 NO_CAPABLE_EXECUTOR 结构化原因
  ├─ 问题五 使用 DESKTOP_WRITE_NOT_ALLOWED
  └─ 问题六 使用错误卡片

问题三 过程可见可控
  ├─ 问题五 Web 轮询可复用
  ├─ 问题七 活动任务数量
  └─ 问题四 dispatched 事件带能力字段

问题四 能力边界
  └─ 问题六 引导里解释“装哪个 agent”

问题五 审批统一
  ├─ 问题七 待审批数量
  └─ 问题三 重试桌面任务时重新审批

问题六 首启引导
  └─ 问题七 桌宠定位文案

问题七 桌宠
  └─ 依赖问题三/五的计数与入口
```

关键路径：**问题二契约 → 问题三 → 问题五**。问题一可以并行；问题四在问题二之后；问题六在问题一/二之后；问题七最后。

---

## 12. 风险与回滚

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 活动会话全局化导致用户“被切走” | 中 | 切换提示、来源徽标、未来按用户隔离 |
| 错误码/错误对象扩散 | 中 | 只保留核心 code，detail 承载细分；集中错误目录 |
| 步骤事件写入过多/敏感信息 | 高 | 限流、截断、脱敏、按单封顶、按大小滚动 |
| Web 写权限扩大（取消/重试/审批/切会话） | 高 | 显式白名单、二次确认、仅本机 WebView、审计 |
| 重试造成重复副作用 | 高 | 只允许终态失败任务；桌面/发消息任务二次确认或默认不自动重试 |
| QQ 审批与 Web 审批竞态 | 中 | 原子状态迁移，先到先得，后到提示已处理 |
| 桌宠菜单 API 不支持多菜单 | 中 | 降级为单菜单，设置页说明 |
| 首启引导打扰老用户 | 低 | 已配置即跳过；可 dismiss；设置页可重开 |
| 旧数据不兼容 | 中 | 所有新字段可选；启动时回退；回归测试覆盖旧 JSON |

回滚策略：

- 所有新增能力尽量通过可选字段和新增方法实现，不做破坏性修改。
- 如果 Web 控制接口出问题，可以只从白名单移除 `dispatch.cancel/retry/approval.respond`，不影响现有聊天。
- 如果活动会话指针出问题，删除 `active.json` 即可回退到 companion 行为。
- 步骤事件文件可删除/重建，不影响派活状态（状态仍在 `dispatch-events.jsonl`）。

---

## 13. 总体验收清单

### 第一阶段

- [ ] CLI `/new` 后 Web/QQ 下一条消息进入同一会话。
- [ ] Web 可切换会话，CLI 跟随。
- [ ] 消息带渠道来源，重启后保持活动会话。
- [ ] 五类失败（豆包未登录、软件不在名单、无执行者、无 Key、超时）都有稳定 code 和直达动作。
- [ ] Web 工单有时间线、耗时、产物；运行中自动刷新。
- [ ] Web 可取消、可重试；关闭 Web 不影响任务。
- [ ] 旧会话/旧派活记录正常展示。

### 第二阶段

- [ ] Web 有“能力分工”面板，与 `/agents` 一致。
- [ ] 派活/拒绝显示执行者、能力和原因。
- [ ] Web 能审批桌面写操作，QQ/CLI 行为不变。
- [ ] Web 收件箱能看到其他渠道的 pending，并可跨渠道批准。
- [ ] 审批超时、重启过期、并发处理都有确定结果。

### 第三阶段

- [ ] 全新环境显示四步引导，已配置用户不显示。
- [ ] 完成 Provider + 重启后第一句成功；失败显示可操作错误。
- [ ] Agent/QQ 可跳过，不阻塞第一句。
- [ ] 设置页与桌宠菜单明确说明桌宠定位。
- [ ] 桌宠支持多菜单时显示进行中/待审批数量；不支持时降级。
- [ ] 关闭桌宠后任务继续。

---

## 14. 待决策问题

1. **活动会话是否真的是全局唯一？** 当前单用户、单 QQ 私聊场景可以全局；未来多用户/多设备是否需要“按用户维护活动会话”？建议第一阶段先全局，数据字段预留 `ownerId` 不在本次实现。
2. **Web 是否允许取消/重试所有来源的任务？** 建议允许，但桌面/发消息类重试需要二次确认；纯查询/代码任务可直接重试。
3. **审批是否允许跨渠道批准？** 建议允许，Web 作为统一收件箱；如果产品更希望“谁发起谁批准”，可退化为只在来源渠道展示。
4. **步骤事件保留多久？** 建议默认保留 30 天或 100MB，超出滚动；具体策略需要产品确认。
5. **产物是否允许 Web 直接打开文件/目录？** 第一版只展示和复制路径；打开本机文件属于宿主动作，建议后续经启动器提供“在资源管理器中显示”，并保持逐次确认。
6. **桌宠是否承担任务通知？** 第一版不做，避免与 QQ 重复；如果要做，需要先定义通知频率和免打扰。
7. **首启是否提供 Provider 连接测试？** 第一版用“第一句”作为真实测试；如果产品要求保存即验证，再增加最小请求的 `provider.test`。

---

## 15. 附：建议的最小改动顺序（给实现者）

1. `app/src/domain/actionable-error.ts` + `app/src/application/error-catalog.ts`（先定类型与映射）。
2. `app/src/ports/dispatch-record-store.ts` + `app/src/adapters/persistence/file-dispatch-record-store.ts`（加可选 `error/steps/artifacts/durationMs`，写 `dispatch-steps.jsonl`）。
3. `app/src/ports/active-session-store.ts` + `app/src/adapters/persistence/file-active-session-store.ts` + `SessionService`。
4. `app/src/application/dispatch-service.ts`（错误映射、步骤埋点、retry、duration/artifacts）。
5. `app/src/cli/message-handler.ts` + `app/src/cli/main.ts` + `app/src/application/channel-router.ts`（三入口活动会话、origin、错误回调、审批接入）。
6. `app/src/runtime/web-console-service.ts` + `web-console/src-tauri/src/lib.rs`（白名单与方法）。
7. `web-console/web/src/lib/types.ts` + `store.ts` + `orders.ts` + `orders-view.tsx` + `chat-view.tsx`（会话选择器、错误卡、时间线、控制按钮、轮询）。
8. 第二阶段：`capabilities-service.ts`、`approval-service.ts`、审批 UI。
9. 第三阶段：`onboarding-service.ts`、向导 UI、桌宠菜单。

每一步都先补测试，再改 UI；每一步都保证旧数据可读、旧接口不破坏。
