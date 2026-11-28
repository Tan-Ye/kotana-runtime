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

## 执行边界（派活）

- Runtime 自身不再提供工具调度：`ToolDispatcher`、`SkillRegistry`、命令审批器已在瘦身第 2 批移除。
- 需要读写文件或跑命令时，派给 `dsh headless`，由它按自己的沙箱规则执行。
- 越出工作区的操作在 headless 里 fail-closed，原文：`sandbox escalation to "danger-full-access" requires approval, but no approval channel is available`，文件不会被创建。
- 命令执行只剩记忆命令（`memory.create` / `memory.update` / `memory.archive`），直接执行、不弹审批，失败记为 `command.failed`。
- 派活结果由 `classifyHeadlessResult()` 归为 done / failed / needs-approval / timed-out。

对应测试：

- `tests/adapters/execution/dsh-headless-executor.test.ts`
- `tests/application/steward-service.test.ts`

注意：派活是进程边界，超时由 `taskkill /T /F` 整棵进程树终止；Runtime 不尝试在进程内部协作式取消别人。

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
