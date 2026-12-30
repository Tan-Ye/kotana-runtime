/**
 * Stage 5.4：环境感知与主客体隔离领域模型（WorldState）。
 *
 * 铁律：
 * 1. 严格区分 `owner`（用户本机活动）与 `self`（Kotana 自身自主活动）；
 * 2. 采集不可用或无数据时，状态严格保持 `unknown`，绝不依靠模型猜测；
 * 3. 用户听歌、看视频、搜索或使用桌面软件绝不能归入 Kotana 自己的经历。
 */
import type { InsightAnalysis } from "../ports/insight-source.js";

/** WorldState 与环境感知配置结构版本号。 */
export const ENVIRONMENT_SCHEMA_VERSION = 1 as const;

/** 活动归属主体。 */
export type ActivityActor = "owner" | "self" | "environment";

/** 用户当前在机状态（无可靠数据时必须为 unknown）。 */
export type UserPresenceState = "focused" | "active" | "idle" | "unknown";

/** 用户活动分类（显式区分音视频媒体活动）。 */
export type UserActivityCategory =
  | "coding"
  | "browsing"
  | "media_audio"
  | "media_video"
  | "communication"
  | "document"
  | "other"
  | "unknown";

/** 本地时段划分。 */
export type DayPart = "morning" | "afternoon" | "evening" | "late_night";

/** 采集器运行态摘要（映射进 WorldState）。 */
export interface CollectorWorldSummary {
  readonly available: boolean;
  readonly running: boolean;
  readonly paused: boolean;
  readonly probeState: string;
  readonly todayTotal: number;
  readonly lastEventAt?: string;
  readonly diagnostic?: string;
}

/** 单条已观测到的用户活动条目（固定 actor: "owner"）。 */
export interface ObservedUserActivityItem {
  readonly actor: "owner";
  readonly name: string;
  readonly category: UserActivityCategory;
  readonly rawCategory: string;
  readonly durationMs: number;
  readonly isMedia: boolean;
}

/** 用户本机活动观测快照（严格归属 owner）。 */
export interface OwnerActivityObservation {
  readonly actor: "owner";
  readonly presence: UserPresenceState;
  readonly activeMs: number;
  readonly idleMs: number;
  readonly switches: number;
  readonly focusApp: string | null;
  readonly focusLongestMs: number;
  readonly primaryCategory: UserActivityCategory;
  readonly mediaActive: boolean;
  readonly topActivities: readonly ObservedUserActivityItem[];
  readonly recentSearches: readonly string[];
  readonly digest: string | null;
  readonly observedAt: string | null;
}

/** Kotana 自身活动观测快照（严格归属 self）。 */
export interface SelfActivityObservation {
  readonly actor: "self";
  readonly attentionFocus: string;
  readonly activeActivityKind: string | null;
  readonly recentCompletedCount: number;
  readonly recentSummaries: readonly string[];
}

/** 环境感知配置。 */
export interface EnvironmentSettings {
  readonly schemaVersion: 1;
  readonly enabled: boolean;
  readonly injectToPrompt: boolean;
  readonly suppressLightShareWhenOwnerFocused: boolean;
  readonly focusThresholdMs: number;
  readonly updatedAt: string;
}

/** 主客体隔离统计指标。 */
export interface SubjectIsolationStats {
  readonly totalOwnerObservations: number;
  readonly preventedSelfContaminations: number;
  readonly deferredSharesDueToFocus: number;
}

/** 主客体隔离审计类型。 */
export type SubjectIsolationAuditKind =
  | "snapshot.refreshed"
  | "subject.isolated"
  | "share.deferred_owner_focused"
  | "settings.updated";

/** 不可变主客体隔离审计记录（写入 `<dataDir>/environment/audit.jsonl`）。 */
export interface SubjectIsolationAuditRecord {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly at: string;
  readonly kind: SubjectIsolationAuditKind;
  readonly summary: string;
  readonly actor: ActivityActor;
  readonly detail?: Readonly<Record<string, unknown>>;
}

/** 完整 WorldState 只读快照。 */
export interface WorldStateSnapshot {
  readonly schemaVersion: 1;
  readonly observedAt: string;
  readonly timezone: string;
  readonly dayPart: DayPart;
  readonly collector: CollectorWorldSummary;
  readonly ownerActivity: OwnerActivityObservation;
  readonly selfActivity: SelfActivityObservation;
  readonly isolationStats: SubjectIsolationStats;
  readonly settings: EnvironmentSettings;
}

/** 环境感知领域错误码。 */
export type EnvironmentErrorCode = "INVALID_INPUT" | "STORAGE_CORRUPTED";

/** 结构化环境感知领域错误。 */
export class EnvironmentDomainError extends Error {
  readonly code: EnvironmentErrorCode;

