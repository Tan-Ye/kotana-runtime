# persistent-memory 构造改进与演进计划

> 状态：**阶段 1、阶段 2、阶段 3 已全部完成**；当前已落地能力以 [README.md](README.md) 与 [CHANGELOG.md](CHANGELOG.md) 为准。
> 适用目录：`packages/persistent-memory/`
> 遵循规范：仓库 [AGENTS.md](../../AGENTS.md) 与 [工具与领域包 API 暴露规范](../../docs/TOOLS_API.md)。

本文整理 `persistent-memory` 在 `0.1.0` 基线上的构造改进思路，按优先级拆分为三个可独立实施、独立验证的阶段。每个阶段均遵守「原始 JSON 文件是事实来源、索引与缓存只能是派生数据、旧 schema 向后兼容」的数据原则。

---

## 1. 当前基线与核心问题

`0.1.0` 已具备清晰的领域/端口/适配器分层、单条记忆 JSON 原子写入、本地主题词排序、SiliconFlow 嵌入排序与失败降级能力，但在长期运行与架构规范对齐上存在四类问题：

| 维度 | 当前构造方式 | 暴露的问题 |
| --- | --- | --- |
| 检索质量 | 嵌入与词项仅为主备关系；过滤仅判断 `score > 0`；无命中时无差别退回全部结果 | 稠密向量无关文本余弦分通常也在 `0.2~0.4`，`score > 0` 几乎不过滤噪音；精确字面/标签匹配未与语义互补；缺少时间衰减与分类权重；`recentOnMiss` 易注入无关旧记忆 |
| 存储与缓存 | 一条记忆一个 JSON 文件；向量仅缓存在进程内，不落盘 | 每次重启后首次语义检索全量重算所有 `active` 记忆的嵌入（冷启动风暴、延迟与配额浪费）；长期积累大量小文件后，每次全目录扫描解析 I/O 放大 |
| 写入与演化 | 精确「分类 + 正文」去重；精确「同主题键」直接归档旧结论；无替代链；`FileWriteQueue` 保护单文件写入 | 上游大模型抽取措辞/主题键漂移会导致近似重复与跨主题冲突；旧结论被覆盖归档后不可追溯；跨文件「查重 → 新建 → 归档」缺少事务级临界区保护；缺少短文本原子化约束与过期衰减 |
| 包边界规范 | 根入口 `"."` 同时导出领域、存储与网络适配器；内置 `loadEmbeddingConfig` 默认启用远程 SiliconFlow | 未按 [TOOLS_API.md](../../docs/TOOLS_API.md) 拆分 `"."` 与 `"./adapters"`；环境变量读取与默认外发云端嵌入违背「显式传入 + 本地优先」定位；外发嵌入缺少脱敏钩子 |

---

## 2. 分阶段改进方案

### 阶段 1（高优先）：检索质量提升与本地派生缓存（已完成）

> 完成状态：已于 2026-12-24 落地实现并通过验证（`tsc --noEmit`、`tsc -p tsconfig.build.json`、`vitest run` 11 个测试文件 / 67 条测试全部通过，`app/` 类型检查与 `runtime-service` / `create-runtime` 测试通过）。
> 核对说明：代码检查确认 `EmbeddingMemoryRanker` 原已内置 `minScore`（默认 `0.35`）与 L1 内存缓存；本阶段在其基础上补齐了 `MemoryRetriever` 阈值/兜底白名单、`HybridMemoryRanker`、`EmbeddingCache` + `FileEmbeddingCache` L2 持久化缓存、`FileMemoryStore` 元数据校验快照，以及 `app/` 运行时装配。

目标：消除重启冷启动嵌入风暴，显著降低无关记忆误召回，提高精确词项与语义的联合命中率。

#### 1.1 相关性阈值与安全兜底

- **引入 `minScore` 门槛**：
  - `RetrieveMemoriesOptions` 增加可选 `minScore?: number`；同时允许各 `MemoryRanker` 声明与自身分值分布匹配的默认门槛（例如本地词项排序默认 `> 0`，稠密嵌入排序默认设定合理余弦阈值，而非 `> 0`）。
  - 低于阈值的条目判定为未命中，不再进入最终召回列表。
