# web-console

## 项目定位

Kotana 值班台：Tauri 壳加 React 页面的分级权限本地界面（表达出口之一）。业务历史数据默认只读，白名单内支持记忆/人格/单价/工单控制/审批/数据清理与对话发送（复用 CLI 共享消息处理）；设置中心与采集页经启动器写入。

## 界面骨架与 `chat` 主界面（v2 重构）

- **外壳布局**：取消传统顶栏 + 侧栏 T 字分割，采用「左侧一体式管家导航栏（[rail.tsx](web/src/components/rail.tsx)）+ 右侧悬浮圆角主画布（[app.tsx](web/src/app.tsx)）」。当前首屏默认进入 `chat` 主界面（暂不开放旧主控台入口）。
- **多主题切换**：顶栏内建 `宣纸 (porcelain)` / `夜班 (abyss)` / `墨青 (sage)` 三档主题胶囊，色阶统一定义于 [index.css](web/src/index.css) 并同步映射 `--k-*` 与 `--desk-*` 语义变量。
- **管家头像管理**（[butler-avatar.tsx](web/src/components/butler-avatar.tsx) + [ui-preferences.ts](web/src/lib/ui-preferences.ts)）：
  - 默认使用自有 Q 版大肥鱼头像（`public/personas/kotana-chibi-192.jpg` / `kotana-chibi-512.jpg`，加载失败自动回退至自绘矢量 [whale-avatar.tsx](web/src/components/whale-avatar.tsx)）；
  - 点击侧栏或管家名片头像可打开「管家头像管理」：支持上传 PNG / JPG / WebP / GIF（前端自动居中裁剪压缩为 256×256 Data URL）、保存历史记录（上限 16 条，相同内容自动去重）、重命名、随时切换历史头像或删除记录（删除当前使用中的头像会自动回退至默认头像）。
- **本地外观存储契约**：
  - 键名：`kotana.web-console.ui-preferences.v1`（位于 WebView2 数据目录 `<dataDir>/web-console/webview`）；
  - 结构：`{ schemaVersion: 1, theme, activeAvatarId, savedAvatars, inspectorOpen }`；
  - 损坏处理：JSON 解析失败或版本不匹配时不静默吞掉错误，界面提示可读原因并提供显式「重置修复」。
- **`chat` 全类型映射**（[chat-timeline.ts](web/src/lib/chat-timeline.ts) + [chat-view.tsx](web/src/components/chat-view.tsx)）：
  - 时间线五分支判别联合 `TimelineItem`：`user-message`（带 `cli / qq / web` 来源标签）、`assistant-message`（含 `proactive` 主动关心徽标与深色代码块复制）、`dispatch-card`（实时合并 `dispatches` / `dispatchDetails`，覆盖全部 10 种 `DispatchStatus`、6 种 `DispatchStepKind`、产物 `file | directory`、5 类 `MemoryType` 长期记忆提示与 `ActionableError`）、`memory-card`、`system-card`；
  - 输入舱上方内联桌面写操作审批条（`InlineApprovalDock`，支持展开 `ActionPreview` 预览详情并跨端批准/拒绝）；
  - 右侧可折叠「管家侧栏」（`ButlerInspector`），实时绑定持久化 `Persona`、本机执行者 5 种 `CapabilityExecutorStatus` 与生效记忆 / 今日采集节律。

## 职责边界

负责：

- 展示会话、工单、记忆、日志、采集与软件清单；
- 通过 stdin/stdout JSONL 向 Kotana 请求白名单内的数据与控制方法（含 `chat.send`、`dispatch.cancel/retry`、`approval.respond` 等）；
- 设置中心与采集页通过 `launcher_request` 调用启动器控制面；
- 窗口、托盘、单实例与关窗隐藏。

不负责：

- 不直接读写 `<dataDir>/config.json` 或凭据，也不直接调用兄弟工具；
- 不另写聊天逻辑：对话发送复用 CLI / QQ 的共享消息处理；
- 不实现 Runtime 业务判断或任务路由。

详细定位与 IPC 契约见 [docs/positioning.md](docs/positioning.md)。

## 独立启动与自检模式（不破 `TOOLS_API.md` 契约）

生产二进制 `kotana-web-console` 严格遵守 [docs/TOOLS_API.md](../../docs/TOOLS_API.md) 原则 1：不设隐式缺省路径，裸跑缺少 `--data-dir <绝对路径>` 时直接报错退出。为满足**脱离 Kotana 主程序独立启动看界面与自动化自检**的需求，提供以下三种脚本模式（共用零外部依赖的 [standalone-mock.ts](web/src/lib/standalone-mock.ts)，不依赖 `app/`）：

1. **真 Tauri 桌面窗口独立运行**（`pnpm console:standalone` 或 `pnpm --dir surfaces/web-console standalone`）：
   - 由 [scripts/standalone.mjs](scripts/standalone.mjs) 自动分配隔离临时数据目录、拉起本机启动器 HTTP 桩（`<dataDir>/launcher/control.json`）并通过 stdio JSONL 完成 `hello` 握手与白名单数据响应；
   - 若当前终端未加载 MSVC `link.exe` 导致无法重编桌面壳，自动挂载本地 `127.0.0.1:1420` Vite 前端服务并复用已有 debug 桌面壳，确保始终呈现最新前端代码。
2. **真 Tauri 非交互端到端自检**（`pnpm console:smoke` 或 `pnpm --dir surfaces/web-console smoke`）：
   - 自动校验「缺参报错契约 → 未运行 `--status` → 真窗口握手与首屏 JSONL 请求往返 → 在线 `--status` → `--quit` 退出」并输出 JSON 报告。
3. **浏览器 1 秒秒开离线检视**（`pnpm console:preview` 或 `pnpm --dir surfaces/web-console preview`）：
   - 启动 Vite 开发服并显式开启离线界面检视模式（顶栏明确标注「离线界面检视模式 · 模拟数据」）；普通浏览器直接打开 `pnpm web:dev` 时仍默认展示 `MissingIpc` 说明页，可点击按钮显式进入检视。
4. **与主程序开发目录联调**（`pnpm console:dev`）：
   - 由 [scripts/dev.mjs](scripts/dev.mjs) 自动传入 `KOTANA_DATA_DIR` 或仓库根 `.kotana-dev` 调用 `tauri dev`。

## 验证方式

在 `surfaces/web-console/` 目录执行：

```bash
node node_modules/typescript/bin/tsc -p web/tsconfig.json
node --experimental-strip-types --experimental-specifier-resolution=node --test test/*.test.ts
node node_modules/vite/bin/vite.js build --config web/vite.config.ts
cargo test --manifest-path src-tauri/Cargo.toml
node --experimental-strip-types --experimental-specifier-resolution=node scripts/standalone.mjs --smoke --no-rebuild
```

（常规环境亦可直接运行根目录 `pnpm console:preview`、`pnpm console:standalone`、`pnpm console:smoke`。）
