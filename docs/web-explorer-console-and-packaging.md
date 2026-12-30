# `web-explorer` 主界面观测面板与便携包分发（模块 5 & 模块 6）

本文档汇总模块 5（Web 主界面「网络探索」观测与配置面板）与模块 6（便携包分发 `tools/web-explorer` 与发版预检收尾）的契约、布局与验证方式。

---

## 模块 5：Web 主界面「网络探索」观测与配置面板

### 入口与页面结构
- 开发者观测层（`observer`）新增第 8 页签：`{ value: "web", label: "网络探索" }`（`surfaces/web-console/web/src/lib/views.ts`）。
- 面板组件：`surfaces/web-console/web/src/components/observer-web-panel.tsx`（`WebExploreTab`）。
- 顶部只读观测区（调用 `web.status`，绝不含任何密钥）：
  - 门禁运行态（正常放行 / 已急停）、月度预算水位、急停拦截次数、预算拦截次数；
  - 安全策略（`allowProxyFakeIp`：代理 Fake-IP 放行开关）、磁盘缓存开关与缓存目录路径；
  - 搜索源配置状态（已配置 / 未配置、搜索源名称、`searchConfigError` 诊断说明）；
  - 5 类累计操作计数：地址预检、网页阅读、链接提取、订阅解析、关键词检索。
- 下半区自主网页探索与订阅配置（对接 `life.settings.update`）：
  - 启用自主网页探索开关（`webExploreEnabled`，默认关闭）；
  - RSS / Atom 订阅源列表增删（`webFeedUrls`，上限 `20`）；
  - 待读网页书签列表增删（`webBookmarkUrls`，上限 `30`）；
  - 前端保存前通过 `validateWebExploreUrl` 校验非空、仅 `http://` / `https://`、拒绝内嵌账号或密码并自动去重；后端 `LifeEngineService` 仍保留二次权威校验。
- 中间区「联网探索与搜索源」宿主配置卡片（共享组件 `surfaces/web-console/web/src/components/web-explorer-config-card.tsx`，同步嵌入「设置中心」与「生命观测 → 网络探索」页签）：
  - 对接控制面新增接口 `web.config.get` / `web.config.update`（同步登记于 `app/src/control-plane/method-policy.ts` 与 `surfaces/web-console/src-tauri/src/lib.rs` `ALLOWED_METHODS`）；
  - 可可视化编辑并热生效 `allowProxyFakeIp`（代理 Fake-IP 放行）、`cacheEnabled`（本地网页缓存）、`searchProvider`（关闭 / `searxng` / `brave` / `tavily`）、`searchEndpoint`（SearXNG 必填，Brave/Tavily 可选自定义地址）与 `searchDepth`（仅 Tavily），保存至 `<dataDir>/config.json` 并保留高级字段（TTL、超时、黑白名单等）；
  - 切换搜索源且未指定新地址时禁止继承旧地址；硬拒绝任何 `apiKey` / `searchApiKey` 落盘，仅以布尔 `searchApiKeyConfigured` 回显环境变量 `KOTANA_WEB_EXPLORER_SEARCH_API_KEY` 是否就绪；若字段被环境变量覆写则在界面明确列出 `envOverrides`。
- `VitalsTab` 检查点展示区同步支持显示 `checkpoint.webTarget`（网页阅读中断断点）。
- 离线检视桩 `standalone-mock.ts` 已补齐 `web.status`、`web.config.get` / `web.config.update` 与 `life.settings.update` 的订阅源/待读网页校验，无需启动主程序即可在 `pnpm console:preview` 中完整交互检视。

### 类型与传输层变更
- `types.ts`：新增 `WebExplorerSearchProviderKind`、`WebExplorerCountersView`、`WebExplorerStatusView`；为 `LifeSettingsView`、`UpdateLifeSettingsInput` 补齐 `webExploreEnabled` / `webFeedUrls` / `webBookmarkUrls`；为 `LifeCheckpointView` 补齐 `webTarget`。
- `observer-helpers.ts`：新增 `MAX_WEB_FEED_URLS = 20`、`MAX_WEB_BOOKMARK_URLS = 30`、`WEB_WATERLINE_LABELS`、`WEB_SEARCH_PROVIDER_LABELS` 与纯函数 `validateWebExploreUrl`。
- `tauri-transport.ts`、`runtime.ts`、`store.ts`、`app.tsx`：接入 `getWebStatus()`（对应后端 `web.status`，Tauri `ALLOWED_METHODS` 已在模块 2 登记）。