- **细化 `recentOnMiss` 兜底策略**：
  - 支持在未命中时仅按允许的分类白名单（如 `fallbackTypes?: readonly MemoryType[]`，典型为常驻偏好/核心事实）兜底，避免把临时事件或按天生成的活动记忆塞进无关对话。

#### 1.2 混合检索（Hybrid Search）与时效加权

- **常态混合而非仅故障降级**：
  - 新增混合排序器（如 `HybridMemoryRanker`），组合语义相似度与本地词项/标签匹配（采用 RRF 或可配置加权融合），让专有名词、路径、软件名、配置键等字面特征与语义特征互补。
  - 嵌入提供方不可用或报错时，仍通过 `MemoryRetriever` 自动退化为纯 `TopicMemoryRanker` 并标记 `degraded`。
- **时间新鲜度与分类权重**：
  - 在最终融合打分中叠加温和的时间衰减因子（基于 `updatedAt`）与按 `MemoryType` 的优先级权重，使近期更新的核心偏好优于陈旧上下文。

#### 1.3 本地派生向量缓存与轻量元数据索引

- **派生向量缓存落盘**：
  - 在 `<dataDir>/memories/` 同级或缓存子目录（如 `<dataDir>/memories/.cache/embeddings.json` 或分片文件）持久化派生向量缓存。
  - 缓存条目绑定 `{ memoryId, contentHash, model, dimension, vector, updatedAt }`。
  - 检索时优先命中缓存，仅对新增、正文变更或模型/维度变化的记忆调用 `EmbeddingProvider`。
  - **可丢弃重建原则**：缓存文件缺失、JSON 损坏、schema 不匹配或切换嵌入模型时，不阻断检索，直接丢弃并增量重建；原始 `memories/*.json` 始终是唯一事实来源。
- **轻量元数据快照 / 内存索引**：
  - 在 `FileMemoryStore` 内部维护受控的内存快照或派生索引（随 `save` / `delete` 同步更新，必要时校验目录变更），避免高频 `list` / `search` / `retrieve` 反复全量读取并解析数百上千个小 JSON 文件。

---

### 阶段 2（中优先）：写入演化、事务一致性与生命周期（已完成）

> 完成状态：已于 2026-12-25 落地实现并通过验证（`tsc --noEmit`、`tsc -p tsconfig.build.json`、`vitest run` 11 个测试文件 / 76 条测试全部通过，`app/` 类型检查与 5 个记忆相关测试文件 / 37 条测试通过）。

目标：防止长期运行后的记忆膨胀与近似重复，让记忆更替可审计、可回溯，消除复合写入竞态。

#### 2.1 `MemoryWriter` 近似度查重与冲突检测

- 在现有「精确正文去重 + 精确主题键归档」之前/之外，增加可选的高阈值近似度检测（支持本地词项相似度与可选嵌入余弦高阈值，如 `>= 0.88`）。
- 命中高度近似条目时，根据策略选择跳过重复写入、合并标签/更新时间，或标记为潜在冲突供更新替换，减少因模型抽取措辞微调造成的冗余堆积。

#### 2.2 领域模型演化链与生命周期字段（向后兼容）

- 在 `Memory` 领域模型中新增**可选字段**（保持对现有 `schemaVersion: 1` 文件的无损读取）：
  - `topicKey?: string`：显式记录归属主题键，使同主题更替规则可检视、可检索；
  - `supersedes?: string` / `supersededBy?: string`：记录新旧结论的替代链指针，避免单次误抽取静默覆盖旧偏好后无法回溯；
  - `expiresAt?: string`：可选过期时间，区分长期稳定记忆（偏好、核心事实）与短期临时记忆（阶段状态、按天活动摘要），过期条目默认不参与活跃召回。

#### 2.3 跨文件复合写入的事务级串行化

