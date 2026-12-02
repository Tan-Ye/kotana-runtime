# Kotana

本地优先、模型解耦的个人管家运行时。

Kotana 的定位是「派活的人」：接收任务、判断派给哪个下属、生成工单、等结果、验收、汇报。它自己不执行有外部副作用的动作——读写文件、跑命令这类事派给 `dsh headless`。

## 仓库结构

```text
app/                   Kotana Runtime 骨架与工具集成方（Runtime、CLI、SDK、值班台接口层）
agent-scanner/         工具：本机 agent 与本地模型服务检测
behavior-collector/    工具：本机行为采集器（.NET）
butler/                工具：行为分析库（Node）
launcher/              工具：轻量启动器（Rust + 纯 Win32 托盘，管理 Runtime 与设置）
persistent-memory/     库：持久化记忆、排序与嵌入适配器（workspace 包）
qq-channel/            工具：QQ 外接进程（连接、凭据、扫码、outbox）
software-scanner/      工具：本机软件检测（可调用软件 + 常见 GUI 安装，用途、调用方式、替代方案）
task-analyzer/         工具：派活任务文字分析（类型、复杂度、建议岗位）
web-console/           工具：值班台（Tauri 壳 + React 页面；业务数据只读，设置中心可写）
dsh-pet-main/          本地桌宠源码（按 pet.source.json 拉取，不入库）
pet.source.json        桌宠源码固定仓库与 tag
docs/                  工具 API 暴露规范
```

- `app/` 是项目骨架：负责会话、记忆、Provider、编排和 CLI，并按规范接入工具。
- `launcher/` 是独立的轻量启动器：纯 Win32 托盘，不使用 Tauri/WebView2；负责设置、Windows 凭据与 Runtime 启停，并向值班台提供本机控制 API。
- `web-console/` 是独立的值班台工具（Tauri 壳 + React 页面），由 Kotana 的 `/web` 命令或启动器启停；业务数据由 Kotana 的 `WebConsoleService` 通过子进程 JSONL 提供，设置中心通过启动器控制面写入。
- `persistent-memory/` 是 `persistent-memory` 的本地 workspace 实现，`app/` 通过 workspace 依赖直接使用。
- `dsh-pet-main/` 是桌宠 Electron 源码；桌宠是 Kotana 的唯一表达出口，构建产物暂存到 `app/resources/pet`。Git 中只保留 `pet.source.json`，源码与产物都不入库。
- `behavior-collector/` 与 `butler/` 都属于工具，遵守 [工具 API 暴露规范](docs/TOOLS_API.md)。工具不拥有数据目录、程序路径或端口的默认值，由 `app/` 显式传入。
- 根目录 `package.json` 只做 workspace 脚本转发；也可以直接进入 `app/` 执行同样的 pnpm 命令。

## 快速开始

```bash
pnpm install
pnpm build
pnpm launcher:dev        # 启动器：托盘 + Runtime；首次运行自动打开设置中心
```

也可以继续使用 CLI：`pnpm kotana cli`，在 CLI 里用 `/web start` 打开值班台。

桌宠是 Kotana 的唯一表达出口。开发环境首次启动发现桌宠缺失或源码版本变化时，会按 `pet.source.json` 拉取固定 tag 的源码并自动打包一次；生产环境只使用随包版本或在线更新，不执行本地构建。桌宠最终启动失败时，Kotana 会直接退出并给出原因。需要换源码地址时直接修改 `pet.source.json` 的 `repo` 与 `tag`。

## 启动器与便携包

`kotana-launcher.exe` 是一个小型常驻进程：无控制台窗口，托盘提供 Runtime 启停、打开值班台和退出；启动器还负责写入 `config.json`、保存 Windows 凭据，并通过本机控制 API 为值班台设置中心供数。

- 首次运行（没有 Provider 或缺少 API Key）会自动打开值班台并进入设置中心。
- 没有 API Key 时 Runtime 仍会启动；只有真正调用模型、派活或 QQ 对话时才返回「未配置 API Key」。
- 设置保存后不会热重载，需要点击「重启 Runtime」或从托盘重启。
- 值班台由启动器管理时以 `--no-tray` 启动，关闭窗口只隐藏；再次打开会聚焦已有窗口。
- `kotana-launcher --stop` 请求已有启动器退出；`kotana-launcher --status` 打印状态。

便携包：

```bash
pnpm launcher:build
pnpm pack:portable          # 输出 dist-portable/
```

产物布局：`node.exe + kotana-launcher.exe + app/ + pet/ + web-console/ + data/`。缺少 Runtime、值班台或桌宠时打包脚本会给出对应构建命令。

## 常用命令

