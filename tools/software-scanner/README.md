# software-scanner

> 相关规范：[工具 API 暴露规范](../../docs/TOOLS_API.md)

## 项目定位

检测本机可调用软件与常见 GUI 安装，给出用途、可执行任务、调用或启动方式和替代方案。

负责：

- 扫描已收录的命令行工具与 GUI 软件，返回是否安装、版本、路径、可执行动作与连接状态；
- 默认只返回可调用软件；支持 `includeUncallable: true` 追加目录内不可调用条目，`includeAll: true` 再追加注册表里未收录的其他已安装程序；
- 为收录软件提供能力、任务示例、调用方式与未安装时的替代方案；
- GUI 软件优先通过 Windows 注册表卸载项定位安装目录（不受扫描盘限制）；额外文件系统搜索默认系统盘，可通过 `drives` 显式追加盘符。

不负责：

- 不安装、不卸载、不修改任何软件或系统设置；
- 不执行软件动作，真正的启动由 `host-actions` 完成；
- 不决定任务派给谁；软件清单只随工单下发，路由在 `app/` 的消息处理侧；
- 不编造未收录程序的功能，只给名称、版本、发布者与路径。

与其他子项目：

- 由 `app/` 以 workspace 依赖调用，为 `/tools`、主界面软件页与 `/task` 提供清单；
- `app/` 的 `resolveAppLaunch` 用它确认具名软件当前是否真的可启动；
- `SoftwareScanner` 是零副作用库入口（`"."`），`./entry`（`src/main.ts`）是独立进程入口。

## 库接口

```ts
import { SoftwareScanner } from "software-scanner";

const scanner = new SoftwareScanner();
const result = await scanner.scan({
  drives: ["C:", "D:"],
  includeUncallable: false,
  includeAll: false,
});
```

## 命令行

```bash
node src/main.ts scan [--json] [--timeout <毫秒>] [--drives C,D] [--include-uncallable | --all]
```

## 开发与测试

```bash
pnpm --filter software-scanner typecheck
pnpm --filter software-scanner test
```

要求 Node.js >= 22.18（原生类型剥离运行 `.ts`，无构建步骤）。自有代码 MIT。
