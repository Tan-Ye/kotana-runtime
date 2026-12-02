# Kotana Runtime 开发说明

## 项目目标

Kotana 是一个本地优先、模型解耦、有长期记忆和人格的个人管家运行时。

它的定位是「派活的人」：接收任务、判断派给哪个下属、生成工单、等结果、验收、汇报。它自己不执行有外部副作用的动作——读写文件、跑命令这类事派给 `dsh headless`。

`app/` 是项目骨架，负责会话、记忆、编排和 CLI；采集器、分析器和值班台作为工具通过统一规范接入，不并入 Runtime。

当前第一阶段只实现本地运行时与 QQ 渠道。

## 仓库结构

```text
agent-scanner/         工具：本机可用 agent 与本地模型服务检测（一次性 CLI 调用）
app/                   Kotana Runtime 骨架与工具集成方（源码、测试、文档）
behavior-collector/    工具：行为采集器（.NET 进程）
butler/                工具：行为分析库（Node 纯函数库）
launcher/              工具：轻量 Rust 启动器（纯 Win32 托盘、本机控制 API、便携包）
persistent-memory/     库：持久化记忆、排序与嵌入适配器（workspace 包）
qq-channel/            工具：QQ 外接进程（连接、凭据、扫码、outbox；stdio JSONL）
software-scanner/      工具：本机软件检测（可调用软件 + 常见 GUI 安装，用途、调用方式、替代方案）
task-analyzer/         工具：派活任务文字分析（类型、复杂度、建议岗位）
web-console/           工具：值班台（Tauri 壳 + React 页面；业务数据只读，设置中心可写；由 Kotana 启停与供数）
dsh-pet-main/          本地桌宠源码（按 pet.source.json 拉取，不入库）
pet.source.json        桌宠源码固定仓库与 tag
docs/                  工具 API 暴露规范
```

全局配置（`.git`、`.gitignore`、`pnpm-workspace.yaml`、根 `package.json`）放在仓库根目录。

## 技术约定

- Runtime 与新写工具使用 TypeScript 和 Node.js LTS；既有 JS 工具保留 JS + JSDoc/类型声明，迁移时再统一。
- 每个工具都必须能独立执行，不依赖 `app/` 或兄弟仓库；运行时只用 Node 内置模块或自身依赖。
- 独立工具不引入构建步骤，依赖 Node 原生类型剥离直接运行 `.ts`；相对导入写 `.ts` 后缀，只使用可擦除语法（不用 enum、namespace、构造函数参数属性）。`web-console` 是例外：它没有 Node 进程入口，Web UI 资产用 Vite 构建，进程入口是 Tauri 产物。
- 工具向调用方暴露 API：`exports["./entry"]` 是独立进程入口，`exports["."]` 是副作用为零的类式库入口，两者共享实现；只为进程设计的工具可以只保留 `./entry`。
- 包管理器使用 pnpm。
- 项目使用 ESM；`app/` 的 TypeScript 按 NodeNext 构建使用 `.js` 后缀，独立工具使用 Node 原生类型剥离时写 `.ts` 后缀。
- 源码注释使用中文。
- 运行数据与源码分离，使用 `KOTANA_DATA_DIR` 覆盖数据目录。
- 开发环境默认使用 `app/.kotana-dev/`，正式环境默认使用安装目录下的 `data/`。
- Rust 用于 `web-console` 的 Tauri 壳、`launcher/` 轻量启动器（纯 Win32，不使用 Tauri/WebView2）和后续独立外部工具；不能把 Rust 类型带入 Runtime 核心领域层。

## 架构边界

```text
src/domain       领域模型和领域规则
src/ports        核心端口和抽象接口
src/application  应用服务
src/adapters     文件存储、Provider、工具适配器等具体实现
src/runtime      运行时配置和启动组装
```

依赖方向必须保持为：

```text
adapters → ports/domain
application → ports/domain
runtime → application/ports/adapters/domain
```

领域层不能依赖 DeepSeek SDK、文件系统适配器、CLI、数据库或具体 Rust 工具。

采集器与分析器都属于工具，必须遵守 `docs/TOOLS_API.md`：基础配置显式传入、构造或启动即校验、只写给定目录、生命周期归 `app/` 编排。不要把工具逻辑并进 Runtime。

## 数据原则

- 原始文件是事实来源，索引和缓存只能是派生数据。
- 重要领域状态必须可以从本地文件恢复。
- 会话、任务、记忆和运行日志不能只存在于模型上下文中。
- 长期聊天会话必须持久化，不能因为新建工作会话或应用重启而丢失。
- 持久化文件应带有 schema 版本，便于未来迁移。
- 不要静默吞掉数据损坏错误。

