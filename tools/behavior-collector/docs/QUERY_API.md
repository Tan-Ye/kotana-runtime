# BehaviorCollector 查询接口（query / stats）

> **用途**：本文件是 BehaviorCollector 面向 butler 及其他下游程序的稳定查询契约。
> **更新日期**：2026-11-29
> **实现基线**：`data-dir + CollectorApi 统一入口`（未提交）
> **采集器版本**：`0.3.0`

## 1. 职责边界

- `behavior-collector` 负责采集、持久化，并通过本接口查询数据。
- `butler` 负责调用本接口拿到统一事件流，然后完成时间线、区间分析、日报和报告。
- `butler` **不得**直接打开 SQLite，不得依赖 `events`、`events_v1`、`os_events`、`apps`、`app_<slug>` 等表名、列名或迁移细节。
- `export` 是面向人工检查和迁移的旧导出入口，不是下游分析器的稳定接口。下游程序应使用 `query`；数据范围诊断使用 `stats`。

接口是本机进程调用协议：采集器从 stdout 输出结果，诊断和错误从 stderr 输出；不需要网络服务，也不需要采集 daemon 正在运行。**数据目录必须由调用方通过 `--data-dir` 显式传入绝对路径**；采集器不读取调用方 cwd、程序配置、注册表或环境变量来推断实例数据目录。只要该目录下存在 `events.db`，查询命令即可读取它。

## 2. 事件查询：`query`

### 2.1 命令格式

```powershell
BehaviorCollector query `
  --data-dir <绝对路径> `
  --from-ms <unix-ms> `
  --to-ms <unix-ms> `
  [--kind <kind>] `
  [--app <app>] `
  --format jsonl
```

推荐在脚本中显式传入 `--format jsonl`。当前实现允许省略该参数，但省略不属于调用方应依赖的稳定写法。

使用 DLL 调用时：

```powershell
dotnet BehaviorCollector.dll query `
  --data-dir "D:\data\behavior-collector" `
  --from-ms 1795764882615 `
  --to-ms 1795764883615 `
  --format jsonl
```

### 2.2 参数

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `--data-dir` | 是 | 采集器实例的数据目录，必须是绝对路径；`events.db` 位于该目录下。缺失、空值或相对路径均报错。 |
| `--from-ms` | 是 | Unix epoch 毫秒整数，包含在查询范围内。 |
| `--to-ms` | 是 | Unix epoch 毫秒整数，不包含在查询范围内；必须大于 `from-ms`。 |
| `--kind` | 否，可重复 | 事件类型精确过滤。多个 `--kind` 按“任一匹配”处理；空白值无效。 |
| `--app` | 否 | 应用名精确过滤，不是模糊匹配，也不接受通配符。 |
| `--format jsonl` | 是（稳定用法） | 选择一行一个 JSON 对象的输出格式。当前只支持 `jsonl`。 |

时间区间始终是半开区间：

```text
[from-ms, to-ms)
```

因此 `ts == from-ms` 的事件会返回，`ts == to-ms` 的事件不会返回。没有命中事件时，命令仍然成功，stdout 为空，不输出额外的汇总行。

### 2.3 输出格式

stdout 是 JSONL，每个非空行是一个事件对象；不会输出表头、计数行或 Markdown。事件按 `ts` 升序排列；相同时间戳按采集器内部确定的存储顺序排列。调用方不得把同一时间戳下的顺序当作业务语义。

每行包含以下稳定字段：

| 字段 | 类型 | 是否为空 | 说明 |
| --- | --- | --- | --- |
| `ts` | integer | 否 | Unix epoch 毫秒时间戳。 |
| `kind` | string | 否 | 事件类型，例如 `window.foreground`、`input.click`、`browser.nav`。 |
| `source` | string | 否 | 采集来源，例如 `window`、`process`、`input`、`browser`、`app`。 |
| `pid` | integer | 是 | 关联进程 ID。无关联时为 `null`。 |
| `hwnd` | integer | 是 | 关联窗口句柄。无关联时为 `null`。 |
| `app` | string | 是 | 应用名，例如 `chrome.exe`。无关联时为 `null`。 |
| `title` | string | 是 | 窗口或页面标题。无值时为 `null`。 |
| `url` | string | 是 | 页面 URL。无值时为 `null`。 |
| `session` | integer | 是 | 会话标识。无值时为 `null`。 |
| `data` | object | 否 | 事件专用负载，详见下文。 |

