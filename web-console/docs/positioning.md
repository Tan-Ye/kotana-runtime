# 值班台与 Kotana 的定位

> 适用对象：`web-console/` 工具与 Kotana 的 `WebConsoleService`。本文只约束展示层与接口层，不描述 Runtime 本体。
> 读者：给值班台加功能之前，先读这一页。

## 一句话

Kotana 的本体是本地 Runtime（骨架 + 接口）。`web-console` 是可选的展示工具：只读、不派活、不写数据，存在的意义是展示 Kotana 的任务、日志、采集与软件清单。它不直接读文件，也不直接调用兄弟工具；数据统一从启动它的 Kotana 进程取得。对话在值班台上只作备用入口，主通道是 QQ。

## 为什么保留这层

- 窗口、托盘、单实例是展示工具的骨架，也是只读数据通路的验收夹具。
- 窗口是「值班台」：一屏展示在办与验收、运行日志、今日采集和本机软件；数据都来自 Kotana 已有端口。
- 对话只展示历史会话，输入框明确标注只读；需要用对话时走 QQ 或 CLI。
- 以后要增加新的展示项时，先在 Runtime 里加端口或适配器，再决定值班台是否接。业务判断不放进值班台。

## 三层职责

| 层 | 位置 | 只做 |
| --- | --- | --- |
| Tauri 壳 | `web-console/src-tauri/src/lib.rs` | 窗口、托盘、关窗即隐藏、单实例、stdin/stdout JSONL 转发、只读白名单拦截 |
| Kotana 接口层 | `app/src/runtime/web-console-service.ts` | 16 项只读方法；从 `createRuntime()` 的组件统一取数；软件扫描结果只缓存在进程内 |
| Web | `web-console/web/` | 只读数据看板：总览、工单、记忆、日志、采集、软件六个视图，加一个只读对话抽屉；普通浏览器直接打开时显示说明页。没有写入入口 |

## 生命周期

- Kotana CLI 的 `/web start` 拉起 Tauri 进程，`/web stop` 显式停止，`/web status` 只读探测。
- Kotana 退出时关闭自己拉起的值班台；Tauri 壳读到 stdin EOF 后跟随退出。
- 值班台只写 `<dataDir>/web-console/`：`instance.json`、`webview/`、`tray.log`、`startup.log`。

## 允许的 IPC 方法

以下 16 项在 Tauri 壳与 Kotana 接口层两处白名单里必须保持一致：

`metadata.get`、`state.get`、`session.get`、`session.list`、`memory.get`、`memory.list`、`memory.search`、`task.get`、`task.list`、`steward.history`、`insight.daily`、`insight.range`、`logs.query`、`collector.status`、`software.list`、`software.scan`。

`software.list` 只返回 Kotana 进程内缓存的上一次扫描结果，不读磁盘缓存；`software.scan` 触发一次只读扫描并更新该缓存，不安装、不修改系统。

## 禁止的方法

聊天与流式、`provider.update`、`memory.create/update/archive`、`session.create/companion/close`、`mode.switch`、`task.create/start/pause/resume`、`steward.dispatch`、`command.execute`、采集器启停、`qq.*`、开机自启。

拒绝文案统一为：`桌面端只读，拒绝写入请求：<method>`。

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
