# 第一阶段本地边界验收

日期：2026-11-22

## 自动验收

在仓库根目录执行：

```powershell
node_modules/.bin/tsc.cmd --noEmit
node_modules/.bin/vitest.cmd run
node_modules/.bin/tsc.cmd -p tsconfig.build.json
node dist/cli/entry.js help
```

通过标准：

- TypeScript 类型检查成功。
- 全部测试通过。
- 构建成功并生成 `dist/cli/entry.js`。
- 顶层 CLI 输出 `kotana cli` 和 `kotana help` 用法。

## 文件写入队列

- 会话、记忆、Runtime 状态和运行日志使用 `FileWriteQueue`。
- 同一 Runtime 内的写操作按提交顺序执行。
- 单个写操作失败后，后续写操作仍可执行。
- 原子 JSON 写入继续使用临时文件加替换，日志追加按队列串行化。

对应测试：

- `tests/adapters/persistence/file-write-queue.test.ts`
- 现有文件存储和日志测试

## 工具调用边界

- 未注册工具：返回 `TOOL_NOT_FOUND`。
- 参数不符合注册时 Schema：返回 `INVALID_ARGUMENTS`，处理函数不会执行。
- 未获授权的能力：返回 `PERMISSION_DENIED`，处理函数不会执行。
- 超过默认或工具专属超时：返回 `TIMEOUT`，并向工具发出 abort 信号。
- 外部 `AbortSignal` 取消：返回 `CANCELLED`，并向工具发出 abort 信号。
- 调用开始前已经取消：处理函数不会执行。
- 工具权限默认只有 `safe`；文件、网络和进程能力必须显式配置。

对应测试：

- `tests/adapters/skills/in-memory-tool-dispatcher.test.ts`
- `tests/adapters/skills/in-memory-skill-registry.test.ts`

注意：工具取消是协作式取消。Runtime 能够停止等待并发出信号，但不能强制终止已经运行的任意 JavaScript 函数；未来的 Rust 或系统工具必须在进程边界自行实现取消和权限校验。

## CLI 验收

构建后：

```powershell
node dist/cli/entry.js help
node dist/cli/entry.js cli --help
```

安装或链接包后使用：

```powershell
kotana help
kotana cli
```

开发工作区也可以使用：

```powershell
pnpm kotana cli
```

`.env` 中的 `KOTANA_API_KEY` 只用于进程内 DeepSeek 请求，不进入会话、记忆和运行日志。

## 流式交互终态

- 外部 AbortSignal 取消时，Runtime 抛出稳定的 `RuntimeCancellationError`。
- 取消不会把未收到 `completed` 的部分 assistant 文本写入会话；已经保存的用户、assistant 和 tool 消息保持不变。
- 取消记录为 `run.cancelled`，中途异常记录为 `run.failed`。
- 终态日志包含 `partialTextLength`、工具轮次和当前消息数量，便于 UI 恢复和审计。
- 调用方提前关闭异步迭代器时记录 `reason: consumer_closed`。