示例：

```json
{"ts":1795764882714,"kind":"window.foreground","source":"window","pid":46308,"hwnd":727138,"app":"windowsterminal.exe","title":"Terminal","url":null,"session":1,"data":{"fullscreen":false}}
```

### 2.4 `data` 归一化规则

为了让下游只处理一种形状，`query` 对 `data` 做统一归一化：

- 数据库字段为空或只包含空白：输出 `{}`；
- 数据库字段不是合法 JSON：输出 `{}`；
- JSON 根值不是对象（例如数组、字符串、数字、布尔值或 `null`）：输出 `{}`；
- 合法 JSON 对象：原样作为对象输出。

因此，butler 不需要为 `data === null`、非法 JSON 或数组负载单独写容错分支。`data` 中可能包含标题、URL 或采集器定义的事件专用字段，分享报告前仍应检查隐私内容。

### 2.5 查询范围和存储隔离

`query` 在 `--data-dir` 指向的 `events.db` 的当前有效事件表中合并查询：

- schema v2：`os_events` 与 `apps` 注册的应用事件表；
- 尚未迁移的旧库：兼容查询旧 `events` 表；
- 已迁移库中的 `events_v1` 是归档表，不作为当前事件流重复查询。

这些是采集器内部实现细节，仅用于说明覆盖范围；下游不得据此拼接 SQL 或推断表名。查询结果不会暴露以下字段：

- `table`：内部来源表名；
- `id`：SQLite 自增 ID；
- `key_plain`：明文按键存储字段。

### 2.6 过滤示例

查询某个时间段内的全部事件：

```powershell
BehaviorCollector query `
  --data-dir "D:\data\behavior-collector" `
  --from-ms 1795764882615 `
  --to-ms 1795768482615 `
  --format jsonl
```

只取窗口和点击事件：

```powershell
BehaviorCollector query `
  --data-dir "D:\data\behavior-collector" `
  --from-ms 1795764882615 `
  --to-ms 1795768482615 `
  --kind window.foreground `
  --kind input.click `
  --format jsonl
```

只取 Chrome：

```powershell
BehaviorCollector query `
  --data-dir "D:\data\behavior-collector" `
  --from-ms 1795764882615 `
  --to-ms 1795768482615 `
  --app chrome.exe `
  --format jsonl
```

## 3. 统计查询：`stats`

### 3.1 命令格式

```powershell
BehaviorCollector stats --data-dir <绝对路径> --format json
```

`stats` 查询 `--data-dir` 指向的整个当前事件库，不接受时间范围、`kind` 或 `app` 过滤。它用于发现数据范围、诊断采集器状态和实现 `butler kinds`，不替代 `query` 的区间读取。

### 3.2 输出格式

stdout 是一个 JSON 对象：

```json
{
  "schemaVersion": 1,
  "total": 24328,
  "minTs": 1795764882615,
  "maxTs": 1795899134340,
  "kinds": [
    { "kind": "input.click", "count": 9443 },
    { "kind": "window.foreground", "count": 6180 }
  ]
}
```

字段定义：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `schemaVersion` | integer | 统计响应的契约版本，当前固定为 `1`。 |
| `total` | integer | 当前事件库中的事件总数。 |
| `minTs` | integer 或 `null` | 最早事件时间；空库为 `null`。 |
| `maxTs` | integer 或 `null` | 最晚事件时间；空库为 `null`。 |
| `kinds` | array | 每个事件类型的数量，跨所有有效事件表统计。 |
| `kinds[].kind` | string | 事件类型。 |
| `kinds[].count` | integer | 该类型的事件数。 |

`kinds` 默认按数量降序排列；数量相同时按 `kind` 字典序升序排列。统计结果不包含表名或自增 ID。

## 4. 错误、退出码和 stdout/stderr

| 情况 | stdout | stderr | 退出码 |
| --- | --- | --- | --- |
| 查询成功且有事件 | JSONL 事件 | 空 | `0` |
| 查询成功但没有命中 | 空 | 空 | `0` |
| `stats` 成功 | JSON 对象 | 空 | `0` |
| 缺少/非法参数、`to-ms <= from-ms` | 空 | 错误说明 | `2` |
| 缺少 `--data-dir`、空值或相对路径 | 空 | 错误说明 | `2` |
| `--data-dir` 指向的目录中没有 `events.db` | 空 | 数据库不存在 | `2` |
| 运行时调用或数据库错误 | 可能不完整 | 错误说明 | 非 `0` |

下游程序应：

1. 只从 stdout 解析协议数据；
2. 把 stderr 当作诊断信息，不混入 JSONL 解析；
3. 先检查进程退出码，再使用 stdout；
4. 对未来新增的 JSON 字段保持忽略，以维持向前兼容。

## 5. Butler 调用约定

butler 的调用链固定为：

```text
BehaviorCollector query/stats
        │ JSONL / JSON
        ▼
