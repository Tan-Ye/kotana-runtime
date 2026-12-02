/** 模型 Provider 的通用运行配置，不包含任何供应商 SDK 类型。 */
export interface ProviderConfig {
  /** Provider 的稳定标识，例如 fake 或 deepseek。 */
  readonly provider: string;
  /** 供应商使用的模型名称。 */
  readonly model?: string;
  /** 供应商认证密钥；不写入 Runtime 数据文件。 */
  readonly apiKey?: string;
  /** 供应商 API 地址或本地模型服务地址。 */
  readonly baseUrl?: string;
  /** 单次 Provider 请求的超时时间，单位为毫秒。 */
  readonly timeoutMs: number;
  /** 初始请求失败后最多重试的次数，默认由配置解析层提供。 */
  readonly maxRetries?: number;
  /** 重试前的基础等待时间，单位为毫秒；实际等待按指数退避增长。 */
  readonly retryDelayMs?: number;
  /** 时间窗口内允许发起的请求数；0 表示不启用限流。 */
  readonly rateLimitMaxRequests?: number;
  /** Provider 限流时间窗口，单位为毫秒。 */
  readonly rateLimitWindowMs?: number;
}
