# `desktop-observer` 主界面观测面板与便携包分发（模块 1–3）

本文档汇总路线 2（Windows 桌面感知）已完成的前 3 个只读模块契约、Web 控制台布局、便携包分发与发版预检方案。

---

## 模块回顾

1. **模块 1 — 独立只读工具包（`tools/desktop-observer/`）**
   - 遵守 `docs/TOOLS_API.md` 双入口契约：零副作用库入口 `exports["."]` + 独立 CLI `exports["./entry"]`（`schemaVersion: 1`），零 npm 运行时依赖，不依赖 `app/`、不读环境变量、不写默认路径。
   - 底层为独立 Rust 原生辅助程序 `desktop-observer-helper.exe`（release ~964 KB）：启动启用 `PER_MONITOR_AWARE_V2`；严格基于 `PrintWindow(PW_RENDERFULLCONTENT)` 后台局部截图（禁用桌面 DC `BitBlt`）；强绑定三元组 `hwnd + pid + processStartTime` 校验与截图后 TOCTOU 二次复核；帧指纹（SHA-256 / 64-bit dHash / 空白帧诊断）、像素 diff、WinRT `Windows.Media.Ocr` 本地粗筛（默认 `zh-Hans-CN` + 2x）及只读 `IUIAutomation` 树探针。
2. **模块 2 — `app/` 宿主侧只读接线**
   - 完整落地 `domain/desktop-observer.ts` → `ports/desktop-observer{,-store}.ts` → `adapters/{desktop/desktop-observer-adapter,persistence/file-desktop-observer-store}.ts` → `application/desktop-observer-service.ts` → `runtime/{tool-paths,create-runtime,web-console-service}.ts`。
   - 默认零绑定、默认关闭云端视觉外发（`visionOutboundEnabled: false`）、默认关闭自动轮询、`visionMaxTokens: 4096`（规避推理模型思考 token 耗尽截断）。
   - 无变化 0 API 调用，遇 `WINDOW_BINDING_MISMATCH` 自动禁用防串号，遇 `finishReason === "length"` 且正文为空诚实标 `vision_truncated`。
   - 已接入 CLI `/desktop`（硬拒绝外部联系人会话）、控制面与 Tauri `ALLOWED_METHODS` 的 10 个 `desktop.*` 接口，以及 `packages/data-backup` 的 `desktop-observer` 目录条目。
3. **模块 3 — Web 观测中心「桌面感知」第 9 页签与便携包分发**
   - 开发者观测层（`observer`）新增第 9 页签：`{ value: "desktop", label: "桌面感知" }`（[views.ts](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/web/src/lib/views.ts)）。
   - 面板组件：[observer-desktop-panel.tsx](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/web/src/components/observer-desktop-panel.tsx)：
     - 顶部状态与运行计数卡片（就绪/急停、本地筛查计数、视觉精读与思考截断计数、安全拦截与失配解防计数）；
     - 门禁与参数设置表单（`visionOutboundEnabled`、`ocrPreScreenEnabled`、`ocrLanguage`、`ocrScaleFactor`、`visionMaxTokens`、`pollingEnabled`、`pollIntervalMs`）；
     - 只读候选窗口扫描与强绑定表单（仅枚举元信息、点选三元组、支持「右 2/3 聊天区 `0.33,0,0.67,1`」归一化裁剪预设、勾选二次确认 `confirm: true` 后提交）；
     - 已绑定窗口列表（健康徽章、失配红灯警示、单次观测/强制精读/只读 UIA 树/启停/解绑）；
     - 最近观测记录（状态、云端 API 标记、OCR 粗筛文本、结构化聊天左右气泡摘要）与不可变审计流水。
   - 离线检视桩 [standalone-mock.ts](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/web/src/lib/standalone-mock.ts) 已补齐全部 10 个 `desktop.*` 方法及 3 个多实例/最小化示例窗口。

---

## 便携包分发与发版预检

