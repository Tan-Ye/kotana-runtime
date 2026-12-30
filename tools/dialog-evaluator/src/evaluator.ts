import { DialogEvaluatorError } from "./errors.ts";

/** 默认固定基准时间，保证多轮历史消息时间戳稳定可复现。 */
const DEFAULT_BASE_TIME = "2026-12-01T09:00:00.000Z";

/** 默认相邻历史消息的时间间隔（毫秒）。 */
const DEFAULT_STEP_MS = 60_000;

/** 场景里的单条历史消息。 */
export interface DialogHistoryMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
}

/** 带单调时间戳的消息。 */
export interface DialogMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly createdAt: string;
}

/** 提示词与回答断言规则。 */
export interface DialogAssertions {
  readonly promptExpect?: readonly string[];
  readonly promptForbid?: readonly string[];
  readonly answerExpectAny?: readonly string[];
  readonly answerForbid?: readonly string[];
}

/** 通用对话评测场景定义（与具体宿主领域模型解耦）。 */
export interface DialogScenario extends DialogAssertions {
  readonly id: string;
  readonly title: string;
  readonly category: string;
  readonly note?: string;
  readonly history?: readonly DialogHistoryMessage[];
  readonly input: string;
  readonly systemPrompt?: string;
  readonly precomputedAnswer?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/** 单项断言检查结果。 */
export interface DialogCheckResult {
  readonly checked: boolean;
  readonly passed: boolean;
  readonly hits: readonly string[];
  readonly misses: readonly string[];
}

/** 单个场景的评测结果。 */
export interface DialogScenarioResult {
  readonly id: string;
  readonly title: string;
  readonly category: string;
  readonly note: string;
  readonly promptChecked?: boolean;
  readonly promptPassed: boolean;
  readonly promptMisses: readonly string[];
  readonly answer?: string;
  readonly answerChecked?: boolean;
  readonly answerPassed?: boolean;
  readonly answerMisses?: readonly string[];
  readonly answerHits?: readonly string[];
  readonly error?: string;
  readonly durationMs?: number;
}

/** 统一场景状态标签（EVAL-003）。 */
export type DialogScenarioStatus =
  | "ERROR"
  | "PASS"
  | "PARTIAL"
  | "FAIL"
  | "SKIP"
  | "提示通过"
  | "提示失败"
  | "缺失";

/** 评测报告汇总统计（EVAL-001 / EVAL-004）。 */
export interface DialogSummaryStats {
  readonly total: number;
  readonly promptChecked: number;
  readonly promptPassed: number;
  readonly promptSkipped: number;
  readonly answerChecked: number;
  readonly answerPassed: number;
  readonly answerSkipped: number;
  readonly errors: number;
}

/** 单次对话评测报告（带 schemaVersion: 1）。 */
export interface DialogEvalReport {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly label: string;
  readonly mode: "live" | "prompt-only";
  readonly provider?: string;
  readonly model?: string;
  readonly reason?: string;
  readonly summary: DialogSummaryStats;
  readonly results: readonly DialogScenarioResult[];
}

/** 两次评测对比中的单场景行。 */
export interface DialogComparisonRow {
  readonly id: string;
  readonly title: string;
  readonly beforeStatus: DialogScenarioStatus;
  readonly afterStatus: DialogScenarioStatus;
  readonly change: "变好" | "变差" | "无变化";
}

/** 两次评测对比报告（带 schemaVersion: 1）。 */
export interface DialogComparisonReport {
  readonly schemaVersion: 1;
  readonly beforeLabel: string;
  readonly afterLabel: string;
  readonly rows: readonly DialogComparisonRow[];
  readonly beforeSummary: DialogSummaryStats;
  readonly afterSummary: DialogSummaryStats;
}

/** DialogEvaluator 构造配置。 */
export interface DialogEvaluatorOptions {
  readonly baseTime?: string;
  readonly stepMs?: number;
}

/** 单次 evaluate() 运行配置。 */
export interface DialogEvaluateOptions {
  readonly label?: string;
  readonly buildPrompt?: (scenario: DialogScenario) => string | Promise<string>;
  readonly complete?: (input: {
    readonly scenario: DialogScenario;
    readonly systemPrompt: string;
    readonly messages: readonly DialogMessage[];
    readonly signal?: AbortSignal;
  }) => Promise<string>;
  readonly provider?: string;
  readonly model?: string;
  readonly skipReason?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly now?: () => string;
}

const STATUS_RANK: Readonly<Record<DialogScenarioStatus, number>> = {
  ERROR: 0,
  FAIL: 1,
  PARTIAL: 2,
  SKIP: 2,
  "提示失败": 1,
  "提示通过": 3,
  PASS: 3,
  "缺失": 0,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalStringArray(
  record: Record<string, unknown>,
  field: string,
  context: string,
): readonly string[] | undefined {
  const value = record[field];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new DialogEvaluatorError(
      "INVALID_SCENARIO",
      `${context} 的 ${field} 必须是字符串数组`,
    );
  }
  return [...value];
}

function hitsAny(text: string, keywords: readonly string[]): string[] {
  return keywords.filter((keyword) => text.includes(keyword));
}

function formatTimeoutError(timeoutMs: number): Error {
  return new DialogEvaluatorError("RUN_FAILED", `场景执行超时（>${timeoutMs}ms）`);
}

async function runWithTimeoutAndAbort<T>(
  operation: (signal?: AbortSignal) => Promise<T>,
  timeoutMs: number | undefined,
  outerSignal: AbortSignal | undefined,
): Promise<T> {
  if (outerSignal?.aborted) {
    throw new DialogEvaluatorError("RUN_FAILED", "评测已被外部取消");
  }

  if (timeoutMs === undefined && outerSignal === undefined) {
    return operation(undefined);
  }

  const controller = new AbortController();
  const onOuterAbort = (): void => {
    controller.abort(outerSignal?.reason ?? new DialogEvaluatorError("RUN_FAILED", "评测已被外部取消"));
  };
  outerSignal?.addEventListener("abort", onOuterAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise =
    timeoutMs === undefined
      ? undefined
      : new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const err = formatTimeoutError(timeoutMs);
            controller.abort(err);
            reject(err);
          }, timeoutMs);
        });

  const abortPromise = new Promise<never>((_, reject) => {
    controller.signal.addEventListener(
      "abort",
      () => {
        const reason = controller.signal.reason;
        reject(
          reason instanceof Error
            ? reason
            : new DialogEvaluatorError("RUN_FAILED", "评测已取消"),
        );
      },
      { once: true },
    );
  });

  try {
    const work = operation(controller.signal);
    const racers: Promise<T>[] = [work, abortPromise];
    if (timeoutPromise !== undefined) racers.push(timeoutPromise);
    return await Promise.race(racers);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    outerSignal?.removeEventListener("abort", onOuterAbort);
  }
}

