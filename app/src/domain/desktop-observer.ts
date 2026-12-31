/**
 * 只读桌面感知宿主侧领域模型（Module 2）。
 *
 * 定位与硬边界：
 * - 默认零绑定、默认关闭云端视觉外发（visionOutboundEnabled=false）、默认关闭自动轮询；
 * - 默认 visionMaxTokens=4096（规避带推理输出的视觉模型在 1024 上限下思考耗尽返回空正文）；
 * - 严格保持纯领域层，零 I/O、零 SDK/工具源码依赖。
 */

/** 桌面感知持久化 schema 版本。 */
export const DESKTOP_OBSERVER_SCHEMA_VERSION = 1 as const;

/** 云端 vision 精读默认最大输出 token（模块 0 实机验证防思考截断阈值）。 */
export const DEFAULT_VISION_MAX_TOKENS = 4096;
export const MIN_VISION_MAX_TOKENS = 2048;
export const MAX_VISION_MAX_TOKENS = 8192;

/** 受控轮询间隔范围（毫秒）。 */
export const DEFAULT_POLL_INTERVAL_MS = 10_000;
export const MIN_POLL_INTERVAL_MS = 2_000;
export const MAX_POLL_INTERVAL_MS = 3_600_000;

/** 变化主动轻通知冷却时间范围（毫秒）。 */
export const DEFAULT_NOTIFY_COOLDOWN_MS = 300_000;
export const MIN_NOTIFY_COOLDOWN_MS = 30_000;
export const MAX_NOTIFY_COOLDOWN_MS = 86_400_000;

/** 不可信桌面窗口内容的围栏开始与结束标签。 */
export const UNTRUSTED_DESKTOP_FENCE_OPEN = "<untrusted_desktop_content>";
export const UNTRUSTED_DESKTOP_FENCE_CLOSE = "</untrusted_desktop_content>";

/** 绑定窗口隐私级别：local_only 严禁任何云端外发。 */
export type DesktopBindingPrivacy = "private" | "local_only";

/** 视觉精读输出语义模式。 */
export type DesktopReadingMode = "chat_transcript" | "general_screen";

/** 绑定窗口实时健康状态。 */
export type DesktopBindingHealth =
  | "active"
  | "binding_mismatch"
  | "window_not_found"
  | "minimized"
  | "hidden"
  | "cloaked";

/** 绑定窗口坐标空间。 */
export type DesktopBindingCoordinateSpace = "window" | "client";

/** 绑定窗口裁剪矩形（显式区分归一化与像素单位）。 */
export type DesktopBindingCropRect =
  | {
      readonly unit: "normalized";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly unit: "pixels";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    };

/** 强绑定三元组（防止多实例 PID/HWND 复用串号）。 */
export interface DesktopBoundWindowTarget {
  readonly hwnd: string;
  readonly pid: number;
  readonly processStartTime: string;
}

/** 已显式确认并持久化的窗口绑定记录。 */
export interface DesktopBinding {
  readonly id: string;
  readonly label: string;
  readonly target: DesktopBoundWindowTarget;
  readonly crop?: DesktopBindingCropRect;
  readonly coordinateSpace: DesktopBindingCoordinateSpace;
  readonly readingMode: DesktopReadingMode;
  readonly privacy: DesktopBindingPrivacy;
  readonly visionEnabled: boolean;
  /** 若为 true 且 OCR 粗筛成功，则仅当 OCR 归一化文本指纹变化时才触发云端 vision。 */
  readonly requireOcrTextChange: boolean;
  readonly enabled: boolean;
  readonly health: DesktopBindingHealth;
  readonly windowTitleSnapshot: string;
  readonly processNameSnapshot: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastCheckedAt?: string;
  readonly lastObservedAt?: string;
  readonly lastFrameSha256?: string;
  readonly lastOcrTextSha256?: string;
}