---

## 模块 6：便携包分发 `tools/web-explorer` 与发版预检

### 打包布局与生产依赖
- 正式便携包目录：`<installDir>/tools/web-explorer/{package.json,src/,node_modules/}`，与 `app/src/runtime/tool-paths.ts` 正式环境默认解析路径 `<installDir>/tools/web-explorer/src/index.ts` 完全对齐。
- 因 `tools/web-explorer` 依赖 `@mozilla/readability` 与 `linkedom`（含传递依赖），不能像无依赖工具那样仅复制 `src/`。`launcher/scripts/pack.mjs` 通过：
  1. `pnpm --filter web-explorer deploy --prod --legacy --config.node-linker=hoisted <tempDir>` 独立部署生产依赖；
  2. 调用零副作用辅助函数 `stageWebExplorerTool({ deployDir, outDir })`（`launcher/scripts/web-explorer-pack.mjs`）以 `dereference: true` 拷贝、自动删除 `node_modules/.bin` 并回扫校验零符号链接；
  3. 后续 `createAndWritePortableManifest` / `readAndValidatePortableManifest` 自动将其纳入固定完整性清单与 SHA-256 校验。
- 发版只读预检 `launcher/scripts/release-preflight.mjs` 的 `REQUIRED_SOURCE_ENTRIES` 已纳入 `"tools/web-explorer/src/index.ts"`。

### 独立拆仓前置条件（可选后续）
若未来需要将 `tools/web-explorer` 拆离为独立仓库：
- 工具本身已满足零反向依赖（无 `app/` 或兄弟包引用，不读环境变量，仅通过构造参数或 CLI 接收显式配置），`node --test tools/web-explorer/test/*.test.ts` 可直接独立通过。
- 拆仓时只需：发布 npm 包或 Git submodule/tag → 宿主侧调整 `pnpm-workspace.yaml` 与 `KOTANA_WEB_EXPLORER_LIB`（或安装到 `<installDir>/tools/web-explorer`）→ 更新 `pack.mjs` 获取源即可，无需改动 `app/` 的端口或门禁契约。

---

## 验证命令

```bash
# 类型检查与前端构建
node app/node_modules/typescript/bin/tsc -p app/tsconfig.json --noEmit
node app/node_modules/typescript/bin/tsc -p app/tsconfig.build.json
node app/node_modules/typescript/bin/tsc -p surfaces/web-console/web/tsconfig.json --noEmit
node app/node_modules/typescript/bin/tsc -p tools/web-explorer/tsconfig.json --noEmit
node surfaces/web-console/node_modules/vite/bin/vite.js build --config surfaces/web-console/web/vite.config.ts

# 单元测试与预检
node --experimental-strip-types --test surfaces/web-console/test/*.test.ts
node --test tools/web-explorer/test/*.test.ts
node --test launcher/test/portable-manifest.test.mjs launcher/test/release-preflight.test.mjs launcher/test/web-explorer-pack.test.mjs
node launcher/scripts/release-preflight.mjs
node app/node_modules/vitest/vitest.mjs run --root app --exclude ".kotana-dev/**" --exclude "dist/**"
```

### 已知未在沙盒验证项
- 沙盒缺少 MSVC `cl.exe`，Rust/Tauri `cargo test --manifest-path surfaces/web-console/src-tauri/Cargo.toml --lib allowed` 需用户在 VS 开发者终端补跑。
- `launcher/test/install-portable.test.mjs` 中 2 条 Windows `mklink /J` 用例在沙盒中因文件系统权限受限无法创建 junction；需在普通终端复核。
- `launcher/scripts/pack.mjs` 完整实机打包需要全部原生 exe 产物（launcher/web-console/kotana-pet）及可写的 `pnpm` 环境。
