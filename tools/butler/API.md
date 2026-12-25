# butler API 说明

本文描述 butler 的公共库接口。公开契约只有一个入口：`Butler` 类的构造函数；采集器路径在构造时校验，之后所有 API 都通过实例方法调用。CLI 只是人工查看数据用的薄壳，不属于稳定性契约。

## 1. 公共导出

[`src/lib.js`](src/lib.js) 只导出 `Butler` 类：

| 实例方法 | 作用 |
| --- | --- |
| `queryEvents` | 从 BehaviorCollector 查询 `[from, to)` 的事件流 |
| `collectorStats` | 读取采集器的全局统计，用于 kind 诊断 |
| `buildTimeline` | 把事件流整理成前台段、空闲、点击、导航和空档 |
| `analyzeRange` | 分析任意区间的应用时长、切换、搜索和空档 |
| `analyzeDaily` | 在区间分析之上生成日报所需的分类、站点和专注数据 |
| `formatRange` | 把区间分析结果渲染成终端文本 |
| `formatDaily` | 把日报分析结果渲染成终端文本 |

`src/db.js` 只是内部兼容转发，不属于公共入口；`resolveCollectorCommand`、`denoiseSegments` 等实现细节没有从 `src/lib.js` 导出。

## 2. 导入与构造

Node.js 24+，ESM：

```js
import { Butler } from 'butler';

const butler = new Butler({
  collector: 'D:/tools/BehaviorCollector.dll', // 必须是绝对路径
  dataDir: 'D:/data/behavior-collector',       // 必须是绝对路径
});
```

构造函数选项：

| 选项 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `collector` | `string` | 是 | `BehaviorCollector.exe` 或 `.dll` 的绝对路径，文件必须存在 |
| `dataDir` | `string` | 是 | 采集器实例数据目录的绝对路径；只校验非空和绝对路径，不要求目录已存在 |

`dataDir` 的规则：

- 必须是绝对路径；相对路径、空值或非字符串抛 `code = 'BUTLER_CONFIG'`。
- 会原样作为 `--data-dir` 传给采集器的 `query`/`stats`；butler 不打开该目录、不读 `events.db`。
- 不读取环境变量、程序级配置或 cwd 来补 dataDir。

`collector` 的解析规则：

- 只接受绝对路径，且必须是已存在的文件。
- `.dll` 使用 `dotnet <dll>` 启动。
- `.exe` 如果同目录存在同名 `.dll`，也优先使用 `dotnet <dll>`；这是 Windows WinExe 重定向 stdout 的兼容处理，否则直接启动 exe。
- 不读取 `BUTLER_COLLECTOR` 等环境变量，不按当前目录、安装目录或兄弟仓库自动发现。
- 缺少 `collector`、使用相对路径、文件不存在或路径不是文件时，构造函数抛出 `code = 'BUTLER_CONFIG'` 的错误。

构造只做路径校验，不启动采集器。一个实例绑定一个采集器路径，可以复用；实例只保存已解析命令，不保存查询、分析缓存或跨调用状态。

`package.json` 同时提供 `butler` 和 `butler/lib` 两个入口，二者指向同一份 [`src/lib.js`](src/lib.js) 和 [`src/lib.d.ts`](src/lib.d.ts)。在仓库内调试时也可以直接相对导入：

```js
import { Butler } from './src/lib.js';
```

TypeScript 类型以 [`src/lib.d.ts`](src/lib.d.ts) 为准。

## 3. 快速开始与调用示例

以下示例都假设 `collector` 是 BehaviorCollector 的绝对路径；`.dll` 需要本机可执行 `dotnet`，`.exe` 在存在同名 `.dll` 时也会走 `dotnet`。

这些片段是连续的：3.1 定义 `butler`、`from`、`to`，3.2 和 3.5 复用；3.3 重新定义日报的时间范围；3.6 的时间变量按实际区间替换。

### 3.1 最小流程：事件 → 时间线 → 区间文本

```js
import { Butler } from 'butler';

const butler = new Butler({
  collector: 'D:/tools/BehaviorCollector.dll',
  dataDir: 'D:/data/behavior-collector',
});

const to = Date.now();
const from = to - 60 * 60 * 1000;

const events = await butler.queryEvents(from, to);
const timeline = butler.buildTimeline(events, { from, to });
const result = butler.analyzeRange(timeline);

console.log(butler.formatRange(result));
```

