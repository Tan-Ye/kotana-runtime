# 受控桌面 GUI 操作宿主侧接线说明（Module 4B）

> 定位：在独立工具 `tools/desktop-operator/`（模块 4A）之上完成 `app/` 宿主侧安全接线、审批闭环、持久化、控制面/Tauri 白名单与 CLI `/gui`。
> **范围边界**：本模块不包含 Web 前端 React 观测面板、便携包打包脚本与日常对话模型自主触发 GUI 操作（均留待模块 4C 与后续评审）。

---

## 1. 模块分层与文件清单

| 层级 | 文件 | 职责 |
| --- | --- | --- |
| 领域层 | `app/src/domain/desktop-operator.ts` | 写授权 `GuiWriteGrant`、设置默认值与范围校验、12 键白名单与危险热键识别、T0–T4 风险分级、凭据/不可逆风控/冒充主人拦截、`ActionPreview` 脱敏预览 |
| 端口层 | `app/src/ports/desktop-operator.ts` | 与 `tools/desktop-operator` `schemaVersion: 1` 1:1 对齐的宿主抽象端口与 27 个错误码（24 工具码 + 3 宿主适配器码） |
| 端口层 | `app/src/ports/desktop-operator-store.ts` | 设置、写授权、回执流水与审计流水存储端口 |
| 适配器 | `app/src/adapters/desktop/desktop-operator-adapter.ts` | 构造零 I/O，按 `libPath` 延迟加载零副作用库入口；失败不缓存便于重试；错误码与 `AbortSignal` 归一化 |
| 适配器 | `app/src/adapters/persistence/file-desktop-operator-store.ts` | 原子写入 `settings.json` / `grants.json`，追加 `receipts.jsonl` / `audit.jsonl`（JSONL 损坏行显式抛错） |
| 应用服务 | `app/src/application/desktop-operator-service.ts` | 独立写授权生命周期、T0–T4 门禁、ApprovalService 审批闭环、T3 审批后二次复验、串行锁、限流、熔断、失配自动禁用与可选前后帧指纹 |
| 路径解析 | `app/src/runtime/tool-paths.ts` | 新增 `desktopOperatorLib` / `desktopOperatorHelperExe` 与环境变量 `KOTANA_DESKTOP_OPERATOR_LIB` / `KOTANA_DESKTOP_OPERATOR_HELPER` |
| 运行时组装 | `app/src/runtime/create-runtime.ts` | 组装 `desktopOperatorService`（复用 `approvalService`、`executionControlService` 与只读 `desktopObserverPort`），不接入自由对话模型 |
| 数据备份 | `packages/data-backup/src/domain/entries.ts` | 纳入 `desktop-operator/` 目录（`backup: true, clear: true, credential: false`）并重编 `dist/` |
| 控制面与壳 | `app/src/control-plane/method-policy.ts`、`app/src/runtime/web-console-service.ts`、`surfaces/web-console/src-tauri/src/lib.rs` | 登记并严格校验 9 个 `gui.*` 方法（`gui.grant.add` 为危险写操作，强制 `confirm=true`） |
| CLI | `app/src/cli/message-handler.ts`、`app/src/cli/options.ts` | 新增 `/gui` 命令（硬拒 `person-chat:*` 与外部联系人会话）与帮助说明 |

---

## 2. 安全硬门禁与 T0–T4 分级

1. **默认全关与权限解耦**
   - 全局 `settings.enabled` 默认 `false`。
   - 写授权 `GuiWriteGrant` 与只读 `desktop-observer` 绑定完全解耦，新增授权强制 `confirm: true` + 完整三元组（`hwnd + pid + processStartTime`）+ 非空 `allowedActions` + 非空 `allowedRegions`。
   - `allowActivate` 默认 `false`（严格 `require_foreground`）；开启 `allowActivate` 强制 `confirm: true`，且底层工具绝不调用 `ShowWindow(SW_RESTORE)` 还原最小化窗口。
2. **T0–T4 分级契约**
   - **T0 `preflight`**：只读干跑；检测到 `WINDOW_BINDING_MISMATCH` 立即自动禁用授权（`enabled: false, health: "binding_mismatch"`）。
   - **T1 `click` / `scroll`**：受非空 `allowedRegions` 约束，每次调用强制 `confirm: true`。
   - **T2 `type_text` / `hotkey`**：先过控制符拦截（含 C0/DEL/C1/`U+0085`/`U+2028`/`U+2029`）、`containsCredentialOrSecret` 凭据拦截、冒充主人检测与 `risk-policy.ts` 不可逆规则；通过后走 `ApprovalService`（`ActionPreview.kind = "desktop"`，全部文本已脱敏）。`hotkey` 硬拒 `enter` / `ctrl+enter` 防绕过 T3。
   - **T3 `submit_key` / `submit_click`**：强制走 `ApprovalService`（即使传入 `confirm: true` 也永不可豁免）。审批通过后在全局/授权串行写锁内执行二次复验：急停态、授权状态、窗口三元组、窗口可见/最小化/遮罩状态、区域白名单、前景焦点与像素遮挡（`require_foreground` 下非前台或遮挡即拦截；`allow_activate` 下已在前台仍校验无遮挡）。
   - **T4 永久硬阻断**：危险热键（`alt+f4`、`ctrl+alt+del`、`win+*`、`shift+delete`、`alt+tab`、`ctrl+shift+esc`、`ctrl+c/v/x/w/q`、`f4` 及一切不在 12 键白名单内的热键）、命中 `risk-policy.ts` 不可逆规则、冒充主人与明文凭据——零审批、零 `SendInput`，回执与审计仅记录脱敏摘要。