/** 宿主级桌面感知设置。 */
export interface DesktopObserverSettings {
  readonly schemaVersion: typeof DESKTOP_OBSERVER_SCHEMA_VERSION;
  /** 云端 vision 精读总开关（默认关闭，需显式开启）。 */
  readonly visionOutboundEnabled: boolean;
  /** 是否在帧变化后先跑本地 WinRT OCR 粗筛（默认开启，零 API 成本）。 */
  readonly ocrPreScreenEnabled: boolean;
  /** WinRT OCR 语言标签（默认 zh-Hans-CN）。 */
  readonly ocrLanguage: string;
  /** WinRT OCR 放大倍率（1..4，默认 2）。 */
  readonly ocrScaleFactor: number;
  /** 云端 vision 精读输出 token 上限（2048..8192，默认 4096）。 */
  readonly visionMaxTokens: number;
  /** 后台自动轮询开关（默认关闭）。 */
  readonly pollingEnabled: boolean;
  /** 后台轮询间隔（毫秒，2000..3600000，默认 10000）。 */
  readonly pollIntervalMs: number;
  /** 单像素 RGB 最大通道差阈值（0..255，默认 12）。 */
  readonly diffPixelDeltaThreshold: number;
  /** 判定变更的最小变化像素占比（0..1，默认 0.002）。 */
  readonly diffMinChangedPixelRatio: number;
  /** 判定变更的最小 dHash 汉明距离（0..64，默认 2）。 */
  readonly diffMinDHashDistance: number;
  /** 是否将近期只读观察摘要注入主人主会话系统提示（默认 true；0 绑定时零输出）。 */
  readonly injectToPrompt: boolean;
  /** 后台轮询发现画面变化时是否投递轻通知（默认 false）。 */
  readonly notifyOnChange: boolean;
  /** 单绑定变化轻通知冷却时间（毫秒，30000..86400000，默认 300000）。 */
  readonly notifyCooldownMs: number;
  readonly updatedAt: string;
}

/** 更新桌面感知设置的局部输入。 */
export interface UpdateDesktopObserverSettingsInput {
  readonly visionOutboundEnabled?: boolean;
  readonly ocrPreScreenEnabled?: boolean;
  readonly ocrLanguage?: string;
  readonly ocrScaleFactor?: number;
  readonly visionMaxTokens?: number;
  readonly pollingEnabled?: boolean;
  readonly pollIntervalMs?: number;
  readonly diffPixelDeltaThreshold?: number;
  readonly diffMinChangedPixelRatio?: number;
  readonly diffMinDHashDistance?: number;
  readonly injectToPrompt?: boolean;
  readonly notifyOnChange?: boolean;
  readonly notifyCooldownMs?: number;
}

/** 视觉精读提取出的单条聊天消息。 */
export interface DesktopVisionMessage {
  readonly sender: string;
  readonly side: "left" | "right" | "system" | "unknown";
  readonly text: string;
  readonly timeHint?: string;
}

/** 结构化视觉精读结果。 */
export interface DesktopVisionAnalysis {
  readonly mode: DesktopReadingMode;
  readonly parsed: boolean;
  readonly summary: string;
  readonly windowTitle?: string;
  readonly activePeer?: string;
  readonly messages: readonly DesktopVisionMessage[];
  readonly keyItems?: readonly string[];
  readonly confidence?: "high" | "medium" | "low";
  readonly rawText: string;
}

/** 单次观测流水状态。 */
export type DesktopObservationStatus =
  | "observed"
  | "unchanged"
  | "ocr_unchanged"
  | "blank_frame"
  | "local_only_skipped"
  | "vision_disabled"
  | "budget_blocked"
  | "vision_truncated"
  | "binding_mismatch"
  | "window_not_found"
  | "window_minimized"
  | "window_hidden"
  | "window_cloaked"
  | "error";

