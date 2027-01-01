# Kotana Runtime 开发说明

## 项目目标

Kotana 是一个本地优先、模型解耦、持续存在、可自主生活与长期成长的独立数字个体运行时（兼具个人管家与任务协作能力）；长期定位、总体架构与阶段路线见 `docs/00-项目总纲与愿景.md` ~ `docs/05-独立工具开发总纲.md`。

其既有工作能力子系统定位为「派活的人」与轻动作执行者：接收任务、判断自己做还是派给下属、生成工单、等结果、验收、汇报。简单确定性动作（如打开/关闭软件、简单命令行等）可由 Kotana 自己做；复杂任务（如代码编辑、办公文档处理等）全部交由其他 agent（如 `dsh headless`、豆包等，并按本机已安装软件自行调整）。

`app/` 是整个系统的核心，负责骨架拼接与 CLI 消息处理（解析配置、构造端口与适配器、组装应用服务、管理生命周期，并提供 CLI、SDK 与主界面接口层）；QQ、主界面（`web-console`）、桌宠均属于表达与输入出口，独立工具与领域库通过统一规范接入，不并入 Runtime 核心。

当前 V1.0 Stage 1–5.5（独立个体、主体隔离记忆、预算网关、自主生活、成长反思、双层主界面/生命观测中心、已登记 QQ AI 社交、环境感知与主客体隔离、多模态与受控电脑空间）均已落地并通过回归。

## 仓库结构

> 仓库顶层已按分层蓝图归口（代码、工作区配置与构建脚本引用路径已同步适配）：`app/`（核心运行时与 CLI）、`launcher/`（Windows 启动器）、`packages/`（6 个 Workspace 领域库）、`tools/`（11 个独立工具）、`surfaces/`（`web-console`、`kotana-pet`；官方机器人通道 `qq-channel` 已于 2027-01-01 移除）、`docs/`、`dist-portable/`、`.kotana-dev/`；`.git`/`.vscode`/`node_modules`/`.pnpm-store` 保持最上层不动。

```text
app/                   Kotana Runtime 核心（骨架拼接、CLI 共享消息处理、SDK、主界面接口层）
launcher/              轻量 Rust 启动器（纯 Win32 托盘、本机控制 API、便携包）
packages/              Workspace 领域库（persistent-memory、companion-presence、usage-metering、watch-dispatch、data-backup、runtime-doctor）
tools/                 被 Kotana 调用的独立工具（agent-scanner、behavior-collector、butler、dialog-evaluator、host-actions、retrieval-evaluator、software-scanner、task-analyzer、web-explorer）
surfaces/              对外表达出口（web-console、kotana-pet）
docs/                  工具 API 暴露规范
```

全局配置（`.git`、`.gitignore`、`pnpm-workspace.yaml`、根 `package.json`）放在仓库根目录。

## 技术约定

- Runtime 与新写工具使用 TypeScript 和 Node.js LTS；既有 JS 工具保留 JS + JSDoc/类型声明，迁移时再统一。
- 每个工具都必须能独立执行，不依赖 `app/` 或兄弟仓库；运行时只用 Node 内置模块或自身依赖。
- 独立工具不引入构建步骤，依赖 Node 原生类型剥离直接运行 `.ts`；相对导入写 `.ts` 后缀，只使用可擦除语法（不用 enum、namespace、构造函数参数属性）。`web-console` 是例外：它没有 Node 进程入口，Web UI 资产用 Vite 构建，进程入口是 Tauri 产物。
- 工具向调用方暴露 API：`exports["./entry"]` 是独立进程入口，`exports["."]` 是副作用为零的类式库入口，两者共享实现；只为进程设计的工具可以只保留 `./entry`。
- 包管理器使用 pnpm。
- 项目使用 ESM；`app/` 的 TypeScript 按 NodeNext 构建使用 `.js` 后缀，独立工具使用 Node 原生类型剥离时写 `.ts` 后缀。
- 源码注释使用中文。
- 运行数据与源码分离，使用 `KOTANA_DATA_DIR` 覆盖数据目录。
- 开发环境默认为启动目录下的 `.kotana-dev/`（启动器从仓库根启动，即仓库根 `.kotana-dev/`）；正式环境默认使用安装目录下的 `data/`。
- Rust 用于 `web-console` 的 Tauri 壳、`launcher/` 轻量启动器（纯 Win32，不使用 Tauri/WebView2）和后续独立外部工具；不能把 Rust 类型带入 Runtime 核心领域层。

## 架构边界

```text
src/domain       领域模型和领域规则
src/ports        核心端口和抽象接口
src/application  应用服务
src/adapters     文件存储、Provider、工具适配器等具体实现
src/runtime      运行时配置和启动组装
```

依赖方向必须保持为：

```text
adapters → ports/domain
application → ports/domain
runtime → application/ports/adapters/domain
```

领域层不能依赖 DeepSeek SDK、文件系统适配器、CLI、数据库或具体 Rust 工具。

采集器与分析器都属于工具，必须遵守 `docs/TOOLS_API.md`：基础配置显式传入、构造或启动即校验、只写给定目录、生命周期归 `app/` 编排。不要把工具逻辑并进 Runtime。

