import { LEGACY_DAFEIYU_PERSONA, type Persona } from "companion-presence";
import { createDomainId } from "./identity.js";

/** Individual Core 领域错误码。 */
export type IndividualErrorCode =
  | "INVALID_IDENTITY"
  | "INVALID_NAME"
  | "INVALID_STYLE"
  | "INVALID_TRAITS"
  | "FORBIDDEN_PERSONALITY_SOURCE"
  | "MISSING_EVIDENCE"
  | "DELTA_LIMIT_EXCEEDED"
  | "WINDOW_LIMIT_EXCEEDED"
  | "BASELINE_DRIFT_EXCEEDED"
  | "AUDIT_NOT_FOUND"
  | "STORAGE_CORRUPTED"
  | "INVALID_TIMESTAMP";

/** Individual Core 结构化领域错误。 */
export class IndividualDomainError extends Error {
  /** 稳定错误码。 */
  readonly code: IndividualErrorCode;

  /** 创建结构化领域错误。 */
  constructor(
    code: IndividualErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = "IndividualDomainError";
    this.code = code;
  }
}

/** 14 维人格特质键名（大五人格 + 9 维扩展倾向）。 */
export const PERSONALITY_TRAIT_KEYS = [
  "openness",
  "conscientiousness",
  "extraversion",
  "agreeableness",
  "emotionalStability",
  "curiosity",
  "independence",
  "creativity",
  "empathy",
  "patience",
  "confidence",
  "humor",
  "caution",
  "reflectiveness",
] as const;

/** 人格特质键名。 */
export type PersonalityTraitKey = (typeof PERSONALITY_TRAIT_KEYS)[number];

/** 人格特质中文标签。 */
export const PERSONALITY_TRAIT_LABELS: Readonly<Record<PersonalityTraitKey, string>> = {
  openness: "开放性",
  conscientiousness: "尽责性",
  extraversion: "外向性",
  agreeableness: "宜人性",
  emotionalStability: "情绪稳定性",
  curiosity: "好奇心",
  independence: "独立性",
  creativity: "创造力",
  empathy: "同理心",
  patience: "耐心",
  confidence: "自信心",
  humor: "幽默感",
  caution: "谨慎程度",
  reflectiveness: "反思倾向",
};

/** 14 维连续数值人格向量（范围 [0, 1]，保留 4 位小数）。 */
export type PersonalityTraits = Readonly<Record<PersonalityTraitKey, number>>;

/** 后天人格缓变硬约束。 */
export const PERSONALITY_EVOLUTION_LIMITS = {
  /** 单维度单次变更绝对值上限。 */
  maxSingleDelta: 0.03,
  /** 滚动窗口内单维度累计变化绝对值上限。 */
  maxWindowDelta: 0.08,
  /** 滚动统计窗口长度（7 天）。 */
  windowMs: 7 * 24 * 60 * 60 * 1000,
  /** 相对先天 baseline 的最大偏离。 */
  maxBaselineDrift: 0.25,
  /** 后天数值下限。 */
  minTraitValue: 0.05,
  /** 后天数值上限。 */
  maxTraitValue: 0.95,
  /** 先天基线相对 0.50 的轻微随机偏移幅度。 */
  baselineJitter: 0.08,
} as const;

/** 名称最大长度（与旧 Persona 兼容）。 */
export const MAX_INDIVIDUAL_NAME_LENGTH = 20;

/** 兼容简介与人设正文最大长度（与旧 Persona 兼容）。 */
export const MAX_COMPAT_SUMMARY_LENGTH = 60;
export const MAX_COMPAT_DESCRIPTION_LENGTH = 2_000;

/** 表达风格短语列表最大条数。 */
export const MAX_STYLE_PHRASES = 12;

/** 单条表达风格短语最大长度。 */
const MAX_STYLE_PHRASE_LENGTH = 40;

/** 个体诞生/来源模式。 */
export type IndividualOriginMode =
  | "fresh_birth"
  | "legacy_dafeiyu"
  | "legacy_imported";

/** 可显式切换的模板类型。 */
export type IndividualTemplateId = "fresh_birth" | "legacy_dafeiyu";

/** 数字生命自我认知结构（只读事实约束）。 */
export interface SelfAwareness {
  readonly isDigitalBeing: true;
  readonly hasPhysicalBody: false;
  readonly modelDecoupled: true;
  readonly zeroFabricatedHistory: true;
  readonly relationshipPreset: "none";
}

/** 名称变更历史记录。 */
export interface NameChangeRecord {
  readonly previousName: string | null;
  readonly nextName: string | null;
  readonly changedAt: string;
  readonly reason: string;
}

/** 持续个体身份。 */
export interface IndividualIdentity {
  /** 全局唯一且永久不变的个体 ID。 */
  readonly individualId: string;
  /** 个体当前名称；全新诞生模式初始为 null（未命名）。 */
  readonly name: string | null;
  /** 诞生或兼容导入来源模式。 */
  readonly originMode: IndividualOriginMode;
  /** 只读自我认知约束。 */
  readonly selfAwareness: SelfAwareness;
  /** 名称变更轨迹。 */
  readonly nameHistory: readonly NameChangeRecord[];
}

/** 出生记录（一经建立永不修改核心字段）。 */
export interface BirthRecord {
  /** 首次诞生 ISO 时间戳。 */
  readonly bornAt: string;
  /** 出生时区。 */
  readonly birthTimezone: string;
  /** 出生模式。 */
  readonly birthMode: IndividualOriginMode;
  /** 用于确定性生成先天 baseline 轻微偏移的种子。 */
  readonly traitSeed: string;
  /** 首次诞生写入的第一条真实经历记忆 ID。 */
  readonly firstExperienceMemoryId: string | null;
  /** 从旧 persona.json 兼容导入时记录原更新时间。 */
  readonly legacyPersonaImportedAt?: string;
}

