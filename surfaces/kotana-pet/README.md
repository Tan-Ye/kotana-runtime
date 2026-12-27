# Kotana Pet（纯 Rust + Win32 原生桌宠）

Kotana Pet 是一个可独立运行、可嵌入任意宿主的 Windows 轻量桌面宠物，采用 **纯 Rust + Win32 分层窗口** 实现，零 WebView2、零外部 DLL。

- **单进程低内存**：播放 VP9-alpha `.webm` 时工作集约 25~35 MB；播放 `5120×5400` 透明 WebP 精灵表（120 帧紧致包围盒裁剪并释放原大图）时工作集约 30~80 MB（仅缓存当前播放动作，与总动作数无关）。
- **无业务落盘**：桌宠自身不保存业务配置或用户数据，所有偏好（皮肤、缩放、坐标、散步、睡眠等）均由宿主持久化并通过 `settings.apply` 下发。

## 特性

- **多格式皮肤引擎**：原生支持透明 WebP 精灵表（`hunmer/aboutme-pets`）、透明 VP9-alpha `.webm` 与静态图片（PNG / WebP / GIF / JPEG）。
- **高清透明渲染**：Per-Monitor DPI V2 1:1 点对点输出、8-bit 定点双线性插值、BT.709 色彩矩阵与全范围平滑 Alpha；精灵表后台线程异步解码，解码错误通过 `error` 事件上报不静默吞掉。
- **完整交互与玩法**：
  - 按皮肤 `hitBox`（或 `aboutme-pets` 的 `regions`）精准鼠标穿透、贴边钳制与多屏断开坐标回拉；
  - 点戳弹性挤压、连击抖动、双击、左键拖拽倾斜与甩手惯性反弹；
  - 原生 Win32 全量分类多级右键菜单（不受透明窗口边界截断）；
  - GDI+ 抗锯齿一体化圆角 + 箭头气泡（支持可选表情包 PNG）；
  - 桌面自主散步（向左镜像、撞边掉头）、定时自动睡眠与任意交互唤醒。

## 快速开始

### 前置要求

- Windows 10 / 11
- Rust 1.77+（`msvc` 工具链）
- Node.js >= 22（仅用于素材同步与本地调试脚本；编译出的 `kotana-pet.exe` 本身无 Node 依赖）

### 构建与测试

```bash
# 运行 Rust 单元测试
cargo test --manifest-path Cargo.toml

# 构建 Release 可执行文件（产物：target/release/kotana-pet.exe）
cargo build --release --manifest-path Cargo.toml

# 构建 Debug 可执行文件
cargo build --manifest-path Cargo.toml
```

### 拉取上游素材

本仓库**不包含任何第三方桌宠素材**。全部角色动作包均通过脚本从上游按需拉取到 `skins-upstream/`（已加入 `.gitignore`）：

```bash
# 仅探测远端连通性与更新状态（不下载）
node scripts/sync-skins.mjs --check

# 默认按需增量拉取 dsh、gemini 核心动作（走 raw.githubusercontent.com）
node scripts/sync-skins.mjs

# 指定拉取角色（dsh / gemini / claude / gpt / qwen / glm / grok / kimi / all）
node scripts/sync-skins.mjs --pets dsh,gemini,claude

# 拉取所选角色的全部动作（含 actions.json 中的扩展动作）
node scripts/sync-skins.mjs --pets dsh,gemini --all-actions

# 使用 Git 模式（支持稀疏浅克隆或整仓更新）
node scripts/sync-skins.mjs --mode git --pets dsh,gemini
```

> **代理环境提示**：如果本机 VPN 通过系统代理端口（如 `127.0.0.1:7897`）工作且终端未继承代理变量，可临时传入：
>
> ```powershell
> $env:HTTP_PROXY="http://127.0.0.1:7897"; $env:HTTPS_PROXY="http://127.0.0.1:7897"
> node scripts/sync-skins.mjs --pets dsh,gemini --all-actions
> ```

再次执行同一命令会自动跳过已存在的 `.webp` 文件并更新最新清单。

### 本地独立调试

```bash
# 使用 skins-upstream/pets/（默认 runtime-dir 位于系统临时目录 kotana-pet-dev）
node scripts/dev-stdin.mjs

# 可显式指定运行目录或皮肤目录
node scripts/dev-stdin.mjs --runtime-dir D:\temp\pet-dev --skins-dir D:\skins
```

## CLI 契约

基础路径必须由调用方显式传入绝对路径，不从环境变量或当前工作目录推断：

| 参数 | 说明 |
| --- | --- |
| `--runtime-dir <绝对路径>` | 必填。运行时单实例锁目录（不存业务配置） |
| `--skins-dir <绝对路径>` | 运行与 `--smoke` 模式必填。皮肤包根目录（兼容 `aboutme-pets` 根目录或其 `pets/` 子目录） |
| `--stdio` | 启用 stdin JSONL 命令 / stdout JSONL 事件流模式（stdin EOF 自动优雅退出） |
| `--smoke` | 冒烟校验：参数校验、单实例锁、动态扫描皮肤、发射 `ready` 事件后退出 |
| `--status` | 查询指定 `--runtime-dir` 的运行状态（输出带 `schemaVersion` 的 JSON）后退出 |
| `-h`, `--help` | 显示命令行帮助 |

