/**
 * 诊断包领域模型。
 *
 * 诊断包是排障用的最小事实集合：只包含脱敏后的日志、审计、健康快照与
 * 环境版本，不包含密钥、消息正文全文或用户文件内容。
 */

/** 诊断包格式标识。 */
export const DIAGNOSTICS_FORMAT = "kotana-diagnostics";

/** 诊断包清单结构版本。 */
export const DIAGNOSTICS_SCHEMA_VERSION = 1;

/** 默认截取天数。 */
export const DEFAULT_RANGE_DAYS = 3;

/** 最少截取天数。 */
export const MIN_RANGE_DAYS = 1;

/** 最多截取天数；避免把几十天日志全部打包。 */
export const MAX_RANGE_DAYS = 14;

/** 单来源未压缩体积上限：2 MiB。 */
export const MAX_SOURCE_BYTES = 2 * 1024 * 1024;

/** 整包压缩体积上限：8 MiB。 */
export const MAX_BUNDLE_BYTES = 8 * 1024 * 1024;

/** 诊断包内的一条内容记录。 */
export interface DiagnosticsEntry {
  /** 包内相对路径（POSIX）。 */
  readonly path: string;
  /** 来源说明。 */
  readonly source: string;
  /** 脱敏后的未压缩字节数。 */
  readonly bytes: number;
  /** 是否因体积或时间范围被截断。 */
  readonly truncated: boolean;
  /** 给用户看的说明：跳过的坏行、截断原因等。 */
  readonly notes?: readonly string[];
}

/** 被排除的路径及原因。 */
export interface DiagnosticsExclusion {
  readonly path: string;
  readonly reason: string;
}

/** 诊断范围。 */
export interface DiagnosticsRange {
  /** 截取天数；1-14。 */
  readonly days: number;
  /** 起始时间（ISO，含）。 */
  readonly from: string;
  /** 结束时间（ISO，含）。 */
  readonly to: string;
}

/** 导出前的预览；不写任何文件。 */
export interface DiagnosticsPreview {
  readonly schemaVersion: typeof DIAGNOSTICS_SCHEMA_VERSION;
  readonly format: typeof DIAGNOSTICS_FORMAT;
  readonly generatedAt: string;
  readonly range: DiagnosticsRange;
  readonly entries: readonly DiagnosticsEntry[];
  readonly excluded: readonly DiagnosticsExclusion[];
  /** 全部条目未压缩总字节数。 */
  readonly totalBytes: number;
  /** 压缩后体积的保守估计（未压缩体积的 40%，至少 512 字节）。 */
  readonly estimatedZipBytes: number;
  /** 整包压缩上限。 */
  readonly maxBytes: number;
}

/** 一次导出的结果。 */
export interface DiagnosticsExportResult {
  readonly schemaVersion: typeof DIAGNOSTICS_SCHEMA_VERSION;
  readonly format: typeof DIAGNOSTICS_FORMAT;
  readonly archivePath: string;
  readonly bytes: number;
  readonly createdAt: string;
  readonly range: DiagnosticsRange;
  readonly entries: readonly DiagnosticsEntry[];
  readonly excluded: readonly DiagnosticsExclusion[];
  readonly manifest: DiagnosticsManifest;
}

/** 写进压缩包的 manifest.json。 */
export interface DiagnosticsManifest {
  readonly schemaVersion: typeof DIAGNOSTICS_SCHEMA_VERSION;
  readonly format: typeof DIAGNOSTICS_FORMAT;
  readonly createdAt: string;
  readonly range: DiagnosticsRange;
  readonly appVersion: string;
  readonly environment: string;
  readonly platform: string;
  readonly nodeVersion: string;
  readonly entries: readonly DiagnosticsEntry[];
  readonly excluded: readonly DiagnosticsExclusion[];
  readonly redaction: readonly string[];
  readonly limits: {
    readonly maxSourceBytes: number;
    readonly maxBundleBytes: number;
    readonly maxRangeDays: number;
  };
}