3. **锁顺序、限流、熔断与失配解防**
   - 绝不在持有写锁期间等待审批；审批通过后按固定顺序获取 `withGrantLock(grantId) -> withGlobalWriteLock()`，杜绝死锁与并发抢焦点。
   - 60 秒滑动窗口速率上限（默认 `12/min`，范围 `1..60`）。
   - 连续失败或 T3 二次复验失败达到 `maxConsecutiveFailures`（默认 `3`，范围 `1..10`）自动熔断禁用（`health: "circuit_open"`）；审批拒绝/超时不计入熔断；解除熔断需显式 `confirm: true`。
   - 遭遇 `WINDOW_BINDING_MISMATCH` 立即永久禁用对应写授权（`health: "binding_mismatch"`），**禁止原地重新启用**，必须移除后对目标窗口重新确认授权。
   - 全局急停 `ExecutionControlService` 拦截前置请求，并立即通过 `expireRequest` 收敛正在等待审批的请求为 `blocked_paused`。

---

## 3. 持久化 Schema（`schemaVersion: 1`）

数据目录：`<dataDir>/desktop-operator/`

- `settings.json`：`enabled`（默认 `false`）、`maxActionsPerMinute`（默认 `12`）、`maxConsecutiveFailures`（默认 `3`）、`maxTextLength`（默认 `500`）、`captureFrameFingerprints`（默认 `true`）、`approvalTimeoutMs`（默认 `120000`）、`updatedAt`
- `grants.json`：`{ schemaVersion: 1, grants: GuiWriteGrant[] }`
- `receipts.jsonl`：每行一条不可变 `GuiActionReceipt`（含 `status`、`tier`、`approvalId`、`errorCode`、`beforeFrameFingerprint`、`afterFrameFingerprint`、`frameChanged`、`durationMs`）
- `audit.jsonl`：每行一条不可变 `GuiAuditRecord`

---

## 4. 对外接口与 CLI `/gui`

### 控制面与 Tauri `ALLOWED_METHODS` 白名单（共 9 项）

| 方法 | 风险级别 | 说明 |
| --- | --- | --- |
| `gui.get` | `read` | 读取设置、写授权、近期回执、近期审计、计数器与急停态快照 |
| `gui.preflight` | `read` | T0 只读预检（检测三元组失配会自动禁用授权） |
| `gui.receipts.list` | `read` | 按 `grantId`/`status`/`limit` 查询回执 |
| `gui.audit.list` | `read` | 查询不可变审计 |
| `gui.settings.update` | `write` | 更新全局开关与阈值配置 |
| `gui.grant.add` | `dangerous`（`confirm=true`） | 新增显式确认的强绑定写授权 |
| `gui.grant.update` | `write`（开启 `allowActivate` 或重置熔断需 `confirm=true`） | 更新授权配置 |
| `gui.grant.remove` | `write` | 移除写授权 |
| `gui.action.execute` | `write` | 执行 T1–T4 受控 GUI 动作（`origin: "web"`） |

### CLI `/gui`

- 硬拒 `person-chat:*` 与外部联系人会话。
- 子命令：`status`、`enable`、`disable`、`settings`、`grant [list|add|update|remove]`、`preflight`、`click [--submit] [--confirm]`、`scroll [--confirm]`、`type`、`key [--submit]`、`receipts`、`audit`。
- 执行 T2/T3 时会立即输出 `[待审批] id=...`，便于在 Web 审批收件箱或控制接口答复。

---

## 5. 已知限制（模块 4C 已收口项见新文档）

- Web 观测中心第 10 页签「受控操作」、`launcher/scripts/desktop-operator-pack.mjs` 便携包分发与发版预检、以及 Medium Integrity 实机验收（含 24 字/103 字中文零丢字验证与 T0–T4 全链路核验）均已在模块 4C 完成，详见 [desktop-operator-console-and-packaging.md](file:///d:/code-tasks/kotana-runtime/docs/desktop-operator-console-and-packaging.md)。
- 仍**未**让日常对话模型自主发起点击/输入/发送（`runtime-service.ts`、`prompt-assembler.ts` 未改动，保留待后续独立会话评审）。
- 本机工作区 `D:\code-tasks\kotana-runtime` 带有 `Low Mandatory Level`，Tauri Rust 单测二进制运行在工作区内时需将 `TMP`/`TEMP` 指向工作区内可写子目录，实机调用原生 helper 需在 Medium Integrity 目录运行（未修改任何 ACL）。

---

## 6. 验证命令

```powershell
# 1. 构建并测试 data-backup
node app/node_modules/typescript/bin/tsc -p packages/data-backup/tsconfig.build.json
node app/node_modules/vitest/vitest.mjs run --root packages/data-backup

# 2. app/ 类型检查与全量 Vitest（排除历史产物）
node app/node_modules/typescript/bin/tsc -p app/tsconfig.json --noEmit
node app/node_modules/vitest/vitest.mjs run --root app --exclude ".kotana-dev/**"

# 3. Tauri 壳白名单单测（使用工作区内临时目录规避 Low Integrity 访问 Medium %TEMP% 拒绝）
New-Item -ItemType Directory -Force -Path "surfaces/web-console/src-tauri/target/tmp-test" | Out-Null
$env:TEMP = "D:\code-tasks\kotana-runtime\surfaces\web-console\src-tauri\target\tmp-test"
$env:TMP = $env:TEMP
cargo test --manifest-path surfaces/web-console/src-tauri/Cargo.toml --offline
```
