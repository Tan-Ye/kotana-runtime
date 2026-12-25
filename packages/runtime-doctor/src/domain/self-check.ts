/**
 * 自检领域模型。
 *
 * 自检结果是可持久化、可展示的稳定事实：每项包含结论、摘要与修复建议。
 * 这里不依赖文件系统、网络或具体运行时，只描述结构与整体判定规则。
 */

/** 单项自检结论。 */
export type SelfCheckStatus = "pass" | "warn" | "fail";

/** 整体自检结论。 */
export type SelfCheckOverall = SelfCheckStatus;

/** 自检结果结构版本。 */
export const SELF_CHECK_SCHEMA_VERSION = 1;

/** 结果类型标识，用于区分持久化文件。 */
export const SELF_CHECK_TYPE = "self-check";

/** 单个检查项。 */
export interface SelfCheckCheck {
  /** 稳定 id；界面与测试按它定位。 */
  readonly id: string;
  /** 中文标题。 */
  readonly title: string;
  readonly status: SelfCheckStatus;
  /** 一句话结论。 */
  readonly summary: string;
  /** 可操作的修复建议；pass 时省略。 */
  readonly remediation?: string;
  /** 结构化细节；不得包含密钥或正文。 */
  readonly details?: Readonly<Record<string, unknown>>;
  /** 该项失败是否阻塞启动。 */
  readonly blocking: boolean;
}

/** 一次完整自检结果。 */
export interface SelfCheckResult {
  readonly schemaVersion: typeof SELF_CHECK_SCHEMA_VERSION;
  readonly type: typeof SELF_CHECK_TYPE;
  /** 检查时间（ISO）。 */
  readonly checkedAt: string;
  readonly overall: SelfCheckOverall;
  /** 是否存在阻塞项失败。 */
  readonly blocking: boolean;
  readonly checks: readonly SelfCheckCheck[];
}

/** 单个探针结论；由应用层包装成检查项。 */
export interface ProbeResult {
  readonly status: SelfCheckStatus;
  readonly summary: string;
  readonly remediation?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

/** 一个 agent 的自检输入；不包含凭据。 */
export interface AgentSelfCheckInput {
  readonly id: string;
  readonly name: string;
  /** 与 agents-service 的卡片状态一致。 */
  readonly status: "missing" | "needs_login" | "available" | "error";
  readonly version?: string;
  readonly loginHint?: string;
}

/** Provider 的自检输入；不包含 API Key。 */
export interface ProviderSelfCheckInput {
  readonly provider: string;
  readonly model: string | null;
  /** fake 或已配置真实 Key 时为 true。 */
  readonly configured: boolean;
}

/**
 * 一次自检可用的环境快照。
 *
 * 由宿主装配层收集；自检服务不在内部读取环境变量或进程信息，
 * 这样测试可以完整控制每个分支。
 */
export interface SelfCheckEnvironment {
  readonly checkedAt: string;
  readonly dataDir: string;
  readonly installDir: string;
  readonly environment: string;
  readonly appVersion: string;
  /** Tauri 壳版本；读取不到时为 null。 */
  readonly shellVersion: string | null;
  readonly provider: ProviderSelfCheckInput;
  readonly agents: readonly AgentSelfCheckInput[];
  /** 实际检查的模型目录；未配置且默认目录不存在时仍会给出默认路径。 */
  readonly modelDir: string;
  /** 模型目录是否由用户显式配置。 */
  readonly modelDirConfigured: boolean;
  readonly platform: string;
  readonly nodeVersion: string;
}

/**
 * 汇总检查项的整体结论。
 *
 * 只要存在 fail 就是 fail；否则存在 warn 就是 warn；全部 pass 才是 pass。
 */
export function summarizeOverall(
  checks: readonly SelfCheckCheck[],
): SelfCheckOverall {
  if (checks.some((check) => check.status === "fail")) {
    return "fail";
  }
  if (checks.some((check) => check.status === "warn")) {
    return "warn";
  }
  return "pass";
}

/** 是否至少有一个阻塞项失败。 */
export function hasBlockingFailure(
  checks: readonly SelfCheckCheck[],
): boolean {
  return checks.some(
    (check) => check.blocking && check.status === "fail",
  );
}

/** 判断未知值是否为一条自检结果。 */
export function isSelfCheckResult(value: unknown): value is SelfCheckResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;

  return (
    record["schemaVersion"] === SELF_CHECK_SCHEMA_VERSION &&
    record["type"] === SELF_CHECK_TYPE &&
    typeof record["checkedAt"] === "string" &&
    isStatus(record["overall"]) &&
    typeof record["blocking"] === "boolean" &&
    Array.isArray(record["checks"]) &&
    record["checks"].every(isSelfCheckCheck)
  );
}

/** 判断未知值是否为一个检查项。 */
function isSelfCheckCheck(value: unknown): value is SelfCheckCheck {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;

  return (
    typeof record["id"] === "string" &&
    typeof record["title"] === "string" &&
    isStatus(record["status"]) &&
    typeof record["summary"] === "string" &&
    typeof record["blocking"] === "boolean" &&
    (record["remediation"] === undefined ||
      typeof record["remediation"] === "string")
  );
}

/** 判断未知值是否为自检状态。 */
function isStatus(value: unknown): value is SelfCheckStatus {
  return value === "pass" || value === "warn" || value === "fail";
}

/** 把自检结果渲染成多行可读报告，供 CLI / 日志输出。 */
export function formatSelfCheckReport(result: SelfCheckResult): string {
  const lines = [
    `Kotana 启动自检：${statusLabel(result.overall)}（${result.checkedAt}）`,
  ];

  for (const check of result.checks) {
    lines.push(`- [${statusLabel(check.status)}] ${check.title}：${check.summary}`);
    if (check.status !== "pass" && check.remediation) {
      lines.push(`  修复：${check.remediation}`);
    }
  }

  if (result.blocking) {
    lines.push("存在阻塞项失败：请先按上面的建议处理，再重新启动 Kotana。");
  }

  return lines.join("\n");
}

/** 状态中文文案。 */
export function statusLabel(status: SelfCheckStatus): string {
  switch (status) {
    case "pass":
      return "通过";
    case "warn":
      return "警告";
    case "fail":
      return "失败";
  }
}
