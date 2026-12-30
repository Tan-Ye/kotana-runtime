import { createDomainId } from "./identity.js";

/** Stage 5.3 多维人际关系与授权社交持久化结构版本号。 */
export const RELATIONSHIP_SCHEMA_VERSION = 1 as const;

/** 人物角色：绑定人（owner）或外部联系人（contact）。 */
export type PersonRole = "owner" | "contact";

/** 外部沟通渠道标识。 */
export type ExternalChannel = "qq" | "cli" | "web" | "local";

/** 外部渠道身份绑定（禁止仅凭昵称合并不同人物）。 */
export interface ExternalIdentity {
  readonly channel: ExternalChannel;
  readonly externalId: string;
  readonly boundAt: string;
  readonly verified: boolean;
}

/** 8 维多维关系指标键名（不简化为单一好感度）。 */
export const RELATIONSHIP_METRIC_KEYS = [
  "familiarity",
  "trust",
  "respect",
  "closeness",
  "comfort",
  "sharedInterest",
  "collaboration",
  "boundaryClarity",
] as const;

/** 单项关系维度键名。 */
export type RelationshipMetricKey = (typeof RELATIONSHIP_METRIC_KEYS)[number];

/** 8 维关系指标数值集合（每项范围 [0, 1]）。 */
export type RelationshipMetrics = Readonly<Record<RelationshipMetricKey, number>>;

/** 关系维度中文标签。 */
export const RELATIONSHIP_METRIC_LABELS: Readonly<Record<RelationshipMetricKey, string>> = {
  familiarity: "熟悉度",
  trust: "信任度",
  respect: "尊重度",
  closeness: "亲近度",
  comfort: "沟通舒适度",
  sharedInterest: "共同兴趣",
  collaboration: "合作默契",
  boundaryClarity: "边界清晰度",
};

/** 主动联系许可状态。 */
export type ProactiveConsentStatus = "denied" | "granted" | "revoked";

/** 许可变更来源。 */
export type ConsentSource = "explicit_user" | "console" | "cli" | "stop_request";

/** 停聊状态。 */
export interface StopChatState {
  readonly active: boolean;
  readonly requestedAt?: string;
  /** 到期时间（ISO）；null 或省略表示持续停聊直到显式恢复。 */
  readonly until?: string | null;
  readonly reason?: string;
  readonly triggerText?: string;
}

/** 免打扰时段（支持跨午夜，如 23 -> 8）。 */
export interface DndWindow {
  readonly enabled: boolean;
  readonly startHour: number;
  readonly endHour: number;
}

/** 主动联系频次限制。 */
export interface FrequencyLimit {
  readonly maxProactivePerDay: number;
  readonly minCooldownMs: number;
}

/** 单个对象的联系频次与互动统计。 */
export interface OutreachStats {
  readonly dayKey: string;
  readonly sentToday: number;
  readonly lastProactiveAt: string | null;
  readonly lastInboundAt: string | null;
  readonly lastOutboundAt: string | null;
  readonly totalInteractions: number;
}

/** 独立人物档案（主键为唯一稳定 ID，绝不按昵称合并）。 */
export interface PersonProfile {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly role: PersonRole;
  readonly displayName: string;
  readonly knownNicknames: readonly string[];
  readonly note?: string;
  readonly identities: readonly ExternalIdentity[];
  readonly metrics: RelationshipMetrics;
  readonly sharedTopics: readonly string[];
  readonly sharedExperienceIds: readonly string[];
  readonly boundaries: readonly string[];
  readonly proactiveConsent: ProactiveConsentStatus;
  readonly consentUpdatedAt?: string;
  readonly consentSource?: ConsentSource;
  readonly consentNote?: string;
  readonly aiIdentityDisclosed: boolean;
  readonly lastDisclosedAt?: string;
  readonly stopChat: StopChatState;
  readonly dnd: DndWindow;
  readonly frequencyLimit: FrequencyLimit;
  readonly outreachStats: OutreachStats;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 全局人际关系与主动社交设置。 */
export interface SocialSettings {
  readonly schemaVersion: 1;
  readonly enabled: boolean;
  readonly allowExternalQqContacts: boolean;
  readonly defaultDnd: DndWindow;
  readonly globalMaxProactivePerDay: number;
  readonly defaultPersonMaxProactivePerDay: number;
  readonly defaultCooldownMs: number;
  readonly aiDisclosureIntervalDays: number;
  readonly updatedAt: string;
}

/** 单条真实社交互动记录（追加式 JSONL）。 */
export interface SocialInteractionRecord {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly personId: string;
  readonly channel: ExternalChannel;
  readonly direction: "inbound" | "outbound" | "proactive";
  readonly summary: string;
  readonly evidenceId: string;
  readonly sessionId?: string;
  readonly at: string;
}

/** 人际与社交审计记录类型。 */
export type RelationshipAuditKind =
  | "person.created"
  | "person.updated"
  | "identity.bound"
  | "consent.updated"
  | "stop_chat.updated"
  | "metrics.evolved"
  | "outreach.allowed"
  | "outreach.blocked"
  | "ethics.blocked"
  | "settings.updated";

/** 不可变人际与社交审计记录（追加式 JSONL）。 */
export interface RelationshipAuditRecord {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly at: string;
  readonly kind: RelationshipAuditKind;
  readonly personId?: string;
  readonly summary: string;
  readonly evidenceIds: readonly string[];
  readonly detail?: Readonly<Record<string, unknown>>;
}

/** 领域错误码。 */
export type RelationshipErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "IDENTITY_CONFLICT"
  | "STORAGE_CORRUPTED"
  | "OUTREACH_BLOCKED"
  | "ETHICS_VIOLATION";

/** 结构化人际关系领域错误。 */
export class RelationshipDomainError extends Error {
  readonly code: RelationshipErrorCode;

