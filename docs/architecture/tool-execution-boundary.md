# 工具调用边界

## 目标

Provider 只能提出工具调用，不能直接执行文件、网络或进程操作。所有工具必须先经过 `SkillRegistry` 注册，再由 `ToolDispatcher` 统一校验和执行。

## 超时与取消

- 工具可以在注册时声明 `timeoutMs`。
- Runtime 可以通过 `createRuntime({ toolTimeoutMs })` 设置默认超时。
- 单次交互可以通过 `RuntimeRunInput.signal` 取消工具调用。
- 工具处理函数通过第二个 `ToolExecutionContext` 参数读取 `signal`，应主动监听它。
- 超时和取消属于协作式取消：Dispatcher 会立即返回统一错误并发出 abort 信号，但无法强制终止已经运行的任意 JavaScript 函数。

统一错误码：

- `TIMEOUT`
- `CANCELLED`
- `PERMISSION_DENIED`
- `EXECUTION_FAILED`

## 权限边界

工具可以声明以下能力：

- `safe`
- `filesystem.read`
- `filesystem.write`
- `network`
- `process`

默认 Runtime 只允许 `safe`。需要外部副作用的工具必须显式配置：

```ts
createRuntime({
  allowedToolPermissions: ["filesystem.read"],
});
```

权限检查发生在参数校验和处理函数调用之前，未获允许的工具不会执行处理函数。该机制是 Runtime 级授权边界，不等同于操作系统沙箱；后续接入 Rust 或系统工具时仍需在外部进程边界重复校验。

## 文件写入队列

`FileSessionStore`、`FileMemoryStore`、`FileRuntimeStateStore` 和 `FileRunLogger` 使用 `FileWriteQueue`。同一个 Runtime 组装入口为这些适配器注入共享队列，使文件写入按照提交顺序串行执行；单个写入失败不会阻塞后续写入。