/** 持久化时间线（三套时间的事实来源）。 */
export interface IndividualTimeline {
  /** 诞生时间（与 birth.bornAt 一致）。 */
  readonly bornAt: string;
  /** 历史已结算的累计实际活跃毫秒数（单调非减）。 */
  readonly accumulatedActiveMs: number;
  /** 当前活跃段起点；未运行或暂停时为 null。 */
  readonly activeSessionStartedAt: string | null;
  /** 最近一次本地心跳时间（用于崩溃时保守结算活跃时长）。 */
  readonly lastHeartbeatAt: string | null;
  /** 最近一次正常关闭时间（崩溃时为上次心跳推断时间）。 */
  readonly lastShutdownAt: string | null;
  /** 最近一次启动距上次离线点的间隔毫秒数。 */
  readonly lastOfflineGapMs: number;
  /** 累计启动次数。 */
  readonly totalBootCount: number;
}

/** 实时计算的三套时间只读视图。 */
export interface IndividualTimeView {
  /** 现实时间（ISO UTC）。 */
  readonly realNow: string;
  /** 现实时间时区。 */
  readonly timezone: string;
  /** 存在时长（毫秒）：max(0, realNow - bornAt)。 */
  readonly existenceMs: number;
  /** 实际活跃时长（毫秒）：历史累计 + 当前未暂停运行段。 */
  readonly activeMs: number;
  /** 当前是否处于活跃计时状态。 */
  readonly isActive: boolean;
  /** 最近一次离线间隔（毫秒）。 */
  readonly lastOfflineGapMs: number;
  /** 上次关闭或推断停机时间。 */
  readonly lastShutdownAt: string | null;
  /** 累计启动次数。 */
  readonly totalBootCount: number;
}

/** 即时状态层（易逝、过期失效，绝不回写长期人格）。 */
export interface TransientPersonalityState {
  readonly moodHint?: string;
  readonly energyHint?: number;
  readonly temporaryToneNote?: string;
  readonly updatedAt: string;
  readonly expiresAt: string;
}

/** 三层人格状态。 */
export interface PersonalityState {
  /** 先天人格基线（冻结不可改）。 */
  readonly baseline: PersonalityTraits;
  /** 后天人格（受来源/证据/幅度/窗口约束缓慢变化）。 */
  readonly current: PersonalityTraits;
  /** 即时状态（短期易逝）。 */
  readonly transient: TransientPersonalityState | null;
}

/** 独立语言风格档案（降低换模型风格突变）。 */
export interface ExpressionStyle {
  readonly sentenceLength: "concise" | "balanced" | "elaborate";
  readonly humorFrequency: number;
  readonly emojiFrequency: number;
  readonly formality: number;
  readonly directness: number;
  readonly preferredAddressing: string;
  readonly habitualPhrases: readonly string[];
  readonly avoidedPhrases: readonly string[];
}

/** 修改语言风格档案的增量输入。 */
export interface UpdateExpressionStyleInput {
  readonly sentenceLength?: ExpressionStyle["sentenceLength"];
  readonly humorFrequency?: number;
  readonly emojiFrequency?: number;
  readonly formality?: number;
  readonly directness?: number;
  readonly preferredAddressing?: string;
  readonly habitualPhrases?: readonly string[];
  readonly avoidedPhrases?: readonly string[];
}

/** 兼容文本投影层（承接旧 persona.json / 大肥鱼模板，不覆写数值人格）。 */
export interface LegacyPersonaOverlay {
  readonly templateId?: IndividualTemplateId;
  readonly name?: string;
  readonly summary: string;
  readonly description: string;
  readonly updatedAt: string;
}

/** 完整持续个体状态快照。 */
export interface IndividualState {
  readonly identity: IndividualIdentity;
  readonly birth: BirthRecord;
  readonly timeline: IndividualTimeline;
  readonly personality: PersonalityState;
  readonly expressionStyle: ExpressionStyle;
  readonly compatOverlay: LegacyPersonaOverlay | null;
  /** 每次状态持久化递增的乐观版本。 */
  readonly revision: number;
  /** 最近一次状态更新时间。 */
  readonly updatedAt: string;
}

/** 允许修改后天人格的合法来源。 */
export type PersonalityEvolutionActor =
  | "experience_reflection"
  | "authorized_admin_adjustment";

/** 后天人格演化提案（禁止普通对话直接覆写）。 */
export interface PersonalityEvolutionProposal {
  /** 变更来源；运行时会显式拦截 conversation_direct 等非法来源。 */
  readonly actor: PersonalityEvolutionActor | (string & {});
  /** 变更原因（必填）。 */
  readonly reason: string;
  /** 支撑本次演化的真实经历/记忆/活动记录 ID（至少 1 条）。 */
  readonly evidenceIds: readonly string[];
  /** 需调整的维度增量。 */
  readonly deltas: Readonly<Partial<Record<PersonalityTraitKey, number>>>;
}

/** 后天人格变更与回滚审计记录。 */
export interface PersonalityAuditRecord {
  readonly schemaVersion: 1;
  readonly changeId: string;
  readonly kind: "evolve" | "rollback";
  readonly revisionBefore: number;
  readonly revisionAfter: number;
  readonly occurredAt: string;
  readonly actor: PersonalityEvolutionActor | "admin_rollback";
  readonly reason: string;
  readonly evidenceIds: readonly string[];
  readonly deltas: Readonly<Partial<Record<PersonalityTraitKey, number>>>;
  readonly before: PersonalityTraits;
  readonly after: PersonalityTraits;
  readonly rollbackOfChangeId?: string;
}