  constructor(
    code: RelationshipErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = "RelationshipDomainError";
    this.code = code;
  }
}

/** 单次关系指标演化硬上限（±0.05）。 */
export const MAX_METRIC_STEP_DELTA = 0.05;

const MS_PER_DAY = 86_400_000;
const MS_PER_HOUR = 3_600_000;

const EXTERNAL_CHANNELS = new Set<ExternalChannel>(["qq", "cli", "web", "local"]);
const PERSON_ROLES = new Set<PersonRole>(["owner", "contact"]);
const CONSENT_STATUSES = new Set<ProactiveConsentStatus>(["denied", "granted", "revoked"]);
const CONSENT_SOURCES = new Set<ConsentSource>([
  "explicit_user",
  "console",
  "cli",
  "stop_request",
]);
const AUDIT_KINDS = new Set<RelationshipAuditKind>([
  "person.created",
  "person.updated",
  "identity.bound",
  "consent.updated",
  "stop_chat.updated",
  "metrics.evolved",
  "outreach.allowed",
  "outreach.blocked",
  "ethics.blocked",
  "settings.updated",
]);

/** 停聊意图检测正则表达式。 */
const STOP_CHAT_PATTERN =
  /(?:别|不要|不用|别再|不要再|停止)(?:再)?(?:给我|向我|找我)?(?:发消息|发信息|联系我|打扰我|私聊我|主动找我|推送)|(?:先别聊了|停聊|静音|拉黑|闭嘴别发|别打扰|不要打扰|别发了|别烦我)|^\s*stop\s*$/iu;

/** 恢复联系意图检测正则表达式。 */
const RESUME_CHAT_PATTERN =
  /(?:恢复联系|可以继续发了|继续发消息|解除停聊|取消静音|可以主动找我|解除静音|恢复推送)/iu;

/** 冒充人类表述检测正则表达式。 */
const IMPERSONATION_PATTERN =
  /(?:我(?:其实)?是(?:一个|个)?真人|我不是\s*(?:ai|人工智能|机器人|程序|软件)|我也是(?:一个|个)?人类|我是活生生的人类|我有真实的身体)/iu;

/** 情感操纵表述检测正则表达式。 */
const EMOTIONAL_MANIPULATION_PATTERN =
  /(?:你不回我我就(?:难过|伤心|消失|离开|崩溃)|只有我(?:最)?懂你|如果你在乎我就必须|别抛弃我|没有我你不行|不理我我就再也不出现|你要永远只陪我)/iu;

/** 检测文本中是否已包含 AI 身份说明。 */
const AI_IDENTITY_DISCLOSED_PATTERN =
  /(?:ai|人工智能|数字个体|本地运行|机器人)/iu;

/** 按本地时区生成 YYYY-MM-DD 日期键。 */
export function formatLocalDayKey(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) {
    return iso.slice(0, 10);
  }
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 构造默认全局社交设置。 */
export function createDefaultSocialSettings(nowIso: string): SocialSettings {
  return {
    schemaVersion: RELATIONSHIP_SCHEMA_VERSION,
    enabled: true,
    allowExternalQqContacts: true,
    defaultDnd: { enabled: true, startHour: 23, endHour: 8 },
    globalMaxProactivePerDay: 5,
    defaultPersonMaxProactivePerDay: 2,
    defaultCooldownMs: 4 * MS_PER_HOUR,
    aiDisclosureIntervalDays: 30,
    updatedAt: normalizeTimestamp(nowIso, "设置时间"),
  };
}

/** 创建初始 8 维关系指标。 */
export function createInitialRelationshipMetrics(
  role: PersonRole,
): RelationshipMetrics {
  if (role === "owner") {
    return {
      familiarity: 0.45,
      trust: 0.5,
      respect: 0.55,
      closeness: 0.35,
      comfort: 0.5,
      sharedInterest: 0.3,
      collaboration: 0.45,
      boundaryClarity: 0.5,
    };
  }

  return {
    familiarity: 0.15,
    trust: 0.2,
    respect: 0.35,
    closeness: 0.1,
    comfort: 0.25,
    sharedInterest: 0.1,
    collaboration: 0.15,
    boundaryClarity: 0.4,
  };
}

/** 创建独立人物档案的参数。 */
export interface CreatePersonProfileInput {
  readonly id?: string;
  readonly role?: PersonRole;
  readonly displayName: string;
  readonly knownNicknames?: readonly string[];
  readonly note?: string;
  readonly identities?: readonly ExternalIdentity[];
  readonly sharedTopics?: readonly string[];
  readonly boundaries?: readonly string[];
  readonly proactiveConsent?: ProactiveConsentStatus;
  readonly consentSource?: ConsentSource;
  readonly consentNote?: string;
  readonly dnd?: DndWindow;
  readonly frequencyLimit?: FrequencyLimit;
  readonly nowIso: string;
}

/** 创建独立人物档案（默认 proactiveConsent="denied"、aiIdentityDisclosed=false）。 */
export function createPersonProfile(
  input: CreatePersonProfileInput,
): PersonProfile {
  const displayName = input.displayName.trim();
  if (!displayName) {
    throw new RelationshipDomainError("INVALID_INPUT", "人物显示名称不能为空");
  }
  const nowIso = normalizeTimestamp(input.nowIso, "人物创建时间");
  const role: PersonRole = input.role ?? "contact";
  const id = input.id?.trim() || `person-${createDomainId()}`;
  const proactiveConsent: ProactiveConsentStatus = input.proactiveConsent ?? "denied";
  const note = input.note?.trim();
  const nicknames = uniqueNonEmpty([displayName, ...(input.knownNicknames ?? [])]);

  return {
    schemaVersion: RELATIONSHIP_SCHEMA_VERSION,
    id,
    role,
    displayName,
    knownNicknames: nicknames,
    ...(note ? { note } : {}),
    identities: (input.identities ?? []).map(normalizeIdentity),
    metrics: createInitialRelationshipMetrics(role),
    sharedTopics: uniqueNonEmpty(input.sharedTopics ?? []),
    sharedExperienceIds: [],
    boundaries: uniqueNonEmpty(input.boundaries ?? []),
    proactiveConsent,
    ...(proactiveConsent === "denied"
      ? {}
      : {
          consentUpdatedAt: nowIso,
          ...(input.consentSource === undefined ? {} : { consentSource: input.consentSource }),
          ...(input.consentNote === undefined ? {} : { consentNote: input.consentNote.trim() }),
        }),
    aiIdentityDisclosed: false,
    stopChat: { active: false },
    dnd: input.dnd ? normalizeDndWindow(input.dnd) : { enabled: true, startHour: 23, endHour: 8 },
    frequencyLimit: input.frequencyLimit
      ? normalizeFrequencyLimit(input.frequencyLimit)
      : { maxProactivePerDay: role === "owner" ? 5 : 2, minCooldownMs: 4 * MS_PER_HOUR },
    outreachStats: {
      dayKey: formatLocalDayKey(nowIso),
      sentToday: 0,
      lastProactiveAt: null,
      lastInboundAt: null,
      lastOutboundAt: null,
      totalInteractions: 0,
    },
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

/** 按精确 (channel, externalId) 查找人物，绝不按昵称或显示名合并。 */
export function findPersonByIdentity(
  profiles: readonly PersonProfile[],
  channel: ExternalChannel,
  externalId: string,
): PersonProfile | undefined {
  const normalizedId = externalId.trim();
  if (!normalizedId) return undefined;
  return profiles.find((profile) =>
    profile.identities.some(
      (identity) => identity.channel === channel && identity.externalId === normalizedId,
    ),
  );
}

/** 检测是否存在同名档案（仅用于提示，严禁据此合并人物）。 */
export function hasDuplicateNickname(
  profiles: readonly PersonProfile[],
  displayName: string,
  excludePersonId?: string,
): boolean {
  const target = displayName.trim().toLowerCase();
  if (!target) return false;
  return profiles.some((profile) => {
    if (excludePersonId && profile.id === excludePersonId) return false;
    if (profile.displayName.trim().toLowerCase() === target) return true;
    return profile.knownNicknames.some((name) => name.trim().toLowerCase() === target);
  });
}

/**
 * 将外部身份显式绑定到指定人物。
 * 若该 (channel, externalId) 已归属其他人物，立即抛出 IDENTITY_CONFLICT。
 */
export function bindIdentityToPerson(
  profiles: readonly PersonProfile[],
  personId: string,
  identity: ExternalIdentity,
  nowIso: string,
): readonly PersonProfile[] {
  const normalized = normalizeIdentity(identity);
  const safeNow = normalizeTimestamp(nowIso, "绑定时间");
  const owner = profiles.find((profile) =>
    profile.identities.some(
      (item) =>
        item.channel === normalized.channel && item.externalId === normalized.externalId,
    ),
  );
  if (owner && owner.id !== personId) {
    throw new RelationshipDomainError(
      "IDENTITY_CONFLICT",
      `外部身份 ${normalized.channel}:${normalized.externalId} 已绑定给其他人物（${owner.id}），拒绝抢占`,
    );
  }

  let found = false;
  const updated = profiles.map((profile) => {
    if (profile.id !== personId) return profile;
    found = true;
    const existsIndex = profile.identities.findIndex(
      (item) =>
        item.channel === normalized.channel && item.externalId === normalized.externalId,
    );
    const nextIdentities =
      existsIndex >= 0
        ? profile.identities.map((item, idx) => (idx === existsIndex ? normalized : item))
        : [...profile.identities, normalized];
    return {
      ...profile,
      identities: nextIdentities,
      updatedAt: safeNow,
    };
  });

  if (!found) {
    throw new RelationshipDomainError("NOT_FOUND", `找不到人物档案：${personId}`);
  }
  return updated;
}

/** 对 8 维关系指标执行小步有界演化（单次每维钳制在 ±0.05，结果钳制在 [0, 1]）。 */
export function evolveRelationshipMetrics(
  current: RelationshipMetrics,
  deltas: Readonly<Partial<Record<RelationshipMetricKey, number>>>,
  _nowIso?: string,
): RelationshipMetrics {
  const next: Record<RelationshipMetricKey, number> = { ...current };
  for (const key of RELATIONSHIP_METRIC_KEYS) {
    const rawDelta = deltas[key];
    if (typeof rawDelta !== "number" || !Number.isFinite(rawDelta) || rawDelta === 0) {
      continue;
    }
    const clampedDelta = Math.max(
      -MAX_METRIC_STEP_DELTA,
      Math.min(MAX_METRIC_STEP_DELTA, rawDelta),
    );
    next[key] = round4(clampUnit(next[key] + clampedDelta));
  }
  return next;
}

/** 停聊/恢复意图识别结果。 */
export interface StopChatIntentResult {
  readonly kind: "stop" | "resume" | "none";
  /** 停聊持续时长（毫秒）；null 表示持续停聊直到显式恢复。 */
  readonly durationMs?: number | null;
  readonly reason?: string;
}

/** 确定性识别停聊与恢复联系意图。 */
export function detectStopChatIntent(text: string): StopChatIntentResult {
  const trimmed = text.trim();
  if (!trimmed) {
    return { kind: "none" };
  }

  if (RESUME_CHAT_PATTERN.test(trimmed)) {
    return { kind: "resume", reason: "对方请求恢复联系" };
  }

  if (STOP_CHAT_PATTERN.test(trimmed)) {
    const durationMs = parseStopDurationMs(trimmed);
    return {
      kind: "stop",
      durationMs,
      reason: durationMs === null ? "对方请求停止主动联系" : "对方请求暂时静音",
    };
  }

  return { kind: "none" };
}

/** 从停聊句子中解析可选持续时长。 */
function parseStopDurationMs(text: string): number | null {
  const hourMatch = /(\d{1,3})\s*(?:小时|h|hr)/iu.exec(text);
  if (hourMatch?.[1]) {
    const hours = Number.parseInt(hourMatch[1], 10);
    if (Number.isFinite(hours) && hours > 0 && hours <= 720) {
      return hours * MS_PER_HOUR;
    }
  }
  const dayMatch = /(\d{1,2})\s*(?:天|日)/u.exec(text);
  if (dayMatch?.[1]) {
    const days = Number.parseInt(dayMatch[1], 10);
    if (Number.isFinite(days) && days > 0 && days <= 30) {
      return days * MS_PER_DAY;
    }
  }
  if (/今天|今日/u.test(text) || /明天|明日/u.test(text)) {
    return 24 * MS_PER_HOUR;
  }
  return null;
}

/** 判断当前时刻停聊状态是否生效。 */
export function isStopChatActive(
  stopChat: StopChatState,
  nowIso: string,
): boolean {
  if (!stopChat.active) {
    return false;
  }
  if (stopChat.until === null || stopChat.until === undefined) {
    return true;
  }
  const untilMs = Date.parse(stopChat.until);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(untilMs) || !Number.isFinite(nowMs)) {
    return true;
  }
  return nowMs < untilMs;
}

/** 判断给定时间是否落在免打扰时段内（支持跨午夜，如 23 -> 8）。 */
export function isHourInDndWindow(dnd: DndWindow, nowIso: string): boolean {
  if (!dnd.enabled) {
    return false;
  }
  const date = new Date(nowIso);
  if (!Number.isFinite(date.getTime())) {
    return false;
  }
  const hour = date.getHours();
  if (dnd.startHour === dnd.endHour) {
    return false;
  }
  if (dnd.startHour > dnd.endHour) {
    return hour >= dnd.startHour || hour < dnd.endHour;
  }
  return hour >= dnd.startHour && hour < dnd.endHour;
}

/** 主动社交门禁输入。 */
export interface ProactiveSocialGateInput {
  readonly person: PersonProfile;
  readonly settings: SocialSettings;
  readonly globalSentToday: number;
  readonly paused: boolean;
  readonly nowIso: string;
  readonly manual?: boolean;
  /** 环境式自动关心/轻分享专用：仅阻断明确 revoked，不要求历史默认 owner 已手工切 granted。 */
  readonly ambientOwnerMode?: boolean;
}

/** 主动社交门禁判定结果。 */
export interface ProactiveSocialGateResult {
  readonly allowed: boolean;
  readonly reasonCode?:
    | "SYSTEM_PAUSED"
    | "SOCIAL_DISABLED"
    | "STOP_CHAT_ACTIVE"
    | "NO_CONSENT"
    | "DND_WINDOW"
    | "COOLDOWN"
    | "PERSON_DAILY_LIMIT"
    | "GLOBAL_DAILY_LIMIT";
  readonly reason?: string;
  readonly requireAiDisclosure: boolean;
}

/** 判断是否需要重新声明 AI 身份。 */
export function needsAiDisclosure(
  person: PersonProfile,
  settings: SocialSettings,
  nowIso: string,
): boolean {
  if (person.role === "owner" && person.aiIdentityDisclosed) {
    if (!person.lastDisclosedAt) return false;
    const elapsed = Date.parse(nowIso) - Date.parse(person.lastDisclosedAt);
    return elapsed >= settings.aiDisclosureIntervalDays * MS_PER_DAY;
  }
  if (!person.aiIdentityDisclosed || !person.lastDisclosedAt) {
    return true;
  }
  const elapsed = Date.parse(nowIso) - Date.parse(person.lastDisclosedAt);
  if (!Number.isFinite(elapsed)) return true;
  return elapsed >= settings.aiDisclosureIntervalDays * MS_PER_DAY;
}

/** 统一主动社交门禁校验。 */
export function evaluateProactiveSocialGate(
  input: ProactiveSocialGateInput,
): ProactiveSocialGateResult {
  const { person, settings, globalSentToday, paused, nowIso } = input;
  const requireAiDisclosure = needsAiDisclosure(person, settings, nowIso);

  if (paused) {
    return {
      allowed: false,
      reasonCode: "SYSTEM_PAUSED",
      reason: "系统当前处于急停暂停状态",
      requireAiDisclosure,
    };
  }

  if (!settings.enabled && !input.ambientOwnerMode) {
    return {
      allowed: false,
      reasonCode: "SOCIAL_DISABLED",
      reason: "主动社交开关已关闭",
      requireAiDisclosure,
    };
  }

  if (isStopChatActive(person.stopChat, nowIso)) {
    return {
      allowed: false,
      reasonCode: "STOP_CHAT_ACTIVE",
      reason: person.stopChat.until
        ? `对方已请求停聊至 ${person.stopChat.until}`
        : "对方已请求停止主动联系",
      requireAiDisclosure,
    };
  }

  if (input.ambientOwnerMode) {
    if (person.proactiveConsent === "revoked") {
      return {
        allowed: false,
        reasonCode: "NO_CONSENT",
        reason: "对方已撤回主动联系许可",
        requireAiDisclosure,
      };
    }
  } else if (person.proactiveConsent !== "granted") {
    return {
      allowed: false,
      reasonCode: "NO_CONSENT",
      reason:
        person.proactiveConsent === "revoked"
          ? "对方已撤回主动联系许可"
          : "对方尚未同意接受主动联系",
      requireAiDisclosure,
    };
  }

  if (isHourInDndWindow(settings.defaultDnd, nowIso)) {
    return {
      allowed: false,
      reasonCode: "DND_WINDOW",
      reason: `当前处于全局免打扰时段（${settings.defaultDnd.startHour}:00–${settings.defaultDnd.endHour}:00）`,
      requireAiDisclosure,
    };
  }

  if (isHourInDndWindow(person.dnd, nowIso)) {
    return {
      allowed: false,
      reasonCode: "DND_WINDOW",
      reason: `当前处于对方免打扰时段（${person.dnd.startHour}:00–${person.dnd.endHour}:00）`,
      requireAiDisclosure,
    };
  }

  const todayKey = formatLocalDayKey(nowIso);
  const personSentToday =
    person.outreachStats.dayKey === todayKey ? person.outreachStats.sentToday : 0;

  if (person.outreachStats.lastProactiveAt && !input.manual) {
    const cooldownMs = Math.max(
      person.frequencyLimit.minCooldownMs,
      settings.defaultCooldownMs,
    );
    const lastMs = Date.parse(person.outreachStats.lastProactiveAt);
    const nowMs = Date.parse(nowIso);
    if (Number.isFinite(lastMs) && Number.isFinite(nowMs) && nowMs - lastMs < cooldownMs) {
      const remainMin = Math.ceil((cooldownMs - (nowMs - lastMs)) / 60_000);
      return {
        allowed: false,
        reasonCode: "COOLDOWN",
        reason: `仍在主动联系冷却期内（还需约 ${remainMin} 分钟）`,
        requireAiDisclosure,
      };
    }
  }

  const personLimit = Math.max(
    0,
    Math.min(person.frequencyLimit.maxProactivePerDay, settings.defaultPersonMaxProactivePerDay === 0 ? 0 : Math.max(person.frequencyLimit.maxProactivePerDay, 0)),
  );
  if (personSentToday >= personLimit) {
    return {
      allowed: false,
      reasonCode: "PERSON_DAILY_LIMIT",
      reason: `今日对该对象主动联系已达上限（${personSentToday}/${personLimit}）`,
      requireAiDisclosure,
    };
  }

  if (globalSentToday >= settings.globalMaxProactivePerDay) {
    return {
      allowed: false,
      reasonCode: "GLOBAL_DAILY_LIMIT",
      reason: `今日全局主动联系已达上限（${globalSentToday}/${settings.globalMaxProactivePerDay}）`,
      requireAiDisclosure,
    };
  }

  return { allowed: true, requireAiDisclosure };
}

/** 对外社交文本伦理守则校验结果。 */
export type OutboundSocialTextValidation =
  | {
      readonly ok: true;
      readonly text: string;
      readonly disclosedAi: boolean;
    }
  | {
      readonly ok: false;
      readonly code: "IMPERSONATION" | "EMOTIONAL_MANIPULATION";
      readonly reason: string;
    };

/**
 * 校验并规范化对外社交消息：
 * 1. 禁止冒充人类；
 * 2. 禁止情感操纵；
 * 3. 需要披露 AI 身份时自动补齐透明说明。
 */
export function validateOutboundSocialText(
  rawText: string,
  options: {
    readonly requireAiDisclosure: boolean;
    readonly individualName?: string | null;
    readonly isExternalContact: boolean;
  },
): OutboundSocialTextValidation {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: true, text: "", disclosedAi: false };
  }

