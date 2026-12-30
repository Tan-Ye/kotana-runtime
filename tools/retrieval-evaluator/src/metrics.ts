/** 内部纯指标计算与词法基线打分工具（不直接从库入口裸导出）。 */

/** 四舍五入到小数点后指定位数。 */
export function roundMetric(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** 计算给定 K 列表下的二元相关性 Recall@K、Precision@K、NDCG@K 与 Reciprocal Rank。 */
export function computeQueryMetrics(
  rankedIds: readonly string[],
  expectedIds: readonly string[],
  forbiddenIds: readonly string[],
  ks: readonly number[],
): {
  readonly recallAtK: Record<string, number>;
  readonly precisionAtK: Record<string, number>;
  readonly ndcgAtK: Record<string, number>;
  readonly reciprocalRank: number;
  readonly forbiddenHits: readonly string[];
} {
  const expectedSet = new Set(expectedIds);
  const forbiddenSet = new Set(forbiddenIds);
  const maxK = ks[ks.length - 1] ?? 5;
  const topMax = rankedIds.slice(0, maxK);
  const forbiddenHits = topMax.filter((id) => forbiddenSet.has(id));

  let reciprocalRank = 0;
  for (let i = 0; i < rankedIds.length; i += 1) {
    if (expectedSet.has(rankedIds[i])) {
      reciprocalRank = roundMetric(1 / (i + 1));
      break;
    }
  }

  const recallAtK: Record<string, number> = {};
  const precisionAtK: Record<string, number> = {};
  const ndcgAtK: Record<string, number> = {};

  for (const k of ks) {
    const slice = rankedIds.slice(0, k);
    let hits = 0;
    let dcg = 0;
    for (let i = 0; i < slice.length; i += 1) {
      if (expectedSet.has(slice[i])) {
        hits += 1;
        dcg += 1 / Math.log2(i + 2);
      }
    }

    const key = String(k);
    recallAtK[key] = expectedSet.size === 0 ? 1 : roundMetric(hits / expectedSet.size);
    precisionAtK[key] = k === 0 ? 0 : roundMetric(hits / k);

    const idealHits = Math.min(k, expectedSet.size);
    let idcg = 0;
    for (let i = 0; i < idealHits; i += 1) {
      idcg += 1 / Math.log2(i + 2);
    }
    ndcgAtK[key] = idcg === 0 ? 1 : roundMetric(dcg / idcg);
  }

  return { recallAtK, precisionAtK, ndcgAtK, reciprocalRank, forbiddenHits };
}

/** 计算毫秒延迟汇总（avg / p50 / p95 / max）。 */
export function computeLatencyStats(samples: readonly number[]): {
  readonly avg: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
} {
  if (samples.length === 0) {
    return { avg: 0, p50: 0, p95: 0, max: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const percentile = (p: number): number => {
    const idx = Math.min(
      sorted.length - 1,
      Math.max(0, Math.ceil(p * sorted.length) - 1),
    );
    return roundMetric(sorted[idx], 3);
  };
  return {
    avg: roundMetric(sum / sorted.length, 3),
    p50: percentile(0.5),
    p95: percentile(0.95),
    max: roundMetric(sorted[sorted.length - 1], 3),
  };
}

/** 中英文切词：英文按词、中文按二元组。 */
export function tokenizeText(text: string): Set<string> {
  const lower = text.toLowerCase();
  const tokens = new Set<string>();
  const latin = lower.match(/[a-z0-9_]+/g) ?? [];
  for (const word of latin) {
    if (word.length >= 2) tokens.add(word);
  }
  for (const run of lower.match(/[\u3400-\u9fff]+/g) ?? []) {
    if (run.length === 1) tokens.add(run);
    for (let i = 0; i + 1 < run.length; i += 1) {
      tokens.add(run.slice(i, i + 2));
    }
  }
  return tokens;
}

/** 词法重叠打分（离线基线）：命中词数 / sqrt(文档词数)。 */
export function scoreLexicalOverlap(queryTokens: ReadonlySet<string>, text: string): number {
  const docTokens = tokenizeText(text);
  let hits = 0;
  for (const token of queryTokens) {
    if (docTokens.has(token)) hits += 1;
  }
  return roundMetric(hits / Math.sqrt(docTokens.size || 1));
}
