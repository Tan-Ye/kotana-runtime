# qq-channel

## 项目定位

Kotana 的 QQ 外接表达出口进程：只负责 QQ 平台的传输，包括 WebSocket 长连接、凭据管理、扫码绑定、私聊消息收发与主动推送队列（outbox）。

### 负责

- 维护 QQ 官方机器人 WebSocket 连接与本地凭据，提供扫码绑定与解绑；
- 通过 stdio JSONL 协议与 Kotana 双向通信；
- 将入站私聊消息转发给 Kotana，按请求发送回复或主动推送队列（outbox）消息；
- 保证 stdout 只输出协议行，日志与二维码一律通过协议事件传递。

### 不负责

- 不做消息分流、任务路由、派活或记忆写入（归 `app/` 消息处理侧）；
- 不按渠道裁剪能力：QQ 与 CLI / 值班台完全等价，渠道不是权限边界（见 [AGENTS.md](AGENTS.md)）；
- 不实现 QQ 之外的平台；
- 不自行决定数据目录或进程生命周期，均由调用方显式传入与编排。

## 暴露入口（遵守 [工具 API 暴露规范](../../docs/TOOLS_API.md)）

- **进程入口（`exports["./entry"]` / `bin.kotana-qq`）**：`src/main.js`
  ```bash
  node surfaces/qq-channel/src/main.js serve --data-dir <绝对路径> [--outbox <dataDir内的绝对路径>]
  ```
- **类式库入口（`exports["."]`）**：`src/index.js`，导出无副作用的 `QqChannelServer`（构造仅保存选项，`start()` 时校验配置并启动 stdio 服务）。

## stdio JSONL 协议概览（`PROTOCOL_VERSION = 1`）

- **请求**（调用方 → 工具）：`{ "id": "<string>", "method": "<string>", "params": { ... } }`
  - 支持方法：`status`、`start`、`stop`、`send`、`sendOwner`、`bind`、`cancelBind`、`off`、`shutdown`
- **响应**（工具 → 调用方）：`{ "id": "<string>", "ok": true, "result": { ... } }` 或 `{ "id": "<string>", "ok": false, "error": "<string>" }`
- **主动事件**（工具 → 调用方）：`{ "event": "ready" | "connection" | "inbound" | "qr" | "qr-expired" | "log", ... }`

## 数据目录布局

所有运行数据只写入调用方显式传入的 `dataDir`：

- `<dataDir>/channels/qq/credentials.json`：QQ 机器人凭据（`appId`、`appSecret`、`allowOpenid`，权限收紧为 `0600`），不向 stdout 打印密钥。
- `<outboxPath>` 与 `<outboxPath>.sent`（可选，必须位于 `dataDir` 内）：离线主动推送队列与已发送 ID 记录。

## 运行环境与验证

- 运行环境：Node.js >= 22（ESM，无构建步骤）。
- 单元测试：

```bash
node --test test/*.test.js
```

与其他子项目：

- 由 `app/` 通过 `QqChannelProcess` 适配器拉起为子进程，上层 `ChannelRouter` 负责去重、分片与审批。
- 硬性约束见 [AGENTS.md](AGENTS.md)。