- 将 `MemoryWriter` 的复合流程（「读取查重 → 写入新记忆 → 归档旧记忆」）整体包裹在同一 `FileWriteQueue` 临界区内，而非仅保护单次文件 `save`。
- 明确中途失败时的恢复与一致性语义：若新建成功但归档旧条目失败，返回显式错误并记录未完成状态，避免并发抽取在同一主题键下悄然产生多条 `active` 冲突记忆。

#### 2.4 单条长度约束与截断闭环

- 在领域层或写入层明确单条记忆的建议/上限长度（契合嵌入接口当前 1000 字符上限），引导上游抽取保持“单条原子短事实”，避免长文本后半段在嵌入时被静默截断而漏召回。
- 为后续周期性记忆整合（合并、去重、归档过期短期记忆）预留清晰的应用服务接口，不把模型抽取逻辑耦合进本包。

---

### 阶段 3（低优先）：包边界与仓库规范对齐（已完成）

> 完成状态：已于 2026-12-25 落地实现并通过验证（`persistent-memory` 10 个测试文件 / 72 条测试通过，`companion-presence` / `usage-metering` / `watch-dispatch` / `app` 类型检查通过，`app/` 6 个记忆与配置相关测试文件通过）。

目标：使 `persistent-memory` 与 `companion-presence`、`data-backup`、`runtime-doctor` 等后续领域包保持一致的契约风格。

#### 3.1 拆分 `"."` 与 `"./adapters"` 双导出入口

- 按 [TOOLS_API.md](../../docs/TOOLS_API.md) 规范调整 `package.json` 的 `exports`：
  - `persistent-memory`（`"."`）：只导出零副作用的领域模型、端口接口、纯函数与应用服务（`MemoryService`、`MemoryWriter`、`MemoryRetriever`、`TopicMemoryRanker`、`EmbeddingMemoryRanker`、`HybridMemoryRanker` 等）。
  - `persistent-memory/adapters`（`"./adapters"`）：导出具体 I/O 与外部协议适配器（`FileMemoryStore`、`FileWriteQueue`、`SiliconFlowEmbeddingProvider` 及派生缓存适配器），仅供宿主装配层引入。
- 迁移期可在文档与 `CHANGELOG.md` 中说明兼容过渡或主版本升级策略，避免静默破坏 `app/` 与外部调用方。

#### 3.2 环境变量配置下沉与本地优先默认姿态

- 将 `loadEmbeddingConfig`（及其默认的 `KOTANA_EMBEDDING_*` 环境变量读取逻辑）从包核心职责中剥离，下沉到宿主 `app/` 的配置解析层；本包适配器仅接受调用方显式传入的构造参数。
- 明确“本地优先”默认姿态：不配置外部 `EmbeddingProvider` 时默认使用纯本地排序，不再在未显式关闭时因缺少云端 Key 报错。

#### 3.3 外发嵌入前的脱敏钩子

- 为远程 `EmbeddingProvider` 或 `EmbeddingMemoryRanker` 提供可选的文本预处理/脱敏钩子（例如 `redactBeforeEmbed?: (text: string) => string`），允许宿主在将私人记忆正文发往第三方 `/embeddings` 接口前剔除密钥、令牌或敏感路径片段。

---

## 3. 兼容性与验收约束

实施上述任意阶段时，必须遵守以下边界：

1. **旧数据兼容**：已有 `<dataDir>/memories/*.json`（`schemaVersion: 1`）必须无需手工迁移即可直接读取；新增字段全部为可选字段。
2. **事实来源唯一**：派生向量缓存和元数据索引只作为加速层，删除 `.cache/` 目录后系统仍能从 `memories/*.json` 完整恢复。
3. **损坏不静默吞掉**：原始记忆文件损坏仍必须显式报错；只有派生缓存损坏时才允许告警并自动重建。
4. **单阶段验收**：每个阶段拆分为独立模块开发，补齐对应单元测试、类型检查与 `README.md` / `CHANGELOG.md` 同步更新，不跨阶段混改。
