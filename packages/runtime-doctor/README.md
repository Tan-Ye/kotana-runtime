# runtime-doctor

> 相关规范：[工具与领域包 API 暴露规范](../../docs/TOOLS_API.md)

## 项目定位

从 `kotana-runtime` 抽出的独立 TypeScript 包，负责「启动自检与一键脱敏诊断包导出」：

- 启动自检：检查数据目录可写、控制面回环端口、Runtime/Tauri 壳版本一致性、Provider 配置、各 agent 状态、模型目录与磁盘空间，产出带修复建议的结构化结果。
- 诊断包导出：按时间范围收集并脱敏运行日志、控制面审计、最近错误、环境与健康快照，打包为带体积上限与清单的 `.zip`。

不负责：

- 不读取 `KOTANA_DATA_DIR` 或环境变量；`dataDir`、环境采集回调与探针均由宿主显式传入。
- 不依赖 `app/` 或任何兄弟仓库；运行时只用 Node 内置模块（零外部依赖）。
- 不负责数据清理或修复动作的执行，只提供可操作的诊断事实与建议。

与 `app/` 的关系：

- `app/` 通过 workspace 依赖引用本包，在 `create-runtime.ts` 中注入环境快照收集器、文件与文件系统探针，并经主界面/控制面暴露自检与导出能力。

## 边界

- 导入 `runtime-doctor` 没有副作用，只导出领域模型、端口、纯函数与用例。
- 文件系统与网络探测在 `runtime-doctor/adapters`，由宿主装配层显式引入。
- 所有输出只写入传入的数据目录，不读取或修改数据目录以外的事务数据。
- 诊断包绝不包含 API Key、消息正文全文与用户文件内容。

## 目录结构

```text
src/
  domain/
    self-check.ts      自检项结构、总体状态汇总与报告格式化
    diagnostics.ts     诊断包清单、范围、体积上限与排除项定义
    redaction.ts       字段级与行级敏感信息脱敏规则
    zip.ts             零依赖 zip（deflate + crc32）打包实现
  ports/
    self-check.ts      探针、自检存储与环境提供方端口
    diagnostics.ts     日志/审计读取与 zip 写入端口
  application/
    self-check-service.ts   自检编排服务
    diagnostics-service.ts  诊断包预览与导出服务
  adapters/
    fs-self-check-probes.ts 文件系统、端口与磁盘空间探针
    file-self-check-store.ts 自检快照文件存储
    file-diagnostics-io.ts  数据目录日志读取与 zip 落盘实现
  index.ts             稳定入口（零副作用）
  adapters.ts          适配器入口（供宿主装配）
tests/                 自检、脱敏与诊断包导出测试
```

依赖方向：

```text
adapters → ports/domain
application → ports/domain
```

## 自检项

| id | 说明 | 失败是否阻塞启动 |
| --- | --- | --- |
| `data-dir-writable` | 数据目录可创建并写入 | 是 |
| `control-port` | 本机回环端口可绑定（控制面） | 是 |
| `versions` | 运行时与 Tauri 壳版本可读且一致 | 否 |
| `provider` | Provider 已配置（fake 视为已配置） | 否 |
| `agents` | 每个 agent 的安装、登录与可调用状态 | 否 |
| `model-dir` | 模型目录可访问（默认目录缺失只警告） | 否 |
| `disk-space` | 数据目录所在磁盘剩余空间 | 否 |

每项给出 `pass` / `warn` / `fail`、可读摘要、修复建议与可选细节。
整体结论 `overall` 只要有 `fail` 即为 `fail`；阻塞项失败时 `blocking=true`。

## 诊断包

压缩包（zip，deflate）内固定包含：

```text
manifest.json                     本次导出的时间范围、条目、排除项、脱敏规则与上限
environment.json                  OS、Node、Runtime、Tauri 壳与各 agent 版本；不含密钥
health/self-check.json            最近一次自检结果
logs/run-events.jsonl             脱敏后的运行日志（按时间范围）
logs/kotana.log                   脱敏后的无头模式日志（按时间范围）
audit/control-audit.jsonl         脱敏后的控制面审计
errors/recent-errors.jsonl        最近错误（从运行日志与 kotana.log 中筛选）
README.txt                        包内说明与排除项
```

