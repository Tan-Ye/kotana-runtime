# persistent-memory

## 项目定位

模型无关的持久化记忆与检索，从 `kotana-runtime` 中抽出的独立 TypeScript 包。

负责「把记忆保存下来，并在需要时按相关度取回来」这一层：

- 记忆领域模型：分类、状态、标签、创建/更新时间校验、单条正文长度上限（默认 1000 字符）、`topicKey` / `supersedes` / `supersededBy` 演化链与 `expiresAt` 过期生命周期
- 本地 JSON 文件存储：一条记忆一个文件，带 schema 版本，原子写入，支持可重入排他事务临界区（`runExclusive`）与按主题键/过期状态筛选
- 应用服务：创建、读取、更新、归档（支持记录 `supersededBy`）、批量归档过期记忆（`archiveExpired`）、演化链追溯（`getEvolutionChain`）、真删除、列表、导出、确定性文本搜索
- 写入器：全流程运行在排他事务锁内；按分类与正文精确去重，支持可选近似度查重（本地词项 Sørensen–Dice + 可选嵌入语义余弦，`skip` / `merge` / `replace` 三策略）；同主题键的新结论会建立 `supersedes` / `supersededBy` 双向演化链并归档旧结论，归档中途失败时抛出 `MemoryWriteTransactionError` 显式暴露未完成状态
- 三种相关度排序器：本地主题词排序（`TopicMemoryRanker`）、嵌入语义排序（`EmbeddingMemoryRanker`）与混合检索排序（`HybridMemoryRanker`，融合语义分、词项/标签命中、时间新鲜度与分类权重）
- 派生缓存与快照：`FileEmbeddingCache` 将嵌入向量按 `contentHash + model + dimension` 持久化到 `<dataDir>/memories/.cache/embeddings.json`（损坏自动丢弃重建）；`FileMemoryStore` 维护按文件 `mtimeMs + size` 校验的进程内快照
- 嵌入适配器：SiliconFlow（OpenAI 兼容的 `/embeddings` 协议），支持外发前 `redactBeforeEmbed` 脱敏钩子
- 检索服务：`MemoryRetriever` 统一处理「过滤已过期记忆 → 排序 → 嵌入失败降级 → `minScore` 命中过滤 → 可选按 `fallbackTypes` 退回最近记忆」

不负责：

- 会话、prompt 装配、模型 Provider、Runtime 循环、命令执行、CLI 与界面；这些仍属于宿主运行时。
- 不决定记忆何时写入或何时检索，也不做派活、任务路由或对话。
- 不读取任何环境变量（含 `KOTANA_DATA_DIR` 与 `KOTANA_EMBEDDING_*`）；`dataDir` 与嵌入参数均由调用方显式传入。

与其他子项目：

- `app/` 通过 workspace 依赖直接使用本包，负责会话、Prompt 装配、环境变量解析和 Runtime 循环。
- 记忆文件格式与 Kotana 数据目录兼容，可以直接指向已有的 `<dataDir>/memories/`。

版本记录见 [CHANGELOG.md](CHANGELOG.md)，构造改进与演进规划见 [PLAN.md](PLAN.md)。

## 安装

```bash
npm install persistent-memory
```

要求 Node.js >= 22。包本身没有运行时依赖。

## 开发

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build      # 产出 dist/index.js、dist/adapters.js 与对应 .d.ts
```

## 用法

### 保存与读取记忆

```ts
import {
  MemoryRetriever,
  MemoryService,
  TopicMemoryRanker,
} from "persistent-memory";
import { FileMemoryStore } from "persistent-memory/adapters";

const dataDir = "D:/memory-data";
const store = new FileMemoryStore({ dataDir });
const service = new MemoryService({ memoryStore: store });

const memory = await service.create({
  type: "preference",
  content: "用户喜欢清淡口味",
  tags: ["饮食"],
});

await service.update(memory.id, { tags: ["饮食", "偏好"] });
await service.archive(memory.id);
```

### 按相关度检索

```ts
const retriever = new MemoryRetriever({
  memoryStore: store,
  ranker: new TopicMemoryRanker(),
});

const result = await retriever.retrieve({
  text: "今天吃什么",
  limit: 5,
  recentOnMiss: true,
});

for (const entry of result.memories) {
  console.log(entry.memory.content, entry.score, entry.matched);
}
```

`retrieve` 的语义：

1. 只列出 `status` 指定的记忆（缺省 `active`），并默认过滤已过期记忆（`expiresAt <= now`；审计历史时可传 `includeExpired: true`）；
2. 用 `ranker` 排序；主排序器抛错时自动改用 `fallbackRanker`（缺省主题词排序），并在结果里标记 `degraded`；
3. 查询文本非空时默认只保留 `score > 0` 的记忆；传入 `minScore` 时只保留 `score >= minScore`；查询为空时按更新时间倒序；
4. `recentOnMiss: true` 时，一条都没命中就退回排序器给出的结果（可配 `fallbackTypes` 仅兜底指定分类）；缺省 `false`，检索接口如实返回空。

### 启用嵌入语义检索（可选外发脱敏）

```ts
import {
  EmbeddingMemoryRanker,
  MemoryRetriever,
} from "persistent-memory";
import { SiliconFlowEmbeddingProvider } from "persistent-memory/adapters";

const ranker = new EmbeddingMemoryRanker({
  embedding: new SiliconFlowEmbeddingProvider({
    apiKey: "your-siliconflow-api-key",
    baseUrl: "https://api.siliconflow.cn/v1",
    model: "BAAI/bge-m3",
    redactBeforeEmbed: (text) => text.replace(/sk-[a-z0-9-]+/gi, "[REDACTED]"),
  }),
});

