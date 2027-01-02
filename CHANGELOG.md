# Changelog

All notable changes to Kotana Runtime are documented in this file.

## [1.1.0] - 2027-01-02

### 版本概览
- **版本号**：`1.1.0`（8 处硬校验清单已全部同步：`package.json`、`app/package.json`、`launcher/package.json`、`surfaces/web-console/package.json`、`surfaces/web-console/src-tauri/tauri.conf.json`、`launcher/Cargo.toml`、`surfaces/web-console/src-tauri/Cargo.toml`、`surfaces/kotana-pet/Cargo.toml`）
- **发布日期**：`2027-01-02`
- **便携包产物**：`dist-portable-v1.1.0/`（`portable-manifest.json` 固定文件 `2,734` 个，总大小 `401.9 MB`，核心运行时依赖 `1.3 MB`）

### 核心变更
- **两级风控策略重构与统一询问审批闭环（V1.1-M1，`49d2a8c` / `8c4a6b7`）**：
  - 将风险策略重构为两级：底层安全死线 `hard_block`（`system-files` / `system-settings`、明文凭据、`local_only` 记忆外发、不可信外部入站）与可审批 `require_approval`（`delete` / `payment` / `third-party-message` / `install-uninstall` / `shutdown-restart` 及显式许可的 GUI `T3`）；
  - 经 `ApprovalService` 统一发起本机主人审批（支持 CLI 终端与主界面双向竞态收敛及急停取消），加固 `hard_block` `allowPattern`、同句多类别逐项审批与防重复写审计（详情见 `docs/v1.1-risk-policy-and-approval.md`）。
- **受控 QQ 小号主动发消息闭环（V1.1-M2，`15d6a59` / `224f366` / `8b256ba`）**：
  - 新增 `QqWindowBridgeService.sendMessage`（强制 `confirm=true`、急停/白名单/出站安全检查、发送前视觉 `activePeer` 防误发 fail-closed 核验、复用锁内 TOCTOU 复验与防回声投递管线）；
  - 接入非阻塞单次审批工具 `propose_qqwin_send`（消除双重审批）、CLI `/qqwin send`、控制面 `DANGEROUS_METHODS` 与 Tauri `ALLOWED_METHODS` 白名单 `qqwin.send` 以及主界面观测面板「受控主动发送消息」表单；
  - 主动发送达到 `proactive_sent` 后自动经 `ExperienceService` 写入 Kotana 自身确认经历记忆（证据 `qqwin:<exchangeId>`），并完成 Medium Integrity 测试小号真机联调（详情见 `docs/v1.1-qqwin-proactive-send.md`）。
- **安全与边界审查加固（`53ebdfd`）**：
  - 修复复合高风险语句防提案截胡、提案服务拦截 `origin="system"`、`qqwin:` 证据免 `guardExperienceWrite` 误降级，以及多段部分发送如实记录经历记忆。

### 实测验证基线（2027-01-02）
- `node launcher/scripts/release-preflight.mjs`：退出码 `0`（版本 `1.1.0` `8/8`、许可 `3/3` + MIT `2/2`、核心源码入口 `9/9`、产物 `8/8 READY`）
- TypeScript 类型检查（`app` + `app/tsconfig.build.json` + `surfaces/web-console`）：`0` 错误
- 核心运行时 `app/` Vitest（含 `user-facing-copy.test.ts` 与 `life-72h-simulation.test.ts`）：**149/149** 文件，**1,028/1,028** 用例通过（`27.92s`）
- `surfaces/web-console`：Web 单测 **52/52** 通过；`vite build --config web/vite.config.ts` 通过
- `launcher` JS 测试（`release-preflight.test.mjs` + `portable-manifest.test.mjs`）：**13/13** 通过
- 3 个已变动原生 Rust 工程 `cargo build --release --offline` 与 `cargo test --offline`：`surfaces/web-console/src-tauri` **18/18**、`launcher` **54/54**（1 ignored）、`surfaces/kotana-pet` **23/23**
- `dist-portable-v1.1.0/` 隔离无头烟测：`GET /status` HTTP `200`（`running: true`）、`POST /shutdown` HTTP `202`、`exitCode=0`、`stderr` 为空；`qqwin.get` 正常、`qqwin.send`（`confirm=false`）按预期拒绝、`assessRiskPolicy` 正确区分 `hard_block`（`system-files`）与 `require_approval`（`third-party-message`）；`portable-manifest.json` 校验通过（`2,734` 个固定文件）

### 从 0.1.0 / 1.0.0 升级迁移
1. 优雅退出旧版实例全部进程（保留原目录与 `data/` 作为备份）。
2. 执行以下命令安全安装到全新目录并迁移旧数据：
   ```powershell
   node launcher/scripts/install-portable.mjs --source dist-portable-v1.1.0 --target <新安装目录> --data-from <旧实例目录>
   ```