/**
 * 通用对话回归评测器。
 *
 * 只依赖 Node 内置能力与显式传入的场景/回调，不持有任何宿主私有状态。
 */
export class DialogEvaluator {
  readonly baseTime: string;
  readonly baseTimeMs: number;
  readonly stepMs: number;

  constructor(options: DialogEvaluatorOptions = {}) {
    const baseTime = options.baseTime ?? DEFAULT_BASE_TIME;
    const baseTimeMs = Date.parse(baseTime);
    if (typeof baseTime !== "string" || Number.isNaN(baseTimeMs)) {
      throw new DialogEvaluatorError(
        "INVALID_ARGUMENT",
        `baseTime 不是有效的 ISO 时间字符串：${String(baseTime)}`,
      );
    }

    const stepMs = options.stepMs ?? DEFAULT_STEP_MS;
    if (!Number.isInteger(stepMs) || stepMs <= 0) {
      throw new DialogEvaluatorError(
        "INVALID_ARGUMENT",
        `stepMs 必须是正整数：${String(stepMs)}`,
      );
    }

    this.baseTime = baseTime;
    this.baseTimeMs = baseTimeMs;
    this.stepMs = stepMs;
  }

  /** 校验并规范化场景数组（要求 id 非空且唯一）。 */
  validateScenarios(input: unknown): readonly DialogScenario[] {
    let rawList: readonly unknown[];
    if (Array.isArray(input)) {
      rawList = input;
    } else if (isRecord(input) && Array.isArray(input.scenarios)) {
      rawList = input.scenarios;
    } else {
      throw new DialogEvaluatorError(
        "INVALID_SCENARIO",
        "场景文件必须是场景数组，或包含 scenarios 数组的对象",
      );
    }

    if (rawList.length === 0) {
      throw new DialogEvaluatorError("INVALID_SCENARIO", "场景列表不能为空");
    }

    const seenIds = new Set<string>();
    const scenarios: DialogScenario[] = [];

    for (let i = 0; i < rawList.length; i += 1) {
      const raw = rawList[i];
      const ctx = `场景 #${i + 1}`;
      if (!isRecord(raw)) {
        throw new DialogEvaluatorError("INVALID_SCENARIO", `${ctx} 必须是对象`);
      }

      const id = typeof raw.id === "string" ? raw.id.trim() : "";
      const title = typeof raw.title === "string" ? raw.title.trim() : "";
      const category = typeof raw.category === "string" ? raw.category.trim() : "";
      const inputText = typeof raw.input === "string" ? raw.input : "";

      if (!id) throw new DialogEvaluatorError("INVALID_SCENARIO", `${ctx} 缺少有效 id`);
      if (seenIds.has(id)) {
        throw new DialogEvaluatorError("INVALID_SCENARIO", `${ctx} 存在重复 id：${id}`);
      }
      if (!title) throw new DialogEvaluatorError("INVALID_SCENARIO", `${ctx}（${id}）缺少有效 title`);
      if (!category) throw new DialogEvaluatorError("INVALID_SCENARIO", `${ctx}（${id}）缺少有效 category`);
      if (!inputText.trim()) throw new DialogEvaluatorError("INVALID_SCENARIO", `${ctx}（${id}）缺少有效 input`);
      seenIds.add(id);

      let history: DialogHistoryMessage[] | undefined;
      if (raw.history !== undefined) {
        if (!Array.isArray(raw.history)) {
          throw new DialogEvaluatorError("INVALID_SCENARIO", `${ctx}（${id}）的 history 必须是数组`);
        }
        history = raw.history.map((item, idx) => {
          if (
            !isRecord(item) ||
            (item.role !== "user" && item.role !== "assistant") ||
            typeof item.content !== "string"
          ) {
            throw new DialogEvaluatorError(
              "INVALID_SCENARIO",
              `${ctx}（${id}）的 history[${idx}] 格式无效`,
            );
          }
          return { role: item.role, content: item.content };
        });
      }

      const promptExpect = readOptionalStringArray(raw, "promptExpect", `${ctx}（${id}）`);
      const promptForbid = readOptionalStringArray(raw, "promptForbid", `${ctx}（${id}）`);
      const answerExpectAny = readOptionalStringArray(raw, "answerExpectAny", `${ctx}（${id}）`);
      const answerForbid = readOptionalStringArray(raw, "answerForbid", `${ctx}（${id}）`);

      if (raw.systemPrompt !== undefined && typeof raw.systemPrompt !== "string") {
        throw new DialogEvaluatorError("INVALID_SCENARIO", `${ctx}（${id}）的 systemPrompt 必须是字符串`);
      }
      if (raw.precomputedAnswer !== undefined && typeof raw.precomputedAnswer !== "string") {
        throw new DialogEvaluatorError("INVALID_SCENARIO", `${ctx}（${id}）的 precomputedAnswer 必须是字符串`);
      }
      if (raw.note !== undefined && typeof raw.note !== "string") {
        throw new DialogEvaluatorError("INVALID_SCENARIO", `${ctx}（${id}）的 note 必须是字符串`);
      }
      if (raw.metadata !== undefined && !isRecord(raw.metadata)) {
        throw new DialogEvaluatorError("INVALID_SCENARIO", `${ctx}（${id}）的 metadata 必须是对象`);
      }

      scenarios.push({
        id,
        title,
        category,
        input: inputText,
        ...(raw.note === undefined ? {} : { note: raw.note }),
        ...(history === undefined ? {} : { history }),
        ...(raw.systemPrompt === undefined ? {} : { systemPrompt: raw.systemPrompt }),
        ...(raw.precomputedAnswer === undefined ? {} : { precomputedAnswer: raw.precomputedAnswer }),
        ...(promptExpect === undefined ? {} : { promptExpect }),
        ...(promptForbid === undefined ? {} : { promptForbid }),
        ...(answerExpectAny === undefined ? {} : { answerExpectAny }),
        ...(answerForbid === undefined ? {} : { answerForbid }),
        ...(raw.metadata === undefined ? {} : { metadata: raw.metadata }),
      });
    }

    return scenarios;
  }