## 数据原则

- 原始文件是事实来源，索引和缓存只能是派生数据。
- 重要领域状态必须可以从本地文件恢复。
- 会话、任务、记忆和运行日志不能只存在于模型上下文中。
- 长期聊天会话必须持久化，不能因为新建工作会话或应用重启而丢失。
- 持久化文件应带有 schema 版本，便于未来迁移。
- 不要静默吞掉数据损坏错误。

## 素材与许可

- 第三方素材的许可集中记录在仓库根目录 `NOTICE.md`，立绘另在 `surfaces/web-console/web/public/personas/CREDITS.md` 登记；新增任何素材必须同步更新这两处。
- 本项目自有代码采用 **MIT**（`LICENSE`、`app/package.json`、`surfaces/web-console/src-tauri/Cargo.toml` 三处保持一致）；改许可时三处一起改。
- 大肥鱼形象是 **CC BY-NC-SA 4.0**：不得用于商业用途，再分发需署名并以相同方式共享；不得声称是 DeepSeek 官方。
- 代码许可与素材许可是两回事：给代码选许可不能覆盖素材限制；商业化前必须先替换不可商用的立绘。

## 开发流程

1. 一次只实现一个清晰的能力。
2. 先定义领域模型或端口，再实现适配器。
3. 同步补充测试和中文注释。
4. 不为了未来功能提前引入复杂依赖。
5. 不修改与当前任务无关的文件。

## 验证命令

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm launcher:build:debug
cargo test --manifest-path launcher/Cargo.toml
cargo test --manifest-path surfaces/web-console/src-tauri/Cargo.toml
```

根目录脚本会转发到 `app/`。也可以进入 `app/` 直接执行同样的命令。

如果当前环境禁止 spawn 子进程（vitest 会因此报 `spawn EPERM`），可以绕开 Vite 的 TypeScript 转译（在 `app/` 目录执行）：

```bash
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit false \
  --outDir .kotana-dev/test-build --rootDir . --declaration false --sourceMap false
NODE_OPTIONS="--require <仓库绝对路径>/app/.kotana-dev/scripts/vitest-sandbox.cjs" \
  node node_modules/vitest/vitest.mjs run --root .kotana-dev/test-build --pool=threads
