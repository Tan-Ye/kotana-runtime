# Kotana 生产级审计记录

> 基线：2026-12-07。本文记录当前仓库审计结论、已落地模块和发布前门禁；不是“完成所有产品规划”的承诺。

## 1. 产品侧缺口

### P0：需要先保证不误执行

- **审批不是产品权限边界**：审批请求必须和具体桌面运行、QQ 发起人及审计记录绑定；不能只依赖渠道 UI 的“是/否”。
- **失败后的恢复路径不完整**：任务已经支持取消、重试和结构化错误，但 Web/QQ 仍需要把“下一步怎么修”做成可点击入口。
- **控制面是高权限本机 API**：Bearer 令牌只证明持有本机控制文件的进程，仍需请求体上限、限流和写操作审计。

### P1：影响长期可用性

- 工单详情、步骤时间线、通知失败重试和跨入口活动会话仍需产品化。
- 首次配置、QQ 绑定、Provider 凭据迁移、备份/恢复和升级回滚还没有形成完整闭环。
- 便携包已经可组装；用户级开机自启与便携包全新目录安装已完成；自动更新、签名与信任链、覆盖升级和失败回滚仍未实现。

## 2. 开发侧问题与处理原则

| 风险 | 现象 | 处理方案 |
| --- | --- | --- |
| 终态先内存后落盘 | 审批 Promise 已 resolve，但审计写失败 | 先追加终态事件，成功后再 resolve；失败保留 pending |
| 并发状态覆盖 | QQ、CLI、Web 或超时同时答复 | 按 approval ID 串行化 transition，先到先得 |
| 身份只在渠道层 | 伪造 QQ 消息可尝试答复任意审批 | 请求记录 requesterId，服务层再次校验 QQ userId |
| 重启语义含糊 | 进程重启后 pending Promise 不存在 | 启动统一写入 recovered expired；旧 ID 返回 already-handled |
| 审计泄漏敏感信息 | 任务原文、token、参数可能进入 JSONL | 统一脱敏和字段长度上限，结构解析也拒绝超长字段 |
| 控制接口资源耗尽 | 无限大 body 或高频请求占用 Runtime | 64 KiB 默认 body 上限、按来源固定窗口限流，超限返回 413/429 |

## 3. 已完成模块：宿主机动作错误契约

- `schemaVersion: 1`、未知未来 schema 拒绝。
- 工具入口缺失、超时、权限拒绝、取消和工具失败映射为稳定业务错误码；保留 `nativeCode`。
- 错误文本最多 1000 字符，入口错误不再被包装成普通失败。
- 详见 `host-actions/README.md` 与 `app/src/ports/host-action-executor.ts`。

## 4. 已完成模块：派活取消、重试与终态一致性

- 取消先写 `cancellation-requested`，再通知执行器；终态通过同一写入队列竞争。
- `completed/failed/timed-out/cancelled` 只有一个最终事实；下属忽略 AbortSignal 也不能覆盖已生效取消。
- 并发重试复用 active retry 子任务，记录 `retryOf`。
- 重启时取消请求收敛为 `cancelled`，其它遗留非终态收敛为 `failed`。

## 5. 已完成模块：审批与安全边界

### 契约

- `ApprovalRequest` 增加可选 `requesterId` 与 `taskId`。
- QQ 请求必须绑定 `requesterId`；QQ 答复必须带相同 `userId`。
- CLI/Web 是本机可信入口，可跨渠道答复；QQ 不可答复 Web/CLI 发起的审批。
- 桌面任务生成的运行 ID 贯穿到审批提示，审计能够知道审批属于哪次运行。

### 状态机

- 请求审计成功后才进入内存 pending。
- 批准/拒绝/过期先落盘，再 resolve 调用方；落盘失败时保留 pending，可重试。
- 同一 approval ID 的答复、超时、重启恢复通过串行 transition 执行。
- 旧 pending 在启动/退出时明确记录 `expired`，重复清理幂等。
- 内存终态缓存有上限；长期历史以 JSONL 为事实来源。