3. 启动 `<新安装目录>\kotana-launcher.exe`，核验托盘、主界面 11 个观测页签（含 QQ 窗口主动发送表单）与旧数据完整性。

## [1.0.0] - 2027-01-01

### 版本概览
- **版本号**：`1.0.0`（8 处硬校验清单已全部同步：`package.json`、`app/package.json`、`launcher/package.json`、`surfaces/web-console/package.json`、`surfaces/web-console/src-tauri/tauri.conf.json`、`launcher/Cargo.toml`、`surfaces/web-console/src-tauri/Cargo.toml`、`surfaces/kotana-pet/Cargo.toml`）
- **发布日期**：`2027-01-01`
- **对应封版提交 / 标签**：`d9878d8` / `v1.0.0`（已推送 `origin/main` 与 `refs/tags/v1.0.0`）
- **便携包产物**：`dist-portable-v1.0.0/`（`portable-manifest.json` 固定文件 `2,726` 个，总大小 `401.7 MB`，核心运行时依赖 `1.3 MB`）

### 核心里程碑
- **持续身份与独立人格（Stage 1）**：建立唯一 `IndividualIdentity`、三套时间（现实/存在/实际活跃，含心跳结算与暂停保护）、14 维三层人格（冻结先天 / 缓变后天 / 即时情绪）、变更审计与可回滚机制；空目录默认全新诞生，兼容引导旧 `persona.json`。
- **真实经历与主体隔离记忆（Stage 2）**：基于 `packages/persistent-memory` 实现主体/来源/证据/隐私分层，写入门禁防混入 `self` 亲身经历与虚构确认；支持冲突裁决（`disputed` / `superseded`）、三级遗忘（降权、纯本地归档摘要、二次确认物理删除），并硬拦截 `local_only` 记忆外发（外发次数 = `0`）。
- **认知分级与预算网关（Stage 3）**：落地 L0–L4 五级认知调度与 4 角色模型路由（`chat` / `lightweight` / `reasoning` / `vision`），月度预算按自然月独立持久化（原子预留、真实 `usage` 结算、五段水位降级、跨月重置），并与急停暂停态联动（暂停后新增自主 API 调用 = `0`）。
- **内在状态与自主生活闭环（Stage 4）**：7 维多情绪共存与半衰期衰减、10 维内在需求演化、4 级注意力优先级与安全停机检查点；隔离个人空间 `<dataDir>/home/`（8 个标准子目录），落地 4 类真实闭环活动（阅读、写笔记/日记、整理记忆、休息）与主动轻分享冷却/免打扰门禁；通过 72 小时虚拟时钟无人值守模拟验证。
- **成长与反思（Stage 5.1）**：兴趣状态机、跨日长期目标与步骤证据链、个人作品多版本演进、技能真实性台账，以及日/周/月周期反思与阶段自传（`autobiography-YYYY-MM.md`）。
- **主界面双层架构与生命观测中心（Stage 5.2+）**：提供日常交流层与开发者观测层双层视图，开发者观测中心扩展至 **11 个观测页签**（生命状态、个体与人格、经历与隐私、成长与反思、人际与社交、环境感知、多模态与空间、网络探索、桌面感知、受控操作、QQ 窗口私聊）。
- **多维人际关系（Stage 5.3）**：独立人物档案（禁按昵称合并）、8 维有界关系指标、停聊/恢复意图识别、跨午夜免打扰与日频次统一门禁、对外 AI 身份披露。
- **环境感知与主客体隔离（Stage 5.4）**：`owner` vs `self` 双栏快照（未知保持 `unknown` 不猜测），严禁将桌面/采集消费活动混入 `self` 经历，用户专注时暂缓主动打扰。
- **统一表达路由与多模态/数字身体扩展（Stage 5.5）**：五渠道健康聚合与桌宠状态联动、图片附件与视觉预算结算、Windows 本地 TTS、未配置语音转写（STT）诚实说明，以及默认全关、须 `confirm=true` 开放的受控电脑空间操作与审计回执。

### 新增与扩展工具能力
- **只读网络探索与主动查资料（`tools/web-explorer`）**：遵守双入口契约（零副作用库 `"."` + CLI `"./entry"`），具备 SSRF 防护、默认关闭的 TUN Fake-IP 开关（`allowProxyFakeIp`）且绝不绕过人机验证/登录墙/付费墙；接入日常对话自动读页/检索（`<untrusted_web_content>` 围栏与 `local_only` 硬拦截）、自主网页/RSS 阅读闭环、主界面可视化配置及零符号链接便携包分发。
- **桌面感知（`tools/desktop-observer`）**：独立 Rust 原生辅助程序，支持窗口绑定、截屏、局部裁剪、差异对比、OCR 与 UIA 摘要，纳入便携包分发与主界面观测页签。
- **受控桌面操作（`tools/desktop-operator`）**：独立 Rust 原生辅助程序，支持 `previousForegroundHwnd` 与零 `SendInput` 的 `restore_foreground`（不还原最小化窗口）；日常对话提案禁 T3、`DesktopOperatorService.executeAction` 强制审批边界与急停熔断。
- **受控 QQNT 小号窗口私聊闭环（模块 2 `qq-window-bridge`）**：接入 CLI `/qqwin`、`packages/data-backup`（`qq-window-bridge` 目录）、控制面与 Tauri `ALLOWED_METHODS` 的 9 个 `qqwin.*` 接口及主界面第 11 页签；入站消息包入 `<untrusted_desktop_content>` 围栏并隔离危险能力；已完成 Medium Integrity 真机联调，修复了 `cacheDir` 边界、锁内 TOCTOU 重绘复验与候选窗口隐藏噪声过滤（`04b02d6`）。

