# agent-scanner

> 相关规范：[工具 API 暴露规范](../../docs/TOOLS_API.md)

## 项目定位

检测本机可用的 CLI 智能体、桌面客户端与本地模型服务，提供安全健康巡检；`invoke` 在调用方取得用户确认后真实调用一次 agent。

负责：

- `scan()`：扫描 PATH 上的 CLI 智能体（如 dsh、Claude Code、Antigravity、豆包）、已安装桌面客户端（仅展示）与本地模型服务端点，并做安全连接测试（仅查版本/帮助/元数据，不发起模型对话）；
- `health()`：结合版本要求输出每个已接入 agent 的健康状态与可读巡检报告；
- `invoke(id, options)`：在调用方取得用户确认后真实调用一次 agent，返回输出、耗时与失败原因。

不负责：

- 不安装、不配置、不升级任何 agent；
- 不做任务路由或能力判断，不决定派给谁（属于 `app/` 的消息路由侧）；
- 不保存 agent 岗位（由 `app/` 的 `FileAgentRoleStore` 负责）；
- 不扫描可调用软件（由 `software-scanner` 负责）；
- 不发起常规模型对话。

与其他子项目：

- 由 `app/` 以 workspace 依赖调用；`/agents` 与设置中心 Agents 页的数据来自这里，`AgentCliExecutor` 用 `invoke` 真实调用 Claude Code、Antigravity 与豆包。
- `AgentScanner` 是零副作用库入口（`"."`），`./entry`（`src/main.ts`）是独立进程入口。

## 库接口

```ts
import { AgentScanner } from "agent-scanner";

const scanner = new AgentScanner();
const scanResult = await scanner.scan({ includeServices: true, timeoutMs: 3_000 });
const healthResult = await scanner.health();
// 仅在取得用户显式确认后调用：
const invokeResult = await scanner.invoke("dsh", { text: "回复 ok", timeoutMs: 30_000 });
```

## 命令行

```bash
node src/main.ts scan [--json] [--no-services] [--timeout <毫秒>]
node src/main.ts invoke --id <agent-id> [--text <文本>] [--json] [--timeout <毫秒>]
```

## 开发与测试

```bash
pnpm --filter agent-scanner typecheck
pnpm --filter agent-scanner test
```

要求 Node.js >= 22.18（原生类型剥离运行 `.ts`，无构建步骤）。自有代码 MIT。
