# web-explorer

面向数字个体（如 Kotana）与任意 AI 宿主的**安全、只读、结构化互联网检索与网页阅读工具**。

- 纯 HTTP + `@mozilla/readability` + `linkedom` 正文抽取，无 Chromium / Playwright / Puppeteer 依赖；
- 零构建运行：依赖 Node.js `>= 22.18` 原生类型剥离直接执行 `.ts`；
- 遵守 `TOOLS_API.md` 双入口契约：零副作用库入口 `exports["."]` 与独立 CLI 入口 `exports["./entry"]` 共享同一套 `WebExplorer` 实现；
- **明确不做**：不做浏览器写操作（登录、填表、点击、发帖）；绝不尝试绕过 CAPTCHA、Cloudflare Turnstile、登录墙、付费墙或反爬门禁（命中诚实返回 `BLOCKED_BY_GATE` / `RATE_LIMITED`）；不隐式读取环境变量、当前目录或用户主目录。

## 安装与环境要求

- Node.js `>= 22.18`（ESM，原生类型剥离）
- 包管理器：`pnpm`
- 运行时依赖：`@mozilla/readability`、`linkedom`
- 开发依赖：`typescript`、`@types/node`（仅用于 `tsc --noEmit` 严格类型检查）

## 双入口架构

| 入口 | 路径 | 说明 |
| --- | --- | --- |
| `exports["."]` | `./src/index.ts` | **零副作用库入口**，仅导出类（`WebExplorer`、`WebExplorerError`、`SearxngSearchProvider`、`BraveSearchProvider`、`TavilySearchProvider`）、常量（`SCHEMA_VERSION`、`WEB_EXPLORER_ERROR_CODES`）与公共类型。导入时不读 `process.argv`、不读环境变量、不碰磁盘、不发请求。 |
| `exports["./entry"]` | `./src/main.ts` | **独立 CLI 入口**，调用同一 `WebExplorer` 实现；成功时 `stdout` 只输出单个 JSON 对象（退出码 `0`）；失败时 `stderr` 只输出单个结构化错误 JSON（参数/URL 错误退出码 `2`，其余错误退出码 `1`）。 |

## 库 API 示例

```ts
import {
  BraveSearchProvider,
  SearxngSearchProvider,
  WebExplorer,
  WebExplorerError,
} from "web-explorer";

const explorer = new WebExplorer({
  // 可选磁盘缓存：必须为绝对路径；不传则纯内存无落盘
  cacheDir: "D:/data/web-cache",
  cacheTtlMs: 10 * 60 * 1000,
  timeoutMs: 15_000,
  maxBytes: 2 * 1024 * 1024,
  maxRedirects: 5,
  maxTextChars: 16_000,
  minDomainIntervalMs: 1000,
  // 可选域名策略：blockedDomains 优先于 allowedDomains
  // allowedDomains: ["example.com"],
  // blockedDomains: ["private.example.com"],
  // 可选搜索源：不读环境变量，须显式传入 endpoint 或 apiKey
  searchProvider: new SearxngSearchProvider({
    endpoint: "http://127.0.0.1:8080",
  }),
});

// 1. 仅校验协议、域名策略与 SSRF/DNS，不下载正文
const info = await explorer.inspectUrl("https://example.com/article");

// 2. 阅读网页 / 纯文本 / Markdown / JSON
const page = await explorer.readPage("https://example.com/article", {
  maxChars: 12_000,
});

// 3. 提取规范化去重链接
const links = await explorer.extractLinks("https://example.com/article", {
  sameOriginOnly: true,
});

// 4. 解析 RSS 2.0 / RSS 1.0 / Atom 1.0 订阅源
const feed = await explorer.readFeed("https://example.com/feed.xml", {
  limit: 20,
});

// 5. 搜索（未配置 searchProvider 抛 SEARCH_NOT_CONFIGURED）
try {
  const result = await explorer.search("local first ai", { limit: 8 });
  console.log(result.items);
} catch (err) {
  if (err instanceof WebExplorerError) {
    console.error(err.code, err.message);
  }
}
```

