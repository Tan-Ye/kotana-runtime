# butler —— 纯工具函数库（个人时间线分析）

> **项目定位：纯工具函数库（纯函数库）。** 对外主接口是 [`src/lib.js`](src/lib.js) 导出的 `Butler` 类；不提供常驻服务，不打开数据库，不写默认目录，不保留跨调用状态。[`src/index.js`](src/index.js) 只是人工查看用的薄 CLI，不属于稳定性契约。

把 [BehaviorCollector](../behavior-collector) 提供的统一事件流整理成「人话」：任意区间回放、按天日报、应用时长、用途分布、站点分布、搜索记录、专注碎片与采集空档。只读、本地、无网络请求。

## 项目边界（硬约束）

butler 只负责拿数据后的语义化和分析：

1. **数据来源由 BehaviorCollector 提供**。butler 不打开 SQLite，不依赖 `events`、`os_events`、`apps`、`app_<slug>` 等表，也不解析采集器数据库路径。
2. **基础配置只由调用方显式提供**：采集器路径 `collector`、采集器数据目录 `dataDir`、报告输出目录 `--save <dir>`。butler 不读环境变量、不自动发现默认路径、不按安装目录或兄弟仓库推断。
3. **暴露分析接口**：通过 `src/lib.js` / `src/lib.d.ts` 的 `Butler` 类把分析结果交给调用方。

butler 属于工具，遵守 [工具 API 暴露规范](../docs/TOOLS_API.md)：基础配置由调用方显式传入，构造即校验，失败显式。实时监听、提醒、推送、记忆写入由其他工具负责，不在本项目实现。

## 快速开始

```powershell
cd D:\code-tasks\kotana-runtime\butler

# 显式指定采集器和实例数据目录（.dll 由 dotnet 启动；.exe 旁边有同名 .dll 时也优先经 dotnet 启动）
# 需使用支持 --data-dir 的 0.3.0 构建；路径不同时换成自己的绝对路径
$collector = "D:\code-tasks\kotana-runtime\behavior-collector\artifacts-review\bin\BehaviorCollector.App\debug\BehaviorCollector.dll"
$data = "D:\code-tasks\kotana-runtime\behavior-collector\data-v2"

node src/index.js kinds --collector $collector --data-dir $data
node src/index.js range --from "22:30" --to "23:00" --collector $collector --data-dir $data
node src/index.js range --from "15:00" --to "16:00" --json --collector $collector --data-dir $data
node src/index.js daily --date 2026-11-26 --collector $collector --data-dir $data
node src/index.js daily --date 2026-11-26 --save "D:\tmp\butler-reports" --collector $collector --data-dir $data
```

`--collector` 必须是绝对路径且文件存在；`--data-dir` 必须是绝对路径。两者都不接受相对路径、环境变量或自动发现。

## 库接口

完整 API 说明见 [API.md](API.md)。

`src/lib.js` 只导出 `Butler` 类。构造函数接收 `{ collector, dataDir }`，在构造时完成绝对路径和文件存在性校验（`dataDir` 只做绝对路径/非空校验，不要求目录已存在）；所有 API 通过实例调用，没有函数导出或静态方法：

```js
import { Butler } from './src/lib.js';

const butler = new Butler({
  collector: 'D:\\tools\\BehaviorCollector.dll',
  dataDir: 'D:\\data\\behavior-collector',
});
const to = Date.now();
const from = to - 60 * 60 * 1000;
const events = await butler.queryEvents(from, to);
const timeline = butler.buildTimeline(events, { from, to });
const result = butler.analyzeRange(timeline);
console.log(butler.formatRange(result));
```

约定：

- `new Butler({ collector, dataDir })` 必须提供采集器绝对路径和实例数据目录绝对路径；构造时校验，失败抛 `code = 'BUTLER_CONFIG'`。`queryEvents(from, to, { kinds, app })` 和 `collectorStats()` 不再接收采集器参数。
- 查询方法是异步的（内部 `execFile`，不阻塞宿主事件循环）：`await butler.queryEvents(...)`、`await butler.collectorStats()`。
- 找不到采集器、采集器非零退出、JSONL/JSON 非法时以 rejected Promise 抛错，不返回空数组冒充「没有数据」。
- 库不落盘：不建目录、不写报告、不缓存。需要文件时由调用方指定路径，或使用 CLI 的 `--save <dir>`。
- `buildTimeline`、`analyzeRange`、`analyzeDaily` 的结果都带 `schemaVersion: 1`，字段只增不减。

## 采集器查询契约

完整的采集器接口参考见 [behavior-collector/docs/QUERY_API.md](../behavior-collector/docs/QUERY_API.md)；本节只保留 butler 接入所需的摘要。

### 事件查询

```text
BehaviorCollector query \
  --data-dir <绝对路径> \
  --from-ms <unix-ms> \
  --to-ms <unix-ms> \
  [--kind <kind>] \
  [--app <app>] \
  --format jsonl
```

