# companion-presence 构造改进与演进计划

> 状态：**基础整理与阶段 1（依赖解耦 + 结构化错误码）已完成**（2026-12-25，见 [CHANGELOG.md](CHANGELOG.md)）；阶段 2、阶段 3 为后续中长期演进待办。
> 适用目录：`packages/companion-presence/`
> 遵循规范：仓库 [AGENTS.md](../../AGENTS.md) 与 [工具与领域包 API 暴露规范](../../docs/TOOLS_API.md)。

---

## 1. 当前基线

当前包已完成领域/端口/应用/适配器分层、`"./adapters"` 入口隔离、`stop()` 定时器竞态修复、领域与持久化严格校验、`atomic-json.ts` 去重以及渠道适配器与公开边界测试（7 个测试文件 / 31 条测试通过）。

以下记录在代码审查中识别出的后续构造改进项，按优先级分阶段推进。

---

## 2. 后续改进计划

### 阶段 1（高优先）：解耦包依赖与错误契约对齐（已完成）

1. **解除对 `persistent-memory` 的包依赖**
   - 现状：`package.json` 唯一运行时依赖是 `persistent-memory`，但仅借用了 `FileWriteQueue`。
   - 改进：在本包内定义最小 `WriteQueue` 接口（`enqueue` / `drain`）与轻量默认实现；宿主仍可按鸭子类型注入共享 `FileWriteQueue`，零破坏移除对 `persistent-memory` 的依赖。
2. **引入带稳定 `code` 的类型化错误（对齐 `TOOLS_API.md` 原则 7）**
   - 定义 `CompanionPresenceError`（含稳定 `code`，如 `INVALID_PERSONA`、`INVALID_SETTINGS`、`ALREADY_FIRING`、`EMPTY_MESSAGE`、`ALL_CHANNELS_FAILED`、`STORAGE_CORRUPTED`），`ProactiveDeliveryError` 继承或携带 `code`，让宿主 `error-catalog` 无需解析中文文案。

### 阶段 2（中优先）：并发一致性与免打扰领域规则

1. **设置读-改-写的排他临界区**
   - 为 `ProactiveSettingsStore` / `PersonaStore` 补充可选 `runExclusive`，让 `ProactiveService.configure()` 与 `saveDelivery()` 在同一排他锁内完成 `load → merge → save`，避免并发修改互相覆盖。
2. **主动关心免打扰与频控规则（向后兼容）**
   - 在 `ProactiveSettings` 中增加可选字段（如 `quietHours?: { start: string; end: string }`、`dailyLimit?: number`），旧版 `proactive.json` 无需迁移即可兼容读取。

### 阶段 3（低优先）：全局通知路由能力与可观测性

1. **投递可观测钩子**
   - 为 `ProactiveDeliveryService` 增加可选 `onDelivered?: (record: ProactiveDeliveryRecord) => void`，便于宿主将每次投递（含非主动关心来源的任务/预警通知）写入统一审计或运行日志，不再只保留最后一条。
2. **触达元数据扩展**
   - 为 `deliver(text, options?)` 预留可选元数据（如 `kind?: "proactive" | "task" | "alert"`、`title?: string`），使系统通知标题、桌宠气泡表现以及免打扰放行策略可按消息类型区分。
3. **桌宠协议可配置化**
   - 评估将 `PetBubbleChannel` 中硬编码的 `dsh-pet-7340` 路由前缀抽为可选配置项，或明确标注为 `dsh-pet` 专用适配器。

---

## 3. 兼容性约束

1. `<dataDir>/persona.json`、`proactive.json`、`proactive-activity.json` 的 `schemaVersion: 1` 保持向后兼容，新增字段全部可选。
2. `"."` 根入口保持零 I/O 副作用，不泄露任何文件存储或平台渠道适配器。
3. 损坏数据不静默回退，必须显式抛错。