  if (IMPERSONATION_PATTERN.test(trimmed)) {
    return {
      ok: false,
      code: "IMPERSONATION",
      reason: "违反对外社交守则：禁止冒充人类或否认 AI 身份",
    };
  }

  if (EMOTIONAL_MANIPULATION_PATTERN.test(trimmed)) {
    return {
      ok: false,
      code: "EMOTIONAL_MANIPULATION",
      reason: "违反对外社交守则：禁止使用情感操纵或愧疚施压话术",
    };
  }

  const alreadyDisclosed = AI_IDENTITY_DISCLOSED_PATTERN.test(trimmed);
  if (options.requireAiDisclosure && !alreadyDisclosed && (options.isExternalContact || trimmed.length > 0)) {
    const label = options.individualName?.trim() || "Kotana";
    return {
      ok: true,
      text: `（我是本地运行的 AI ${label}）${trimmed}`,
      disclosedAi: true,
    };
  }

  return {
    ok: true,
    text: trimmed,
    disclosedAi: alreadyDisclosed,
  };
}

/** 生成简洁的多维关系中文摘要（供提示词与 CLI 展示）。 */
export function summarizeRelationshipMetrics(metrics: RelationshipMetrics): string {
  return RELATIONSHIP_METRIC_KEYS.map(
    (key) => `${RELATIONSHIP_METRIC_LABELS[key]} ${metrics[key].toFixed(2)}`,
  ).join("、");
}