### 移除与破坏性变更
- **移除官方机器人通道 `surfaces/qq-channel`（模块 1）**：彻底移除官方 QQ Bot 适配代码、依赖与随包体积，替换为受控 QQNT 小号窗口私聊闭环 `qq-window-bridge`。便携包体积由 `1,024.4 MB`（`4,844` 文件）缩减至 `401.7 MB`（`2,726` 文件）。

### 验证与交付基线（2027-01-01）
- `node launcher/scripts/release-preflight.mjs`：退出码 `0`（版本 `1.0.0` `8/8`、许可 `3/3` + MIT `2/2`、核心源码入口 `9/9`、产物 `8/8 READY`）
- TypeScript 类型检查（`app` + `surfaces/web-console`）：`0` 错误
- 6 个领域包（`persistent-memory`、`companion-presence`、`usage-metering`、`data-backup`、`runtime-doctor`、`watch-dispatch`）：34 文件，**224/224** 通过
- 核心运行时 `app/` Vitest（含 `user-facing-copy.test.ts` 与 `life-72h-simulation.test.ts`）：**144/144** 文件，**993/993** 通过
- `surfaces/web-console`：Web 单测 **52/52** 通过；`standalone.mjs --smoke` 通过（14 IPC，`exitCode=0`）
- 10 个独立工具（`test:tools`）：43 套件，**240 通过 / 0 失败 / 2 跳过**（Windows 下跳过 2 条 POSIX 用例）
- `launcher` 6 套 JS 测试（宿主机，含 2 条 Windows `mklink /J` junction 用例）：**28/28** 通过
- 5 个原生 Rust 工程 `cargo test --offline`：`launcher` **54/54**（1 ignored）、`surfaces/web-console/src-tauri` **18/18**、`surfaces/kotana-pet` **23/23**、`tools/desktop-observer/native` **12/12**、`tools/desktop-operator/native` **10/10**
- `dist-portable-v1.0.0/` 隔离无头烟测：`GET /status` HTTP `200`、`POST /shutdown` HTTP `202`、`exitCode=0`、`stderr` 为空

### 已知限制与许可说明
- **长稳观测**：30 天真实物理常驻运行观测将在 V1.0 上线后持续跟踪（当前先验依据为 72 小时虚拟时钟模拟）。
- **便携包边界**：`tools/butler` 与 `tools/behavior-collector` 暂未默认打入便携包。
- **`behavior-collector` 测试环境限制**：4 个 `.NET` 项目编译全绿，但在当前执行宿主进程下 `testhost.exe` 调用 `OpenProcess` 报 `Win32Exception (5): 拒绝访问`，需在独立终端复跑。
- **`qq-window-bridge` 实测现象**：`deepseek-flash` 偶发将极小逗号 `,` 识成句点 `.`（严格 `===` 白名单，建议白名单显式填变体或使用无易混标点备注）；`QQ.exe` 接管前台锁时 `SetForegroundWindow` 切回原窗口可能返回 `focusRestored: false` 并如实记入审计。
- **后续路线**：内置语音转写（STT）适配器与离线本地小模型兜底计划纳入 V2.0+。
- **素材与许可分离**：本项目自有代码采用 **MIT** 许可（`LICENSE`、`app/package.json`、`surfaces/web-console/src-tauri/Cargo.toml`）；大肥鱼立绘形象为 **CC BY-NC-SA 4.0**（仅限非商业用途并需署名，详见 `NOTICE.md` 与 `surfaces/web-console/web/public/personas/CREDITS.md`）。

### 从 0.1.0 升级迁移
1. 优雅退出旧版 `dist-portable/` 全部进程（保留原目录与 `data/` 作为备份）。
2. 执行以下命令安全安装到全新目录并迁移旧数据：
   ```powershell
   node launcher/scripts/install-portable.mjs --source dist-portable-v1.0.0 --target <新安装目录> --data-from dist-portable
   ```
3. 启动 `<新安装目录>\kotana-launcher.exe`，核验托盘、主界面 11 个观测页签与旧数据完整性。
