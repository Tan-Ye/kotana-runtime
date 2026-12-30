# Kotana

本地优先、模型解耦、持续存在、可自主生活与长期成长的独立数字个体运行时（兼具个人管家与任务协作能力）。

Kotana 已完成 Stage 1–5.5 核心能力建设（独立身份与 14 维三层人格、主体隔离记忆与 `local_only` 防护、月度预算网关与多角色模型路由、内在状态与自主生活空间、成长反思与自传、双层生命观测中心、已登记联系人 QQ AI 社交、环境感知与主客体隔离、多模态与受控电脑空间）；个人管家与派活协作作为其工作能力子系统：需要推进事情时，由它判断自己执行轻动作，还是生成工单派给合适的外部 agent（如 `dsh headless`、豆包、Claude Code、Antigravity），盯到验收并向你汇报。「大肥鱼」仅保留为历史兼容模板。

## 核心设计原则

区别于“给模型开裸 shell 全权接管电脑”的做法，Kotana 默认按以下边界运行：

- **本地优先，原始文件是事实来源**：会话、记忆、工单、审批与日志全部以带 `schemaVersion` 的 JSON / JSONL 落在本地数据目录；索引和向量缓存只是可丢弃重建的派生数据。
- **可控与可审计**：删文件、支付转账、代替你向未确认第三方发消息、修改系统设置、安装卸载、关机重启由领域规则与模型风控直接阻断（已登记且对方知情同意的联系人范围内支持 Kotana 以自身 AI 身份交流）；内置轻动作执行，复杂与桌面 GUI 任务交由具备对应能力的外部执行者承接，无可用执行者时明确拒绝；全局急停可随时暂停派活、自主生活活动、活跃计时与受控电脑操作。
- **宁可明确拒绝，也不瞎兜底**：能力路由只选择「声明该能力、已安装且可真实调用」的执行者，找不到就明确拒绝并说明原因，不静默回退到其他 agent。
- **凭据不落盘，外发先脱敏**：Provider API Key 保存在 Windows 凭据管理器，不写入 `config.json` 或运行数据；桌面快照与远程嵌入文本外发前均经过密钥与用户路径脱敏。
- **多端共享同一份大脑**：CLI、QQ 私聊、主界面（`web-console`）与桌宠共用同一份活动会话、记忆与审批状态，渠道只是表达与输入出口，不裁剪能力。

## 仓库结构

> 架构分层：`app/` 是唯一核心（Runtime + CLI），调用 `tools/`（独立工具）与 `packages/`（Workspace 领域库）；`web-console`、`qq-channel`、`kotana-pet` 均作为对外表达出口（`surfaces/`）；`launcher/` 管理启停、凭据与便携包；`.kotana-dev/` 统一归口开发期缓存与运行数据。

```text
app/                        Kotana Runtime 核心与 CLI（骨架拼接、消息处理、SDK、主界面接口层）
launcher/                   轻量启动器（Rust + 纯 Win32 托盘，管理 Runtime、设置、凭据与便携包）
packages/                   Workspace 领域库（persistent-memory、companion-presence、usage-metering、watch-dispatch、data-backup、runtime-doctor）
tools/                      被 Kotana 调用的独立工具（agent-scanner、behavior-collector、butler、host-actions、software-scanner、task-analyzer）
surfaces/                   对外表达出口（web-console、qq-channel、kotana-pet）
docs/                       设计文档、审计记录与工具 API 暴露规范
pet.source.json             历史归档（旧 Electron 桌宠源码记录，现已停用）
```