## 素材与许可

- 第三方素材的许可集中记录在仓库根目录 `NOTICE.md`，立绘另在 `web-console/web/public/personas/CREDITS.md` 登记；新增任何素材必须同步更新这两处。
- 本项目自有代码采用 **MIT**（`LICENSE`、`app/package.json`、`web-console/src-tauri/Cargo.toml` 三处保持一致）；改许可时三处一起改。
- 大肥鱼形象是 **CC BY-NC-SA 4.0**：不得用于商业用途，再分发需署名并以相同方式共享；不得声称是 DeepSeek 官方。
- 代码许可与素材许可是两回事：给代码选许可不能覆盖素材限制；商业化前必须先替换不可商用的立绘。

## 开发流程

1. 一次只实现一个清晰的能力。
2. 先定义领域模型或端口，再实现适配器。
3. 同步补充测试和中文注释。
4. 不为了未来功能提前引入复杂依赖。
5. 不修改与当前任务无关的文件。

## 验证命令

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm launcher:build:debug
cargo test --manifest-path launcher/Cargo.toml
cargo test --manifest-path web-console/src-tauri/Cargo.toml
```

根目录脚本会转发到 `app/`。也可以进入 `app/` 直接执行同样的命令。

如果当前环境禁止 spawn 子进程（vitest 会因此报 `spawn EPERM`），可以绕开 Vite 的 TypeScript 转译（在 `app/` 目录执行）：

```bash
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit false \
  --outDir .kotana-dev/test-build --rootDir . --declaration false --sourceMap false
NODE_OPTIONS="--require <仓库绝对路径>/app/.kotana-dev/scripts/vitest-sandbox.cjs" \
  node node_modules/vitest/vitest.mjs run --root .kotana-dev/test-build --pool=threads
