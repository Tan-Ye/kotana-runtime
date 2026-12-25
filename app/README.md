# app —— Kotana Runtime 核心

## 项目定位

`app/` 是 Kotana 的唯一核心与工具集成方，负责骨架拼接、CLI/QQ/值班台共享消息处理与分级权限控制面：解析配置、构造端口适配器、组装应用服务、管理进程生命周期，并提供 CLI、SDK 与值班台接口层。完整架构与流程见 [docs/overview.md](docs/overview.md)。

负责（骨架拼接）：

- 领域模型（`src/domain`）、端口（`src/ports`）与应用服务（`src/application`）的组织；
- `createRuntime()` 依赖装配：Provider、存储、执行器、领域库与独立工具适配器；
- 控制面（`src/control-plane`）：方法白名单、确认策略、限流、脱敏与审计；
- Runtime 生命周期：单实例锁、本机控制接口、QQ 子进程、采集器、值班台与桌宠；
- CLI / SDK 入口，以及值班台的分级权限业务数据与控制接口；
- 按 [工具 API 暴露规范](../docs/TOOLS_API.md) 调用独立工具。

代码位于 `app/`、但不属于骨架拼接职责的：

- 消息处理层：`src/cli/message-handler.ts` 是 CLI、QQ 与值班台对话的共享入口；`src/message/` 中的意图分类、任务规划、能力路由、派活准备与风险分类，以及 `src/application/` 中的派活编排属于流程逻辑，不属于依赖组装。职责边界见 [docs/overview.md](docs/overview.md)。

不负责：

- 采集、分析、扫描、QQ 传输、桌面操作、宿主机动作等工具内部实现；
- 工具的数据目录、端口、凭据或默认路径决策，这些由 `app/` 显式传入；
- 值班台页面与启动器托盘，分别属于 `surfaces/web-console/` 与 `launcher/`；
- 按渠道裁剪能力；CLI、QQ 与值班台等价，渠道不是权限边界。

与其他子项目：

- 使用 `packages/` 下的领域库（`persistent-memory`、`companion-presence`、`usage-metering`、`watch-dispatch`、`data-backup`、`runtime-doctor`）；
- 调用 `tools/` 下的独立工具（`agent-scanner`、`software-scanner`、`task-analyzer`、`host-actions`、`behavior-collector`、`butler`、`agent-desktop`）；
- 拉起 `surfaces/` 下的 `qq-channel`、`web-console` 与 `dsh-pet`；
- 由 `launcher/` 在安装环境中负责启停、设置与凭据写入。

## 常用命令

推荐在仓库根目录执行（默认读取仓库根 `.env`，运行数据统一落到 `.kotana-dev/`）：

```bash
pnpm build                    # 先构建 packages/，再编译 app/ 到 app/dist/
pnpm typecheck                # 全量 TypeScript 类型检查
pnpm test                     # 运行领域包与 app/ 测试
pnpm kotana cli --no-pet      # 仓库根最小 CLI 启动（开发调试跳过桌宠）
```

也可直接在 `app/` 目录运行 `pnpm typecheck`、`pnpm test`、`pnpm build`；环境变量示例见 [app/.env.example](.env.example)。