/** 单次桌面观测持久化记录。 */
export interface DesktopObservationRecord {
  readonly schemaVersion: typeof DESKTOP_OBSERVER_SCHEMA_VERSION;
  readonly id: string;
  readonly bindingId: string;
  readonly bindingLabel: string;
  readonly status: DesktopObservationStatus;
  readonly changed: boolean;
  readonly diffReason?: string;
  readonly changedPixelRatio?: number;
  readonly dHashDistance?: number;
  readonly ocrText?: string;
  readonly ocrNormalizedText?: string;
  readonly ocrTextSha256?: string;
  readonly ocrError?: string;
  readonly usedCloudApi: boolean;
  readonly visionAnalysis?: DesktopVisionAnalysis;
  readonly diagnostic?: string;
  readonly frameSha256?: string;
  readonly capturedAt: string;
  readonly durationMs: number;
}

/** 审计事件类型。 */
export type DesktopAuditKind =
  | "settings.updated"
  | "binding.added"
  | "binding.updated"
  | "binding.removed"
  | "binding.mismatch_disarmed"
  | "observe.blocked_paused"
  | "vision.outbound_blocked"
  | "vision.budget_blocked"
  | "vision.truncated"
  | "vision.completed"
  | "uia.inspected"
  | "notify.delivered"
  | "notify.deferred"
  | "experience.recorded";

/** 不可变审计记录。 */
export interface DesktopAuditRecord {
  readonly schemaVersion: typeof DESKTOP_OBSERVER_SCHEMA_VERSION;
  readonly id: string;
  readonly kind: DesktopAuditKind;
  readonly summary: string;
  readonly bindingId?: string;
  readonly createdAt: string;
}

/** 创建默认安全的宿主桌面感知设置（默认关闭视觉外发、自动轮询与变化轻通知）。 */
export function createDefaultDesktopObserverSettings(
  nowIso: string,
): DesktopObserverSettings {
  return {
    schemaVersion: DESKTOP_OBSERVER_SCHEMA_VERSION,
    visionOutboundEnabled: false,
    ocrPreScreenEnabled: true,
    ocrLanguage: "zh-Hans-CN",
    ocrScaleFactor: 2,
    visionMaxTokens: DEFAULT_VISION_MAX_TOKENS,
    pollingEnabled: false,
    pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
    diffPixelDeltaThreshold: 12,
    diffMinChangedPixelRatio: 0.002,
    diffMinDHashDistance: 2,
    injectToPrompt: true,
    notifyOnChange: false,
    notifyCooldownMs: DEFAULT_NOTIFY_COOLDOWN_MS,
    updatedAt: nowIso,
  };
}

