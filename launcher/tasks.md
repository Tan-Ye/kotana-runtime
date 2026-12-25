# 模块 2 任务（修订）：轻量启动器 + 值班台设置中心 + 便携包

> 规格见 [spec.md](./spec.md)。方案已确认并实现。

## T1. 启动器改为普通 Rust crate

- [x] 删除 `launcher/src-tauri/`、`launcher/web/`。
- [x] 新建 `launcher/Cargo.toml`：serde、serde_json、windows-sys；构建依赖 embed-resource。
- [x] `build.rs`、`launcher.rc`、`icons/icon.ico`。
- [x] `scripts/dev.mjs` 改为构建并启动普通 exe。
- [x] 保留/迁移 `layout.rs`、`settings.rs`、`secrets.rs`、`control.rs`、
      `runtime.rs`、`instance.rs`。

## T2. 布局与基础模块校对

- [x] `layout.rs` 适配 `launcher/target/{release,debug}` 与便携包路径。
- [x] `settings.rs`：provider 白名单、默认值、保留未知字段、原子写。
- [x] `secrets.rs`：凭据管理器写入/读取。
- [x] 单元测试：布局向上查找、env 覆盖、设置保留字段、凭据目标名。

## T3. Runtime 生命周期

- [x] `runtime.rs`：没有 API Key 也允许启动；不再要求 key。
- [x] 注入 `KOTANA_PROVIDER/MODEL/BASE_URL/API_KEY`（Key 可选）。
- [x] 注入 `KOTANA_WEB_CONSOLE_NO_TRAY=1`。
- [x] 生产环境校验 pet；日志写 `<dataDir>/logs/runtime.out.log`。
- [x] 停止：`/shutdown` → 超时 → `taskkill /T /F`。
- [x] 单元测试：缺 Runtime 构建、缺 pet、旧控制文件清理。

## T4. 启动器控制 API

- [x] `launcher_server.rs`：127.0.0.1 随机端口 + Bearer 令牌。
- [x] 写 `<dataDir>/launcher/control.json`（schemaVersion 1）。
- [x] 端点：`/status`、`/settings`、`/runtime/start|stop|restart`、
      `/web/start`、`/qq/bind`、`/qq/status`、`/quit`。
- [x] `configured` 仅表示 provider + key 状态，不阻止 Runtime。
- [x] 单元测试：假 TCP 请求、鉴权失败、设置保存后 configured 变化。

## T5. 单实例与托盘

- [x] `instance.rs`：第二个实例打开/聚焦值班台后退出。
- [x] `tray.rs`：隐藏消息窗口、Shell_NotifyIcon、右键菜单、左键打开值班台。
- [x] 菜单：状态、打开值班台、设置中心、启停、重启、退出。
- [x] 3 秒刷新 tooltip/状态；退出时停止 Runtime。
- [x] `main.rs`：无参数常驻；`--stop`；`--status`。

## T6. Runtime 无 Key 启动

- [x] `DeepSeekProvider` 构造不再因缺 apiKey 失败。
- [x] 请求前检查 apiKey，缺失时抛出可读配置错误。
- [x] 更新 Provider 测试；新增「可构造、调用时报错」用例。
- [x] `WebConsoleProcess` 支持 `KOTANA_WEB_CONSOLE_NO_TRAY` → `--no-tray`。

## T7. 值班台 Rust 壳

- [x] 新增 `launcher_request` IPC：读 `launcher/control.json`，3 秒超时，路径白名单。
- [x] 保持 `kotana_request` 只读白名单不变。
- [x] 支持 `--no-tray`：跳过托盘；关闭窗口只隐藏。
- [x] 单元测试：白名单拒绝、启动器未运行、信封解包。

## T8. 值班台设置中心（React）

- [x] `views.ts` 增加 `settings`；左侧导航增加入口。
- [x] `lib/launcher-transport.ts` 封装 `launcher_request`。
- [x] `settings-view.tsx`：Provider/模型/BaseUrl/API Key、状态、启停、重启、QQ 扫码、退出。
- [x] 无 Key 提示、保存后「重启生效」提示。
- [x] 首次加载 `configured=false` 自动进入设置中心。
- [x] 业务页面仍走只读 transport。

## T9. 打包与脚本

- [x] `pack.mjs` 适配 `launcher/target/{release,debug}`。
- [x] 便携包生成 `portable-manifest.json`：固定 schema、版本、文件大小和 SHA-256。
- [x] 启动器 production 启动前校验清单，拒绝缺失、篡改、路径逃逸和未知 schema。
- [x] Node 清单边界测试：正常、缺失、篡改、JSON 损坏、未来 schema、非法路径。
- [x] Rust 清单边界测试：正常、缺失、篡改、未来 schema、非法路径和版本来源。
- [x] 根 `package.json` 更新 `launcher:build` / `launcher:build:debug` / `launcher:test` / `launcher:dev`。
- [x] `.gitignore` 改为 `launcher/target/`，保留 `dist-portable/`。
- [x] `pnpm-workspace.yaml` 保留 `launcher` 包。

## T9.1 Windows 用户级开机自启

