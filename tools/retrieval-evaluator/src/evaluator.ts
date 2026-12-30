import { RetrievalEvaluatorError } from "./errors.ts";
import {
  computeLatencyStats,
  computeQueryMetrics,
  roundMetric,
  scoreLexicalOverlap,
  tokenizeText,
} from "./metrics.ts";

/** 待检索文档条目。 */
export interface RetrievalDocument {
  readonly id: string;
  readonly text: string;
  readonly tags?: readonly string[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/** 单条检索评测查询与标注答案。 */
export interface RetrievalQueryCase {
  readonly id: string;
  readonly query: string;
  readonly expectedIds: readonly string[];
  readonly forbiddenIds?: readonly string[];
  readonly note?: string;
}

/** 单条检索命中结果。 */
export interface RetrievalHit {
  readonly id: string;
  readonly score: number;
}

/** 检索评测数据集（可选包含预捕获的多策略命中结果）。 */
export interface RetrievalDataset {
  readonly name?: string;
  readonly documents: readonly RetrievalDocument[];
  readonly queries: readonly RetrievalQueryCase[];
  readonly strategyRuns?: Readonly<Record<string, Readonly<Record<string, readonly RetrievalHit[]>>>>;
}

/** 可注入的真实检索策略接口。 */
export interface RetrievalStrategy {
  readonly name: string;
  readonly retrieve: (
    query: RetrievalQueryCase,
    corpus: readonly RetrievalDocument[],
    options: { readonly k: number; readonly signal?: AbortSignal },
  ) => Promise<readonly RetrievalHit[]> | readonly RetrievalHit[];
}

/** 单策略下某条查询的评测结果。 */
export interface RetrievalQueryEvalResult {
  readonly id: string;
  readonly query: string;
  readonly rankedIds: readonly string[];
  readonly expectedIds: readonly string[];
  readonly forbiddenHits: readonly string[];
  readonly recallAtK: Readonly<Record<string, number>>;
  readonly precisionAtK: Readonly<Record<string, number>>;
  readonly ndcgAtK: Readonly<Record<string, number>>;
  readonly reciprocalRank: number;
  readonly latencyMs: number;
  readonly error?: string;
}

/** 延迟分位统计。 */
export interface RetrievalLatencySummary {
  readonly avg: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
}

/** 单个策略的汇总指标。 */
export interface StrategyEvalSummary {
  readonly name: string;
  readonly queryCount: number;
  readonly scoredQueries: number;
  readonly recallAtK: Readonly<Record<string, number>>;
  readonly precisionAtK: Readonly<Record<string, number>>;
  readonly ndcgAtK: Readonly<Record<string, number>>;
  readonly mrr: number;
  readonly forbiddenViolations: number;
  readonly errors: number;
  readonly latencyMs: RetrievalLatencySummary;
  readonly queryResults: readonly RetrievalQueryEvalResult[];
}

/** 策略相对于基线策略的指标差值。 */
export interface RetrievalStrategyDelta {
  readonly strategy: string;
  readonly recallDeltaAtK: Readonly<Record<string, number>>;
  readonly ndcgDeltaAtK: Readonly<Record<string, number>>;
  readonly mrrDelta: number;
  readonly violationDelta: number;
  readonly avgLatencyDeltaMs: number;
}

/** 单次检索评测报告（schemaVersion: 1）。 */
export interface RetrievalEvalReport {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly label: string;
  readonly datasetName?: string;
  readonly ks: readonly number[];
  readonly corpusSize: number;
  readonly queryCount: number;
  readonly strategies: readonly StrategyEvalSummary[];
  readonly baselineStrategy: string;
  readonly deltas: readonly RetrievalStrategyDelta[];
}

/** 两次报告之间的单策略对比行。 */
export interface RetrievalComparisonRow {
  readonly strategy: string;
  readonly beforeMrr: number;
  readonly afterMrr: number;
  readonly mrrDelta: number;
  readonly recallDeltaAtK: Readonly<Record<string, number>>;
  readonly violationDelta: number;
  readonly avgLatencyDeltaMs: number;
}

/** 两次检索评测报告对比结果（schemaVersion: 1）。 */
export interface RetrievalReportComparison {
  readonly schemaVersion: 1;
  readonly beforeLabel: string;
  readonly afterLabel: string;
  readonly ks: readonly number[];
  readonly rows: readonly RetrievalComparisonRow[];
}

/** RetrievalEvaluator 构造选项。 */
export interface RetrievalEvaluatorOptions {
  readonly ks?: readonly number[];
}

/** evaluate() 运行选项。 */
export interface RetrievalEvaluateOptions {
  readonly label?: string;
  readonly baselineStrategy?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly now?: () => string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeKs(rawKs: readonly number[] | undefined): readonly number[] {
  const input = rawKs ?? [1, 3, 5];
  if (!Array.isArray(input) || input.length === 0) {
    throw new RetrievalEvaluatorError("INVALID_ARGUMENT", "ks 必须是非空正整数数组");
  }
  const unique = new Set<number>();
  for (const k of input) {
    if (!Number.isInteger(k) || k <= 0) {
      throw new RetrievalEvaluatorError("INVALID_ARGUMENT", `ks 包含非法取值：${String(k)}`);
    }
    unique.add(k);
  }
  return [...unique].sort((a, b) => a - b);
}

async function runWithTimeoutAndAbort<T>(
  operation: (signal?: AbortSignal) => Promise<T> | T,
  timeoutMs: number | undefined,
  outerSignal: AbortSignal | undefined,
): Promise<T> {
  if (outerSignal?.aborted) {
    throw new RetrievalEvaluatorError("STRATEGY_FAILED", "检索评测已被外部取消");
  }
  if (timeoutMs === undefined && outerSignal === undefined) {
    return await operation(undefined);
  }

  const controller = new AbortController();
  const onOuterAbort = (): void => {
    controller.abort(
      outerSignal?.reason ?? new RetrievalEvaluatorError("STRATEGY_FAILED", "检索评测已被外部取消"),
    );
  };
  outerSignal?.addEventListener("abort", onOuterAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const racers: Promise<T>[] = [Promise.resolve().then(() => operation(controller.signal))];
  if (timeoutMs !== undefined) {
    racers.push(
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const err = new RetrievalEvaluatorError("STRATEGY_FAILED", `检索策略超时（>${timeoutMs}ms）`);
          controller.abort(err);
          reject(err);
        }, timeoutMs);
      }),
    );
  }
  racers.push(
    new Promise<never>((_, reject) => {
      controller.signal.addEventListener(
        "abort",
        () => {
          const reason = controller.signal.reason;
          reject(
            reason instanceof Error
              ? reason
              : new RetrievalEvaluatorError("STRATEGY_FAILED", "检索评测已取消"),
          );
        },
        { once: true },
      );
    }),
  );

