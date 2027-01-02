/**
 * 生命观测中心与日常近况视图的纯逻辑辅助函数。
 *
 * 注意：此模块同时供 React 页面与 Node 原生类型剥离测试复用，
 * 只使用可擦除 TypeScript 语法、`.ts` 相对导入，不依赖浏览器全局对象。
 */
import type {
  AttentionFocusKind,
  BudgetWaterline,
  DayPart,
  DndWindowView,
  DesktopBindingCropRectView,
  DesktopBindingHealth,
  DesktopBindingPrivacy,
  DesktopObservationStatus,
  DesktopReadingMode,
  GuiActionKindView,
  GuiActionReceiptStatusView,
  GuiAllowedKeyNameView,
  GuiGrantHealthView,
  GuiPointView,
  GuiRegionRectView,
  UpdateDesktopObserverSettingsInputView,
  UpdateDesktopOperatorSettingsInputView,
  EmotionKey,
  UserActivityCategory,
  UserPresenceState,
  ExperiencePrivacy,
  ExperienceSource,
  ExperienceSubjectType,
  ExperienceVerification,
  HomeFileEntryView,
  HomeSubdirectory,
  InterestStage,
  LifeActivityKind,
  LifeActivityStatus,
  LongTermGoalStatus,
  Memory,
  MemoryStatus,
  MoodKind,
  NeedKey,
  PersonRole,
  PersonalWorkStatus,
  PersonalityTraitKey,
  PersonalityTraits,
  ProactiveConsentStatus,
  ReflectionPeriod,
  RelationshipMetricKey,
  ResolvedExperienceMeta,
  WebExplorerEnvOverrideKeyView,
  WebExplorerSearchDepthView,
  WebExplorerSearchProviderKind,
  WebExplorerSearchSelectionView,
} from "./types.ts";

/** 14 维人格特质有序键名与中文标签。 */
export const PERSONALITY_TRAIT_ORDER: readonly PersonalityTraitKey[] = [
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
];

export const PERSONALITY_TRAIT_LABELS: Readonly<
  Record<PersonalityTraitKey, string>
