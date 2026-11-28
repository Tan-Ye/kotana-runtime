# 命令执行边界

## 目标

模型只能**提案**，不能直接改状态。Provider 在 `ProviderResponse.commands` 里返回 `RuntimeCommand`，由 `RuntimeCommandService` 统一执行；执行前后都只经过应用服务和领域函数。

> 历史说明：早先的 Skill / ToolDispatcher / 工具权限体系已在瘦身中整体移除。当前 Runtime 不再注册工具、不再接收 Provider 的工具调用。

## 支持的命令

| kind | 作用 | 执行者 |
| --- | --- | --- |
| `mode.switch` | 切换运行模式 | `ModeTaskService` |
| `task.create` / `task.start` / `task.pause` / `task.resume` | 任务状态变更 | `ModeTaskService` |
| `memory.create` / `memory.update` / `memory.archive` | 长期记忆变更 | `MemoryService` |

命令按 Provider 返回顺序逐条执行，结果放进 `RuntimeRunResult.commandResults`。一条失败不影响后续命令。

## 直接执行，没有审批

`RuntimeCommandService.execute()` 直接执行命令并写日志：

- `command.executed`，payload 带 `{ kind }`
- `command.failed`，payload 带错误码

失败统一为 `RuntimeCommandExecutionError`，`code = "EXECUTION_FAILED"`。执行状态只有 `executed` / `failed` 两种。

为什么去掉审批：Kotana 定位是管家，它自己不执行任何有外部副作用的动作；记忆和任务这类状态变更属于它自己的数据，审批成本高于风险。真正危险的动作（读写文件、跑命令）已经全部派给下属（见 [steward-orchestration.md](steward-orchestration.md)），由下属的沙箱边界和「需要授权」汇报兜住。

## 派活侧的权限边界

下属（`dsh headless`）跑在独立的沙箱里：

- 默认 `workspace-write`，只写自己的工作目录
- 没有审批通道时，需要升级权限的操作直接 fail-closed，返回「需要授权」
- 管家收到 `needs-approval` 后向上报，由用户决定是否重派

详见 [docs/steward/05-credentials-and-permissions.md](../steward/05-credentials-and-permissions.md)。

## 文件写入队列

`FileSessionStore`、`FileMemoryStore`、`FileRuntimeStateStore` 和 `FileRunLogger` 共用 `FileWriteQueue`，由 `createRuntime()` 注入同一个队列：写入按提交顺序串行执行，单个失败不阻塞后续写入。
