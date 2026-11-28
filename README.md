# Kotana

一个拥有长期记忆和人格的个人管家运行时。它不自己动手：接收任务，判断该派给谁，写好工单派出去，验收结果回来汇报。

Kotana 当前默认使用大肥鱼人格形象和 DeepSeek 模型，但系统设计不依赖于特定模型或平台。真正干活的"下属"是 `dsh headless`；本地分析和采集由 `butler` / `behavior-collector` 承担。契约见 [docs/steward/](docs/steward/README.md)。

> 致谢：可选的外部桌宠对接 [dsh-pet](https://github.com/PC2005-cloud/dsh-pet)（作者 PC2005-cloud，代码 MIT）。
> 大肥鱼形象原型「溟月」出自 B 站 @上善无形，DeepSeek 版设计出自 B 站 @ZipZipPipe，形象为 CC BY-NC-SA 4.0（非商业）。

## Tauri 桌面应用

当前桌面 UI 使用 Tauri 2：WebView 只通过 SDK 的 `TauriKotanaTransport` 调用 Runtime，
Rust 只负责 IPC 和 Node Runtime 子进程，不承载领域规则。

开发运行：

```powershell
pnpm install
pnpm tauri:dev
```

`pnpm web:dev` 只启动 Vite 开发服务器（`web/`）：页面在普通浏览器里没有 Tauri IPC（`window.__TAURI_INTERNALS__`），
会显示一段说明，不能连接 Runtime。需要真实数据时一律用 `pnpm tauri:dev`。

生产打包：

```powershell
pnpm tauri:build
```

打包产物会生成在：

```text
src-tauri/target/release/bundle/msi/
src-tauri/target/release/bundle/nsis/
```

正式安装时会把 Node.js、编译后的 Runtime 和 UI 一起打包。正式运行数据由 Runtime 写入安装目录下的 `data/`；开发环境默认写入工作区 `.kotana-dev/`，也可以通过 `KOTANA_DATA_DIR` 覆盖。

NSIS 卸载器会提供“卸载时清除 Kotana 数据”选项：不勾选时保留 `data/`，勾选时清除该目录。

## 本地 CLI

开发环境可以先复制 `.env.example` 为 `.env`，填写 DeepSeek 配置：

```powershell
kotana cli
# 工作区开发时也可以使用：pnpm kotana cli
```

CLI 默认使用 `.env`，也可以指定配置文件：

```powershell
kotana cli --env-file .env.local
```

当前支持 `/help`、`/new`、`/sessions`、`/session`、`/close`、`/memory <关键词>`、`/task <要做的事>`、`/qq` 和 `/exit`。
模型返回的命令（切换模式、写记忆等）直接执行，不再询问 `[y/N]`。

### 接 QQ 私聊

第一版只做私聊：手机 QQ 扫码绑定后，Kotana 作为机器人用你的账号私聊对话，走同一个长期会话和同一份记忆。

```powershell
pnpm kotana cli
/qq bind     # 终端打印二维码，手机 QQ 扫码
/qq status   # 看绑定与连接状态
/qq say 在吗  # 主动推一条（不需要你先说话）
/qq off      # 解绑并停止通道
```

- 凭据存在 `<数据目录>/channels/qq/credentials.json`（权限 0600，只在本机）。
- 扫码时记下你的 openid 作为白名单；不在白名单里的私聊消息直接丢弃。
- 桌面端启动时会按凭据自动连接，不用每次手动开；改 Provider 后通道会自动切到新配置。
- 主动推送（`/qq say`）走 QQ 的主动消息：不带 `msgId`、占平台每日额度，不是无限量；`/qq say` 在没有连接时会临时连一下、发完就断，避免把桌面端挤下线。
- 群聊 @、流式消息暂不支持；同一个小程序的 `appId` 同时只能有一个连接，桌面端和 CLI 别同时开着 QQ 通道。
- 回复按 1200 字切段发送；单条消息重复投递会按消息 ID 去重。

派活默认在当前工作目录干活，也可以显式指定：

```powershell
pnpm kotana cli --work-dir D:\code-tasks
# 然后输入：/task 检查昨天的采集数据，给我一句话结论
```

派活走 `dsh headless`，需要环境里有 `DEEPSEEK_API_KEY`（headless 不共享桌面版的凭据）。

### 试一下语义检索

记忆检索默认按主题词排序。想换成硅基流动的 `BAAI/bge-m3`，在 `.env` 里加四行：

```text
KOTANA_EMBEDDING_PROVIDER=siliconflow
KOTANA_EMBEDDING_API_KEY=sk-xxx
KOTANA_EMBEDDING_BASE_URL=https://api.siliconflow.cn/v1
KOTANA_EMBEDDING_MODEL=BAAI/bge-m3
```

然后跑一条命令，直接对比两种排序：

```powershell
node scripts/compare-retrieval.mjs
```


## SDK 与 UI

Runtime 对外由 `RuntimeFacade` 隔离，SDK 通过 `KotanaTransport` 调用，前端不直接访问 Runtime 内部 Service：

```text
web/（React 状态层）→ KotanaClient → KotanaTransport → RuntimeFacade → Runtime
```

当前有两种 Transport：

- `LocalKotanaTransport`：Node 进程内调用，适合 CLI、脚本和测试。
- `TauriKotanaTransport`：WebView 通过 Tauri IPC 调用独立 Node Runtime。

正式发布时，桌面设置面板收集模型和 API Key，并通过 `updateProviderConfig()` 在内存中注入；API Key 不写入会话、记忆或运行日志。

## 当前 UI

桌面 UI 位于 `web/`（React + Vite + Tailwind + shadcn/ui），已包含：

- 会话创建、切换、关闭和消息流式显示（Markdown 渲染）
- 「新对话」下方的长期「聊天」会话：像 QQ 一样一对一保留，工作会话继续独立运行
- 流式取消和中途错误提示
- 会话列表显示“消息数 + 最近更新时间”，不再有恒为真的状态字
- 任务创建、开始、暂停和恢复，暂停时可以记下“做到哪了”
- 本地记忆搜索、创建和归档
- 运行日志、模型设置（Provider / 模型 / Base URL / API Key）
- 深浅色主题与窄屏抽屉布局
- 外部桌宠对接（dsh-pet 独立版，可选，见下）：启停、配置、说话与碎碎念

界面只有两栏：左边是会话，右边是对话。任务、记忆、日志和模型设置都收在左下角“设置”里，
点开是一个带左侧导航的对话框，主界面留给对话本身。派活入口目前只在 CLI（`/task`），界面还没做。

### 形象与配色跟着模型走

形象和界面配色是模型配套的：用 DeepSeek 时是它的官方蓝 `#4D6BFE`，桌宠和空态显示的是鲸鱼娘立绘（`web/public/personas/deepseek.png`）；换成别的 Provider 会回到 Kotana 自己的墨绿和矢量鲸鱼。当前 `KOTANA_PROVIDER` 决定用哪一套，设置面板里能看到现在生效的是哪一套。

新增一套只需要三处：`web/src/lib/persona.ts` 里加一条 Provider 映射，`web/src/index.css` 里加一段 `[data-persona="…"]` 颜色变量块，要立绘的话把图片放进 `web/public/personas/` 并在 `web/src/components/persona-avatar.tsx` 登记。

立绘来自社区创作，署名与授权说明见 `web/public/personas/CREDITS.md`（作者 YunYueSama，仓库 [codex-deepseek-pet](https://github.com/YunYueSama/codex-deepseek-pet)，本项目只做了等比缩放）。没有立绘或图片加载失败时会自动回退到矢量鲸鱼。

应用图标也用同一套形象：`src-tauri/icons/` 下的 `icon.ico` / `icon.icns` / 各尺寸 PNG 都是 DeepSeek 蓝鲸标志（蓝底白鲸），网页 favicon 在 `web/public/brand/`。想整体换一套，把一张 1024×1024 的 PNG 丢给 `pnpm tauri icon <路径>` 就会重新生成全套。

### 使用其他 OpenAI 兼容 Provider

DeepSeek 之外，任何兼容 OpenAI Chat Completions 的服务都可以接入：

```text
KOTANA_PROVIDER=openai
KOTANA_BASE_URL=https://api.siliconflow.cn/v1
KOTANA_MODEL=Qwen/Qwen2.5-72B-Instruct
KOTANA_API_KEY=sk-xxx
```

`KOTANA_BASE_URL` 必填（`/chat/completions` 会自动拼接）。

## 常驻与可靠性

桌面版启动后常驻在托盘：主窗口关掉只是收起，Runtime 继续跑；真正退出走托盘菜单的「退出 Kotana」。退出时会把它自己拉起的桌宠一起关掉（你自己另外开的 dsh-pet 不受影响）。设置面板里有「开机自启」开关，写的是当前用户的 `HKCU` 注册表，不需要管理员权限（开发构建下会明确拒绝）。

后台还做了四件小事，都是接外部渠道之前必须先有的底座：

- **后端自动重启**：Node Runtime 崩了会被 Rust 拉起，界面重新 hydrate，不用手动重启应用。
- **日志轮转**：`run-events.jsonl` 超过 2 MiB 就改名归档，只保留最近 5 份。
- **入站幂等**：`InboundLedger` 记住处理过的消息 id，平台重推不会重复回答、重复写记忆。
- **出站合并**：`OutboundBatcher` 把流式增量攒成整句，按最小间隔发出，避免逐 token 刷屏和被限流。

## 桌宠

应用启动时会打开一个透明、置顶、不进任务栏的桌宠窗口，默认停在右下角。它是 Kotana 的形象出口，页面在 `web/public/pet/`，构建后落在 `web-dist/pet/`。

- **会动**：待机时循环呼吸动画，每隔 20–40 秒随机东张西望或走两步；点它会随机播一个点击回应；按住可以拖动整个窗口（拖动时播被拎起来的动画）。
- **会说话**：启动完成时用气泡报一句状态，之后 Kotana 需要表达时通过 `pet:say` 事件写气泡（`pet_say` 命令也能直接触发）。
- **右键菜单**：连接 QQ（生成绑定二维码，扫码后自动重连）、暂停采集、恢复采集、桌宠设置、打开主界面、隐藏桌宠。
- **桌宠设置**：右键「桌宠设置」打开独立设置窗口，左侧五个分区——外观（人物大小 80–140%、停靠角落、始终置顶、气泡字号）、行为（空闲小动作及其间隔、点击回应、拖拽动画）、说话（气泡时长、碎碎念开关/间隔/台词）、连接（QQ 绑定状态、采集暂停/恢复，读的是真实状态）、关于。配置存 `<数据目录>/pet/prefs.json`，保存后桌宠窗口即时生效（缩放、角落、置顶、字号、各类间隔）。
- **设置窗口用系统标题栏**：试过 `decorations(false)` 加自绘标题栏，但 WebView2 在无边框窗口下内容区会空白，所以暂时保留系统标题栏——功能完整，只是外观上多一条系统标题栏。
- **形象来源**：角色素材（8 段 webm 动画）与角色配置（`assets/config.jsonc` 里的体型、动画分组、物理参数）取自 [dsh-pet](https://github.com/PC2005-cloud/dsh-pet)（MIT，角色形象授权跟随原作者声明）。我们只取角色内容和角色相关设置，Electron 主进程、聊天面板、设置面板、多语言、DSH 路由这些都没有带过来；动画播放、拖拽、气泡、菜单都是自己用 Tauri 重写的轻量实现。
- **已知限制**：只有一只宠物；没有区域级点击穿透（整窗可点）；不做跨窗口物理碰撞；睡觉、投喂、语音这些细节能力没有迁移，后续按需再加。

### 可选：外部 dsh-pet 独立程序

旧的「把 dsh-pet 当外部显示程序拉起来」方案还保留着（设置 → 桌宠里可以启停），它和上面的内置桌宠二选一：内置桌宠不依赖任何外部程序，推荐日常用内置的。外部程序方案的能力与坑如下：

- **安装包已自带**：`dsh-pet-0.4.9-win-x64/` 会被打进安装包（`src-tauri/tauri.conf.json` 的 `bundle.resources`），装完直接打开「设置 → 桌宠」点「启动桌宠」即可——路径由 Rust 侧解析后通过 `KOTANA_PET_BUNDLED_EXE` 交给 Node，不用手填。
- **源码运行或自定义版本**：把解压后的目录放在仓库根目录（`.gitignore` 已忽略，不进仓库），或在数据目录建 `pet/companion.json` 写入 `{"exePath": "D:/tools/dsh-pet/dsh-pet.exe"}`（等价于设置环境变量 `KOTANA_PET_EXE`，优先级最高）。
- 点「启动桌宠」后，在「试说一句」里发一句，确认它真的说出来。
- **首次启动会自动解包**：dsh-pet 的素材打包在 `resources/app.asar` 里，Electron 43 从 asar 里读视频会断连接，桌宠会「窗口在、但全透明」。Kotana 在启动前把 `app.asar` 解包成 `resources/app`，并把原包改名成 `app.asar.bak-kotana`；随包目录不可写时会报错，可用 `KOTANA_PET_EXE` 指向可写目录里的程序。更新时如果带回原包，下次启动会再解一次。
- **碎碎念**：桌宠启动后，Kotana 会每隔 3–8 分钟让它说一句话，大多数来自本地台词池，每 4 句让模型按当前人格现编一句。不想要就设 `KOTANA_PET_CHATTER=off`；间隔和频率可用 `KOTANA_PET_CHATTER_MIN_MS` / `MAX_MS` / `EVERY` 调。
- **和你装的那份互不影响**：Kotana 拉起桌宠时把自己的数据目录当 `DSH_HOME` 和 `APPDATA`（`<数据目录>/pet/home`、`<数据目录>/pet/appdata`），配置、日志、Chromium profile 都是独立一份。所以你 DSH 里那个 dsh-pet 可以照常开着，Kotana 这个用自己的一套，不会互相抢。
- **更新**：「设置 → 桌宠 → 检查更新」会问 GitHub Releases；有新版本时点「安装更新」，下载约 200 MB 的 zip，解压到数据目录的 `pet/versions/<版本>/`，并把 `pet/current.json` 指过去。更新只写入数据目录，不需要管理员权限，装完下次启动生效；随包的 0.4.9 目录保持原样（首次启动时解包 `app.asar` 那一步除外）。

分工是明确的：**台词、人格、记忆全部留在 Kotana**，桌宠只是显示与动效。Kotana 通过它自己的渲染页做三件事——取锁、广播一句台词、释放锁（写接口需要令牌，令牌由 dsh-pet 自己注入页面）；不读它的素材，也不让它自己生成内容。它自己的余额、碎碎念、对话、系统通知在独立模式下不可用，我们也不依赖。

桌宠的悬停气泡、右键菜单、拖拽都由它自己负责；关掉它之后 Kotana 照常运行，只是界面里没有桌面形象。

### 关于 dsh-pet

- **是什么**：作者 [PC2005-cloud](https://github.com/PC2005-cloud) 做的 DeepSeek 大肥鱼桌宠，原本是 DeepSeek Harness 的插件，也提供不依赖 DSH 的独立版（Electron 打包，`dsh-pet-win-x64.zip` 约 198 MB，解压约 418 MB）。
- **我们怎么用它**：只把它当**外部显示程序**。Kotana 用随机调试端口在它自己的渲染页里调 `127.0.0.1` 上的本地接口（前缀 `/dsh-pet-7340`）取锁、发一句台词、释放锁；**不改它的代码和素材**，随包分发的是你下载解压的原样目录（首次启动会解包 `resources/app.asar`，只改目录形态）。
- **为什么不用它的聊天**：独立模式下它的对话、余额、碎碎念都返回 `provider-missing`——模型始终是 Kotana 这边的，人格和记忆也在 Kotana。
- **许可**：dsh-pet 代码是 MIT；素材允许开源使用，具体授权跟随角色形象授权。**若你基于它做衍生 / 改版 / 换皮，并在 GitHub 仓库、产品官网等公开渠道发布，必须附上原作者地址** <https://github.com/PC2005-cloud/dsh-pet>。随包已带上它自带的 `LICENSE.electron.txt` 与 `LICENSES.chromium.html`。
- **不想装它也没关系**：不启动桌宠时 Kotana 只是没有桌面形象，主窗口里仍会显示矢量鲸鱼或立绘。

> 注意：带上 418 MB 的桌宠后，安装包会明显变大（NSIS 压缩后预计多 100～200 MB）。不想分发它，删掉 `bundle.resources` 里那条 `../dsh-pet-0.4.9-win-x64` 即可，其余功能不受影响。

## 数据目录

开发环境默认使用工作区内 `.kotana-dev/`，正式环境默认使用安装目录下的 `data/`。
可以使用 `KOTANA_DATA_DIR` 覆盖。程序文件和运行数据分离，卸载时由安装器决定保留或清除数据。

桌面壳的 WebView2 缓存也放在数据目录里（`<dataDir>/webview/EBWebView`），不会写入 `%LOCALAPPDATA%`。
同一个数据目录只允许一个实例运行；重复启动会把已有窗口叫到前台，然后自行退出。

## 当前能力

- DeepSeek 非流式和 SSE 流式 Provider，支持重试、限流和取消
- OpenAI 兼容 Provider（硅基流动、智谱等任意兼容服务）
- 本地 JSON 会话、记忆、任务状态和 JSONL 运行日志
- 记忆检索按 `MemoryRanker` 端口排序，默认主题词，可切换成 `BAAI/bge-m3` 嵌入
- 长期记忆的创建、更新、归档与检索，模型可在对话中直接写记忆
- 行为采集控制：启动、暂停、恢复、停止本机采集器，并读取当日状态
- 数据分析函数：把采集库按日期/区间还原成时间线、日报与应用/站点/搜索统计
- 管家编排：把任务派给 `dsh headless`，验收结果并生成一句汇报（CLI `/task`）
- 内置轻量桌宠：透明置顶窗口、webm 动画、气泡说话、右键菜单、拖拽（`web/public/pet/`）
- QQ 私聊通道：扫码绑定后用自己的账号私聊，走长期会话与同一份记忆（桌面端自动重连，桌宠右键可直接扫码）
- SDK Transport 抽象和本地 Runtime Client
- Tauri 2 桌面壳、JSONL Node Runtime 宿主和 IPC 流式事件
- React 前端（`web/`）状态层和 shadcn/ui 组件
- 外部桌宠 dsh-pet 对接：启停、配置、台词广播、工作状态、碎碎念，以及检查与安装更新
- 默认大肥鱼人格（7 句描述，见 `src/domain/persona.ts`）
- NSIS 卸载默认保留 `data/`，勾选后才删除

已移除（2026-11-27 瘦身）：MCP、技能体系、工具调度、命令人工审批。Kotana 不再自己执行外部动作，危险操作全部交给下属。

## 验证

```powershell
pnpm typecheck
pnpm test
pnpm build
```

沙箱环境如果禁止子进程（vitest 会报 `spawn EPERM`），按 `AGENTS.md` 里的转译 + `vitest-sandbox.cjs` 绕法跑。

## 文档

- [docs/steward/](docs/steward/README.md)：管家循环契约（任务来源、能力目录、工单、验收与汇报、凭据与权限）
- [docs/architecture/steward-orchestration.md](docs/architecture/steward-orchestration.md)：管家编排的已实现部分（派活链路、实测数据、约束）
- [docs/kotana-concept-design.md](docs/kotana-concept-design.md)：产品概念、模式与能力边界
- [docs/architecture/overview.md](docs/architecture/overview.md)：运行时分层、端口与依赖方向
- [docs/architecture/tauri.md](docs/architecture/tauri.md)：桌面壳、IPC、托盘与外部桌宠
- [docs/architecture/sdk-and-ui.md](docs/architecture/sdk-and-ui.md)：SDK、Transport 与前端边界
- [docs/architecture/provider-contract.md](docs/architecture/provider-contract.md)：Provider 契约
- [docs/architecture/runtime-command-boundary.md](docs/architecture/runtime-command-boundary.md)：命令执行与派活权限边界
- [docs/acceptance/local-runtime-boundary.md](docs/acceptance/local-runtime-boundary.md)：本地运行时验收清单
- [AGENTS.md](AGENTS.md)：给协作者和 AI 的开发约定与实现补充
- [FREEZE.md](FREEZE.md)：冻结背景与解冻记录

## 许可与署名

**代码许可与素材许可是分开的，不要混着理解。**

- **大肥鱼形象（鲸鱼娘）**：CC BY-NC-SA 4.0（署名 · **非商业** · 相同方式共享）。
  原型「溟月」出自 B 站 @上善无形，DeepSeek 版（女仆鲸鱼娘）设计出自 B 站 @ZipZipPipe。
  声明原文：
  > 大肥鱼是遵守 CC BY-NC-SA 4.0 协议的形象，不可以以任何形式商业化。
  因此：**包含随包立绘的发行包不得用于售卖、内购、广告变现等商业用途**；
  再分发需保留署名、注明许可，并以相同方式共享；不得声称是 DeepSeek 官方产品。
- **外部桌宠 dsh-pet**：代码 MIT；素材允许开源使用，授权跟随上面的形象授权；
  基于它做的衍生 / 改版 / 换皮，在 GitHub 仓库、产品官网等公开渠道上必须附上
  <https://github.com/PC2005-cloud/dsh-pet>。本项目不修改它的代码与素材，只按官方发布包原样随安装包分发（`bundle.resources`），运行时通过本地接口通信。
- **DeepSeek 名称与鲸鱼标志**：商标归 DeepSeek，本项目仅在「当前使用 DeepSeek 模型」
  的意义上使用，不代表官方发行。
- **本项目自有代码**：**MIT**，全文见 [LICENSE](LICENSE)。
  代码可以自由使用、修改、再分发；但注意 MIT 不覆盖随包素材——带立绘的发行包仍受上面的非商业限制。
  想商业化，请替换 `web/public/personas/` 下的立绘（`WhaleAvatar` 矢量兜底不受限）。

完整条款、上游文件与维护要求见 [NOTICE.md](NOTICE.md)；立绘登记见
[web/public/personas/CREDITS.md](web/public/personas/CREDITS.md)。