- [x] 新增 `launcher/src/autostart.rs`，使用 HKCU Run，支持状态、开启、关闭。
- [x] 旧 Kotana 启动器路径可迁移；其它程序同名值拒绝覆盖；关闭不误删。
- [x] 启动器控制面、设置中心和 CLI `--autostart` 接线。
- [x] 开发环境不写入用户自启项。
- [x] 单测、Rust 编译、前端 typecheck、文档完成。
- [ ] 自动更新、签名与信任链、覆盖升级与失败回滚另行拆模块；便携包全新目录安装见 T9.2。
## T10. 文档

- [x] `AGENTS.md`：结构、命令、便携包、凭据位置；更新值班台只读规则。
- [x] `README.md`：首次运行、设置中心、托盘、`--stop`。

## T11. 验证

- [x] `cargo test --manifest-path launcher/Cargo.toml`（30 passed）
- [x] `cargo test --manifest-path web-console/src-tauri/Cargo.toml`
      （新增用例通过；两个既有单实例用例在当前沙箱内因删除文件被拦截而失败，
      需在非沙箱环境复跑）
- [x] `pnpm typecheck`
- [x] `pnpm test`
- [x] `pnpm build`
- [x] `pnpm web:build`
- [x] `pnpm launcher:build:debug`
- [x] 临时 `--out` 打包冒烟
- [x] `node --test launcher/test/portable-manifest.test.mjs`
- [x] `cargo test --offline --manifest-path launcher/Cargo.toml`（43 passed）。
- [x] `cargo build --offline --release --manifest-path launcher/Cargo.toml`。
- [x] release portable 实际组装：1334 个固定文件，manifest 回读校验通过。
- [x] `kotana-launcher.exe --verify`：正常包通过，篡改固定文件返回非零，恢复后通过。
- [ ] 手工冒烟：无配置、无 Key、保存后重启、QQ 扫码、托盘、单实例、`--stop`
- [x] `git status` 检查；按模块选择性暂存

## R1. 先做好托盘与入口功能展示

- [x] `launcher/src/tray.rs`：抽出 `add_icon(hwnd)`；失败后每 3 秒重试；
      `NIM_DELETE` 后复位状态；成功/失败写入 `<dataDir>/launcher/tray.log`。
- [x] `launcher/scripts/dev.mjs`：把 debug 启动器复制到临时目录再启动，
      避免受限 IDE 终端把工作区 exe 固定为 Low 完整性（Low IL 无法向 Explorer
      发送托盘消息，`Shell_NotifyIcon` 返回错误 5）；退出后清理副本。
- [x] 托盘菜单复核：状态行、打开值班台、设置中心、启动/停止、重启、退出。
- [x] 单实例与生命周期复核：托盘退出与 `--stop` 停止 Runtime/值班台/桌宠；
      第二启动器只聚焦值班台并退出。
- [x] `app/scripts/pet.mjs`：新增 `KOTANA_RUNTIME_STATE` 补丁，应用入口写
      `standalone-runtime.json`（端口、令牌、设置页地址），退出时释放。
- [x] `app/src/runtime/pet-launcher.ts`：读取令牌并挂到 `RunningPet`。
- [x] `app/src/runtime/pet-runtime.ts`：暴露 `token`。
- [x] `app/src/runtime/pet-menu-client.ts`：请求带 `x-dsh-pet-token`。
- [x] `app/src/cli/main.ts`、`app/src/cli/headless.ts`：传入令牌。
- [x] `app/tests/pet-menu-client.test.ts`：断言令牌请求头。
- [x] `web-console/src-tauri/src/lib.rs`：`setup` 末尾显示并聚焦主窗口。
- [x] `pnpm pet:build`：确认 `<dataDir>/pet/home/dsh-pet/standalone-runtime.json` 生成。
- [x] 验证：`pnpm typecheck`、`pnpm test`、`launcher:test`、值班台 cargo build。
- [x] 手工冒烟：`pnpm launcher:dev` 的临时副本以 Medium 完整性运行，
      `tray.log` 记录「托盘图标已添加」；值班台窗口立即显示；桌宠一级菜单注册成功，
      模拟点击可开关值班台，日志无 403。
- [x] 明确不做（下一轮）：Runtime `pet` 状态字段、无 Key 跳过桌宠、生命周期策略调整。

## T9.2 便携包安装基础能力

- [x] source 必须完整通过 `portable-manifest.json` 校验；target 必须是全新目录，且普通目录、文件或 dangling reparse point 都不覆盖。
- [x] source、target、dataFrom 的词法和真实路径均不得互相包含；target staging 与目标位于同一父目录。
- [x] 新增 `launcher/scripts/install-portable.mjs`：staging 复制固定文件、可选迁移旧 `data/`、staging 二次校验和同父目录 `rename` 原子落地。
- [x] 迁移拒绝符号链接、Windows junction/reparse point、路径逃逸、非普通文件和循环；source 与旧安装保持只读。
- [x] staging 创建失败不删除已有同名目录；复制、迁移、二次校验或 rename 失败只清理本次创建且身份未变化的 staging。
- [x] 安装成功后确认 target 存在 `portable-manifest.json`。
- [x] 便携包随包分发 `install-portable.mjs`、`install-kotana.cmd` 与 `portable-manifest.mjs`。
- [x] Node 单测覆盖正常安装、数据迁移、manifest、已有目标、路径重叠、失败清理、Windows junction 逃逸/循环保护。
- [x] 自动更新、签名与信任链、覆盖升级、失败回滚和安装器 UI 另行拆模块。
