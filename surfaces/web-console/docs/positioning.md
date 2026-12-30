# 主界面与 Kotana 的定位

> 适用对象：`surfaces/web-console/` 表达出口与 Kotana 的 `WebConsoleService`。本文只约束展示层与接口层，不描述 Runtime 本体。
> 读者：给主界面加功能之前，先读这一页。

## 一句话

Kotana 的本体是本地 Runtime（`app/` 骨架 + CLI 核心）。`surfaces/web-console` 是分级权限的本地控制台（表达出口之一）：任务、日志、采集与历史会话默认只读，同时在双端白名单内开放交互与控制操作（记忆编辑/归档/删除、人格与主动关心配置、单价配置、工单取消/重试、审批收件箱、数据备份与清理、自动派单配置、对话发送）；Provider 设置、凭据写入与采集器启停经启动器控制面完成。它不直接读业务文件，也不直接调用兄弟工具；数据统一从启动它的 Kotana 进程取得。

## 为什么保留这层

- 窗口、托盘、单实例是本地桌面界面的骨架，也是分级权限数据通路的验收夹具。
- 首屏默认进入 `chat` 主界面，对话发送复用 CLI / QQ 的共享消息处理，并内联承载桌面写操作审批；侧栏可切换工单、记忆、日志、采集、软件、成本、自动派单、数据备份、设置等视图。
- 以后要增加新的展示或控制能力时，先在 Runtime 里加端口或适配器并登记控制面策略，再决定主界面是否接入。领域业务判断不放进主界面。

## 三层职责

| 层 | 位置 | 只做 |
| --- | --- | --- |
| Tauri 壳 | `surfaces/web-console/src-tauri/src/lib.rs` | 窗口、托盘、关窗即隐藏、单实例、stdin/stdout JSONL 转发、IPC 白名单拦截、`launcher_request` 转发 |
| Kotana 接口层 | `app/src/runtime/web-console-service.ts` | 分级权限白名单方法（经 `ControlPlaneService` 鉴权、确认、限流与审计）；从 `createRuntime()` 的组件统一取数；预留双向推送事件帧替代多路 1 秒轮询 |
| Web | `surfaces/web-console/web/` | 分级权限本地界面：`chat` 主界面与工单、记忆、日志、采集、软件、成本、自动派单、设置、数据备份等视图；普通浏览器直接打开时显示说明页 |

## 桌宠的定位

桌宠是 Kotana 的**桌面入口和状态指示**，不是另一个助手，也不持有会话。

- 会话、任务、审批与记忆都在 Runtime 进程里；桌宠只负责把用户带到主界面（右键菜单的「打开/关闭主界面」）并显示运行状态。
- 关闭桌宠只关闭当前 Kotana 进程里的这个入口，不停止 Runtime、正在执行的任务、QQ 通道或主界面。
- 「本次运行」立即启停当前进程里的桌宠；「随 Kotana 启动」只决定下次 Kotana 启动时是否自动拉起。
- 主界面由 Runtime 拉起并通过 `WebConsoleService` 供数；桌宠不读写业务数据，也不承担派活、审批或会话恢复。

| 角色 | 职责 |
| --- | --- |
| Runtime | 持有会话、任务、审批与记忆，执行派活并根据请求拉起主界面 |
| 主界面 | 分级权限本地界面：默认只读展示 + 白名单控制操作，对话发送复用共享消息处理 |
| 桌宠 | 桌面入口与状态指示；不持有会话，关闭不影响 Runtime 与任务 |

## 生命周期

- Kotana CLI 的 `/web start` 或启动器拉起 Tauri 进程，`/web stop` 显式停止，`/web status` 只读探测。
- Kotana 退出时关闭自己拉起的主界面；Tauri 壳读到 stdin EOF 后跟随退出。
- 主界面只写 `<dataDir>/web-console/`：`instance.json`、`webview/`、`tray.log`、`startup.log`。

## 允许的 IPC 方法

- 数据与控制白名单由 Tauri 壳（`lib.rs`）与 Kotana 接口层（`WebConsoleService`）双端保持一致；后续新增方法须同步更新两处白名单及 `ControlPlaneService` 方法策略。
- 业务查询、记忆管理、陪伴/主动关心、成本/单价、自动派单、工单详情/取消/重试、审批处理、数据备份/清理、自检/诊断、执行者探测与 `chat.send` 均通过 `kotana_request` 走 stdio JSONL；Provider 设置、凭据写入、Runtime 启停、QQ 扫码绑定、桌宠开关与采集器启停通过 `launcher_request` 走启动器本机控制面。

## 禁止的方法

- `chat.start` / `chat.cancel` 等任意流式底层接口；
- `provider.update` 等凭据敏感写操作（必须经启动器控制面写入 Windows 凭据管理器）；
- 未列入白名单的任意文件读写或命令执行。

拒绝文案统一为：`主界面不支持请求：<method>`。

## 接口契约

- 前端 → Tauri 壳：`kotana_request({ method, payload })`、`launcher_request({ method, path, body })` 与 `kotana_app_exit`。
- Kotana 拉起 Tauri 时写入握手：`{"kind":"hello","schemaVersion":1}`。
- Tauri 壳 → Kotana：`{"kind":"request","id","method","payload"}`；Kotana 回 `{"kind":"response","id","ok":true,"result"}` 或 `{"kind":"response","id","ok":false,"error"}`。
- Tauri 壳在收到握手前把请求排队，最多等 10 秒；超时返回「未连接到 Kotana」。
- 白名单在 Tauri 壳先拦一次，Kotana 接口层再拦一次；两层都拒绝，避免以后有人绕过其中一层。

## 验收

1. `pnpm console:standalone`、`pnpm console:dev` 或由 Kotana `/web start` 拉起后，窗口能正常打开并完成握手与首屏数据加载。
2. 记忆、工单、软件、审批、对话等白名单方法双端一致，未列入白名单的方法在 Tauri 壳与 `WebConsoleService` 均被拒绝。
3. 用普通浏览器直接打开 `surfaces/web-console/web/` 产物时默认显示 `MissingIpc` 说明页。
4. `pnpm --dir surfaces/web-console typecheck`、`pnpm --dir surfaces/web-console test`、`pnpm web:build`、`cargo test --manifest-path surfaces/web-console/src-tauri/Cargo.toml` 全部通过。
