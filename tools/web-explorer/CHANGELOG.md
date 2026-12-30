# Changelog

本项目遵循语义化版本规范，对外 JSON 契约携带 `schemaVersion: 1`（字段只增不减）。

## [Unreleased]

### 新增
- 新增默认关闭的 `allowProxyFakeIp` / `--allow-proxy-fake-ip` 显式开关，仅在开启时放行域名经 DNS 解析到 `198.18.0.0/15`（兼容本机 TUN/Fake-IP 代理），URL 字面量 IP 与其他受禁网段仍硬拦截。

### 优化
- 优化 HTML 正文与 Markdown 抽取：保留 `<pre>` 代码块与嵌套列表缩进；支持单 `<pre>` 多 `<code>` 块与外层 `language-*` 识别；清理复制/切换按钮、语言角标、标题自链锚点与零宽字符；修复 `<dl>/<dt>/<dd>/<summary>` 块边界与 HTML5 省略闭合标签表格解析；补齐纯文本有序/嵌套列表及站点名 `og:title` 标题回退。

### 修复
- 修复 `renderListText` 行内标点前多余空格、`<pre>` 正文含反引号时围栏提前闭合、外层语言容器误删 `span.lang` 及 `renderBlockText` 表格重复/不可达分支。
- 修复 `readPage()` 命中重定向旧缓存时未按当前策略重验 `cached.finalUrl` 的边界问题；第 0 跳复用 `preInspected` 消除非缓存请求的重复 DNS 查询（重定向跳仍全量重验）。

## [0.1.0] - 2026-12-30

### 新增
- **安全与网络层**：实现 `UrlGuard`（协议白名单、禁 URL 凭据、域名黑白名单、IPv4/IPv6/映射地址/变形 IPv4/zone ID/NAT64/6to4 SSRF 拦截与 DNS 全量 IP 复核）、`DomainRateLimiter`（按主机名原子预约限速）与 `SafeHttpClient`（强制 `GET` + `redirect: "manual"` 每跳重验、总超时预算、`Content-Type` 过滤、流式字节上限截断与 charset 解码）。
- **门禁识别与内容抽取**：实现 `detectAccessGate` / `assertNotBlockedByGate`（识别 Cloudflare/Turnstile、CAPTCHA、登录墙、付费墙与 429 频控，含长文防误报机制）；集成 `linkedom` + `@mozilla/readability` 实现 `extractHtmlPage`、`extractPlainTextPage`、`extractLinksFromHtml` 与 `parseFeedXml`（RSS 2.0 / RSS 1.0 / Atom 1.0）。
- **原子磁盘缓存**：实现 `FileCache`（显式绝对路径、SHA-256 单层键名、临时文件 + `rename` 原子写入、TTL 过期与损坏文件自动清理）。
- **搜索适配器**：实现 `SearxngSearchProvider`、`BraveSearchProvider` 与 `TavilySearchProvider`，均要求显式传入配置，禁止读取环境变量并对 `apiKey` 全程脱敏。
- **双入口与主类**：提供零副作用库入口 `src/index.ts`（`exports["."]`）、主类 `WebExplorer` 与独立 CLI 入口 `src/main.ts`（`exports["./entry"]`，支持 `inspect` / `read` / `links` / `feed` / `search`）。
- **测试与文档**：补齐 8 组离线单元测试与任意 `cwd` 子进程 CLI 集成测试、中文 `README.md` 与 `MIT LICENSE`。