### 控制面

- 保持回环监听与 Bearer timing-safe 校验。
- 默认单请求体上限 64 KiB，可通过 `ControlServerOptions.maxBodyBytes` 调整。
- 默认每个来源 60 秒最多 120 次请求，超限返回 429 和 `Retry-After`。
- `control.json` 写入仍采用临时文件 + rename；敏感 token 不写普通日志。

## 6. 本模块验收命令

在仓库根目录执行：

```powershell
```

### 已知限制

- pending 等待 Promise 不能跨进程恢复；这是刻意的安全选择，不是故障。Runtime 重启会取消未完成的外部副作用。
- 控制接口限流是进程内固定窗口，只保护单个 Runtime；它不是跨进程或网络网关级限流。
- 当前审批仍是逐次确认，没有角色、设备信任和批量授权；批量授权必须另立产品/安全评审。
- 审计文件在终态写入失败时不会自动批准动作；pending 会保留并通过 `onError` 暴露，存储恢复后需由入口重试答复。后续可增加有上限的后台重试，但不能用“先执行、后补审计”替代。

## 7. 已完成模块：派活产品闭环

- 派活列表继续只读摘要；用户选中工单后通过 `dispatch.get` 读取完整步骤，避免把长步骤列表拖慢首屏。
- 值班台按工单 ID 缓存详情，并在活动工单轮询时刷新；列表刷新不会覆盖仍存在的选中工单。
- `cancellation-requested` 作为独立状态展示为“取消中”，不再错误地显示成普通运行中或允许重复取消。
- 取消与重试按钮有进行中状态；失败会在详情区显示原因，成功会通过通知反馈实际结果。
- 重试后保留原单，返回并展示新工单 ID；取消返回“已提交”或真实拒绝原因，不把请求提交误报为已经终止。

### 本模块验收命令

```powershell
node --experimental-strip-types --experimental-specifier-resolution=node --test test/*.test.ts  # 在 web-console 目录执行
node node_modules/vite/bin/vite.js build --config web/vite.config.ts  # 在 web-console 目录执行
```

结果：App 75 个测试文件、513 个测试通过；值班台 7 个测试通过；Web 生产构建成功。

### 本模块已知限制

- 当前仍采用 1 秒轮询，没有 SSE/WebSocket；这是本地单机值班台的可控取舍，后续若任务量增长再引入增量订阅。
- 工单列表默认读取最近 40 单；超出列表窗口的旧工单可通过现有详情接口读取，但当前 UI 没有单独的“按 ID 查历史”入口。

后续应单独处理**发布工程：自动更新、覆盖升级、签名与信任链、回滚与启动自检**。便携包全新目录安装已在第 10 节单独完成；不要在本模块继续扩大审批权限或加入“永久允许”。

## 8. 已完成模块：Windows 用户级开机自启

### 产品与安全边界

- 设置中心新增“Kotana 开机自启”卡片，显示当前项是否存在、是否指向当前启动器，
  并在同名项冲突时给出恢复提示。
