/**
 * 认知分级与预算网关端口。
 */
import type {
  BudgetConfig,
  BudgetStatusSnapshot,
  BudgetWaterline,
  UpdateBudgetConfigInput,
} from "usage-metering";
import type {
  CognitionLevel,
  CognitionProfile,
  LocalCognitionLevel,
  ModelRole,
} from "../domain/cognition.js";
import type { Provider } from "./provider.js";

/** 单个模型角色的路由视图。 */
export interface CognitionRoleRoute {
  readonly role: ModelRole;
  readonly label: string;
  readonly provider: string;
  /** 当前实际生效的模型名（空表示等待配置主模型）。 */
  readonly model: string | null;
  /** 显式配置的覆写模型；未配置时为 null，表示跟随主模型。 */
  readonly configuredModel: string | null;
}

/** 认知模型路由整体视图。 */
export interface CognitionRoutingView {
  readonly defaultProvider: string;
  readonly defaultModel: string | null;
  readonly roles: readonly CognitionRoleRoute[];
}

/** 更新模型角色路由的输入（传 null 或空串表示清空覆写，回退主模型）。 */
export type UpdateCognitionRoutingInput = Readonly<
  Partial<Record<ModelRole, string | null>>
>;

/** 各认知等级累计调用计数。 */
export interface CognitionLevelCounters {
  readonly L0: number;
  readonly L1: number;
  readonly L2: number;
  readonly L3: number;
  readonly L4: number;
}

/** 最近一次网络/超时错误摘要。 */
export interface CognitionNetworkErrorView {
  readonly at: string;
  readonly message: string;
  readonly level: CognitionLevel;
  readonly model: string;
}

/** 网关综合状态快照（供控制面与值班台展示）。 */
export interface CognitionGatewayStatus {
  readonly paused: boolean;
  readonly budget: BudgetStatusSnapshot;
  readonly routing: CognitionRoutingView;
  readonly counters: CognitionLevelCounters;
  readonly blockedByBudgetCount: number;
  readonly blockedByPauseCount: number;
  readonly lastNetworkError: CognitionNetworkErrorView | null;
}

/** 无副作用访问预检结果。 */
export interface CognitionAccessCheck {
  readonly allowed: boolean;
  readonly waterline: BudgetWaterline;
  readonly code?: "BUDGET_EXHAUSTED" | "BUDGET_THROTTLED" | "AUTONOMOUS_PAUSED";
  readonly reason?: string;
}

/** 认知分级与预算网关端口（直接兼容 Provider，可无缝注入全链路）。 */
export interface CognitionGateway extends Provider {
  /** 执行纯本地零 API 认知计算（L0 / L1），不受预算耗尽或暂停阻断。 */
  runLocal<T>(level: LocalCognitionLevel, task: () => T): T;
  /** 无副作用预检某次认知画像当前是否允许执行。 */
  evaluateAccess(profile: CognitionProfile, estimatedAmount?: number): Promise<CognitionAccessCheck>;
  /** 获取网关完整状态快照（月度水位、分项消耗、路由与暂停状态）。 */
  getStatus(): Promise<CognitionGatewayStatus>;
  /** 读取当前月度预算配置。 */
  getBudgetConfig(): Promise<BudgetConfig>;
  /** 更新月度预算配置并持久化。 */
  updateBudgetConfig(input: UpdateBudgetConfigInput): Promise<BudgetConfig>;
  /** 读取模型角色路由配置。 */
  getModelRouting(): CognitionRoutingView;
  /** 更新模型角色路由并持久化（不存任何密钥）。 */
  updateModelRouting(patch: UpdateCognitionRoutingInput): Promise<CognitionRoutingView>;
}