  constructor(
    code: EnvironmentErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = "EnvironmentDomainError";
    this.code = code;
  }
}

/** 默认专注时长阈值：20 分钟。 */
export const DEFAULT_FOCUS_THRESHOLD_MS = 20 * 60_000;

/** 判定用户最近活跃的窗口：15 分钟。 */
const RECENT_ACTIVE_WINDOW_MS = 15 * 60_000;

const AUDIO_APP_PATTERN =
  /(?:网易云|cloudmusic|qqmusic|qq\s*音乐|spotify|foobar|apple\s*music|酷狗|kugou|酷我|music|音乐|音频|podcast|播客|audio)/iu;

const VIDEO_APP_PATTERN =
  /(?:bilibili|b站|youtube|vlc|potplayer|mpv|爱奇艺|iqiyi|腾讯视频|优酷|youku|芒果|netflix|douyin|抖音|video|视频|影视|播放器)/iu;

const CODING_APP_PATTERN =
  /(?:vscode|vs\s*code|code\.exe|cursor|webstorm|intellij|pycharm|goland|rider|neovim|vim|terminal|powershell|cmd\.exe|git|dev|coding|programming|开发|编程|终端)/iu;

const DOCUMENT_APP_PATTERN =
  /(?:word|winword|excel|powerpoint|wps|notion|obsidian|typora|pdf|acrobat|acroread|onenote|docs|document|文档|笔记|表格)/iu;

const COMMUNICATION_APP_PATTERN =
  /(?:qq|wechat|weixin|微信|telegram|discord|slack|feishu|飞书|dingtalk|钉钉|teams|outlook|mail|邮件|聊天|社交)/iu;

const BROWSING_APP_PATTERN =
  /(?:chrome|edge|msedge|firefox|safari|brave|arc|opera|browser|浏览器|浏览)/iu;

/** 桌面活动与音视频消费表述（用于防止误记为 Kotana 自身亲身经历）。 */
const OWNER_DESKTOP_ACTIVITY_PATTERN =
  /(?:听歌|听音乐|网易云|cloudmusic|qq\s*音乐|spotify|看视频|刷视频|追剧|看电影|b站|bilibili|youtube|爱奇艺|腾讯视频|刷网页|在电脑上使用|打开了?\s*(?:vs\s*code|chrome|edge|qq|微信))/iu;

const AUDIT_KINDS = new Set<SubjectIsolationAuditKind>([
  "snapshot.refreshed",
  "subject.isolated",
  "share.deferred_owner_focused",
  "settings.updated",
]);

const ACTORS = new Set<ActivityActor>(["owner", "self", "environment"]);

/** 生成默认环境感知设置。 */
export function createDefaultEnvironmentSettings(
  nowIso: string,
): EnvironmentSettings {
  return {
    schemaVersion: ENVIRONMENT_SCHEMA_VERSION,
    enabled: true,
    injectToPrompt: true,
    suppressLightShareWhenOwnerFocused: true,
    focusThresholdMs: DEFAULT_FOCUS_THRESHOLD_MS,
    updatedAt: normalizeTimestamp(nowIso),
  };
}

/** 按本地小时划分时段。 */
export function classifyDayPart(nowIso: string): DayPart {
  const date = new Date(nowIso);
  const hour = Number.isFinite(date.getTime()) ? date.getHours() : 12;
  if (hour >= 6 && hour < 12) return "morning";
  if (hour >= 12 && hour < 18) return "afternoon";
  if (hour >= 18 && hour < 23) return "evening";
  return "late_night";
}

/** 将应用名与原始分类映射到标准用户活动分类。 */
export function classifyAppActivityCategory(
  appName: string,
  rawCategory = "",
): UserActivityCategory {
  const combined = `${appName} ${rawCategory}`.trim();
  if (!combined) return "unknown";
  if (AUDIO_APP_PATTERN.test(combined)) return "media_audio";
  if (VIDEO_APP_PATTERN.test(combined)) return "media_video";
  if (CODING_APP_PATTERN.test(combined)) return "coding";
  if (DOCUMENT_APP_PATTERN.test(combined)) return "document";
  if (COMMUNICATION_APP_PATTERN.test(combined)) return "communication";
  if (BROWSING_APP_PATTERN.test(combined)) return "browsing";
  return "other";
}

/** 判断某段文本是否描述的是桌面/音视频采集类用户活动。 */
export function isOwnerDesktopActivityText(text: string): boolean {
  return OWNER_DESKTOP_ACTIVITY_PATTERN.test(text);
}

/** 创建一个未知状态的用户活动观测（采集不可用或关闭时使用，绝不猜测）。 */
export function createUnknownOwnerActivityObservation(): OwnerActivityObservation {
  return {
    actor: "owner",
    presence: "unknown",
    activeMs: 0,
    idleMs: 0,
    switches: 0,
    focusApp: null,
    focusLongestMs: 0,
    primaryCategory: "unknown",
    mediaActive: false,
    topActivities: [],
    recentSearches: [],
    digest: null,
    observedAt: null,
  };
}