所有时间都是 Unix 毫秒。查询区间是半开区间 **`[from, to)`**。

### 3.2 按应用过滤，并展开短段

```js
const events = await butler.queryEvents(from, to, { app: 'Code' });
const timeline = butler.buildTimeline(events, { from, to });
const result = butler.analyzeRange(timeline, { appFilter: 'Code' });

console.log(butler.formatRange(result, { appFilter: 'Code', showAll: true }));
```

`analyzeRange` 的 `appFilter` 只过滤 `segments`、`appList`、`switches`，总量字段仍基于完整时间线；`formatRange` 的 `appFilter` 只影响标题行，不会再次过滤结果。

### 3.3 生成日报文本

```js
const DAY = 24 * 60 * 60 * 1000;
const start = new Date(2026, 10, 26).getTime(); // 本地时间 2026-11-26 00:00
const end = start + DAY;

const events = await butler.queryEvents(start, Math.min(Date.now(), end));
const timeline = butler.buildTimeline(events, { from: start, to: Math.min(Date.now(), end) });
const daily = butler.analyzeDaily(timeline);

console.log(butler.formatDaily(daily, { dateMs: start }));
```

`dateMs` 只影响日报的日期标题；时间范围仍由 `queryEvents` 和 `buildTimeline` 的区间决定。

### 3.4 读取采集器统计与 kind 分布

```js
const stats = await butler.collectorStats();

console.log(`事件总数: ${stats.total}`);
for (const { kind, count } of stats.kinds) {
  console.log(`${kind}: ${count}`);
}
```

`stats` 是采集器 `stats --format json` 的稳定字段子集；butler 不自行统计数据库。

### 3.5 只查询部分 kind

```js
const events = await butler.queryEvents(from, to, { kinds: ['click', 'wheel'] });
```

`kinds` 只传非空字符串；非空数组会作为过滤条件传给采集器。butler 不做 kind 白名单校验，未知 kind 会在时间线阶段被跳过。

### 3.6 复用同一个实例

```js
const morning = await butler.queryEvents(startOfMorning, endOfMorning);
const evening = await butler.queryEvents(startOfEvening, endOfEvening);

const morningTimeline = butler.buildTimeline(morning, {
  from: startOfMorning,
  to: endOfMorning,
});
const eveningTimeline = butler.buildTimeline(evening, {
  from: startOfEvening,
  to: endOfEvening,
});
```

实例只绑定采集器路径；每次查询、分析都应显式传入本次的时间范围和输入数据。

## 4. 实例方法参考

以下方法都定义在 `Butler` 实例上；示例中的 `butler` 是已经构造好的实例。

### 4.1 `butler.queryEvents(from, to, options?)`

```ts
queryEvents(from: number, to: number, options?: QueryOptions): Promise<ButlerEvent[]>;
```

查询采集器的统一事件流。butler 只调用采集器的 `query` 命令，不接触数据库。

#### 参数

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `from` | `number` | 是 | 起始时间，Unix 毫秒，安全整数 |
| `to` | `number` | 是 | 结束时间，Unix 毫秒，安全整数；必须 `to > from` |
| `options.kinds` | `string[] \| null` | 否 | 只查询这些 kind；只传递非空字符串，可重复 |
| `options.app` | `string \| null` | 否 | 精确匹配应用名；空字符串忽略 |

`QueryOptions`：

```ts
interface QueryOptions {
  kinds?: string[] | null;
  app?: string | null;
}
```

采集器路径不在方法参数里，由构造函数提供；见第 2 节。

#### 返回

`ButlerEvent[]`，事件按采集器输出顺序返回；butler 不排序、不去重。采集器契约要求按 `ts` 升序输出。

```ts
interface ButlerEvent {
  ts: number;
  kind: string;
  source: string | null;
  pid: number | null;
  hwnd: number | null;
  app: string | null;
  title: string | null;
  url: string | null;
  session: number | null;
  data: Record<string, unknown>;
}
```

归一化规则：

- `ts` 转为 `number`；`kind` 必须是非空字符串，否则报错。
- 缺失的 `source`、`pid`、`hwnd`、`app`、`title`、`url`、`session` 统一为 `null`。
- `data` 必须是普通对象；缺失、`null`、数组或其他类型统一为 `{}`。
- 每行 JSONL 必须是一个对象；空行跳过，非法行会带行号报错。

#### 运行限制与错误