- `app/` 只负责骨架拼接：解析配置、构造端口与适配器、组装应用服务、管理生命周期，并提供 CLI、SDK 与主界面接口层；采集、分析、扫描、QQ 传输与领域库实现均不并入核心。
- `launcher/` 是独立的轻量启动器：纯 Win32 托盘，不使用 Tauri/WebView2；负责设置、Windows 凭据与 Runtime 启停，并向主界面提供本机控制 API。
- `surfaces/web-console/` 是独立的主界面控制台（Tauri 壳 + React 页面），由 Kotana 的 `/web` 命令或启动器启停；业务数据与控制操作由 `WebConsoleService` 通过子进程 JSONL 提供，设置中心与采集页写操作经启动器控制面。
- `packages/` 存放本地 Workspace 领域包（`persistent-memory`、`companion-presence`、`usage-metering`、`watch-dispatch`、`data-backup`、`runtime-doctor`），`app/` 通过 workspace 依赖直接使用。
- `surfaces/kotana-pet/` 是自研轻量原生桌宠（纯 Rust + Win32 分层窗口 + VP9-alpha 实时解码，零 WebView2）；皮肤素材不入 Git，通过 `pnpm pet:sync-skins` 同步至 gitignore 目录。桌宠支持 `desktop` / `headless` / `development` 运行模式，启动失败或异常退出时默认记录诊断并继续运行核心（严格退出仅作可选兼容配置）。根目录 `pet.source.json` 仅作旧 Electron 桌宠历史归档，不再参与自动拉取。
- `tools/` 下的独立工具与 `surfaces/qq-channel/` 均由 `app/` 按 [工具 API 暴露规范](docs/TOOLS_API.md) 接入。工具不拥有数据目录、程序路径或端口的默认值，由 `app/` 显式传入。
- 根目录 `package.json` 只做 workspace 脚本转发；也可以直接进入 `app/` 执行同样的 pnpm 命令。

## 快速开始

### 环境要求

- **操作系统**：Windows 10 / 11（启动器、桌面操作、行为采集与系统通知面向 Windows 设计）
- **最小核心体验（CLI）**：Node.js >= 22、pnpm
- **完整桌面形态（启动器 / 主界面 / 桌宠）**：另需 Rust 工具链（构建 `launcher`、`web-console` 与 `kotana-pet`）；桌宠形象素材通过 `pnpm pet:sync-skins` 同步

### 方式一：最轻核心体验（仅 Node，适合开发调试）

```bash
pnpm install
pnpm build
pnpm kotana cli --no-pet   # 从仓库根启动本地 CLI（使用根目录 .env 与 .kotana-dev/）
```

- 仅验证核心对话与记忆闭环时，无需 API Key 也可直接用模拟模型体验：
  `KOTANA_PROVIDER=fake pnpm kotana cli --no-pet`（PowerShell：`$env:KOTANA_PROVIDER='fake'; pnpm kotana cli --no-pet`）
- 开发环境下若不传 `--no-pet` 且本地未准备桌宠，CLI 会提示并继续运行，不阻断调试；如需在 CLI 内用 `/web start` 打开主界面，需要先具备 Rust 工具链并构建 `surfaces/web-console`。

### 方式二：完整桌面形态（启动器 + 托盘 + 主界面）

```bash
pnpm install
pnpm build
pnpm launcher:dev        # 构建并启动调试版启动器；首次运行自动打开设置中心
```

桌宠支持三种运行模式（`--mode <desktop|headless|development>`、`--headless` 或 `KOTANA_MODE`）：`headless` 模式不拉起桌宠；`desktop` / `development` 模式默认随 Runtime 启动（可在主界面设置中心开关），启动失败或异常退出时默认记录诊断并降级继续运行核心，不强制杀死核心（仅在显式设置 `KOTANA_PET_STRICT_EXIT=1` 或 `config.json` 中 `pet.strictExit: true` 时保留旧严格退出行为）。生产便携包模式只使用随包版本。

## 启动器与便携包

`kotana-launcher.exe` 是一个小型常驻进程：无控制台窗口，托盘提供 Runtime 启停、打开主界面和退出；同时负责写入非敏感 `config.json`、保存 Windows 凭据，并通过本机控制 API 为主界面设置中心供数。

- 首次运行（未配置 Provider 或缺少 API Key）自动打开主界面并进入引导 / 设置中心。
- 没有 API Key 时 Runtime 仍可启动；只有真正调用模型、派活或 QQ 对话时才返回可读的配置错误。
- Provider 设置保存后由启动器自动重启 Runtime 使配置生效，并回到未完成的引导。
- 主界面由启动器管理时以 `--no-tray` 启动，关闭窗口只隐藏；再次打开会聚焦已有窗口。
- 常用命令行参数：`--stop`（请求退出）、`--status`（查看状态）、`--verify`（校验便携包布局与完整性清单）、`--autostart enable|disable|status`（管理生产便携包当前用户的登录自启）。

组装便携包：

```bash
pnpm launcher:build
pnpm pack:portable          # 输出 dist-portable/
```