/** 从活动分析报告派生严格归属 `owner` 的用户活动观测快照。 */
export function deriveOwnerActivityObservation(input: {
  readonly analysis?: InsightAnalysis;
  readonly digest?: string;
  readonly nowIso: string;
  readonly focusThresholdMs: number;
}): OwnerActivityObservation {
  const { analysis, digest, nowIso, focusThresholdMs } = input;
  if (!analysis) {
    return createUnknownOwnerActivityObservation();
  }

  const topActivities: ObservedUserActivityItem[] = [...analysis.apps]
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 6)
    .map((app) => {
      const category = classifyAppActivityCategory(
        `${app.name} ${app.apps.join(" ")}`,
        app.category,
      );
      return {
        actor: "owner" as const,
        name: app.name,
        category,
        rawCategory: app.category,
        durationMs: Math.max(0, app.ms),
        isMedia: category === "media_audio" || category === "media_video",
      };
    });

  const primaryCategory: UserActivityCategory =
    topActivities[0]?.category ?? "unknown";
  const mediaActive = topActivities.some((item) => item.isMedia && item.durationMs > 0);
  const focusApp = analysis.focus?.longestApp ?? topActivities[0]?.name ?? null;
  const focusLongestMs = analysis.focus?.longestMs ?? 0;

  const nowMs = Date.parse(nowIso);
  const lastActivityMs =
    typeof analysis.lastActivity === "number" && Number.isFinite(analysis.lastActivity)
      ? analysis.lastActivity
      : NaN;
  const recentlyActive =
    Number.isFinite(nowMs) &&
    Number.isFinite(lastActivityMs) &&
    nowMs - lastActivityMs <= RECENT_ACTIVE_WINDOW_MS;

  let presence: UserPresenceState = "unknown";
  if (analysis.activeMs <= 0 && analysis.idleMs > 0) {
    presence = "idle";
  } else if (analysis.activeMs <= 0 && analysis.idleMs <= 0) {
    presence = "unknown";
  } else if (
    focusLongestMs >= focusThresholdMs &&
    (primaryCategory === "coding" ||
      primaryCategory === "document" ||
      recentlyActive)
  ) {
    presence = "focused";
  } else if (
    recentlyActive &&
    (primaryCategory === "coding" || primaryCategory === "document")
  ) {
    presence = "focused";
  } else if (
    Number.isFinite(lastActivityMs) &&
    Number.isFinite(nowMs) &&
    nowMs - lastActivityMs > RECENT_ACTIVE_WINDOW_MS * 2
  ) {
    presence = "idle";
  } else {
    presence = "active";
  }

  return {
    actor: "owner",
    presence,
    activeMs: Math.max(0, analysis.activeMs),
    idleMs: Math.max(0, analysis.idleMs),
    switches: Math.max(0, analysis.switches),
    focusApp,
    focusLongestMs: Math.max(0, focusLongestMs),
    primaryCategory,
    mediaActive,
    topActivities,
    recentSearches: analysis.searches
      .slice(-5)
      .map((s) => s.query.trim())
      .filter(Boolean),
    digest: digest?.trim() || null,
    observedAt: nowIso,
  };
}

/** 校验 EnvironmentSettings 结构完整性。 */
export function isEnvironmentSettings(
  value: unknown,
): value is EnvironmentSettings {
  if (!isRecord(value)) return false;
  return (
    value.schemaVersion === ENVIRONMENT_SCHEMA_VERSION &&
    typeof value.enabled === "boolean" &&
    typeof value.injectToPrompt === "boolean" &&
    typeof value.suppressLightShareWhenOwnerFocused === "boolean" &&
    typeof value.focusThresholdMs === "number" &&
    Number.isFinite(value.focusThresholdMs) &&
    value.focusThresholdMs >= 60_000 &&
    typeof value.updatedAt === "string"
  );
}

/** 校验 SubjectIsolationAuditRecord 结构完整性。 */
export function isSubjectIsolationAuditRecord(
  value: unknown,
): value is SubjectIsolationAuditRecord {
  if (!isRecord(value)) return false;
  return (
    value.schemaVersion === ENVIRONMENT_SCHEMA_VERSION &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.at === "string" &&
    AUDIT_KINDS.has(value.kind as SubjectIsolationAuditKind) &&
    typeof value.summary === "string" &&
    ACTORS.has(value.actor as ActivityActor)
  );
}

function normalizeTimestamp(value: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new EnvironmentDomainError(
      "INVALID_INPUT",
      `无效的时间戳：${value}`,
    );
  }
  return new Date(parsed).toISOString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