/** 环境快照；由宿主装配层提供。 */
export interface DiagnosticsEnvironment {
  readonly os: {
    readonly platform: string;
    readonly release: string;
    readonly arch: string;
  };
  readonly nodeVersion: string;
  readonly appVersion: string;
  readonly shellVersion: string | null;
  readonly environment: string;
  readonly dataDir: string;
  readonly installDir: string;
  readonly provider: {
    readonly provider: string;
    readonly model: string | null;
    readonly configured: boolean;
  };
  readonly agents: readonly {
    readonly id: string;
    readonly name: string;
    readonly status: string;
    readonly version?: string;
  }[];
}

/** 诊断范围参数。 */
export interface DiagnosticsRequest {
  /** 截取天数；缺省 3。 */
  readonly days?: number;
}

/** 固定的排除项；界面会原样展示。 */
export const DIAGNOSTICS_EXCLUDED: readonly DiagnosticsExclusion[] = [
  { path: "config.json", reason: "可能包含模型服务非敏感设置，无需排障" },
  { path: "control.json", reason: "包含本机控制令牌" },
  { path: "launcher/control.json", reason: "包含启动器控制令牌" },
  { path: "channels/qq/credentials.json", reason: "QQ 渠道凭据" },
  { path: "sessions/", reason: "会话与消息正文全文" },
  { path: "memories/", reason: "长期记忆正文" },
  { path: "individual/", reason: "个体身份、人格档案与审计记录" },
  { path: "home/", reason: "个人空间里的日记、笔记、书籍与作品" },
  { path: "life/", reason: "内在状态、自主活动记录与目标" },
  { path: "growth/", reason: "兴趣、长期目标、作品索引与周期反思" },
  { path: "relations/", reason: "联系人档案、关系指标与社交审计" },
  { path: "environment/", reason: "环境感知快照与主客体隔离审计" },
  { path: "multimodal/", reason: "多模态解析缓存与受控电脑空间配置" },
  { path: "budget/", reason: "月度预算配置与账本明细" },
  { path: "backups/", reason: "用户数据归档" },
  { path: "desktop-screenshots/", reason: "桌面截图可能包含敏感信息" },
  { path: "usage/", reason: "用量明细与费用记录，不属于启动排障最小集合" },
];

/** 脱敏规则的可读描述；写入 manifest 与包内 README。 */
export const DIAGNOSTICS_REDACTION_RULES: readonly string[] = [
  "字段名命中 apiKey/token/secret/password/authorization/cookie/credential 时整值替换为 [REDACTED]",
  "字段名命中 text/content/message/prompt/reply/detail/params/result/stdout/stderr 时替换为 [REDACTED_TEXT]",
  "已知密钥形态：sk-... → sk-***，Bearer ... → Bearer ***，api_key=.../token=.../secret=... → ***",
  "普通字符串截断到 200 字符，每行截断到 1000 字符",
  "凭据、会话、记忆、个体档案、个人空间、生活/成长/关系/环境/多模态/预算数据、备份、桌面截图、config.json 与 control.json 不进入诊断包",
];

/** 规范化天数：缺省 3，越界报错，超过上限直接拒绝。 */
export function normalizeRangeDays(value: number | undefined): number {
  if (value === undefined) {
    return DEFAULT_RANGE_DAYS;
  }
  if (!Number.isInteger(value) || value < MIN_RANGE_DAYS || value > MAX_RANGE_DAYS) {
    throw new Error(
      `诊断范围必须是 ${MIN_RANGE_DAYS}-${MAX_RANGE_DAYS} 之间的整数天`,
    );
  }
  return value;
}

/** 按结束时间与天数算出范围。 */
export function buildRange(
  days: number,
  now: Date,
): DiagnosticsRange {
  const to = now.toISOString();
  const from = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
  return { days, from, to };
}