产物布局：`node.exe + kotana-launcher.exe + app/ + pet/ + tools/ + web-console/ + data/ + portable-manifest.json`。打包脚本会校验各包版本一致性并生成固定文件清单；启动器在生产便携包拉起 Runtime 前再次校验清单，任何缺失、篡改或路径逃逸都会拒绝启动（`data/` 为可变运行数据，不纳入清单）。

### 便携包全新目录安装

便携包根目录随包提供 `install-kotana.cmd` / `install-portable.mjs`，只接受完整校验通过的清单并原子安装到一个**全新目录**（可选迁移旧安装 `data/`）：

```powershell
install-kotana.cmd D:\Apps\Kotana
install-kotana.cmd D:\Apps\Kotana-v2 --data-from D:\Apps\Kotana-v1
# 等价的 Node 调用：
node install-portable.mjs --source . --target D:\Apps\Kotana
```

| 能力 | 状态 |
| --- | --- |
| 用户级开机自启（当前 Windows 用户 `HKCU\...\Run`） | 已实现 |
| 便携包全新目录原子安装，可选迁移旧 `data/` | 已实现 |
| 自动更新 | 未实现 |
| 签名与信任链 | 未实现 |
| 覆盖升级与失败回滚 | 未实现 |

安装器边界、staging 校验与验证命令详见 [launcher/README.md](launcher/README.md) 与 [docs/kotana-status-and-plan.md](docs/kotana-status-and-plan.md)。

## 常用命令

所有命令都可以在仓库根目录执行：

```bash
pnpm typecheck            # TypeScript 类型检查（Runtime + 主界面）
pnpm build                # 编译 Runtime
pnpm test                 # 运行 Runtime 测试
pnpm launcher:dev         # 构建并启动调试版启动器
pnpm launcher:build       # 构建 release 启动器
pnpm launcher:test        # 启动器 Rust 测试 + portable-manifest 清单测试
pnpm pack:portable        # 组装便携包
pnpm web:build            # 构建主界面前端资产
pnpm web:dev              # 只预览主界面前端（无 Kotana 实时数据）
pnpm console:build:debug  # 构建主界面调试 exe，供 Kotana /web start 使用
pnpm console:build        # 打包主界面安装包
pnpm pet:sync-skins       # 同步桌宠皮肤素材到 gitignore 目录
pnpm pet:build            # 构建 release 版自研桌宠（surfaces/kotana-pet）
pnpm pet:build:debug      # 构建 debug 版自研桌宠
pnpm pet:test             # 运行自研桌宠 Rust 测试
```

主界面的数据来自 Kotana，单独预览前端只会看到未连接提示。真实联调流程：

```bash
pnpm console:build:debug
set KOTANA_WEB_CONSOLE_EXE=<仓库绝对路径>\surfaces\web-console\src-tauri\target\debug\kotana-web-console.exe
pnpm kotana cli
# 在 CLI 里执行 /web start
```

## 配置

配置默认从**当前工作目录的 `.env`** 读取（可通过 CLI `--env-file <path>` 显式指定）；示例模板见 `app/.env.example`。优先级：系统环境变量 > `.env` > `<dataDir>/config.json`（仅非敏感字段）。主要配置项：

- **Provider**：`KOTANA_PROVIDER`、`KOTANA_MODEL`、`KOTANA_API_KEY`、`KOTANA_BASE_URL`
- **数据目录**：`KOTANA_DATA_DIR`，开发环境默认为启动目录下的 `.kotana-dev/`（启动器从仓库根启动，即仓库根 `.kotana-dev/`），正式环境为 `<installDir>/data/`
- **记忆嵌入检索**：`KOTANA_EMBEDDING_*`，默认启用 SiliconFlow `BAAI/bge-m3` 混合排序（缺少 Key 时告警并自动降级本地主题词排序，显式设为 `none`/`off` 可关闭）；外发 `/embeddings` 前默认执行密钥与本机用户路径脱敏
- **外部工具**：`KOTANA_COLLECTOR_EXE`、`KOTANA_COLLECTOR_DATA_DIR`、`KOTANA_BUTLER_LIB`
- **桌宠**：`KOTANA_MODE`（`desktop` / `headless` / `development`）、`KOTANA_PET_EXE`、`KOTANA_PET_DIR`、`KOTANA_PET_SKINS_DIR`、`KOTANA_PET_AUTOSTART=off`、`KOTANA_PET_STRICT_EXIT=1`（可选严格退出回滚开关）