- 仅 production 便携包可写入 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`；
  开发源码树不会污染开发机注册表。
- 值名固定为 `Kotana`。开启时只接受当前启动器或旧的 `kotana-launcher.exe` 路径，
  允许便携包迁移；明显属于其它程序的同名值拒绝覆盖。
- 关闭时只有精确指向当前启动器的值才会删除，避免误删其它程序。
- CLI 提供 `--autostart status|enable|disable`，控制面提供 `POST /autostart`，
  设置中心不直接读注册表。

### 实现与测试

- `launcher/src/autostart.rs` 封装注册表访问、命令行引号、路径归属判断和稳定错误文本。
- `launcher/src/launcher_server.rs` 将状态接入 `/status`，并接入控制面写操作。
- `web-console/web/src/lib/launcher-transport.ts` 与 `settings-view.tsx` 完成设置中心接线；状态区分旧 Kotana 路径与其它程序冲突，冲突时不给出“可迁移”的误导提示。
- `launcher/src/autostart.rs` 单测覆盖带空格路径、相对路径拒绝、引号拒绝、大小写匹配、
  旧 Kotana 路径归属、其它程序路径拒绝、开启/关闭覆盖保护策略和冲突状态分类；真实
  HKCU 回归测试标记为 ignored，需在允许测试进程写入用户注册表的 Windows 环境中显式运行。

### 验证结果

- `cargo fmt --manifest-path launcher/Cargo.toml --all -- --check`：通过。
- `cargo build --offline --manifest-path launcher/Cargo.toml`：通过。
- `cargo build --offline --release --manifest-path launcher/Cargo.toml`：通过。
- `cargo test --offline --manifest-path launcher/Cargo.toml autostart::tests`：9/9 纯逻辑用例通过，1 个真实注册表回归用例 ignored。
- `cargo test --offline --manifest-path launcher/Cargo.toml autostart::tests -- --ignored`：未通过；当前测试进程调用 `RegOpenKeyExW(HKCU\\...\\Run)` 返回 Windows 错误码 5（拒绝访问）。这只证明当前受限测试环境不能提供该回归条件，不能宣称真实注册表 round-trip 已通过；生产代码保留可读失败错误，后续需在普通真实 Windows 用户环境补跑。
- `cargo test --offline --manifest-path launcher/Cargo.toml --no-run`：编译通过。
- `node app/node_modules/typescript/bin/tsc -p app/tsconfig.json --noEmit`：通过。
- `node app/node_modules/typescript/bin/tsc -p web-console/web/tsconfig.json --noEmit`：通过。

- 全量 launcher 测试在当前 Windows 沙箱中仍有既有临时目录清理用例因系统返回
  `拒绝访问（错误码 5）`失败；新增自启纯逻辑测试通过，真实注册表回归测试受同一类
  环境权限限制未通过。因此不能宣称全量 launcher 测试或真实注册表 round-trip 已通过。

### 当前明确不做

本模块不实现安装器、系统服务、自动更新、发布签名或升级回滚。用户级 Run 项也不保证
崩溃恢复和企业策略下的后台运行；后续发布工程继续单独拆模块。

## 9. 已完成模块：便携包发布完整性门禁

### 实现

- `launcher/scripts/portable-manifest.mjs` 定义 schema `1`，生成并原子写入
  `portable-manifest.json`；`data/` 和清单自身不纳入固定文件列表。
- 打包脚本以根 `package.json` 的 `version` 为唯一发布版本来源，并检查 Runtime、
  启动器、值班台的 package/Cargo 版本一致；生成后立即回读校验。
- 清单文件路径固定使用 POSIX 相对路径，拒绝绝对路径、`..`、反斜杠、重复路径、
  符号链接和 Windows reparse point；每个文件校验存在、普通文件类型、大小和 SHA-256。
- `launcher/src/portable_manifest.rs` 在 production 启动 Runtime 前执行同等校验；
  缺失、损坏、未知 schema、版本/平台不匹配或固定文件篡改都会阻止启动。development
  源码树没有清单时不受影响。

### 文档和测试

- 规格见 `launcher/spec.md` 的“9.1 便携包完整性清单”。
- Node 边界测试：`launcher/test/portable-manifest.test.mjs`，覆盖正常、未列入文件、大小/内容
  篡改、缺失、损坏 JSON、未来 schema、版本不一致和非法路径。
- Rust 单测：`launcher/src/portable_manifest.rs` 与 `launcher/src/runtime.rs`，覆盖
  清单门禁和 development 例外。

### 验证结果

ode --check launcher/scripts/portable-manifest.mjs`：通过。
ode --check launcher/scripts/pack.mjs`：通过。
ode --test launcher/test/portable-manifest.test.mjs`：7/7 通过。
- `cargo fmt --manifest-path launcher/Cargo.toml -- --check`：当前仓库已有未格式化文件，
  不能作为全仓格式门禁；新增 `portable_manifest.rs` 已单独 `rustfmt`。
