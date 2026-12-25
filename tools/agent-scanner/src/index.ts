import { invokeAgent } from "./invoke.ts";
import type { AgentInvokeResult, InvokeOptions } from "./invoke.ts";
import { scan as scanAgents } from "./scan.ts";
import type { AgentScanResult, ScanOptions } from "./scan.ts";
import { inspectAgentHealth } from "./health.ts";
import type { AgentHealthOptions, AgentHealthResult } from "./health.ts";

export type {
  AgentHealthItem,
  AgentHealthOptions,
  AgentHealthResult,
  AgentHealthState,
  AgentVersionRequirement,
} from "./health.ts";
export {
  AGENT_HEALTH_LABELS,
  DEFAULT_AGENT_HEALTH_REQUIREMENTS,
  compareVersions,
  deriveAgentHealth,
  formatAgentHealthReport,
  inspectAgentHealth,
  isAuthText,
} from "./health.ts";
export type {
  AgentConnectionInfo,
  AgentScanItem,
  AgentScanResult,
  CliAgentDefinition,
  DesktopAppDefinition,
  DetectCliAgentsOptions,
  DetectDesktopAppsOptions,
  DetectLocalServicesOptions,
  LocalServiceDefinition,
  PathOptions,
  ScanOptions,
  ServiceFlavor,
  VersionRunner,
  WindowsAppRef,
} from "./scan.ts";
export type {
  AgentInvokeResult,
  InvokeOptions,
  InvokeSpec,
  ParseOutput,
  ProcessResult,
} from "./invoke.ts";
export { UnsupportedAgentError } from "./invoke.ts";

/**
 * agent 检测与真实调用的库 API。
 *
 * 调用方通过 `new AgentScanner()` 创建实例后调用 `scan()` 或 `invoke()`；
 * 进程入口在 `./entry`（src/main.ts），两者共享同一套实现。导入本模块不会
 * 执行扫描，也不会发起真实调用。
 */
export class AgentScanner {
  /**
   * 扫描本机 agent、桌面客户端与本地模型服务。
   *
   * @param options 是否探测服务、超时、环境与注入项。
   * @returns 结构化扫描结果。
   */
  async scan(options: ScanOptions = {}): Promise<AgentScanResult> {
    return scanAgents(options);
  }

  /**
   * 巡检本机已接入 agent 的健康状态。
   *
   * 只检查安装、连接、可调用性与版本，不发起模型对话。
   *
   * @param options 扫描参数、版本要求与目标过滤。
   * @returns 可复用的健康结论。
   */
  async health(options: AgentHealthOptions = {}): Promise<AgentHealthResult> {
    return inspectAgentHealth(options);
  }

  /**
   * 真实调用一次 agent。
   *
   * 会消耗模型额度或创建会话，调用方必须先取得用户确认。
   *
   * @param id agent id。
   * @param options 文本、超时与环境。
   * @returns 可序列化的调用结果；agent 业务失败用 `ok:false` 表达。
   */
  async invoke(
    id: string,
    options: InvokeOptions = {},
  ): Promise<AgentInvokeResult> {
    return invokeAgent(id, options);
  }
}
