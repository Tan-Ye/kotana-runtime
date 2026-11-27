# 项目冻结说明

**状态：暂时冻结（2026-11-24）**

冻结期间不接受新功能、不做代码改动。日常使用改为 DSH + dsh-pet 官方形态。

## 为什么冻结

- 除聊天外，Kotana 已实现的记忆、技能、任务、MCP、桌宠桥接，DSH 都有且更成熟。
- 桌宠本身基于 dsh-pet；直接在 DSH 里使用它，功能更全（自带设置页、AI 配置、多宠物、语音），也不需要 Kotana 为令牌、调试端口、asar 解包打补丁。
- 继续投入等于和 DSH 的迭代速度赛跑，且没有独有场景支撑。

## 冻结时的状态

| 项 | 值 |
| --- | --- |
| 分支 | `kotana-dev`（跟踪 `origin/kotana-dev`） |
| 提交 | `main` 与 `kotana-dev` 均为 `43e7e3b` |
| 远端 | `https://github.com/Tan-Ye/kotana-runtime.git` |
| 工作区 | 另有未提交的 MCP + 长期聊天会话改动（29 个修改、12 个新增），非本次冻结产生 |
| 运行数据 | 开发环境 `.kotana-dev/`（已被 `.gitignore` 忽略） |
| 桌宠目录 | `dsh-pet-0.4.9-win-x64/`（已被 `.gitignore` 忽略，不入库） |

### 已完成到可用的部分

- 本地 Runtime：领域模型、Provider（DeepSeek + SSE + 重试）、文件存储、技能、记忆检索、任务、日志。
- SDK 与 CLI：Transport / Client / 取消句柄，CLI 交互式审批。
- Tauri 桌面壳：单实例、托盘、开机自启、WebView2 数据下沉、卸载钩子。
- React 界面：会话、聊天、设置面板（任务/记忆/技能/日志/桌宠/设置）。
- 桌宠集成（最终形态）：
  - 随机 `--remote-debugging-port`，从渲染页 `configUrl` 取真实端口；
  - 说话/动作走页面内 `fetch`，令牌由 dsh-pet 的 `installDesktopAuth` 注入；
  - `<dataDir>/pet/owned.json` 跨宿主认领，避免重复启动；
  - 关闭走 `taskkill /T /F`，不再因令牌报 `stop-failed`；
  - 启动前自动把 `resources/app.asar` 解包成 `resources/app` 并改名备份（绕开 Electron 43 读 asar 断流导致的透明）；
  - 碎碎念由 Kotana 调度（3–8 分钟，本地台词池 + 每 4 句模型生成）。
- 文档：README、`docs/architecture/tauri.md`、`AGENTS.md`、`NOTICE.md` 已按上述实现更新。

### 已知限制（冻结前未解决）

- `PersonaService` / `FilePersonaStore` 未接入 `create-runtime.ts`，`persona/profile.json` 不生效；当前只使用 `DEFAULT_PERSONA`。
- 桌宠设置卡片只覆盖外观、开关、语音、字体、动作权重与城市；AI、多宠物、快捷键未做（按用户决定停止）。
- 工作区里另一会话的 MCP / 长期聊天会话改动未提交，状态未经验证。
- `.kotana-dev/tmp/` 下留有诊断脚本与截图，`.kotana-dev/petdiag*`、`pet-bundle-test/` 等为一次性产物，可直接删除。

## 恢复开发的前提

先确定一个 **DSH 做不到**的方向，三选一，否则不恢复：

1. **渠道接入**：QQ / 抖音 / B 站等长期在线陪聊场景。
2. **对外分发**：给不使用 DSH 的人安装、使用（安装包、托盘、自启、零配置）。
3. **角色陪伴产品化**：人格连续性、立绘 IP、桌宠深度联动。

选定后只做该方向，其余继续复用 DSH / dsh-pet，不再重写通用 Agent 能力。

## 恢复时的检查清单

1. 决定工作区未提交的 MCP/companion 改动：保留并整理，或丢弃。
2. `git switch kotana-dev && git pull`，确认仍在 `43e7e3b` 之后。
3. `pnpm typecheck && pnpm test && pnpm build`（沙箱受限时按 AGENTS.md 的 tsc 转译 + vitest 绕法）。
4. 前端：`pnpm web:build`；桌面壳：`pnpm tauri:dev` 或直接跑 `src-tauri/target/debug/kotana.exe`。
5. 桌宠联调：启动 Kotana 后到 设置 → 桌宠 → 启动桌宠，确认 `owned.json`、真实端口、说话、关闭、再启动不重复。

## 说明

本文件为了留存冻结背景而新增，**尚未提交**。恢复开发时再决定是否随首个 commit 一起入库。
