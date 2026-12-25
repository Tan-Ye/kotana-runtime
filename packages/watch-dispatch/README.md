# watch-dispatch

> 相关规范：[工具与领域包 API 暴露规范](../../docs/TOOLS_API.md)

## 项目定位

独立的目录监听与自动派单包：用户给一个或多个目录绑定规则，目录里出现新文件时，
按模板生成任务文本，交给宿主现有的派活链路。

它负责：

- 规则模型：目录、文件名模式、提示模板与开关
- 稳定检测：文件连续两次元数据不变才触发，写入中不派
- 指纹去重：按文件内容的 SHA-256 判断，已处理过的文件不重复派
- 触发记录：规则、文件、指纹、派活 ID、执行者、终态与失败原因
- 本地适配器：设置、去重状态与触发记录落盘，Node 文件系统监听与哈希

不负责：

- 风险判定、能力路由、执行、验收与终态通知；这些由宿主通过
  `WatchDispatcher` / `WatchNotifier` 注入，自动派单不会绕过现有链路。
- 读取 `KOTANA_DATA_DIR`；`dataDir`、监听端口与通知通道都由调用方显式传入。
- 不依赖 `app/` 或兄弟仓库；运行时只用 Node 内置模块（支持通过 `WriteQueue` 端口注入宿主共享写入队列）。

与 `app/` 的关系：

- `app/` 通过 workspace 依赖引用本包，只负责装配：传入 `dataDir`、文件系统实现、
  派活适配器（走 `DispatchService.run`）与投递通知通道。
- 值班台通过 Kotana 的 `watch.get` / `watch.update` / `watch.records` 读写设置与
  时间线，不直接访问文件。

## 目录结构

```text
src/
  domain/          规则校验、模板渲染与触发记录模型
  ports/           存储、文件系统、派活器、通知器与 WriteQueue 端口
  application/     WatchService：监听编排、稳定检测、去重与触发记录
  adapters/
    persistence/   watch.json、records.jsonl、watch-state.json 文件存储
    file-system/   NodeWatchFileSystem（基于 node:fs 与 SHA-256）
  index.ts         稳定的库入口（零副作用）
  adapters.ts      适配器入口（供宿主装配）
tests/             文件存储与监听服务测试
```

## 规则模型

一条规则形如：

```ts
interface WatchRule {
  id: string;              // 稳定 ID
  name: string;            // 展示名称
  directory: string;       // 监听目录；绝对路径或相对 baseDir
  pattern: string;         // 文件名模式，如 "*"、"*.md"
  promptTemplate: string;  // 任务模板
  enabled: boolean;
}
```

模板支持：

| 占位符 | 含义 |
| --- | --- |
| `{{fileName}}` | 文件名（不含目录） |
| `{{filePath}}` | 完整路径 |
| `{{fileDir}}` | 所在目录 |
| `{{modifiedAt}}` | 文件最后修改时间（ISO） |

未知占位符原样保留。设置默认关闭，`enabled` 必须由用户显式打开。

## 触发与去重

1. 启用后为每个规则挂 `fs.watch`，并在启动时把目录里已有的文件名记为基线，
   因此启动前就存在的文件不会触发。
2. 目录事件后防抖扫描；新文件先读元数据，等待 `stabilityMs` 再读一次，
   `size` 与 `mtimeMs` 都不变才认为写完。最多尝试 `stabilityAttempts` 轮，
   仍不稳定就稍后重扫。
3. 稳定后计算内容 SHA-256；指纹已登记则跳过。指纹在派活前登记，
   即使派活失败也不会因文件事件重复触发（若因临时故障失败，应通过宿主的工单重试 `dispatchId`，而非依赖重新放入文件）。
   已处理指纹默认最多保留 `5000` 条（可通过 `FileWatchStateStoreOptions.maxProcessed` 调整），超限后按最早处理顺序淘汰。
4. 渲染模板、写一条 `triggered` 记录，调用宿主的 `WatchDispatcher`；
   结束后更新同 ID 记录为终态，并按状态调用 `WatchNotifier`。

单条规则目录不可访问、单个文件损坏或哈希失败，都只记录错误并跳过该项，
不会影响其它规则。

## 公开 API

`watch-dispatch`（稳定入口）：

| 分类 | 导出 |
| --- | --- |
| 规则 | `WatchRule`、`WatchRuleInput`、`WatchSettings`、`UpdateWatchSettingsInput`、`DEFAULT_WATCH_SETTINGS`、`DEFAULT_WATCH_PATTERN`、`MAX_WATCH_RULES`、`updateWatchSettings`、`validateWatchSettings`、`validateWatchRule`、`matchesWatchPattern`、`renderWatchPrompt`、`WATCH_TEMPLATE_TOKENS` |
| 记录 | `WatchTriggerRecord`、`WatchTriggerStatus`、`isWatchTriggerRecord`、`isNotifiableWatchStatus`、`formatWatchNotification` |
| 端口 | `WatchSettingsStore`、`WatchRecordStore`、`WatchStateStore`、`WatchState`、`EMPTY_WATCH_STATE`、`WatchFileSystem`、`WatchDirectoryEntry`、`WatchDispatcher`、`WatchDispatchInput`、`WatchDispatchResult`、`WatchDispatchStatus`、`WatchNotifier`、`WriteQueue` |
| 用例 | `WatchService`、`WatchStatus`、`WatchServiceOptions` |

`watch-dispatch/adapters`（仅供装配层使用）：

| 分类 | 导出 |
| --- | --- |
| 文件存储 | `FileWatchSettingsStore`、`FileWatchRecordStore`、`FileWatchStateStore` |
| 文件系统 | `NodeWatchFileSystem` |

## 数据文件

```text
<dataDir>/watch.json               { schemaVersion, type: "watch", settings }
<dataDir>/watch/records.jsonl      触发记录快照，同 ID 后写覆盖先读
<dataDir>/watch/watch-state.json   已处理文件指纹
```

设置与去重状态先写临时文件再 `rename`；同一实例内的写操作由内置串行队列或调用方注入的共享 `WriteQueue`（兼容 `persistent-memory` 的 `FileWriteQueue`）串行化。

## 用法

```ts
import { WatchService } from "watch-dispatch";
import {
  FileWatchRecordStore,
  FileWatchSettingsStore,
  FileWatchStateStore,
  NodeWatchFileSystem,
} from "watch-dispatch/adapters";

const watchService = new WatchService({
  settingsStore: new FileWatchSettingsStore({ dataDir }),
  recordStore: new FileWatchRecordStore({ dataDir }),
  stateStore: new FileWatchStateStore({ dataDir }),
  fileSystem: new NodeWatchFileSystem(),
  baseDir: dataDir,
  dispatcher: { dispatch: ({ text }) => runHostDispatch(text) },
  notifier: { notify: (text) => deliverHostNotice(text) },
});

await watchService.start(); // 默认关闭，需用户显式开启规则
```

## 开发

```bash
pnpm install
pnpm --filter watch-dispatch typecheck
pnpm --filter watch-dispatch test
pnpm --filter watch-dispatch build
```

要求 Node.js >= 22。

## 测试覆盖

- `tests/file-stores.test.ts`：设置、触发记录 JSONL 与去重指纹存储（含容量淘汰与损坏报错）。
- `tests/watch-service.test.ts`：默认关闭、稳定检测、SHA-256 去重、模板渲染、派活失败通知与错误隔离。

## 许可

自有代码 MIT。