/** 向后兼容规范化已持久化的设置（旧版 settings.json 缺失新字段时补齐安全默认值）。 */
export function normalizeDesktopObserverSettings(
  raw: Partial<DesktopObserverSettings> & {
    readonly schemaVersion: typeof DESKTOP_OBSERVER_SCHEMA_VERSION;
    readonly visionOutboundEnabled: boolean;
  },
  nowIso: string,
): DesktopObserverSettings {
  const defaults = createDefaultDesktopObserverSettings(raw.updatedAt ?? nowIso);
  return {
    schemaVersion: DESKTOP_OBSERVER_SCHEMA_VERSION,
    visionOutboundEnabled: raw.visionOutboundEnabled,
    ocrPreScreenEnabled:
      typeof raw.ocrPreScreenEnabled === "boolean"
        ? raw.ocrPreScreenEnabled
        : defaults.ocrPreScreenEnabled,
    ocrLanguage:
      typeof raw.ocrLanguage === "string" && raw.ocrLanguage.trim().length > 0
        ? raw.ocrLanguage.trim()
        : defaults.ocrLanguage,
    ocrScaleFactor:
      typeof raw.ocrScaleFactor === "number" &&
      Number.isFinite(raw.ocrScaleFactor) &&
      raw.ocrScaleFactor >= 1 &&
      raw.ocrScaleFactor <= 4
        ? raw.ocrScaleFactor
        : defaults.ocrScaleFactor,
    visionMaxTokens:
      typeof raw.visionMaxTokens === "number" &&
      Number.isInteger(raw.visionMaxTokens) &&
      raw.visionMaxTokens >= MIN_VISION_MAX_TOKENS &&
      raw.visionMaxTokens <= MAX_VISION_MAX_TOKENS
        ? raw.visionMaxTokens
        : defaults.visionMaxTokens,
    pollingEnabled:
      typeof raw.pollingEnabled === "boolean"
        ? raw.pollingEnabled
        : defaults.pollingEnabled,
    pollIntervalMs:
      typeof raw.pollIntervalMs === "number" &&
      Number.isInteger(raw.pollIntervalMs) &&
      raw.pollIntervalMs >= MIN_POLL_INTERVAL_MS &&
      raw.pollIntervalMs <= MAX_POLL_INTERVAL_MS
        ? raw.pollIntervalMs
        : defaults.pollIntervalMs,
    diffPixelDeltaThreshold:
      typeof raw.diffPixelDeltaThreshold === "number" &&
      Number.isInteger(raw.diffPixelDeltaThreshold) &&
      raw.diffPixelDeltaThreshold >= 0 &&
      raw.diffPixelDeltaThreshold <= 255
        ? raw.diffPixelDeltaThreshold
        : defaults.diffPixelDeltaThreshold,
    diffMinChangedPixelRatio:
      typeof raw.diffMinChangedPixelRatio === "number" &&
      Number.isFinite(raw.diffMinChangedPixelRatio) &&
      raw.diffMinChangedPixelRatio >= 0 &&
      raw.diffMinChangedPixelRatio <= 1
        ? raw.diffMinChangedPixelRatio
        : defaults.diffMinChangedPixelRatio,
    diffMinDHashDistance:
      typeof raw.diffMinDHashDistance === "number" &&
      Number.isInteger(raw.diffMinDHashDistance) &&
      raw.diffMinDHashDistance >= 0 &&
      raw.diffMinDHashDistance <= 64
        ? raw.diffMinDHashDistance
        : defaults.diffMinDHashDistance,
    injectToPrompt:
      typeof raw.injectToPrompt === "boolean"
        ? raw.injectToPrompt
        : defaults.injectToPrompt,
    notifyOnChange:
      typeof raw.notifyOnChange === "boolean"
        ? raw.notifyOnChange
        : defaults.notifyOnChange,
    notifyCooldownMs:
      typeof raw.notifyCooldownMs === "number" &&
      Number.isInteger(raw.notifyCooldownMs) &&
      raw.notifyCooldownMs >= MIN_NOTIFY_COOLDOWN_MS &&
      raw.notifyCooldownMs <= MAX_NOTIFY_COOLDOWN_MS
        ? raw.notifyCooldownMs
        : defaults.notifyCooldownMs,
    updatedAt:
      typeof raw.updatedAt === "string" && raw.updatedAt.trim().length > 0
        ? raw.updatedAt
        : nowIso,
  };
}

