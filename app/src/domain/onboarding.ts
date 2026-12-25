/**
 * 首次使用引导的状态模型。
 *
 * 这里只描述「引导走到哪一步」，不承载业务事实：每一步是否真正完成，
 * 由 OnboardingService 在读取时用真实检测校正（Provider 是否可用、
 * agent 是否安装、QQ 是否绑定、是否已经成功聊过一句）。
 *
 * 该状态只用于引导，不参与任务执行、权限判断或会话选择。
 */

/** 引导步骤。`agent` 与 `qq` 是可选步骤，允许跳过。 */
export type OnboardingStepKey = "provider" | "agent" | "qq" | "firstChat";

/** 单个步骤的状态。`done` 只来自真实检测，不会因为用户点过按钮就写入。 */
export type OnboardingStepStatus = "pending" | "done" | "skipped";

/** 四个步骤的状态表。 */
export type OnboardingSteps = Record<OnboardingStepKey, OnboardingStepStatus>;

/** 各步骤的真实检测结果。 */
export interface OnboardingDetected {
  /** Provider 是否已配置可用的凭据。 */
  readonly provider: boolean;
  /** 是否已安装可真实调用的 agent。 */
  readonly agent: boolean;
  /** QQ 是否已完成绑定。 */
  readonly qq: boolean;
  /** 是否已经成功完成过一轮聊天。 */
  readonly firstChat: boolean;
}

/** 落盘的引导状态文件（`<dataDir>/onboarding.json`）。 */
export interface OnboardingStateDocument {
  readonly schemaVersion: 1;
  readonly steps: OnboardingSteps;
  /** 用户点过「稍后再说」；重启后不再自动弹出。 */
  readonly dismissed: boolean;
  readonly updatedAt: string;
}

/** 对外展示的引导状态：文件状态 + 实时校正后的步骤。 */
export interface OnboardingStatusView {
  readonly schemaVersion: 1;
  readonly steps: OnboardingSteps;
  readonly detected: OnboardingDetected;
  readonly dismissed: boolean;
  /** 是否已经写入过引导状态（文件存在）；用来区分新用户与老用户。 */
  readonly started: boolean;
  /** 必需的 Provider 与第一句都已完成。 */
  readonly completed: boolean;
  readonly updatedAt: string;
}

/** 步骤顺序；界面按这个顺序展示。 */
export const ONBOARDING_STEP_KEYS: readonly OnboardingStepKey[] = [
  "provider",
  "agent",
  "qq",
  "firstChat",
];

/** 允许用户手动跳过或恢复的步骤；其余步骤只由真实检测决定。 */
export const ONBOARDING_OPTIONAL_STEPS: readonly OnboardingStepKey[] = [
  "agent",
  "qq",
];

/** 空步骤表。 */
export function emptyOnboardingSteps(): OnboardingSteps {
  return {
    provider: "pending",
    agent: "pending",
    qq: "pending",
    firstChat: "pending",
  };
}

/** 创建一个新的引导状态文件。 */
export function createOnboardingState(now: string): OnboardingStateDocument {
  return {
    schemaVersion: 1,
    steps: emptyOnboardingSteps(),
    dismissed: false,
    updatedAt: now,
  };
}

/** 校验落盘文件的最小结构；损坏时由调用方显式报错。 */
export function isOnboardingStateDocument(
  value: unknown,
): value is OnboardingStateDocument {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;
  const steps = record["steps"];

  return (
    record["schemaVersion"] === 1 &&
    typeof record["dismissed"] === "boolean" &&
    typeof record["updatedAt"] === "string" &&
    isOnboardingSteps(steps)
  );
}

/** 校验步骤表。 */
function isOnboardingSteps(value: unknown): value is OnboardingSteps {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;

  return ONBOARDING_STEP_KEYS.every((key) => isStepStatus(record[key]));
}

/** 校验单个步骤状态。 */
export function isStepStatus(value: unknown): value is OnboardingStepStatus {
  return value === "pending" || value === "done" || value === "skipped";
}

/** 校验步骤名。 */
export function isOnboardingStepKey(
  value: unknown,
): value is OnboardingStepKey {
  return (
    value === "provider" ||
    value === "agent" ||
    value === "qq" ||
    value === "firstChat"
  );
}
