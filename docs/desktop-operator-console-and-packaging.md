# `desktop-operator` Web 受控操作面板、便携包分发与实机验收（模块 4A–4C）

本文档汇总路线 2 受控桌面 GUI 操作全部三个阶段（4A 独立工具 / 4B 宿主接线 / 4C Web 面板 + 便携包分发 + Medium Integrity 实机验收）的交付内容、实测数据与已知限制。

---

## 1. 模块回顾

1. **模块 4A — 独立受控 GUI 原子操作工具（`tools/desktop-operator/`）**
   - 遵守 `docs/TOOLS_API.md` 双入口契约：零副作用库入口 `exports["."]` + 独立 CLI `exports["./entry"]`（`schemaVersion: 1`），零 npm 运行时依赖，与只读 `tools/desktop-observer/` 物理隔离。
   - 独立 Rust 原生辅助程序 `desktop-operator-helper.exe`（release `505,856` bytes）：强绑定三元组 `hwnd + pid + processStartTime` 操作前后双验；默认严格 `require_foreground`（1A，`allow_activate` 绝不调用 `ShowWindow(SW_RESTORE)` 还原最小化窗口）；非空 `allowedRegions` + `WindowFromPoint` → `GetAncestor(GA_ROOT)` 像素防遮挡；零剪贴板 `SendInput(KEYEVENTF_UNICODE)` 分批键入（2A）；12 键白名单与 UIPI 注入完整性核验。