- 时间区间是半开区间 **`[from-ms, to-ms)`**。
- 每行 stdout 是一个 JSON 对象；错误写 stderr，非零退出码表示调用失败。
- 返回事件按 `ts` 升序；同一时间按采集器内部稳定顺序输出。
- butler 只依赖以下稳定字段，不依赖存储表名或自增 id：

```json
{
  "ts": 1795764882714,
  "kind": "window.foreground",
  "source": "window",
  "pid": 46308,
  "hwnd": 727138,
  "app": "windowsterminal.exe",
  "title": "Terminal",
  "url": null,
  "session": 1,
  "data": { "fullscreen": false }
}
```

`data` 始终是 JSON 对象；采集库中的空值、非法 JSON 或非对象负载统一输出为 `{}`。响应不会暴露 `table`、`id`、`key_plain` 等存储/隐私字段。`--kind` 可以重复，`--app` 是精确匹配。

### 统计查询

```text
BehaviorCollector stats --data-dir <绝对路径> --format json
```

返回 `{ schemaVersion, total, minTs, maxTs, kinds: [{ kind, count }] }`，供 `butler kinds` 做诊断。统计同样由采集器跨所有事件表完成，butler 不自行查库。

## CLI

```text
node src/index.js kinds  --collector <绝对路径> --data-dir <绝对路径>
node src/index.js range  --collector <绝对路径> --data-dir <绝对路径> [--from 22:30] [--to 23:30] [--date 2026-11-26] [--app chrome] [--all] [--json] [--save <目录>]
node src/index.js daily  --collector <绝对路径> --data-dir <绝对路径> [--date 2026-11-26] [--json] [--save <目录>]
```

- 时间参数支持 `22:30`、`2026-11-26 22:30`、`2026-11-26`、`now`；跨午夜自动顺延，区间终点超过当前时间会截到当下。
- `--json` 只把 JSON 写到 stdout；「已保存」提示和错误都走 stderr。
- `--save <dir>` 显式指定输出目录，写入 `<dir>/<name>.txt` 和 `<dir>/<name>.json`；不提供默认目录。
- 退出码：`0` 成功；`2` 参数错误（含缺少 `--data-dir`）；`3` 采集器/数据目录配置错误（相对路径、找不到、不是文件、dataDir 非法）；`4` 运行期错误（采集器失败、响应非法、写文件失败等）。

## 已支持的事件（kind）

| kind | 写入方 | 语义 | 关键 `data` 字段 |
| --- | --- | --- | --- |
| `window.foreground` | 采集器 | 前台窗口；变化时立即发，不变时每 60 秒心跳 | `class`、`rect`、`monitor`、`fullscreen` |
| `window.title` | 采集器 | 同一窗口标题变化 | 同上 |
| `app.start` / `app.stop` | 采集器 | 应用或采集器生命周期 | `version`、`os`、`reason` |
| `browser.activate` / `browser.nav` | Chrome 扩展 | 标签页激活 / 导航 | `eid`、`tab_id`、`window_id` |
| `input.click` | 采集器 | 鼠标按下 | `x`、`y`、`button`、`action` |
| `input.wheel` | 采集器 | 滚轮 | `rotation`、`direction` |
| `idle.start` / `idle.end` | 采集器 | 空闲开始/结束 | `idle_ms`、`threshold_s` |

未知 kind 会被分析器安全跳过。`butler kinds` 同时显示采集器实际提供的 kind 和 butler 已注册的 kind。

## 架构

```text
BehaviorCollector query/stats
        │ JSONL / JSON
        ▼
butler collector-client.js
        ▼
timeline.js → analyzers → report
```

分析器只接收统一事件或 `timeline`，不直接查数据库，也不认识采集器的表结构。

## 测试

```powershell
cd D:\code-tasks\kotana-runtime\butler
npm test
node --check src/collector-client.js
node --check src/index.js
```

测试使用注入的假采集器命令，覆盖 JSONL 解析、`[from,to)` 参数、`kind/app` 过滤、空响应、非法 JSON、非零退出码、配置解析和区间校验；CLI 测试覆盖参数/配置/运行期退出码、`--json` 的 stdout 纯净性和 `--save` 目录落盘。

## 当前局限

- 首尾长空档会被算进数据空档；`timeline.js` 会把前台段最多截断到段内最后一次确认后 10 分钟。
- 标题可能包含文档名或聊天对象名；butler 不脱敏，分享前请检查报告。
- 采集器不抓聊天正文，只能分析聊天应用的使用时长和切换频率。
- 只有本机数据，不支持跨设备分析。

## 文件说明

```text
API.md                 库 API 说明
src/
  collector-client.js  调用 BehaviorCollector query/stats 并解析稳定契约
  db.js                兼容转发入口（仅 queryEvents/collectorStats），不打开 SQLite
  index.js             CLI 入口
  lib.js               唯一公共入口（Butler 类）
  lib.d.ts             类型声明
  timeline.js          事件流 → 时间线
  kinds/               事件语义解析与注册
  analyzers/           区间与日报分析
  report/              终端排版
  util/                时间、文本与分类工具
test/
  collector-client.test.js
  cli.test.js
```