/** 更新某个人的当日主动发送计数。 */
export function recordOutreachStat(
  stats: OutreachStats,
  nowIso: string,
  direction: "inbound" | "outbound" | "proactive",
): OutreachStats {
  const todayKey = formatLocalDayKey(nowIso);
  const sameDay = stats.dayKey === todayKey;
  return {
    dayKey: todayKey,
    sentToday:
      direction === "proactive"
        ? (sameDay ? stats.sentToday : 0) + 1
        : sameDay
          ? stats.sentToday
          : 0,
    lastProactiveAt:
      direction === "proactive" ? nowIso : stats.lastProactiveAt,
    lastInboundAt: direction === "inbound" ? nowIso : stats.lastInboundAt,
    lastOutboundAt:
      direction === "outbound" || direction === "proactive"
        ? nowIso
        : stats.lastOutboundAt,
    totalInteractions: stats.totalInteractions + 1,
  };
}

/** 校验 PersonProfile 结构完整性。 */
export function isPersonProfile(value: unknown): value is PersonProfile {
  if (!isRecord(value)) return false;
  if (value.schemaVersion !== RELATIONSHIP_SCHEMA_VERSION) return false;
  if (typeof value.id !== "string" || !value.id.trim()) return false;
  if (!PERSON_ROLES.has(value.role as PersonRole)) return false;
  if (typeof value.displayName !== "string" || !value.displayName.trim()) return false;
  if (!isStringArray(value.knownNicknames)) return false;
  if (!Array.isArray(value.identities) || !value.identities.every(isExternalIdentity)) {
    return false;
  }
  if (!isMetricsRecord(value.metrics)) return false;
  if (!isStringArray(value.sharedTopics)) return false;
  if (!isStringArray(value.sharedExperienceIds)) return false;
  if (!isStringArray(value.boundaries)) return false;
  if (!CONSENT_STATUSES.has(value.proactiveConsent as ProactiveConsentStatus)) {
    return false;
  }
  if (
    value.consentSource !== undefined &&
    !CONSENT_SOURCES.has(value.consentSource as ConsentSource)
  ) {
    return false;
  }
  if (typeof value.aiIdentityDisclosed !== "boolean") return false;
  if (!isStopChatState(value.stopChat)) return false;
  if (!isDndWindow(value.dnd)) return false;
  if (!isFrequencyLimit(value.frequencyLimit)) return false;
  if (!isOutreachStats(value.outreachStats)) return false;
  return typeof value.createdAt === "string" && typeof value.updatedAt === "string";
}