- 内部使用异步 `execFile`，不阻塞宿主事件循环；超时 30 秒，stdout 上限 128 MB。
- 采集器非零退出、无法启动、stdout 不是合法 JSONL 或事件缺少 `ts` / `kind` 时返回 rejected Promise（普通 `Error`）。
- 查询区间不合法时返回 rejected Promise，错误信息包含“查询区间必须是安全整数，且 to > from”。

### 4.2 `butler.collectorStats()`

```ts
collectorStats(): Promise<CollectorStats>;
```

调用采集器的 `stats --format json`，用于 `kinds` 诊断和了解数据范围。butler 不自行统计数据库。

#### 参数

无参数；采集器路径来自构造函数。

#### 返回

```ts
interface CollectorStats {
  total: number;
  minTs: number | null;
  maxTs: number | null;
  kinds: { kind: string; count: number }[];
}
```

- `total` 必须是有限非负数。
- `minTs` / `maxTs` 必须是 `null` 或有限数；空库通常为 `null`。
- `kinds` 必须是数组，每项包含字符串 `kind` 和有限数 `count`。
- 采集器返回的额外字段会原样保留；上表是稳定字段。
- 超时 30 秒，stdout 上限 16 MB。

采集器失败、JSON 非法或字段类型不符时返回 rejected Promise（普通 `Error`）。

### 4.3 `butler.buildTimeline(events, range)`

```ts
buildTimeline(
  events: ButlerEvent[],
  range: { from: number; to: number },
): Timeline;
```

把事件流整理成分析用的时间线。该方法是纯函数，不读写文件，也不修改 `events` 内的对象。

#### 前置条件

- `events` 应已按 `ts` 升序排列；`buildTimeline` 不会排序。
- `range.from` / `range.to` 应是合法毫秒时间，且 `to >= from`；方法不做参数校验。
- 未知 kind 会被跳过，不会报错；只有 `src/kinds/` 注册表认识的事件才参与时间线。

#### 返回

```ts
interface Timeline {
  schemaVersion: number; // 当前为 1
  from: number;
  to: number;
  events: ButlerEvent[];
  segments: Segment[];
  idles: IdleSpan[];
  clicks: Click[];
  wheels: Wheel[];
  navs: Nav[];
  lifecycles: Lifecycle[];
  gaps: Gap[];
}
```

| 字段 | 说明 |
| --- | --- |
| `events` | 输入事件数组的引用；调用方不要依赖它被复制 |
| `segments` | 前台占用段；已做段级去抖 |
| `idles` | 空闲区间；未闭合的空闲会在 `to` 收口 |
| `clicks` | 点击事件，`{ ts, app }` |
| `wheels` | 滚轮事件，`{ ts, direction }` |
| `navs` | 浏览器导航/激活事件，含 `phase`、`url`、`title`、`host` |
| `lifecycles` | 应用或采集器生命周期，含 `phase`、`app` |
| `gaps` | 超过 10 分钟没有事件的数据空档，含区间首尾 |

时间线规则摘要：

- 同一应用、同一标题、同一 URL 的连续前台事件合并为一段。
- 段结束不会晚于“段内最后一次确认 + 10 分钟”，避免把采集器停摆的时间算成活跃。
- 段级去抖：相邻 2 秒内、同应用同标题的段合并；短于 3 秒的段在连续时吸收进前一段；不跨空档合并。
- 浏览器导航会更新或切分浏览器前台段；`collector-start` / `collector-stop` 会强制断开前后段。
- 事件空档超过 10 分钟才记录；无事件时整个区间超过 10 分钟会记为一个空档。

### 4.4 `butler.analyzeRange(timeline, options?)`

```ts
analyzeRange(
  timeline: Timeline,
  options?: { appFilter?: string | null },
): RangeAnalysis;
```

把时间线整理成“这段时间干了什么”。纯函数，不读写文件。

#### 参数

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `timeline` | `Timeline` | 是 | `buildTimeline` 的结果 |
| `options.appFilter` | `string \| null` | 否 | 按原始 `app` 做大小写不敏感的子串过滤 |

`appFilter` 只影响以下字段：`segments`、`appList`、`switches`。`activeMs`、`idleMs`、`unrecordedMs`、`clickCount`、`searches`、`gaps` 仍然基于完整时间线计算；如果需要对应用过滤后的总量重新汇总，请从过滤后的 `segments` 自行计算。

#### 返回

