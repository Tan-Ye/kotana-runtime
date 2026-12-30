# tools —— Kotana 独立工具集

`tools/` 存放所有**被 `app/` 核心调用的独立能力工具**。每个工具都可脱离 `app/` 独立运行，不并入 Runtime 核心逻辑。

> 所有独立工具均已统一收拢至本目录。`persistent-memory` 等纯 TypeScript 领域库归属 `../packages/`，`web-console`、`qq-channel`、`kotana-pet` 属于对外表达出口（`../surfaces/`）。

## 工具清单

| 工具 | 技术形态与调用方式 | 简要介绍 | 详细文档 |
| --- | --- | --- | --- |
| **agent-scanner** | Node 22.18+ 原生 `.ts`；双入口库（`"."`）+ CLI（`"./entry"`） | 检测本机可用 CLI 智能体、桌面客户端与本地模型服务，提供安全健康巡检与受控 `invoke` 真实调用 | [agent-scanner/README.md](agent-scanner/README.md) |
| **software-scanner** | Node 22.18+ 原生 `.ts`；双入口库（`"."`）+ CLI（`"./entry"`） | 检测本机可调用 CLI 软件与常见 GUI 安装（注册表 + 指定盘符），返回功能、启动方式与替代方案 | [software-scanner/README.md](software-scanner/README.md) |
| **task-analyzer** | Node 22+ 纯 JS ESM；双入口库（`"."`）+ CLI（`"./entry"`） | 无模型依赖的规则任务预分析器，输出任务类型、复杂度、参考岗位与验收建议 | [task-analyzer/README.md](task-analyzer/README.md) |
| **host-actions** | Node 22.18+ 原生 `.ts`；短命子进程（`"./entry"`）+ 库（`"."`） | 宿主机结构化动作执行器，只接受固定动作 JSON（如 `app.launch`、`browser.open`），拒绝任意 shell 字符串 | [host-actions/README.md](host-actions/README.md) |
| **behavior-collector** | .NET 10 常驻进程；Named Pipe 控制 + `query`/`stats` CLI | 本机行为采集守护进程，负责窗口/输入/浏览器事件采集与只读查询接口，不做分析 | [behavior-collector/README.md](behavior-collector/README.md) |
| **butler** | 纯 JS ESM 库（`"."`）+ 人工薄 CLI（`"./entry"`） | 行为时间线分析器，通过采集器 `query`/`stats` 取数生成区间与日报洞察，不直接打开数据库 | [butler/README.md](butler/README.md) |
| **dialog-evaluator** | Node 22.18+ 原生 `.ts`；双入口库（`"."`）+ CLI（`"./entry"`） | 通用对话/提示词/人格回归评测工具，支持场景校验、断言、报告对比与超时/取消 | [dialog-evaluator/README.md](dialog-evaluator/README.md) |
| **retrieval-evaluator** | Node 22.18+ 原生 `.ts`；双入口库（`"."`）+ CLI（`"./entry"`） | 通用记忆与文档检索评测工具，支持 Recall@K/Precision@K/NDCG@K/MRR 与真实检索器注入 | [retrieval-evaluator/README.md](retrieval-evaluator/README.md) |
| **web-explorer** | Node 22.18+ 原生 `.ts`；双入口库（`"."`）+ CLI（`"./entry"`） | 安全、只读、结构化互联网检索与网页/RSS/Atom 订阅阅读工具，内置 SSRF 防护与 TUN Fake-IP 显式开关 | [web-explorer/README.md](web-explorer/README.md) |

## 整体 API 暴露简要说明

所有工具必须遵守仓库统一的集成契约，详细条款与禁止项见 **[工具 API 暴露规范](../docs/TOOLS_API.md)**：

1. **双入口约定**：
   - `exports["./entry"]`：独立进程入口（通过命令行参数、stdin/stdout JSONL 调用）。
   - `exports["."]`：副作用为零的类式库入口（只导出类型与 `new Tool(options)` 构造函数，导入时不读环境变量、不扫盘、不启服务）。
   - 两者共享同一套内部实现；纯进程工具可只保留 `./entry`。
2. **基础配置显式传入**：
   - `dataDir`、外部命令路径、端口等基础配置必须由调用方（`app/`）显式传入，禁止从 `KOTANA_DATA_DIR`、用户目录、工作目录或兄弟仓库相对路径兜底推断。
3. **构造即校验与只写给定目录**：
   - 缺参、相对路径或非法配置在产生任何副作用前直接报错；所有运行数据只写入给定的 `dataDir` 之下。
4. **生命周期归调用方 & 显式失败**：
   - 工具不自做守护、不自我重启、不默认开机自启；诊断信息写 stderr，对外 JSON 固定携带 `schemaVersion` 字段，失败时抛出稳定错误码。