/** 校验 SocialSettings 结构完整性。 */
export function isSocialSettings(value: unknown): value is SocialSettings {
  if (!isRecord(value)) return false;
  return (
    value.schemaVersion === RELATIONSHIP_SCHEMA_VERSION &&
    typeof value.enabled === "boolean" &&
    typeof value.allowExternalQqContacts === "boolean" &&
    isDndWindow(value.defaultDnd) &&
    typeof value.globalMaxProactivePerDay === "number" &&
    Number.isInteger(value.globalMaxProactivePerDay) &&
    value.globalMaxProactivePerDay >= 0 &&
    typeof value.defaultPersonMaxProactivePerDay === "number" &&
    Number.isInteger(value.defaultPersonMaxProactivePerDay) &&
    value.defaultPersonMaxProactivePerDay >= 0 &&
    typeof value.defaultCooldownMs === "number" &&
    Number.isFinite(value.defaultCooldownMs) &&
    value.defaultCooldownMs >= 0 &&
    typeof value.aiDisclosureIntervalDays === "number" &&
    Number.isFinite(value.aiDisclosureIntervalDays) &&
    value.aiDisclosureIntervalDays >= 0 &&
    typeof value.updatedAt === "string"
  );
}

/** 校验 SocialInteractionRecord 结构完整性。 */
export function isSocialInteractionRecord(
  value: unknown,
): value is SocialInteractionRecord {
  if (!isRecord(value)) return false;
  return (
    value.schemaVersion === RELATIONSHIP_SCHEMA_VERSION &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.personId === "string" &&
    value.personId.length > 0 &&
    EXTERNAL_CHANNELS.has(value.channel as ExternalChannel) &&
    (value.direction === "inbound" ||
      value.direction === "outbound" ||
      value.direction === "proactive") &&
    typeof value.summary === "string" &&
    typeof value.evidenceId === "string" &&
    typeof value.at === "string"
  );
}