  try {
    return await Promise.race(racers);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    outerSignal?.removeEventListener("abort", onOuterAbort);
  }
}

/**
 * 通用检索评测器。
 *
 * 直接接收宿主注入的真实检索策略并计算 Recall@K / Precision@K / NDCG@K / MRR /
 * 违禁召回与延迟分位，避免评测脚本复制检索算法导致漂移。
 */
export class RetrievalEvaluator {
  readonly ks: readonly number[];

  constructor(options: RetrievalEvaluatorOptions = {}) {
    this.ks = normalizeKs(options.ks);
  }

  /** 校验数据集结构与文档/查询 ID 唯一性。 */
  validateDataset(value: unknown): RetrievalDataset {
    if (!isRecord(value)) {
      throw new RetrievalEvaluatorError("INVALID_DATASET", "数据集必须是 JSON 对象");
    }
    if (!Array.isArray(value.documents) || value.documents.length === 0) {
      throw new RetrievalEvaluatorError("INVALID_DATASET", "documents 必须是非空数组");
    }
    if (!Array.isArray(value.queries) || value.queries.length === 0) {
      throw new RetrievalEvaluatorError("INVALID_DATASET", "queries 必须是非空数组");
    }

    const docIds = new Set<string>();
    const documents: RetrievalDocument[] = value.documents.map((item, idx) => {
      if (!isRecord(item)) {
        throw new RetrievalEvaluatorError("INVALID_DATASET", `documents[${idx}] 必须是对象`);
      }
      const id = typeof item.id === "string" ? item.id.trim() : "";
      const text = typeof item.text === "string" ? item.text : "";
      if (!id) throw new RetrievalEvaluatorError("INVALID_DATASET", `documents[${idx}] 缺少有效 id`);
      if (docIds.has(id)) {
        throw new RetrievalEvaluatorError("INVALID_DATASET", `documents 存在重复 id：${id}`);
      }
      if (!text.trim()) {
        throw new RetrievalEvaluatorError("INVALID_DATASET", `documents[${idx}]（${id}）text 不能为空`);
      }
      if (item.tags !== undefined && (!Array.isArray(item.tags) || !item.tags.every((t) => typeof t === "string"))) {
        throw new RetrievalEvaluatorError("INVALID_DATASET", `documents[${idx}]（${id}）tags 必须是字符串数组`);
      }
      if (item.metadata !== undefined && !isRecord(item.metadata)) {
        throw new RetrievalEvaluatorError("INVALID_DATASET", `documents[${idx}]（${id}）metadata 必须是对象`);
      }
      docIds.add(id);
      return {
        id,
        text,
        ...(item.tags === undefined ? {} : { tags: [...item.tags] }),
        ...(item.metadata === undefined ? {} : { metadata: item.metadata }),
      };
    });

    const queryIds = new Set<string>();
    const queries: RetrievalQueryCase[] = value.queries.map((item, idx) => {
      if (!isRecord(item)) {
        throw new RetrievalEvaluatorError("INVALID_DATASET", `queries[${idx}] 必须是对象`);
      }
      const id = typeof item.id === "string" ? item.id.trim() : "";
      const query = typeof item.query === "string" ? item.query : "";
      if (!id) throw new RetrievalEvaluatorError("INVALID_DATASET", `queries[${idx}] 缺少有效 id`);
      if (queryIds.has(id)) {
        throw new RetrievalEvaluatorError("INVALID_DATASET", `queries 存在重复 id：${id}`);
      }
      if (!query.trim()) {
        throw new RetrievalEvaluatorError("INVALID_DATASET", `queries[${idx}]（${id}）query 不能为空`);
      }
      if (!Array.isArray(item.expectedIds) || !item.expectedIds.every((v) => typeof v === "string")) {
        throw new RetrievalEvaluatorError("INVALID_DATASET", `queries[${idx}]（${id}）expectedIds 必须是字符串数组`);
      }
      if (
        item.forbiddenIds !== undefined &&
        (!Array.isArray(item.forbiddenIds) || !item.forbiddenIds.every((v) => typeof v === "string"))
      ) {
        throw new RetrievalEvaluatorError("INVALID_DATASET", `queries[${idx}]（${id}）forbiddenIds 必须是字符串数组`);
      }
      queryIds.add(id);
      return {
        id,
        query,
        expectedIds: [...item.expectedIds],
        ...(item.forbiddenIds === undefined ? {} : { forbiddenIds: [...item.forbiddenIds] }),
        ...(typeof item.note === "string" ? { note: item.note } : {}),
      };
    });

    let strategyRuns: Record<string, Record<string, RetrievalHit[]>> | undefined;
    if (value.strategyRuns !== undefined) {
      if (!isRecord(value.strategyRuns)) {
        throw new RetrievalEvaluatorError("INVALID_DATASET", "strategyRuns 必须是对象");
      }
      strategyRuns = {};
      for (const [strategyName, runMap] of Object.entries(value.strategyRuns)) {
        if (!isRecord(runMap)) {
          throw new RetrievalEvaluatorError("INVALID_DATASET", `strategyRuns.${strategyName} 必须是对象`);
        }
        const parsedMap: Record<string, RetrievalHit[]> = {};
        for (const [qid, hits] of Object.entries(runMap)) {
          if (!Array.isArray(hits)) {
            throw new RetrievalEvaluatorError(
              "INVALID_DATASET",
              `strategyRuns.${strategyName}.${qid} 必须是数组`,
            );
          }
          parsedMap[qid] = hits.map((hit, hIdx) => {
            if (!isRecord(hit) || typeof hit.id !== "string" || typeof hit.score !== "number") {
              throw new RetrievalEvaluatorError(
                "INVALID_DATASET",
                `strategyRuns.${strategyName}.${qid}[${hIdx}] 格式无效`,
              );
            }
            return { id: hit.id, score: hit.score };
          });
        }
        strategyRuns[strategyName] = parsedMap;
      }
    }

    return {
      ...(typeof value.name === "string" ? { name: value.name } : {}),
      documents,
      queries,
      ...(strategyRuns === undefined ? {} : { strategyRuns }),
    };
  }

