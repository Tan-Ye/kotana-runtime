# task-analyzer

> 相关规范：[工具 API 暴露规范](../../docs/TOOLS_API.md)

## 项目定位

无模型依赖的规则任务预分析器：分析派活任务文字，输出任务类型、复杂度、参考岗位与验收建议；纯规则实现，不调用模型。

负责：

- 按关键词规则识别任务类型（如编码、文档写作、研究分析）；
- 估计复杂度，给出参考岗位与验收建议；
- 额外输出 `actionable` 布尔字段（`schemaVersion: 1` 向后兼容增量字段）：标记文本是否包含明确的动作或交付目标（纯 `key:value` 键值串或无信号短文本为 `false`，并在 `risks` 中提示可能属于对话上下文而非独立任务）；
- 同时提供零副作用的 `TaskAnalyzer` 库入口（`"."`）与 `./entry` 独立进程入口（`src/main.js`）。

不负责：

- 不执行任务，也不选择或调用 agent；
- **不决定能力路由**（路由由 `app/` 的能力表与执行者状态决定，本工具输出的岗位仅用于展示与验收参考）；
- 不访问网络，不读写运行数据。

与其他子项目：

- 由 `app/` 以 workspace 依赖调用；`/analyze` 直接展示结果，`/task` 准备阶段将其作为辅助信息随工单展示。

## 库接口

```js
import { TaskAnalyzer } from "task-analyzer";

const analyzer = new TaskAnalyzer();
const analysis = analyzer.analyze("修复登录页表单校验并补充单元测试");
```

## 命令行

```bash
node src/main.js analyze [--json] [--text <任务文本>]
# 不传 --text 时从 stdin 读取
```

## 开发与测试

```bash
pnpm --filter task-analyzer test
```

要求 Node.js >= 22（纯 JS ESM，无构建步骤）。自有代码 MIT。