```

## 当前已实现

- Message、Session、Mode、Task、Memory 领域模型
- 记忆真实写入：助手回复、会话关闭与派活结果经模型抽取进入长期记忆，带 CLI/QQ/Web 来源与陪伴/普通会话标签；写入器按正文去重，同主题键的新结论会归档旧结论
- 记忆管理：CLI `/memory` 与主界面记忆页支持查看、搜索、编辑、归档、真删除与导出；存储端口提供 `delete`
- 成本可见性：独立 workspace 包 `usage-metering/` 记录每次模型调用的 provider、模型、渠道、会话、耗时与真实 usage（缺失时记 unknown），记录每次派活的目标 agent、耗时与是否降级；明细按天写入 `<dataDir>/usage/usage-YYYY-MM-DD.jsonl`，默认保留 30 个日历日并滚动清理；主界面「成本与用量」页展示今天与近 7 天的调用次数、token、渠道/模型/agent 分布并支持导出，单价配置在 `<dataDir>/usage-pricing.json`，未配置或 usage 不完整时只展示次数与 token 并说明原因
- 上下文策略：会话按滑动窗口裁剪并生成早前对话摘要，记忆检索查询使用「当前句 + 最近几轮」
- 人格与主动关心由独立 workspace 包 `companion-presence/` 提供：领域模型、端口、用例与文件/渠道路由适配器；`app/` 只做装配与依赖注入
- 人格可配置：`<dataDir>/persona.json` 持久化，CLI `/persona` 与主界面可直接修改，`updatePersona` 有真实调用方
- 持续身份与独立人格（Stage 1 `Individual Core`）：`app/src/domain/individual.ts`、`ports/individual-store.ts`、`adapters/persistence/file-individual-store.ts` 与 `application/individual-service.ts` 落地 `IndividualIdentity`、`BirthRecord`、三套时间（现实/存在/实际活跃，含崩溃按心跳结算与暂停保护）、14 维三层人格（冻结先天 `baseline` / 缓变后天 `current` / 易逝 `transient`）、`ExpressionStyle`、审计 JSONL（`<dataDir>/individual/personality-audit.jsonl`）与可回滚机制；空目录默认全新诞生（未命名、零虚构经历、不预设与开发者关系，幂等写入首条出生记忆），检测到旧 `persona.json` 自动以 `legacy_imported` 兼容引导并保留原文件；旧「大肥鱼」保留为 `LEGACY_DAFEIYU_PERSONA` 兼容模板；`RuntimeState` 与 `IndividualState` 职责分离；普通对话不可直接覆写后天人格（来源门禁 + 证据必填 + 单次 ±0.03 / 7天累计 0.08 / 基线偏离 ±0.25 硬上限）；CLI 新增 `/individual`，控制面白名单新增 `individual.*`（回滚需 `confirm=true`），`data-backup` 纳入 `individual/` 目录，主界面未命名兜底改为 `"Kotana"`
- 真实经历与主体隔离记忆（Stage 2 `Experience Layer`）：`app/src/domain/experience.ts`、`app/src/domain/experience-ranking.ts` 与 `app/src/application/experience-service.ts` 在 `packages/persistent-memory/` 之上通过 `metadata.kotana` 落盘 `subjectType` / `subjectId` / `source` / `confidence` / `importance` / `occurredAt` / `evidenceIds` / `privacy` / `verification`；写入门禁强制执行主体隔离（用户/采集活动不混入 `self`）、真伪边界（计划/推测/想象/未完成不标 `confirmed`）与亲身经历证据必填；同主题冲突支持保留双方（`disputed`）与显式裁决归档替代（`superseded`）；三级遗忘支持降权（`demoted`）、归档摘要（`archived_summary`，含 `local_only` 时强制纯本地摘要不外发）与二次确认物理删除并清理派生向量缓存；`local_only` 记忆在外部 LLM 与 Embedding 调用前硬拦截（外发次数 = 0）；旧记忆兼容读取且未明主体标 `unknown` / `unverified`
- 认知分级与预算网关（Stage 3 `Cognition Gateway`）：`packages/usage-metering` 新增 `BudgetService`、`<dataDir>/budget/config.json` 与按本地自然月独立持久化的 `<dataDir>/budget/ledger-YYYY-MM.jsonl`（默认月度上限 ¥100 / CNY、7 类参考配比、五段水位 `<60% / 60%~80% / 80%~90% / 90%~95% / ≥95% 或预计超 100%`、请求前同步临界区原子预留防并发超支、真实 `usage` 结算退差额、失败/缺 `usage` 保守保留、前置配置缺失 `released` 全额释放与跨月自动重置）；`app/src/domain/cognition.ts`、`ports/cognition-gateway.ts`、`application/cognition-gateway-service.ts` 落地 L0–L4 五级认知调度与 4 角色模型路由（`chat / lightweight / reasoning / vision`，支持 `<dataDir>/config.json` 的 `cognition.roles` 与环境变量覆写，不存凭据）；`createRuntime()` 保持同步签名，由 `CognitionGatewayService` 统一包裹主 `provider` 并与 `executionControlService` 暂停态联动（暂停后新增后台自主 API 调用 = 0，断网/超时记录诊断并抛出可读错误而不致主程序崩溃且绝不伪造认知结果）；控制面白名单新增 `budget.status`、`budget.config.get`、`budget.config.update`、`cognition.routing.get`、`cognition.routing.update`；`packages/data-backup` 纳入 `budget/` 目录；主界面「成本与用量」页展示月度水位、7 分项消耗并支持配置月上限、配比与角色模型映射
- 内在状态与自主生活闭环（Stage 4 `Life Engine`）：`app/src/domain/life.ts`、`app/src/domain/life-decision.ts`、`ports/life-store.ts`、`ports/home-space.ts`、`adapters/persistence/file-life-store.ts`、`adapters/persistence/file-home-space.ts`、`application/life-activities.ts` 与 `application/life-engine-service.ts` 落地独立 `LifeState`（唯一权威写入者为 `LifeEngineService`）；零 API L0 潜意识循环实现 7 维多情绪共存与半衰期指数衰减、重复刺激递减、持续心境、精力与 10 维内在需求演化（含只读后天人格速率调制与离线不累积负面情绪保护）；4 级固定注意力优先级（`emergency_stop > user_conversation > active_autonomous_activity > idle_background`）、用户实时对话抢占与安全停机检查点（`<dataDir>/life/checkpoint.json`）；L1 行为效用评分模型与 70/20/10 探索/利用防死循环策略（经 `cognitionGateway.evaluateAccess` 硬排除超预算/无权限动作）；隔离个人空间 `<dataDir>/home/`（8 个标准子目录 `Diary/ Books/ Notes/ Music/ Pictures/ Collection/ Works/ Projects/`，严格防路径穿越与符号链接逃逸）；首期 4 类真实闭环活动（阅读本地书籍含断点续读、写笔记/日记、整理记忆且严守 `local_only` 不外发、纯本地休息），打通「疑问目标 → 空闲探索 → 落盘文件 → `ExperienceService` 证据链 → 复用 `proactiveDelivery` 主动轻分享（4h 冷却 / 每日 ≤ 3 条 / 23:00–08:00 免打扰）」；`PromptAssembler` 注入近 72 小时真实已完成活动与不虚构铁律；`executionControlService` 全入口联动急停冻结 `IndividualService` 计时与中止自主活动；CLI 新增 `/life`，控制面白名单新增 `life.get` / `life.activities.list` / `life.goals.list` / `life.home.list` / `life.settings.update` / `life.tick`；`packages/data-backup` 纳入 `life/` 与 `home/` 目录；已通过 72 小时虚拟时钟无人值守模拟验证
- 成长与反思（Stage 5.1 `Growth & Reflection`）：`app/src/domain/growth.ts`、`ports/growth-store.ts`、`adapters/persistence/file-growth-store.ts` 与 `application/growth-reflection-service.ts` 落地兴趣状态机（`unexposed → first_contact → short_term_curiosity → stable_interest → deep_interest → long_term_hobby ↔ faded / reactivated`，含 14 天淡化与幂等证据去重）、跨日长期目标与步骤证据链（禁扩权、连续 3 次失败/停滞 14 天自动暂停）、个人作品持续多版本推进（`<dataDir>/home/Works/<slug>.md`）、技能真实性台账（无证据拒登记）与日/周/月周期反思（严格剔除 `local_only` 外发、暂停/超预算纯本地总结，月度生成阶段自传 `autobiography-YYYY-MM.md`、人格一致性检查与经 `IndividualService.evolvePersonality` 门禁的可回滚微调提案）；CLI 新增 `/growth`，控制面白名单新增 `growth.*`，`packages/data-backup` 纳入 `growth/` 目录
- Web 生命观测中心（Stage 5.2 `surfaces/web-console` 双层演进）：后端新增只读预览接口 `life.home.read`（复用 `FileHomeSpace` 沙盒校验、仅限文本扩展名并限制字符上限）；同步 Tauri 壳 `src-tauri/src/lib.rs` 的 `ALLOWED_METHODS` 白名单覆盖全部 Stage 1–5.1 与 `life.home.read`；前端新增 `ConsoleLayer = "daily" | "developer"` 双层切换（持久化至 `ui-preferences.ts`，兼容旧偏好 JSON），日常交流层落地 `life-daily-view.tsx`（近况卡片、近期真实活动与探索目标、个人空间 8 目录只读浏览、作品与兴趣）并给 `memory-view.tsx` 增量补充主体/来源/隐私/核实徽章；开发者观测层落地 `observer-view.tsx`（生命状态 7 维情绪/10 维需求/检查点/`life.tick`/急停、个体与 14 维先天后天人格对比及确认回滚、经历多维筛选/批量归档摘要/冲突裁决、成长反思与一键触发日/周/月反思）并放行既有总览/自动化/运行/用量/数据/自检全部页签；`standalone-mock.ts` 补齐全部 Stage 1–5.1 可交互检视数据与单测
- 多维人际关系与授权社交（Stage 5.3）：`app/src/domain/relationship.ts`、`ports/relationship-store.ts`、`adapters/persistence/file-relationship-store.ts` 与 `application/relationship-service.ts` 落地独立人物档案（唯一 `personId`，禁按昵称合并，外部身份冲突拒抢占）、8 维有界关系指标（熟悉/信任/尊重/亲近/沟通舒适度/共同兴趣/合作默契/边界清晰度，单次 ±0.05）、确定性停聊/恢复意图识别、跨午夜免打扰与日频次统一门禁（联动 `companion-presence` `ProactiveService.deliveryGuard`/`onDelivered` 与 `LifeEngineService.socialOutreachGate`）及对外 AI 身份披露与反冒充/反情感操纵校验；`surfaces/qq-channel` 支持 `PROTOCOL_VERSION=1` 向后兼容的 `setAllowedOpenids` 多白名单，`ChannelRouter` 透传 `sender`；绑定人 QQ 能力与 CLI 100% 等价，外部联系人严格路由至独立会话 `person-chat:<personId>`、禁系统命令且硬隔离 `owner` 私有记忆与本机活动摘要；`PromptAssembler` 注入当前对话对象与社交边界；CLI 新增 `/relations`，控制面与 Tauri 白名单同步新增 12 个 `relations.*` 接口（`relations.identity.bind` 需 `confirm=true`）；`packages/data-backup` 纳入 `relations/` 目录；Web 观测中心新增「人际与社交」第 5 页签（`observer-relations-panel.tsx`）与 `standalone-mock.ts` 可交互桩数据
- 环境感知与主客体隔离（Stage 5.4）：`app/src/domain/environment.ts`、`ports/environment-store.ts`、`adapters/persistence/file-environment-store.ts` 与 `application/environment-awareness-service.ts` 落地 `WorldStateSnapshot` 双栏分离模型（`ownerActivity` 归属 `owner` / `selfActivity` 归属 `self`）、应用与音视频媒体分类、未知保持 `unknown` 不猜测、用户专注暂缓主动轻分享（联动 `LifeEngineService.environmentObserver`）及不可变隔离审计（`<dataDir>/environment/`）；`ActivityContextService` 复用缓存暴露 `getLatestReport`；`guardExperienceWrite` 加固拦截 `collector:`/`env:` 证据与桌面音视频消费活动混入 `self` 经历（放行带 `life:` 证据的自身活动）；`PromptAssembler` 注入 `【环境感知与主客体边界】`，外部联系人会话硬屏蔽环境信息；CLI 扩展 `/activity world`（别名 `/env`）；控制面与 Tauri 白名单同步新增 5 个 `environment.*` 接口；`packages/data-backup` 纳入 `environment/` 目录；Web 观测中心新增「环境感知」第 6 页签（`observer-environment-panel.tsx`）与 `standalone-mock.ts` 双栏隔离桩数据
- 统一表达路由与 P2 技术债收口（V1.0 后续）：`app/src/domain/expression.ts` 与 `application/expression-router-service.ts` 聚合 `cli`/`qq`/`pet`/`web`/`system` 五渠道健康状态（单探针异常隔离为 `degraded`）、首选与回退路由，并通过 `LifeEngineService.onStateChanged` 安全联动 `LifeState` 情绪/活动/暂停态至桌宠状态（去重、异常静默保护），控制面与 Tauri 白名单同步新增只读 `expression.status`；同步完成 `KRT-211/216`（`FileAgentRoleStore` 去反向依赖 `runtime/config`、强制显式 `dataDir`）、`KRT-214`（`ActivityCollector.stop/pause/resume` 返回结构化 `CollectorControlResult`）、`KRT-221/222`（`StdioQqToolClient.cleanup()` 清理 `pending` 定时器、`request()` 将 `ensureReady()` 纳入总超时预算）、`KRT-220`（`output-retention.ts` 统一执行器真实尾部截断与上限）、`KRT-207`（`RuntimeService` 提取共享 `prepareTurn`/`finalizeTurn`）、`EVAL-001~004`（`eval-dialog.ts` 断言跳过/时间单调/状态判定一致/错误统计）及 `ENG-002`（根 `package.json` 新增 `test:packages`/`test:tools`/`test:surfaces`/`test:native`）
- 多模态与数字身体扩展（Stage 5.5）：`ProviderRequest.attachments` 向后兼容扩展图片附件（`DeepSeekProvider`/`OpenAICompatibleProvider` 多模态序列化与 `cognition.ts` 保守 token 预留）；`app/src/domain/multimodal.ts`、`ports/multimodal-store.ts`、`ports/speech.ts`、`adapters/persistence/file-multimodal-store.ts`、`adapters/speech/windows-local-tts.ts` 与 `application/multimodal-body-service.ts` 落地图片/OCR/音频本地元信息解析、`local_only` 外发 = 0、视觉走 `CognitionGateway` `vision` 角色预算结算、未配置语音转写诚实说明、以及受控电脑空间（默认全关、开放目录 `confirm=true`、系统/凭据路径与 `realpath` 沙盒防护、笔记不覆写、风险策略与急停硬阻断、回执与审计闭环）；CLI 新增 `/media`（`/multimodal`）与 `/body`，控制面与 Tauri 白名单同步新增 10 个 `multimodal.*` / `body.*` 接口，`packages/data-backup` 纳入 `multimodal/`，Web 观测中心新增「多模态与空间」第 7 页签（`observer-multimodal-panel.tsx`）与 `standalone-mock.ts` 可交互桩数据
- 独立只读网络探索与主动查资料（`tools/web-explorer` 及模块 1–6 接入）：独立工具 `tools/web-explorer/` 遵守 `docs/TOOLS_API.md` 双入口契约（零副作用库 `"."` + CLI `"./entry"`，纯 HTTP + `@mozilla/readability` + `linkedom`，SSRF 防护、默认关闭 TUN Fake-IP 显式开关 `allowProxyFakeIp`、绝不绕过人机验证/登录墙/付费墙）；`app/` 落地 `ports/web-explorer.ts`、`adapters/web/web-explorer-adapter.ts`、`runtime/web-explorer-config.ts`、`application/web-explorer-service.ts`（联动急停与 `CognitionGateway` 预算水位门禁）、`domain/chat-web-research.ts` 与 `application/chat-web-research-service.ts`（日常对话自动读页/检索、外部联系人硬隔离、`local_only` 记忆含百分号编码解码后重叠硬拦截、`<untrusted_web_content>` 围栏与 Prompt Injection 防护、`selfCapabilityObserver` 诚实反映搜索源就绪度）；CLI 新增 `/browse`，控制面与 Tauri 白名单新增 `web.*` 只读接口；联动 `LifeEngineService` 自主网页与 RSS/Atom 订阅阅读闭环（默认关闭，含中断检查点 `webTarget`）；Web 观测中心新增「网络探索」第 8 页签（`observer-web-panel.tsx`，只读观测 `web.status` 与配置订阅源/待读网页），并通过共享组件 `web-explorer-config-card.tsx` 在「设置中心」与「网络探索」页签同时支持 `web.config.get` / `web.config.update` 可视化配置（`allowProxyFakeIp`、`cacheEnabled`、搜索源/地址/深度，持久化至 `<dataDir>/config.json` 并热生效，严禁密钥落盘且提示环境变量覆写）；`launcher/scripts/web-explorer-pack.mjs`、`pack.mjs` 与 `release-preflight.mjs` 纳入 `tools/web-explorer` 生产依赖零符号链接便携包分发与发版预检（详见 `docs/web-explorer-chat-research.md` 与 `docs/web-explorer-console-and-packaging.md`）
- 主动关心：`<dataDir>/proactive.json` 保存开关与间隔，默认关闭；CLI `/proactive`、主界面与无头模式均可控；问候只投递一次，按「最近活跃渠道 → QQ → 桌宠气泡 → 主界面站内消息 → 系统通知」降级，并记录实际渠道与失败原因
- 采集数据接入对话：`ActivityContextService` 把 butler 日报压成系统提示背景，并按天写入 `activity:<日期>` 记忆；CLI `/activity`
- 语义检索默认使用 SiliconFlow `BAAI/bge-m3`（`KOTANA_EMBEDDING_*`），缺少 Key 时明确提示并降级主题词排序
- 本地 JSON 会话、记忆、运行状态存储，共享文件写入队列
- 持久化记忆与排序由本地 workspace 包 `persistent-memory/` 提供
- Provider 端口、FakeProvider、DeepSeek 与 OpenAI 兼容适配器
- RuntimeService 单轮流式/非流式交互、取消与失败终态
- PromptAssembler 把人格、模式、记忆和任务装配成系统提示
- MemoryService 与 MemoryRetriever；可选用硅基流动嵌入做语义排序
- RuntimeCommand（memory.create/update/archive）与命令执行服务
- SessionService、ModeTaskService、RunLogger 与本地 JSONL 日志
- StewardService + DshHeadlessExecutor / AgentCliExecutor 端到端派活与验收
- 顺手动作：打开浏览器/URL、启动已登记软件这类低风险短指令不是任务——普通输入与 `/task` 都先经 `DispatchService.runQuickAction` 直接交给 host-actions 执行，不做模型意图/风险分类、不建工单、不写派活记录、不走审批（风险词表仍在规划时先判定）；`/task --background` 与自动派单里的同类动作仍记工单但同样不审批
- `/task` 先分流：打开浏览器/URL 交给 host-actions 直接执行；裸的「打开 <具名软件>」先查可调用软件名单，不在名单里直接拒绝，不派给 agent；其余任务按能力路由——简单确定动作由 Kotana 自己做，代码开发给 dsh，文档处理给豆包；删除、支付、向第三方发消息、修改系统设置、安装卸载、关机重启等动作直接阻断，不进入审批；没有执行者具备能力（含当前未内置的桌面 GUI 操作）时明确拒绝，不退回 dsh
- CollectorProcess、ButlerInsight 以工具适配器方式接入
- QQ 私聊通道（独立 qq-channel 工具进程，入站幂等、出站合并）
- QQ 私聊与 CLI 共用同一套输入处理：普通聊天与 `/help`、`/session`、`/sessions`、`/new`、`/close`、`/memory`、`/analyze`、`/tools`、`/agents`（列表与岗位）、`/task` 行为一致，默认共用长期聊天会话；QQ 绑定、`/qq`、`/web`、`/exit` 与 `/agents test` 的终端确认仍只在 CLI
- QQ 与直接对话完全等价：渠道不是权限边界，不按渠道裁剪能力；需要确认的动作（如桌面写操作）用下一条消息答复，约束见 `qq-channel/AGENTS.md`
- AgentScanner：检测本机 CLI 智能体、桌面客户端与本地模型服务，并探测服务可用的 API 调用方法；CLI 会列出可用的调用方式并做安全连接测试（CLI `/agents`）
- `/agents test <id>`：用户确认后真实调用一次 agent（dsh / Claude Code / Antigravity / 豆包），超时与失败会带回错误与可能原因
- SoftwareScanner：检测本机可调用软件与常见 GUI 安装，按「可调用 / 不可调用」分组，逐项列出软件功能、可执行任务、调用或启动方式、替代方案；默认只返回可调用软件，`scan({ includeUncallable: true })` 追加目录内的不可调用条目，`scan({ includeAll: true })` 再追加注册表里未收录的其他已安装程序；GUI 软件通过注册表卸载项定位安装目录；文件系统搜索默认系统盘，可通过 `scan({ drives })` 或 `--drives C,D` 追加盘符（CLI `/tools --drives C,D`）
- FileAgentRoleStore：按 agent id 保存工作岗位到本地 JSON（CLI `/agents role`）
- TaskAnalyzer：分析派活任务文本，输出任务类型、复杂度、建议岗位与验收建议（CLI `/analyze`）
- CLI 顶层入口与流式输出
- 桌面操作：已取消内置 `agent-desktop` 及其自执行桌面操作链路，留待具备桌面操作能力的外部执行者通过能力路由接入；当前桌面 GUI 请求会被能力路由明确拒绝，不退回 dsh
- PetRuntime：管理自研轻量桌宠 `surfaces/kotana-pet`（纯 Rust + Win32 分层窗口 + `vp9dec` 实时 VP9-alpha 解码，零 WebView2 / 单进程），遵循 `docs/TOOLS_API.md` 进程型契约（显式传入 `--runtime-dir` 与 `--skins-dir`、无业务落盘，业务偏好由宿主持久化到 `<dataDir>/pet.json`），动态扫描多模型形象皮肤包（默认全量抽取 `deepseek`，预留 `claude`/`gemini`/`gpt` 扩展），支持「宿主命令下发 + 事件流监听（含原生多级右键菜单与 `custom` 事件通道）」、Per-Monitor DPI V2 双线性高清渲染、GDI+ 抗锯齿气泡以及阶段 5 玩法（桌面散步、定时睡眠、点戳/连击与拖拽惯性物理反馈），不再依赖 `dsh-pet` Electron 壳或 WebView2
- SDK 稳定门面、LocalKotanaTransport
- `web-console` 独立主界面工具（Tauri 壳 + React 页面，任务、记忆、日志、采集、软件、对话历史与发送）
- `/web start|stop|status`：Kotana 负责主界面启停；`WebConsoleService` 通过子进程 JSONL 提供业务数据接口（含派活记录），`chat.send` 复用 CLI / QQ 的共享消息处理并带回派活结果
- 桌宠右键一级菜单的「打开/关闭主界面」：Kotana 通过桌宠第三方菜单 API 注册、长轮询点击并切换主界面，文案随运行状态同步
- 风险策略：删除、支付/转账、向第三方发消息、修改系统设置、安装卸载、关机重启由领域规则直接阻断，不提供批准入口；词表规则之外，对可能产生副作用的输入再做一次模型风险分类（纯闲聊、疑问、过去时与代码/文档任务不调用），模型失败时退回词表结果；统一文案在 CLI、QQ 与主界面一致，阻断事实写入 `<dataDir>/risk/blocked-actions.jsonl` 并标记 `source: rule|model`，不记成失败任务
- `kotana run`：无头常驻模式，不创建 readline，启动桌宠、QQ、主界面控制接口后常驻；日志写入 `<dataDir>/logs/kotana.log`
- Runtime 单实例锁：`<dataDir>/runtime.lock` 记录 pid，第二个 Kotana（CLI 或无头模式）带可读原因退出；僵尸锁按 pid 存活状态自动清理
- `<dataDir>/config.json`：Provider 非敏感设置（provider/model/baseUrl），优先级低于环境变量；API Key 不写入该文件
- 本机控制接口：无头模式在 `control.json` 写入端口与 Bearer 令牌，提供状态、主界面启停、QQ 扫码绑定（SVG 二维码）和退出接口
- 没有 API Key 时 Runtime 仍正常启动；Provider 延迟到真正调用模型时才返回可读的配置错误
- `launcher/` 轻量启动器：纯 Win32 托盘、单实例、设置与凭据管理、Runtime 启停；控制 API 写入 `<dataDir>/launcher/control.json`
- 主界面设置中心：保存 Provider/模型/BaseUrl/API Key、启停与重启 Runtime、QQ 扫码绑定、桌宠开关；Provider 设置保存后由启动器自动重启 Runtime 并回到未完成的引导
- 设置中心 Agents 页：复用 agent-scanner 展示 dsh/豆包/Claude Code/Antigravity 的状态、版本、路径、能力与最近测试；提供私有目录安装（二次确认固定命令）、真实测试与指定已有路径
- 桌宠开关：设置中心分「本次运行」与「随 Kotana 启动」；前者只启停当前进程，后者把 `pet.autostart` 写入 `<dataDir>/config.json` 决定下次启动；旧的 `pet.enabled` 不再参与启动判断
- 采集器控制：采集页可启动/停止、暂停/继续 BehaviorCollector，Runtime 通过控制接口调用采集器命令；采集状态每秒刷新，今日分析低频刷新
- 主界面 `--no-tray`：由启动器管理时不创建托盘，关闭窗口只隐藏；再次打开主界面会聚焦已有窗口
- watch 自动派单：独立 workspace 包 `watch-dispatch/` 提供目录监听、规则模板、稳定检测、内容指纹去重与触发记录；默认关闭，开启需显式确认。自动派活复用 `DispatchService.run`，风险判定与能力路由不绕过；阻断、无可用执行者与失败结果都会通知用户。设置写入 `<dataDir>/watch.json`，触发记录写入 `<dataDir>/watch/records.jsonl`，去重指纹写入 `<dataDir>/watch/watch-state.json`；主界面「自动派单」页可配置目录规则、开关并查看时间线
- `pnpm pack:portable`：组装 `node.exe + kotana-launcher.exe + app + pet + web-console + data` 便携包

## 当前约束

- 桌面 GUI 能力：已取消内置 `agent-desktop` 及其 MCP/CLI 自执行链路；保留 `packages/data-backup` 与 `packages/runtime-doctor` 对历史残留目录 `agent-desktop/` 与 `desktop-screenshots/` 的排除项，以及旧审批/派活记录的反序列化兼容。
- 主界面定位为**分级权限的本地控制台**：业务历史数据默认只读，同时提供白名单内的控制与交互能力——记忆页可编辑、归档与真删除，陪伴设置可改人格与主动关心，成本与用量页可配置单价并导出，数据页可触发备份/恢复/清理，工单页可取消与重试，审批收件箱可跨入口批准/拒绝；对话页必须复用 CLI 共享消息处理；设置中心与采集页只通过 Tauri 壳的 `launcher_request` 访问启动器，不直接读写 `config.json` 或凭据。
- 控制面与推送约定：本机控制面接口采用超时分级预算，`/status` 等高频状态读取应使用缓存状态，避免同步阻塞探测外部子进程；`WebConsoleProcess` 双向 stdio JSONL 管道预留主动推送事件帧，以替代多路 1 秒轮询。
- 数据清理与预警：数据清理操作权留在主界面交由用户决定，但系统应对只增不减的 JSONL 事实日志（`dispatch-events`、`dispatch-steps`、`approvals`、`audit` 等）建立记录条数或磁盘占用阈值预警，超阈值时主动通知用户建议清理。
- 会话策略：面向个人单用户场景，采用全局单一活动会话指针，不引入多端并发切换锁；只需保证 CLI 中消息落盘正确，且主界面能完整展示所有消息即可。
- 主界面是独立工具：业务数据不读文件、不直接调用 collector/butler/software-scanner；数据由 Kotana 的 `WebConsoleService` 从 Runtime 端口提供，对话发送交给同一套共享消息处理，启停由 CLI `/web` 或启动器控制。设置中心与采集页只通过 Tauri 壳的 `launcher_request` 访问启动器，不直接读写 `config.json` 或凭据。
- 工具的运行数据统一放在当前环境的数据目录：采集器实例数据为 `<dataDir>/collector`（启动器下开发环境即仓库根 `.kotana-dev/collector`，正式环境即 `<installDir>/data/collector`），工具源码与可执行文件不放进数据目录。
- 个体诞生与人格模式（目标约定）：**已按 Stage 1（`Individual Core`）落地**——默认个体模式为**全新诞生模式**（初始未命名、先天大五人格 + 扩展倾向 + 后天经历缓变成长、成熟通用知识但零虚构个人经历、不预设与开发者的关系）；旧「大肥鱼」人设保留作历史兼容模板；检测到旧 `persona.json` 自动以 `legacy_imported` 兼容引导且不覆盖原文件。
- 桌宠默认随 Kotana 启动（`headless` 模式跳过）；设置中心即时关闭只影响本次进程，不会阻止下次启动。被 Kotana 拉起的桌宠不再创建自己的系统托盘图标，托盘统一由 Kotana 管理。**已按 Stage 0（`LIF-001`）落地**：桌宠是可选数字身体，支持 `desktop` / `headless` / `development` 模式（`--mode` / `--headless` / `KOTANA_MODE`），启动失败或异常退出时默认记录诊断（`degraded` / `lastError`）并降级继续运行，不强制退出核心运行时（严格退出仅通过 `KOTANA_PET_STRICT_EXIT` 或 `pet.strictExit` 作为兼容配置保留）。
- 桌宠源码与素材分离：surfaces/kotana-pet 不随仓库提交上游素材，默认通过 surfaces/kotana-pet/scripts/sync-skins.mjs 将 hunmer/aboutme-pets 形象同步到 gitignore 的 surfaces/kotana-pet/skins-upstream/；无可用素材时不拉起桌宠进程。代码遵循本项目 MIT 许可，第三方形象素材仍受 CC BY-NC-SA 4.0 非商用限制，详见 NOTICE.md 与 surfaces/kotana-pet/README.md。
- 能力分工与派活路由：简单确定性动作（打开/关闭软件、跑简单命令行等）可由 Kotana 自己做；复杂任务（代码编辑、办公文档处理等）全部交由其他 agent（如 `dsh`、豆包等）执行，并按本机已安装软件与执行者能力动态调整；向第三方发消息属于不可执行动作，不再作为能力声明。桌面 GUI 操作不再内置，留待具备该能力的外部执行者承接。没有任何声明该能力且可真实调用的执行者时明确拒绝，不回退 dsh。岗位设置只用于展示，不再决定能力路由；软件清单随工单下发。真实调用目前覆盖 dsh、Claude Code、Antigravity、豆包。对于具有外部副作用或取消中的任务，在主界面发起重试前应进行二次确认。
- dsh `0.2.2-rc.1` 不提供终止会话/任务的 API：`dsh headless` 一次只跑一个任务且没有控制通道，SDK/JSON-RPC 文档也明确没有 cancel 或 session-close。现有 `/stop`、主界面急停与 QQ 急停只能通过 `AbortSignal → DshHeadlessExecutor.onAbort → killTree` 结束 Kotana 自己拉起的 dsh 子进程树；不属于该进程的 dsh 会话无法从 Kotana 侧停止，只能由用户手动停止。
- 连接测试只验证命令或服务可达，不发起模型对话；真实调用只发生在 `/agents test <id>`，执行前必须在 CLI 确认，不能自动触发。Antigravity 的 `agentapi new-conversation` 是否返回文本取决于客户端版本；Gemini 桌面版只展示，不可通过 CLI 调用。
- `/tools` 默认只展示可调用软件，`--include-uncallable` 展示目录内的不可调用软件，`--all` 追加注册表里未收录的其他已安装程序（只给名称、版本、发布者、路径，不编造功能）；注册表只用于定位已配置 GUI 软件的安装目录，不受扫描盘限制；扫描盘控制额外的文件系统搜索，默认系统盘；未安装软件只给替代方案，不自动安装。
- Provider 凭据由启动器写入 Windows 凭据管理器（目标名 `Kotana/provider/<provider>`）；`data/config.json` 只保存非敏感设置。Provider 密钥环持久化仍未实现。
- 启动器与便携包已实现：`pnpm launcher:build` 构建 `kotana-launcher.exe`，`pnpm pack:portable` 组装便携包；用户级开机自启已实现，便携包全新目录安装已实现（先校验 `portable-manifest.json`，再经 staging 二次校验和同父目录 rename 原子落地，可选迁移旧 `data/`）；自动更新、签名与信任链、覆盖升级与失败回滚仍未实现。无头模式在便携包里由启动器注入环境变量与可选 API Key。
