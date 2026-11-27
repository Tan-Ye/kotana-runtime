# 管家编排：派活链路

## 定位

Kotana 不再自己执行动作。它的循环是：

```text
任务 → 判断派给谁 → 生成工单 → 派发 → 等结果 → 验收 → 汇报
```

具体细则是 `docs/steward/` 下的五份契约（任务来源、能力目录、工单、验收与汇报、凭据与权限）。本文只记录**已经落进代码的那部分**。

## 代码结构

```text
src/ports/agent-executor.ts                下属执行者端口（AgentTask / AgentEvent / AgentResult）
src/adapters/execution/dsh-headless-executor.ts  把工单交给 dsh headless，解析 NDJSON 事件
src/application/steward-service.ts         派活编排：submit / dispatch / buildWorkOrder / buildSpeech
src/application/runtime-facade.ts          facade.dispatchTask()，SDK 与界面共用
src/cli/main.ts                            CLI 命令 /task <要做的事>
```

### 端口

```ts
interface AgentTask {
  readonly id: string;
  readonly prompt: string;   // 完整工单正文
  readonly cwd: string;      // 下属在哪个工作区干活
  readonly timeoutMs?: number;
}

interface AgentResult {
  readonly outcome: "done" | "failed" | "needs-approval" | "timed-out";
  readonly text: string;
  readonly events: readonly AgentEvent[];
  readonly exitCode: number | null;
  readonly durationMs: number;
}

interface AgentExecutor {
  run(task: AgentTask, onEvent?: (event: AgentEvent) => void): Promise<AgentResult>;
}
```

`AgentExecutor.run()` 必须自己处理超时与失败，永不抛异常——调度层只认 `outcome`。

### dsh headless 适配器

`DshHeadlessExecutor` 用 `dsh headless --json -` 起子进程，工单走 stdin，逐行读 NDJSON：

```ts
spawn(command, ["headless", "--json", "-"], {
  cwd: task.cwd,
  env,
  shell: process.platform === "win32",
  windowsHide: true,
});
child.stdin?.end(task.prompt, "utf8");
```

判读规则（`classifyHeadlessResult`）：

1. 超时优先 → `timed-out`（Windows 用 `taskkill /T /F /PID` 杀进程树）
2. 看最终回复第一行：`需要授权` → `needs-approval`；`未完成` → `failed`；`完成` → 继续判断
3. `final.reason === "completed"` → `done`，否则 `failed`

注意 `dsh headless` 的退出码恒为 0，成败只能从输出里判断。

### 编排服务

- `submit({ text, source, context })`：把入口任务规范化成 `StewardTask`，`priority` 默认 `user=0 / watch=1 / schedule=2`。
- `dispatch(task, onEvent?)`：拼工单 → 调执行器 → 验收 → 生成汇报。
- `buildWorkOrder(task)`：工单固定三段——人格摘要、任务原文与上下文、汇报要求（第一行必须是 `完成／未完成／需要授权`）。
- `buildSpeech(result)`：done →「干完了：X」、failed →「没干成：原因」、needs-approval →「这项需要你点头：X」、timed-out →「到时间没干完，我先把它停了。」

## 已验证的行为

| 项 | 实测 |
| --- | --- |
| 简单问答 | 6.3 s，exit 0 |
| 写文件并读回 | 11.1 s，内容正确 |
| 读到不存在的文件 | 7.3 s，正常汇报失败 |
| 越界写工作区外 | 13.7 s，fail-closed，文件未创建，`sandbox escalation ... no approval channel is available` |
| `--session-id` 续接 | 4.9 s，记得上一轮内容 |
| CLI `/task` 端到端 | 8 s，`[结论] done（8 秒）` |

单次派活约 7k tokens（其中 5–7k 命中缓存）。

## 四个约束

1. **凭据**：`dsh headless` 不共享桌面 GUI 的凭据，必须 `DEEPSEEK_API_KEY` 在环境里；否则报 `MISSING_CREDENTIAL`。
2. **危险操作 fail-closed**：没有审批通道时，需要升级权限的操作直接拒绝。下属会回「需要授权」，由管家向上报。
3. **退出码不可信**：成败看 `final.reason` 与回复第一行。
4. **cwd 必须显式给**：headless 在工作目录里跑，不传就用启动目录。

## 还没做

- 界面里的派活入口（只有 CLI `/task`）。
- watch 规则命中后自动派单（现在 watch 只弹通知）。
- 派发记录落盘（汇报只在当次返回，不写文件）。
- 通过 dsh-pet 说话（Kotana 作为客户端调它的 HTTP 路由 `ROUTE_SEGMENT = /dsh-pet-7340`，与桌面窗口共用同一份路由处理，功能一致）。
