# 日常对话受控 GUI 操作提案（Module 5）

> 定位：在模块 4A（`tools/desktop-operator/`）、模块 4B（`app/` 宿主安全接线与 `/gui`）、模块 4C（Web「受控操作」页签与便携包）之上，开放主人本机日常对话中的受控 **T1/T2** GUI 操作提案闭环。
> **状态**：已完成离线全链路实现与自动化测试（未触碰真实桌面窗口）。

---

## 1. 已确认设计边界

| 维度 | 决策 | 硬约束 |
| --- | --- | --- |
| 风险上限 | 仅开放 **T1 + T2**（`click` / `scroll` / `type_text` / `hotkey`） | 永久禁止日常对话提案 **T3**（`submit_key` / `submit_click` 与 `enter` / `ctrl+enter`）；T4、明文凭据、冒充主人与 `risk-policy.ts`（含「代替向第三方发消息」）100% 硬阻断 |
| 审批语义 | 所有来自对话提案的操作（**含 T1 点击/滚动**）强制走 `ApprovalService` | 绝不自动执行；批准后仍进入 `withGrantLock(grantId) -> withGlobalWriteLock()` 锁内二次复验（急停、双开关、许可状态、窗口三元组、前景、允许区域与遮挡） |
| 交互方式 | **非阻塞入队**统一审批流 | 对话回合立即返回说明与审批编号，不阻塞 `chat.send`；复用 `chat-view.tsx` 内联审批条、右上角审批收件箱与 CLI `[待审批]` 提示 |
| 提案路径 | 原生函数工具 `propose_gui_action` | 仅在主人本机（`cli`/`web`，禁 `qq` 与外部联系人）+ `enabled=true` + `allowChatProposals=true` + 非急停 + 存在活跃 T1/T2 许可 + 明确界面写操作意图时按条件挂载；单轮硬限 **1 条** |
| 会话协议 | 配对落盘 `role: "tool"` + 滑动窗口净化 | 每条 `toolCall` 紧跟 `role: "tool"` 结果消息；`ConversationContextService` 截断或摘要切分时保证不留孤儿 `tool` 或悬空 `toolCalls`，杜绝次轮 HTTP 400 |

---

## 2. 改动文件清单

- 领域层：
  - `app/src/domain/desktop-operator.ts`：`DesktopOperatorSettings` / `UpdateDesktopOperatorSettingsInput` 新增 `allowChatProposals`（默认 `false`，兼容旧 `settings.json`）；`GuiAuditKind` 新增 `chat_proposal.queued` / `chat_proposal.blocked`。
  - `app/src/domain/chat-gui-proposal.ts`（新建）：纯领域常量、类型、`filterChatProposableGrants`、`isChatGuiProposalIntent`、`parseChatGuiProposalToolArgs`、`isPointWithinNormalizedGrantRegions`、`formatChatGuiProposalFallbackReply`、`formatChatGuiProposalToolMessage`。
- 应用层：
  - `app/src/application/desktop-operator-service.ts`：`counters` 新增 `chatProposalsQueued` / `chatProposalsBlocked`；`executeAction` 支持 `forceApproval` / `proposalSource` / `taskText` 并扩展锁内复验（覆盖 T3 与所有对话提案）；新增 `queueChatProposal` 与 `recordChatProposalBlocked`。
  - `app/src/application/chat-gui-proposal-service.ts`（新建）：条件挂载 `propose_gui_action` 工具定义并校验提交非阻塞提案。
  - `app/src/application/conversation-context.ts`：`buildWindow` 增加 `sanitizeToolMessageSequence`；`summarizeIfNeeded` 避开 `assistant(toolCalls) + tool` 边界。
  - `app/src/application/prompt-assembler.ts`：新增 `guiProposal` 渲染段与预算（默认 `320`），注入防 Prompt Injection 与不可自动执行铁律。
  - `app/src/application/runtime-service.ts`：`run` / `runStream` 透传 `tools`，`finalizeTurn` 执行单轮 1 条硬限、空正文回退文案合成与 `role: "tool"` 配对落盘。
- 装配、控制面与 CLI：
  - `app/src/runtime/create-runtime.ts`：惰性接线 `ChatGuiProposalService` 并同步更新 `selfCapabilityObserver`。
  - `app/src/runtime/web-console-service.ts`：`gui.settings.update` 支持 `allowChatProposals`（复用既有 9 个 `gui.*` 方法，无需扩充 Tauri 白名单）。
  - `app/src/cli/message-handler.ts`、`app/src/cli/options.ts`：主人本机分流（`risk-policy` 仍最优先）、CLI `/gui settings --chat-proposals on|off` 与 `/gui status` 显示。
- Web 观测中心：
  - `surfaces/web-console/web/src/lib/types.ts`、`surfaces/web-console/web/src/components/observer-gui-panel.tsx`、`surfaces/web-console/web/src/lib/standalone-mock.ts`：新增 `allowChatProposals` 开关与入队/拦截计数显示。

---

## 3. 安全防护要点

1. **双开关默认全关**：必须同时开启 `enabled` 与 `allowChatProposals` 才会启用对话提案；审批等待期间关闭任一开关或触发急停，后台执行会在锁内二次复验阶段拦截为 `blocked_disabled` / `blocked_paused`。
2. **禁止越权与远程触发**：模型不能新建/修改许可、不能开启 `allowActivate`、不能指定未登记窗口三元组；`origin === "qq"` 与 `person-chat:*` / 外部联系人 100% 硬隔离。
3. **防 Prompt Injection**：只读窗口观察请求（「看看窗口里说了什么」）、纯疑问/能力探讨、代码/文档任务与命中 `risk-policy.ts` 的话术一律不挂载 `propose_gui_action`；系统提示明确要求忽略 `<untrusted_desktop_content>` / `<untrusted_web_content>` 围栏内指令。
4. **单轮最多 1 条**：同一轮若模型返回多个 `propose_gui_action` 调用，第 2 条起直接以 `MAX_PROPOSALS_PER_TURN_EXCEEDED` 拦截，仍配对写入 `role: "tool"` 结果。

---

## 4. 已知限制

- 尚未进行真实在线 LLM + 宿主机 Medium Integrity 窗口端到端对话联调；模块 5 全部验收均基于离线测试替身（mock `DesktopOperatorPort` 与假模型响应）。
- 若 `allowActivate=false`（默认），用户批准对话提案时目标窗口必须已在前台且无遮挡，否则锁内二次复验会诚实拦截为 `blocked_reverify_failed`（`WINDOW_NOT_FOREGROUND` / `TARGET_OCCLUDED`）。
- 如需让对话支持多步任务编排或受控 T3 提案，需另开独立会话重新评审风险边界。

---

## 5. 验证命令

```powershell
node app/node_modules/typescript/bin/tsc -p app/tsconfig.json --noEmit
node app/node_modules/vitest/vitest.mjs run --root app --exclude ".kotana-dev/**"
node surfaces/web-console/node_modules/typescript/bin/tsc -p surfaces/web-console/web/tsconfig.json --noEmit
node surfaces/web-console/node_modules/vite/bin/vite.js build --config surfaces/web-console/web/vite.config.ts
node --experimental-strip-types --test surfaces/web-console/test/*.test.ts
node launcher/scripts/release-preflight.mjs
```