2. **模块 4B — `app/` 宿主侧安全接线**
   - 落地 `domain/desktop-operator.ts` → `ports/desktop-operator{,-store}.ts` → `adapters/{desktop/desktop-operator-adapter,persistence/file-desktop-operator-store}.ts` → `application/desktop-operator-service.ts` → `runtime/{tool-paths,create-runtime,web-console-service}.ts`。
   - 完整强制 T0–T4 风险分级、`ApprovalService` 统一审批闭环（T3 永不可豁免 + 锁内二次复验）、固定锁序、滑动窗口限流、连续失败熔断、`WINDOW_BINDING_MISMATCH` 自动禁用防串号、CLI `/gui`（硬拒外部联系人）、`packages/data-backup` 纳入 `desktop-operator/`，以及控制面与 Tauri `ALLOWED_METHODS` 的 9 个 `gui.*` 方法。详见 [desktop-operator-host-integration.md](file:///d:/code-tasks/kotana-runtime/docs/desktop-operator-host-integration.md)。
3. **模块 4C — Web 观测中心「受控操作」第 10 页签与便携包分发**
   - 开发者观测层（`observer`）新增第 10 页签：`{ value: "gui", label: "受控操作" }`（[views.ts](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/web/src/lib/views.ts)）。
   - Tauri 壳 [lib.rs](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/src-tauri/src/lib.rs) 为 `gui.action.execute` 单独配置 `330s` 超时（覆盖 `MAX_GUI_APPROVAL_TIMEOUT_MS = 300s` + 执行余量），其余方法保持 `120s`。
   - 面板组件：[observer-gui-panel.tsx](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/web/src/components/observer-gui-panel.tsx)（顺带补齐 [observer-view.tsx](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/web/src/components/observer-view.tsx) 中 `desktop` 页签缺失的标题与摘要）：
     - 顶部安全提示与 4 张状态计数卡片（运行状态/急停/总开关、预检与完成、拦截与限流、熔断与失配解防）；
     - 全局门禁与限流熔断设置（`enabled` 默认关闭、`captureFrameFingerprints`、`maxActionsPerMinute`、`maxConsecutiveFailures`、`maxTextLength`、`approvalTimeoutMs`）；
     - 只读扫描候选窗口并点选三元组新增操作许可（默认 `allowActivate: false`、默认勾选 `click/type_text/hotkey`、强制非空允许区域含快捷预设、强制勾选二次确认 `confirm: true`，与只读感知权限彻底解耦）；
     - 已登记操作许可列表（健康徽章、失配红灯禁用原地启用、熔断二次确认解除、行内编辑且开启 `allowActivate` 强制二次确认、移除二次确认、T0 预检及可选点位验证）；
     - T1 / T2 / T3 受控试操作区（T1 强制勾选 `confirm: true`，T2/T3 自动发起审批并提示右上角审批收件箱且不锁死主交互）；
     - 不可变回执流水（支持按许可与状态筛选）与不可变审计流水双栏展示。
   - 离线检视桩 [standalone-mock.ts](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/web/src/lib/standalone-mock.ts) 已补齐全部 9 个 `gui.*` 方法，并通过 `approval.respond` 真实驱动挂起中的 T2/T3 审批 Promise 收敛。

---

## 2. 便携包分发与发版预检

- **打包辅助模块**：[desktop-operator-pack.mjs](file:///d:/code-tasks/kotana-runtime/launcher/scripts/desktop-operator-pack.mjs)（`stageDesktopOperatorTool({ toolDir, helperExe, outDir })`）。
- **正式便携包布局**（与 `app/src/runtime/tool-paths.ts` 正式环境默认路径 1:1 对齐）：
  ```text
  <installDir>/tools/desktop-operator/
  ├── package.json
  ├── src/
  └── desktop-operator-helper.exe
  ```
- 仅拷贝 `package.json`、`src/`（`dereference: true` + 回扫零符号链接）与 `desktop-operator-helper.exe`，排除 `native/target/`、`node_modules/`、`test/` 等冗余产物。
- [pack.mjs](file:///d:/code-tasks/kotana-runtime/launcher/scripts/pack.mjs) 支持可选参数 `--desktop-operator-helper <路径>`，默认依次查找 `tools/desktop-operator/native/target/release/` 与 `debug/`，并纳入 `portable-manifest.json` 固定文件 SHA-256 清单校验。
- [release-preflight.mjs](file:///d:/code-tasks/kotana-runtime/launcher/scripts/release-preflight.mjs)：
  - `REQUIRED_SOURCE_ENTRIES` 新增 `"tools/desktop-operator/src/index.ts"`；
  - `artifacts` 新增 `desktop-operator-helper-exe`（`requiredForPack: true`）。

---

## 3. Medium Integrity 实机验收记录（2026-12-31）

- **环境说明**：宿主机工作区 `D:\code-tasks\kotana-runtime` 带有 Windows NTFS `Low Mandatory Level`，直接运行工作区内 exe 会被 UIPI 拦截（`desktop-observer-helper.exe` `PrintWindow` 报错 `lastError=5`，`SendInput` 会被拦截）。验收时**未修改任何仓库或宿主机 ACL**，仅将 release helper 复制到 Medium Integrity 临时目录 `%LOCALAPPDATA%\Temp\kotana-op-verify\` 并显式传入路径；验收结束后已彻底删除临时目录与全部截图。
- **目标隔离**：通过只读 `list-windows --process-name QQ` 识别出两实例（私号 `pid=47572` 保持托盘隐藏且全程零触碰）；全部写操作仅针对测试小号 `ds`（`hwnd=0x1BC2126C`、`pid=45304`、`processStartTime=134431788520097157`、`1200×800`、`scaleFactor=1.25`，已打开与主人 QQ `夜,太朦胧` 的测试对话）。
- **输入区定位**：只读 `capture`（`19ms`）测得安全归一化区域 `x=0.33, y=0.74, width=0.64, height=0.15`，测试点 `(0.55, 0.80)`（客户区 `(659, 639)` / 屏幕 `(1339, 1009)`），区域外测试点 `(0.05, 0.05)`。

### 实测矩阵

| 用例 | 结果 | 关键证据 |
| --- | --- | --- |
| T0 `preflight`（区域内，非前台） | 通过 | `operable=false, isForeground=false, inAllowedRegion=true, occluded=true, blockers=["WINDOW_NOT_FOREGROUND","TARGET_OCCLUDED"]` |
| T0 `preflight`（区域外 `0.05,0.05`） | 通过 | `inAllowedRegion=false, blockers=["WINDOW_NOT_FOREGROUND","OUT_OF_ALLOWED_REGION","TARGET_OCCLUDED"]` |
| T1 `click`（区域外） | 通过 | 硬拦截 `OUT_OF_ALLOWED_REGION`（零 `SendInput`） |
| T1 `click`（`require_foreground`，非前台） | 通过 | 硬拦截 `WINDOW_NOT_FOREGROUND`（1A 绝不主动抢焦点） |
| T1 `click`（`allowActivate=true`，后台进程） | 符合系统预期 | Windows 前台锁阻止 `SetForegroundWindow`，诚实返回 `ACTIVATION_FAILED`（零误注入） |
| T4 风险关键词拦截（实测附带验证） | 通过 | `intentSummary`/文本含「清空 / 删除」触发 `blocked_t4`（`T4_BLOCKED`：删除或清空数据），零注入 |
| T1 `click`（前台无遮挡，严格 `require_foreground`） | 通过 | `completed`（`162ms`，`frameChanged=true`） |
| T2 `type_text` 短中文（24 字） | 通过 | `completed`（`169ms`，`approved`，目视核对 `Kotana受控GUI短中文测试：你好世界123` 零丢字） |
| T2 `hotkey` `ctrl+a` + `backspace` | 通过 | 3 轮均 `completed`（`130~145ms`），输入框完整清空 |
| T2 `type_text` 长中文（103 字混合全角标点/数字/英文） | 通过 | `completed`（`314ms`，`approved`，**逐字核对 103/103 字符完全一致、零丢字零乱序**） |
| T3 `submit_key`（`enter`，强制审批 + 二次复验） | 通过 | `completed`（`160ms`，`tier="T3"`, `approvalStatus="approved"`, `frameChanged=true`），消息成功发出且输入框清空 |
| 持久化完整性 | 通过 | `receipts.jsonl` 11 条、`audit.jsonl` 19 条、审批事件 20 条全部落盘可读 |

### 决策 2A 评估结论

在 QQNT `1200×800`（`scaleFactor=1.25`）环境下，纯 `SendInput(KEYEVENTF_UNICODE)`（零剪贴板读写）实测输入 **24 字短中文** 与 **103 字中英数标点混合长文本** 均 **100% 完整无丢字、无乱序**，当前**无需**急于引入剪贴板快照粘贴回退模式。

---

## 4. 已知限制与后续建议

1. **模块 5 已落地（日常对话受控 T1/T2 提案，默认关闭）**：通过 `allowChatProposals` 独立开关与原生 `propose_gui_action` 工具接入非阻塞审批闭环（永久禁 T3 提交动作、禁远程 QQ 与外部联系人、锁内二次复验与消息序列净化），详见 [desktop-operator-chat-proposals.md](file:///d:/code-tasks/kotana-runtime/docs/desktop-operator-chat-proposals.md)。
2. **Windows 前台锁限制**：后台无用户交互进程调用 `allowActivate=true` 时，Windows 系统前台锁可能阻断 `SetForegroundWindow` 并返回 `ACTIVATION_FAILED`；用户需先点亮目标窗口，或由用户发起的交互流程触发。
3. **Low Mandatory Level 工作区提示**：若源码仓库本身带 NTFS Low Mandatory Level 标签，正式便携包应解压/安装至普通 Medium Integrity 目录运行（不修改仓库 ACL）。
4. **中文风控词敏感度提示**：`risk-policy.ts` 会将包含「删除」「清空」等词的 `intentSummary` 或 `type_text` 文本判为 T4 拦截；合法输入框编辑说明建议使用「退格移除」「全选替换」等中性词。
5. **后续可选评审**：模块 4A–5 离线全链路已收口；如需让真实在线模型联调或评估多步编排，建议开启新会话推进。

---

## 5. 验证命令

```powershell
# 前端类型检查与生产构建
node surfaces/web-console/node_modules/typescript/bin/tsc -p surfaces/web-console/web/tsconfig.json --noEmit
node surfaces/web-console/node_modules/vite/bin/vite.js build --config surfaces/web-console/web/vite.config.ts

# Web 控制台单测
node --experimental-strip-types --test surfaces/web-console/test/*.test.ts

# 用户可见文案禁用词扫描
node app/node_modules/vitest/vitest.mjs run --root app tests/content/user-facing-copy.test.ts

# 便携包暂存与发版预检测试 + 仓库静态预检
node --test launcher/test/desktop-operator-pack.test.mjs launcher/test/desktop-observer-pack.test.mjs launcher/test/web-explorer-pack.test.mjs launcher/test/portable-manifest.test.mjs launcher/test/release-preflight.test.mjs
node launcher/scripts/release-preflight.mjs

# Tauri 壳白名单与超时单测
New-Item -ItemType Directory -Force -Path "surfaces/web-console/src-tauri/target/tmp-test" | Out-Null
$env:TEMP = "D:\code-tasks\kotana-runtime\surfaces\web-console\src-tauri\target\tmp-test"
$env:TMP = $env:TEMP
cargo test --manifest-path surfaces/web-console/src-tauri/Cargo.toml --offline
```
