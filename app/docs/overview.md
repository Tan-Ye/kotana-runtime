# Kotana 说明

## 是什么

Kotana 是一个本地优先、模型解耦的个人管家运行时。

它的定位是「派活的人」：接收任务、判断派给哪个下属、生成工单、等结果、验收、汇报。它自己不执行有外部副作用的动作——读写文件、跑命令这类事派给 `dsh headless`。

## 项目分工

- `app/`：Kotana 的骨架和工具集成方，包含 Runtime、CLI、SDK 与值班台只读接口层。
- `web-console/`：独立的只读值班台工具（Tauri 壳 + React 页面），由 Kotana `/web` 启停，数据由 `WebConsoleService` 提供。
- `persistent-memory/`：持久化记忆、排序与嵌入适配器，`app/` 通过 workspace 依赖使用。
- `dsh-pet-main/`：桌宠 Electron 源码，按仓库根目录 `pet.source.json` 的固定 tag 拉取，不入 Git。桌宠是 Kotana 的唯一表达出口，启动失败时整个 Kotana 退出。
- `behavior-collector/`：行为采集工具，只负责采集和查询，不做分析。
- `butler/`：行为分析工具，通过采集器查询接口取数，不直接打开数据库。

采集器与分析器都属于工具，必须遵守仓库根目录的 [工具 API 暴露规范](../../docs/TOOLS_API.md)：基础配置显式传入，工具不自行发现数据目录或兄弟仓库路径。

## 分层

```text
src/domain       领域模型和领域规则
src/ports        核心端口和抽象接口
src/application  应用服务
src/adapters     文件存储、Provider、工具适配器等具体实现
src/runtime      运行时配置、启动组装与值班台只读接口层
src/sdk          对外稳定门面与 Transport
src/cli          命令行入口
```

依赖方向：

```text
adapters     → ports/domain
application  → ports/domain
runtime      → application/ports/adapters/domain
```

领域层不能依赖 DeepSeek SDK、文件系统适配器、CLI、数据库或具体 Rust 工具。

## 核心流程

### 普通对话

1. `RuntimeService` 读取会话、长期记忆和当前模式/任务上下文。
2. `PromptAssembler` 把这些内容装配成系统提示。
3. Provider 返回文本或工具调用。
4. 用户与助手消息写入会话文件，运行日志写入 JSONL。

### 派活

1. CLI `/task` 先用 `task-analyzer` 分析任务文字，得到建议岗位。
2. 同时扫描本机 agent、读取 `<dataDir>/agents/roles.json`，按岗位选择可真实调用的 agent；没有匹配时回退 dsh，再回退第一个可调用 agent。
3. `software-scanner` 生成可用工具与替代方案清单，和岗位一起写进工单。
4. `StewardService` 把任务整理成工单：dsh 走 `DshHeadlessExecutor` 的流式执行器，Claude Code / Antigravity 走 `AgentCliExecutor` 的真实调用。
5. 下属返回结果后，`StewardService` 验收并生成一句话汇报。

### 工具接入

1. `createRuntime()` 按 `<dataDir>/tools/…` 解析采集器、butler 的路径与数据目录。
2. 适配器只在被调用时启动进程或加载库，不阻塞 Runtime 启动。
3. QQ 通道由独立工具进程 `qq-channel` 提供：Kotana 拉起子进程后通过 stdio JSONL 收发，连接、凭据、扫码与 outbox 都在工具内，Runtime 只保留 `ChannelRouter` 编排。
4. 本机 agent 检测由 `agent-scanner` 提供：每次 `/agents` 起一次短命进程读取 JSON，不在 Runtime 内扫描 PATH；除 CLI 智能体和本地模型服务外，也会列出已安装的桌面客户端（仅展示、不可调用）。检测结果同时包含连接测试：CLI 执行版本或帮助命令，服务请求元数据接口，失败时返回错误与可能原因，不发起模型对话。`/agents test <id>` 会在用户确认后真实调用一次 dsh、Claude Code 或 Antigravity，并展示输出、耗时与失败原因。
5. agent 岗位保存在 `<dataDir>/agents/roles.json`，由 `/agents role` 读写；`/task` 用岗位匹配选择 agent。
6. 派活任务文字分析由 `task-analyzer` 提供：`/analyze` 把文本通过 stdin 交给工具，取回任务类型、复杂度、建议岗位与验收建议；`/task` 也用它决定派给谁。
7. 本机软件清单由 `software-scanner` 提供：`/tools` 默认只列可调用软件；`/tools --include-uncallable` 追加目录内的不可调用条目，`/tools --all` 再追加注册表里未收录的其他已安装程序。结果按「可调用 / 不可调用」分组，逐项列出软件功能、可执行任务、调用或启动方式、连接状态和替代方案；未收录程序只给名称、版本、发布者和路径，不编造功能。常见 GUI 安装（Steam、微信、抖音、QQ、夸克网盘、OneDrive 等）通过注册表卸载项定位非标准安装目录，标记为「仅 GUI」，不冒充命令行工具。文件系统搜索默认系统盘，可用 `/tools --drives C,D` 或库 API `scan({ drives })` 追加盘符；注册表安装清单不受盘符限制。`/task` 在内部以 `scan({ includeUncallable: true })` 把可用工具、GUI 启动方式和替代方案写进工单，但不追加未收录的全量程序。只做检测，不安装软件。
8. 值班台由独立工具 `web-console` 提供：Kotana CLI 的 `/web start|stop|status` 控制进程生命周期，`WebConsoleService` 通过子进程 stdin/stdout JSONL 提供 16 项只读数据；值班台不读文件，也不直接调用兄弟工具。
9. 工具失败时显式报错，Runtime 保留原始数据与运行日志。

## 数据与配置

- 原始文件是事实来源，索引和缓存都是派生数据。
- 运行数据与源码分离，默认开发目录是 `app/.kotana-dev/`，可用 `KOTANA_DATA_DIR` 覆盖。
- 会话、任务、记忆和运行日志都持久化到本地文件，并带 schema 版本。
- Provider API Key 只存在于进程内配置对象，不写入运行数据。
- 配置从 `app/.env` 读取，示例见 `app/.env.example`。

## 当前范围

- 已实现：会话、记忆、模式与任务、Provider、命令、运行日志、CLI、SDK、托管派活、采集与分析的只读接入、QQ 私聊通道（qq-channel 外接工具）、本机 agent 检测（agent-scanner）、agent 真实调用测试、agent 岗位配置、任务文字分析（task-analyzer）、本机软件检测（software-scanner，含 GUI 应用），嵌入语义检索。
- 值班台是独立只读展示工具，不提供写入入口；定位见 [web-console/docs/positioning.md](../../web-console/docs/positioning.md)。
- 桌宠由 PetRuntime 拉起独立的 dsh-pet 可执行文件，是 Kotana 的唯一表达出口。
- 第一阶段的渠道重点是 QQ；抖音、B 站尚未接入。