/** 校验并合并桌面感知设置补丁。 */
export function mergeDesktopObserverSettings(
  current: DesktopObserverSettings,
  patch: UpdateDesktopObserverSettingsInput,
  nowIso: string,
): DesktopObserverSettings {
  const visionOutboundEnabled =
    patch.visionOutboundEnabled === undefined
      ? current.visionOutboundEnabled
      : assertBoolean(patch.visionOutboundEnabled, "visionOutboundEnabled");
  const ocrPreScreenEnabled =
    patch.ocrPreScreenEnabled === undefined
      ? current.ocrPreScreenEnabled
      : assertBoolean(patch.ocrPreScreenEnabled, "ocrPreScreenEnabled");
  const pollingEnabled =
    patch.pollingEnabled === undefined
      ? current.pollingEnabled
      : assertBoolean(patch.pollingEnabled, "pollingEnabled");
  const injectToPrompt =
    patch.injectToPrompt === undefined
      ? current.injectToPrompt
      : assertBoolean(patch.injectToPrompt, "injectToPrompt");
  const notifyOnChange =
    patch.notifyOnChange === undefined
      ? current.notifyOnChange
      : assertBoolean(patch.notifyOnChange, "notifyOnChange");

  let ocrLanguage = current.ocrLanguage;
  if (patch.ocrLanguage !== undefined) {
    const trimmed = patch.ocrLanguage.trim();
    if (!trimmed) {
      throw new Error("ocrLanguage 不能为空");
    }
    ocrLanguage = trimmed;
  }

  let ocrScaleFactor = current.ocrScaleFactor;
  if (patch.ocrScaleFactor !== undefined) {
    if (
      typeof patch.ocrScaleFactor !== "number" ||
      !Number.isFinite(patch.ocrScaleFactor) ||
      patch.ocrScaleFactor < 1 ||
      patch.ocrScaleFactor > 4
    ) {
      throw new Error("ocrScaleFactor 必须在 [1, 4] 范围内");
    }
    ocrScaleFactor = patch.ocrScaleFactor;
  }

  let visionMaxTokens = current.visionMaxTokens;
  if (patch.visionMaxTokens !== undefined) {
    if (
      typeof patch.visionMaxTokens !== "number" ||
      !Number.isInteger(patch.visionMaxTokens) ||
      patch.visionMaxTokens < MIN_VISION_MAX_TOKENS ||
      patch.visionMaxTokens > MAX_VISION_MAX_TOKENS
    ) {
      throw new Error(
        `visionMaxTokens 必须是 ${MIN_VISION_MAX_TOKENS}..${MAX_VISION_MAX_TOKENS} 之间的整数`,
      );
    }
    visionMaxTokens = patch.visionMaxTokens;
  }

  let pollIntervalMs = current.pollIntervalMs;
  if (patch.pollIntervalMs !== undefined) {
    if (
      typeof patch.pollIntervalMs !== "number" ||
      !Number.isInteger(patch.pollIntervalMs) ||
      patch.pollIntervalMs < MIN_POLL_INTERVAL_MS ||
      patch.pollIntervalMs > MAX_POLL_INTERVAL_MS
    ) {
      throw new Error(
        `pollIntervalMs 必须是 ${MIN_POLL_INTERVAL_MS}..${MAX_POLL_INTERVAL_MS} 之间的整数`,
      );
    }
    pollIntervalMs = patch.pollIntervalMs;
  }

  let diffPixelDeltaThreshold = current.diffPixelDeltaThreshold;
  if (patch.diffPixelDeltaThreshold !== undefined) {
    if (
      typeof patch.diffPixelDeltaThreshold !== "number" ||
      !Number.isInteger(patch.diffPixelDeltaThreshold) ||
      patch.diffPixelDeltaThreshold < 0 ||
      patch.diffPixelDeltaThreshold > 255
    ) {
      throw new Error("diffPixelDeltaThreshold 必须是 0..255 之间的整数");
    }
    diffPixelDeltaThreshold = patch.diffPixelDeltaThreshold;
  }

  let diffMinChangedPixelRatio = current.diffMinChangedPixelRatio;
  if (patch.diffMinChangedPixelRatio !== undefined) {
    if (
      typeof patch.diffMinChangedPixelRatio !== "number" ||
      !Number.isFinite(patch.diffMinChangedPixelRatio) ||
      patch.diffMinChangedPixelRatio < 0 ||
      patch.diffMinChangedPixelRatio > 1
    ) {
      throw new Error("diffMinChangedPixelRatio 必须在 [0, 1] 范围内");
    }
    diffMinChangedPixelRatio = patch.diffMinChangedPixelRatio;
  }

  let diffMinDHashDistance = current.diffMinDHashDistance;
  if (patch.diffMinDHashDistance !== undefined) {
    if (
      typeof patch.diffMinDHashDistance !== "number" ||
      !Number.isInteger(patch.diffMinDHashDistance) ||
      patch.diffMinDHashDistance < 0 ||
      patch.diffMinDHashDistance > 64
    ) {
      throw new Error("diffMinDHashDistance 必须是 0..64 之间的整数");
    }
    diffMinDHashDistance = patch.diffMinDHashDistance;
  }

  let notifyCooldownMs = current.notifyCooldownMs;
  if (patch.notifyCooldownMs !== undefined) {
    if (
      typeof patch.notifyCooldownMs !== "number" ||
      !Number.isInteger(patch.notifyCooldownMs) ||
      patch.notifyCooldownMs < MIN_NOTIFY_COOLDOWN_MS ||
      patch.notifyCooldownMs > MAX_NOTIFY_COOLDOWN_MS
    ) {
      throw new Error(
        `notifyCooldownMs 必须是 ${MIN_NOTIFY_COOLDOWN_MS}..${MAX_NOTIFY_COOLDOWN_MS} 之间的整数`,
      );
    }
    notifyCooldownMs = patch.notifyCooldownMs;
  }

  return {
    schemaVersion: DESKTOP_OBSERVER_SCHEMA_VERSION,
    visionOutboundEnabled,
    ocrPreScreenEnabled,
    ocrLanguage,
    ocrScaleFactor,
    visionMaxTokens,
    pollingEnabled,
    pollIntervalMs,
    diffPixelDeltaThreshold,
    diffMinChangedPixelRatio,
    diffMinDHashDistance,
    injectToPrompt,
    notifyOnChange,
    notifyCooldownMs,
    updatedAt: nowIso,
  };
}