butler/src/collector-client.js
        ▼
timeline.js → analyzers → report
```

butler 必须显式传入采集器路径和数据目录，不再读取环境变量或 cwd 兜底：

```powershell
node D:\code-tasks\kotana-runtime\butler\src\index.js kinds `
  --collector "D:\tools\BehaviorCollector.exe" `
  --data-dir "D:\data\behavior-collector"
node D:\code-tasks\kotana-runtime\butler\src\index.js range `
  --collector "D:\tools\BehaviorCollector.exe" `
  --data-dir "D:\data\behavior-collector" `
  --from "22:30" --to "23:00"
```

`.dll` 由 `dotnet` 启动；当显式指定 Windows `.exe` 且旁边存在同名 `.dll` 时，butler 会优先经 `dotnet` 启动该 DLL，避免 WinExe 在重定向 stdout 时丢失输出。`--data-dir` 会原样传给采集器的 `query`/`stats`，butler 不自行打开 SQLite。

## 6. 兼容性规则

- 当前稳定契约由 `query` / `stats` 命令、`--data-dir` 参数和上述字段定义组成；`stats` 响应带 `schemaVersion`，当前为 `1`。没有单独的 HTTP 版本号或数据库 schema 版本要求。
- 调用方只能依赖本文档列出的字段和语义，不得依赖 JSON 字段顺序、SQLite 表结构、自增 ID 或 `export` 输出。
- 采集器可以新增事件 `kind` 或新增 JSON 字段；butler 对未知 `kind` 应安全跳过，调用方应忽略未认识的字段。
- `ts`、`kind`、`source` 的类型和 `query` 的半开区间语义属于兼容性约束，不应改变。
- 若未来需要改变命令参数、字段类型、时间区间语义或 `data` 归一化规则，应先更新本文件并同步更新 butler 客户端测试。

## 7. 验证清单

在修改接口或接入新的下游程序后，至少验证：

```powershell
# 采集器构建
dotnet build behavior-collector/src/BehaviorCollector.App/BehaviorCollector.App.csproj --no-restore

# 采集器测试（当前机器 testhost 可能受权限限制时使用 xUnit console）
$env:DOTNET_ROLL_FORWARD='LatestMajor'
dotnet behavior-collector/artifacts-review/tools/pkg/tools/net6.0/xunit.console.dll `
  behavior-collector/artifacts-review/bin/BehaviorCollector.Tests/debug/BehaviorCollector.Tests.dll `
  -nocolor -parallel none

# Butler 测试
cd butler
npm test
node --check src/collector-client.js
node --check src/index.js
```

当前已验证的结论：采集器能够跨 OS 事件表和应用事件表输出统一 JSONL，butler 能通过 `query/stats --data-dir` 获取数据并完成时间线与分析；butler 不需要直接访问 SQLite。`query`/`stats` 的数据目录只来自 `--data-dir`。
