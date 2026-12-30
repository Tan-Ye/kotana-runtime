# 日常对话主动查资料（`web-explorer` 模块 4）

本模块将 `WebExplorerService` 的只读网页读取与联网检索能力安全接入日常对话链路，覆盖 `RuntimeService`、`LocalPromptAssembler`、`createRuntime()`、`handleMessage()` 与意图分类提示。

## 架构与数据流

```text
用户输入
  → handleMessage（CLI / QQ 绑定人 / Web）
      ├─ 顺手动作（如「打开 https://...」）→ host-actions
      ├─ 风险评估（阻断动作直接拦截）
      ├─ 本机软件只读扫描（含 https?:// 的输入不走软件扫描）
      ├─ 纯只读查资料意图（isDirectChatWebResearchIntent）→ 直接进入对话流，不误派活
      └─ 其余输入 → ModelMessageIntentClassifier（chat / task）
  → RuntimeService.prepareTurn()
      ├─ 一次性解析 relationship / isExternalContact
      ├─ 外部联系人硬隔离：跳过 webResearchObserver（0 次调用、0 次读本地私密记忆）
      ├─ 非外部联系人 → ChatWebResearchService.researchForTurn()
      │    ├─ planChatWebResearch()：URL 提取、拒联网、本机/个人查询排除、副作用任务排除、敏感词检查
      │    ├─ local_only 记忆重叠硬拦截（命中则 0 次外发且不回显私密正文）
      │    ├─ WebExplorerService.readPage() / search()（急停与预算水位门禁联动）
      │    └─ sanitizeUntrustedWebText()（剥离控制符/双向覆盖符、转义围栏标签、截断）
      ├─ RunLogger 记录精简事件（tool.completed / tool.failed，绝不写查询原文、URL 或正文）
      └─ LocalPromptAssembler.renderWebResearch()
           └─ <untrusted_web_content> ... </untrusted_web_content>（预算裁剪只裁内部正文，闭合标签永不断裂）
```

## 核心接口与契约

### 1. 领域层：`app/src/domain/chat-web-research.ts`

- 常量：
  - `MAX_CHAT_READ_URLS = 2`
  - `MAX_CHAT_SEARCH_QUERY_CHARS = 160`
  - `UNTRUSTED_WEB_FENCE_OPEN = "<untrusted_web_content>"`
  - `UNTRUSTED_WEB_FENCE_CLOSE = "</untrusted_web_content>"`
- 主要类型：
  - `ChatWebResearchMode = "read_page" | "search"`
  - `ChatWebResearchStatus = "fetched" | "skipped" | "blocked" | "degraded" | "empty"`
  - `ChatWebResearchPlan`：`none` | `blocked_sensitive` | `read_urls` | `search`
  - `ChatWebSourceItem`：`kind: "page" | "search_result"`、`title`、`url`、`excerpt`、可选 `publishedAt` / `siteName` / `truncated`
  - `ChatWebResearchPromptContext`：`status`、可选 `mode` / `query` / `targetUrls` / `notice`、`sources`、`fetchedAt`
- 主要纯函数：
  - `extractHttpUrls(text)`：提取 `http://` / `https://` 链接并剥离尾部中英文标点；若含 `username` / `password` 则置 `hasCredentialedUrl = true` 且绝不放入 `urls`。
  - `containsSensitiveOutboundText(text)`：识别常见密钥（`sk-...`、`ghp_...`、`AIza...`、`Bearer ...`、`api_key/token/secret/password=...`、私钥头）与本机用户路径。
  - `hasLocalOnlyMemoryOverlap(outboundText, localOnlyContents)`：规范化空白与小写后检测完整内容（≥ 6 字符）或切分片段（≥ 6 字符，或 ≥ 8 字符的字母数字标识符）重叠。
  - `sanitizeUntrustedWebText(text, maxChars)`：剥离控制字符与 Unicode 双向覆盖符（`\u202A-\u202E`、`\u2066-\u2069`），转义 `</?untrusted_web_content...>`，压缩连续空行并截断。
  - `planChatWebResearch(text)` / `isDirectChatWebResearchIntent(text)`。

