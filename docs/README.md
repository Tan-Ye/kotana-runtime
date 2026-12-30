# docs —— Kotana 设计文档与规范索引

本目录存放 Kotana 项目的全局规范、架构状态、审计记录、产品设计与历史规划文档。

## 核心总纲与设计规范（权威文档）

| 文档 | 说明 |
| --- | --- |
| [00-项目总纲与愿景.md](00-项目总纲与愿景.md) | **项目总纲与愿景**：Kotana 独立数字个体定位、三层世界模型、全新诞生原则、八项原则与成功判据 |
| [01-总体架构与演进设计.md](01-总体架构与演进设计.md) | **总体架构与演进设计**：17 个工程单元基线、双驱动架构、资产对接、四类状态分离、预算与隐私边界 |
| [02-核心机制设计.md](02-核心机制设计.md) | **核心机制设计**：身份与时间、三层人格、主体隔离记忆、情绪需求、L0–L4 分级认知与自主生活闭环 |
| [03-现阶段基线与整改台账.md](03-现阶段基线与整改台账.md) | **现阶段基线与整改台账**：文档/工程冲突、核心底座 P1 与近期优化项（区分已确认与待核验） |
| [04-阶段性开发与验收路线.md](04-阶段性开发与验收路线.md) | **阶段性开发与验收路线**：Stage 0 ~ Stage 5 交付与验收、72h 无人值守里程碑及 V1.0 指标 |
| [05-独立工具开发总纲.md](05-独立工具开发总纲.md) | **独立工具开发总纲（精简版）**：19 个非核心工程单元分类、拆包 6 条准入、候选评估与 AI 开发指令 |
| [TOOLS_API.md](TOOLS_API.md) | **工具与领域包 API 暴露规范**：定义独立工具（Tools）、Workspace 领域包（Libraries）与表达出口/启动器的技术契约、双入口约定与配置显式传入规则 |
| [web-explorer-chat-research.md](web-explorer-chat-research.md) | **日常对话主动查资料**：说明 `web-explorer` 接入 `RuntimeService` / `PromptAssembler` / `handleMessage` 的接口契约、隐私隔离、Prompt Injection 防护与验证方式 |
| [web-explorer-console-and-packaging.md](web-explorer-console-and-packaging.md) | **网络探索观测面板与便携包分发**：汇总模块 5 主界面观测/订阅配置面板与模块 6 便携包分发及发版预检契约 |
| [kotana-status-and-plan.md](kotana-status-and-plan.md) | **当前状态与整体推进计划**：记录已落地能力、生产边界、验证状态与早期阶段推进历史 |
| [production-audit.md](production-audit.md) | **生产级审计记录**：安全边界、派活终态一致性、审批状态机、开机自启、便携包清单与全新目录安装门禁的审计结论与验收命令 |

## 验收与发版文档

| 文档 | 说明 |
| --- | --- |
| [V1.0-综合验收报告.md](V1.0-综合验收报告.md) | **V1.0 综合验收报告**：对照路线指标逐项核验结果、全仓各子工程自动化测试统计与宿主机待补测项 |
| [V1.0-发版与联调准备清单.md](V1.0-发版与联调准备清单.md) | **V1.0 发版与实机联调准备清单**：静态预检命令、8 处版本号清单、全量构建/打包顺序、实机联调检查表与发布说明草稿 |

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
