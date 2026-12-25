# 启动后三个问题修复规格

> **[已归档 / 已实施]**：本规格涉及的值班台品牌蓝、QQ 扫码并发阻塞修复、butler/collector 工具路径解析均已落地；最新规范请以 [AGENTS.md](../../../AGENTS.md) 与 [README.md](../../../README.md) 为准。

- 日期：2026-12-02
- 状态：已归档（原：待批准）
- 范围：`web-console/web`、`qq-channel`、`app`

## 1. 值班台配色改为 DeepSeek 品牌蓝

### 现状

- 语义 token 全部集中在 `web-console/web/src/index.css`，组件通过 `desk-teal` 等类名引用。
- 当前 token 是「冷灰纸面 + 墨绿状态色」，与 DeepSeek 蓝不符。
- 组件里另有约 60 处硬编码绿灰十六进制（`#8b9792`、`#9aa5a0`、`#e7ede9` 等），只改 token 仍会残留绿色调。

### 目标配色

DeepSeek 品牌主色 `#4D6BFE`，浅蓝 `#EEF2FF` / `#DCE4FF`，深蓝文字 `#3B55D9`。

`index.css` token 调整为：

| token | 新值 |
| --- | --- |
| `--background` | `#F6F8FC` |
| `--foreground` / `--card-foreground` | `#1A1D26` |
| `--card` / `--popover` | `#FFFFFF` |
| `--primary` | `#4D6BFE` |
| `--primary-foreground` | `#FFFFFF` |
| `--secondary` | `#F4F7FF` |
| `--muted` | `#F1F4FA` |
| `--muted-foreground` | `#6B7280` |
| `--accent` | `#EEF2FF` |
| `--accent-foreground` | `#3B55D9` |
| `--destructive` | `#D14343` |
| `--destructive-foreground` | `#FFFFFF` |
| `--border` | `#E4E9F2` |
| `--input` | `#CBD3E1` |
| `--ring` | `#4D6BFE` |
| `--desk-surface-2` | `#F8FAFF` |
| `--desk-surface-3` | `#FBFCFE` |
| `--desk-ink-2` | `#4B5563` |
| `--desk-line-2` | `#CBD3E1` |
| `--desk-teal-soft` | `#EEF2FF` |
| `--whale-body` | `#4D6BFE` |
| `--whale-tail` / `--whale-fin` | `#3B55D9` |
| `--whale-belly` | `#DCE4FF` |
| `--whale-blush` | `#8FA3FF` |
| `--whale-smile` | `#EEF2FF` |

`kn-pulse` 的阴影颜色从 `rgb(12 107 93 / 8%)` 改为 `rgb(77 107 254 / 8%)`。

组件硬编码颜色按以下映射统一替换（`app.tsx` 与 `components/*.tsx`）：

| 旧值 | 新值 |
| --- | --- |
| `#8b9792` | `#6b7280` |
| `#9aa5a0` | `#8a94a6` |
| `#7b8782` | `#667085` |
| `#e7ede9` | `#e4e9f2` |
| `#edf1ef` | `#eef1f8` |
| `#f7faf8` | `#f5f8ff` |
| `#f8faf9` | `#f7f9fe` |
| `#e8eeeb` | `#e9edf7` |
| `#e8eef7` | `#e7ecff` |
| `#4d6380` | `#3b55d9` |
| `#eef2f0` | `#eef2fa` |
| `#f4faf8` | `#ffffff` |
| `#fdf8ee`（琥珀提示条） | 保留 |
| `#d9b7b1`（空档斜纹） | 保留 |

说明：`desk-teal` / `--desk-teal-soft` 等类名与变量名保持不变，避免跨组件大改；只把颜色值换成品牌蓝，并更新 `index.css` 顶部注释为「DeepSeek 品牌蓝」。

### 涉及文件

