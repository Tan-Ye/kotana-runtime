# 变更记录

## 未发布（阶段 3 重构 — 2026-12-25）

### 破坏性变更（包边界对齐）

- 拆分 `package.json` 导出入口：
  - `persistent-memory`（`"."`）：只导出零副作用的领域模型、端口接口、纯函数、应用服务与排序器；
  - `persistent-memory/adapters`（`"./adapters"`）：导出 `FileMemoryStore`、`FileEmbeddingCache`、`FileWriteQueue`、`SiliconFlowEmbeddingProvider` 与 `SiliconFlowEmbeddingError`。
- 移除 `loadEmbeddingConfig`（及其对 `KOTANA_EMBEDDING_*` 环境变量的读取），下沉至宿主 `app/src/runtime/embedding-config.ts`；本包保持本地优先、配置显式传入。

### 新增

- `EmbeddingMemoryRankerOptions` 与 `SiliconFlowEmbeddingOptions` 新增可选外发脱敏钩子 `redactBeforeEmbed?: (text: string) => string`，在文本发往第三方 `/embeddings` 接口前脱敏并同步纳入 `contentHash` 缓存键计算。

## 未发布（阶段 2 重构 — 2026-12-25）

### 新增

- 领域模型向后兼容新增可选字段：`topicKey`、`supersedes`、`supersededBy`、`expiresAt`，并导出 `MAX_MEMORY_CONTENT_LENGTH`（默认 `1000` 字符）、`isMemoryExpired`、`readMemoryTopicKey` 与 `ArchiveMemoryOptions`。
- `MemoryWriter` 新增可选近似度查重配置 `nearDuplicate`（支持本地词项 Sørensen–Dice 系数与可选嵌入余弦相似度高阈值，提供 `skip` / `merge` / `replace` 三种策略）以及 `MemoryWriteTransactionError`。
- `MemoryService` 新增 `runExclusive`、`archiveExpired`（批量归档过期活跃记忆）与 `getEvolutionChain`（按从旧到新追溯替代链，含环路保护）。
- `MemoryStore` 端口新增可选 `runExclusive` 排他临界区方法，`MemoryListOptions` 新增 `topicKey`、`includeExpired` 与 `now` 筛选选项。

### 改进

- `FileWriteQueue` 基于 `AsyncLocalStorage` 支持同一异步链路的可重入临界区，使 `MemoryWriter` 的「读取查重 → 创建新记忆 → 归档旧记忆并写入 `supersededBy`」全流程可运行在同一排他锁内而无死锁，且阻塞外部并发写入。
- `MemoryRetriever` 默认过滤已过期记忆（`expiresAt <= now`），审计或回溯时可传 `includeExpired: true`。
- `createMemory` / `updateMemory` 默认校验单条正文不超过 `1000` 字符（与嵌入接口截断上限对齐），支持通过 `maxContentLength` 按需覆盖。

## 未发布（阶段 1 重构 — 2026-12-24）

### 新增

- `EmbeddingCache` 端口与 `FileEmbeddingCache` 适配器：按 `contentHash + model + dimension` 将派生向量持久化到 `<dataDir>/memories/.cache/embeddings.json`，重启后免全量重算；缓存文件缺失或损坏时自动丢弃重建，不阻断检索。
- `HybridMemoryRanker`：融合语义相似度、本地主题词/标签命中、指数时间衰减与记忆分类权重；语义排序异常时向上抛错，交由 `MemoryRetriever` 触发降级。
- `MemoryRetriever` 新增 `minScore` 相关性门槛与 `recentOnMiss` 配合使用的 `fallbackTypes` 分类白名单。

### 改进

- `EmbeddingMemoryRanker` 升级为 L1 内存缓存（按 `id + model + contentHash`）+ 可选 L2 派生持久化缓存（`EmbeddingCache`）。
- `FileMemoryStore` 新增按文件 `mtimeMs + size` 校验的进程内快照缓存，减少重复 `list` / `search` 读盘开销，同时保留对外部修改与损坏 JSON 的感知报错。

## 0.1.0 — 2026-11-28

首个独立版本，从 `kotana-runtime` 抽出持久化记忆与检索能力。

### 新增

- 记忆领域模型：`MemoryType`、`MemoryStatus`、创建/更新/归档与时间校验。
- `MemoryService`：创建、读取、更新、归档、列表与本地确定性搜索。
- `FileMemoryStore` + `FileWriteQueue`：每条记忆一个 JSON 文件，原子写入，重启后可恢复。
- `TopicMemoryRanker`：中文二元组 + 英文词、标签加权的本地排序。
- `EmbeddingMemoryRanker` + `SiliconFlowEmbeddingProvider`：语义排序、向量缓存、分批、重试与超时。
- `MemoryRetriever`：统一「排序 → 主排序器失败降级 → 命中过滤 → 可选退回最近记忆」，并返回 `degraded` 状态。
- `loadEmbeddingConfig`：支持 `env` 注入与 `prefix`（默认 `KOTANA_`）。

### 与来源项目的差异

- `FileMemoryStore` 的 `dataDir` 改为必填，不再依赖 kotana 的运行时配置。
- `loadEmbeddingConfig` 增加 `prefix` 选项。
- 新增 `MemoryRetriever`，收口 `RuntimeService` / `RuntimeFacade` 中重复的检索编排。
- 记忆文件格式保持 `schemaVersion: 1`，兼容 kotana 已有数据。