  /** 校验报告 JSON 结构。 */
  validateReport(value: unknown): RetrievalEvalReport {
    if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.strategies) || !Array.isArray(value.ks)) {
      throw new RetrievalEvaluatorError(
        "INVALID_REPORT",
        "不是有效的检索评测报告：缺少 schemaVersion=1、ks 或 strategies",
      );
    }

    if (
      value.ks.length === 0 ||
      !value.ks.every((k) => typeof k === "number" && Number.isInteger(k) && k > 0)
    ) {
      throw new RetrievalEvaluatorError(
        "INVALID_REPORT",
        "不是有效的检索评测报告：ks 必须是非空正整数数组",
      );
    }

    for (let i = 0; i < value.strategies.length; i += 1) {
      const strategy = value.strategies[i];
      if (!isRecord(strategy)) {
        throw new RetrievalEvaluatorError(
          "INVALID_REPORT",
          `报告 strategies[${i}] 必须是对象`,
        );
      }
      if (typeof strategy.name !== "string" || strategy.name.trim().length === 0) {
        throw new RetrievalEvaluatorError(
          "INVALID_REPORT",
          `报告 strategies[${i}] 缺少有效的 name`,
        );
      }
      if (typeof strategy.mrr !== "number" || !Number.isFinite(strategy.mrr)) {
        throw new RetrievalEvaluatorError(
          "INVALID_REPORT",
          `报告 strategies[${i}]（${strategy.name}）的 mrr 必须是有限数字`,
        );
      }
      if (
        typeof strategy.forbiddenViolations !== "number" ||
        !Number.isInteger(strategy.forbiddenViolations) ||
        strategy.forbiddenViolations < 0
      ) {
        throw new RetrievalEvaluatorError(
          "INVALID_REPORT",
          `报告 strategies[${i}]（${strategy.name}）的 forbiddenViolations 必须是非负整数`,
        );
      }
      if (
        !isRecord(strategy.recallAtK) ||
        !Object.values(strategy.recallAtK).every(
          (val) => typeof val === "number" && Number.isFinite(val),
        )
      ) {
        throw new RetrievalEvaluatorError(
          "INVALID_REPORT",
          `报告 strategies[${i}]（${strategy.name}）的 recallAtK 必须是数字字典`,
        );
      }
      if (
        !isRecord(strategy.latencyMs) ||
        typeof strategy.latencyMs.avg !== "number" ||
        !Number.isFinite(strategy.latencyMs.avg)
      ) {
        throw new RetrievalEvaluatorError(
          "INVALID_REPORT",
          `报告 strategies[${i}]（${strategy.name}）的 latencyMs.avg 必须是有限数字`,
        );
      }
    }

    const label = typeof value.label === "string" ? value.label : "unnamed";
    return {
      ...(value as unknown as RetrievalEvalReport),
      label,
    };
  }

  /** 创建离线词法重叠基线策略（仅用于 CLI 独立运行或作为语义检索对照基线）。 */
  createLexicalBaselineStrategy(name = "lexical-baseline"): RetrievalStrategy {
    return {
      name,
      retrieve: (query, corpus, { k }) => {
        const queryTokens = tokenizeText(query.query);
        return corpus
          .map((doc) => ({ id: doc.id, score: scoreLexicalOverlap(queryTokens, doc.text) }))
          .sort((a, b) => b.score - a.score)
          .slice(0, k);
      },
    };
  }

  /** 评测一个或多个策略并生成带基线对比的报告。 */
  async evaluate(
    rawDataset: RetrievalDataset,
    strategies: readonly RetrievalStrategy[],
    options: RetrievalEvaluateOptions = {},
  ): Promise<RetrievalEvalReport> {
    if (!Array.isArray(strategies) || strategies.length === 0) {
      throw new RetrievalEvaluatorError("INVALID_STRATEGY", "至少需要提供一个检索策略");
    }
    if (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) {
      throw new RetrievalEvaluatorError("INVALID_ARGUMENT", `timeoutMs 必须是正数：${String(options.timeoutMs)}`);
    }

    const dataset = this.validateDataset(rawDataset);
    const seenNames = new Set<string>();
    for (const strategy of strategies) {
      const name = strategy?.name?.trim();
      if (!name || typeof strategy.retrieve !== "function") {
        throw new RetrievalEvaluatorError("INVALID_STRATEGY", "检索策略必须提供非空 name 与 retrieve 函数");
      }
      if (seenNames.has(name)) {
        throw new RetrievalEvaluatorError("INVALID_STRATEGY", `存在重名检索策略：${name}`);
      }
      seenNames.add(name);
    }

    const maxK = this.ks[this.ks.length - 1] ?? 5;
    const summaries: StrategyEvalSummary[] = [];

    for (const strategy of strategies) {
      const queryResults: RetrievalQueryEvalResult[] = [];
      const latencies: number[] = [];
      let errors = 0;
      let forbiddenViolations = 0;

      for (const q of dataset.queries) {
        const started = performance.now();
        try {
          const hits = await runWithTimeoutAndAbort(
            (signal) =>
              strategy.retrieve(q, dataset.documents, {
                k: maxK,
                ...(signal === undefined ? {} : { signal }),
              }),
            options.timeoutMs,
            options.signal,
          );
          const latencyMs = roundMetric(performance.now() - started, 3);
          latencies.push(latencyMs);

          const rankedIds = [...hits]
            .sort((a, b) => b.score - a.score)
            .map((hit) => hit.id);
          const metrics = computeQueryMetrics(
            rankedIds,
            q.expectedIds,
            q.forbiddenIds ?? [],
            this.ks,
          );
          forbiddenViolations += metrics.forbiddenHits.length;

          queryResults.push({
            id: q.id,
            query: q.query,
            rankedIds: rankedIds.slice(0, maxK),
            expectedIds: q.expectedIds,
            forbiddenHits: metrics.forbiddenHits,
            recallAtK: metrics.recallAtK,
            precisionAtK: metrics.precisionAtK,
            ndcgAtK: metrics.ndcgAtK,
            reciprocalRank: metrics.reciprocalRank,
            latencyMs,
          });
        } catch (error) {
          errors += 1;
          const latencyMs = roundMetric(performance.now() - started, 3);
          latencies.push(latencyMs);
          const zeroMap: Record<string, number> = {};
          for (const k of this.ks) zeroMap[String(k)] = 0;
          queryResults.push({
            id: q.id,
            query: q.query,
            rankedIds: [],
            expectedIds: q.expectedIds,
            forbiddenHits: [],
            recallAtK: zeroMap,
            precisionAtK: zeroMap,
            ndcgAtK: zeroMap,
            reciprocalRank: 0,
            latencyMs,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      const scored = queryResults.filter((item) => item.error === undefined);
      const avgOf = (getter: (item: RetrievalQueryEvalResult) => number): number => {
        if (scored.length === 0) return 0;
        return roundMetric(scored.reduce((acc, item) => acc + getter(item), 0) / scored.length);
      };

      const recallAtK: Record<string, number> = {};
      const precisionAtK: Record<string, number> = {};
      const ndcgAtK: Record<string, number> = {};
      for (const k of this.ks) {
        const key = String(k);
        recallAtK[key] = avgOf((item) => item.recallAtK[key] ?? 0);
        precisionAtK[key] = avgOf((item) => item.precisionAtK[key] ?? 0);
        ndcgAtK[key] = avgOf((item) => item.ndcgAtK[key] ?? 0);
      }

      summaries.push({
        name: strategy.name,
        queryCount: dataset.queries.length,
        scoredQueries: scored.length,
        recallAtK,
        precisionAtK,
        ndcgAtK,
        mrr: avgOf((item) => item.reciprocalRank),
        forbiddenViolations,
        errors,
        latencyMs: computeLatencyStats(latencies),
        queryResults,
      });
    }

    const baselineName = options.baselineStrategy ?? summaries[0].name;
    const baseline = summaries.find((item) => item.name === baselineName);
    if (!baseline) {
      throw new RetrievalEvaluatorError("INVALID_ARGUMENT", `找不到基线策略：${baselineName}`);
    }

    const deltas: RetrievalStrategyDelta[] = summaries.map((item) => {
      const recallDeltaAtK: Record<string, number> = {};
      const ndcgDeltaAtK: Record<string, number> = {};
      for (const k of this.ks) {
        const key = String(k);
        recallDeltaAtK[key] = roundMetric((item.recallAtK[key] ?? 0) - (baseline.recallAtK[key] ?? 0));
        ndcgDeltaAtK[key] = roundMetric((item.ndcgAtK[key] ?? 0) - (baseline.ndcgAtK[key] ?? 0));
      }
      return {
        strategy: item.name,
        recallDeltaAtK,
        ndcgDeltaAtK,
        mrrDelta: roundMetric(item.mrr - baseline.mrr),
        violationDelta: item.forbiddenViolations - baseline.forbiddenViolations,
        avgLatencyDeltaMs: roundMetric(item.latencyMs.avg - baseline.latencyMs.avg, 3),
      };
    });

    return {
      schemaVersion: 1,
      generatedAt: (options.now ?? (() => new Date().toISOString()))(),
      label: options.label ?? "current",
      ...(dataset.name === undefined ? {} : { datasetName: dataset.name }),
      ks: this.ks,
      corpusSize: dataset.documents.length,
      queryCount: dataset.queries.length,
      strategies: summaries,
      baselineStrategy: baseline.name,
      deltas,
    };
  }

  /** 对比两份检索评测报告。 */
  compareReports(
    beforeInput: RetrievalEvalReport,
    afterInput: RetrievalEvalReport,
  ): RetrievalReportComparison {
    const before = this.validateReport(beforeInput);
    const after = this.validateReport(afterInput);
    const ks = [...new Set([...before.ks, ...after.ks])].sort((a, b) => a - b);
    const names = new Set([
      ...before.strategies.map((s) => s.name),
      ...after.strategies.map((s) => s.name),
    ]);

    const rows: RetrievalComparisonRow[] = [];
    for (const name of names) {
      const left = before.strategies.find((s) => s.name === name);
      const right = after.strategies.find((s) => s.name === name);
      const recallDeltaAtK: Record<string, number> = {};
      for (const k of ks) {
        const key = String(k);
        recallDeltaAtK[key] = roundMetric(
          (right?.recallAtK[key] ?? 0) - (left?.recallAtK[key] ?? 0),
        );
      }
      rows.push({
        strategy: name,
        beforeMrr: left?.mrr ?? 0,
        afterMrr: right?.mrr ?? 0,
        mrrDelta: roundMetric((right?.mrr ?? 0) - (left?.mrr ?? 0)),
        recallDeltaAtK,
        violationDelta: (right?.forbiddenViolations ?? 0) - (left?.forbiddenViolations ?? 0),
        avgLatencyDeltaMs: roundMetric((right?.latencyMs.avg ?? 0) - (left?.latencyMs.avg ?? 0), 3),
      });
    }

    return {
      schemaVersion: 1,
      beforeLabel: before.label,
      afterLabel: after.label,
      ks,
      rows,
    };
  }

  /** 格式化人类可读报告。 */
  formatReport(report: RetrievalEvalReport): string {
    const lines: string[] = [];
    lines.push(
      `检索评测报告（${report.label}${report.datasetName ? ` / ${report.datasetName}` : ""}）`,
    );
    lines.push(`语料：${report.corpusSize} 条｜查询：${report.queryCount} 条｜基线：${report.baselineStrategy}`);
    lines.push("-".repeat(88));
    const kHeaders = report.ks.map((k) => `R@${k}`.padStart(7)).join(" ");
    lines.push(`${"策略".padEnd(24)} ${kHeaders} ${"MRR".padStart(7)} ${"违禁".padStart(4)} ${"错误".padStart(4)} ${"均值ms".padStart(8)}`);
    for (const s of report.strategies) {
      const recalls = report.ks
        .map((k) => (s.recallAtK[String(k)] ?? 0).toFixed(3).padStart(7))
        .join(" ");
      lines.push(
        `${s.name.padEnd(24)} ${recalls} ${s.mrr.toFixed(3).padStart(7)} ${String(s.forbiddenViolations).padStart(4)} ${String(s.errors).padStart(4)} ${s.latencyMs.avg.toFixed(2).padStart(8)}`,
      );
    }
    return lines.join("\n");
  }

  /** 格式化两次报告对比表。 */
  formatComparison(diff: RetrievalReportComparison): string {
    const lines: string[] = [];
    lines.push(`对比：${diff.beforeLabel} → ${diff.afterLabel}`);
    lines.push("-".repeat(80));
    for (const row of diff.rows) {
      const recallPart = diff.ks
        .map((k) => `ΔR@${k}=${row.recallDeltaAtK[String(k)] >= 0 ? "+" : ""}${row.recallDeltaAtK[String(k)].toFixed(3)}`)
        .join(" ");
      lines.push(
        `${row.strategy.padEnd(22)} MRR ${row.beforeMrr.toFixed(3)}→${row.afterMrr.toFixed(3)} (${row.mrrDelta >= 0 ? "+" : ""}${row.mrrDelta.toFixed(3)}) ${recallPart} 违禁Δ=${row.violationDelta}`,
      );
    }
    return lines.join("\n");
  }
}