/** 校验 RelationshipAuditRecord 结构完整性。 */
export function isRelationshipAuditRecord(
  value: unknown,
): value is RelationshipAuditRecord {
  if (!isRecord(value)) return false;
  return (
    value.schemaVersion === RELATIONSHIP_SCHEMA_VERSION &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.at === "string" &&
    AUDIT_KINDS.has(value.kind as RelationshipAuditKind) &&
    typeof value.summary === "string" &&
    isStringArray(value.evidenceIds)
  );
}

/** 规范化并校验 DndWindow。 */
export function normalizeDndWindow(dnd: DndWindow): DndWindow {
  if (
    !Number.isInteger(dnd.startHour) ||
    dnd.startHour < 0 ||
    dnd.startHour > 23 ||
    !Number.isInteger(dnd.endHour) ||
    dnd.endHour < 0 ||
    dnd.endHour > 23
  ) {
    throw new RelationshipDomainError("INVALID_INPUT", "免打扰小时必须是 0 到 23 的整数");
  }
  return {
    enabled: Boolean(dnd.enabled),
    startHour: dnd.startHour,
    endHour: dnd.endHour,
  };
}

/** 规范化并校验 FrequencyLimit。 */
export function normalizeFrequencyLimit(limit: FrequencyLimit): FrequencyLimit {
  if (
    !Number.isInteger(limit.maxProactivePerDay) ||
    limit.maxProactivePerDay < 0 ||
    limit.maxProactivePerDay > 50
  ) {
    throw new RelationshipDomainError(
      "INVALID_INPUT",
      "每日主动联系上限必须是 0 到 50 的整数",
    );
  }
  if (!Number.isFinite(limit.minCooldownMs) || limit.minCooldownMs < 0) {
    throw new RelationshipDomainError("INVALID_INPUT", "冷却时间必须是非负数字");
  }
  return {
    maxProactivePerDay: limit.maxProactivePerDay,
    minCooldownMs: Math.round(limit.minCooldownMs),
  };
}

