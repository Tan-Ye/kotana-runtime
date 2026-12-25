# docs —— Kotana 设计文档与规范索引

本目录存放 Kotana 项目的全局规范、架构状态、审计记录、产品设计与历史规划文档。

## 核心规范与当前状态（权威文档）

| 文档 | 说明 |
| --- | --- |
| [TOOLS_API.md](TOOLS_API.md) | **工具与领域包 API 暴露规范**：定义独立工具（Tools）、Workspace 领域包（Libraries）与表达出口/启动器的边界、双入口约定与配置显式传入规则 |
| [kotana-status-and-plan.md](kotana-status-and-plan.md) | **当前状态与整体推进计划**：记录已落地能力、生产边界、验证状态、待补缺口及阶段推进路线 |
| [production-audit.md](production-audit.md) | **生产级审计记录**：安全边界、派活终态一致性、审批状态机、开机自启、便携包清单与全新目录安装门禁的审计结论与验收命令 |

## UI 与产品设计参考

| 文档 | 说明 |
| --- | --- |
| [web-ui-design-brief.md](web-ui-design-brief.md) | 值班台 Web UI 设计简报 |
| [kotana_web_1960_1080.md](kotana_web_1960_1080.md) | 值班台桌面端页面尺寸与布局参考 |

## 已归档的历史规划文档

> 以下文档记录了早期阶段的设计推导，其核心能力多数已落地并被最新的 [AGENTS.md](../AGENTS.md) 与 [kotana-status-and-plan.md](kotana-status-and-plan.md) 覆盖，仅作背景查阅。

| 文档 | 说明 |
| --- | --- |
| [product-improvement-plan.md](product-improvement-plan.md) | 产品改进方案（会话统一、错误码、步骤时间线、能力边界、审批收件箱等 7 项改进设计） |
| [specs/startup-fixes/spec.md](specs/startup-fixes/spec.md) | 启动后三个问题修复规格（品牌蓝配色、QQ 二维码并发阻塞、采集器/butler 路径解析） |
| [specs/startup-fixes/tasks.md](specs/startup-fixes/tasks.md) | 上述修复规格的拆解任务清单 |
