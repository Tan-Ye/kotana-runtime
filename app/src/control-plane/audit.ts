/**
 * 控制面审计记录。
 *
 * 控制面是高权限本机 API：所有写操作都必须留下可追溯事实，
 * 但不能把密钥和消息正文原文写进审计文件。这里只定义记录结构与查询规则，
 * 文件落盘由 storage 适配器实现。
 */

/** 控制面请求的风险级别。 */
export type ControlRisk = "read" | "write" | "dangerous";

/** 一次控制面请求的最终结果。 */
export type ControlAuditOutcome =
  | "ok"
  | "error"
  | "confirmation-required"
  | "rate-limited"
  | "too-large";

/** 一条控制面审计记录。 */
export interface ControlAuditEntry {
  /** 固定为 1，便于以后迁移。 */
  readonly schemaVersion: 1;
  /** 发生时间（ISO 字符串）。 */
  readonly at: string;
  /** 调用者来源：主界面、HTTP 控制接口或具体对端地址。 */
  readonly source: string;
  /** 方法名或 `POST /path` 形式的路由。 */
  readonly method: string;
  /** 目标对象标识；没有明确目标时为 null。 */
  readonly target: string | null;
  /** 风险级别。 */
  readonly risk: ControlRisk;
  /** 执行结果。 */
  readonly outcome: ControlAuditOutcome;
  /** 脱敏、截断后的参数摘要（JSON 文本）。 */
  readonly params: string;
  /** 脱敏、截断后的结果摘要。 */
  readonly result: string;
  /** 耗时（毫秒）。 */
  readonly durationMs: number;
  /** 失败或拒绝原因；成功时省略。 */
  readonly error?: string;
}

/** 审计查询条件。 */
export interface ControlAuditQuery {
  /** 起始时间（含）；ISO 字符串。 */
  readonly from?: string;
  /** 结束时间（含）；ISO 字符串。 */
  readonly to?: string;
  /** 最多返回条数；默认 200，最大 1000。 */
  readonly limit?: number;
}

/** 审计导出结果。 */
export interface ControlAuditExport {
  readonly schemaVersion: 1;
  readonly exportedAt: string;
  readonly count: number;
  readonly entries: readonly ControlAuditEntry[];
}

/** 默认查询条数。 */
const DEFAULT_QUERY_LIMIT = 200;

/** 查询条数上限。 */
const MAX_QUERY_LIMIT = 1000;

/**
 * 按时间筛选审计记录，返回最新在前的有限条记录。
 *
 * 时间无法解析时直接报错，不静默忽略条件。
 */
export function queryAuditEntries(
  entries: readonly ControlAuditEntry[],
  query: ControlAuditQuery = {},
): readonly ControlAuditEntry[] {
  const from = parseBoundary(query.from, "from");
  const to = parseBoundary(query.to, "to");

  if (from !== undefined && to !== undefined && from > to) {
    throw new Error("审计查询的 from 不能晚于 to");
  }

  const limit = normalizeLimit(query.limit);
  const filtered = entries.filter((entry) => {
    const at = Date.parse(entry.at);
    if (Number.isNaN(at)) {
      // 审计文件已通过格式校验；这里出现坏时间说明文件被手工改过，
      // 不静默丢弃，让调用方看到损坏事实。
      throw new Error(`审计记录时间无效：${entry.at}`);
    }
    return (from === undefined || at >= from) && (to === undefined || at <= to);
  });

  return filtered.slice(-limit).reverse();
}

/** 把筛选结果整理成可导出的 JSON 结构。 */
export function exportAuditEntries(
  entries: readonly ControlAuditEntry[],
  query: ControlAuditQuery,
  exportedAt: string,
): ControlAuditExport {
  const selected = queryAuditEntries(entries, query);
  return {
    schemaVersion: 1,
    exportedAt,
    count: selected.length,
    entries: selected,
  };
}

/** 解析时间边界；空值表示不限。 */
function parseBoundary(value: string | undefined, field: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new Error(`审计查询的 ${field} 不是有效时间：${value}`);
  }
  return parsed;
}

/** 规范化条数：默认 200，非法值报错，过大时截到上限。 */
function normalizeLimit(value: number | undefined): number {
  if (value === undefined) {
    return DEFAULT_QUERY_LIMIT;
  }
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error("审计查询的 limit 必须是正整数");
  }
  return Math.min(value, MAX_QUERY_LIMIT);
}