> = {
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

/** 7 维情绪有序键名、中文标签与自然基线。 */
export const EMOTION_ORDER: readonly EmotionKey[] = [
  "joy",
  "curiosity",
  "satisfaction",
  "surprise",
  "confusion",
  "disappointment",
  "tension",
];

export const EMOTION_LABELS: Readonly<Record<EmotionKey, string>> = {
  joy: "开心",
  curiosity: "好奇",
  satisfaction: "满足",
  surprise: "惊讶",
  confusion: "困惑",
  disappointment: "失望",
  tension: "紧张",
};

export const EMOTION_BASELINES: Readonly<Record<EmotionKey, number>> = {
  joy: 0.32,
  curiosity: 0.38,
  satisfaction: 0.34,
  surprise: 0.08,
  confusion: 0.1,
  disappointment: 0.06,
  tension: 0.1,
};

/** 10 维内在需求有序键名与中文标签。 */
export const NEED_ORDER: readonly NeedKey[] = [
  "curiosity",
  "recreation",
  "social",
  "creation",
  "expression",
  "achievement",
  "order",
  "autonomy",
  "novelty",
  "rest",
];

export const NEED_LABELS: Readonly<Record<NeedKey, string>> = {
  curiosity: "求知",
  recreation: "娱乐",
  social: "社交",
  creation: "创造",
  expression: "表达",
  achievement: "成就",
  order: "秩序",
  autonomy: "自主",
  novelty: "新鲜感",
  rest: "休息",
};

export const MOOD_LABELS: Readonly<Record<MoodKind, string>> = {
  calm: "平静",
  focused: "专注",
  positive: "积极",
  fatigued: "疲惫",
  restless: "躁动",
};

export const ATTENTION_LABELS: Readonly<Record<AttentionFocusKind, string>> = {
  emergency_stop: "已急停冻结",
  user_conversation: "正在与你对话",
  active_autonomous_activity: "自主活动中",
  idle_background: "空闲静候",
};

export const LIFE_ACTIVITY_LABELS: Readonly<Record<LifeActivityKind, string>> = {
  read_book: "阅读本地书籍",
  read_web: "网页与订阅阅读",
  explore_topic: "自主主题探索",
  write_note: "写思考笔记",
  write_diary: "写个人日记",
  organize_memory: "整理记忆",
  rest: "休息恢复",
};

export const LIFE_ACTIVITY_STATUS_LABELS: Readonly<
  Record<LifeActivityStatus, string>
> = {
  completed: "已完成",
  interrupted: "已中断",
  skipped: "已跳过",
  failed: "未完成",
};

/** 个人空间 8 个目录（常用 4 个置顶）。 */
export const HOME_SUBDIR_ORDER: readonly HomeSubdirectory[] = [
  "Diary",
  "Books",
  "Notes",
  "Works",
  "Music",
  "Pictures",
  "Collection",
  "Projects",
];

export const PRIMARY_HOME_SUBDIRS: readonly HomeSubdirectory[] = [
  "Diary",
  "Books",
  "Notes",
  "Works",
];

export const HOME_SUBDIR_LABELS: Readonly<Record<HomeSubdirectory, string>> = {
  Diary: "日记",
  Books: "书籍",
  Notes: "笔记",
  Works: "作品",
  Music: "音乐",
  Pictures: "图片",
  Collection: "收藏",
  Projects: "项目",
};

export const INTEREST_STAGE_LABELS: Readonly<Record<InterestStage, string>> = {
  unexposed: "未接触",
  first_contact: "初次接触",
  short_term_curiosity: "短期好奇",
  stable_interest: "稳定兴趣",
  deep_interest: "深度兴趣",
  long_term_hobby: "长期爱好",
  faded: "暂时淡化",
  reactivated: "重新激活",
};

export const GOAL_STATUS_LABELS: Readonly<Record<LongTermGoalStatus, string>> =
  {
    active: "进行中",
    paused: "已暂停",
    completed: "已完成",
    abandoned: "已放弃",
  };

export const WORK_STATUS_LABELS: Readonly<Record<PersonalWorkStatus, string>> =
  {
    draft: "草稿",
    in_progress: "连载推进中",
    completed: "已定稿",
    archived: "已归档",
  };

export const REFLECTION_PERIOD_LABELS: Readonly<
  Record<ReflectionPeriod, string>
> = {
  daily: "每日反思",
  weekly: "每周复盘",
  monthly: "月度总结",
};

export const SUBJECT_TYPE_LABELS: Readonly<
  Record<ExperienceSubjectType, string>
> = {
  self: "自己",
  owner: "用户",
  person: "他人",
  environment: "环境",
  unknown: "未明主体",
};

export const EXPERIENCE_SOURCE_LABELS: Readonly<
  Record<ExperienceSource, string>
> = {
  observed: "亲眼观察",
  conversation: "对话交流",
  action_result: "行动结果",
  reading: "阅读收获",
  reflection: "自我反思",
  inference: "合理推测",
  imagination: "构想创作",
};

export const PRIVACY_LABELS: Readonly<Record<ExperiencePrivacy, string>> = {
  public: "公开",
  private: "私有",
  local_only: "仅存本机",
};

export const VERIFICATION_LABELS: Readonly<
  Record<ExperienceVerification, string>
> = {
  confirmed: "已证实",
  unverified: "待核实",
  disputed: "存在冲突",
};

export const ORIGIN_MODE_LABELS: Readonly<Record<string, string>> = {
  fresh_birth: "全新诞生",
  legacy_dafeiyu: "大肥鱼模板",
  legacy_imported: "旧配置兼容导入",
};

/** Stage 5.3：8 维关系指标有序键名与中文标签。 */
export const RELATIONSHIP_METRIC_ORDER: readonly RelationshipMetricKey[] = [
  "familiarity",
  "trust",
  "respect",
  "closeness",
  "comfort",
  "sharedInterest",
  "collaboration",
  "boundaryClarity",
];

export const RELATIONSHIP_METRIC_LABELS: Readonly<
  Record<RelationshipMetricKey, string>
> = {
  familiarity: "熟悉度",
  trust: "信任度",
  respect: "尊重度",
  closeness: "亲近度",
  comfort: "沟通舒适度",
  sharedInterest: "共同兴趣",
  collaboration: "合作默契",
  boundaryClarity: "边界清晰度",
};

export const PERSON_ROLE_LABELS: Readonly<Record<PersonRole, string>> = {
  owner: "绑定人",
  contact: "外部联系人",
};

export const PROACTIVE_CONSENT_LABELS: Readonly<
  Record<ProactiveConsentStatus, string>
> = {
  denied: "未开启",
  granted: "已同意",
  revoked: "已撤回",
};

/** 格式化免打扰时段显示文案。 */
export function formatDndWindow(dnd: DndWindowView): string {
  if (!dnd.enabled) return "已关闭";
  return `${String(dnd.startHour).padStart(2, "0")}:00–${String(dnd.endHour).padStart(2, "0")}:00`;
}

/** Stage 5.4：用户在机状态、活动类别与时段中文标签。 */
export const USER_PRESENCE_LABELS: Readonly<Record<UserPresenceState, string>> =
  {
    focused: "专注中",
    active: "活跃中",
    idle: "空闲",
    unknown: "未知",
  };

export const USER_ACTIVITY_CATEGORY_LABELS: Readonly<
  Record<UserActivityCategory, string>
> = {
  coding: "开发编程",
  browsing: "网页浏览",
  media_audio: "音乐音频",
  media_video: "视频观影",
  communication: "即时沟通",
  document: "文档写作",
  other: "其他应用",
  unknown: "未知",
};

export const DAY_PART_LABELS: Readonly<Record<DayPart, string>> = {
  morning: "上午",
  afternoon: "下午",
  evening: "傍晚/晚上",
  late_night: "深夜",
};

/** 兼容解析单条记忆的 `metadata.kotana` 经历元数据（对齐后端 readExperienceMetadata）。 */
export function resolveMemoryExperience(memory: Memory): ResolvedExperienceMeta {
  const metadata = memory.metadata;
  const rawKotana =
    metadata &&
    typeof metadata["kotana"] === "object" &&
    metadata["kotana"] !== null &&
    !Array.isArray(metadata["kotana"])
      ? (metadata["kotana"] as Record<string, unknown>)
      : undefined;

  if (rawKotana === undefined) {
    return {
      isLegacy: true,
      schemaVersion: 1,
      subjectId: "unknown",
      subjectType: "unknown",
      source: mapLegacyChannelSource(memory.source),
      confidence: 0.5,
      importance: defaultImportanceByType(memory.type),
      occurredAt: memory.createdAt,
      evidenceIds: [],
      privacy: "private",
      verification: "unverified",
    };
  }

  const subjectType = isSubjectType(rawKotana["subjectType"])
    ? rawKotana["subjectType"]
    : "unknown";
  const individualId =
    typeof rawKotana["individualId"] === "string" &&
    rawKotana["individualId"].trim()
      ? rawKotana["individualId"].trim()
      : undefined;
  const rawSubjectId =
    typeof rawKotana["subjectId"] === "string" && rawKotana["subjectId"].trim()
      ? rawKotana["subjectId"].trim()
      : undefined;
  const source = isExperienceSource(rawKotana["source"])
    ? rawKotana["source"]
    : mapLegacyChannelSource(memory.source);
  const privacy = isPrivacyLevel(rawKotana["privacy"])
    ? rawKotana["privacy"]
    : "private";
  const verification = isVerification(rawKotana["verification"])
    ? rawKotana["verification"]
    : "unverified";
  const confidence = clampNumber(rawKotana["confidence"], 0.5);
  const importance = clampNumber(
    rawKotana["importance"],
    defaultImportanceByType(memory.type),
  );
  const occurredAt =
    typeof rawKotana["occurredAt"] === "string" && rawKotana["occurredAt"].trim()
      ? rawKotana["occurredAt"]
      : memory.createdAt;
  const evidenceIds = Array.isArray(rawKotana["evidenceIds"])
    ? rawKotana["evidenceIds"].filter(
        (item): item is string =>
          typeof item === "string" && item.trim() !== "",
      )
    : [];

  const rawConflict = rawKotana["conflict"];
  const conflict =
    rawConflict &&
    typeof rawConflict === "object" &&
    !Array.isArray(rawConflict) &&
    ((rawConflict as Record<string, unknown>)["status"] === "disputed" ||
      (rawConflict as Record<string, unknown>)["status"] === "superseded")
      ? (rawConflict as ResolvedExperienceMeta["conflict"])
      : undefined;

  const rawForgetting = rawKotana["forgetting"];
  const forgetting =
    rawForgetting &&
    typeof rawForgetting === "object" &&
    !Array.isArray(rawForgetting) &&
    ((rawForgetting as Record<string, unknown>)["stage"] === "active" ||
      (rawForgetting as Record<string, unknown>)["stage"] === "demoted" ||
      (rawForgetting as Record<string, unknown>)["stage"] === "archived_summary")
      ? (rawForgetting as ResolvedExperienceMeta["forgetting"])
      : undefined;

  return {
    isLegacy: false,
    schemaVersion: 1,
    subjectId:
      rawSubjectId ??
      (subjectType === "self" && individualId !== undefined
        ? individualId
        : subjectType),
    subjectType,
    source,
    confidence,
    importance,
    occurredAt,
    evidenceIds,
    privacy,
    verification,
    ...(conflict === undefined ? {} : { conflict }),
    ...(forgetting === undefined ? {} : { forgetting }),
    ...(rawKotana["birthRecord"] === true ? { birthRecord: true } : {}),
    ...(individualId === undefined ? {} : { individualId }),
  };
}

/** 多维筛选条件。 */
export interface ExperienceFilterCriteria {
  readonly subjectType?: ExperienceSubjectType | "all";
  readonly source?: ExperienceSource | "all";
  readonly privacy?: ExperiencePrivacy | "all";
  readonly verification?: ExperienceVerification | "all";
  readonly status?: MemoryStatus | "all";
  readonly query?: string;
}

/** 按主体、来源、隐私、核实状态、生命周期与关键词联合筛选记忆。 */
export function filterExperienceMemories(
  memories: readonly Memory[],
  criteria: ExperienceFilterCriteria,
): readonly Memory[] {
  const keyword = (criteria.query ?? "").trim().toLowerCase();

  return memories.filter((memory) => {
    if (
      criteria.status !== undefined &&
      criteria.status !== "all" &&
      memory.status !== criteria.status
    ) {
      return false;
    }

    const meta = resolveMemoryExperience(memory);

    if (
      criteria.subjectType !== undefined &&
      criteria.subjectType !== "all" &&
      meta.subjectType !== criteria.subjectType
    ) {
      return false;
    }
    if (
      criteria.source !== undefined &&
      criteria.source !== "all" &&
      meta.source !== criteria.source
    ) {
      return false;
    }
    if (
      criteria.privacy !== undefined &&
      criteria.privacy !== "all" &&
      meta.privacy !== criteria.privacy
    ) {
      return false;
    }
    if (
      criteria.verification !== undefined &&
      criteria.verification !== "all" &&
      meta.verification !== criteria.verification
    ) {
      return false;
    }

    if (keyword) {
      const hay = [
        memory.content,
        memory.id,
        meta.subjectId,
        ...(memory.tags ?? []),
        ...meta.evidenceIds,
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(keyword)) {
        return false;
      }
    }

    return true;
  });
}

/** 14 维先天与后天人格对比条目。 */
export interface PersonalityComparisonRow {
  readonly key: PersonalityTraitKey;
  readonly label: string;
  readonly baseline: number;
  readonly current: number;
  readonly delta: number;
  readonly absDelta: number;
  /** 接近 ±0.25 基线偏离硬上限（≥ 0.20）时高亮提示。 */
  readonly nearLimit: boolean;
}

/** 计算 14 维先天基线与后天当前值差值。 */
export function buildPersonalityComparison(
  baseline: PersonalityTraits,
  current: PersonalityTraits,
): readonly PersonalityComparisonRow[] {
  return PERSONALITY_TRAIT_ORDER.map((key) => {
    const baseVal = baseline[key];
    const currVal = current[key];
    const delta = Math.round((currVal - baseVal) * 10_000) / 10_000;
    const absDelta = Math.abs(delta);
    return {
      key,
      label: PERSONALITY_TRAIT_LABELS[key],
      baseline: baseVal,
      current: currVal,
      delta,
      absDelta,
      nearLimit: absDelta >= 0.2,
    };
  });
}

/** 将毫秒时长格式化为中文易读时长。 */
export function formatLifeDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return "0 分钟";
  }
  const totalMinutes = Math.floor(ms / 60_000);
  if (totalMinutes < 1) {
    return "不足 1 分钟";
  }
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days} 天`);
  if (hours > 0) parts.push(`${hours} 小时`);
  if (days === 0 && minutes > 0) parts.push(`${minutes} 分钟`);
  return parts.join(" ");
}

/** 格式化文件字节大小。 */
export function formatFileBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** 按个人空间子目录统计文件数量与筛选列表。 */
export function groupHomeFilesBySubdir(
  files: readonly HomeFileEntryView[],
): {
  readonly counts: Readonly<Record<HomeSubdirectory, number>>;
  readonly total: number;
} {
  const counts: Record<HomeSubdirectory, number> = {
    Diary: 0,
    Books: 0,
    Notes: 0,
    Works: 0,
    Music: 0,
    Pictures: 0,
    Collection: 0,
    Projects: 0,
  };
  for (const file of files) {
    if (file.subdir in counts) {
      counts[file.subdir] += 1;
    }
  }
  return { counts, total: files.length };
}

/** 判断当前本地小时是否处于免打扰时段。 */
export function isInDndWindow(
  hour: number,
  dndStartHour: number,
  dndEndHour: number,
): boolean {
  if (dndStartHour === dndEndHour) return false;
  if (dndStartHour < dndEndHour) {
    return hour >= dndStartHour && hour < dndEndHour;
  }
  return hour >= dndStartHour || hour < dndEndHour;
}

function defaultImportanceByType(type: Memory["type"]): number {
  switch (type) {
    case "instruction":
      return 0.7;
    case "preference":
      return 0.65;
    case "fact":
      return 0.6;
    case "event":
      return 0.55;
    case "note":
      return 0.5;
  }
}

function mapLegacyChannelSource(source: Memory["source"]): ExperienceSource {
  switch (source) {
    case "cli":
    case "qq":
    case "web":
      return "conversation";
    case "collector":
      return "observed";
    default:
      return "inference";
  }
}

function isSubjectType(value: unknown): value is ExperienceSubjectType {
  return (
    value === "self" ||
    value === "owner" ||
    value === "person" ||
    value === "environment" ||
    value === "unknown"
  );
}

function isExperienceSource(value: unknown): value is ExperienceSource {
  return (
    value === "observed" ||
    value === "conversation" ||
    value === "action_result" ||
    value === "reading" ||
    value === "reflection" ||
    value === "inference" ||
    value === "imagination"
  );
}

function isPrivacyLevel(value: unknown): value is ExperiencePrivacy {
  return value === "public" || value === "private" || value === "local_only";
}

function isVerification(value: unknown): value is ExperienceVerification {
  return (
    value === "confirmed" || value === "unverified" || value === "disputed"
  );
}

function clampNumber(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.min(1, value));
}

/** Stage 5.5：受控空间能力中文标签（严禁禁用词）。 */
export const BODY_CAPABILITY_LABELS: Readonly<Record<string, string>> = {
  workspace_read: "读取开放目录",
  workspace_write: "新建目录笔记",
  host_open_url: "打开安全网页",
  host_launch_app: "启动已登记软件",
  speech_tts: "本地语音朗读",
};

/** Stage 5.5：媒体检查模式中文标签。 */
export const MEDIA_MODE_LABELS: Readonly<Record<string, string>> = {
  metadata_only: "仅本地元信息",
  vision_describe: "图片内容描述",
  vision_ocr: "图片文字提取",
  audio_transcribe: "语音转写文字",
};

/** Stage 5.5：受控空间回执状态中文标签。 */
export const BODY_RECEIPT_STATUS_LABELS: Readonly<
  Record<"completed" | "blocked" | "failed", string>
> = {
  completed: "已完成",
  blocked: "已拦截",
  failed: "失败",
};

/** 自主网页探索订阅源上限（与后端 LifeSettings 校验一致）。 */
export const MAX_WEB_FEED_URLS = 20;

/** 自主网页探索待读网页上限（与后端 LifeSettings 校验一致）。 */
export const MAX_WEB_BOOKMARK_URLS = 30;

/** 预算水位在网络探索面板中的中文标签。 */
export const WEB_WATERLINE_LABELS: Readonly<Record<BudgetWaterline, string>> = {
  normal: "充足",
  warning: "预警",
  throttle: "节流",
  chat_only: "仅保留对话",
  exhausted: "已耗尽",
};

/** 网络探索搜索源名称中文标签。 */
export const WEB_SEARCH_PROVIDER_LABELS: Readonly<
  Record<WebExplorerSearchProviderKind, string>
> = {
  searxng: "SearXNG（自托管）",
  brave: "Brave Search",
  tavily: "Tavily",
};

/** Tavily 搜索深度中文标签。 */
export const WEB_SEARCH_DEPTH_LABELS: Readonly<
  Record<WebExplorerSearchDepthView, string>
> = {
  basic: "基础检索",
  advanced: "深度检索",
};

/** 被环境变量覆写的配置字段中文标签。 */
export const WEB_ENV_OVERRIDE_LABELS: Readonly<
  Record<WebExplorerEnvOverrideKeyView, string>
> = {
  allowProxyFakeIp: "代理 Fake-IP 放行",
  cacheEnabled: "本地网页缓存",
  searchProvider: "联网搜索源",
  searchEndpoint: "搜索服务地址",
  searchDepth: "搜索深度",
};

/** 校验搜索服务地址（SearXNG 必填，Brave/Tavily 可留空使用默认地址）。 */
export function validateWebSearchEndpoint(
  raw: string,
  provider: WebExplorerSearchSelectionView,
):
  | { readonly ok: true; readonly endpoint: string | null }
  | { readonly ok: false; readonly error: string } {
  if (provider === "none") {
    return { ok: true, endpoint: null };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    if (provider === "searxng") {
      return {
        ok: false,
        error: "使用自托管 SearXNG 时必须填写搜索服务地址。",
      };
    }
    return { ok: true, endpoint: null };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "请输入完整的 http:// 或 https:// 地址。" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "仅支持 http:// 或 https:// 协议地址。" };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, error: "出于安全限制，不允许包含内嵌账号或密码。" };
  }
  return { ok: true, endpoint: trimmed };
}

/** 校验自主网页探索 URL（非空、仅 http/https、拒绝内嵌账号密码）。 */
export function validateWebExploreUrl(
  raw: string,
):
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "地址不能为空。" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "请输入完整的 http:// 或 https:// 地址。" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "仅支持 http:// 或 https:// 协议地址。" };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, error: "出于安全限制，不允许包含内嵌账号或密码。" };
  }
  return { ok: true, url: parsed.toString() };
}

/** 路线 2 模块 3：桌面感知状态与标签常量。 */
export const DESKTOP_BINDING_HEALTH_LABELS: Readonly<
  Record<DesktopBindingHealth, string>
> = {
  active: "正常",
  binding_mismatch: "身份失配（已禁用）",
  window_not_found: "窗口不存在/托盘中",
  minimized: "已最小化",
  hidden: "已隐藏",
  cloaked: "系统遮罩",
};

export const DESKTOP_OBSERVATION_STATUS_LABELS: Readonly<
  Record<DesktopObservationStatus, string>
> = {
  observed: "已精读",
  unchanged: "无变化（已跳过）",
  ocr_unchanged: "OCR 文本未变（已跳过）",
  blank_frame: "空白帧（已跳过）",
  local_only_skipped: "仅本地保留（未外发）",
  vision_disabled: "视觉外发已关闭",
  budget_blocked: "预算/暂停拦截",
  vision_truncated: "思考截断（正文为空）",
  binding_mismatch: "身份失配（已自动解防）",
  window_not_found: "窗口不存在",
  window_minimized: "窗口已最小化",
  window_hidden: "窗口已隐藏",
  window_cloaked: "窗口被遮罩",
  error: "执行错误",
};

export const DESKTOP_READING_MODE_LABELS: Readonly<
  Record<DesktopReadingMode, string>
> = {
  chat_transcript: "聊天记录提取",
  general_screen: "常规窗口摘要",
};

export const DESKTOP_PRIVACY_LABELS: Readonly<
  Record<DesktopBindingPrivacy, string>
> = {
  private: "常规私有（允许按开关精读）",
  local_only: "仅本地保留（严禁外发）",
};

export const DESKTOP_VISION_MAX_TOKENS_MIN = 2048;
export const DESKTOP_VISION_MAX_TOKENS_MAX = 8192;
export const DESKTOP_POLL_INTERVAL_MIN_MS = 2000;
export const DESKTOP_POLL_INTERVAL_MAX_MS = 3_600_000;
export const DESKTOP_NOTIFY_COOLDOWN_MIN_MS = 30_000;
export const DESKTOP_NOTIFY_COOLDOWN_MAX_MS = 86_400_000;

/** 校验可选归一化裁剪矩形输入（形如 "0.33,0,0.67,1"）。 */
export function parseNormalizedCropInput(
  raw: string,
):
  | { readonly ok: true; readonly crop: DesktopBindingCropRectView | undefined }
  | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, crop: undefined };
  }
  const parts = trimmed.split(",").map((part) => Number(part.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    return {
      ok: false,
      error: "归一化裁剪框必须是 4 个逗号分隔数字，如 0.33,0,0.67,1。",
    };
  }
  const [x, y, width, height] = parts as [number, number, number, number];
  if (
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > 1.000_001 ||
    y + height > 1.000_001
  ) {
    return {
      ok: false,
      error: "归一化裁剪框需满足 0<=x,y、w,h>0 且 x+w<=1、y+h<=1。",
    };
  }
  return {
    ok: true,
    crop: { unit: "normalized", x, y, width, height },
  };
}

/** 校验桌面感知设置更新补丁。 */
export function validateDesktopSettingsPatch(
  patch: UpdateDesktopObserverSettingsInputView,
): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  if (
    patch.ocrLanguage !== undefined &&
    patch.ocrLanguage.trim().length === 0
  ) {
    return { ok: false, error: "OCR 语言标签不能为空。" };
  }
  if (
    patch.ocrScaleFactor !== undefined &&
    (!Number.isFinite(patch.ocrScaleFactor) ||
      patch.ocrScaleFactor < 1 ||
      patch.ocrScaleFactor > 4)
  ) {
    return { ok: false, error: "OCR 放大倍率必须在 1 到 4 之间。" };
  }
  if (
    patch.visionMaxTokens !== undefined &&
    (!Number.isInteger(patch.visionMaxTokens) ||
      patch.visionMaxTokens < DESKTOP_VISION_MAX_TOKENS_MIN ||
      patch.visionMaxTokens > DESKTOP_VISION_MAX_TOKENS_MAX)
  ) {
    return {
      ok: false,
      error: `visionMaxTokens 必须是 ${DESKTOP_VISION_MAX_TOKENS_MIN}..${DESKTOP_VISION_MAX_TOKENS_MAX} 之间的整数。`,
    };
  }
  if (
    patch.pollIntervalMs !== undefined &&
    (!Number.isInteger(patch.pollIntervalMs) ||
      patch.pollIntervalMs < DESKTOP_POLL_INTERVAL_MIN_MS ||
      patch.pollIntervalMs > DESKTOP_POLL_INTERVAL_MAX_MS)
  ) {
    return {
      ok: false,
      error: `轮询间隔必须是 ${DESKTOP_POLL_INTERVAL_MIN_MS}..${DESKTOP_POLL_INTERVAL_MAX_MS} 毫秒之间的整数。`,
    };
  }
  if (
    patch.notifyCooldownMs !== undefined &&
    (!Number.isInteger(patch.notifyCooldownMs) ||
      patch.notifyCooldownMs < DESKTOP_NOTIFY_COOLDOWN_MIN_MS ||
      patch.notifyCooldownMs > DESKTOP_NOTIFY_COOLDOWN_MAX_MS)
  ) {
    return {
      ok: false,
      error: `通知冷却时间必须是 ${DESKTOP_NOTIFY_COOLDOWN_MIN_MS}..${DESKTOP_NOTIFY_COOLDOWN_MAX_MS} 毫秒之间的整数。`,
    };
  }
  return { ok: true };
}

/** 路线 2 模块 4C：受控桌面操作阈值与纯函数校验。 */
export const GUI_MAX_ACTIONS_PER_MINUTE_MIN = 1;
export const GUI_MAX_ACTIONS_PER_MINUTE_MAX = 60;
export const GUI_MAX_CONSECUTIVE_FAILURES_MIN = 1;
export const GUI_MAX_CONSECUTIVE_FAILURES_MAX = 10;
export const GUI_MAX_TEXT_LENGTH_MIN = 1;
export const GUI_MAX_TEXT_LENGTH_MAX = 2_000;
export const GUI_APPROVAL_TIMEOUT_MIN_MS = 5_000;
export const GUI_APPROVAL_TIMEOUT_MAX_MS = 300_000;

export const GUI_ACTION_KIND_ORDER: readonly GuiActionKindView[] = [
  "click",
  "scroll",
  "type_text",
  "hotkey",
  "submit_key",
  "submit_click",
];

export const GUI_ACTION_KIND_LABELS: Readonly<Record<GuiActionKindView, string>> =
  {
    click: "点击（T1）",
    scroll: "滚动（T1）",
    type_text: "输入文字（T2）",
    hotkey: "编辑按键（T2）",
    submit_key: "提交按键（T3）",
    submit_click: "提交点击（T3）",
  };

export const GUI_GRANT_HEALTH_LABELS: Readonly<
  Record<GuiGrantHealthView, string>
> = {
  active: "正常",
  binding_mismatch: "身份失配（已禁用）",
  circuit_open: "连续失败（已熔断）",
  window_not_found: "窗口不存在",
  minimized: "已最小化",
  hidden: "已隐藏",
  cloaked: "系统遮罩",
};

export const GUI_RECEIPT_STATUS_LABELS: Readonly<
  Record<GuiActionReceiptStatusView, string>
> = {
  completed: "已完成",
  blocked_paused: "急停拦截",
  blocked_disabled: "总开关关闭",
  blocked_grant_disabled: "许可已停用",
  blocked_action_not_allowed: "动作不在范围",
  blocked_confirm_required: "缺少二次确认",
  blocked_t4: "高危操作拦截（T4）",
  blocked_credential: "凭据拦截（T4）",
  blocked_rate_limited: "速率限制",
  approval_rejected: "审批已拒绝",
  approval_expired: "审批已过期",
  blocked_reverify_failed: "执行前复验未过",
  binding_mismatch: "身份失配（已解防）",
  failed: "执行失败",
};

/** 10 个 T2 允许的非提交编辑与导航按键白名单。 */
export const GUI_ALLOWED_HOTKEYS_T2: readonly GuiAllowedKeyNameView[] = [
  "ctrl+a",
  "backspace",
  "escape",
  "tab",
  "up",
  "down",
  "left",
  "right",
  "home",
  "end",
];

/** 2 个 T3 提交键（强制审批，永不可豁免）。 */
export const GUI_SUBMIT_KEYS_T3: readonly GuiAllowedKeyNameView[] = [
  "enter",
  "ctrl+enter",
];

/** 校验受控 GUI 设置补丁。 */
export function validateGuiSettingsPatch(
  patch: UpdateDesktopOperatorSettingsInputView,
): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  if (
    patch.maxActionsPerMinute !== undefined &&
    (!Number.isInteger(patch.maxActionsPerMinute) ||
      patch.maxActionsPerMinute < GUI_MAX_ACTIONS_PER_MINUTE_MIN ||
      patch.maxActionsPerMinute > GUI_MAX_ACTIONS_PER_MINUTE_MAX)
  ) {
    return {
      ok: false,
      error: `每分钟动作上限必须是 ${GUI_MAX_ACTIONS_PER_MINUTE_MIN}..${GUI_MAX_ACTIONS_PER_MINUTE_MAX} 之间的整数。`,
    };
  }
  if (
    patch.maxConsecutiveFailures !== undefined &&
    (!Number.isInteger(patch.maxConsecutiveFailures) ||
      patch.maxConsecutiveFailures < GUI_MAX_CONSECUTIVE_FAILURES_MIN ||
      patch.maxConsecutiveFailures > GUI_MAX_CONSECUTIVE_FAILURES_MAX)
  ) {
    return {
      ok: false,
      error: `连续失败熔断阈值必须是 ${GUI_MAX_CONSECUTIVE_FAILURES_MIN}..${GUI_MAX_CONSECUTIVE_FAILURES_MAX} 之间的整数。`,
    };
  }
  if (
    patch.maxTextLength !== undefined &&
    (!Number.isInteger(patch.maxTextLength) ||
      patch.maxTextLength < GUI_MAX_TEXT_LENGTH_MIN ||
      patch.maxTextLength > GUI_MAX_TEXT_LENGTH_MAX)
  ) {
    return {
      ok: false,
      error: `单次输入长度上限必须是 ${GUI_MAX_TEXT_LENGTH_MIN}..${GUI_MAX_TEXT_LENGTH_MAX} 之间的整数。`,
    };
  }
  if (
    patch.approvalTimeoutMs !== undefined &&
    (!Number.isInteger(patch.approvalTimeoutMs) ||
      patch.approvalTimeoutMs < GUI_APPROVAL_TIMEOUT_MIN_MS ||
      patch.approvalTimeoutMs > GUI_APPROVAL_TIMEOUT_MAX_MS)
  ) {
    return {
      ok: false,
      error: `审批超时必须是 ${GUI_APPROVAL_TIMEOUT_MIN_MS}..${GUI_APPROVAL_TIMEOUT_MAX_MS} 毫秒之间的整数。`,
    };
  }
  return { ok: true };
}

/** 严格解析整数字符串（拒绝小数、尾随字符与空串；非法返回 NaN）。 */
export function parseStrictIntegerInput(raw: string): number {
  const trimmed = raw.trim();
  if (!/^-?\d+$/u.test(trimmed)) {
    return Number.NaN;
  }
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : Number.NaN;
}

/** 校验并解析非空允许操作区域（多行或分号分隔，支持可选 `norm:` / `px:` 单位前缀）。 */
export function parseGuiRegionsInput(
  raw: string,
  unit: "normalized" | "pixels",
):
  | { readonly ok: true; readonly regions: readonly GuiRegionRectView[] }
  | { readonly ok: false; readonly error: string } {
  const tokens = raw
    .split(/[\r\n;]+/u)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (tokens.length === 0) {
    return {
      ok: false,
      error: "操作许可至少需要一个允许区域（格式：x,y,width,height）。",
    };
  }
  const regions: GuiRegionRectView[] = [];
  for (const token of tokens) {
    let rowUnit: "normalized" | "pixels" = unit;
    let body = token;
    const prefixMatch = token.match(/^(norm|normalized|px|pixels)\s*:\s*(.+)$/iu);
    if (prefixMatch) {
      const tag = prefixMatch[1]!.toLowerCase();
      rowUnit = tag === "px" || tag === "pixels" ? "pixels" : "normalized";
      body = prefixMatch[2]!.trim();
    }
    const parts = body.split(",").map((item) => item.trim());
    if (parts.length !== 4 || parts.some((p) => p.length === 0)) {
      return {
        ok: false,
        error: `区域「${token}」格式无效，需为 4 个逗号分隔数字：x,y,width,height。`,
      };
    }
    const nums = parts.map((p) => Number(p));
    if (nums.some((n) => !Number.isFinite(n))) {
      return { ok: false, error: `区域「${token}」包含无效数字。` };
    }
    const [x, y, width, height] = nums as [number, number, number, number];
    if (rowUnit === "normalized") {
      if (
        x < 0 ||
        y < 0 ||
        width <= 0 ||
        height <= 0 ||
        x + width > 1 + 1e-9 ||
        y + height > 1 + 1e-9
      ) {
        return {
          ok: false,
          error: `归一化区域「${token}」需满足 0<=x,y、w,h>0 且 x+w<=1、y+h<=1。`,
        };
      }
      regions.push({ unit: "normalized", x, y, width, height });
    } else {
      if (
        !Number.isInteger(x) ||
        !Number.isInteger(y) ||
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        x < 0 ||
        y < 0 ||
        width <= 0 ||
        height <= 0
      ) {
        return {
          ok: false,
          error: `像素区域「${token}」需为非负整数坐标与正整数宽高。`,
        };
      }
      regions.push({ unit: "pixels", x, y, width, height });
    }
  }
  return { ok: true, regions };
}

/** 校验并解析单个点坐标（`x,y`）。 */
export function parseGuiPointInput(
  raw: string,
  unit: "normalized" | "pixels",
):
  | { readonly ok: true; readonly point: GuiPointView }
  | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  const parts = trimmed.split(",").map((item) => item.trim());
  if (parts.length !== 2 || parts.some((p) => p.length === 0)) {
    return { ok: false, error: "坐标格式需为两个逗号分隔数字：x,y。" };
  }
  const x = Number(parts[0]);
  const y = Number(parts[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return { ok: false, error: "坐标必须为有效数字。" };
  }
  if (unit === "normalized") {
    if (x < 0 || x > 1 || y < 0 || y > 1) {
      return { ok: false, error: "归一化坐标 x/y 必须在 0 到 1 之间。" };
    }
    return { ok: true, point: { unit: "normalized", x, y } };
  }
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0) {
    return { ok: false, error: "像素坐标 x/y 必须是非负整数。" };
  }
  return { ok: true, point: { unit: "pixels", x, y } };
}

/** 将允许区域数组格式化为可编辑多行文本；混合单位时自动附带 `norm:` / `px:` 前缀。 */
export function formatGuiRegionsText(
  regions: readonly GuiRegionRectView[],
): string {
  const units = new Set(regions.map((rect) => rect.unit));
  const mixed = units.size > 1;
  return regions
    .map((rect) => {
      const body = `${rect.x},${rect.y},${rect.width},${rect.height}`;
      if (!mixed) return body;
      return `${rect.unit === "pixels" ? "px" : "norm"}:${body}`;
    })
    .join("\n");
}

/**
 * 解析 QQ 窗口私聊主人会话标题白名单文本。
 * 仅按换行符切分，严禁按逗号切分，完整保留昵称中的英文/中文逗号（例如「夜,太朦胧」）。
 */
export function parseQqWinPeerTitles(raw: string): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\r\n]+/u)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}