所有命令都可以在仓库根目录执行：

```bash
pnpm typecheck       # TypeScript 类型检查（Runtime + 值班台）
pnpm build           # 编译 Runtime
pnpm test            # 运行 Runtime 测试
pnpm launcher:dev    # 构建并启动调试版启动器
pnpm launcher:build  # 构建 release 启动器
pnpm launcher:test   # 启动器 Rust 测试
pnpm pack:portable   # 组装便携包
pnpm web:build       # 构建值班台前端资产
pnpm web:dev         # 只预览值班台前端（没有 Kotana 数据）
pnpm console:build:debug  # 构建值班台调试 exe，供 Kotana /web start 使用
pnpm console:build   # 打包值班台安装包
pnpm pet:build       # 一次性打包桌宠并暂存到 app/resources/pet
pnpm pet:check       # 检查桌宠构建版本是否与源码一致
```

值班台的数据来自 Kotana，单独运行 `console:dev` 或浏览器预览时只会看到未连接提示。真实联调流程：

```bash
pnpm console:build:debug
set KOTANA_WEB_CONSOLE_EXE=<仓库绝对路径>\web-console\src-tauri\target\debug\kotana-web-console.exe
pnpm kotana cli
# 在 CLI 里执行 /web start
```

## 配置

配置从 `app/.env` 读取，示例见 `app/.env.example`。主要配置项：

- Provider：`KOTANA_PROVIDER`、`KOTANA_MODEL`、`KOTANA_API_KEY`、`KOTANA_BASE_URL`
- 数据目录：`KOTANA_DATA_DIR`，开发环境默认 `app/.kotana-dev/`
- 记忆检索：`KOTANA_EMBEDDING_*`，配置齐全时启用嵌入语义排序
- 外部工具：`KOTANA_COLLECTOR_EXE`、`KOTANA_COLLECTOR_DATA_DIR`、`KOTANA_BUTLER_LIB`
- 桌宠：`KOTANA_PET_EXE` 可显式指定可执行文件；`KOTANA_PET_AUTOBUILD=off` 关闭开发环境自动打包；`KOTANA_PET_UPDATE=off` 关闭生产环境在线更新

Provider 的非敏感设置也可以写在数据目录的 `config.json`（`provider`、`model`、`baseUrl`），环境变量优先级更高。API Key 由启动器写入 Windows 凭据管理器（目标名 `Kotana/provider/<provider>`），不会写入 `config.json` 或其他运行数据；启动 Runtime 时只通过环境变量注入。

无头常驻模式（供启动器使用）用 `kotana run` 启动；它不创建交互提示，控制信息写入数据目录的 `control.json`，退出由信号或控制接口触发。Runtime 同一数据目录只允许一个实例。

## 工具集成

采集器、分析器、agent 检测与软件检测都是独立工具，`app/` 只负责集成：

1. 路径按显式配置或 `<dataDir>/tools/…` 解析。
2. 适配器只在被调用时启动进程或加载库，不阻塞 Runtime 启动。
3. 工具失败显式报错，运行日志保留原始事件。

新增工具时先遵守 [docs/TOOLS_API.md](docs/TOOLS_API.md)，再在 `app/src/ports` 定义端口、在 `app/src/adapters` 实现适配器。

## 值班台

`web-console/` 是独立的展示工具：任务、日志、采集、记忆、软件与历史会话保持只读；设置中心是唯一写入入口，通过启动器控制面修改 Provider/模型/BaseUrl/API Key、启停 Runtime 和 QQ 绑定。

- Kotana 用 `/web start|stop|status` 控制值班台生命周期；启动器也通过 Runtime 的控制接口启停值班台。Kotana 退出时关闭自己拉起的值班台。
- 数据统一由 `app/src/runtime/web-console-service.ts` 从 Runtime 端口提供，值班台不读文件、不直接调用兄弟工具。
- 值班台入口默认 `<dataDir>/tools/web-console/kotana-web-console.exe`，可用 `KOTANA_WEB_CONSOLE_EXE` 覆盖。
- 启动器管理值班台时传 `--no-tray`：不创建第二个托盘图标，关闭窗口只隐藏。

## 文档

- [Kotana 说明](app/docs/overview.md)
- [值班台与 Kotana 的定位](web-console/docs/positioning.md)
- [工具 API 暴露规范](docs/TOOLS_API.md)

## 许可

代码采用 MIT，详见 [LICENSE](LICENSE)。第三方素材与立绘许可见 [NOTICE.md](NOTICE.md) 和 `web-console/web/public/personas/CREDITS.md`。大肥鱼形象为 CC BY-NC-SA 4.0，不得用于商业用途。