/** 构造面向视觉精读模型的严格 JSON 提示词（绝不臆造未出现的文字）。 */
export function buildDesktopVisionPrompt(
  mode: DesktopReadingMode,
  label: string,
  customPrompt?: string,
): string {
  const custom = customPrompt?.trim();
  if (mode === "chat_transcript") {
    const base = [
      `请只读分析这张来自绑定窗口「${label}」的局部截图，逐字提取当前可见的聊天记录。`,
      "严格要求：只输出一个 JSON 对象，不要附加解释；严禁臆造或补全看不清的文字。",
      "字段规范：",
      '{"activePeer":"当前聊天对象标题或空串","summary":"一句话客观摘要","confidence":"high|medium|low","messages":[{"sender":"发言人或对方/自己","side":"left|right|system|unknown","text":"消息原文","timeHint":"可选时间提示"}]}',
      "判断规则：左侧气泡通常为 left（对方），右侧气泡通常为 right（当前账号自己），居中小字提示为 system。",
    ];
    if (custom) {
      base.push(`附加关注点：${custom}`);
    }
    return base.join("\n");
  }

  const base = [
    `请只读分析这张来自绑定窗口「${label}」的截图。`,
    "严格要求：只输出一个 JSON 对象，不要附加解释；严禁猜测图片以外的背景信息。",
    "字段规范：",
    '{"windowTitle":"可见标题或空串","summary":"一句话客观摘要","keyItems":["可见关键信息条目"],"confidence":"high|medium|low"}',
  ];
  if (custom) {
    base.push(`附加关注点：${custom}`);
  }
  return base.join("\n");
}

