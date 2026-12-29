# usage-metering

> 相关规范：[工具与领域包 API 暴露规范](../../docs/TOOLS_API.md)

## 项目定位

从 `kotana-runtime` 中拆出的独立 TypeScript 包，负责「模型调用与派活的成本可见性」：

- 用量记录：模型调用记录 provider、模型名、渠道、会话、耗时与 token；Provider 未返回 usage 时明确标记 `unknown`
- 派活记录：记录实际执行 agent、耗时、终态与是否发生能力路由降级
- 按天落盘：明细写入 `<dataDir>/usage/usage-YYYY-MM-DD.jsonl`，按保留天数滚动清理
- 聚合：今天与近 7 天的调用次数、token、渠道分布、模型分布与 agent 分布
- 费用估算：按用户配置的模型单价（每百万 token）换算金额；未配置或 usage 不完整时只给次数与 token，并说明原因
- 导出：按时间范围导出原始 JSONL
- 月度预算硬控（Stage 3）：支持默认 ¥100 月度上限、7 类参考配比、五段水位判定（`normal` / `warning` / `throttle` / `chat_only` / `exhausted`）、请求前同步临界区原子预留防并发超支、真实 `usage` 结算退差额、失败/缺 `usage` 保守保留、前置配置缺失全额释放、跨自然月自动重置与重启精确恢复

不负责：

- 不调用模型、不决定派活、不读写 `KOTANA_DATA_DIR`；`dataDir`、时间、单价与记录必须由调用方显式传入。
- 不依赖 `app/` 或任何兄弟仓库；运行时只用 Node 内置模块（支持通过 `WriteQueue` 端口注入宿主共享写入队列）。
- 不提供界面；展示由值班台负责，Runtime 只装配并暴露接口。

与 `app/` 的关系：

- `app/` 通过 workspace 依赖引用本包，把 `Provider` 包装成计量 Provider，并在派活终态记录用量。
- `app/src/adapters/usage/metered-provider.ts` 只负责读取 Provider 请求元数据与响应 usage，调用本包的 `UsageService`。
- 值班台通过 `WebConsoleService` 读取 `usage.summary` / `usage.export`，不直接读文件。

## 目录结构

```text
src/
  domain/        用量记录、单价、聚合、费用视图与月度预算的领域模型
  ports/         用量存储、单价存储与预算配置/账本存储端口
  application/   UsageService（记录/聚合/导出/单价）与 BudgetService（原子预留/结算/水位）
  adapters/
    persistence/ 按天 JSONL 用量存储、usage-pricing.json 单价存储、budget/ 月度配置与账本存储
  index.ts       稳定的库入口（领域/端口/用例）
  adapters.ts    适配器入口（供宿主装配）
tests/           领域、服务、预算、文件存储与滚动清理测试
```

依赖方向：

```text
adapters → ports/domain
application → ports/domain
```

## 公开 API

`usage-metering`（稳定入口，副作用为零）：

| 分类 | 导出 |
| --- | --- |
| 用量记录 | `UsageRecord`、`ModelCallUsageRecord`、`DispatchUsageRecord`、`UsageChannel`、`createModelCallUsageRecord`、`createDispatchUsageRecord`、`parseUsageRecord`、`localDateKey` |
| 单价 | `UsagePricing`、`ModelPrice`、`DEFAULT_USAGE_PRICING`、`updateUsagePricing`、`findModelPrice`、`calculateCost` |
| 聚合 | `UsageSummary`、`UsageWindow`、`UsageTotals`、`UsageChannelRow`、`UsageModelRow`、`UsageAgentRow`、`UsageCostView`、`aggregateUsage` |
| 端口 | `UsageStore`、`UsageRange`、`PricingStore`、`BudgetConfigStore`、`BudgetLedgerStore`、`UsageStoreError`、`WriteQueue` |
| 用例 | `UsageService`、`DEFAULT_USAGE_RETENTION_DAYS`、`RecordModelCallInput`、`RecordDispatchUsageInput`、`UsageExportResult`、`BudgetService`、`BudgetStatusSnapshot`、`BudgetReserveResult` |
| 月度预算 | `BudgetConfig`、`BudgetCategory`、`BUDGET_CATEGORIES`、`BUDGET_CATEGORY_LABELS`、`DEFAULT_BUDGET_CONFIG`、`BudgetWaterline`、`BudgetLedgerRecord`、`evaluateWaterline`、`evaluateBudgetPolicy`、`estimateConservativeCost`、`updateBudgetConfig` |