### 构造选项（`WebExplorerOptions`）

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `cacheDir?` | 未启用 | 必须为非空绝对路径；构造期校验且不建目录，首次写入时创建。 |
| `cacheTtlMs?` | `600000` | 磁盘缓存有效期（毫秒）。 |
| `timeoutMs?` | `15000` | 单次请求总超时（含重定向与流式读取）。 |
| `maxBytes?` | `2097152` | 单次响应体最大字节数（2MB），超限立即取消流。 |
| `maxRedirects?` | `5` | 最大重定向跳数，每跳重验 SSRF/DNS。 |
| `maxTextChars?` | `16000` | 正文与 Markdown 最大保留字符数（保护 UTF-16 代理对）。 |
| `minDomainIntervalMs?` | `1000` | 同一主机名两次请求的最小间隔（毫秒）。 |
| `allowedDomains?` | 不限 | 域名白名单（精确或子域名匹配）。 |
| `blockedDomains?` | 无 | 域名黑名单（优先级高于白名单）。 |
| `allowProxyFakeIp?` | `false` | 显式允许**域名经 DNS 解析**到 `198.18.0.0/15`（常见本机 TUN/Fake-IP 代理地址池）；URL 字面量 IP 与其他受禁网段仍硬拦截。 |
| `userAgent?` | 内置默认 | 自定义 `User-Agent`。 |
| `searchProvider?` | 未配置 | 显式搜索适配器（`SearxngSearchProvider` / `BraveSearchProvider` / `TavilySearchProvider`）。 |
| `fetchImpl?` / `dnsLookup?` / `now?` / `sleep?` | 系统默认 | 测试/宿主可注入依赖，支撑 100% 离线确定性测试。 |

### 内建搜索适配器

- `new SearxngSearchProvider({ endpoint, timeoutMs?, maxBytes?, userAgent?, fetchImpl? })`：显式传入 SearXNG 地址（支持自托管 `http://127.0.0.1:8080`）。
- `new BraveSearchProvider({ apiKey, endpoint?, timeoutMs?, maxBytes?, userAgent?, fetchImpl? })`：经 `X-Subscription-Token` 请求头发送密钥。
- `new TavilySearchProvider({ apiKey, endpoint?, searchDepth?, timeoutMs?, maxBytes?, userAgent?, fetchImpl? })`：经 `POST` + `Authorization: Bearer` 发送密钥。

## CLI 用法

在任意工作目录下均可通过绝对路径调用：

```bash
# URL 安全检查（不下载正文）
node tools/web-explorer/src/main.ts inspect --url https://example.com/

# 本机开启 TUN Fake-IP 代理（域名解析到 198.18.0.0/15）时可显式启用兼容开关
node tools/web-explorer/src/main.ts inspect --url https://example.com/ --allow-proxy-fake-ip

# 阅读网页（可选绝对路径磁盘缓存）
node tools/web-explorer/src/main.ts read --url https://example.com/article --max-chars 12000 --cache-dir D:/tmp/web-cache

# 提取链接
node tools/web-explorer/src/main.ts links --url https://example.com/ --same-origin-only

# 解析订阅源
node tools/web-explorer/src/main.ts feed --url https://example.com/feed.xml --limit 20

# 搜索（searxng / brave / tavily）
node tools/web-explorer/src/main.ts search --query "kotana" --provider searxng --endpoint http://127.0.0.1:8080 --limit 8
node tools/web-explorer/src/main.ts search --query "kotana" --provider brave --api-key "<KEY>" --limit 8
node tools/web-explorer/src/main.ts search --query "kotana" --provider tavily --api-key "<KEY>" --search-depth basic --limit 8
```

全部成功响应均包含 `schemaVersion: 1`，字段只增不减；失败退出码：`2`（`INVALID_CONFIG` / `INVALID_URL`）、`1`（其他错误）。

## 稳定错误码（`WebExplorerError.code`）