- `cargo test --offline --manifest-path launcher/Cargo.toml`：43/43 通过。
- `cargo build --offline --release --manifest-path launcher/Cargo.toml`：通过。
ode launcher/scripts/pack.mjs --skip-build ...`：使用 release launcher、release
  web-console 和 staged pet 组装真实便携包，生成 1334 个固定文件的 manifest，并由
  打包脚本回读校验通过。
- 临时便携包 `kotana-launcher.exe --verify`：通过；篡改 `LICENSE` 后返回非零并报告
  `PORTABLE_MANIFEST_FILE_SIZE_MISMATCH`，恢复后再次通过。

### 当前明确不做

本节只记录发布包完整性门禁，不把它与第 10 节的全新目录安装混为一谈；自动更新、代码签名与信任链、覆盖升级和失败回滚仍未实现，用户级开机自启已在前一模块单独实现。
这些能力应在本模块验收通过后单独拆分，避免把未验证的升级路径混入当前启动链。
## 10. 已完成模块：便携包全新目录安装

### 范围与边界

本模块只把经过 `portable-manifest.json` 完整性校验的便携包安装到一个全新的目标目录，
可选从旧安装复制 `data/`。它不是覆盖升级器，不提供自动更新、数字签名或信任链，也不
提供失败回滚和安装器 UI。

产品能力状态必须明确区分：

| 能力 | 状态 |
| --- | --- |
| 用户级开机自启（当前用户 HKCU Run） | 已实现 |
| 便携包安装到全新目录，可选迁移旧 `data/` | 当前模块，已实现 |
| 自动更新 | 未实现 |
| 签名与信任链 | 未实现 |
| 覆盖升级与失败回滚 | 未实现 |

### 实现与安全门禁

- source 先通过 Node 清单校验；target 必须不存在，dangling junction/reparse point 也按已存在处理；
- source、target、dataFrom 不能相等或互相包含，已存在父路径不能经过符号链接或 Windows reparse point；
- 安装在 target 同一父目录创建唯一 staging，复制清单固定文件和可选旧 `data/` 后对 staging
  再次校验，最后使用同父目录 `rename` 原子落地；
- 旧 data 迁移只读旧安装，拒绝符号链接、junction/reparse point、路径逃逸、非普通文件和循环；
- staging 创建失败不会误删已有同名目录；复制、迁移、二次校验或 rename 失败只清理本次创建且
  身份未变化的 staging，不修改 source、旧安装或已有 target；成功落地后确认存在
  `portable-manifest.json`。

### 文件与测试

- 实现：`launcher/scripts/install-portable.mjs`、`launcher/scripts/install-kotana.cmd`；
- 测试：`launcher/test/install-portable.test.mjs` 覆盖正常安装、可选 data 迁移、已有 target、
  三路径重叠、staging 创建失败、复制/迁移/二次校验/rename 失败清理、Windows junction 逃逸
  和循环保护，以及 dangling junction target；
- 规格：`launcher/spec.md` 的“9.2 便携包全新目录安装”；使用说明：`README.md` 与
  `launcher/README.md`。

### 可复现验证

在仓库根目录执行：

```powershell
node --check launcher/scripts/install-portable.mjs
node --check launcher/scripts/pack.mjs
node --check launcher/scripts/portable-manifest.mjs
node --test launcher/test/install-portable.test.mjs
```

2026-12-08 的当前环境验证结果：3 条语法检查通过；安装器测试 7/7 通过。
Windows junction 用例在 Windows 上运行，非 Windows 环境自动跳过；本次 Windows 环境已实际执行。