- `web-console/web/src/index.css`
- `web-console/web/src/app.tsx`
- `web-console/web/src/components/activity.tsx`
- `web-console/web/src/components/collector-view.tsx`
- `web-console/web/src/components/chat-drawer.tsx`
- `web-console/web/src/components/memory-view.tsx`
- `web-console/web/src/components/overview-view.tsx`
- 以及 grep 发现的其他带上述旧色值的组件文件

## 2. 设置中心 QQ 二维码一直无结果

### 已确认根因（实测）

1. 直接运行 `qq-channel/src/main.js serve` 并发送 `{"id":"1","method":"bind"}`，500ms 内即收到 `{"event":"qr","url":...}`，工具本身正常。
2. 运行中的 Runtime 在二维码等待期间，`GET /status` 实测耗时 **30.07 秒**，返回
   `qq.lastError = "QQ 工具请求超时：status"`。
3. `qq-channel/src/server.js` 的 stdio 主循环 `await handler(...)` **串行**处理请求；`bind` 会一直挂到扫码成功/过期刷新，期间 `status` 请求排在后面无法应答。
4. Kotana 的 `/status` 会调用 `qq.describe()`，该请求默认 30 秒超时；启动器 `ControlClient` 超时只有 3 秒，且 `require_client()` 会先请求 `/status`。因此设置中心的 `/qq/bind`、`/qq/status` 全部因 3 秒超时失败。
5. 值班台轮询的 `.catch(() => {})` 吞掉了失败，界面永远停在「等待二维码」。

### 修复方案

`qq-channel/src/server.js`：

- 主循环改为并发派发：读到一条请求后不阻塞等待，统一用 `void handleRequest(message)`；
  每个请求独立 `try/catch`，仍用 `id` 对应应答，响应顺序允许乱序。
- `shutdown` 请求应答后关闭 reader；不能因为并发派发漏掉退出。
- 新增 `cancelBind` 方法：调用 `bindAbort?.()`，返回 `{ cancelled: bindPending !== null }`。
- `runServer` 增加测试注入项 `bindConnect = startQrConnect`，`doBind` 使用它，便于验证「慢 bind 不阻塞 status」。

`app/src/adapters/channels/qq-channel-process.ts`：

- `describe()` 的 `status` 请求超时从默认 30 秒降为 2 秒，保证 `/status` 不超过启动器的 3 秒预算。
- `bind()` 超时（10 分钟）时，best-effort 发送 `cancelBind`，避免工具端留下永远挂起的绑定、导致后续绑定被「已有扫码绑定正在进行」拒绝。

`qq-channel/test/server.test.js`：

- 新增并发测试：注入永不 resolve 的 `bindConnect`，先发 `bind`，再发 `status`，断言 `status` 在短时间内返回。
- 如有需要，补充 `cancelBind` 会调用 abort 的测试。

不修改值班台轮询逻辑：修复后轮询能正常拿到 `qr` / `connected` / `failed`。

## 3. 今日采集：butler/collector 工具路径错误

### 现状与根因

- `create-runtime.ts` 把 `config.dataDir` 传给 `ButlerInsight` / `CollectorProcess`，适配器默认拼 `<dataDir>/tools/butler/lib.js`，于是开发环境变成
  `D:\code-tasks\kotana-runtime\.kotana-dev\tools\butler\lib.js`。
- `.kotana-dev` 只是运行数据目录，不是工具安装目录。
- 开发环境真实位置：
  - butler：`<repo>/butler/src/lib.js`
  - 采集器：优先 `<repo>/behavior-collector/artifacts-review/bin/BehaviorCollector.App/debug/BehaviorCollector.exe`，再查 `src/BehaviorCollector.App/bin/{Release,Debug}/net*-windows/BehaviorCollector.exe`
  - 采集器实例数据：`<repo>/behavior-collector/data-v2`
- 启动器启动 Runtime 时会注入 `KOTANA_INSTALL_DIR=<安装根/仓库根>`，但 `RuntimeConfig` 当前丢弃了它。

### 修复方案

`app/src/runtime/config.ts`：

- `RuntimeConfig` 增加 `installDir: string`。
- `loadRuntimeConfig()` 解析安装根：显式 `options.installDir` > `KOTANA_INSTALL_DIR` > `cwd`，并转成绝对路径。
- `dataDir` 的解析逻辑保持不变。