const retriever = new MemoryRetriever({ memoryStore: store, ranker });
```

嵌入失败不会让检索失败：`MemoryRetriever` 会退回主题词排序，调用方可通过
`result.degraded` 与 `result.degradationReason` 记日志或提示。直接调用
`EmbeddingMemoryRanker.rank` 时异常仍会抛给上层。

## 数据目录

调用方传入数据根目录，记忆文件固定落在 `<dataDir>/memories/` 下：

```text
<dataDir>/memories/
  <encodeURIComponent(memory.id)>.json
```

文件格式与 `kotana-runtime` 兼容：

```json
{
  "schemaVersion": 1,
  "type": "memory",
  "memory": {
    "id": "memory-001",
    "type": "fact",
    "content": "用户常住上海",
    "status": "active",
    "tags": ["用户", "地点"],
    "createdAt": "2026-11-20T04:00:00.000Z",
    "updatedAt": "2026-11-20T04:00:00.000Z"
  }
}
```

写入先落临时文件再 `rename`，同一实例内的写操作由 `FileWriteQueue` 串行化。
多个存储实例共享同一目录时，可显式传入同一个 `FileWriteQueue`。

## 与 kotana 的兼容性

- 记忆文件格式保持一致：`memories/*.json` 仍是 `{ schemaVersion: 1, type: "memory", memory }`，可以直接指向 kotana 已有的数据目录。
- `FileMemoryStore` 不再读取 `KOTANA_DATA_DIR`，`dataDir` 必须显式传入。
- 环境变量解析（`loadEmbeddingConfig`、`KOTANA_EMBEDDING_*`）已下沉到宿主 `app/src/runtime/embedding-config.ts`，本包默认本地优先，不主动读取环境变量。
- `MemoryRetriever` 默认在没有任何命中时返回空；要保留 kotana `RuntimeService`「无命中退回最近记忆」的行为，检索时传 `recentOnMiss: true`。
- `MemoryService.search()` 仍是本地确定性文本搜索；语义检索由 `MemoryRetriever` 搭配 `EmbeddingMemoryRanker` / `HybridMemoryRanker` 完成。

## 公开 API

| 入口 | 分类 | 导出 |
| --- | --- | --- |
| `persistent-memory` | 领域模型 | `MAX_MEMORY_CONTENT_LENGTH`、`createMemory`、`updateMemory`、`archiveMemory`、`isMemoryExpired`、`readMemoryTopicKey`、`ArchiveMemoryOptions`、`Memory`、`MemoryType`、`MemoryStatus`、`MemorySource`、`MemorySessionKind`、`CreateMemoryInput`、`UpdateMemoryInput` |
| `persistent-memory` | 应用服务 | `MemoryService`、`MemoryWriter`、`MemoryWriteTransactionError`、`MemoryRetriever`、`MemoryCandidate`、`MemoryWriteResult`、`MemoryWriterOptions`、`NearDuplicateOptions`、`NearDuplicateStrategy`、`ArchiveExpiredOptions`、`ArchiveExpiredResult`、`CreateMemoryCommand`、`UpdateMemoryCommand`、`MemoryServiceOptions`、`MemoryRetrieverOptions`、`RetrieveMemoriesOptions`、`MemoryRetrievalResult` |
| `persistent-memory` | 排序 | `TopicMemoryRanker`、`EmbeddingMemoryRanker`、`EmbeddingMemoryRankerOptions`、`HybridMemoryRanker`、`HybridMemoryRankerOptions`、`RankedMemory`、`MemoryRankQuery` |
| `persistent-memory` | 端口 | `MemoryStore`、`MemoryListOptions`、`MemorySearchOptions`、`MemoryRanker`、`EmbeddingProvider`、`EmbeddingRequest`、`EmbeddingCache`、`EmbeddingCacheEntry` |
| `persistent-memory/adapters` | 文件存储 | `FileMemoryStore`、`FileMemoryStoreOptions`、`FileEmbeddingCache`、`FileEmbeddingCacheOptions`、`FileWriteQueue` |
| `persistent-memory/adapters` | 嵌入 | `SiliconFlowEmbeddingProvider`、`SiliconFlowEmbeddingError`、`SiliconFlowEmbeddingOptions` |

`MemoryService.search()` 走存储的本地确定性文本搜索（中文整段 + 二元组、英文词）；
`MemoryRetriever.retrieve()` 走可替换的排序器，适合「按当前输入取相关记忆」。

## 本地优先与外发脱敏

本包不读取任何环境变量，默认纯本地运行（`TopicMemoryRanker` 无需外部密钥）。需要启用远程语义嵌入时，由宿主显式构造 `SiliconFlowEmbeddingProvider` 并注入；可通过 `redactBeforeEmbed` 钩子在正文发往第三方 `/embeddings` 接口前剔除密钥、令牌或敏感路径。

每条记忆最多 1000 字符会发送到嵌入接口；未注入 `FileEmbeddingCache` 时向量只缓存在进程内，注入后按 `contentHash + model + dimension` 持久化到 `<dataDir>/memories/.cache/embeddings.json`（派生加速层，可丢弃重建）。

## 演进状态

[PLAN.md](PLAN.md) 规划的阶段 1（混合检索与本地派生缓存）、阶段 2（写入演化链、近似度查重、过期生命周期与跨文件事务锁）与阶段 3（`"."` / `"./adapters"` 双入口拆分、环境变量下沉宿主层与外发脱敏钩子）均已完成。

## 发布（维护者）

```bash
pnpm typecheck && pnpm test && pnpm build
pnpm pack --dry-run
npm publish --registry https://registry.npmjs.org/ --access public
```

默认 registry 可能是镜像；发布时必须显式指定 npmjs。

## 许可

自有代码 MIT，来源与改动说明见 [NOTICE.md](NOTICE.md)。