  /** 校验并规范化评测报告（兼容历史无 schemaVersion/summary 的旧报告）。 */
  validateReport(value: unknown): DialogEvalReport {
    if (!isRecord(value) || !Array.isArray(value.results)) {
      throw new DialogEvaluatorError(
        "INVALID_REPORT",
        "不是有效的对话评测报告文件：缺少 results 数组",
      );
    }

    const results: DialogScenarioResult[] = value.results.map((item, idx) => {
      if (!isRecord(item) || typeof item.id !== "string" || typeof item.promptPassed !== "boolean") {
        throw new DialogEvaluatorError(
          "INVALID_REPORT",
          `报告 results[${idx}] 格式无效：缺少 id 或 promptPassed`,
        );
      }
      return {
        id: item.id,
        title: typeof item.title === "string" ? item.title : item.id,
        category: typeof item.category === "string" ? item.category : "",
        note: typeof item.note === "string" ? item.note : "",
        ...(typeof item.promptChecked === "boolean" ? { promptChecked: item.promptChecked } : {}),
        promptPassed: item.promptPassed,
        promptMisses: Array.isArray(item.promptMisses)
          ? item.promptMisses.filter((m): m is string => typeof m === "string")
          : [],
        ...(typeof item.answer === "string" ? { answer: item.answer } : {}),
        ...(typeof item.answerChecked === "boolean" ? { answerChecked: item.answerChecked } : {}),
        ...(typeof item.answerPassed === "boolean" ? { answerPassed: item.answerPassed } : {}),
        ...(Array.isArray(item.answerMisses)
          ? { answerMisses: item.answerMisses.filter((m): m is string => typeof m === "string") }
          : {}),
        ...(Array.isArray(item.answerHits)
          ? { answerHits: item.answerHits.filter((m): m is string => typeof m === "string") }
          : {}),
        ...(typeof item.error === "string" ? { error: item.error } : {}),
        ...(typeof item.durationMs === "number" ? { durationMs: item.durationMs } : {}),
      };
    });

    const summary = this.computeSummary(results);
    const mode = value.mode === "live" ? "live" : "prompt-only";

    return {
      schemaVersion: 1,
      generatedAt: typeof value.generatedAt === "string" ? value.generatedAt : new Date().toISOString(),
      label: typeof value.label === "string" ? value.label : "unnamed",
      mode,
      ...(typeof value.provider === "string" ? { provider: value.provider } : {}),
      ...(typeof value.model === "string" ? { model: value.model } : {}),
      ...(typeof value.reason === "string" ? { reason: value.reason } : {}),
      summary,
      results,
    };
  }