新增 `app/src/runtime/tool-paths.ts`：

- 导出 `resolveToolPaths(config): { butlerLib, collectorExe, collectorDataDir }`。
- 显式环境变量优先级最高：`KOTANA_BUTLER_LIB`、`KOTANA_COLLECTOR_EXE`、`KOTANA_COLLECTOR_DATA_DIR`。
- 开发环境（`environment === "development"`）：
  - 从 `installDir` 开始，若找不到 `butler/src/lib.js` 再看其父目录（兼容从 `app/` 启动）。
  - butler：`<root>/butler/src/lib.js`。
  - 采集器：优先 `artifacts-review/bin/BehaviorCollector.App/{debug,release}/BehaviorCollector.exe`（README 记录的开发入口，实测 query 正常），再在 `src/BehaviorCollector.App/bin/` 下按 Release、Debug 顺序查找 `net*-windows/BehaviorCollector.exe`；找不到时回退 `<root>/tools/collector/BehaviorCollector.exe`，交给现有「未找到采集器」错误报告。
  - 采集器数据：`<root>/behavior-collector/data-v2`。
- 正式环境：
  - 工具根 `<installDir>/tools`，butler `<tools>/butler/lib.js`，采集器 `<tools>/collector/BehaviorCollector.exe`，数据 `<tools>/collector/data-v2`。

`app/src/runtime/create-runtime.ts`：

- 调用 `resolveToolPaths(config)`，把三个路径显式传给 `ButlerInsight` 和 `CollectorProcess`。
- 删除本地 `resolveCollectorDataDir()` 与「`<dataDir>/tools/…`」注释。

适配器去掉从数据目录猜工具的逻辑：

- `ButlerInsightOptions` 删除 `dataDir`，只保留显式 `libPath` / `collectorPath` / `collectorDataDir` + 环境变量；缺失时抛出现有可读错误。
- `CollectorProcessOptions` 删除 `dataDir`，只保留 `exePath` + 环境变量；缺失时报错。

测试与文档：

- 更新 `app/tests/adapters/insight/butler-insight.test.ts`：删除「只给 dataDir 时按 `<dataDir>/tools`」用例，改为显式路径用例。
- 检查并更新 `app/tests/adapters/activity/collector-process.test.ts` 中依赖 `dataDir` 的默认解析。
- 新增 `app/tests/runtime/tool-paths.test.ts`：
  - 开发环境解析到 `butler/src/lib.js` 与 `behavior-collector/.../BehaviorCollector.exe`、`data-v2`；
  - 正式环境解析到 `<installDir>/tools/...`；
  - 环境变量覆盖优先。
- 更新 `README.md`「工具集成」段落：路径按显式配置、开发环境兄弟目录或正式环境 `<installDir>/tools/…` 解析，不再从 `<dataDir>/tools` 猜测。
- 更新 `app/.env.example` 中 butler/collector 示例为真实开发路径。

## 非目标

- 不重命名 `desk-teal` 等历史类名，不做 UI 结构调整。
- 不新增依赖，不改 launcher 控制接口协议。
- 不把 butler / behavior-collector 打进便携包（现有限制保持不变）。

## 验证

```bash
pnpm typecheck
pnpm test
pnpm --dir qq-channel test
pnpm web:build
```

手工验证：

1. 重启 Kotana 后打开设置中心，点击 QQ 绑定：二维码应出现；绑定等待期间 `GET /status` 应小于 3 秒。
2. 关闭并重新打开设置中心，QQ 状态仍可读取；开始绑定后短时间内连续轮询不超时。
3. 打开「今日采集」：不再出现 `.kotana-dev\tools\butler\lib.js`，能加载 `<repo>/butler/src/lib.js` 并读取采集器数据。
4. 值班台首屏为 DeepSeek 蓝色系，无残留明显墨绿色块。

## 需要确认

请确认以上方案后再开始修改代码。