```ts
interface RangeAnalysis {
  schemaVersion: number; // 当前为 1
  from: number;
  to: number;
  spanMs: number;
  activeMs: number;
  idleMs: number;
  unrecordedMs: number;
  appList: AppBucket[];
  switches: number;
  clickCount: number;
  searches: SearchHit[];
  gaps: Gap[];
  segments: Segment[];
  navs: Nav[];
}
```

| 字段 | 说明 |
| --- | --- |
| `spanMs` | `max(0, to - from)` |
| `activeMs` | 所有前台段时长之和，不含空档与空闲 |
| `idleMs` | 所有空闲区间时长之和 |
| `unrecordedMs` | `max(0, spanMs - activeMs - idleMs)` |
| `appList` | 按显示名聚合的应用时长，按 `ms` 降序 |
| `switches` | 相邻段的 `app` 变化次数；受 `appFilter` 影响 |
| `clickCount` | 点击总数 |
| `searches` | 从导航 URL 识别的搜索，按 `engine + query` 去重 |
| `gaps` | 直接沿用时间线的空档 |
| `segments` | 分析用的前台段；受 `appFilter` 影响 |
| `navs` | 原始导航事件 |

`AppBucket`：

```ts
interface AppBucket {
  name: string;        // 友好显示名
  apps: string[];      // 归入该显示名的原始 app
  category: string;    // 用途分类
  ms: number;          // 总时长
}
```

`SearchHit` 为 `{ ts, engine, query }`；`Gap` 为 `{ from, to, ms }`。

### 4.5 `butler.analyzeDaily(timeline)`

```ts
analyzeDaily(timeline: Timeline): DailyAnalysis;
```

在 `analyzeRange(timeline)` 的结果上增加日报字段；不传 `appFilter`，统计整段时间线。

#### 返回

`DailyAnalysis` 继承 `RangeAnalysis`，并增加：

```ts
interface DailyAnalysis extends RangeAnalysis {
  categories: { category: string; ms: number }[];
  sites: SiteBucket[];
  focus: {
    longestMs: number;
    longestApp: string | null;
    avgSegmentMs: number;
    hourlySwitches: HourlySwitch[];
  };
  firstActivity: number | null;
  lastActivity: number | null;
}
```

| 字段 | 说明 |
| --- | --- |
| `categories` | 按用途分类聚合的时长，降序 |
| `sites` | 导航站点分布；连续相同 URL 只计一次 |
| `focus.longestMs` | 同一应用连续占用的最长时长；标题变化不打断，超过 2 秒的断档才断开 |
| `focus.longestApp` | 最长连续段对应的友好应用名 |
| `focus.avgSegmentMs` | 前台段平均时长，四舍五入到毫秒 |
| `focus.hourlySwitches` | 按本地小时统计的切换次数，小时升序 |
| `firstActivity` | 第一个前台段的开始时间；没有段时为 `null` |
| `lastActivity` | 最后一个前台段的结束时间；没有段时为 `null` |

`SiteBucket` 为 `{ host, count, category }`；`HourlySwitch` 为 `{ hour, count }`。

### 4.6 `butler.formatRange(result, options?)`

```ts
formatRange(
  result: RangeAnalysis,
  options?: { appFilter?: string | null; showAll?: boolean },
): string;
```

把区间分析结果渲染成终端文本。纯函数，返回字符串，不写文件。

- 默认隐藏短于 30 秒的段；`showAll: true` 时展开。
- 相邻同应用段在显示时合并，避免标题变化刷满时间线。
- 应用时长最多显示 15 个，搜索最多 20 条，空档最多显示最后 10 个。
- `appFilter` 只用于在标题行追加“过滤 xxx”；它不会再次过滤 `result`。
- 时间按本机本地时区格式化。

### 4.7 `butler.formatDaily(result, options?)`

```ts
formatDaily(
  result: DailyAnalysis,
  options?: { dateMs?: number },
): string;
```

把日报分析结果渲染成终端文本。纯函数，返回字符串，不写文件。

- 日期标签优先使用 `dateMs`，否则使用 `result.from`。
- 应用最多显示 12 个；站点最多 12 个；搜索最多 20 条；空档最多显示最后 8 个。
- 用途分类显示全部有数据的分类。
- 时间按本机本地时区格式化。

## 5. 公共类型

完整声明见 [`src/lib.d.ts`](src/lib.d.ts)。除前文的 `ButlerEvent`、`CollectorStats`、`Timeline`、`RangeAnalysis`、`DailyAnalysis` 外，常用类型如下：

