# 启动后三个问题修复任务

- 规格：[spec.md](./spec.md)
- 状态：已完成

## 任务清单

1. [x] 值班台 DeepSeek 主题
   - [x] 改 `web-console/web/src/index.css` 全部语义 token、鲸鱼配色、`kn-pulse` 阴影与注释
   - [x] 按映射替换 `app.tsx` 与 `components/*.tsx` 的绿灰硬编码颜色
   - [x] `pnpm web:build` 通过
2. [x] QQ 绑定不返回二维码
   - [x] `qq-channel/src/server.js` 改为并发派发请求，新增 `cancelBind`，注入 `bindConnect`
   - [x] `qq-channel/test/server.test.js` 增加「慢 bind 不阻塞 status」用例
   - [x] `app/src/adapters/channels/qq-channel-process.ts`：`describe` 2 秒超时；`bind` 超时后 `cancelBind`
   - [x] `pnpm --dir qq-channel test` 通过
3. [x] butler/collector 路径
   - [x] `app/src/runtime/config.ts` 增加 `installDir`
   - [x] 新增 `app/src/runtime/tool-paths.ts`（开发兄弟目录 / 正式 `<installDir>/tools` / 环境变量优先）
   - [x] `app/src/runtime/create-runtime.ts` 显式传路径，删除 `<dataDir>/tools` 逻辑
   - [x] `app/src/adapters/insight/butler-insight.ts` 与 `app/src/adapters/activity/collector-process.ts` 删除 dataDir 猜测
   - [x] 更新/新增测试（butler-insight、collector-process、tool-paths）
   - [x] 更新 `README.md` 与 `app/.env.example`
4. [x] 整体验证
   - [x] `pnpm typecheck`
   - [x] `pnpm test`（55 个文件、291 个用例通过）
   - [x] `pnpm --dir qq-channel test`（25 个用例通过）
   - [x] `pnpm web:build`
