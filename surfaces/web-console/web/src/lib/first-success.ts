/**
 * 「第一次成功」的纯前端逻辑。
 *
 * 场景来自能力视图，已经按真实执行者状态过滤；这里只负责再按模型服务是否
 * 就绪做一次门禁，并把执行阶段、耗时、产物与记忆提示整理成组件直接可用的形状。
 */
import type {
  ActionableError,
  CapabilitiesView,
  CapabilityExampleView,
  CapabilityScenarioView,
  DispatchArtifact,
  DispatchRecord,
  MemoryWriteHint,
} from "./types";

/** 模型服务未就绪时，聊天也无法完成，不应展示可点击场景。 */
const CHAT_SCENARIO: CapabilityScenarioView = {
  id: "chat.intro",
  title: "先聊一句，确认链路通了",
  prompt: "你好，第一次见面，介绍一下你能帮我做什么",
  capability: "chat",
  capabilityLabel: "聊天",
  executorId: "kotana",
  executorName: "Kotana 自己做",
  etaLabel: "通常几秒内",
  recommended: false,
};

/** 旧版主程序没有 scenarios 时，从可用示例推导；不可用示例会被丢弃。 */
export function firstSuccessScenarios(
  capabilities: CapabilitiesView | null,
  providerReady: boolean,
): readonly CapabilityScenarioView[] {
  if (!providerReady || capabilities === null) {
    return [];
  }

  const source = capabilities.scenarios ?? examplesToScenarios(capabilities.examples);
  const withChat = source.some((scenario) => scenario.id === CHAT_SCENARIO.id)
    ? source
    : [...source, CHAT_SCENARIO];

  return withChat.map((scenario, index) => ({
    ...scenario,
    recommended: index === 0,
  }));
}

/** 当前输入对应的场景；没有匹配时返回 null。 */
export function scenarioForText(
  text: string,
  scenarios: readonly CapabilityScenarioView[],
): CapabilityScenarioView | null {
  const normalized = text.trim();
  if (normalized === "") {
    return null;
  }

  return scenarios.find((scenario) => scenario.prompt.trim() === normalized) ?? null;
}

/** 点击场景后真正发送的文本；单独导出便于测试「点对了链路」。 */
export function scenarioRunText(scenario: CapabilityScenarioView): string {
  return scenario.prompt;
}

/** 执行阶段的展示信息。 */
export interface ExecutionStage {
  readonly phase: "approval" | "routing" | "running";
  /** 正在做什么。 */
  readonly action: string;
  /** 派给了谁，或正在派给谁。 */
  readonly executor: string;
  /** 大概还要多久。 */
  readonly eta: string;
}

/**
 * 根据已用时间与场景描述阶段。
 *
 * 两秒内显示「正在识别执行者」，之后显示实际接单者；等待审批时优先展示审批。
 * 耗时只给范围，不伪造进度百分比。
 */
export function executionStage(
  scenario: CapabilityScenarioView | null,
  elapsedMs: number,
  approvalPending = false,
): ExecutionStage {
  if (approvalPending) {
    return {
      phase: "approval",
      action: "等你在审批卡里确认",
      executor: "Kotana 自己做",
      eta: "确认后继续",
    };
  }

  if (scenario === null) {
    return {
      phase: "routing",
      action: "正在理解这句话并判断执行者",
      executor: "Kotana 正在派活",
      eta: "通常几秒内开始执行",
    };
  }

  const executor =
    scenario.executorId === "kotana"
      ? "Kotana 自己做"
      : `派活给 ${scenario.executorName}`;

  if (elapsedMs < 2_000) {
    return {
      phase: "routing",
      action: "正在识别任务与执行者",
      executor,
      eta: scenario.etaLabel,
    };
  }

  return {
    phase: "running",
    action: `正在${scenario.capabilityLabel}`,
    executor,
    eta: scenario.etaLabel,
  };
}