```ts
interface ButlerOptions {
  collector: string;
  dataDir: string;
}

interface QueryOptions {
  kinds?: string[] | null;
  app?: string | null;
}

interface Segment {
  from: number;
  to: number;
  app: string | null;
  title: string | null;
  url: string | null;
  fullscreen: boolean;
  lastConfirm: number;
}

interface IdleSpan {
  from: number;
  to: number;
  idleMs: number;
  thresholdS: number;
}

interface Nav {
  ts: number;
  phase: string;
  url: string;
  title: string;
  host: string;
}

interface Gap {
  from: number;
  to: number;
  ms: number;
}
```

## 6. 数据契约

- 所有时间都是 Unix 毫秒；区间是半开区间 `[from, to)`。
- 事件来源是 BehaviorCollector 的 `query` / `stats`，butler 不依赖采集器的表名、自增 id 或存储路径。
- `timeline`、`range`、`daily` 结果带 `schemaVersion`；当前为 `1`。字段只增不减，不重命名、不改变语义。
- 未知 kind 会被时间线跳过，不会让分析失败。
- `queryEvents` 返回的事件字段是采集器稳定契约的子集；缺失字段归一化为 `null`，`data` 统一为对象。
- 文本渲染使用本机本地时区；API 中的时间值本身不带时区。
- 类实例只保存构造时解析出的采集器命令和数据目录；查询和分析不共享缓存，也不保留跨调用状态。`queryEvents`/`collectorStats` 每次调用都把 `--data-dir` 传给采集器。

## 7. 错误处理

butler 没有自定义错误类。构造配置错误会带 `code = 'BUTLER_CONFIG'`，其余错误是普通 `Error`，错误信息用于诊断，不保证文案稳定。

| 场景 | 错误形态 |
| --- | --- |
| 构造函数缺少 `collector` 或 `dataDir` | `code = 'BUTLER_CONFIG'` |
| `collector` 相对路径、文件不存在、路径不是文件；`dataDir` 不是绝对路径 | `code = 'BUTLER_CONFIG'` |
| `from` / `to` 不是安全整数或 `to <= from` | 普通 `Error` |
| 采集器无法启动、非零退出 | 普通 `Error`，含采集器退出码或 stderr |
| JSONL 行非法、事件缺少 `ts` / `kind` | 普通 `Error`，含行号 |
| stats JSON 非法或字段类型不符 | 普通 `Error` |

调用方可以这样区分配置错误：

```js
try {
  const butler = new Butler({ collector, dataDir });
  const events = await butler.queryEvents(from, to);
} catch (error) {
  if (error.code === 'BUTLER_CONFIG') {
    // 采集器路径问题，提示调用方修正配置（构造函数同步抛出）
  } else {
    // 采集器运行失败、协议错误等
  }
}
```

## 8. CLI（人工使用，不属于库契约）

命令行入口 [`src/index.js`](src/index.js) 只是 `Butler` 类的薄壳，供人工查看数据；外部程序集成应以库接口为准。

```text
node src/index.js kinds  --collector <绝对路径> --data-dir <绝对路径>
node src/index.js range  --collector <绝对路径> --data-dir <绝对路径> [--from 22:30] [--to 23:30] [--date 2026-11-26] [--app chrome] [--all] [--json] [--save <目录>]
node src/index.js daily  --collector <绝对路径> --data-dir <绝对路径> [--date 2026-11-26] [--json] [--save <目录>]
```

- `--collector`、`--data-dir` 均必填，不接受环境变量或自动发现。
- `--json` 只把 JSON 写到 stdout，诊断走 stderr。
- `--save <dir>` 必须显式给目录，写出 `<dir>/<name>.txt` 和 `<dir>/<name>.json`。
- 退出码：`0` 成功；`2` 参数错误（含缺少 `--data-dir`）；`3` 采集器/数据目录配置错误；`4` 运行期错误。

## 9. 当前限制

- `.dll` 依赖本机 `dotnet`；`.exe` 在存在同名 `.dll` 时会改走 `dotnet`。
- 查询和统计都是同步调用，单次超时 30 秒；超大区间可能受采集器自身性能限制。
- 时间线把超过 10 分钟的空白视为数据空档；短于 3 秒的段会被去抖吸收。
- 标题可能包含文档名、聊天对象等敏感信息；butler 不脱敏。
- 只有本机数据，不支持跨设备分析。
