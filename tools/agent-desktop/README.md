# agent-desktop —— 桌面 GUI 操控工具（内置私有二进制）

> 相关规范：[工具 API 暴露规范](../../docs/TOOLS_API.md) · 版本与校验锁定：[agent-desktop.source.json](../../agent-desktop.source.json)

## 项目定位

`tools/agent-desktop/` 是 Kotana 随包内置的桌面 GUI 操控二进制（win-x64），由仓库根目录 `agent-desktop.source.json` 锁定版本、平台与 SHA-256 校验和。

负责：

- 向 Kotana 提供 **9 个白名单桌面观察与操控工具**：
  - **只读观察（6 个）**：`desktop_list_windows`、`desktop_snapshot`、`desktop_find`、`desktop_get`、`desktop_wait`、`desktop_screenshot`；
  - **需逐次审批的写操作（3 个）**：`desktop_click`、`desktop_set_value`、`desktop_press`；
- 以 **MCP stdio 优先、CLI 回退** 的方式由 `app/` 的 `DesktopTaskService` 懒启动调用，任务结束或 Runtime 退出时关闭子进程；
- 仅使用随包锁定的官方二进制（开发环境需要换路径时通过 `KOTANA_AGENT_DESKTOP_EXE` 显式覆盖），不从全局 npm/pnpm 或 `PATH` 寻找。

不负责：

- **不是外部下属 agent**（不走 `StewardService` 工单派发，而是 Kotana 自执行的桌面 GUI 能力——既可由普通聊天触发，也可在 `/task` 能力路由到 `desktop.gui` 时由 Kotana 自执行）；
- 不自己决定状态目录：由宿主显式传入 `AGENT_DESKTOP_HOME=<dataDir>/agent-desktop`，并在启动前收紧 Windows DACL；
- 不绕过审批：所有写操作必须逐次经过 `ApprovalService` 确认（CLI 终端答复、QQ 下一条消息答复、值班台审批收件箱）。

## 隐私与安全约束

- 桌面快照、剪贴板与截图可能包含敏感信息，不写入常规日志；进入模型前均经过脱敏与长度截断。
- 打包便携包（`pnpm pack:portable`）会按 `agent-desktop.source.json` 校验二进制 SHA-256，校验失败拒绝打包。
