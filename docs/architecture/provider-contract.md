# Provider 接口约定

## 目标

Provider 是模型供应商与 Kotana Runtime 之间的边界。
Runtime 只依赖 `Provider` 接口和规范化数据类型，不直接依赖 DeepSeek 或其他供应商 SDK。

## Provider 配置

Provider 的通用运行配置由 `ProviderConfig` 表示，当前支持以下字段：

- `provider`：Provider 稳定标识
- `model`：模型名称
- `apiKey`：认证密钥，仅保存在进程内；不会写入会话、记忆、任务或运行日志
- `baseUrl`：API 或本地模型服务地址
- `timeoutMs`：请求超时时间
- `maxRetries`：网络或临时 HTTP 错误的最大重试次数
- `retryDelayMs`：指数退避的基础等待时间
- `rateLimitMaxRequests`：限流窗口内允许的最大请求数，0 表示不限制
- `rateLimitWindowMs`：限流窗口大小

配置可以通过 `loadProviderConfig()` 从环境变量解析：`KOTANA_PROVIDER`、`KOTANA_MODEL`、`KOTANA_API_KEY`、`KOTANA_BASE_URL`、`KOTANA_PROVIDER_TIMEOUT_MS`、`KOTANA_PROVIDER_MAX_RETRIES`、`KOTANA_PROVIDER_RETRY_DELAY_MS`、`KOTANA_PROVIDER_RATE_LIMIT_MAX_REQUESTS` 和 `KOTANA_PROVIDER_RATE_LIMIT_WINDOW_MS`。`validateProviderConfig()` 会在 Runtime 边界校验并复制配置，设置面板未来可以直接调用 `createRuntime({ providerConfig })` 注入。当前未注入真实适配器时，只有 `fake` 可以作为默认 Provider；其他标识会显式报错。

## 请求

`ProviderRequest` 当前包含：

- `messages`：Kotana 的规范化消息
- `tools`：工具定义（协议字段保留，当前 Runtime 不再传；工具调度已在瘦身第 2 批移除）
- `temperature`：生成随机性提示
- `maxTokens`：输出长度提示
- `metadata`：调用关联信息
- `signal`：可选的取消信号

Provider 可以忽略无法映射到自身 API 的可选字段，但不能改变领域消息的语义。

## 响应

`ProviderResponse` 当前包含：

- `content`：模型文本内容
- `toolCalls`：规范化的工具调用（协议字段保留，当前 Runtime 不消费）
- `finishReason`：本轮结束原因
- `usage`：可选的 token 统计
- `providerMetadata`：可选的供应商附加信息

只有工具调用时，`content` 才允许为空字符串。

## 工具调用（已停用）

Provider 协议层仍保留 `tools` 与 `toolCalls` 类型，DeepSeek 适配器也仍能解析它们；但 Runtime 侧已不再启用工具循环，也不再传 `tools`。

需要读写文件或跑命令时，走派活：`StewardService` → `DshHeadlessExecutor` → `dsh headless`，由下属自己带沙箱与 fail-closed 策略，见 [steward-orchestration.md](steward-orchestration.md)。

Provider 不得直接访问文件、执行命令或修改任务状态。DeepSeek 适配器只负责 HTTP 协议转换。

## 错误原则

- 网络错误、认证错误、限流错误应由具体适配器转换为统一错误类型。
- Provider 适配器不得把供应商 SDK 错误对象泄漏到领域层。
- Provider 返回的数据格式错误时应显式失败，不应静默生成错误消息。

## 版本原则

Provider 接口属于 Runtime 内部端口。
如果后续协议发生不兼容变化，应通过接口版本或迁移适配器处理，而不是让供应商字段直接扩散到领域模型。

## 流式响应

Provider 可以实现可选的 `stream()` 方法，返回模型无关的异步事件流：

- `text.delta`：文本增量
- `tool-call.delta`：工具调用增量（协议保留，当前 Runtime 不消费）
- `completed`：聚合后的完整响应

DeepSeek 适配器通过 SSE 解析流式文本和工具调用。流式响应一旦产生增量，
不会自动重试，避免重复输出；请求仍然受超时和限流保护。

## 嵌入 Provider

记忆检索需要「把文本变成向量」的能力，这个能力同样被抽象成端口，而不是直接写在排序器里：

- `EmbeddingProvider.embed({ inputs })`：返回与输入等长同序的向量数组；
- 当前唯一适配器是 `SiliconFlowEmbeddingProvider`，请求 `${baseUrl}/embeddings`，默认 `baseUrl` 为 `https://api.siliconflow.cn/v1`、模型为 `BAAI/bge-m3`；
- 适配器自己处理分批（每批 32 条）、超时、429/5xx 重试和错误正文截断，上层只处理「最终失败」；
- 默认关闭，只有显式设置 `KOTANA_EMBEDDING_PROVIDER=siliconflow` 才会启用；缺少 `KOTANA_EMBEDDING_API_KEY` 时启动即报错，而不是静默退回本地排序。

相关环境变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `KOTANA_EMBEDDING_PROVIDER` | 空（关闭） | 目前只接受 `siliconflow`；`none/off/false/0` 视为关闭 |
| `KOTANA_EMBEDDING_API_KEY` | 无 | 启用时必须提供，只存在于进程内 |
| `KOTANA_EMBEDDING_BASE_URL` | `https://api.siliconflow.cn/v1` | 兼容 OpenAI 协议的地址 |
| `KOTANA_EMBEDDING_MODEL` | `BAAI/bge-m3` | 嵌入模型名称 |

更换供应商时新增一个实现 `EmbeddingProvider` 的适配器，并在 `createRuntime` 的 `memoryRanker` 装配处替换即可，应用层与界面无感知。

## 当前状态

已完成：

- Provider 接口、取消信号和流式事件类型
- Provider 配置校验、重试和限流配置
- FakeProvider 离线流式适配器
- DeepSeek 非流式和 SSE 流式适配器
- Provider 请求限流器

尚未完成：

- 流式响应与 Runtime 会话消息的实时 UI 推送
- RuntimeService 已接入文本流式输出；工具调用循环已移除，不再有多轮工具继续生成
- Provider 全局并发配额和供应商级动态限流

