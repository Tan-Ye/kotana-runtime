# Kotana Runtime 开发说明

## 项目目标

Kotana 是一个本地优先、模型解耦、支持长期记忆、模式切换和可插拔技能的个人智能体运行时。

当前第一阶段只实现本地运行时，不接入 QQ、抖音和 B 站。

## 技术约定

- Runtime 使用 TypeScript 和 Node.js LTS。
- 包管理器使用 pnpm。
- 项目使用 ESM；NodeNext 配置下，本地 TypeScript 模块引用使用 `.js` 后缀。
- 源码注释使用中文。
- 运行数据与源码分离，使用 `KOTANA_DATA_DIR` 覆盖数据目录。
- 开发环境默认使用 `.kotana-dev/`，正式环境默认使用安装目录下的 `data/`。
- Rust 只用于 Tauri 桌面壳、IPC 桥接和后续独立外部工具；不能把 Rust 类型带入 Runtime 核心领域层。

## 架构边界

```text
src/domain       领域模型和领域规则
src/ports        核心端口和抽象接口
src/application  应用服务（后续添加）
src/adapters     文件存储、Provider 等具体适配器
src/runtime      运行时配置和启动组装
```

依赖方向必须保持为：

```text
adapters → ports/domain
application → ports/domain
runtime → application/ports/adapters/domain
```

领域层不能依赖：

- DeepSeek SDK
- 文件系统适配器
- CLI
- 数据库
- 具体 Rust 工具

## 数据原则
- 原始文件是事实来源，索引和缓存只能是派生数据。
- 重要领域状态必须可以从本地文件恢复。
- 会话、任务、记忆和运行日志不能只存在于模型上下文中。
- 长期聊天会话必须持久化，不能因为新建工作会话或应用重启而丢失。
- 持久化文件应带有 schema 版本，便于未来迁移。
- 不要静默吞掉数据损坏错误。

## 素材与许可

- 第三方素材的许可集中记录在仓库根目录 `NOTICE.md`，立绘另在 `web/public/personas/CREDITS.md` 登记；新增任何素材必须同步更新这两处。
- 本项目自有代码采用 **MIT**（`LICENSE`、`package.json`、`src-tauri/Cargo.toml` 三处保持一致）；改许可时三处一起改。
- 大肥鱼形象是 **CC BY-NC-SA 4.0**：不得用于商业用途，再分发需署名并以相同方式共享；不得声称是 DeepSeek 官方。
- 外部桌宠 dsh-pet 的代码是 MIT，但基于它的二创在公开渠道必须附上 <https://github.com/PC2005-cloud/dsh-pet>；安装包随包分发它官方发布包的原样目录（`bundle.resources` 里那条 `../dsh-pet-0.4.9-win-x64`），不修改其代码与素材，包内自带 Electron / Chromium 许可文本。
- 代码许可与素材许可是两回事：给代码选许可不能覆盖素材限制；商业化前必须先替换不可商用的立绘。

## 开发流程

修改代码时遵守“小步提交”的原则：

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
```

如果本地没有可用的 pnpm，可以直接使用 `node_modules/.bin/` 下的工具验证。

如果当前环境禁止 spawn 子进程（vitest 会因此报 `spawn EPERM`），可以绕开 Vite 的 TypeScript 转译：

```bash
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit false \
  --outDir .kotana-dev/test-build --rootDir . --declaration false --sourceMap false
NODE_OPTIONS="--require <仓库绝对路径>/.kotana-dev/scripts/vitest-sandbox.cjs" \
  node node_modules/vitest/vitest.mjs run --root .kotana-dev/test-build --pool=threads