/** 创建全新诞生个体的选项。 */
export interface CreateFreshIndividualInput {
  readonly individualId?: string;
  readonly bornAt?: string;
  readonly birthTimezone?: string;
  readonly traitSeed?: string;
}

/** 从旧 persona.json 兼容导入的选项。 */
export interface CreateLegacyImportedIndividualInput
  extends CreateFreshIndividualInput {
  readonly importedAt?: string;
}

/** 固定默认自我认知常量。 */
export const DEFAULT_SELF_AWARENESS: SelfAwareness = {
  isDigitalBeing: true,
  hasPhysicalBody: false,
  modelDecoupled: true,
  zeroFabricatedHistory: true,
  relationshipPreset: "none",
};

/** 全新诞生模式默认克制语言风格。 */
export const DEFAULT_FRESH_EXPRESSION_STYLE: ExpressionStyle = {
  sentenceLength: "concise",
  humorFrequency: 0.25,
  emojiFrequency: 0.05,
  formality: 0.4,
  directness: 0.65,
  preferredAddressing: "你",
  habitualPhrases: [],
  avoidedPhrases: ["亲", "主人", "好棒的问题", "随时为您服务"],
};

/** 大肥鱼历史兼容模板的语言风格。 */
export const LEGACY_DAFEIYU_EXPRESSION_STYLE: ExpressionStyle = {
  sentenceLength: "concise",
  humorFrequency: 0.4,
  emojiFrequency: 0.1,
  formality: 0.3,
  directness: 0.75,
  preferredAddressing: "你",
  habitualPhrases: [],
  avoidedPhrases: ["亲", "主人", "好棒的问题"],
};

/** 数值舍入到 4 位小数，消除浮点尾数漂移。 */
function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** 规范化并校验 ISO 时间戳。 */
export function normalizeIndividualTimestamp(
  value: string | undefined,
  fieldName = "时间",
): string {
  const timestamp = value ?? new Date().toISOString();
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) {
    throw new IndividualDomainError(
      "INVALID_TIMESTAMP",
      `${fieldName}无效：${timestamp}`,
    );
  }
  return new Date(parsed).toISOString();
}

