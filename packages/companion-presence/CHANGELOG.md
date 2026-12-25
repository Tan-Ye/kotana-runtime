# 变更记录

## 未发布（包内整理与健壮性加固 — 2026-12-25）

### 修复

- 修复 `ProactiveService` 定时回调异步执行期间调用 `stop()` 后，`.finally()` 误重新排期导致定时器复活的竞态问题。
- 修复 `SystemNotificationChannel` 转义 PowerShell 文本时未压平换行与控制字符的问题。
- 统一 `PetBubbleChannel` 端口校验（`1..65535` 整数），并在构造时校验 `lockTtlMs` 与 `timeoutMs` 必须为正数。
- 修正 `updatePersona` 注释与实现不一致的表述。

### 改进

- **解除对 `persistent-memory` 的运行时包依赖**：新增 `WriteQueue` 端口与零依赖默认实现 `SerialWriteQueue`，三个文件存储仍完全兼容宿主注入 `FileWriteQueue`；`companion-presence` 成为纯 Node 内置零外部依赖包。
- **结构化错误码**：新增 `CompanionPresenceError` 与 `CompanionPresenceErrorCode`，`ProactiveDeliveryError` 继承自 `CompanionPresenceError`（固定 `code = "ALL_CHANNELS_FAILED"`），领域、应用与持久化错误统一携带稳定错误码。
- 领域与持久化校验对齐：`isPersona` 补充名称非空、长度上限与有效 ISO 时间校验；`isProactiveDeliveryRecord` 校验 `deliveredAt`；`FileProactiveSettingsStore` 校验 `intervalMinutes` 处于 `[5, 1440]` 且 `lastTriggeredAt` 为有效 ISO 时间；`FileProactiveActivityStore` 在 `touch` 写入与 `load` 读取时校验渠道与 ISO 时间。
- 抽出内部共享模块 `src/adapters/persistence/atomic-json.ts`，消除三个文件存储重复的队列读取、错误提示与原子写入模板代码。
- `ProactiveDeliveryService` 构造时拒绝重复注册相同渠道 ID，`deliver()` 拒绝纯空白投递文本。
- 补充渠道适配器测试（`tests/adapters/delivery/channels.test.ts`）与公开入口边界测试（`tests/public-api.test.ts`），同步更新 `README.md` 开发命令路径。

## 0.1.0 — 2026-12-08

首个独立 Workspace 包版本，从 `kotana-runtime` 抽出人格设置、主动关心定时调度与多渠道降级投递能力。