  /** 生成严格早于 baseTime 且单调递增的历史消息 + 当前输入（EVAL-002）。 */
  buildMessages(scenario: Pick<DialogScenario, "history" | "input">): readonly DialogMessage[] {
    const rawHistory = scenario.history ?? [];
    const history: DialogMessage[] = rawHistory.map((message, index) => ({
      role: message.role,
      content: message.content,
      createdAt: new Date(
        this.baseTimeMs - (rawHistory.length - index) * this.stepMs,
      ).toISOString(),
    }));

    return [
      ...history,
      {
        role: "user",
        content: scenario.input,
        createdAt: this.baseTime,
      },
    ];
  }

  /** 检查系统提示（EVAL-001：无断言时标记 checked=false）。 */
  checkPrompt(
    scenario: Pick<DialogAssertions, "promptExpect" | "promptForbid">,
    prompt: string,
  ): DialogCheckResult {
    const expectList = scenario.promptExpect ?? [];
    const forbidList = scenario.promptForbid ?? [];
    const checked = expectList.length > 0 || forbidList.length > 0;
    if (!checked) {
      return { checked: false, passed: true, hits: [], misses: [] };
    }
    const hits = expectList.filter((needle) => prompt.includes(needle));
    const misses = expectList.filter((needle) => !prompt.includes(needle));
    const forbidden = forbidList.filter((needle) => prompt.includes(needle));

    return {
      checked: true,
      passed: misses.length === 0 && forbidden.length === 0,
      hits,
      misses: [
        ...misses,
        ...forbidden.map((needle) => `出现了不应出现的内容：${needle}`),
      ],
    };
  }

