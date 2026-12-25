# companion-presence

> 相关文档：[变更记录](CHANGELOG.md) · [演进计划](PLAN.md) · [工具与领域包 API 暴露规范](../../docs/TOOLS_API.md)

## 项目定位

从 `kotana-runtime` 中抽出的独立 TypeScript 包，负责「陪伴型人格与主动关心问候」这一层：

- 人格领域模型：名称、一句话介绍、人设正文与修改时间校验
- 主动关心设置：开关、间隔、最近触发时间与投递记录
- 应用服务：`PersonaService`（读取、修改、恢复默认）、`ProactiveService`（按设置定时、立即触发、记录活跃渠道）
- 多渠道投递：一条问候只投递一次，按「最近活跃渠道 → QQ → 桌宠气泡 → 值班台站内消息 → 系统通知」顺序尝试，并记录每个渠道的成败
- 本地文件适配器：人格与主动关心设置以带 schema 版本的 JSON 落盘，原子写入
- 投递渠道适配器：回调渠道（QQ 等宿主自管通道）、值班台站内消息、桌宠气泡、Windows 系统通知

不负责：

- 会话、prompt 装配、模型 Provider、Runtime 循环、命令执行、CLI 与界面；这些仍属于宿主运行时。
- 不决定 QQ 连接、桌宠生命周期或值班台启停；渠道可用性由宿主通过端口注入。
- 不读取 `KOTANA_DATA_DIR`；`dataDir`、端口与回调必须由调用方显式传入。
- 不依赖 `app/` 或任何兄弟仓库；运行时只用 Node 内置模块（支持外部通过 `WriteQueue` 鸭子类型注入共享写入队列）。

与 `app/` 的关系：

- `app/` 通过 workspace 依赖引用本包，只负责装配：传入 `dataDir`、Provider 适配器、渠道实现与活动上下文，不重新实现人格或主动关心逻辑。
- `app/src/adapters/companion/` 下两个薄适配器负责把 Runtime 的 `Provider` 转成 `ProactiveMessageModel`，以及把问候写回当前会话供值班台展示。

## 目录结构

```text
src/
  domain/        人格、主动关心、时间规范化的领域模型与校验
  ports/         存储、渠道、活动记录与文本生成端口
  application/   PersonaService、ProactiveService、ProactiveDeliveryService
  adapters/
    persistence/  persona.json、proactive.json、proactive-activity.json 文件存储
    delivery/     回调、值班台、桌宠气泡、系统通知渠道
  index.ts       稳定的库入口（只导出领域/端口/用例）
  adapters.ts    适配器入口（供宿主装配）
tests/           领域、应用服务与文件存储测试
```

依赖方向：

```text
adapters → ports/domain
application → ports/domain
```

领域层不依赖文件系统、CLI、模型 SDK 或具体渠道；文件存储与投递渠道都实现端口。

## 公开 API

`companion-presence`（稳定入口，副作用为零）：

| 分类 | 导出 |
| --- | --- |
| 人格 | `Persona`、`UpdatePersonaInput`、`DEFAULT_PERSONA`、`updatePersona`、`isPersona` |
| 主动关心 | `ProactiveChannelId`、`ProactiveDeliveryAttempt`、`ProactiveDeliveryRecord`、`ProactiveSettings`、`UpdateProactiveSettingsInput`、`PROACTIVE_CHANNEL_ORDER`、`DEFAULT_PROACTIVE_SETTINGS`、`MIN/MAX_PROACTIVE_INTERVAL_MINUTES`、`updateProactiveSettings`、`isProactiveChannelId`、`isProactiveDeliveryRecord` |
| 错误 | `CompanionPresenceError`、`CompanionPresenceErrorCode`、`ProactiveDeliveryError` |
| 端口 | `PersonaStore`、`ProactiveSettingsStore`、`ProactiveChannel`、`ProactiveActivityStore`、`ProactiveChannelActivity`、`ProactiveMessageModel`、`ProactiveModelMessage`、`ProactiveModelRequest`、`ProactiveModelResponse`、`WriteQueue` |
| 用例 | `PersonaService`、`PersonaServiceOptions`、`ProactiveService`、`ProactiveServiceOptions`、`ProactiveStatus`、`ProactiveActivityContext`、`ProactiveDeliveryService`、`ProactiveDeliveryServiceOptions` |

`companion-presence/adapters`（仅供装配层使用，不属于稳定领域 API）：

| 分类 | 导出 |
| --- | --- |
| 文件存储 | `FilePersonaStore`、`FileProactiveSettingsStore`、`FileProactiveActivityStore` |
| 投递渠道 | `CallbackProactiveChannel`、`WebInboxChannel`、`PetBubbleChannel`、`SystemNotificationChannel` |

主入口不导出这些适配器内部实现，避免宿主绕过端口直接依赖文件格式或平台细节。

## 用法

### 人格

