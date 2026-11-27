# 项目解冻说明

**状态：已解冻（2026-11-27）**

解冻走的是下面「恢复开发的前提」里的第 3 条——**角色陪伴产品化**。具体收窄为「管家 / 派活的人」：Kotana 只负责判断、派活、验收、汇报，不再重写 DSH 已有的通用 Agent 能力。

## 解冻时做了什么（瘦身两批）

| 批次 | 提交 | 内容 | 行数变化 |
| --- | --- | --- | --- |
| 第 1 批 | `3688513` | 移除 MCP（服务/适配器/端口/事件 + 前端面板与 store 状态） | +4 / −3898 |
| 第 2 批 | `51de777` | 移除技能/工具/审批链（保留记忆命令，命令直接执行） | +206 / −3868 |
| 合计 | `d0a91c1` → `51de777` | 62 个文件 | +210 / −7766 |

新增（不参与瘦身统计）：

- `src/ports/agent-executor.ts`：下属端口。
- `src/adapters/execution/dsh-headless-executor.ts`：用 `dsh headless --json` 派活。
- `src/application/steward-service.ts`：生成工单、验收结果、把结论变成一句话。
- CLI `/task <要做的事>`：端到端派活已验证（约 8 秒返回结论）。

第 3 批（任务/模式，约 −400 行）**暂时搁置**，等实际体验后再定。

## 解冻后的边界

保留：记忆、人格、Provider、会话、日志、桌宠、命令执行（仅记忆命令，直接执行）。

已移除：MCP、技能、工具调度、命令审批。需要读写文件或跑命令时，派给 `dsh headless`，由它自己带沙箱与 fail-closed 策略。

细节见：

- [docs/architecture/overview.md](docs/architecture/overview.md)
- [docs/architecture/steward-orchestration.md](docs/architecture/steward-orchestration.md)
- [docs/architecture/runtime-command-boundary.md](docs/architecture/runtime-command-boundary.md)
- [docs/steward/README.md](docs/steward/README.md)

## 冻结历史（2026-11-24，留档）

下面是当时冻结时的记录，保留背景，不再代表当前状态。

- 冻结原因：除聊天外，Kotana 已实现的记忆、技能、任务、MCP、桌宠桥接，DSH 都有且更成熟；继续投入等于和 DSH 的迭代速度赛跑，且没有独有场景支撑。
- 冻结时的提交：`main` 与 `kotana-dev` 均为 `43e7e3b`；远端 `https://github.com/Tan-Ye/kotana-runtime.git`。
- 冻结时未提交的工作区改动（MCP + 长期聊天会话）已在解冻时随 checkpoint `d0a91c1` 入库，随后在第 1、2 批瘦身里被移除。
- 当时的已知限制：`PersonaService` / `FilePersonaStore` 未接入 `create-runtime.ts`，`persona/profile.json` 不生效；桌宠设置卡片只覆盖外观、开关、语音、字体、动作权重与城市。

## 恢复开发的前提（原清单，供参考）

当初要求先确定一个 **DSH 做不到**的方向，三选一：

1. 渠道接入：QQ / 抖音 / B 站等长期在线陪聊场景。
2. 对外分发：给不使用 DSH 的人安装、使用。
3. 角色陪伴产品化：人格连续性、立绘 IP、桌宠深度联动。

本次按第 3 条解冻，并进一步收窄为管家定位。