  /** 检查模型回答（EVAL-001：无断言时标记 checked=false）。 */
  checkAnswer(
    scenario: Pick<DialogAssertions, "answerExpectAny" | "answerForbid">,
    answer: string,
  ): DialogCheckResult {
    const expectAny = scenario.answerExpectAny ?? [];
    const forbidden = scenario.answerForbid ?? [];
    const checked = expectAny.length > 0 || forbidden.length > 0;
    if (!checked) {
      return { checked: false, passed: true, hits: [], misses: [] };
    }
    const hits = hitsAny(answer, expectAny);
    const forbiddenHits = hitsAny(answer, forbidden);
    const misses = [
      ...(expectAny.length > 0 && hits.length === 0
        ? [`未命中预期关键词：${expectAny.join(" / ")}`]
        : []),
      ...forbiddenHits.map((word) => `出现了不应出现的内容：${word}`),
    ];

    return {
      checked: true,
      passed: misses.length === 0,
      hits,
      misses,
    };
  }

  /** 统一场景状态判定（EVAL-003）。 */
  classifyStatus(result: DialogScenarioResult | undefined): DialogScenarioStatus {
    if (!result) return "缺失";
    if (result.error !== undefined) return "ERROR";
    if (result.answer !== undefined) {
      const promptChecked = result.promptChecked !== false;
      const answerChecked = result.answerChecked !== false;
      if (!promptChecked && !answerChecked) return "SKIP";
      const promptOk = promptChecked ? result.promptPassed : undefined;
      const answerOk = answerChecked ? result.answerPassed === true : undefined;
      if ((promptOk === undefined || promptOk) && (answerOk === undefined || answerOk)) {
        return "PASS";
      }
      if (promptOk === true || answerOk === true) {
        return "PARTIAL";
      }
      return "FAIL";
    }
    if (result.promptChecked === false) return "SKIP";
    return result.promptPassed ? "提示通过" : "提示失败";
  }