/** 安全解析视觉精读模型返回文本（支持 fenced JSON / 裸 JSON / 非 JSON 诚实降级）。 */
export function parseDesktopVisionAnalysis(
  rawText: string,
  mode: DesktopReadingMode,
): DesktopVisionAnalysis {
  const trimmed = rawText.trim();
  const candidate = extractJsonObjectText(trimmed);

  if (candidate !== null) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (isPlainObject(parsed)) {
        const summary =
          readOptionalString(parsed["summary"]) ??
          (trimmed.length > 0 ? trimmed.slice(0, 200) : "未返回摘要。");
        const windowTitle = readOptionalString(parsed["windowTitle"]);
        const activePeer = readOptionalString(parsed["activePeer"]);
        const confidence = readConfidence(parsed["confidence"]);
        const messages = normalizeMessages(parsed["messages"]);
        const keyItems = normalizeStringArray(parsed["keyItems"]);

        return {
          mode,
          parsed: true,
          summary,
          ...(windowTitle === undefined ? {} : { windowTitle }),
          ...(activePeer === undefined ? {} : { activePeer }),
          messages,
          ...(keyItems === undefined ? {} : { keyItems }),
          ...(confidence === undefined ? {} : { confidence }),
          rawText: trimmed,
        };
      }
    } catch {
      // 落入下方非 JSON 诚实降级
    }
  }

  return {
    mode,
    parsed: false,
    summary: trimmed.length > 0 ? trimmed.slice(0, 240) : "视觉分析未返回正文。",
    messages: [],
    rawText: trimmed,
  };
}

function extractJsonObjectText(text: string): string | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(text);
  if (fenced?.[1]) {
    const inner = fenced[1].trim();
    if (inner.startsWith("{") && inner.endsWith("}")) {
      return inner;
    }
  }
  const firstBrace = text.indexOf("{");
  const lastBrace = text.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return text.slice(firstBrace, lastBrace + 1);
  }
  return null;
}

function normalizeMessages(raw: unknown): readonly DesktopVisionMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: DesktopVisionMessage[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const text = readOptionalString(item["text"]);
    if (text === undefined) continue;
    const sender = readOptionalString(item["sender"]) ?? "未知";
    const sideRaw = item["side"];
    const side: DesktopVisionMessage["side"] =
      sideRaw === "left" ||
      sideRaw === "right" ||
      sideRaw === "system" ||
      sideRaw === "unknown"
        ? sideRaw
        : "unknown";
    const timeHint = readOptionalString(item["timeHint"]);
    out.push({
      sender,
      side,
      text,
      ...(timeHint === undefined ? {} : { timeHint }),
    });
  }
  return out;
}

function normalizeStringArray(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items = raw
    .map((entry) => readOptionalString(entry))
    .filter((entry): entry is string => entry !== undefined);
  return items.length > 0 ? items : undefined;
}

function readConfidence(
  raw: unknown,
): "high" | "medium" | "low" | undefined {
  return raw === "high" || raw === "medium" || raw === "low" ? raw : undefined;
}

function readOptionalString(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function assertBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`${field} 必须是布尔值`);
  }
  return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Unicode 双向覆盖符及 C0/C1 控制字符（保留 \n、\r、\t）。 */
const DESKTOP_CONTROL_AND_BIDI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069\u061C]/gu;

/** 围栏标签匹配（大小写不敏感，防止不可信文本提前闭合围栏）。 */
const DESKTOP_FENCE_TAG_PATTERN = /<\/?\s*untrusted_desktop_content\s*>/giu;

/** 清洗不可信桌面窗口文本：去除控制/BiDi 符、转义围栏标签并按字符上限截断。 */
export function sanitizeUntrustedDesktopText(
  text: string,
  maxChars: number,
): string {
  const safeMax = Math.max(0, Math.floor(maxChars));
  if (safeMax === 0) return "";
  const cleaned = text
    .replace(DESKTOP_CONTROL_AND_BIDI_PATTERN, "")
    .replace(DESKTOP_FENCE_TAG_PATTERN, (match) =>
      match.replace("<", "＜").replace(">", "＞"),
    )
    .trim();
  if (cleaned.length <= safeMax) return cleaned;
  return `${cleaned.slice(0, Math.max(1, safeMax - 1))}…`;
}

