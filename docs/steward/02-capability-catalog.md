# 02 能力清单

管家判断「派给谁」的依据。每个能力一张卡：能做什么、不能做什么、要多久、要什么权限、失败长什么样。

## 能力卡格式

```text
名称：
类型：本地 CLI / 远程 HTTP / 被动常驻
能做什么：
不能做什么：
调用方式：
典型耗时：
成本：
权限要求：
失败表现：
```

## 现有能力

### butler 区间查询

```text
名称：butler range / daily / memory
类型：本地 CLI（Node，读 SQLite）
能做什么：查询任意时间区间的活动时间线、生成日报、写入 Kotana 记忆文件
不能做什么：不修改任何业务数据（只读 events.db，写记忆是单独的导出文件）
调用方式：node src/index.js range --from "22:30" --to "23:00" [--app chrome] [--save]
         node src/index.js daily --date 2026-11-26 [--save]
         node src/index.js memory --date 2026-11-26 [--dry-run]
典型耗时：< 1 秒
成本：零 token
权限要求：读 events.db，写 reports/ 与 kotana-runtime/.kotana-dev/memories/
失败表现：进程退出码非 0，stderr 有错误；数据为空时输出「无前台活动记录」
```

### dsh headless

```text
名称：dsh headless
类型：本地 CLI（Node，起一个独立会话）
能做什么：读写工作区文件、跑命令、搜索、多步任务
不能做什么：写工作区之外的文件（默认 workspace-write，越界 fail-closed）
调用方式：dsh headless --json --session-id <id> "任务文本"
典型耗时：简单问答 5~7 秒；带工具任务 11~14 秒；续接 5 秒
成本：每次约 7k tokens（含缓存），走 deepseek-official
权限要求：需要 DEEPSEEK_API_KEY 环境变量；默认 workspace-write
失败表现：exit 恒为 0；成败看 final.reason 和 text；权限不足时 text 里说明「需要审批但无通道」
```

### dsh-pet HTTP 路由

```text
名称：dsh-pet
类型：远程 HTTP（挂在 DSH webServer 上）
能做什么：说话、气泡、表情动作、待办提醒、语音
不能做什么：不做业务判断，不读写文件
调用方式：POST http://127.0.0.1:<dsh-web-port>/dsh-pet-7340/chat
         POST .../dsh-pet-7340/whisper（碎碎念）
         POST .../dsh-pet-7340/broadcast（广播）
典型耗时：毫秒级
成本：零 token（除非走 chat 模型）
权限要求：本机回环；路由是否要认证待验证
失败表现：HTTP 4xx/5xx；端口不对时连接失败
```

### butler notify（toast）

```text
名称：butler notify
类型：本地（PowerShell 调 WinRT）
能做什么：弹系统通知（右下角）
不能做什么：不做富交互
调用方式：butler 内部 notify.js，showToast({title, message})
典型耗时：毫秒级触发
权限要求：无
失败表现：静默失败（onError 回调）
```

### behavior-collector（被动，不是下属）

```text
名称：behavior-collector
类型：被动常驻
能做什么：采集窗口/应用/浏览器/点击事件，写 events.db
不能做什么：不做分析、不响应指令
说明：Kotana 不派它活，它是数据源
```

## 派活选择规则

先按任务类型分流，再按耗时和能力边界筛选：

| 任务 | 派给 | 理由 |
| --- | --- | --- |
| 查某段时间在干什么 | butler range | 本地只读，秒级 |
| 生成日报 / 导入记忆 | butler daily / memory | 现成命令 |
| 读写文件、跑命令、多步操作 | dsh headless | 只有它会执行 |
| 说一句话 / 提醒用户 | dsh-pet 路由 + butler notify | 双出口，轻量 |
| 定时任务 | butler（生成）+ dsh-pet（说） | 不需要模型判断时别开模型 |

硬规则：

1. 能本地 CLI 解决的不派 headless（省 token、省时间）。
2. 需要「判断」而不是「执行」时，Kotana 自己用模型判断，不派出去。
3. 一个任务只派给一个下属，不许并行拆活（当前阶段）。
4. 派给 headless 的任务必须显式带工作目录。

## 未决

- dsh-pet 路由的端口发现方式（写死？从 DSH 配置读？）——待验证。
- 是否允许 headless 在多个目录工作（`--add-dir`）——默认不开。