  /** 计算报告汇总统计（EVAL-001 / EVAL-004）。 */
  computeSummary(results: readonly DialogScenarioResult[]): DialogSummaryStats {
    const promptCheckedItems = results.filter((item) => item.promptChecked !== false);
    const answerAttempted = results.filter((item) => item.answer !== undefined);
    const answerCheckedItems = answerAttempted.filter((item) => item.answerChecked !== false);

    return {
      total: results.length,
      promptChecked: promptCheckedItems.length,
      promptPassed: promptCheckedItems.filter((item) => item.promptPassed).length,
      promptSkipped: results.length - promptCheckedItems.length,
      answerChecked: answerCheckedItems.length,
      answerPassed: answerCheckedItems.filter((item) => item.answerPassed === true).length,
      answerSkipped: answerAttempted.length - answerCheckedItems.length,
      errors: results.filter((item) => item.error !== undefined).length,
    };
  }

  /** 执行整组场景评测（支持 prompt-only、预计算回答与异步 complete 回调）。 */
  async evaluate(
    rawScenarios: readonly DialogScenario[],
    options: DialogEvaluateOptions = {},
  ): Promise<DialogEvalReport> {
    if (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) {
      throw new DialogEvaluatorError(
        "INVALID_ARGUMENT",
        `timeoutMs 必须是正数：${String(options.timeoutMs)}`,
      );
    }

    const scenarios = this.validateScenarios(rawScenarios);
    const hasPrecomputed = scenarios.some((item) => item.precomputedAnswer !== undefined);
    const isLive = options.complete !== undefined || hasPrecomputed;
    const results: DialogScenarioResult[] = [];

    for (const scenario of scenarios) {
      const systemPrompt =
        options.buildPrompt !== undefined
          ? await options.buildPrompt(scenario)
          : (scenario.systemPrompt ?? "");
      const promptCheck = this.checkPrompt(scenario, systemPrompt);

      if (options.complete === undefined && scenario.precomputedAnswer === undefined) {
        results.push({
          id: scenario.id,
          title: scenario.title,
          category: scenario.category,
          note: scenario.note ?? "",
          promptChecked: promptCheck.checked,
          promptPassed: promptCheck.passed,
          promptMisses: promptCheck.misses,
        });
        continue;
      }

      const started = performance.now();
      try {
        let answer: string;
        if (options.complete !== undefined) {
          const messages = this.buildMessages(scenario);
          const completeFn = options.complete;
          answer = (
            await runWithTimeoutAndAbort(
              (signal) =>
                completeFn({
                  scenario,
                  systemPrompt,
                  messages,
                  ...(signal === undefined ? {} : { signal }),
                }),
              options.timeoutMs,
              options.signal,
            )
          ).trim();
        } else {
          answer = (scenario.precomputedAnswer ?? "").trim();
        }

        const durationMs = Math.round((performance.now() - started) * 1000) / 1000;
        const answerCheck = this.checkAnswer(scenario, answer);
        results.push({
          id: scenario.id,
          title: scenario.title,
          category: scenario.category,
          note: scenario.note ?? "",
          promptChecked: promptCheck.checked,
          promptPassed: promptCheck.passed,
          promptMisses: promptCheck.misses,
          answer,
          answerChecked: answerCheck.checked,
          answerPassed: answerCheck.passed,
          answerHits: answerCheck.hits,
          answerMisses: answerCheck.misses,
          durationMs,
        });
      } catch (error) {
        const durationMs = Math.round((performance.now() - started) * 1000) / 1000;
        results.push({
          id: scenario.id,
          title: scenario.title,
          category: scenario.category,
          note: scenario.note ?? "",
          promptChecked: promptCheck.checked,
          promptPassed: promptCheck.passed,
          promptMisses: promptCheck.misses,
          error: error instanceof Error ? error.message : String(error),
          durationMs,
        });
      }
    }

    const summary = this.computeSummary(results);
    return {
      schemaVersion: 1,
      generatedAt: (options.now ?? (() => new Date().toISOString()))(),
      label: options.label ?? "current",
      mode: isLive ? "live" : "prompt-only",
      ...(options.provider === undefined ? {} : { provider: options.provider }),
      ...(options.model === undefined ? {} : { model: options.model }),
      ...(!isLive && options.skipReason !== undefined ? { reason: options.skipReason } : {}),
      summary,
      results,
    };
  }

