# QQ 窗口受控私聊 Web 观测面板与 Tauri 白名单（Module 2B）

> 日期：2027-01-01
> 状态：**已完成离线全链路 + Medium Integrity 真机测试小号 `ds` 端到端联调验收（2027-01-01），可开新会话进入 V1.0 正式封版**

---

## 1. 交付内容

### 后端控制面与接口层
- [method-policy.ts](file:///d:/code-tasks/kotana-runtime/app/src/control-plane/method-policy.ts) 新增 9 个 `qqwin.*` 方法策略：
  - 只读（`read`）：`qqwin.get`、`qqwin.windows.list`、`qqwin.exchanges.list`、`qqwin.audit.list`
  - 写入（`write`）：`qqwin.settings.update`（切换到 `temporary_activate_restore` 需 `confirm: true`）、`qqwin.binding.update`（解除熔断需 `confirm: true`）、`qqwin.poll`
  - 危险（`dangerous`，控制面强制 `confirm: true`）：`qqwin.binding.set`、`qqwin.binding.clear`
- [web-console-service.ts](file:///d:/code-tasks/kotana-runtime/app/src/runtime/web-console-service.ts) 完成全部 9 个 `qqwin.*` 方法的参数严格校验与分发；
- [web-console-service.test.ts](file:///d:/code-tasks/kotana-runtime/app/tests/web-console-service.test.ts) 新增 `qqwin.*` 分发、`confirm: true` 门禁及与 Tauri `ALLOWED_METHODS` 的对齐断言（使用 `import.meta.url` 解析路径，兼容任意工作目录）。

### Tauri 展示壳白名单
- [lib.rs](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/src-tauri/src/lib.rs) 的 `ALLOWED_METHODS` 新增上述 9 个 `qqwin.*` 方法，并补充 `is_allowed_method` 单元测试断言。

### Web 观测中心前端与离线桩
- [views.ts](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/web/src/lib/views.ts)：`ObserverTab` 新增 `"qqwin"`（开发者观测中心第 11 页签：`QQ 窗口私聊`）。
- [types.ts](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/web/src/lib/types.ts)：新增与 `QqWindowBridgeSnapshot` 1:1 对齐的 14 个前端视图类型。
- [tauri-transport.ts](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/web/src/lib/tauri-transport.ts)、[runtime.ts](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/web/src/lib/runtime.ts)、[store.ts](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/web/src/lib/store.ts)、[app.tsx](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/web/src/app.tsx)：完整透传 9 个 `qqwin.*` 方法与 `observerTab` 路由分支。
- [observer-qqwin-panel.tsx](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/web/src/components/observer-qqwin-panel.tsx)（新建）与 [observer-view.tsx](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/web/src/components/observer-view.tsx)：
  - 安全红线提示、4 张状态计数卡片（运行状态、检测与回复、待发队列、安全门禁）；
  - 全局设置表单（`enabled`、`pollingEnabled`、`pollIntervalMs`、`focusMode` 切换 `temporary_activate_restore` 强制勾选确认、`ocrPreScreenEnabled`、限流与分段参数）；
  - 只读 QQ 候选窗口扫描、点选三元组、主人会话顶部标题白名单、提交键与二次确认绑定；
  - 当前绑定卡片（健康徽章、失配禁用原地启用、熔断二次确认解除、单轮检测/强制精读、二次确认解绑）；
  - 最近收发与判定流水、不可变审计流水双栏展示。
- [standalone-mock.ts](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/web/src/lib/standalone-mock.ts)、[standalone-mock.test.ts](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/test/standalone-mock.test.ts)、[view-helpers.test.ts](file:///d:/code-tasks/kotana-runtime/surfaces/web-console/test/view-helpers.test.ts)：补齐 9 个 `qqwin.*` 可交互离线桩及样式/路由测试覆盖。

---

## 2. 离线验证命令与实测结果

- `node app/node_modules/typescript/bin/tsc -p app/tsconfig.json --noEmit` & `tsc -p app/tsconfig.build.json`：0 error（`app/dist/` 已最新）
- `node app/node_modules/vitest/vitest.mjs run --root app --exclude ".kotana-dev/**"`：144/144 文件、993/993 用例全部通过（含 `user-facing-copy.test.ts`、`web-console-service.test.ts` 35/35、`qq-window-bridge-service.test.ts` 15/15、`create-runtime.test.ts` 12/12）
- `node surfaces/web-console/node_modules/typescript/bin/tsc -p surfaces/web-console/web/tsconfig.json --noEmit` & `vite build`：0 error（`dist-web/` 已重建，来自 `81dcc92`/`199533e`）
- `node --experimental-strip-types --test surfaces/web-console/test/*.test.ts`：52/52 通过
- `cargo test --manifest-path surfaces/web-console/src-tauri/Cargo.toml --offline`（MSVC `vcvars64.bat`，`TEMP/TMP` 指向 `.kotana-dev\cargo-tmp`，来自 `81dcc92`，后续未改 Rust）：18 passed / 0 failed
- `node launcher/scripts/release-preflight.mjs`：退出码 0（版本 8/8、许可 3/3 + 2/2、核心入口 9/9、产物 8/8 READY）

---

## 3. 2027-01-01 Medium Integrity 真机端到端联调验收记录

- **隔离与卫生**：未修改任何仓库或宿主机 ACL；未触碰 `.kotana-dev/` 与宿主机运行中的 `dist-portable/`；测试小号 `ds`（`hwnd=0x1BC2126C` / `pid=45304` / `processStartTime=134431788520097157`）强绑定校验，私号 `pid=47572` 全程零触碰；全部临时测试目录（`%LOCALAPPDATA%\Temp\kotana-m2b-e2e`、`%LOCALAPPDATA%\Temp\kotana-m2b-p2`）均已在退出时彻底删除（`TEMP_EXISTS_AFTER_CLEANUP=False`）。

### 真机联调发现并修复的 3 项问题
1. **`PATH_OUTSIDE_OUTPUT_DIR` 帧缓存越界**（[create-runtime.ts](file:///d:/code-tasks/kotana-runtime/app/src/runtime/create-runtime.ts)）：原先将 `qqWindowBridgeService` 的 `cacheDir` 设为 `<dataDir>/cache/qq-window-bridge`，超出共享 `desktopObserverPort` 的受控目录 `toolPaths.desktopObserverCacheDir`（`<dataDir>/cache/desktop-observer`）。已迁至 `path.join(toolPaths.desktopObserverCacheDir, "qq-window-bridge")`（独立子目录，解绑清理不会影响 `DesktopObserverService` 缓存），并补回归单测。
2. **`FRAME_CHANGED_WHILE_QUEUED` + `ignored_unchanged` 焦点重绘死锁**（[qq-window-bridge-service.ts](file:///d:/code-tasks/kotana-runtime/app/src/application/qq-window-bridge-service.ts)）：Windows QQNT（Electron）点击置前引发极小面积边框/光标重绘，打破严格 `sha256` 校验并清空队列；紧接着普通轮询又用感知 `diff()` 判「无实质变化」连续 22 次 `ignored_unchanged` 吞消息。已改为：锁内 TOCTOU 在 `sha256` 不等时再对照 `previous.png` 执行感知 `diff`（临时 `verify.png` 在 `finally` 清理），仅放行 `changed === false` 的纯焦点微重绘；真正放弃旧队列时置 `forceReverifyNextPoll = true` 确保下轮普通 `pollOnce()` 自动绕过 `ignored_unchanged` 重验，并补 2 个回归单测。
3. **候选窗口隐藏辅助窗口噪声**（[qq-window-bridge-service.ts](file:///d:/code-tasks/kotana-runtime/app/src/application/qq-window-bridge-service.ts)）：实测 `includeHidden: true` 返回 42 个 `QQ.exe` 窗口（含 41 个隐藏/27 个 `0×0` 辅助窗口）。`listCandidateWindows()` 已改为 `includeHidden: false`（保留 `includeMinimized: true`）。

### 分阶段实测结果
- **Phase 1（零发送只读/门禁/视觉基线）**：`ds` 三元组精确匹配、最小化保护绝不自动还原、`confirm=false` 拦截绑定与切 `temporary_activate_restore`、`deepseek-flash` 多模态 4696 ms 正常接收图片返回 `chat_transcript` 并播种 2 条历史指纹、`poll2` 66 ms / 0 API 返回 `ignored_unchanged`、`qq-window-bridge/` 5 文件与 `usage-2027-01-01.jsonl` 正常落盘，`repliesSent=0`。
- **Phase 2A（1A `queue_wait` + 真实发送 + 防回声）**：非前台精确进入 `queued_waiting_focus`（`WINDOW_NOT_FOREGROUND,TARGET_OCCLUDED`）；前台直接自动发出 1 条私聊回复（`replied`，8774 ms）；二次 `forceVision` 轮询准确拦截为 `ignored_last_is_self`；`kotana-companion.json` 中入站消息严格包入 `<untrusted_desktop_content>` + `metadata.origin="qq"`，零 `toolCalls`/零命令执行。
- **Phase 2B（A2 `temporary_activate_restore`）**：`ds` 在后台（`isForeground=false`）时普通 `poll()`（不带 `forceVision`）检出「测试2B」，临时置前并成功发送真实回复（`replied`，`activated=true`，13997 ms），发后防回声 `ignored_last_is_self`（4654 ms），`circuitOpened=0`、`mismatchDisarmed=0`、`sessionCheck.toolCallsTotal=0`、`usage-2027-01-01.jsonl` 共 12 行。

### 实测系统现象与使用提示
1. 视觉模型偶发将极小标点 `,` 识成 `.`（如 `夜,太朦胧` → `夜.太朦胧`）；代码侧保持严格 `===` 白名单不放宽，建议在白名单显式填入变体或改无易混标点备注。
2. `temporary_activate_restore` 置前发送后因 `QQ.exe` 接管 Windows 前台锁，子进程标准 `SetForegroundWindow` 切回原窗口可能返回 `focusRestored: false`（有意不使用侵入式 `AttachThreadInput`/伪按键绕过），状态如实记录且不触发熔断。

---

## 4. 下一步交接清单（建议新会话推进）

1. 在新会话推进 **V1.0 正式封版**（版本号 `0.1.0 → 1.0.0`、同步更新 `LICENSE`/元数据与预检基线）；
2. 重编最新 Rust release 可执行文件（`kotana-launcher.exe`、`kotana-web-console.exe`）与 `dist-portable/` 全量便携包；
3. 跑完 `launcher/scripts/release-preflight.mjs` 与便携包启动自检。