## JSONL 协议速查（`--stdio`）

每行一条 UTF-8 JSON，不含内部换行。

### 宿主 → 桌宠（stdin 命令）

格式：`{"cmd":"<命令名>","payload":{...}}`

| 命令 | 说明 | 主要 `payload` 字段 |
| --- | --- | --- |
| `bubble.show` | 展示文字气泡 | `text`（必填）、`meme?`、`durationMs?`、`priority?` |
| `state.set` | 同步宿主工作状态，驱动对应槽位动作 | `state`（`idle` / `busy` / `waiting` / `error` / `sleep`）、`label?` |
| `action.play` | 播放指定动作 | `actionId`（必填）、`loop?`、`interruptible?` |
| `menu.set` | 覆盖注册宿主右键菜单树（支持子菜单、分隔线、自定义事件与本地动作） | `items`（数组：`id`, `label`, `enabled?`, `separator?`, `children?`, `event?`, `payload?`, `localAction?`） |
| `settings.apply` | 下发或热更新运行态偏好 | `skinId?`, `skinMode?`, `layerMode?`（`topmost` / `normal` / `bottom`）, `scale?`, `position?`, `locked?`, `confineToScreen?`, `casualEnabled?`, `walkEnabled?`, `sleepAfterMinutes?`, `muted?`, `volume?` |
| `skins.refresh` | 重新扫描 `--skins-dir` 并发射 `skins.updated` | `{}` |
| `shutdown` | 优雅退出（幂等） | `{}` |

最小示例：

```json
{"cmd":"bubble.show","payload":{"text":"你好，我是 Kotana Pet！","durationMs":5000}}
{"cmd":"state.set","payload":{"state":"busy"}}
{"cmd":"menu.set","payload":{"items":[{"id":"open-ui","label":"打开面板","event":"console.toggle"}]}}
{"cmd":"shutdown","payload":{}}
```

### 桌宠 → 宿主（stdout 事件）

格式：`{"event":"<事件名>","payload":{...}}`

| 事件 | 触发时机 | 主要 `payload` 字段 |
| --- | --- | --- |
| `ready` | 启动完成 | `schemaVersion`, `pid`, `runtimeDir`, `skinsDir`, `skinId`, `skins` |
| `menu.click` | 点击未指定自定义 `event` 的宿主菜单项 | `itemId`, `label`, `payload?` |
| `custom` | 点击绑定了自定义 `event` 的菜单项或自定义交互 | `name`, `source`, `itemId?`, `payload?` |
| `position.changed` | 拖拽结束、散步落点或屏外坐标被回拉修正 | `x`, `y`, `monitor?` |
| `skin.changed` | 切换形象完成 | `skinId`, `provider?`, `actions` |
| `settings.changed` | 右键菜单修改桌宠偏好（由宿主持久化到 `pet.json`） | `layerMode?`（`topmost` / `normal` / `bottom`） |
| `skins.updated` | `skins.refresh` 扫描完成 | `skins` |
| `interaction` | 交互状态变化（`click` / `double_click` / `poke_combo` / `drag_start` / `drag_end` / `walk_start` / `walk_end` / `sleep_start` / `wake_up`） | `kind` |
| `error` | 可观测错误（命令解析失败、媒体解码失败等） | `code`, `message`, `fatal` |

## 皮肤包目录规范

`--skins-dir` 会自动扫描所有非隐藏子目录，兼容以下两种结构（也可同时共存）：

1. **`aboutme-pets` 结构**：子目录含 `manifest.json`（可选 `actions.json`、`avatar.webp`）与 `spritesheet/*.webp` 透明精灵表。
2. **自定义 `skin.json` 结构**：子目录含 `skin.json`（声明 `id`、`name`、`provider`、`baseSize`、`hitBox`、`bubbleTheme`、`slots` 等）与 `webm/`、`images/`、`memes/` 子目录。

> 缺失的动作槽位会自动安全回退至 `idle`；仅存在于目录中但未配置在 `manifest.json` 的素材只会在存在对应 `.webp` 时加入动作清单。

## 素材来源与开源协议

> **代码许可与素材许可分离**：本模块自有代码采用 **MIT** 许可（见 [`./LICENSE`](./LICENSE)），MIT 不覆盖通过脚本拉取的第三方素材限制。

- **上游素材汇总仓库**：<https://github.com/hunmer/aboutme-pets>（代码为 MIT，**素材禁止商用**）
- **上游角色与动作来源**：
  - `pets/dsh` 等衍生自 [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)（代码 MIT，大肥鱼形象遵循 **CC BY-NC-SA 4.0**，原型出自 B 站 **@上善无形**，DeepSeek 女仆鲸鱼娘设计出自 B 站 **@ZipZipPipe**，非 DeepSeek 官方形象）
  - 其余部分角色立绘与设定源自 [lokicorvus/crosspet](https://github.com/lokicorvus/crosspet) 等社区上游（遵循 **CC BY-NC-SA 4.0**）
- **使用与再分发要求**：
  - 严禁将上述第三方桌宠素材用于任何商业用途（售卖、订阅、内购、广告变现等）；
  - 公开分享、二创或二次分发必须保留上游作者署名与原仓库链接，并遵循相同协议（CC BY-NC-SA 4.0）；
  - 不得声称本项目或相关角色形象为对应模型厂商的官方产品。
