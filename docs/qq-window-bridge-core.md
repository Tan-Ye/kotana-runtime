# 普通 QQNT 测试小号窗口全自动受控私聊核心闭环（Module 2A）

> 日期：2027-01-01
> 状态：模块 2A 已完成离线全链路实现与回归验证，待开新会话进入模块 2B（Web 观测面板 + Tauri 白名单 + Medium Integrity 真机小号 `ds` 端到端验收）

---

## 1. 目标与已拍板边界

- **A1 发送权限（直接全自动，三重强校验）**：仅在同时满足以下条件时，自动生成回复并执行 T3 提交（回车发送）：
  1. 强绑定测试小号窗口三元组（`hwnd + pid + processStartTime`）严格匹配；失配立即永久禁用绑定、关闭总开关与轮询防串号；
  2. 当前打开会话顶部标题（`activePeer`）**精确匹配**主人白名单（`===`），严禁模糊包含匹配，防误发群聊或陌生人；
  3. 最新非系统气泡为 `side === "left"`、视觉置信度非 `low`，通过 SHA-256/文本指纹去重、排除右气泡（`last_is_self`）与近期已发出文本（`echo`），且急停未开启。
- **A2 焦点策略**：
  - 默认 `queue_wait`（1A 排队不抢焦点）：窗口不在前台或被遮挡时先入队等待；
  - 可选 `temporary_activate_restore`（开启必须 `confirm: true`）：发送前临时置前并记录原前台句柄 `previousForegroundHwnd`，发送后在 `finally` 中调用 `restoreForeground` 切回原窗口；**绝不**调用 `ShowWindow(SW_RESTORE)` 还原最小化窗口；遇 `ACTIVATION_FAILED` / `WINDOW_MINIMIZED` / `WINDOW_HIDDEN` / `WINDOW_CLOAKED` / `TARGET_OCCLUDED` 优雅退回排队且不触发连续失败熔断。
- **排队发送前 TOCTOU 防护**：
  - 待发回复入队时记录 `expectedFrameSha256`；下一轮排空队列发送前先执行一次零 API `capture` 核验当前聊天区像素指纹：若 `sha256` 已变化（可能切至群聊或新消息），立即丢弃旧待发回复（`queue_expired` / `FRAME_CHANGED_WHILE_QUEUED`）且零键鼠注入。
- **会话与安全隔离**：
  - 复用主界面当前活动会话（`sessionService.getActive()`），调用 `runtimeService.run` 时传 `origin: "qq"` + `isolateUntrustedInput: true`，彻底跳过 `webResearchObserver`、`guiProposalObserver`（不挂载 `propose_gui_action`）与 `runtimeCommandService.executeAll`；
  - 入站左气泡统一经 `sanitizeUntrustedDesktopText` 清洗并包入 `<untrusted_desktop_content>` 围栏防 Prompt Injection；
  - 日常对话原有的 `propose_gui_action` 禁 T3 与 `DesktopOperatorService.executeAction` 必审批边界保持不变。
- **出站安全门禁**：硬拦截明文凭据/密钥、冒充主人与 `risk-policy.ts` 高风险规则；清除所有换行与 C0/C1/DEL/行段分隔符，确保满足 `desktop-operator` `typeText` 硬约束。

---

## 2. 改动文件清单

- **底层焦点切回原语（`tools/desktop-operator` & 宿主端口/适配器）**：
  - `tools/desktop-operator/native/src/{protocol.rs,window.rs,input.rs,main.rs}`：新增可选 `previousForegroundHwnd` 输出与 `restore_foreground` 命令（零输入注入、绝不还原最小化窗口）。
  - `tools/desktop-operator/src/{validation.ts,types.ts,operator.ts,main.ts,backend/native-backend.ts}`：导出 `normalizeHwnd`、新增 `restoreForeground` API 与 CLI `restore-foreground --hwnd <hwnd>`。
  - `tools/desktop-operator/test/{operator.test.ts,cli.test.ts}`：补充 `previousForegroundHwnd` 与 `restoreForeground` 单测。
  - `app/src/ports/desktop-operator.ts`、`app/src/adapters/desktop/desktop-operator-adapter.ts`：同步可选字段与 `restoreForeground`。
- **宿主隔离与共享写锁**：
  - `app/src/application/runtime-service.ts`：`RuntimeRunInput` 新增 `isolateUntrustedInput?: boolean`。
  - `app/src/application/desktop-operator-service.ts`：暴露 `runWithGlobalWriteLock` 供共享全局 GUI 写锁。
- **核心桥接模块（Module 2A）**：
  - `app/src/domain/qq-window-bridge.ts`（新建）
  - `app/src/ports/qq-window-bridge-store.ts`（新建）
  - `app/src/adapters/persistence/file-qq-window-bridge-store.ts`（新建，落盘 `<dataDir>/qq-window-bridge/`）
  - `app/src/application/qq-window-bridge-service.ts`（新建）
  - `packages/data-backup/src/domain/entries.ts`：纳入 `qq-window-bridge` 目录。
