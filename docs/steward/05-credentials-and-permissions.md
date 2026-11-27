# 05 凭据与权限

派活涉及两件敏感事：凭据从哪来，危险操作怎么管。这一份把边界写死。

## 凭据

### 现状（实测）

- dsh headless 是独立 profile（`C:\Users\ty263\.dsh\profiles\headless`），**读不到 GUI 会话的凭据**。
- 不配置时报错：`MISSING_CREDENTIAL: llm-deepseek: no API key for provider route "deepseek-official"`。
- 可用的 key 存在全局凭据文件 `C:\Users\ty263\.dsh\.credentials.yaml` 的 `refs.DEEPSEEK_API_KEY`（明文）。
- 拿到 key 后 export `DEEPSEEK_API_KEY`，headless 正常工作。

### 规则

1. **禁止把 key 写进代码、文档、工单、日志。** 工单里只写「需要模型凭据」，不传值。
2. Kotana 派活时从环境变量继承，或从 DSH 的凭据服务读取；读不到就按「需要授权」向上报，不要猜。
3. 任何错误信息、汇报文本里出现 `sk-` 开头的字符串，都视为泄露，要清理。
4. 定期轮换 key 时，只改凭据文件，不改代码。

### 待办

- 让 headless profile 复用 DSH 凭据服务（而不是靠 export）——需要确认 DSH 的 credentials 服务是否支持 profile 间共享。
- Kotana 的凭据获取路径要写成接口，不要散落在各处。

## 权限

### 默认姿态

- dsh headless 默认 `workspace-write`：可读写工作区（`D:\code-tasks`），可跑命令。
- 越界操作（写工作区外、提权）触发沙箱升级，**headless 没有审批通道，直接 fail-closed**。
- 实测原文：`sandbox escalation to "danger-full-access" requires approval, but no approval channel is available`。
- 结论：**默认状态是安全的**，危险操作会失败而不是悄悄成功。

### 危险操作清单

以下操作 Kotana 不得直接派发，必须先问用户：

- 写工作区之外的任何路径
- 删除文件或目录
- 修改系统配置（注册表、计划任务、环境变量）
- 联网发送（发消息、发邮件、提交表单）
- 安装/卸载软件或依赖
- 任何涉及凭据、密码、个人数据导出的操作

### 授权流程

```text
下属报告「需要授权」
   │
   ▼
Kotana 判定是否真需要（能换方式就换方式，不轻易升级）
   │
   ├─ 能换：改用工作区内路径 / 换一个安全方案，重新派活
   │
   └─ 不能换：向上报「需要授权 + 具体动作 + 影响范围」
        │
        ▼
     用户点头 → Kotana 用 --permission-mode 指定更高预设重派
     用户拒绝 → 标记任务失败，汇报「已取消」
```

规则：

- 用户点头只对**这一张工单**有效，不构成长期授权。
- 每次提权都要单独确认，不许「记住了以后都行」。
- 提权后仍限定在工作目录与具体动作，不给全盘权限。

### 审批通道

- 当前 headless 没有审批通道，提权命令会失败，Kotana 只能靠「重新派发时指定权限预设」。
- 如果未来 DSH 支持 headless 审批回传，Kotana 可以作为中间人把审批请求转给用户——但这条能力**未验证**，不在当前契约内。

## 沙箱与工作目录

- 工作区固定：`D:\code-tasks`。
- 子项目：`ty-toolbox\butler`（分析器）、`ty-toolbox\behavior-collector`（采集器）、`kotana-runtime`（管家本体）。
- 不允许 `--add-dir` 扩展目录，除非用户明确要求。

## 日志与留痕

- 每次派活记录：任务 id、下属、命令、开始/结束时间、结果分类、是否提权。
- 不记录：凭据值、文件内容全文、聊天正文。
- 留痕用于事后复盘「哪类活经常失败」，不是监控用户。

## 未决

- headless 的模型选择（当前 deepseek-official）是否要按任务类型切换——暂不切。
- 是否允许 headless 在 `danger-full-access` 下跑**只读**任务（比如读 C 盘某目录）——暂不允许，先只用 workspace-write。
