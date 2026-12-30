# retrieval-evaluator

通用记忆与文档检索评测工具（版本 `0.1.0`）。不依赖 `app/` 或第三方运行时包，依赖 Node >= 22.18 原生 TypeScript 类型剥离直接运行。

## 双入口契约

- **库入口（`exports["."]` → `src/index.ts`）**：零副作用，仅导出 `RetrievalEvaluator`、`RetrievalEvaluatorError` 与 TypeScript 类型。
- **进程入口（`exports["./entry"]` → `src/main.ts`）**：与库入口共享实现；所有路径参数必须为绝对路径；JSON 输出均携带 `schemaVersion: 1`。

## CLI 用法

```bash
node src/main.ts validate --dataset <绝对路径> [--json]
node src/main.ts run --dataset <绝对路径> [--k 1,3,5] [--label <名称>] [--out <绝对路径>] [--json]
node src/main.ts compare --before <绝对路径> --after <绝对路径> [--json]
```

退出码：`0` 成功，`2` 参数或路径错误（如传入相对路径），`3` 文件或运行失败。

## 库 API 示例（接入真实检索器避免算法漂移）

```ts
import { RetrievalEvaluator } from "./src/index.ts";

const evaluator = new RetrievalEvaluator({ ks: [1, 3, 5] });
const report = await evaluator.evaluate(dataset, [
  evaluator.createLexicalBaselineStrategy(),
  {
    name: "my-retriever",
    retrieve: async (query, _corpus, { k }) => myRetriever.search(query.query, k),
  },
]);
console.log(evaluator.formatReport(report));
```

## 变更记录

- `0.1.0`：从 `app/scripts/compare-retrieval.mjs` 抽离通用检索评测内核，支持 Recall@K、Precision@K、NDCG@K、MRR、违禁召回、延迟分位统计与多策略/报告对比。

## 已知限制

- CLI 的 `run` 命令内置离线词法基线，不内置向量模型 API 请求；若需对比真实云端嵌入/混合检索器，请由宿主通过库 API 注入 `RetrievalStrategy` 或在数据集 JSON 的 `strategyRuns` 字段中传入预捕获命中结果。