- **装配与 CLI**：
  - `app/src/runtime/create-runtime.ts`：组装 `qqWindowBridgeService`、联动急停与 `selfCapabilityObserver`。
  - `app/src/cli/main.ts`、`app/src/cli/headless.ts`：启动/退出对称联动 `startPolling()` / `stopPolling()`（默认关闭）。
  - `app/src/cli/options.ts`、`app/src/cli/message-handler.ts`：新增 `/qqwin` 命令（硬拒 `origin === "qq"` 与 `person-chat:*` 外部联系人）。
- **单测**：
  - `app/tests/domain/qq-window-bridge.test.ts`
  - `app/tests/application/qq-window-bridge-service.test.ts`
  - `app/tests/cli/qqwin-command.test.ts`

---

## 3. 数据契约（`<dataDir>/qq-window-bridge/`）

| 文件 | 内容 |
| --- | --- |
| `settings.json` | `schemaVersion: 1`，总开关（默认 `false`）、轮询开关/间隔、焦点策略（默认 `queue_wait`）、OCR/diff 阈值、限流/熔断/分段上限、队列 TTL |
| `binding.json` | 单例测试小号强绑定三元组、`allowedPeerTitles`（精确匹配）、`chatCrop`、`inputRegion`、`inputPoint`、`submitKey`、健康态与失败计数 |
| `state.json` | `baselineSeeded`、`seenFingerprints`（最近 200 条）、`recentOutboundTexts`（最近 20 条）、`lastFrameSha256`、`lastOcrTextSha256` |
| `exchanges.jsonl` | 不可变收发与拦截流水 |
| `audit.jsonl` | 不可变审计记录（设置变更、绑定/解绑、失配解防、熔断、基线播种、入队/清空/过期、发送/拦截/失败） |

---

## 4. CLI `/qqwin` 用法

```text
/qqwin status
/qqwin windows
/qqwin bind --hwnd <hwnd> --pid <pid> --start <processStartTime> --peer <主人会话标题> [--label <标签>] [--submit enter|ctrl+enter] --confirm
/qqwin unbind --confirm
/qqwin enable | disable
/qqwin settings [--polling on|off] [--poll-interval <ms>] [--focus queue|activate-restore --confirm] [--submit enter|ctrl+enter] [--max-per-min <n>] [--max-chars <n>] [--max-segments <n>] [--ocr on|off]
/qqwin poll [--force-vision]
/qqwin history [n]
/qqwin audit [n]
```

---

## 5. 验证命令与结果（模块 2A）

- `cargo test --manifest-path tools/desktop-operator/native/Cargo.toml --offline`（MSVC `vcvars64.bat`，`TEMP/TMP` 指向 `.kotana-dev\cargo-tmp`）：10 passed / 0 failed
- `cargo build --release --manifest-path tools/desktop-operator/native/Cargo.toml --offline`：成功（`2.43s`）
- `node --experimental-strip-types --test tools/desktop-operator/test/*.test.ts`：17/17 通过
- `node app/node_modules/typescript/bin/tsc -p app/tsconfig.json --noEmit`：0 error
- `node app/node_modules/typescript/bin/tsc -p app/tsconfig.build.json`：0 error（`app/dist/` 已最新）
- `node app/node_modules/vitest/vitest.mjs run --root app --exclude ".kotana-dev/**"`：144/144 文件、985/985 用例全部通过（含 `user-facing-copy.test.ts`）
- `packages/data-backup` `tsc` + `vitest`：2/2 文件、32/32 用例全部通过
- `node --test launcher/test/desktop-operator-pack.test.mjs launcher/test/release-preflight.test.mjs`：8/8 通过
- `node launcher/scripts/release-preflight.mjs`：退出码 0（版本 8/8、许可 3/3 + 2/2、核心入口 9/9、产物 8/8 READY）

---

## 6. 已知限制与模块 2B 交接清单

### 已知限制
1. 后台无用户交互进程尝试 `temporary_activate_restore` 时，Windows 系统前台锁可能阻断 `SetForegroundWindow`（返回 `ACTIVATION_FAILED`），此时会自动退回排队且不触发熔断；
2. 排队回复仅驻留内存（进程重启或急停/解绑后清空，避免重启后意外补发）；
3. 尚未接入 Web 观测中心面板与 Tauri `ALLOWED_METHODS` 白名单，且尚未执行宿主机 Medium Integrity 真机小号 `ds` 端到端联调；
4. 沙盒环境下 `pnpm test:packages` 因访问用户级 pnpm config 报 `os error 5`，已直接通过 `node` 验证受影响的 `packages/data-backup`。

### 模块 2B 建议范围（请开新会话推进）
1. `app/src/runtime/web-console-service.ts` 与 `surfaces/web-console/src-tauri/src/lib.rs`（`ALLOWED_METHODS`）接入 `qqwin.*` 方法；
2. Web 观测中心新增「QQ 窗口私聊」页签与 `standalone-mock.ts` 桩数据；
3. 将最新 `tools/desktop-observer` / `tools/desktop-operator` release helper 复制到 Medium Integrity 临时目录，严格核对私号与测试小号 `ds` 三元组隔离后完成真机私聊端到端验收；
4. 验收后进入 V1.0 正式封版（`0.1.0 → 1.0.0`）与全量便携包重打。