```ts
import { PersonaService } from "companion-presence";
import { FilePersonaStore } from "companion-presence/adapters";

const personaService = new PersonaService({
  store: new FilePersonaStore({ dataDir }),
});

await personaService.update({
  name: "大肥鱼",
  summary: "本地运行的陪伴型助手",
  description: "语气温和、口语化，先接住情绪再谈事情。",
});
```

### 主动关心与多渠道投递

```ts
import {
  ProactiveDeliveryService,
  ProactiveService,
} from "companion-presence";
import {
  CallbackProactiveChannel,
  FileProactiveActivityStore,
  FileProactiveSettingsStore,
  PetBubbleChannel,
  SystemNotificationChannel,
  WebInboxChannel,
} from "companion-presence/adapters";

const activityStore = new FileProactiveActivityStore({ dataDir });

const delivery = new ProactiveDeliveryService({
  activityStore,
  channels: [
    new CallbackProactiveChannel({
      id: "qq",
      isAvailable: () => qqConnected(),
      send: (text) => qq.sendOwner(text),
    }),
    new PetBubbleChannel({
      getPort: () => petPort(),
    }),
    new WebInboxChannel({
      isAvailable: () => webConsoleRunning(),
      publish: (message) => publishToActiveSession(message),
    }),
    new SystemNotificationChannel(),
  ],
});

const proactiveService = new ProactiveService({
  store: new FileProactiveSettingsStore({ dataDir }),
  model: proactiveMessageModel, // 宿主把 Provider 适配成 ProactiveMessageModel
  delivery,
  personaService,
  activityStore,
});

await proactiveService.start(); // 默认关闭，开启后才会安排定时器
await proactiveService.configure({ enabled: true, intervalMinutes: 120 });
await proactiveService.recordActivity("qq"); // 宿主在收到用户消息时写入
```

投递语义：

1. 一条问候只投递一次；第一个成功的渠道即最终渠道，后续渠道不会再收到同一句话。
2. 最近活跃渠道会被提到最前；没有记录时按 `PROACTIVE_CHANNEL_ORDER`（QQ → 桌宠 → 值班台 → 系统通知）尝试。
3. `isAvailable()` 为假或抛错记 `unavailable`；`send()` 抛错记 `failed`；都会降级到下一个渠道。
4. 全部失败时抛 `ProactiveDeliveryError`（继承 `CompanionPresenceError`，`code === "ALL_CHANNELS_FAILED"`），其 `record.attempts` 记录每次尝试的渠道与原因。
5. 投递结果写入 `ProactiveSettings.lastDelivery`；成功时同时写入 `lastTriggeredAt`。

边界与校验约束：

- `updatePersona` 只修改显式传入（非 `undefined`）的字段；`name` 裁剪后不能为空，`summary` / `description` 允许显式传空字符串清空。
- `ProactiveDeliveryService` 构造时拒绝重复注册同一渠道 ID，`deliver()` 拒绝纯空白文本。
- `ProactiveService.stop()` 会阻止正在进行的异步触发在结束后重新排期（不复活定时器）。
- 所有持久化文件读取时均严格校验 `schemaVersion`、字段范围与 ISO 时间，损坏不静默回退。

## 数据文件

人格与主动关心设置固定落在 `<dataDir>/` 下，均带 `schemaVersion`：

```text
<dataDir>/persona.json            { schemaVersion, type: "persona", persona }
<dataDir>/proactive.json          { schemaVersion, type: "proactive", settings: { enabled, intervalMinutes, lastTriggeredAt?, lastDelivery? } }
<dataDir>/proactive-activity.json { schemaVersion, type: "proactive-activity", activity: { channel, at } }
```

写入先落临时文件再 `rename`，同一实例内的写操作由内置串行队列或调用方注入的共享 `WriteQueue`（兼容 `persistent-memory` 的 `FileWriteQueue`）串行化。

## 开发

```bash
pnpm install
pnpm --filter companion-presence typecheck
pnpm --filter companion-presence test
pnpm --filter companion-presence build   # 产出 dist/index.js、dist/adapters.js 与类型声明
```

要求 Node.js >= 22。

## 测试覆盖

- `tests/public-api.test.ts`：校验根入口 `"."` 零适配器泄露与 `"./adapters"` 导出完整性。
- `tests/application/proactive-delivery-service.test.ts`：渠道选择、最近活跃优先、不可用/失败降级、只投递一次、全部不可用走系统通知、全部失败带记录抛错、重复渠道与空文本校验。
- `tests/application/proactive-service.test.ts`：默认关闭、设置持久化、只生成一次、空内容不投递、失败保留记录、定时器开关与 `stop()` 期间不复活竞态保护。
- `tests/application/persona-service.test.ts`：读取默认人格、合并修改、恢复默认、损坏或非法字段校验。
- `tests/adapters/persistence/*.test.ts`：文件格式与范围/ISO 时间校验、损坏数据不被静默吞掉、投递记录与活动记录读写。
- `tests/adapters/delivery/channels.test.ts`：回调渠道、值班台站内消息、桌宠气泡（取锁/广播/异常释放锁/端口与超时校验）、Windows 系统通知（跨平台守卫与 PowerShell 转义）。

## 许可

自有代码 MIT。
