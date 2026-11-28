# Kotana SDK 与 UI

## 结构

```text
web/（React 前端，运行在 Tauri WebView）
        ↓
KotanaStore（web/src/lib/store.ts）
        ↓
KotanaClient
        ↓
KotanaTransport
        ↓
RuntimeFacade
        ↓
RuntimeService / SessionService / MemoryService / ModeTaskService
```

- `src/application/runtime-facade.ts`：Runtime 对外稳定门面，不暴露内部组装细节。
- `src/sdk/`：模型无关的 SDK 类型、客户端、取消句柄和本地传输。
- `web/src/lib/store.ts`：界面唯一状态源，基于 `useSyncExternalStore`。
- `web/src/lib/runtime.ts`：把 Tauri `invoke` / `listen` 适配成 `TauriKotanaTransport`。
- `web/src/lib/ipc.ts`：检测 `window.__TAURI_INTERNALS__.invoke`，普通浏览器里显示说明页。

## SDK 使用

```ts
import { createLocalKotanaClient } from "kotana-runtime";

const client = createLocalKotanaClient();
const handle = client.startChat({ content: "你好" });

for await (const event of handle.events) {
  if (event.type === "text.delta") process.stdout.write(event.text);
  if (event.type === "completed") console.log(event.result.session.id);
}
handle.dispose();
```

UI 不需要依赖 Runtime 内部的 `RuntimeService`。如果未来改成桌面 IPC 或 HTTP，
只需实现 `KotanaTransport`，UI 和 SDK Client 的调用方式不变。

## 桌面 UI 启动

`web/src/main.tsx` 先检查 `hasTauriIpc()`：普通浏览器里渲染 `MissingIpc` 说明页；
Tauri WebView 里用 `createRuntimeBridge()` 建 `KotanaStore`，再渲染 `<App />`。

```ts
const store = new KotanaStore(createRuntimeBridge());
void store.init();
```

UI 已覆盖：

- 会话创建、切换、关闭和流式聊天
- 「新对话」下方固定显示长期保留的「聊天」会话；它使用固定 ID 写入本地文件，工作会话和聊天上下文彼此隔离
- 流式取消和错误提示
- 本地记忆搜索、创建和归档
- Provider 设置输入；API Key 只在内存中使用
- 运行日志查看
- 桌宠启停、设置、说话与碎碎念
- 深浅色主题

模型命令由 `RuntimeCommandService` 直接执行，界面不再有审批环节。

## 派活通道

`RuntimeFacade.dispatchTask()` 是界面和 SDK 共用的派活入口：

```ts
const report = await facade.dispatchTask(
  { text: "检查昨天的采集数据", source: "user" },
  (event) => console.log(event.kind),
);
```

命令行已经接通（`/task <要做的事> [--work-dir <目录>]`），界面入口还没做。派活链路的细节见 [steward-orchestration.md](steward-orchestration.md)。
