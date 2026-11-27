# 管家循环契约

Kotana 的定位变了：从「会聊天的人」变成「管家 / 领导」。

旧的 Kotana 循环是：用户消息 → 检索记忆 → 组装 prompt → 模型回答。它是一个**说话的人**。

新的 Kotana 循环是：任务 → 判断派给谁 → 生成工单 → 派发 → 等结果 → 验收 → 汇报。它是一个**派活的人**。

这份文档集把新循环拆成五份契约。它们是设计文档，不是代码；写清楚的目的是让后续实现有依据，而不是边写边猜。

## 三条铁律

1. **只判断，不执行。** Kotana 不读写文件、不跑命令、不上网。所有具体动作都派出去，它只负责决定「派给谁」和「怎么汇报」。
2. **派活必须给全上下文。** 下属每次都被唤起时是失忆的。工单里必须自带人格摘要、相关记忆、任务、验收标准和汇报要求。
3. **出事必须立刻说。** 下属做不到、需要授权、快超时，都要立刻向上反映，不许静默重试，不许硬撑到失败。

## 五份契约

| 文件 | 回答的问题 | 状态 |
| --- | --- | --- |
| [01-task-sources.md](01-task-sources.md) | 任务从哪来？怎么统一成一个积压队列 | 部分落地：`StewardTask` 与 `StewardService.submit()` 已实现；watch / schedule 自动产任务未接 |
| [02-capability-catalog.md](02-capability-catalog.md) | 有哪些下属？各自能干什么、不能干什么、要多久 | 部分落地：`AgentExecutor` 端口 + `DshHeadlessExecutor` 已实现，butler 三命令仍是本地直调 |
| [03-work-order.md](03-work-order.md) | 派活时怎么说清楚？工单长什么样 | 已落地：`buildWorkOrder()` 生成七段工单 |
| [04-acceptance-and-reporting.md](04-acceptance-and-reporting.md) | 怎么验收？出问题怎么向上报 | 部分落地：`classifyHeadlessResult()` 判 done/failed/needs-approval/timed-out；向上播报未接 |
| [05-credentials-and-permissions.md](05-credentials-and-permissions.md) | 凭据从哪来？危险操作怎么管 | 部分落地：fail-closed 已由 headless 保证；凭据仍需手动 export |

## 与现有资产的关系

- **behavior-collector**（`D:\code-tasks\ty-toolbox\behavior-collector`）：被动采集器，不是下属。它只写 `events.db`，Kotana 不派它活。
- **butler**（`D:\code-tasks\ty-toolbox\butler`）：数据分析器，是下属之一。`range` / `daily` / `memory` 都是本地只读 CLI，毫秒级。
- **butler watch**：常驻观察者，是**任务来源**，不是下属。规则命中时产生任务。
- **dsh headless**：执行类下属。可以读写工作区、跑命令，5~13 秒一张单子，支持 `--session-id` 续接。
- **dsh-pet**（DSH 插件）：嘴。Kotana 通过它的 HTTP 路由说话，不经过 DSH 会话。

## 状态

五份契约随实现演进。已经落地的部分写在上面表格的「状态」列里，代码入口见 [../architecture/steward-orchestration.md](../architecture/steward-orchestration.md) 和 [../architecture/overview.md](../architecture/overview.md)。修改时保持「铁律」不变，只改实现细节。
