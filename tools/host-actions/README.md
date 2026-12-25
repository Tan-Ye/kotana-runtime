# host-actions

> 相关规范：[工具 API 暴露规范](../../docs/TOOLS_API.md)

## 项目定位

宿主机结构化动作执行器：只接受固定形状的动作 JSON，执行启动软件、打开浏览器或 URL，避免调用方拼接任意 shell 字符串。

负责：

- 校验并执行 `app.launch`、`browser.open` 等结构化动作；
- 解析受支持的目标（`chrome`、`edge`、`default`）并安全拉起进程或 URL；
- 以 JSON 输出结果与结构化错误（`code` + `message`），失败返回非零退出码；输出固定带有 `schemaVersion: 1`，调用方必须拒绝不支持的未来版本；
- 提供零副作用的 `HostActionExecutor` 库入口（`"."`）与 `./entry` 独立进程入口（`src/main.ts`）。

不负责：

- 不接受任意命令行字符串，也不做 shell 拼接；
- 不判断任务该不该启动某个软件（属于 `app/` 的消息处理与风险策略侧）；
- 不扫描软件清单（由 `software-scanner` 负责）；
- 不安装软件，不修改系统设置；
- 当前未实现的动作（如 `browser.navigate`、`browser.screenshot`、`office.export-pdf`）明确返回不支持错误。

与其他子项目：

- 由 `app/` 通过 `HostActionsToolExecutor` 以短命子进程调用，用于 `/task` 的确定性直接动作；
- `software-scanner` 提供「具名软件当前是否可启动」的判断。

## 库接口与动作示例

```ts
import { HostActionExecutor, parseHostAction } from "host-actions";

const executor = new HostActionExecutor();
const action = parseHostAction({
  action: "browser.open",
  target: "default",
  url: "https://example.com",
});
const result = await executor.run(action);
```

## 命令行

```bash
node src/main.ts run --json '{"action":"browser.open","target":"default","url":"https://example.com"}'
node src/main.ts run --file <动作 JSON 文件绝对路径>
node src/main.ts list-targets
```

## 开发与测试

```bash
pnpm --filter host-actions typecheck
pnpm --filter host-actions test
```

要求 Node.js >= 22.18（原生类型剥离运行 `.ts`，无构建步骤）。自有代码 MIT。