- 时间范围按天截取：默认 3 天，最少 1 天，最多 14 天。
- 单来源未压缩上限 2 MiB，整包压缩上限 8 MiB；超出保留最新内容并写入 `truncated` 说明。
- 损坏日志行跳过并计数，不影响导出。
- 默认输出 `<dataDir>/doctor/diagnostics-<timestamp>.zip`。

## 脱敏规则

1. 字段名命中 `apiKey` / `token` / `secret` / `password` / `authorization` / `cookie` / `credential` 时整值替换为 `[REDACTED]`。
2. 正文类字段 `text` / `content` / `message` / `prompt` / `reply` / `detail` / `params` / `result` / `stdout` / `stderr` 替换为 `[REDACTED_TEXT]`。
3. 普通字符串保留有限长度，所有行再做一次已知密钥形态替换：
   - `sk-...` → `sk-***`
   - `Bearer ...` → `Bearer ***`
   - `api_key=...` / `token=...` / `secret=...` → `***`
4. 每行截断到 1000 字符，并保留截断标记。
5. 凭据、会话、记忆、备份、桌面截图、`config.json` 与 `control.json` 不进入诊断包。

## 公开 API

`runtime-doctor`（稳定入口，副作用为零）：

| 分类 | 导出 |
| --- | --- |
| 自检领域 | `SELF_CHECK_SCHEMA_VERSION`、`SELF_CHECK_TYPE`、`summarizeOverall`、`hasBlockingFailure`、`isSelfCheckResult`、`formatSelfCheckReport`、`statusLabel` 及相关类型 |
| 诊断领域 | `DIAGNOSTICS_FORMAT`、`DIAGNOSTICS_SCHEMA_VERSION`、`DIAGNOSTICS_EXCLUDED`、`DIAGNOSTICS_REDACTION_RULES`、`DEFAULT/MIN/MAX_RANGE_DAYS`、`MAX_SOURCE_BYTES`、`MAX_BUNDLE_BYTES`、`normalizeRangeDays`、`buildRange` 及相关类型 |
| 脱敏与打包 | `REDACTED_VALUE`、`REDACTED_TEXT`、`MAX_LINE_CHARS`、`MAX_STRING_CHARS`、`redactSecretPatterns`、`truncateLine`、`redactValue`、`redactJsonLine`、`redactTextLine`、`crc32`、`createZip` |
| 端口 | `SelfCheckProbes`、`SelfCheckStore`、`SelfCheckEnvironmentProvider`、`DiagnosticsIo`、`DiagnosticsReadResult`、`DiagnosticsEnvironmentProvider`、`DiagnosticsHealthProvider` |
| 用例 | `SelfCheckService`、`SelfCheckServiceOptions`、`DiagnosticsService`、`DiagnosticsServiceOptions` |

`runtime-doctor/adapters`（仅供装配层使用）：

| 分类 | 导出 |
| --- | --- |
| 探针与存储 | `FsSelfCheckProbes`、`FileSelfCheckStore`、`FileDiagnosticsIo` |

## 用法

```ts
import { DiagnosticsService, SelfCheckService } from "runtime-doctor";
import {
  FileDiagnosticsIo,
  FileSelfCheckStore,
  FsSelfCheckProbes,
} from "runtime-doctor/adapters";

const selfCheck = new SelfCheckService({
  probes: new FsSelfCheckProbes(),
  environment: collectEnvironment,
  store: new FileSelfCheckStore(dataDir),
});

const health = await selfCheck.run();

const diagnostics = new DiagnosticsService({
  io: new FileDiagnosticsIo(dataDir),
  environment: collectDiagnosticsEnvironment,
  health: () => selfCheck.readLast(),
});

const exported = await diagnostics.export({ days: 3 });
```

## 开发

```bash
pnpm install
pnpm --filter runtime-doctor typecheck
pnpm --filter runtime-doctor test
pnpm --filter runtime-doctor build
```

要求 Node.js >= 22。

## 测试覆盖

- `tests/self-check.test.ts`：各项自检结果、阻塞判定、持久化读写与报告格式化。
- `tests/redaction.test.ts`：字段级脱敏、正文替换、密钥形态脱敏与行长度截断。
- `tests/diagnostics.test.ts`：时间范围截取、体积上限截断、排除项校验、zip 打包与导出。

## 许可

自有代码 MIT。