- **打包辅助模块**：[desktop-observer-pack.mjs](file:///d:/code-tasks/kotana-runtime/launcher/scripts/desktop-observer-pack.mjs)（`stageDesktopObserverTool({ toolDir, helperExe, outDir })`）。
- **正式便携包布局**（与 `app/src/runtime/tool-paths.ts` 正式环境默认路径 1:1 对齐）：
  ```text
  <installDir>/tools/desktop-observer/
  ├── package.json
  ├── src/
  └── desktop-observer-helper.exe
  ```
- [pack.mjs](file:///d:/code-tasks/kotana-runtime/launcher/scripts/pack.mjs) 支持可选参数 `--desktop-observer-helper <路径>`，默认依次查找 `native/target/release/` 与 `native/target/debug/`，校验零符号链接后自动纳入 `portable-manifest.json` 固定文件 SHA-256 校验。
- [release-preflight.mjs](file:///d:/code-tasks/kotana-runtime/launcher/scripts/release-preflight.mjs)：
  - `REQUIRED_SOURCE_ENTRIES` 新增 `"tools/desktop-observer/src/index.ts"`；
  - `artifacts` 新增 `desktop-observer-helper-exe` 只读产物就绪度检查。

---

## 验证命令

```bash
# 前端类型检查与构建
node surfaces/web-console/node_modules/typescript/bin/tsc -p surfaces/web-console/web/tsconfig.json --noEmit
node surfaces/web-console/node_modules/vite/bin/vite.js build --config surfaces/web-console/web/vite.config.ts

# Web 控制台单测
node --experimental-strip-types --test surfaces/web-console/test/*.test.ts

# 便携包暂存与发版预检测试 + 仓库只读预检
node --test launcher/test/desktop-observer-pack.test.mjs launcher/test/web-explorer-pack.test.mjs launcher/test/portable-manifest.test.mjs launcher/test/release-preflight.test.mjs
node launcher/scripts/release-preflight.mjs
```

---

## 业务接入（会话上下文、经历沉淀、LifeEngine 轻通知与按需对话感知）

在模块 1–3 与实机只读验收通过后，只读桌面感知已通过四条安全边界接入 Kotana 主业务闭环：

1. **外部联系人硬隔离**：`person-chat:<personId>` 会话绝不触发按需观测，绝不注入任何桌面绑定或画面摘要。
2. **`local_only` 零外发**：仅本地保留的绑定在系统提示、轻通知与外部模型/向量接口中严格脱敏，仅输出存在本地绑定或有画面更新。
3. **间接 Prompt Injection 防护**：所有来自桌面窗口的第三方文本经 `sanitizeUntrustedDesktopText` 清洗控制符/双向控制符并包入 `<untrusted_desktop_content>...</untrusted_desktop_content>` 围栏；预算截断仅作用于围栏内部。
4. **主客体隔离与诚实边界**：观察结果沉淀到 `ExperienceService` 时强制标为 `subjectType: "environment"` 与 `evidenceIds: ["desktop:<observationId>"]`（绝不混入 `self`），按帧 SHA-256 去重；无变化/最小化/失配/未开启视觉精读均如实汇报。

新增配置项（兼容旧版 `settings.json` 自动补默认值）：
- `injectToPrompt`（默认 `true`，0 绑定时零输出）：将近 24 小时有效摘要注入主人主会话上下文。
- `notifyOnChange`（默认 `false`）：后台轮询发现画面变化时经 `LifeEngineService.tryDeliverAmbientNotice`（急停 / 对话中 / 免打扰时段 / 人际外联门禁 / 用户专注）投递轻通知。
- `notifyCooldownMs`（默认 `300_000`，范围 `[30_000, 86_400_000]`）：单绑定轻通知冷却时间。

CLI 与主界面入口：
- 主人会话中自然询问已绑定窗口（如“看看小号窗口有没有新消息”）时按需触发只读观察并注入 `liveObservations`（命中写操作词如发消息/点击/改代码时绝不拦截）。
- `/desktop settings` 新增 `--inject-prompt`、`--notify`、`--notify-cooldown`、`--polling`、`--poll-interval`；`main.ts` / `headless.ts` 在启动/退出时对称联动 `startPolling()` / `stopPolling()`（默认关闭轮询）。
- Web 观测中心「桌面感知」页签同步支持配置上述 3 项设置。

---

## 后续阶段安全前置边界（未在本阶段实现）

若后续进入「受控 GUI 操作（如模拟点击/键入发送）」阶段，须先在设计上硬性锁死：
1. 与只读感知拆分为独立权限门禁，默认全关；
2. 每次动作前重新校验 `hwnd + pid + processStartTime` 强绑定三元组，绝不盲切焦点或操控私人账号窗口；
3. 高风险写动作（发送消息、点击确认等）必须经过审批/二次确认与不可变审计回执，并接受全局急停硬阻断。
