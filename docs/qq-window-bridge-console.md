# QQ 窗口受控私聊 Web 观测面板与 Tauri 白名单（Module 2B）

> 日期：2027-01-01
> 状态：**离线全链路已完成并验证**；**Medium Integrity 真机测试小号 `ds` 端到端联调尚未执行**（待后续验收后推进 V1.0 正式封版）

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
- `node app/node_modules/vitest/vitest.mjs run --root app --exclude ".kotana-dev/**"`：144/144 文件、986/986 用例全部通过（含 `user-facing-copy.test.ts` 与 `web-console-service.test.ts` 35/35）
- `node surfaces/web-console/node_modules/typescript/bin/tsc -p surfaces/web-console/web/tsconfig.json --noEmit` & `vite build`：0 error（`dist-web/` 已重建：`index-Nt6HYr3w.js` `951.01 kB`）
- `node --experimental-strip-types --test surfaces/web-console/test/*.test.ts`：51/51 通过
- `cargo test --manifest-path surfaces/web-console/src-tauri/Cargo.toml --offline`（MSVC `vcvars64.bat`，`TEMP/TMP` 指向 `.kotana-dev\cargo-tmp`）：18 passed / 0 failed
- `node launcher/scripts/release-preflight.mjs`：退出码 0（版本 8/8、许可 3/3 + 2/2、核心入口 9/9、产物 8/8 READY）

---

## 3. 未验证项与宿主机只读探测记录

- **未验证**：Medium Integrity 真机测试小号 `ds` 端到端自动收发联调（含真实 `PrintWindow` 截图、WinRT OCR 粗筛、真实视觉模型识别顶部标题与左右气泡、以及 `temporary_activate_restore` 置前切回原窗口实测）**尚未执行**。
- **宿主机只读探测（2027-01-01，零截图、零键鼠注入、零 ACL 修改，临时目录 `%LOCALAPPDATA%\Temp\kotana-m2b-probe` 已立即清除）**：
  - 检测到旧 `dist-portable` 进程正在运行：`kotana-launcher`（`pid 38288`）、`kotana-pet`（`pid 2588`）、`kotana-web-console`（`pid 13292`）。
  - 检测到双开 `QQ.exe` 实例：私号 `pid 47572`（启动于 `2026/12/29 11:27:48`，**全程零触碰**）；测试小号 `ds` `pid 45304`（启动于 `2026/12/31 16:20:52`，当前未在前台，前台为抖音 `pid 23848`）。
  - **备注**：探测时手动传入 `desktop-observer-helper.exe` 的过滤 JSON 字段格式导致返回了全部 11 个可见非最小化窗口（`processName` 需按工具契约确认实际字段名），待真机验收时使用 `tools/desktop-observer` TS 入口调用即可自动匹配规范协议。

---

## 4. 下一步交接清单（建议新会话推进）

1. 点亮测试小号 `ds`（`pid 45304`）并停留在与主人测试私聊会话（确保私号 `pid 47572` 保持隐藏/零触碰）；
2. 将最新 `desktop-observer-helper.exe` 与 `desktop-operator-helper.exe` release 产物复制到 Medium Integrity 临时目录，经 `tools/desktop-observer` / `tools/desktop-operator` 完成真机小号端到端验收（覆盖首帧基线播种、非前台 1A 排队、TOCTOU 画面变化放弃发送、以及 1 条真实自动回复 + `restore_foreground` 切回验证），验收后立即清理临时目录；
3. 验收通过后进入 V1.0 正式封版（`0.1.0 → 1.0.0`、重编 `kotana-launcher.exe` / `kotana-web-console.exe` / 全量 `dist-portable/` 便携包并跑 `release-preflight.mjs`）。