Provider 的非敏感设置也可写在 `<dataDir>/config.json`（`provider`、`model`、`baseUrl`），环境变量优先级更高。API Key 由启动器写入 Windows 凭据管理器（目标名 `Kotana/provider/<provider>`），不会写入 `config.json` 或其他运行数据，启动 Runtime 时仅通过环境变量注入。

无头常驻模式（供启动器使用）用 `kotana run` 启动：不创建交互提示，控制信息写入 `<dataDir>/control.json`，同一数据目录由 `runtime.lock` 保证单实例运行。

## 工具集成

采集器、分析器、agent 检测、软件检测、任务分析、宿主机动作与 QQ 通道都是独立工具，`app/` 只负责集成：

1. 路径按显式配置或部署布局解析：开发环境用仓库 `tools/` 下的对应目录，正式环境用 `<installDir>/tools/…`；不再从运行数据目录 `<dataDir>/tools` 猜测。
2. 工具的运行数据统一放在当前环境的数据目录：例如采集器实例数据为 `<dataDir>/collector`。
3. 适配器只在被调用时启动进程或加载库，不阻塞 Runtime 启动。
4. 工具失败显式报错，运行日志保留原始事件。

新增工具时请先遵守 [docs/TOOLS_API.md](docs/TOOLS_API.md)，再在 `app/src/ports` 定义端口、在 `app/src/adapters` 实现适配器。

## 主界面

`surfaces/web-console/` 是分级权限的本地控制台（独立表达出口）：任务、日志、采集与历史会话默认只读，同时提供记忆编辑/归档/真删除、人格与主动关心设置、单价配置、工单取消/重试、审批收件箱与数据备份清理等白名单操作；对话发送复用 CLI 共享消息处理；设置中心与采集页写操作经启动器控制面。

- Kotana 用 `/web start|stop|status` 控制主界面生命周期；启动器也通过 Runtime 的控制接口启停主界面。Kotana 退出时关闭自己拉起的主界面。
- 数据统一由 `app/src/runtime/web-console-service.ts` 从 Runtime 端口提供，主界面不读业务文件、不直接调用兄弟工具。
- 主界面可执行文件默认按部署布局（开发环境 `surfaces/web-console/src-tauri/target/...`，正式环境 `<installDir>/web-console/...`）解析，可用 `KOTANA_WEB_CONSOLE_EXE` 显式覆盖。
- 启动器管理主界面时传 `--no-tray`：不创建第二个托盘图标，关闭窗口只隐藏。

## 文档

- [当前状态与整体推进计划](docs/kotana-status-and-plan.md)
- [Kotana 说明](app/docs/overview.md)
- [主界面与 Kotana 的定位](surfaces/web-console/docs/positioning.md)
- [工具 API 暴露规范](docs/TOOLS_API.md)
- [工具目录总览](tools/README.md)
- [领域库目录总览](packages/README.md)
- [表达出口目录总览](surfaces/README.md)
- [文档目录索引](docs/README.md)
- 子项目定位：[app](app/README.md)、[launcher](launcher/README.md)、[web-console](surfaces/web-console/README.md)、[qq-channel](surfaces/qq-channel/README.md)、[agent-scanner](tools/agent-scanner/README.md)、[behavior-collector](tools/behavior-collector/README.md)、[butler](tools/butler/README.md)、[host-actions](tools/host-actions/README.md)、[software-scanner](tools/software-scanner/README.md)、[task-analyzer](tools/task-analyzer/README.md)、[persistent-memory](packages/persistent-memory/README.md)、[companion-presence](packages/companion-presence/README.md)、[usage-metering](packages/usage-metering/README.md)、[watch-dispatch](packages/watch-dispatch/README.md)、[data-backup](packages/data-backup/README.md)、[runtime-doctor](packages/runtime-doctor/README.md)

## 许可

代码采用 MIT，详见 [LICENSE](LICENSE)。第三方素材与立绘许可见 [NOTICE.md](NOTICE.md) 和 `surfaces/web-console/web/public/personas/CREDITS.md`。大肥鱼形象为 CC BY-NC-SA 4.0，不得用于商业用途。