  /** 对比两份报告，输出场景级差异与汇总统计。 */
  compareReports(before: DialogEvalReport, after: DialogEvalReport): DialogComparisonReport {
    const leftReport = this.validateReport(before);
    const rightReport = this.validateReport(after);
    const ids = new Set<string>([
      ...leftReport.results.map((item) => item.id),
      ...rightReport.results.map((item) => item.id),
    ]);

    const rows: DialogComparisonRow[] = [];
    for (const id of ids) {
      const left = leftReport.results.find((item) => item.id === id);
      const right = rightReport.results.find((item) => item.id === id);
      const beforeStatus = this.classifyStatus(left);
      const afterStatus = this.classifyStatus(right);
      const change: "变好" | "变差" | "无变化" =
        beforeStatus === afterStatus
          ? "无变化"
          : STATUS_RANK[afterStatus] > STATUS_RANK[beforeStatus]
            ? "变好"
            : "变差";

      rows.push({
        id,
        title: left?.title ?? right?.title ?? id,
        beforeStatus,
        afterStatus,
        change,
      });
    }

    return {
      schemaVersion: 1,
      beforeLabel: leftReport.label,
      afterLabel: rightReport.label,
      rows,
      beforeSummary: leftReport.summary,
      afterSummary: rightReport.summary,
    };
  }

  /** 格式化人类可读的报告摘要。 */
  formatSummary(report: DialogEvalReport): string {
    const stats = report.summary;
    const lines: string[] = [
      "=".repeat(72),
      `模式：${report.mode}${report.model ? `（${report.provider ?? "custom"}/${report.model}）` : ""}`,
    ];
    if (report.reason) lines.push(`原因：${report.reason}`);
    lines.push(
      `提示词检查：${stats.promptPassed}/${stats.promptChecked}` +
        (stats.promptSkipped > 0 ? `（跳过无断言 ${stats.promptSkipped}）` : ""),
    );
    if (stats.answerChecked > 0 || stats.answerSkipped > 0) {
      lines.push(
        `回答检查：${stats.answerPassed}/${stats.answerChecked}` +
          (stats.answerSkipped > 0 ? `（跳过无断言 ${stats.answerSkipped}）` : ""),
      );
    }
    if (stats.errors > 0) {
      lines.push(`调用错误：${stats.errors}`);
    }
    lines.push("=".repeat(72));
    return lines.join("\n");
  }

  /** 格式化人类可读的对比表。 */
  formatComparison(diff: DialogComparisonReport): string {
    const lines: string[] = [
      `对比：${diff.beforeLabel} → ${diff.afterLabel}`,
      `${"场景".padEnd(28)}${"改前".padEnd(12)}${"改后".padEnd(12)}变化`,
      "-".repeat(72),
    ];
    for (const row of diff.rows) {
      lines.push(
        `${row.title.padEnd(28)}${row.beforeStatus.padEnd(12)}${row.afterStatus.padEnd(12)}${row.change}`,
      );
    }
    lines.push("-".repeat(72));
    lines.push(
      `提示词通过：${diff.beforeSummary.promptPassed}/${diff.beforeSummary.promptChecked} → ${diff.afterSummary.promptPassed}/${diff.afterSummary.promptChecked}`,
    );
    lines.push(
      `回答通过：${diff.beforeSummary.answerPassed}/${diff.beforeSummary.answerChecked} → ${diff.afterSummary.answerPassed}/${diff.afterSummary.answerChecked}`,
    );
    lines.push(`调用错误：${diff.beforeSummary.errors} → ${diff.afterSummary.errors}`);
    return lines.join("\n");
  }
}
