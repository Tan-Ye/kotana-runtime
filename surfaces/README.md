# surfaces —— Kotana 对外表达与交互出口

`surfaces/` 存放 Kotana 对外提供的交互通道与表达出口。它们负责接收用户输入或展示状态，不持有核心业务判断或独立权限边界；所有对话与指令统一交给 `app/` 处理。

## 出口清单

| 出口 | 简要介绍 | 详细文档 |
| --- | --- | --- |
| **web-console** | 分级权限的本地控制台（Tauri 壳 + React 页面），由 `app/` 通过 `WebConsoleService`（stdio JSONL）供数，配置写操作经 `launcher/` 控制面 | [web-console/README.md](web-console/README.md) · [定位说明](web-console/docs/positioning.md) |
| **qq-channel** | QQ 外接进程（WebSocket 连接、凭据、扫码、消息收发与主动推送 outbox），与 CLI 完全等价 | [qq-channel/README.md](qq-channel/README.md) · [约束](qq-channel/AGENTS.md) |
| **kotana-pet** | 自研轻量原生桌宠（纯 Rust + Win32 分层窗口 + VP9-alpha 实时解码，零 WebView2）；素材通过 `pnpm pet:sync-skins` 同步，不入库 | [kotana-pet/README.md](kotana-pet/README.md) |

## 协同约束

1. **渠道不是权限边界**：QQ 与主界面发送的消息均复用 `app/` 的共享消息处理，不按渠道裁剪能力。
2. **不直接读写业务数据**：表达出口不直接读 `app/` 的业务文件或调用 `tools/`，统一通过 `app/` 暴露的协议交互。
3. **生命周期受控**：`web-console` 与 `qq-channel` 由 `app/` 或 `launcher/` 启停；生产便携包下禁桌宠独立热更新。
