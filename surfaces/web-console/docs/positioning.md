# 值班台与 Kotana 的定位

> 适用对象：`web-console/` 工具与 Kotana 的 `WebConsoleService`。本文只约束展示层与接口层，不描述 Runtime 本体。
> 读者：给值班台加功能之前，先读这一页。

## 一句话

Kotana 的本体是本地 Runtime（`app/` 骨架 + CLI 核心）。`web-console` 是分级权限的本地控制台（表达出口之一）：任务、日志、采集与历史会话默认只读，同时开放白名单内的交互与控制操作（记忆编辑/归档/删除、人格与主动关心配置、单价配置、工单取消/重试、审批收件箱、数据备份与清理、对话发送）；配置写操作与采集器启停经启动器控制面。它不直接读文件，也不直接调用兄弟工具；数据统一从启动它的 Kotana 进程取得。主通道仍是 QQ。

## 为什么保留这层

- 窗口、托盘、单实例是展示工具的骨架，也是只读数据通路的验收夹具。
- 窗口是「值班台」：一屏展示在办与验收、运行日志、今日采集和本机软件；数据都来自 Kotana 已有端口。
- 对话只展示历史会话，输入框明确标注只读；需要用对话时走 QQ 或 CLI。
- 以后要增加新的展示项时，先在 Runtime 里加端口或适配器，再决定值班台是否接。业务判断不放进值班台。

## 三层职责

| 层 | 位置 | 只做 |
| --- | --- | --- |
| Tauri 壳 | `web-console/src-tauri/src/lib.rs` | 窗口、托盘、关窗即隐藏、单实例、stdin/stdout JSONL 转发、只读白名单拦截 |
| Kotana 接口层 | `app/src/runtime/web-console-service.ts` | 分级权限白名单方法（只读查询 + 白名单控制/交互）；从 `createRuntime()` 的组件统一取数；预留双向推送事件帧替代多路 1 秒轮询 |
| Web | `web-console/web/` | 分级权限控制台：总览、工单、记忆、日志、采集、软件、成本、自动派单、设置、数据备份等视图与对话抽屉；普通浏览器直接打开时显示说明页 |

## 桌宠的定位

桌宠是 Kotana 的**桌面入口和状态指示**，不是另一个助手，也不持有会话。

- 会话、任务、审批与记忆都在 Runtime 进程里；桌宠只负责把用户带到值班台（右键菜单的「打开/关闭值班台」）并显示运行状态。
- 关闭桌宠只关闭当前 Kotana 进程里的这个入口，不停止 Runtime、正在执行的任务、QQ 通道或值班台。
- 「本次运行」立即启停当前进程里的桌宠；「随 Kotana 启动」只决定下次 Kotana 启动时是否自动拉起。
- 值班台由 Runtime 拉起并通过 `WebConsoleService` 供数；桌宠不读写业务数据，也不承担派活、审批或会话恢复。

| 角色 | 职责 |
| --- | --- |
| Runtime | 持有会话、任务、审批与记忆，执行派活并根据请求拉起值班台 |
| 值班台 | 只读展示 Runtime 的数据，对话发送复用共享消息处理 |
| 桌宠 | 桌面入口与状态指示；不持有会话，关闭不影响 Runtime 与任务 |

## 生命周期

- Kotana CLI 的 `/web start` 拉起 Tauri 进程，`/web stop` 显式停止，`/web status` 只读探测。
- Kotana 退出时关闭自己拉起的值班台；Tauri 壳读到 stdin EOF 后跟随退出。
- 值班台只写 `<dataDir>/web-console/`：`instance.json`、`webview/`、`tray.log`、`startup.log`。

## 允许的 IPC 方法

- 数据与交互白名单由 Tauri 壳（`lib.rs`）与 Kotana 接口层（`WebConsoleService`）双端保持一致；后续新增控制能力须同步更新两处白名单。
- 核心业务数据查询、工单取消/重试、审批响应、会话切换、`chat.send`（复用 CLI 共享消息处理）均通过 `kotana_request` 走 stdio JSONL；设置中心与采集器启停通过 `launcher_request` 走启动器控制面。

`metadata.get`、`state.get`、`session.get`、`session.list`、`memory.get`、`memory.list`、`memory.search`、`task.get`、`task.list`、`steward.history`、`insight.daily`、`insight.range`、`logs.query`、`collector.status`、`software.list`、`software.scan`、`chat.send`。

`software.list` 只返回 Kotana 进程内缓存的上一次扫描结果，不读磁盘缓存；`software.scan` 触发一次只读扫描并更新该缓存，不安装、不修改系统。`chat.send` 只是把文本交给 Kotana 与 CLI / QQ 共用的消息处理，不另写聊天逻辑。

## 禁止的方法

`chat.start` / `chat.cancel` 等任意流式底层接口、`provider.update`（须经启动器控制面）、未经白名单批准的任意文件/命令执行。

拒绝文案统一为：`值班台不支持请求：<method>`。

## 接口契约

- 前端 → Tauri 壳：`kotana_request({ method, payload })` 与 `kotana_app_exit`，没有其它命令。
- Kotana 拉起 Tauri 时写入握手：`{"kind":"hello","schemaVersion":1}`。
- Tauri 壳 → Kotana：`{"kind":"request","id","method","payload"}`；Kotana 回 `{"kind":"response","id","ok":true,"result"}` 或 `{"kind":"response","id","ok":false,"error"}`。
- Tauri 壳在收到握手前把请求排队，最多等 10 秒；超时返回「未连接到 Kotana」。
- 白名单在 Tauri 壳先拦一次，Kotana 接口层再拦一次；两层都拒绝，避免以后有人绕过其中一层。

## 删除策略

- 值班台里除六个只读视图、对话抽屉和无 IPC 说明页之外的界面都算「额外功能」，可以整块删掉，不影响 Runtime。
- 删之前确认没有其它文件 import；删之后跑 `pnpm --dir web-console typecheck` 与 `pnpm web:build`。
- 加展示需求时先扩 Runtime 端口/适配器，再回来决定值班台要不要加页面；不要把领域判断写进 React 组件。

## 验收

1. `pnpm console:dev` 或由 Kotana `/web start` 拉起后，窗口能打开，一屏看到派发队列、运行详情、今日采集与器物簿。
2. 记忆视图能列出长期记忆、按分类/状态筛选，并调用 `memory.search` 做关键词搜索。
3. 软件视图能列出可调用与不可调用条目，并显示扫描时间；重新扫描走 `software.scan`。
4. 从任意一侧发写入方法都拿到统一的拒绝文案。
5. 用普通浏览器直接打开 `web-console/web/` 产物时显示 MissingIpc 说明页。
6. `pnpm --dir web-console typecheck`、根 `tsc`、`cargo test` 通过。