| 错误码 | 含义 |
| --- | --- |
| `INVALID_CONFIG` | 配置或 CLI 参数非法（相对 `cacheDir`、非法数值、缺搜索源凭据等） |
| `INVALID_URL` | URL 语法错误、非 `http`/`https` 协议或携带内嵌凭据 |
| `SSRF_BLOCKED` | 命中回环/私网/链路本地/云元数据/映射 IPv6/本机域名或域名策略 |
| `TOO_MANY_REDIRECTS` | 重定向跳数超出 `maxRedirects` |
| `RESPONSE_TOO_LARGE` | `Content-Length` 或流式读取超出 `maxBytes` |
| `UNSUPPORTED_CONTENT_TYPE` | 响应不是可读文本/HTML/XML/JSON/Markdown |
| `BLOCKED_BY_GATE` | 检测到 Cloudflare/Turnstile/CAPTCHA/登录墙/付费墙（绝不绕过） |
| `RATE_LIMITED` | 目标站点或搜索源返回 HTTP 429 |
| `TIMEOUT` | 请求总超时或外部取消信号中断 |
| `NETWORK_ERROR` | DNS 失败、空记录或底层网络错误 |
| `HTTP_ERROR` | 其他 HTTP 错误或搜索接口返回 3xx 重定向 |
| `PARSE_ERROR` | RSS/Atom XML 或搜索 JSON 无法解析 |
| `SEARCH_NOT_CONFIGURED` | 未配置 `searchProvider` 即调用 `search()` |

## 安全边界与已知限制

- **SSRF 防护**：默认拦截 `0.0.0.0/8`、`10.0.0.0/8`、`100.64.0.0/10`、`127.0.0.0/8`、`169.254.0.0/16`、`172.16.0.0/12`、`192.168.0.0/16`、`198.18.0.0/15`、`224.0.0.0/4`、`240.0.0.0/4`、`::/128`、`::1/128`、`::ffff:*`、`fc00::/7`、`fe80::/10`、`fec0::/10`、`ff00::/8`、zone ID 及 NAT64/6to4 内嵌受禁 IP，并检查 DNS 返回的全部 IP 记录；`redirect: "manual"` 每跳重新校验。
- **TUN Fake-IP 代理兼容边界**：默认仍拦截 `198.18.0.0/15`；仅在显式开启 `allowProxyFakeIp` / `--allow-proxy-fake-ip` 时，才放行**域名经 DNS 解析**到 `198.18.0.0/15`（兼容 Clash/Mihomo/sing-box 等本机 Fake-IP 模式）。URL 字面量 IP（如 `http://198.18.0.1/`）、`localhost`/`.local`、IPv6 映射/NAT64/6to4 地址及所有其他受禁网段仍硬拦截。开启该开关后，若代理端未将内网域名加入 `fake-ip-filter`，`UrlGuard` 无法透视 Fake-IP 背后的真实目标 IP。
- **DNS Rebinding 与搜索端点边界**：由于底层使用标准 `fetch` 发起连接（未做 socket 级 IP 固定），极端情况下 `TTL=0` 的恶意域名存在校验与建连之间的 DNS Rebinding TOCTOU 窗口；此外，为兼容本地自托管 SearXNG，搜索 `endpoint` 不经过 `UrlGuard`，宿主接入时须保证 `endpoint` 仅来自可信配置，绝不由模型参数动态传入。
- **密钥卫生**：`apiKey` 严禁写入缓存目录、打印到 `stderr` 或出现在返回 JSON 中；搜索适配器拒绝 3xx 重定向以防凭据转发。
- **已知限制**：
  - 不执行客户端 JavaScript，依赖纯前端渲染（CSR）的 SPA 页面可能正文为空；
  - 无法访问需要登录、订阅付费或人机验证保护的内容；
  - 当前按工作区开发规范暂置于 `tools/web-explorer/`，保持零反向依赖，可随时独立拆仓。

## 验证命令

```powershell
# 严格类型检查
node tools/web-explorer/node_modules/typescript/bin/tsc -p tools/web-explorer/tsconfig.json --noEmit

# 全部离线单元与 CLI 集成测试
node --test tools/web-explorer/test/*.test.ts
```