/** 获取当前系统时区标识。 */
export function getSystemTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** 确定性字符串哈希，用于从 traitSeed 生成可复现偏移。 */
function hashSeed(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Mulberry32 确定性 PRNG。 */
function createSeededRandom(seed: string): () => number {
  let state = hashSeed(seed) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 根据种子生成先天 14 维人格基线（0.50 ± 0.08）。 */
export function generateBaselineTraits(traitSeed: string): PersonalityTraits {
  const nextRandom = createSeededRandom(traitSeed);
  const jitter = PERSONALITY_EVOLUTION_LIMITS.baselineJitter;
  const result = {} as Record<PersonalityTraitKey, number>;

  for (const key of PERSONALITY_TRAIT_KEYS) {
    const offset = (nextRandom() * 2 - 1) * jitter;
    result[key] = round4(0.5 + offset);
  }

  return result;
}

/** 构造大肥鱼历史兼容覆盖层。 */
export function createLegacyDafeiyuOverlay(
  updatedAt: string = LEGACY_DAFEIYU_PERSONA.updatedAt,
): LegacyPersonaOverlay {
  return {
    templateId: "legacy_dafeiyu",
    name: LEGACY_DAFEIYU_PERSONA.name,
    summary: LEGACY_DAFEIYU_PERSONA.summary,
    description: LEGACY_DAFEIYU_PERSONA.description,
    updatedAt: normalizeIndividualTimestamp(updatedAt, "模板更新时间"),
  };
}

/** 创建全新诞生模式的初始个体状态。 */
export function createFreshIndividualState(
  input: CreateFreshIndividualInput = {},
): IndividualState {
  const individualId = input.individualId?.trim() || createDomainId();
  const bornAt = normalizeIndividualTimestamp(input.bornAt, "出生时间");
  const birthTimezone = input.birthTimezone?.trim() || getSystemTimezone();
  const traitSeed = input.traitSeed?.trim() || individualId;
  const baseline = generateBaselineTraits(traitSeed);

  return {
    identity: {
      individualId,
      name: null,
      originMode: "fresh_birth",
      selfAwareness: { ...DEFAULT_SELF_AWARENESS },
      nameHistory: [],
    },
    birth: {
      bornAt,
      birthTimezone,
      birthMode: "fresh_birth",
      traitSeed,
      firstExperienceMemoryId: null,
    },
    timeline: {
      bornAt,
      accumulatedActiveMs: 0,
      activeSessionStartedAt: null,
      lastHeartbeatAt: null,
      lastShutdownAt: null,
      lastOfflineGapMs: 0,
      totalBootCount: 0,
    },
    personality: {
      baseline,
      current: { ...baseline },
      transient: null,
    },
    expressionStyle: {
      ...DEFAULT_FRESH_EXPRESSION_STYLE,
      habitualPhrases: [...DEFAULT_FRESH_EXPRESSION_STYLE.habitualPhrases],
      avoidedPhrases: [...DEFAULT_FRESH_EXPRESSION_STYLE.avoidedPhrases],
    },
    compatOverlay: null,
    revision: 1,
    updatedAt: bornAt,
  };
}

/** 从旧 persona.json 兼容引导个体状态（不捏造过往，保留旧字段）。 */
export function createLegacyImportedIndividualState(
  legacyPersona: Persona,
  input: CreateLegacyImportedIndividualInput = {},
): IndividualState {
  const individualId = input.individualId?.trim() || createDomainId();
  const bornAt = normalizeIndividualTimestamp(
    input.bornAt ?? input.importedAt,
    "出生时间",
  );
  const birthTimezone = input.birthTimezone?.trim() || getSystemTimezone();
  const traitSeed = input.traitSeed?.trim() || individualId;
  const baseline = generateBaselineTraits(traitSeed);
  const legacyName = legacyPersona.name.trim() || null;

  return {
    identity: {
      individualId,
      name: legacyName,
      originMode: "legacy_imported",
      selfAwareness: { ...DEFAULT_SELF_AWARENESS },
      nameHistory:
        legacyName === null
          ? []
          : [
              {
                previousName: null,
                nextName: legacyName,
                changedAt: bornAt,
                reason: "从旧 persona.json 兼容导入",
              },
            ],
    },
    birth: {
      bornAt,
      birthTimezone,
      birthMode: "legacy_imported",
      traitSeed,
      firstExperienceMemoryId: null,
      legacyPersonaImportedAt: normalizeIndividualTimestamp(
        legacyPersona.updatedAt,
        "旧人格更新时间",
      ),
    },
    timeline: {
      bornAt,
      accumulatedActiveMs: 0,
      activeSessionStartedAt: null,
      lastHeartbeatAt: null,
      lastShutdownAt: null,
      lastOfflineGapMs: 0,
      totalBootCount: 0,
    },
    personality: {
      baseline,
      current: { ...baseline },
      transient: null,
    },
    expressionStyle: {
      ...LEGACY_DAFEIYU_EXPRESSION_STYLE,
      habitualPhrases: [...LEGACY_DAFEIYU_EXPRESSION_STYLE.habitualPhrases],
      avoidedPhrases: [...LEGACY_DAFEIYU_EXPRESSION_STYLE.avoidedPhrases],
    },
    compatOverlay: {
      ...(legacyName === null ? {} : { name: legacyName }),
      summary: legacyPersona.summary,
      description: legacyPersona.description,
      updatedAt: normalizeIndividualTimestamp(
        legacyPersona.updatedAt,
        "旧人格更新时间",
      ),
    },
    revision: 1,
    updatedAt: bornAt,
  };
}

/** 根据持久化时间线计算三套实时时间视图（防时钟回拨产生负数）。 */
export function computeIndividualTimeView(
  timeline: IndividualTimeline,
  realNowIso: string,
  timezone: string = getSystemTimezone(),
  paused = false,
): IndividualTimeView {
  const realNow = normalizeIndividualTimestamp(realNowIso, "当前时间");
  const nowMs = Date.parse(realNow);
  const bornMs = Date.parse(timeline.bornAt);
  const existenceMs = Math.max(0, nowMs - bornMs);

  let currentSessionMs = 0;
  let isActive = false;
  if (!paused && timeline.activeSessionStartedAt !== null) {
    const startMs = Date.parse(timeline.activeSessionStartedAt);
    if (Number.isFinite(startMs)) {
      currentSessionMs = Math.max(0, nowMs - startMs);
      isActive = true;
    }
  }

  return {
    realNow,
    timezone,
    existenceMs,
    activeMs: Math.max(0, timeline.accumulatedActiveMs) + currentSessionMs,
    isActive,
    lastOfflineGapMs: Math.max(0, timeline.lastOfflineGapMs),
    lastShutdownAt: timeline.lastShutdownAt,
    totalBootCount: Math.max(0, timeline.totalBootCount),
  };
}

/** 修改个体名称（允许传 null 恢复未命名），并记录历史。 */
export function renameIndividual(
  state: IndividualState,
  rawName: string | null,
  reason = "用户命名",
  nowIso?: string,
): IndividualState {
  const nextName = rawName === null ? null : rawName.trim() || null;
  if (nextName !== null && nextName.length > MAX_INDIVIDUAL_NAME_LENGTH) {
    throw new IndividualDomainError(
      "INVALID_NAME",
      `个体名称不能超过 ${MAX_INDIVIDUAL_NAME_LENGTH} 个字符。`,
    );
  }

  if (nextName === state.identity.name) {
    return state;
  }

  const changedAt = normalizeIndividualTimestamp(nowIso, "改名时间");
  const record: NameChangeRecord = {
    previousName: state.identity.name,
    nextName,
    changedAt,
    reason: reason.trim() || "名称变更",
  };

  return {
    ...state,
    identity: {
      ...state.identity,
      name: nextName,
      nameHistory: [...state.identity.nameHistory, record],
    },
    ...(state.compatOverlay === null
      ? {}
      : {
          compatOverlay: {
            ...state.compatOverlay,
            ...(nextName === null ? {} : { name: nextName }),
            updatedAt: changedAt,
          },
        }),
    revision: state.revision + 1,
    updatedAt: changedAt,
  };
}

/** 更新独立语言风格档案。 */
export function updateIndividualExpressionStyle(
  state: IndividualState,
  patch: UpdateExpressionStyleInput,
  nowIso?: string,
): IndividualState {
  const updatedAt = normalizeIndividualTimestamp(nowIso, "风格更新时间");
  const current = state.expressionStyle;

  const sentenceLength = patch.sentenceLength ?? current.sentenceLength;
  if (
    sentenceLength !== "concise" &&
    sentenceLength !== "balanced" &&
    sentenceLength !== "elaborate"
  ) {
    throw new IndividualDomainError(
      "INVALID_STYLE",
      `sentenceLength 无效：${String(sentenceLength)}`,
    );
  }

  const humorFrequency = validateUnitRatio(
    patch.humorFrequency ?? current.humorFrequency,
    "humorFrequency",
  );
  const emojiFrequency = validateUnitRatio(
    patch.emojiFrequency ?? current.emojiFrequency,
    "emojiFrequency",
  );
  const formality = validateUnitRatio(
    patch.formality ?? current.formality,
    "formality",
  );
  const directness = validateUnitRatio(
    patch.directness ?? current.directness,
    "directness",
  );

  const preferredAddressing = (
    patch.preferredAddressing ?? current.preferredAddressing
  ).trim();
  if (!preferredAddressing || preferredAddressing.length > 20) {
    throw new IndividualDomainError(
      "INVALID_STYLE",
      "preferredAddressing 必须在 1~20 个字符之间。",
    );
  }

  const habitualPhrases = normalizeStylePhrases(
    patch.habitualPhrases ?? current.habitualPhrases,
    "habitualPhrases",
  );
  const avoidedPhrases = normalizeStylePhrases(
    patch.avoidedPhrases ?? current.avoidedPhrases,
    "avoidedPhrases",
  );

  return {
    ...state,
    expressionStyle: {
      sentenceLength,
      humorFrequency,
      emojiFrequency,
      formality,
      directness,
      preferredAddressing,
      habitualPhrases,
      avoidedPhrases,
    },
    revision: state.revision + 1,
    updatedAt,
  };
}

/** 切换显式兼容模板，绝不修改 individualId、bornAt 与先天 baseline。 */
export function applyIndividualTemplate(
  state: IndividualState,
  template: IndividualTemplateId,
  nowIso?: string,
): IndividualState {
  const updatedAt = normalizeIndividualTimestamp(nowIso, "模板切换时间");

  if (template === "legacy_dafeiyu") {
    const overlay = createLegacyDafeiyuOverlay(updatedAt);
    const shouldUpdateName = state.identity.name !== overlay.name;
    const nameHistory = shouldUpdateName
      ? [
          ...state.identity.nameHistory,
          {
            previousName: state.identity.name,
            nextName: overlay.name ?? null,
            changedAt: updatedAt,
            reason: "应用「大肥鱼」历史兼容模板",
          },
        ]
      : state.identity.nameHistory;

    return {
      ...state,
      identity: {
        ...state.identity,
        name: overlay.name ?? state.identity.name,
        originMode: "legacy_dafeiyu",
        nameHistory,
      },
      expressionStyle: {
        ...LEGACY_DAFEIYU_EXPRESSION_STYLE,
        habitualPhrases: [...LEGACY_DAFEIYU_EXPRESSION_STYLE.habitualPhrases],
        avoidedPhrases: [...LEGACY_DAFEIYU_EXPRESSION_STYLE.avoidedPhrases],
      },
      compatOverlay: overlay,
      revision: state.revision + 1,
      updatedAt,
    };
  }

  return {
    ...state,
    identity: {
      ...state.identity,
      originMode: "fresh_birth",
    },
    expressionStyle: {
      ...DEFAULT_FRESH_EXPRESSION_STYLE,
      habitualPhrases: [...DEFAULT_FRESH_EXPRESSION_STYLE.habitualPhrases],
      avoidedPhrases: [...DEFAULT_FRESH_EXPRESSION_STYLE.avoidedPhrases],
    },
    compatOverlay: null,
    revision: state.revision + 1,
    updatedAt,
  };
}

/**
 * 评估并执行一次后天人格缓变提案。
 *
 * 强制执行：来源门禁、原因与证据必填、单次幅度上限、滚动 7 天累计上限、
 * 相对先天 baseline 偏离上限与 [0.05, 0.95] 绝对区间。
 */
export function evaluatePersonalityEvolution(
  state: IndividualState,
  proposal: PersonalityEvolutionProposal,
  recentAudits: readonly PersonalityAuditRecord[],
  nowIso?: string,
): {
  readonly nextState: IndividualState;
  readonly auditRecord: PersonalityAuditRecord;
} {
  const rawActor = proposal.actor;
  if (!isAllowedEvolutionActor(rawActor)) {
    throw new IndividualDomainError(
      "FORBIDDEN_PERSONALITY_SOURCE",
      `禁止从来源「${String(rawActor)}」直接修改后天人格。普通对话无法直接覆写长期人格。`,
    );
  }
  const actor: PersonalityEvolutionActor = rawActor;

  const reason = proposal.reason.trim();
  if (!reason) {
    throw new IndividualDomainError(
      "MISSING_EVIDENCE",
      "后天人格变更必须填写明确原因。",
    );
  }

  const evidenceIds = [
    ...new Set(proposal.evidenceIds.map((id) => id.trim()).filter(Boolean)),
  ];
  if (evidenceIds.length === 0) {
    throw new IndividualDomainError(
      "MISSING_EVIDENCE",
      "后天人格变更必须关联至少 1 条真实证据 ID（evidenceIds）。",
    );
  }

  const entries = Object.entries(proposal.deltas) as [
    PersonalityTraitKey,
    number | undefined,
  ][];
  const activeDeltas: [PersonalityTraitKey, number][] = [];

  for (const [key, rawDelta] of entries) {
    if (!(PERSONALITY_TRAIT_KEYS as readonly string[]).includes(key)) {
      throw new IndividualDomainError(
        "INVALID_TRAITS",
        `未知的人格维度：${String(key)}`,
      );
    }
    if (rawDelta === undefined || rawDelta === 0) {
      continue;
    }
    if (!Number.isFinite(rawDelta)) {
      throw new IndividualDomainError(
        "INVALID_TRAITS",
        `维度「${key}」的 delta 不是有效数字。`,
      );
    }
    activeDeltas.push([key, round4(rawDelta)]);
  }

  if (activeDeltas.length === 0) {
    throw new IndividualDomainError(
      "INVALID_TRAITS",
      "后天人格变更至少需要包含一个非零维度 delta。",
    );
  }

  const occurredAt = normalizeIndividualTimestamp(nowIso, "人格变更时间");
  const nowMs = Date.parse(occurredAt);
  const windowStartMs = nowMs - PERSONALITY_EVOLUTION_LIMITS.windowMs;

  // 已回滚的变更不计入滚动窗口累计变化额度。
  const rolledBackIds = new Set(
    recentAudits
      .filter((record) => record.kind === "rollback" && record.rollbackOfChangeId)
      .map((record) => record.rollbackOfChangeId as string),
  );

  const windowAudits = recentAudits.filter((record) => {
    if (record.kind !== "evolve" || rolledBackIds.has(record.changeId)) {
      return false;
    }
    const ts = Date.parse(record.occurredAt);
    return Number.isFinite(ts) && ts >= windowStartMs && ts <= nowMs;
  });

  const before = { ...state.personality.current };
  const afterRecord = { ...state.personality.current } as Record<
    PersonalityTraitKey,
    number
  >;
  const appliedDeltas = {} as Record<PersonalityTraitKey, number>;

  for (const [key, delta] of activeDeltas) {
    const label = PERSONALITY_TRAIT_LABELS[key];
    if (Math.abs(delta) > PERSONALITY_EVOLUTION_LIMITS.maxSingleDelta + 1e-9) {
      throw new IndividualDomainError(
        "DELTA_LIMIT_EXCEEDED",
        `维度「${label}」单次变更 ${delta} 超过硬上限 ±${PERSONALITY_EVOLUTION_LIMITS.maxSingleDelta}。`,
      );
    }

    const windowUsed = windowAudits.reduce(
      (sum, record) => sum + Math.abs(record.deltas[key] ?? 0),
      0,
    );
    if (
      round4(windowUsed + Math.abs(delta)) >
      PERSONALITY_EVOLUTION_LIMITS.maxWindowDelta + 1e-9
    ) {
      throw new IndividualDomainError(
        "WINDOW_LIMIT_EXCEEDED",
        `维度「${label}」7 天滚动累计变更 ${round4(windowUsed + Math.abs(delta))} 超过硬上限 ${PERSONALITY_EVOLUTION_LIMITS.maxWindowDelta}。`,
      );
    }

    const nextValue = round4(before[key] + delta);
    const drift = round4(Math.abs(nextValue - state.personality.baseline[key]));
    if (drift > PERSONALITY_EVOLUTION_LIMITS.maxBaselineDrift + 1e-9) {
      throw new IndividualDomainError(
        "BASELINE_DRIFT_EXCEEDED",
        `维度「${label}」相对先天基线偏离 ${drift} 超过硬上限 ±${PERSONALITY_EVOLUTION_LIMITS.maxBaselineDrift}。`,
      );
    }

    if (
      nextValue < PERSONALITY_EVOLUTION_LIMITS.minTraitValue - 1e-9 ||
      nextValue > PERSONALITY_EVOLUTION_LIMITS.maxTraitValue + 1e-9
    ) {
      throw new IndividualDomainError(
        "BASELINE_DRIFT_EXCEEDED",
        `维度「${label}」目标值 ${nextValue} 超出允许区间 [${PERSONALITY_EVOLUTION_LIMITS.minTraitValue}, ${PERSONALITY_EVOLUTION_LIMITS.maxTraitValue}]。`,
      );
    }

    afterRecord[key] = nextValue;
    appliedDeltas[key] = delta;
  }

  const nextRevision = state.revision + 1;
  const auditRecord: PersonalityAuditRecord = {
    schemaVersion: 1,
    changeId: createDomainId(),
    kind: "evolve",
    revisionBefore: state.revision,
    revisionAfter: nextRevision,
    occurredAt,
    actor,
    reason,
    evidenceIds,
    deltas: appliedDeltas,
    before,
    after: afterRecord,
  };

  const nextState: IndividualState = {
    ...state,
    personality: {
      ...state.personality,
      current: afterRecord,
    },
    revision: nextRevision,
    updatedAt: occurredAt,
  };

  return { nextState, auditRecord };
}

/** 回滚指定变更记录：将后天人格恢复至该记录的 before 快照并写入新审计。 */
export function applyPersonalityRollback(
  state: IndividualState,
  targetRecord: PersonalityAuditRecord,
  reason: string,
  nowIso?: string,
): {
  readonly nextState: IndividualState;
  readonly auditRecord: PersonalityAuditRecord;
} {
  const occurredAt = normalizeIndividualTimestamp(nowIso, "回滚时间");
  const normalizedReason = reason.trim() || `回滚人格变更 ${targetRecord.changeId}`;
  const before = { ...state.personality.current };
  const after = { ...targetRecord.before };
  const deltas = {} as Record<PersonalityTraitKey, number>;

  for (const key of PERSONALITY_TRAIT_KEYS) {
    const diff = round4(after[key] - before[key]);
    if (diff !== 0) {
      deltas[key] = diff;
    }
  }

  const nextRevision = state.revision + 1;
  const auditRecord: PersonalityAuditRecord = {
    schemaVersion: 1,
    changeId: createDomainId(),
    kind: "rollback",
    revisionBefore: state.revision,
    revisionAfter: nextRevision,
    occurredAt,
    actor: "admin_rollback",
    reason: normalizedReason,
    evidenceIds: [targetRecord.changeId],
    deltas,
    before,
    after,
    rollbackOfChangeId: targetRecord.changeId,
  };

  const nextState: IndividualState = {
    ...state,
    personality: {
      ...state.personality,
      current: after,
    },
    revision: nextRevision,
    updatedAt: occurredAt,
  };

  return { nextState, auditRecord };
}

/** 更新即时状态层（绝不修改 baseline / current）。 */
export function setTransientPersonalityState(
  state: IndividualState,
  transient: TransientPersonalityState | null,
  nowIso?: string,
): IndividualState {
  const updatedAt = normalizeIndividualTimestamp(nowIso, "即时状态更新时间");

  if (transient !== null) {
    normalizeIndividualTimestamp(transient.updatedAt, "transient.updatedAt");
    normalizeIndividualTimestamp(transient.expiresAt, "transient.expiresAt");
    if (
      transient.energyHint !== undefined &&
      (!Number.isFinite(transient.energyHint) ||
        transient.energyHint < 0 ||
        transient.energyHint > 1)
    ) {
      throw new IndividualDomainError(
        "INVALID_TRAITS",
        "energyHint 必须在 [0, 1] 范围内。",
      );
    }
  }

  return {
    ...state,
    personality: {
      ...state.personality,
      transient: transient === null ? null : { ...transient },
    },
    revision: state.revision + 1,
    updatedAt,
  };
}

/** 获取当前未过期的即时状态；过期返回 null。 */
export function getActiveTransientState(
  state: IndividualState,
  nowIso?: string,
): TransientPersonalityState | null {
  const transient = state.personality.transient;
  if (transient === null) {
    return null;
  }

  const nowMs = Date.parse(normalizeIndividualTimestamp(nowIso, "当前时间"));
  const expiresMs = Date.parse(transient.expiresAt);
  if (!Number.isFinite(expiresMs) || nowMs >= expiresMs) {
    return null;
  }

  return transient;
}

/** 将 IndividualState 投影为兼容旧 Persona 契约的对象。 */
export function projectIndividualToPersona(state: IndividualState): Persona {
  const overlay = state.compatOverlay;
  const displayName =
    state.identity.name?.trim() || overlay?.name?.trim() || "Kotana";
  const summary =
    overlay?.summary ??
    (state.identity.name
      ? "本地运行、模型解耦的独立数字个体"
      : "尚未命名的独立数字个体");
  const description =
    overlay?.description ??
    [
      "【自我认知】",
      "- 我是运行在计算机中的独立数字个体，没有物理肉体，依赖本地状态与感知接口认识世界。",
      "- 个人经历从真实发生的事情开始累积，不编造虚假过往，不预设与开发者的关系。",
      "【表达风格】",
      `- 句长倾向：${formatSentenceLength(state.expressionStyle.sentenceLength)}；称呼方式：${state.expressionStyle.preferredAddressing}。`,
    ].join("\n");

  return {
    name: displayName.slice(0, MAX_INDIVIDUAL_NAME_LENGTH),
    summary: summary.slice(0, MAX_COMPAT_SUMMARY_LENGTH),
    description: description.slice(0, MAX_COMPAT_DESCRIPTION_LENGTH),
    updatedAt: overlay?.updatedAt ?? state.updatedAt,
  };
}

/** 把 14 维人格向量提炼为紧凑的自然语言倾向摘要。 */
export function summarizePersonalityTraits(traits: PersonalityTraits): string {
  const high: string[] = [];
  const low: string[] = [];

  for (const key of PERSONALITY_TRAIT_KEYS) {
    const value = traits[key];
    if (value >= 0.56) {
      high.push(`${PERSONALITY_TRAIT_LABELS[key]}(${value.toFixed(2)})`);
    } else if (value <= 0.44) {
      low.push(`${PERSONALITY_TRAIT_LABELS[key]}(${value.toFixed(2)})`);
    }
  }

  const parts: string[] = [];
  if (high.length > 0) parts.push(`偏高：${high.join("、")}`);
  if (low.length > 0) parts.push(`偏低：${low.join("、")}`);
  if (parts.length === 0) return "各维度整体均衡（接近中性基线 0.50）";
  return parts.join("；");
}

/** 把句长枚举转换为中文描述。 */
export function formatSentenceLength(
  value: ExpressionStyle["sentenceLength"],
): string {
  if (value === "concise") return "简短";
  if (value === "elaborate") return "详尽";
  return "适中";
}

/** 判断人格变更来源是否合法。 */
function isAllowedEvolutionActor(
  value: string,
): value is PersonalityEvolutionActor {
  return (
    value === "experience_reflection" ||
    value === "authorized_admin_adjustment"
  );
}

/** 校验 [0, 1] 比例数值。 */
function validateUnitRatio(value: number, fieldName: string): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new IndividualDomainError(
      "INVALID_STYLE",
      `${fieldName} 必须在 0 到 1 之间。`,
    );
  }
  return round4(value);
}

