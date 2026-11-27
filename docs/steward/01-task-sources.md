# 01 任务入口

管家的活从哪来，必须先统一，否则「派活」就没有稳定的输入。

## 任务模型

所有来源都收敛成同一个对象：

```json
{
  "id": "task-20261127-001",
  "source": "user | watch | schedule",
  "kind": "question | reminder | report | execute",
  "text": "今天下午在干嘛",
  "context": {},
  "priority": 0,
  "deadlineAt": null,
  "createdAt": "2026-11-27T13:30:00+08:00",
  "status": "pending"
}
```

字段约定：

- `source`：任务来自谁（决定汇报方式和紧急程度）。
- `kind`：任务类型（决定派给谁）。
- `text`：任务原文，不做改写。
- `context`：触发时的快照，比如 `{ "date": "2026-11-27", "rule": "focus", "snapshot": {...} }`。
- `priority`：0=用户直接吩咐，1=观察触发，2=定时任务。数字越小越先处理。
- `deadlineAt`：超过这个时间还没交差，就按「超时」处理。
- `status`：`pending → dispatched → running → done | failed | needs-approval | timed-out → reported`。

## 三种来源

### 1. 用户直接吩咐（source=user）

- 入口：聊天、桌宠对话、GUI 输入。
- `kind` 由用户意图决定，默认 `question`。
- `priority=0`，立即加入队列。
- 不需要立即派活：能直接回答的就直接答（比如「现在几点」），只有需要执行或分析时才派。

### 2. 观察触发（source=watch）

- 来源：`butler watch` 的规则命中（`focus` / `late` / `fragment`）。
- `kind=reminder`。
- `context` 带规则名和当时的快照（当前应用、连续时长、切换次数）。
- `priority=1`。
- 去重：同一条规则 30 分钟内只产生一个任务（与 watch 自身的冷却保持一致）。

### 3. 定时任务（source=schedule）

- 来源：系统计划任务，比如每天 0:05 的日报导入。
- `kind=report`。
- `context` 带日期。
- `priority=2`。
- 必须幂等：同一天重复触发只处理一次（检查 `context.date` 是否已存在对应任务）。

## 状态机

```text
pending ──派发──▶ dispatched ──开始──▶ running ──┬─▶ done ──▶ reported
   │                  │                  │        ├─▶ failed ──▶ reported
   │                  │                  │        ├─▶ needs-approval ──▶ reported
   │                  │                  │        └─▶ timed-out ──▶ reported
   │                  │                  │
   └─取消─────────────┴──────────────────┘
```

规则：

- `needs-approval` 是**必须立刻向上报**的状态，不能停在这一步等。
- 每个任务最终都要到 `reported`，不允许有「消失了」的任务。
- 任务对象是唯一的事实来源，状态变更要落盘（会话存储），不能只放在内存里。

## 示例

```json
[
  {
    "id": "task-20261127-001",
    "source": "user",
    "kind": "question",
    "text": "今天下午在干嘛",
    "context": {},
    "priority": 0,
    "status": "pending"
  },
  {
    "id": "task-20261127-002",
    "source": "watch",
    "kind": "reminder",
    "text": "在 Dnf 上已经连续 50 分钟了",
    "context": { "rule": "focus", "app": "Dnf", "ms": 3000000 },
    "priority": 1,
    "status": "pending"
  }
]
```

## 未决

- 用户打断正在执行的任务时，是取消还是排队？暂定：取消当前、保留队列。
- 同一时间只允许一个 `running` 任务（串行），避免两个下属抢同一份数据。
