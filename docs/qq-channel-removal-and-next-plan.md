# 移除官方 QQ 机器人通道与下一阶段方案（模块 1 交接）

> 日期：2027-01-01
> 状态：模块 1 已完成并验证，待开新会话进入模块 2（普通 QQNT 桌面窗口受控私聊闭环）

---

## 1. 模块 1：彻底移除 `surfaces/qq-channel`

### 移除范围
- 删除 `surfaces/qq-channel/` 整个独立包及本机 `.kotana-dev/channels/qq/` 凭据目录；
- 工作区与依赖：`pnpm-workspace.yaml`、`package.json`（`test:surfaces`）、`app/package.json`（移除 `qq-channel`、`qrcode`、`@types/qrcode`），同步 `pnpm install --no-frozen-lockfile`；
- `app/`：删除 `src/adapters/channels/qq-channel-process.ts` 与对应单测；清理 `cli/main.ts`、`cli/headless.ts`、`cli/options.ts`、`cli/message-handler.ts`（移除 `/qq`）、`runtime/control-server.ts`（移除 `/qq/status`、`POST/GET /qq/bind`）、`domain/onboarding.ts` & `application/onboarding-service.ts`（4 步收敛为 3 步，兼容忽略旧 `onboarding.json` 中的 `steps.qq`）及 `runtime/create-runtime.ts`（更新 `selfCapabilityObserver` 诚实文案）；
- `launcher/`：`src/control.rs`、`src/launcher_server.rs`（移除 `RuntimeQq`、`qq_bound`/`qq_state`、`/qq/bind`、`/qq/status`）；`scripts/release-preflight.mjs` 与 `test/release-preflight.test.mjs`（核心源码入口 10 → 9）；
- `surfaces/web-console/`：`src-tauri/src/lib.rs`（移除 `LAUNCHER_ENDPOINTS` 中的 `/qq/bind` 与 `/qq/status`）、`launcher-transport.ts`、`types.ts`、`settings-view.tsx`（移除 `QqCard`）、`onboarding-view.tsx`（移除 `QqStep`）、`standalone-mock.ts`；
- 测试：`user-facing-copy.test.ts`、`control-server.test.ts`、`onboarding-service.test.ts`（新增旧 `steps.qq` 兼容读取测试）、`message-handler.test.ts`。

### 刻意保留的通用抽象与安全防线
- `app/src/ports/chat-channel.ts` 与 `app/src/application/channel-router.ts`（可供未来任意新消息通道复用）；
- `app/src/domain/relationship.ts`、`app/src/application/relationship-service.ts`、`app/src/adapters/persistence/file-relationship-store.ts`（多维人际关系与停聊/免打扰门禁）；
- `MessageOrigin` / `MemorySource` / `ApprovalOrigin` / `UsageChannel` / `ExternalChannel` 中的 `"qq"` 枚举及 `origin === "qq"` 外部联系人隔离逻辑；
- `packages/data-backup/src/domain/entries.ts`、`packages/runtime-doctor/src/domain/diagnostics.ts`、`app/src/domain/multimodal.ts` 中对旧 `channels/qq/credentials.json` 的安全排除/拒绝规则（防止历史目录凭据泄漏）。

---

## 2. 下一阶段（模块 2）：普通 QQNT 桌面窗口受控私聊闭环（已拍板决策）

> 建议在新会话中单独开展设计与实现，避免上下文过长。

### 已确认设计拍板
1. **发送权限策略（A1）**：**直接全自动**——仅在同时满足以下强校验时，自动生成回复并执行 T3 提交（回车发送）：
   - 强绑定小号 QQNT 窗口三元组（`hwnd + pid + processStartTime`）严格匹配（绝不触碰主人私号窗口）；
   - 当前打开会话顶部标题**精确匹配**主人白名单（防误发群聊或陌生人）；
   - 对方最新消息（左气泡）通过 SHA-256/dHash 与文本指纹去重，且急停未开启。
2. **焦点策略（A2）**：**默认 1A 排队不抢焦点**（小号不在前台或被遮挡时先等待/暂缓），并提供需 `confirm: true` 显式开启的「**临时置前发送后切回原窗口**」开关（仍绝不调用 `ShowWindow(SW_RESTORE)` 还原最小化窗口）。
3. **推进前提**：
   - 开发与真机验证期间继续严守「测试小号 `ds` 与主人私号硬隔离」红线；
   - 落实防回声（排除自己刚发出的右气泡文本）与防 Prompt Injection（入站气泡统一包入 `<untrusted_desktop_content>` 围栏并隔离模型写权限/命令执行）；
   - 先补齐模块 2 规格设计与离线单测，再进行 Medium Integrity 真机端到端验收；完成后继续收尾 V1.0 正式封版（`0.1.0 → 1.0.0`）与全新目录便携包构建。