```

## 当前已实现

- Message、Session、Mode、Task、Memory 领域模型
- 本地 JSON 会话、记忆、运行状态存储，共享文件写入队列
- 持久化记忆与排序由本地 workspace 包 `persistent-memory/` 提供
- Provider 端口、FakeProvider、DeepSeek 与 OpenAI 兼容适配器
- RuntimeService 单轮流式/非流式交互、取消与失败终态
- PromptAssembler 把人格、模式、记忆和任务装配成系统提示
- MemoryService 与 MemoryRetriever；可选用硅基流动嵌入做语义排序
- RuntimeCommand（memory.create/update/archive）与命令执行服务
- SessionService、ModeTaskService、RunLogger 与本地 JSONL 日志
- StewardService + DshHeadlessExecutor / AgentCliExecutor 端到端派活与验收
- `/task` 按任务分析的建议岗位选择可真实调用的 agent，并把岗位与本机工具清单写进工单
- CollectorProcess、ButlerInsight 以工具适配器方式接入
- QQ 私聊通道（独立 qq-channel 工具进程，入站幂等、出站合并）
- AgentScanner：检测本机 CLI 智能体、桌面客户端与本地模型服务，并探测服务可用的 API 调用方法；CLI 会列出可用的调用方式并做安全连接测试（CLI `/agents`）
- `/agents test <id>`：用户确认后真实调用一次 agent（dsh / Claude Code / Antigravity），超时与失败会带回错误与可能原因
- SoftwareScanner：检测本机可调用软件与常见 GUI 安装，按「可调用 / 不可调用」分组，逐项列出软件功能、可执行任务、调用或启动方式、替代方案；默认只返回可调用软件，`scan({ includeUncallable: true })` 追加目录内的不可调用条目，`scan({ includeAll: true })` 再追加注册表里未收录的其他已安装程序；GUI 软件通过注册表卸载项定位安装目录；文件系统搜索默认系统盘，可通过 `scan({ drives })` 或 `--drives C,D` 追加盘符（CLI `/tools --drives C,D`）
- FileAgentRoleStore：按 agent id 保存工作岗位到本地 JSON（CLI `/agents role`）
- TaskAnalyzer：分析派活任务文本，输出任务类型、复杂度、建议岗位与验收建议（CLI `/analyze`）
- CLI 顶层入口与流式输出
- PetRuntime：桌宠版本检测、开发环境自动拉源码打包、启动失败退出、生产环境在线更新
- SDK 稳定门面、LocalKotanaTransport
- `web-console` 独立值班台工具（Tauri 壳 + React 页面，任务、记忆、日志、采集、软件、只读对话历史）
- `/web start|stop|status`：Kotana 负责值班台启停；`WebConsoleService` 通过子进程 JSONL 提供 16 项只读数据接口
- 桌宠右键一级菜单的「打开/关闭值班台」：Kotana 通过桌宠第三方菜单 API 注册、长轮询点击并切换值班台，文案随运行状态同步
- `kotana run`：无头常驻模式，不创建 readline，启动桌宠、QQ、值班台控制接口后常驻；日志写入 `<dataDir>/logs/kotana.log`
- Runtime 单实例锁：`<dataDir>/runtime.lock` 记录 pid，第二个 Kotana（CLI 或无头模式）带可读原因退出；僵尸锁按 pid 存活状态自动清理
- `<dataDir>/config.json`：Provider 非敏感设置（provider/model/baseUrl），优先级低于环境变量；API Key 不写入该文件
- 本机控制接口：无头模式在 `control.json` 写入端口与 Bearer 令牌，提供状态、值班台启停、QQ 扫码绑定（SVG 二维码）和退出接口
- 没有 API Key 时 Runtime 仍正常启动；Provider 延迟到真正调用模型时才返回可读的配置错误
- `launcher/` 轻量启动器：纯 Win32 托盘、单实例、设置与凭据管理、Runtime 启停；控制 API 写入 `<dataDir>/launcher/control.json`
- 值班台设置中心：保存 Provider/模型/BaseUrl/API Key、启停与重启 Runtime、QQ 扫码绑定；保存后提示手动重启
- 值班台 `--no-tray`：由启动器管理时不创建托盘，关闭窗口只隐藏；再次打开值班台会聚焦已有窗口
- `pnpm pack:portable`：组装 `node.exe + kotana-launcher.exe + app + pet + web-console + data` 便携包

## 当前约束

- 值班台业务数据保持只读（派活、建任务、写记忆仍在 CLI/QQ）；设置中心是唯一写入入口，通过启动器控制面修改 Provider/模型/BaseUrl/API Key、启停 Runtime 和 QQ 绑定。值班台对话只展示历史，主通道是 QQ。
- 值班台是独立工具：业务数据不读文件、不直接调用 collector/butler/software-scanner；数据由 Kotana 的 `WebConsoleService` 从 Runtime 端口提供，启停由 CLI `/web` 或启动器控制。设置中心只通过 Tauri 壳的 `launcher_request` 访问启动器，不直接读写 `config.json` 或凭据。
- 桌宠是 Kotana 唯一表达出口：CLI 启动时必须拉起桌宠，启动失败则整个 Kotana 退出。值班台不负责桌宠。
- 桌宠源码不入库，只保留 `pet.source.json` 的固定仓库与 tag；开发环境缺失或版本不一致时自动拉源码打包，生产环境只使用随包版本或在线更新。
- 值班台一级菜单由 `app/scripts/pet.mjs` 在打包时给 dsh-pet 注入补丁；带 `kotana-patches.json` 的定制构建默认跳过上游在线更新，避免菜单被覆盖；配置 `KOTANA_PET_UPDATE_API` 指向自有源时仍可更新。
- watch 自动派单与派发记录落盘尚未实现。
- agent 岗位与任务分析已经参与派活选择：先按建议岗位匹配，没有匹配时回退 dsh，再回退第一个可真实调用的 agent；软件清单随工单下发。真实调用目前覆盖 dsh、Claude Code、Antigravity。
- 连接测试只验证命令或服务可达，不发起模型对话；真实调用只发生在 `/agents test <id>`，执行前必须在 CLI 确认，不能自动触发。Antigravity 的 `agentapi new-conversation` 是否返回文本取决于客户端版本；Gemini 桌面版只展示，不可通过 CLI 调用。
- `/tools` 默认只展示可调用软件，`--include-uncallable` 展示目录内的不可调用软件，`--all` 追加注册表里未收录的其他已安装程序（只给名称、版本、发布者、路径，不编造功能）；注册表只用于定位已配置 GUI 软件的安装目录，不受扫描盘限制；扫描盘控制额外的文件系统搜索，默认系统盘；未安装软件只给替代方案，不自动安装。
- Provider 凭据由启动器写入 Windows 凭据管理器（目标名 `Kotana/provider/<provider>`）；`data/config.json` 只保存非敏感设置。Provider 密钥环持久化仍未实现。
- 启动器与便携包已实现：`pnpm launcher:build` 构建 `kotana-launcher.exe`，`pnpm pack:portable` 组装便携包；仍未提供安装器、开机自启与自动更新。无头模式在便携包里由启动器注入环境变量与可选 API Key。