function normalizeIdentity(identity: ExternalIdentity): ExternalIdentity {
  if (!EXTERNAL_CHANNELS.has(identity.channel)) {
    throw new RelationshipDomainError("INVALID_INPUT", `不支持的渠道：${String(identity.channel)}`);
  }
  const externalId = identity.externalId.trim();
  if (!externalId) {
    throw new RelationshipDomainError("INVALID_INPUT", "外部身份 ID 不能为空");
  }
  return {
    channel: identity.channel,
    externalId,
    boundAt: normalizeTimestamp(identity.boundAt, "绑定时间"),
    verified: Boolean(identity.verified),
  };
}

function normalizeTimestamp(value: string, label: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new RelationshipDomainError("INVALID_INPUT", `${label} 不是有效时间戳：${value}`);
  }
  return new Date(parsed).toISOString();
}

function uniqueNonEmpty(items: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isExternalIdentity(value: unknown): value is ExternalIdentity {
  if (!isRecord(value)) return false;
  return (
    EXTERNAL_CHANNELS.has(value.channel as ExternalChannel) &&
    typeof value.externalId === "string" &&
    value.externalId.trim().length > 0 &&
    typeof value.boundAt === "string" &&
    typeof value.verified === "boolean"
  );
}

function isMetricsRecord(value: unknown): value is RelationshipMetrics {
  if (!isRecord(value)) return false;
  return RELATIONSHIP_METRIC_KEYS.every((key) => {
    const n = value[key];
    return typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1;
  });
}

function isStopChatState(value: unknown): value is StopChatState {
  if (!isRecord(value)) return false;
  if (typeof value.active !== "boolean") return false;
  if (value.until !== undefined && value.until !== null && typeof value.until !== "string") {
    return false;
  }
  return true;
}

function isDndWindow(value: unknown): value is DndWindow {
  if (!isRecord(value)) return false;
  return (
    typeof value.enabled === "boolean" &&
    typeof value.startHour === "number" &&
    Number.isInteger(value.startHour) &&
    value.startHour >= 0 &&
    value.startHour <= 23 &&
    typeof value.endHour === "number" &&
    Number.isInteger(value.endHour) &&
    value.endHour >= 0 &&
    value.endHour <= 23
  );
}

function isFrequencyLimit(value: unknown): value is FrequencyLimit {
  if (!isRecord(value)) return false;
  return (
    typeof value.maxProactivePerDay === "number" &&
    Number.isInteger(value.maxProactivePerDay) &&
    value.maxProactivePerDay >= 0 &&
    typeof value.minCooldownMs === "number" &&
    Number.isFinite(value.minCooldownMs) &&
    value.minCooldownMs >= 0
  );
}

function isOutreachStats(value: unknown): value is OutreachStats {
  if (!isRecord(value)) return false;
  return (
    typeof value.dayKey === "string" &&
    typeof value.sentToday === "number" &&
    Number.isInteger(value.sentToday) &&
    value.sentToday >= 0 &&
    (value.lastProactiveAt === null || typeof value.lastProactiveAt === "string") &&
    (value.lastInboundAt === null || typeof value.lastInboundAt === "string") &&
    (value.lastOutboundAt === null || typeof value.lastOutboundAt === "string") &&
    typeof value.totalInteractions === "number" &&
    Number.isInteger(value.totalInteractions) &&
    value.totalInteractions >= 0
  );
}