/** 结果耗时：优先用派生字段，其次用生命周期首尾时间差。 */
export function dispatchDurationMs(record: DispatchRecord): number | undefined {
  if (record.durationMs !== undefined && Number.isFinite(record.durationMs)) {
    return Math.max(0, record.durationMs);
  }

  const times = (record.events ?? [])
    .map((event) => Date.parse(event.at))
    .filter((value) => Number.isFinite(value));
  const started = times[0] ?? Date.parse(record.createdAt);
  const ended = times[times.length - 1] ?? Date.parse(record.updatedAt);

  if (!Number.isFinite(started) || !Number.isFinite(ended) || ended < started) {
    return undefined;
  }

  return ended - started;
}

/** 失败时补齐可操作错误，避免只显示一句「失败」。 */
export function fallbackDispatchError(
  record: DispatchRecord,
): ActionableError | undefined {
  if (record.error !== undefined && record.error !== null) {
    return record.error;
  }

  if (
    record.status !== "failed" &&
    record.status !== "timed-out" &&
    record.status !== "cancelled"
  ) {
    return undefined;
  }

  const timedOut = record.status === "timed-out";
  const cancelled = record.status === "cancelled";
  const detail = record.message ?? record.conclusion ?? "";

  return {
    code: timedOut ? "EXECUTION_TIMEOUT" : "EXECUTION_FAILED",
    title: timedOut ? "任务执行超时" : cancelled ? "任务已取消" : "任务没有完成",
    message:
      detail.trim() ||
      (timedOut
        ? "执行者没有在规定时间内完成，已经被停掉。"
        : cancelled
          ? "任务在完成前被取消；如果不是你主动取消，可以重试。"
          : "接单的执行者失败了，但没有返回更多信息。"),
    retryable: true,
    actions: [
      { kind: "retry-dispatch", dispatchId: record.id },
      {
        kind: "open-view",
        view: "orders",
        orderId: record.id,
        label: "在工单中查看",
      },
    ],
    ...(detail.trim() && detail.length > 500
      ? { detail: `${detail.slice(0, 500)}…` }
      : {}),
  };
}

/** 成功结果需要展示的正文、产物、耗时与记忆提示。 */
export interface DispatchResultView {
  readonly body: string;
  readonly artifacts: readonly DispatchArtifact[];
  readonly durationMs: number | undefined;
  readonly error: ActionableError | undefined;
  readonly memories: readonly MemoryWriteHint[];
}

/** 把派活记录整理成结果卡片需要的字段。 */
export function buildDispatchResult(
  record: DispatchRecord,
  memories: readonly MemoryWriteHint[] = [],
): DispatchResultView {
  return {
    body: record.message ?? record.conclusion ?? "",
    artifacts: record.artifacts ?? [],
    durationMs: dispatchDurationMs(record),
    error: fallbackDispatchError(record),
    memories,
  };
}

/** 记忆提示的一行文案。 */
export function memoryHintText(hint: MemoryWriteHint): string {
  return hint.content.trim();
}

/** 把示例话术映射成场景；只保留 available 的示例。 */
function examplesToScenarios(
  examples: readonly CapabilityExampleView[],
): readonly CapabilityScenarioView[] {
  return examples
    .filter((example) => example.available)
    .map((example) => ({
      id: example.id,
      title: example.capabilityLabel,
      prompt: example.text,
      capability: example.capability,
      capabilityLabel: example.capabilityLabel,
      executorId: example.executorId,
      executorName: example.executorName,
      etaLabel: etaFor(example.capability),
      recommended: false,
    }));
}

/** 旧版示例没有耗时字段时的兜底。 */
function etaFor(capability: string): string {
  if (capability === "app.launch" || capability === "browser.open") {
    return "通常几秒内";
  }

  if (capability === "code.dev") {
    return "通常 1–3 分钟";
  }

  if (capability === "doc.process" || capability === "desktop.gui") {
    return "通常 1–2 分钟";
  }

  return "通常几分钟内";
}