```

正常机器上直接 `pnpm test` 即可，不需要这一步。

## 当前已实现

- Message、Session、Mode、Task、Memory 领域模型
- 统一 ISO 8601 UTC 时间工具
- SessionStore 端口
- 本地 JSON FileSessionStore 和 FileMemoryStore
- Provider 端口
- FakeProvider 离线适配器
- Skill、SkillRegistry 和 InMemorySkillRegistry
- ToolDispatcher 和工具参数 Schema 注册校验
- RuntimeService 基础交互编排
- RunLogger 端口和本地 JSONL 日志实现
- RuntimeState 领域快照、端口和本地 JSON 存储
- ModeTaskService 模式和任务状态应用服务
- RuntimeService 读取 ModeTaskService 的运行上下文
- Provider 应用命令提案模型
- RuntimeCommand 已支持 memory.create、memory.update 和 memory.archive 提案
- RuntimeCommandService 命令审批和执行服务
- RuntimeCommandService 已接入 memory.create、memory.update 和 memory.archive 执行
- RuntimeService 可选接入命令审批、执行和生命周期日志
- RuntimeService 接入本地 active 记忆上下文
- 长期保留的「聊天」会话使用固定 ID `kotana-companion`，与工作会话分离且不注入工作任务上下文
- MemoryService 负责通过领域规则管理记忆的创建、更新、归档和查询
- SessionService 负责会话的创建、读取、列表和关闭
- ProviderConfig 负责解析模型无关的 Provider 运行配置
- CLI 通过 .env 读取开发配置，API Key 不写入运行数据
- DeepSeekProvider 非流式文本和工具调用适配器
- Provider 配置校验、内存配置注入和 API Key 持久化隔离
- DeepSeek 网络错误、429 和 5xx 的指数退避重试
- Provider 请求限流和 DeepSeek SSE 流式响应
- createRuntime 统一组装本地 Runtime 依赖
- LocalCommandApprover 本地确定性命令审批策略
- 工具调用具备注册时超时/权限校验、运行时超时和取消边界
- 默认文件适配器共享 FileWriteQueue，文件写入按提交顺序串行化
- `kotana cli` 顶层 CLI 入口和本地交互式审批
- CLI 已消费 Runtime 流式入口，文本增量会实时写入终端

- RuntimeService 已提供无工具文本流式入口 `runStream()`，完成后持久化 assistant 消息和运行日志
- RuntimeService 已支持流式工具调用增量聚合、工具执行和后续 Provider 轮次
- RuntimeService 已统一处理流式取消、中途失败和调用方提前关闭，并记录 `run.cancelled` / `run.failed` 终态
- PromptAssembler 把人格、模式、记忆、任务和技能装配成系统提示，由 RuntimeService 在每次调用 Provider 前生成
- 技能支持本地文件存储（`<dataDir>/skills/*.json`）、按模式生效和增删；文件技能只携带指令正文，不声明可执行工具
- SDK 与桌面宿主已接通 `skill.create` / `skill.remove`，界面可在设置面板查看、添加和删除技能
- 任务支持恢复检查点：`Task.checkpoint` 记录「做到哪了」，暂停时写入，恢复后保留，并进入系统提示
- 设置面板提供运行日志视图，通过 `logs.query` 只读展示最近的运行事件
- 记忆检索走 `MemoryRanker` 端口，默认 `TopicMemoryRanker` 按主题词重叠打分；设置 `KOTANA_EMBEDDING_PROVIDER=siliconflow` 后改用 `EmbeddingMemoryRanker`，调用 `BAAI/bge-m3` 取向量并按余弦相似度排序
- 嵌入能力走 `EmbeddingProvider` 端口，`SiliconFlowEmbeddingProvider` 是当前唯一适配器；网络失败时退回主题词排序并写 `memory.rank.degraded` 日志，原始记忆仍是本地 JSON 文件，向量不落盘
- 默认人格（`src/domain/persona.ts` 的 `DEFAULT_PERSONA`）有 7 句性格描述，`PromptAssembler` 在没有注入 persona 时使用它；`PersonaService` / `FilePersonaStore` 已实现但尚未接进 `create-runtime.ts`，所以 `persona/profile.json` 目前不生效
- 桌宠碎碎念由 Kotana 自己调度：`PetChatterService` 在桌宠启动后随机等 3–8 分钟说一句，每 4 句让模型按人格现编一句；`KOTANA_PET_CHATTER=off` 可关闭，间隔与频率可用 `KOTANA_PET_CHATTER_MIN_MS` / `MAX_MS` / `EVERY` 覆盖
- MCP 接入：`src/ports/mcp-client.ts` 定义客户端端口，适配器自实现零依赖 JSON-RPC 2.0，支持 stdio（子进程逐行 JSON）与 Streamable HTTP（POST + SSE）；配置存在 `<dataDir>/mcp/servers.json`（`KOTANA_MCP_CONFIG` 可覆盖）
- `McpService` 在宿主启动后异步连接所有 `enabled` 服务器，单个失败只标记自己，不阻塞桌面或 CLI 启动；每个服务器注册成一个技能 `mcp:<id>`，工具名统一为 `mcp__<id>__<tool>`
- MCP 权限只做服务器级白名单：`allowedPermissions` 未覆盖的工具直接跳过注册（缺省只允许 `safe`，未声明只读的工具至少需要 process 或 network）
- MCP 工具结果只取 `content[].text`，超过 16 KB 截断并标注 `[truncated]`，返回前明确标注为不可信外部数据；连接、发现、失败、断开与工具失败都会写运行日志（`mcp.*`）

## SDK/UI 当前实现补充

- `RuntimeFacade` 是 SDK/UI 的稳定门面，并由 `createRuntime()` 统一组装。
- `src/sdk/` 提供 `KotanaTransport`、`KotanaClient`、本地 Transport、取消句柄和 Provider 配置注入。
- `web/` 是 React + Vite + shadcn/ui 前端：`web/src/lib/store.ts` 持有唯一界面状态，`web/src/lib/runtime.ts` 通过 Tauri IPC 建立 `KotanaClient`。
- 前端只 import `src/sdk/client.js`、`src/sdk/tauri-transport.js`、`src/sdk/errors.js`、`src/sdk/types.js` 和领域类型，不 import `src/sdk/index.js`（会把 Node 内置模块带进浏览器包）。
- `web/src/lib/ipc.ts` 统一检查 `window.__TAURI_INTERNALS__.invoke`，普通浏览器打开时显示说明页，不再抛 `reading invoke`。
- 形象与配色跟随当前模型：`web/src/lib/persona.ts` 把 Provider 映射成 `PersonaId`，写入根元素 `data-persona`；`web/src/index.css` 用 `[data-persona="…"]` 覆盖颜色 token 与 `--whale-*`，矢量鲸鱼靠这些变量换色。新增模型时加一条映射 + 一段变量块即可，不要在各组件里写死颜色。
- 人格立绘由 `web/src/components/persona-avatar.tsx` 决定：有图就用 `web/public/personas/<persona>.png`，没有或加载失败回退 `WhaleAvatar`。第三方立绘必须把署名与授权写进 `web/public/personas/CREDITS.md`，注明作者、仓库、许可和你做的修改。
- 任务、记忆、技能、日志、模型设置统一收进左下角「设置」入口打开的 `web/src/components/settings.tsx`（对话框 + 左侧分区导航），不再占用右侧一栏；`store` 对应字段是 `settingsOpen` / `settingsSection`，方法 `openSettings()` / `closeSettings()` / `setSettingsSection()`。
- 设置面板的「MCP」分区（`McpPanel`）直接展示服务器状态、工具数与失败原因，可启停、重启，并用 JSON 编辑整份配置；对应 `store` 字段是 `mcpServers` / `mcpConfigText` / `mcpBusy`，操作走 SDK 的 `listMcpServers` / `getMcpConfig` / `saveMcpConfig` / `restartMcpServer` / `setMcpServerEnabled`。
- 会话行显示「消息数 + 相对时间」（`web/src/lib/format.ts` 的 `formatRelative`），不显示恒为真的「进行中」；只有 `status === "closed"` 才值得提示。
- 第一阶段只开放休闲模式：界面不再提供模式切换，`ModeBadge` 已移除，技能创建固定 `modes: ["leisure"]`，运行模式只在设置面板里只读展示。
- Provider API Key 只存在于进程内配置对象，SDK 只返回 `hasApiKey`，不返回密钥。
- 应用图标（`src-tauri/icons/`）是 DeepSeek 蓝鲸标志的蓝底白鲸版本，网页 favicon 在 `web/public/brand/`；要整体换图标用 `pnpm tauri icon <1024 png>` 重新生成，不要手改单个尺寸。

## 当前未实现

- Provider 设置的系统密钥环持久化。

## Tauri 当前实现补充

### 桌面壳与 IPC

- `TauriKotanaTransport` 实现 SDK 的 IPC Transport，WebView 不直接导入 Node Runtime。
- `src/host/desktop.ts` 是桌面宿主（Node 侧），以 JSONL 协议与 Rust 通信，并转发会话、记忆、任务、日志、Provider 和流式聊天请求。
- `src-tauri/` 是 Rust Tauri 2 桌面边界，只负责 IPC、事件和 Node 子进程生命周期。
- `web/` 使用 Vite 构建，产物在 `web-dist/`；页面通过 SDK 和 Tauri Transport 调用 Runtime。

### 数据目录、托盘与自启

- Rust 侧按 `KOTANA_ENV` 解析运行数据目录（`KOTANA_DATA_DIR` > 开发 `.kotana-dev/` > 正式 `<安装目录>/data/`），并显式下发给 Node 子进程。
- WebView2 的 user data folder 通过 `app_directories_override` 下沉到 `<dataDir>/webview/EBWebView`，不写用户数据目录。
- 单实例守卫用标准库实现：`<dataDir>/runtime/instance.json` 锁文件 + 回环端口通知已有实例聚焦窗口，不引入第三方插件。
- Kotana 只有一个 WebView（主窗口，`capabilities/default.json` 的 windows 只有 `["main"]`）；内置的大肥鱼悬浮窗已删除，形象改由外部桌宠 dsh-pet 承担。
- `kotana_app_exit` 仍保留给前端做「退出 Kotana」，托盘菜单不再有「显示/隐藏大肥鱼」一项。
- NSIS 卸载钩子在 `src-tauri/nsis-hooks.nsh`：升级时什么都不删，用户勾选清除时只删白名单（`$INSTDIR\data` 与旧版 WebView2 缓存目录），任何情况下都不 `RmDir /r "$INSTDIR"`。
- 托盘常驻（`create_tray`，id `kotana-tray`）：菜单是「打开主界面 / 退出 Kotana」，左键单击回到主窗口；图标优先复用 exe 内嵌的 `app.default_window_icon()`，取不到时回退到 `include_bytes!("../icons/32x32.png")`（因此 `tauri` 启用 `image-png` 特性）。`TrayIcon` 句柄交给 `app.manage()` 长期持有；创建结果、图标来源与 `set_visible` 结果写入 `<dataDir>/runtime/tray.log`，托盘不可见时先看这个文件。
- 主窗口的 `CloseRequested` 被接管：托盘就绪时 `prevent_close()` + `hide()`（关窗只是收起），真正退出只能走托盘菜单；托盘创建失败时不再拦截关闭，避免窗口藏起来后无法唤回。
- 开机自启写 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的 `Kotana` 值，命令 `kotana_autostart_get` / `kotana_autostart_set`；开发构建下 `set` 直接返回错误（`target/debug/kotana.exe` 没有写注册表的意义）。
- 界面「设置」面板有开机自启开关（`web/src/lib/autostart.ts`）。

### 外部桌宠（dsh-pet）

- 外部桌宠走 `src/ports/pet-companion.ts` 端口，默认实现是 `src/adapters/pet/dsh-pet-companion.ts`。传输方式是通过随机调试端口在 dsh-pet 自己的渲染页里 `fetch` `/dsh-pet-7340` 的写接口（令牌由它自己的 `installDesktopAuth` 注入页面），Kotana 只负责「取锁 → 广播台词 → 释放锁」；台词、人设与记忆始终由 Kotana 生成，不读对方的素材与记忆。
- 桌宠程序路径的优先级：`KOTANA_PET_EXE`（显式覆盖）> `<dataDir>/pet/companion.json` 的 `exePath` > `<dataDir>/pet/current.json`（已安装的更新版本）> `KOTANA_PET_BUNDLED_EXE`（Rust 解析随包目录后传给 Node）。安装包通过 `bundle.resources` 带上 `../dsh-pet-0.4.9-win-x64`，运行时落在 `resources/_up_/dsh-pet-0.4.9-win-x64/dsh-pet.exe`；开发时直接读仓库根目录的同名文件夹。该目录已被 `.gitignore` 忽略，不入库。
- 桌宠更新：dsh-pet 自己**没有**更新接口，Kotana 从 GitHub Releases 取版本（`src/ports/pet-updater.ts` + `src/adapters/pet/dsh-pet-updater.ts`，默认 `releases/latest`、资产名 `dsh-pet-win-x64.zip`；可用 `KOTANA_PET_UPDATE_API` 指向镜像接口）。下载解压到 `<dataDir>/pet/versions/<版本>/`，再写 `<dataDir>/pet/current.json`（`{ schemaVersion, type: "pet-install", version, exePath, installedAt }`）并调用 `PetCompanion.reconfigure()`；**绝不写安装目录**，所以更新不需要管理员权限。
- 桌宠启动不做健康检查：它是别人的程序，我们只管拉起进程（`--port` 与随机 `--remote-debugging-port`），拉起后只观察 1.5 秒确认没有立刻崩溃，然后就认为「已拉起」，加载多久由它自己决定。绿色版是 Electron 应用、写接口要求渲染端令牌，所以 Kotana 不用 HTTP 直连：真实端口在它页面 `configUrl` 里，`say/work/play` 通过调试端口在它自己的渲染页里 `fetch`（令牌由 dsh-pet 的 `installDesktopAuth` 自动补），见 `src/adapters/pet/cdp.ts`。`--port` 仍被它忽略（日志里的启动横幅固定写 3080），别拿它当真实端口。
- Kotana 自己记 `<dataDir>/pet/owned.json`（`{schemaVersion,pid,debugPort,port,startedAt}`）：启动前先认领这个 pid，活着就不再拉起第二只；宿主重启后也靠它恢复「运行中」和真实端口。
- 碎碎念由 Kotana 自己调度（dsh-pet 不支持）：`src/application/pet-chatter-service.ts` 在桌宠启动后随机等 3–8 分钟说一句，大多用本地台词池 `PET_CHATTER_LINES`，每 4 句让模型按当前人格现编一句；连续失败 3 次或桌宠退出就停。环境变量 `KOTANA_PET_CHATTER=off` 关闭，`KOTANA_PET_CHATTER_MIN_MS` / `MAX_MS` / `EVERY` 可调间隔与模型频率。
- 启动前会检查 `<桌宠目录>/resources/app.asar`：存在就解包成 `resources/app`，再把原包改名成 `app.asar.bak-kotana`（`extractAsar()` + `prepareBundle()`）。原因是 Electron 43 的 `createReadStream` 打不开 asar 内的文件，桌宠的 `/dsh-pet-7340/thumb/*` 会直接断连接、表现成「窗口在但全透明」；Electron 又优先加载 `app.asar`，只解包不改名等于没解。官方没有提供关闭 asar 读取的接口，这一步是唯一不改第三方代码的修法；目录不可写时报 `unpack-failed`，可用 `KOTANA_PET_EXE` 指向可写目录里的程序。
- 桌宠的 `display` 决定它画在哪里：只有 `desktop`（或 `both`）才会出现桌面形象，`web` / `none` 只会留一个托盘或什么都没有。启动前 `DshPetCompanion.ensureDesktopDisplay()` 会把 `<DSH_HOME>/dsh-pet/main-config.jsonc` 里目标宠物的 `display` 改成 `desktop`（原文件备份为 `.bak-kotana`，解析不了的 JSONC 不硬改）。
- 桌宠第一次启动时没有配置文件：Kotana 会从它的 `resources/app/assets/config.jsonc`（解包版）或 `resources/app.asar` 里取出自带的 `assets/config.jsonc`（`readAsarEntry()` 只读，不修改程序包），把宠物设成 `desktop` 后写到 `<DSH_HOME>/dsh-pet/main-config.jsonc`。所以不要手写猜字段；真要改配置，等它跑起来后调它自己的 `GET/PUT /dsh-pet-7340/config` 接口（PUT body 形如 `{ pets: [...] }`；绿色 exe 形态需要 `x-dsh-pet-token`，Kotana 的设置卡片走 `DshPetSettingsStore` 直接读写这个 jsonc，不经过 HTTP）。
- 子进程的 stdout/stderr 会被转发到 `<dataDir>/pet/logs/spawn.log`（`captureSpawnOutput()`），启动失败信息里会带上「进程输出 + 它自己的 logs.txt 尾巴」，因为 Electron 崩溃时真正的报错只在这两处。
- 拉起桌宠前必须洗掉 `ELECTRON_RUN_AS_NODE` / `ELECTRON_NO_ATTACH_CONSOLE` / `NODE_OPTIONS`（见 `sanitizeElectronEnvironment()`）：继承这些变量时 `dsh-pet.exe` 会退化成纯 Node（`--help` 打印的是 node 用法、`--port` 报 `bad option` 并退出 9），秒退且没有任何输出，看起来就像「启动失败」。
- 如果 `spawn.log` 里出现 `Usage: node [options]` 或 `Downloading Electron`，说明进程按 Node 模式或首次下载 Electron 二进制启动（`isNodeModeOutput()` 会认出来并给出中文解释），启动失败信息里还会附上 `<dsh-pet 目录>/resources/app.asar` 是否存在、以及 Electron 缓存目录（`%LOCALAPPDATA%\dsh-pet\electron` 与 `%LOCALAPPDATA%\electron\Cache`）。
- 个别机器上 Electron 起不来（如虚拟显示器下的 GPU 沙箱崩溃，退出码 `2147483651` = `0x80000003`）时，`start()` 会自动带 `--no-sandbox` 重试一次（用户实测管理员身份能启动，说明是权限相关的沙箱问题）；也可以用 `KOTANA_PET_ARGS` 追加其它 Chromium 开关，或用 `KOTANA_PET_NO_SANDBOX=1` 一开始就走兼容模式。这些参数会接在 `--port <端口>` 之后传给桌宠。
- 拉起桌宠时总是追加 `--user-data-dir=<dataDir>/pet/appdata/profile`（`chromiumArgs()`）：dsh-pet 自己按 `%APPDATA%` 找 Chromium profile，一旦那个目录被别的实例（尤其是以管理员身份启动过的那只）建过，普通权限就拿不到单实例锁，日志里是 `process_singleton_win.cc … Lock file can not be created! Error code: 5`，表现成「启动后立刻退出（退出码 0）」。指定 profile 目录后才能和别的实例共存，启动前还会清掉残留的 `SingletonLock` / `SingletonCookie` / `SingletonSocket`。
- 桌宠与 DSH 那套互不干扰：Kotana 拉起时给子进程设置 `DSH_HOME=<dataDir>/pet/home` 和 `APPDATA=<dataDir>/pet/appdata`（路径由 `petStoragePaths(dataDir)` 统一给），配置、日志与 Chromium profile 全在数据目录里；用户自己安装的 dsh-pet（用 `~/.dsh` 与 `%APPDATA%\dsh-pet`）可以同时开着，不抢 profile、也不共用配置。这里的 `dataDir` 就是 `KOTANA_DATA_DIR` 解析出来的那个目录，所以桌宠数据与会话、记忆、日志一起走同一套规则。`DshPetCompanionOptions.dataDir` 未传时才退回旧行为（读 `$DSH_HOME`，缺省 `~/.dsh`）。
- Kotana 退出时桌宠一起退出：`runDesktopHost()` 在 stdin 关闭（Rust 退出）或收到 SIGINT/SIGTERM/SIGHUP 时调用 `client.shutdownPet()` → `PetCompanion.shutdownOnExit()`，只关**本进程拉起或 `owned.json` 认领的那只**，用户自己开的实例不动；收尾失败不阻塞退出。

### 运行日志与渠道底座

- 运行日志按大小轮转：`run-events.jsonl` 超过 `maxBytesPerFile`（缺省 2 MiB）改名为 `run-events.<时间戳>.jsonl`，只保留最近 `maxRotatedFiles`（缺省 5）份；`query()` 只读当前文件。
- 入站幂等走 `InboundLedger` 端口，`FileInboundLedger` 落在 `<dataDir>/channels/ledger/<channel>.jsonl`，语义是「先来者赢」；渠道名必须写进行内，因为文件名是转义过的。
- 出站合并走 `OutboundBatcher`：不足 `minLength`（缺省 8 字）先攒着，遇到断句符且距上次发送超过 `minIntervalMs`（缺省 1200ms）才发一段，流结束用 `flush()` 兜底。
- Node 后端退出后由 `schedule_backend_restart` 按 0.5s / 1s / 1.5s 退避最多重启三次，替换同一份 `BridgeState` 后发 `kotana://runtime-restarted`（前端收到会重新 hydrate 并刷新），三次失败发 `kotana://runtime-failed`。