### 2. 应用层：`app/src/application/chat-web-research-service.ts`

```ts
new ChatWebResearchService({
  webExplorerService,
  listLocalOnlyMemories?, // 默认由 createRuntime 注入过滤后的 active local_only 记忆
  readTopSearchResult?,   // 默认 true：检索命中后尝试抓取首条结果正文
  maxReadUrls?,           // 默认 2
  maxSearchResults?,      // 默认 5
  maxPageChars?,          // 默认 1600
  maxTopResultPageChars?, // 默认 1200
  now?,
})
```

- `researchForTurn(input)` 返回 `ChatWebResearchOutcome | undefined`：
  - `isExternalContact === true`：立即返回 `undefined`（零联网调用、零读私密记忆）。
  - 取消信号或 `WebExplorerPortError(CANCELLED)`：向上抛出 `AbortError`，由 `RuntimeService` 按既有规则记录取消终态。
  - 急停（`ExecutionPausedError`）或预算门禁（`CognitionGatewayError`）：返回 `status: "blocked"` 与可读中文原因，不崩对话。
  - 未配置搜索源（`SEARCH_NOT_CONFIGURED`）、SSRF/超时/HTTP 异常：返回 `status: "degraded"` 与安全中文说明；检索命中后仅首条读页失败时静默保留摘要。

### 3. 提示装配与能力自知

- `LocalPromptAssembler` 新增可选 `webResearch` 输入与 `webResearchTokenBudget`（默认 `1400`）。未提供 `webResearch` 时输出与旧版完全一致。
- `createRuntime()` 的 `selfCapabilityObserver` 动态读取 `webExplorerService.getStatus()`：始终告知支持只读读取用户提供的网页链接；仅当 `searchConfigured === true` 时列入联网关键词搜索能力，未配置时在 `missingCapabilities` 中如实说明。

## 安全与隐私边界

1. **外部联系人硬隔离**：`isExternalContact === true` 时既不触发 `webExplorerService`，也不注入任何查资料结果。
2. **`local_only` 隐私保护**：在任何外部检索或读页前比对 `local_only` 记忆重叠，命中直接阻断且 `notice` 不泄露私密内容。
3. **日志最小化**：`RunLogger` 的 `tool.completed` / `tool.failed` 仅记录 `{ tool: "web-explorer", status, mode?, sourceCount, errorCode? }`，绝不写入查询词、URL、网页正文或敏感数据。
4. **Prompt Injection 防护**：外部内容二次清洗后包入 `<untrusted_web_content>` 围栏，提示中明确声明其为不可信外部数据并要求引用真实来源 URL；预算裁剪只裁围栏内部正文。
5. **不越权覆盖安全配置**：调用 `webExplorerService` 时不传 `endpoint` / `apiKey` / `allowProxyFakeIp` / `cacheDir` 等宿主安全策略字段。

## 已知限制

- 意图规划采用确定性规则（优先避免误触发本机查询、保存链接与代码交付任务），不包含额外模型分类调用；若表述极度隐晦且无实时词/链接，可能不会自动联网，用户可显式说「查一下/搜一下」或直接粘贴链接，或使用 `/browse` 命令。
- 搜索结果首条抓正文遇 403/JS 渲染/超时等非致命错误时回退为搜索摘要，不执行无头浏览器渲染。
- 本机若启用 TUN Fake-IP（`198.18.0.0/15`），公网联调仍需宿主配置显式开启 `allowProxyFakeIp: true`（默认关闭）。
- 沙盒缺少 MSVC `cl.exe`，Rust/Tauri 侧测试仍需用户在 VS 开发者终端补跑。

## 验证命令

```bash
node app/node_modules/typescript/bin/tsc -p app/tsconfig.json --noEmit
node app/node_modules/typescript/bin/tsc -p app/tsconfig.build.json
node app/node_modules/typescript/bin/tsc -p surfaces/web-console/web/tsconfig.json --noEmit
node app/node_modules/vitest/vitest.mjs run --root app --exclude ".kotana-dev/**" --exclude "dist/**"
node --test tools/web-explorer/test/*.test.ts
```