/** 写操作或派活指令词（收窄为施动/祈使表达，避免误杀“有没有人回复/发了什么”等只读查询）。 */
const DESKTOP_WRITE_OR_DISPATCH_PATTERN =
  /(?:(?:给|向)(?!谁)(?:(?!有没有|是否|谁|看看|看下|看一下).){0,10}(?:发消息|发一条|发送|回复)|(?:帮我|替我|请)\s*(?:直接)?\s*(?:发消息|发一条|发送|回复)|(?:发消息|点击|输入|改代码|写文件|保存|删除|打开|关闭|启动))/u;

/** 只读观察意图词。 */
const DESKTOP_INSPECTION_INTENT_PATTERN =
  /(?:看看|看下|看一下|查下|查一下|有没有新消息|有消息吗|什么消息|显示什么|画面|最新消息|有没有人发|谁发了|聊了什么|说了什么|什么内容|更新了吗|有没有变化|帮我看)/u;

/** 桌面/消息语境词（短标签或含外部查资料词时用于二次确认，避免误截胡联网查询）。 */
const DESKTOP_MESSAGE_OR_WINDOW_CONTEXT_PATTERN =
  /(?:消息|窗口|画面|聊了|发了|回复|动态|小号|记录|内容|更新|变化|屏幕|在线|未读)/u;

/** 明显属于外部网页/查资料/下载的词。 */
const DESKTOP_EXTERNAL_WEB_LOOKUP_PATTERN =
  /(?:官网|网址|链接|搜索|百度|谷歌|音乐|下载|怎么买|多少钱|新闻)/u;

/** 显式指代绑定窗口的词。 */
const DESKTOP_EXPLICIT_BINDING_REF_PATTERN =
  /(?:绑定窗口|桌面绑定|桌面感知|桌面窗口|测试小号|专用小号|小号窗口)/u;

/** 单轮按需桌面观察最多触发的绑定数。 */
const MAX_MATCHED_DESKTOP_BINDINGS = 2;

/**
 * 判断用户输入是否在请求按需只读查看已绑定的桌面窗口。
 *
 * - 仅匹配 `enabled && health !== "binding_mismatch"` 的活跃绑定；
 * - 写操作/派活词硬排除，避免误吞发消息、点击或文件操作；
 * - 优先精确匹配绑定标签（长度 ≥ 2），短标签或含外部官网/下载词时需同时命中桌面/消息语境；
 * - 否则仅在显式指代绑定窗口时返回活跃绑定。
 */
export function matchDesktopInspectionBindings(
  userText: string,
  bindings: readonly DesktopBinding[],
): readonly DesktopBinding[] {
  const text = userText.trim();
  if (!text) return [];

  const active = bindings.filter(
    (item) => item.enabled && item.health !== "binding_mismatch",
  );
  if (active.length === 0) return [];

  if (DESKTOP_WRITE_OR_DISPATCH_PATTERN.test(text)) return [];
  if (!DESKTOP_INSPECTION_INTENT_PATTERN.test(text)) return [];

  const lower = text.toLowerCase();
  const hasDesktopContext = DESKTOP_MESSAGE_OR_WINDOW_CONTEXT_PATTERN.test(text);
  const hasExternalWebHint = DESKTOP_EXTERNAL_WEB_LOOKUP_PATTERN.test(text);
  const byLabel = active.filter((item) => {
    const label = item.label.trim().toLowerCase();
    if (label.length < 2 || !lower.includes(label)) {
      return false;
    }
    if (label.length <= 3 || hasExternalWebHint) {
      return hasDesktopContext && !hasExternalWebHint;
    }
    return true;
  });
  if (byLabel.length > 0) {
    return byLabel.slice(0, MAX_MATCHED_DESKTOP_BINDINGS);
  }

  if (DESKTOP_EXPLICIT_BINDING_REF_PATTERN.test(text)) {
    return active.slice(0, MAX_MATCHED_DESKTOP_BINDINGS);
  }

  return [];
}
