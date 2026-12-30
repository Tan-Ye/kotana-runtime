# dialog-evaluator

通用对话、提示词与回归评测工具（版本 `0.1.0`）。不依赖 `app/` 或第三方运行时包，依赖 Node >= 22.18 原生 TypeScript 类型剥离直接运行。

## 双入口契约

- **库入口（`exports["."]` → `src/index.ts`）**：零副作用，仅导出 `DialogEvaluator`、`DialogEvaluatorError` 与 TypeScript 类型。
- **进程入口（`exports["./entry"]` → `src/main.ts`）**：与库入口共享实现；所有路径参数必须为绝对路径；JSON 输出均携带 `schemaVersion: 1`。

## CLI 用法

```bash
node src/main.ts validate --scenarios <绝对路径> [--json]
node src/main.ts run --scenarios <绝对路径> [--label <名称>] [--out <绝对路径>] [--json]
node src/main.ts compare --before <绝对路径> --after <绝对路径> [--json]
```

退出码：`0` 成功，`2` 参数或路径错误（如传入相对路径），`3` 文件或运行失败。

## 库 API 示例

```ts
import { DialogEvaluator } from "./src/index.ts";

const evaluator = new DialogEvaluator({ baseTime: "2026-12-01T09:00:00.000Z" });
const report = await evaluator.evaluate(scenarios, {
  label: "v1",
  timeoutMs: 15_000,
  complete: async ({ systemPrompt, messages, signal }) => myModel(systemPrompt, messages, signal),
});
console.log(evaluator.formatSummary(report));
```

## 变更记录

- `0.1.0`：从 `app/scripts/eval-dialog.ts` 抽离通用评测内核，延续 `EVAL-001~004` 规则，新增场景校验、异步回调超时/取消与独立 CLI。

## 已知限制

- CLI 的 `run` 命令不内置任何云端模型适配器或读取环境变量密钥，仅执行提示词与预计算回答断言；在线模型调用需由宿主通过库 API 的 `complete` 回调注入。