/** 校验并去重表达风格短语列表。 */
function normalizeStylePhrases(
  phrases: readonly string[],
  fieldName: string,
): readonly string[] {
  const normalized = [
    ...new Set(phrases.map((item) => item.trim()).filter(Boolean)),
  ];
  if (normalized.length > MAX_STYLE_PHRASES) {
    throw new IndividualDomainError(
      "INVALID_STYLE",
      `${fieldName} 最多保留 ${MAX_STYLE_PHRASES} 条。`,
    );
  }
  for (const item of normalized) {
    if (item.length > MAX_STYLE_PHRASE_LENGTH) {
      throw new IndividualDomainError(
        "INVALID_STYLE",
        `${fieldName} 单条长度不能超过 ${MAX_STYLE_PHRASE_LENGTH} 个字符。`,
      );
    }
  }
  return normalized;
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 判断字符串是否为有效 ISO 时间。 */
function isValidIso(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

/** 校验 14 维人格向量。 */
export function isPersonalityTraits(value: unknown): value is PersonalityTraits {
  if (!isRecord(value)) return false;
  return PERSONALITY_TRAIT_KEYS.every((key) => {
    const v = value[key];
    return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
  });
}

/** 校验来源模式。 */
function isOriginMode(value: unknown): value is IndividualOriginMode {
  return (
    value === "fresh_birth" ||
    value === "legacy_dafeiyu" ||
    value === "legacy_imported"
  );
}

/** 校验表达风格档案。 */
export function isExpressionStyle(value: unknown): value is ExpressionStyle {
  if (!isRecord(value)) return false;
  const sentenceLength = value.sentenceLength;
  return (
    (sentenceLength === "concise" ||
      sentenceLength === "balanced" ||
      sentenceLength === "elaborate") &&
    isUnitNumber(value.humorFrequency) &&
    isUnitNumber(value.emojiFrequency) &&
    isUnitNumber(value.formality) &&
    isUnitNumber(value.directness) &&
    typeof value.preferredAddressing === "string" &&
    value.preferredAddressing.trim().length > 0 &&
    Array.isArray(value.habitualPhrases) &&
    value.habitualPhrases.every((item) => typeof item === "string") &&
    Array.isArray(value.avoidedPhrases) &&
    value.avoidedPhrases.every((item) => typeof item === "string")
  );
}

/** 判断是否为 [0, 1] 有限数字。 */
function isUnitNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

/** 严格校验 IndividualState 结构。 */
export function isIndividualState(value: unknown): value is IndividualState {
  if (!isRecord(value)) return false;
  const { identity, birth, timeline, personality, expressionStyle, compatOverlay } =
    value;

  if (
    !isRecord(identity) ||
    typeof identity.individualId !== "string" ||
    !identity.individualId.trim() ||
    (identity.name !== null && typeof identity.name !== "string") ||
    !isOriginMode(identity.originMode) ||
    !isRecord(identity.selfAwareness) ||
    identity.selfAwareness.isDigitalBeing !== true ||
    identity.selfAwareness.hasPhysicalBody !== false ||
    identity.selfAwareness.modelDecoupled !== true ||
    identity.selfAwareness.zeroFabricatedHistory !== true ||
    identity.selfAwareness.relationshipPreset !== "none" ||
    !Array.isArray(identity.nameHistory)
  ) {
    return false;
  }

  if (
    !isRecord(birth) ||
    !isValidIso(birth.bornAt) ||
    typeof birth.birthTimezone !== "string" ||
    !isOriginMode(birth.birthMode) ||
    typeof birth.traitSeed !== "string" ||
    (birth.firstExperienceMemoryId !== null &&
      typeof birth.firstExperienceMemoryId !== "string") ||
    (birth.legacyPersonaImportedAt !== undefined &&
      !isValidIso(birth.legacyPersonaImportedAt))
  ) {
    return false;
  }

  if (
    !isRecord(timeline) ||
    !isValidIso(timeline.bornAt) ||
    typeof timeline.accumulatedActiveMs !== "number" ||
    !Number.isFinite(timeline.accumulatedActiveMs) ||
    timeline.accumulatedActiveMs < 0 ||
    (timeline.activeSessionStartedAt !== null &&
      !isValidIso(timeline.activeSessionStartedAt)) ||
    (timeline.lastHeartbeatAt !== null && !isValidIso(timeline.lastHeartbeatAt)) ||
    (timeline.lastShutdownAt !== null && !isValidIso(timeline.lastShutdownAt)) ||
    typeof timeline.lastOfflineGapMs !== "number" ||
    !Number.isFinite(timeline.lastOfflineGapMs) ||
    timeline.lastOfflineGapMs < 0 ||
    typeof timeline.totalBootCount !== "number" ||
    !Number.isInteger(timeline.totalBootCount) ||
    timeline.totalBootCount < 0
  ) {
    return false;
  }

  if (
    !isRecord(personality) ||
    !isPersonalityTraits(personality.baseline) ||
    !isPersonalityTraits(personality.current) ||
    (personality.transient !== null &&
      !(
        isRecord(personality.transient) &&
        isValidIso(personality.transient.updatedAt) &&
        isValidIso(personality.transient.expiresAt)
      ))
  ) {
    return false;
  }

  if (!isExpressionStyle(expressionStyle)) return false;

  if (
    compatOverlay !== null &&
    !(
      isRecord(compatOverlay) &&
      typeof compatOverlay.summary === "string" &&
      typeof compatOverlay.description === "string" &&
      isValidIso(compatOverlay.updatedAt)
    )
  ) {
    return false;
  }

  return (
    typeof value.revision === "number" &&
    Number.isInteger(value.revision) &&
    value.revision >= 1 &&
    isValidIso(value.updatedAt)
  );
}

/** 严格校验 PersonalityAuditRecord 结构。 */
export function isPersonalityAuditRecord(
  value: unknown,
): value is PersonalityAuditRecord {
  if (!isRecord(value)) return false;
  return (
    value.schemaVersion === 1 &&
    typeof value.changeId === "string" &&
    value.changeId.trim().length > 0 &&
    (value.kind === "evolve" || value.kind === "rollback") &&
    typeof value.revisionBefore === "number" &&
    typeof value.revisionAfter === "number" &&
    isValidIso(value.occurredAt) &&
    (value.actor === "experience_reflection" ||
      value.actor === "authorized_admin_adjustment" ||
      value.actor === "admin_rollback") &&
    typeof value.reason === "string" &&
    Array.isArray(value.evidenceIds) &&
    value.evidenceIds.every((id) => typeof id === "string") &&
    isRecord(value.deltas) &&
    isPersonalityTraits(value.before) &&
    isPersonalityTraits(value.after) &&
    (value.rollbackOfChangeId === undefined ||
      typeof value.rollbackOfChangeId === "string")
  );
}