`usage-metering/adapters`（仅供装配层使用）：

| 分类 | 导出 |
| --- | --- |
| 文件存储 | `FileUsageStore`、`FilePricingStore`、`FileBudgetConfigStore`、`FileBudgetLedgerStore` |

## 数据文件

```text
<dataDir>/usage/usage-YYYY-MM-DD.jsonl  每行一条模型调用或派活记录（本地日期分文件，默认保留 30 天）
<dataDir>/usage-pricing.json            { schemaVersion, type: "usage-pricing", currency, models }
<dataDir>/budget/config.json            { schemaVersion, type: "usage-budget-config", monthlyLimit, currency, allocations, fallbackPricing, thresholds }
<dataDir>/budget/ledger-YYYY-MM.jsonl   每行一条月度预算结算记录（按本地自然月独立持久化，不受 30 天日清理影响）
```

模型调用示例：

```json
{"schemaVersion":1,"kind":"model.call","id":"...","at":"2026-12-09T10:00:00.000Z","date":"2026-12-09","provider":"deepseek","model":"deepseek-chat","channel":"qq","sessionId":"...","purpose":"chat","durationMs":1234,"promptTokens":1200,"completionTokens":300,"totalTokens":1500,"usageStatus":"known"}
```

Provider 没有返回 usage 时不会写 token 字段，而是：

```json
{"schemaVersion":1,"kind":"model.call","id":"...","at":"...","date":"...","provider":"fake","model":"fake","channel":"cli","durationMs":12,"usageStatus":"unknown"}
```

派活示例：

```json
{"schemaVersion":1,"kind":"dispatch","id":"dispatch-...","at":"...","date":"...","agentId":"dsh","agentName":"dsh","durationMs":42000,"degraded":false,"status":"completed"}
```

## 聚合口径

- `today`：本地时间当天 00:00 到当前时刻。
- `last7Days`：包含今天的 7 个本地日历日。
- token 总量只累加 Provider 真实返回的数字；`usageStatus` 为 `unknown` 或 `partial` 的调用单独计数。
- `byChannel` 统计模型调用；`byModel` 统计模型名；`byAgent` 统计派活，`degraded` 来自能力路由是否发生降级。
- 费用只在「已配置单价、所有调用 usage 完整、所有模型都有单价」时给出金额；否则 `amount: null` 并写 `reason` 与 `unpricedModels`。

## 滚动清理

`UsageService` 默认保留 30 个日历日（含今天）。每次记录时，同一实例每个本地日期最多执行一次清理；`FileUsageStore.cleanup()` 只删除保留期之外的整日文件，不重写仍保留的记录。

## 用法

```ts
import { UsageService } from "usage-metering";
import { FilePricingStore, FileUsageStore } from "usage-metering/adapters";

const usageService = new UsageService({
  store: new FileUsageStore({ dataDir }),
  pricingStore: new FilePricingStore({ dataDir }),
});

await usageService.recordModelCall({
  provider: "deepseek",
  model: "deepseek-chat",
  channel: "cli",
  durationMs: 850,
  usage: {
    inputTokens: 500,
    outputTokens: 120,
  },
});

const summary = await usageService.summary();
```

## 开发

```bash
pnpm install
pnpm --filter usage-metering typecheck
pnpm --filter usage-metering test
pnpm --filter usage-metering build
```

要求 Node.js >= 22。

## 测试覆盖

- `tests/domain/usage.test.ts`：缺 usage 的 unknown、部分 usage、日期键、记录校验与可选认知分级字段兼容解析。
- `tests/domain/budget.test.ts`：预算配置校验、等比缩放、五段水位阈值边界、政策矩阵、兜底单价保守估算与账本记录校验。
- `tests/domain/aggregate.test.ts`：按渠道/模型/agent 聚合、未配置单价、usage 不完整、金额计算。
- `tests/adapters/persistence/file-usage-store.test.ts`：按天写入、范围读取、损坏行报错、滚动清理、导出。
- `tests/application/usage-service.test.ts`：记录写入、聚合、导出、单价读写与清理触发。
- `tests/application/budget-service.test.ts`：请求前原子预留、并发防超支、真实结算退差额、失败/缺 usage 保守保留、released 释放、跨自然月重置与重启精确恢复。

## 许可

自有代码 MIT。
