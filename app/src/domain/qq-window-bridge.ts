/**
 * 普通 QQNT 测试小号窗口全自动受控私聊桥接领域模型（Module 2A）。
 *
 * 已拍板设计决策：
 * - A1 发送权限：满足三元组强绑定 + 顶部标题精确匹配主人白名单 + 最新左气泡去重防回声 + 非急停时自动发送；
 * - A2 焦点策略：默认 `queue_wait`（1A 排队不抢焦点）；可选 `temporary_activate_restore`
 *   （开启必须 confirm=true，发送后切回原前台句柄；绝不还原最小化窗口）；
 * - 严格保持纯领域层：零文件系统、零网络、零操作系统/工具源码依赖。
 */
import { createHash } from "node:crypto";
import {
  DEFAULT_VISION_MAX_TOKENS,
  MAX_VISION_MAX_TOKENS,
  MIN_VISION_MAX_TOKENS,
  UNTRUSTED_DESKTOP_FENCE_CLOSE,
  UNTRUSTED_DESKTOP_FENCE_OPEN,
  sanitizeUntrustedDesktopText,
  type DesktopBindingCropRect,
  type DesktopVisionAnalysis,
} from "./desktop-observer.js";
import {
  containsOwnerImpersonation,
  hasForbiddenControlChars,
  validateGuiPoint,
  validateGuiRegionRect,
  validateGuiWindowTarget,
  type GuiCoordinateSpace,
  type GuiPoint,
  type GuiRegionRect,
  type GuiSubmitKeyName,
  type GuiWindowTarget,
} from "./desktop-operator.js";
import type { ActionPreview } from "./action-preview.js";
import { assessHardBlockAction } from "./risk-policy.js";
import {
  containsCredentialOrSecret,
  redactSensitiveCredentials,
} from "./sensitive-text.js";

/** QQ 窗口受控私聊持久化 schema 版本。 */
export const QQ_WINDOW_BRIDGE_SCHEMA_VERSION = 1 as const;

/** 默认轮询与安全边界常量。 */
export const DEFAULT_QQ_BRIDGE_POLL_INTERVAL_MS = 4_000;
export const MIN_QQ_BRIDGE_POLL_INTERVAL_MS = 2_000;
export const MAX_QQ_BRIDGE_POLL_INTERVAL_MS = 300_000;

export const DEFAULT_QQ_BRIDGE_MAX_REPLIES_PER_MINUTE = 6;
export const MIN_QQ_BRIDGE_MAX_REPLIES_PER_MINUTE = 1;
export const MAX_QQ_BRIDGE_MAX_REPLIES_PER_MINUTE = 30;

export const DEFAULT_QQ_BRIDGE_MAX_CONSECUTIVE_FAILURES = 3;
export const MIN_QQ_BRIDGE_MAX_CONSECUTIVE_FAILURES = 1;
export const MAX_QQ_BRIDGE_MAX_CONSECUTIVE_FAILURES = 10;

export const DEFAULT_QQ_BRIDGE_MAX_REPLY_CHARS = 360;
export const MIN_QQ_BRIDGE_MAX_REPLY_CHARS = 40;
export const MAX_QQ_BRIDGE_MAX_REPLY_CHARS = 500;

export const DEFAULT_QQ_BRIDGE_MAX_SEGMENTS = 3;
export const MIN_QQ_BRIDGE_MAX_SEGMENTS = 1;
export const MAX_QQ_BRIDGE_MAX_SEGMENTS = 5;

export const DEFAULT_QQ_BRIDGE_QUEUE_TTL_MS = 120_000;
export const MIN_QQ_BRIDGE_QUEUE_TTL_MS = 10_000;
export const MAX_QQ_BRIDGE_QUEUE_TTL_MS = 600_000;

export const MAX_SEEN_INBOUND_FINGERPRINTS = 200;
export const MAX_RECENT_OUTBOUND_TEXTS = 20;
export const MAX_INBOUND_TEXT_CHARS = 1_200;

/** QQNT 1200×800 默认右 2/3 聊天区裁剪矩形。 */
export const DEFAULT_QQ_CHAT_CROP: DesktopBindingCropRect = {
  unit: "normalized",
  x: 0.33,
  y: 0,
  width: 0.67,
  height: 1,
};

/** QQNT 1200×800 默认底部输入框安全区域。 */
export const DEFAULT_QQ_INPUT_REGION: GuiRegionRect = {
  unit: "normalized",
  x: 0.33,
  y: 0.74,
  width: 0.64,
  height: 0.15,
};

/** QQNT 1200×800 默认输入框点击点。 */
export const DEFAULT_QQ_INPUT_POINT: GuiPoint = {
  unit: "normalized",
  x: 0.55,
  y: 0.8,
};

/** A2 焦点策略。 */
export type QqWindowFocusMode = "queue_wait" | "temporary_activate_restore";

/** 绑定窗口健康状态。 */
export type QqWindowHealth =
  | "active"
  | "binding_mismatch"
  | "circuit_open"
  | "window_not_found"
  | "minimized"
  | "hidden"
  | "cloaked";

/** 已显式确认并强绑定的测试小号 QQNT 窗口配置。 */
export interface QqWindowBinding {
  readonly id: string;
  readonly label: string;
  readonly target: GuiWindowTarget;
  /** 允许自动私聊的主人会话顶部标题白名单（严格精确匹配 ===）。 */
  readonly allowedPeerTitles: readonly string[];
  readonly coordinateSpace: GuiCoordinateSpace;
  readonly chatCrop: DesktopBindingCropRect;
  readonly inputRegion: GuiRegionRect;
  readonly inputPoint: GuiPoint;
  readonly submitKey: GuiSubmitKeyName;
  readonly enabled: boolean;
  readonly health: QqWindowHealth;
  readonly consecutiveFailures: number;
  readonly lastFailureReason?: string;
  readonly windowTitleSnapshot: string;
  readonly processNameSnapshot: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastCheckedAt?: string;
  readonly lastRepliedAt?: string;
}

/** 宿主级 QQ 窗口受控私聊设置（默认全关、默认 1A 排队不抢焦点）。 */
export interface QqWindowBridgeSettings {
  readonly schemaVersion: typeof QQ_WINDOW_BRIDGE_SCHEMA_VERSION;
  readonly enabled: boolean;
  readonly pollingEnabled: boolean;
  readonly pollIntervalMs: number;
  readonly focusMode: QqWindowFocusMode;
  readonly ocrPreScreenEnabled: boolean;
  readonly ocrLanguage: string;
  readonly ocrScaleFactor: number;
  readonly visionMaxTokens: number;
  readonly diffPixelDeltaThreshold: number;
  readonly diffMinChangedPixelRatio: number;
  readonly diffMinDHashDistance: number;
  readonly maxRepliesPerMinute: number;
  readonly maxConsecutiveFailures: number;
  readonly maxReplyChars: number;
  readonly maxSegments: number;
  readonly queueTtlMs: number;
  readonly updatedAt: string;
}

/** 设置更新局部补丁。 */
export interface UpdateQqWindowBridgeSettingsInput {
  readonly enabled?: boolean;
  readonly pollingEnabled?: boolean;
  readonly pollIntervalMs?: number;
  readonly focusMode?: QqWindowFocusMode;
  readonly ocrPreScreenEnabled?: boolean;
  readonly ocrLanguage?: string;
  readonly ocrScaleFactor?: number;
  readonly visionMaxTokens?: number;
  readonly diffPixelDeltaThreshold?: number;
  readonly diffMinChangedPixelRatio?: number;
  readonly diffMinDHashDistance?: number;
  readonly maxRepliesPerMinute?: number;
  readonly maxConsecutiveFailures?: number;
  readonly maxReplyChars?: number;
  readonly maxSegments?: number;
  readonly queueTtlMs?: number;
}

/** 持久化去重与基线状态（防止重启或刚绑定时重复回复旧气泡）。 */
export interface QqWindowBridgeRuntimeState {
  readonly schemaVersion: typeof QQ_WINDOW_BRIDGE_SCHEMA_VERSION;
  readonly baselineSeeded: boolean;
  readonly seenFingerprints: readonly string[];
  readonly recentOutboundTexts: readonly string[];
  readonly lastFrameSha256?: string;
  readonly lastOcrTextSha256?: string;
  readonly updatedAt: string;
}

/** 排队等待窗口就绪后发出的回复或主动消息项（仅驻留内存，急停或解绑时清空）。 */
export interface QqWindowPendingReply {
  readonly id: string;
  /** 消息类型：reply 为入站自动回复；proactive 为经审批的主动发送。 */
  readonly kind?: "reply" | "proactive";
  /** 主动发送对应的审批请求 ID（可选，仅审计追溯）。 */
  readonly approvalId?: string;
  readonly peerTitle: string;
  readonly inboundFingerprint: string;
  readonly inboundPreview: string;
  /** 入队时已校验通过的聊天区帧 SHA-256；发送前复验不一致则丢弃防切会话误发。 */
  readonly expectedFrameSha256: string;
  readonly segments: readonly string[];
  readonly sessionId: string;
  readonly queuedAt: string;
  readonly expiresAt: string;
  readonly attempts: number;
  readonly lastWaitReason?: string;
}

/** 单次收发/判定结果状态。 */
export type QqWindowExchangeStatus =
  | "replied"
  | "proactive_sent"
  | "queued_waiting_focus"
  | "queue_expired"
  | "ignored_disabled"
  | "ignored_no_binding"
  | "ignored_unchanged"
  | "ignored_blank"
  | "ignored_ocr_unchanged"
  | "ignored_window_unavailable"
  | "ignored_baseline"
  | "ignored_peer_not_whitelisted"
  | "ignored_last_is_self"
  | "ignored_no_left_message"
  | "ignored_low_confidence"
  | "ignored_echo"
  | "ignored_duplicate"
  | "blocked_paused"
  | "blocked_budget"
  | "blocked_rate_limited"
  | "blocked_outbound_safety"
  | "blocked_circuit_open"
  | "binding_mismatch"
  | "failed";

/** 不可变收发流水记录。 */
export interface QqWindowExchangeRecord {
  readonly schemaVersion: typeof QQ_WINDOW_BRIDGE_SCHEMA_VERSION;
  readonly id: string;
  readonly bindingId?: string;
  readonly status: QqWindowExchangeStatus;
  readonly peerTitle?: string;
  readonly inboundFingerprint?: string;
  readonly inboundPreview?: string;
  readonly outboundPreview?: string;
  readonly segmentCount?: number;
  readonly focusMode: QqWindowFocusMode;
  readonly activated?: boolean;
  readonly focusRestored?: boolean;
  readonly usedCloudApi: boolean;
  readonly errorCode?: string;
  readonly diagnostic?: string;
  readonly durationMs: number;
  readonly createdAt: string;
}

/** 不可变审计事件类型。 */
export type QqWindowBridgeAuditKind =
  | "settings.updated"
  | "binding.set"
  | "binding.updated"
  | "binding.cleared"
  | "binding.mismatch_disarmed"
  | "binding.circuit_opened"
  | "inbound.baseline_seeded"
  | "reply.queued"
  | "reply.sent"
  | "reply.blocked"
  | "reply.failed"
  | "proactive.queued"
  | "proactive.sent"
  | "proactive.blocked"
  | "proactive.failed"
  | "queue.cleared"
  | "queue.expired";

/** 不可变审计记录。 */
export interface QqWindowBridgeAuditRecord {
  readonly schemaVersion: typeof QQ_WINDOW_BRIDGE_SCHEMA_VERSION;
  readonly id: string;
  readonly kind: QqWindowBridgeAuditKind;
  readonly summary: string;
  readonly bindingId?: string;
  readonly createdAt: string;
}

/** 创建默认安全的 QQ 窗口桥接设置（默认总开关关闭、轮询关闭、1A 排队不抢焦点）。 */
export function createDefaultQqWindowBridgeSettings(
  nowIso: string,
): QqWindowBridgeSettings {
  return {
    schemaVersion: QQ_WINDOW_BRIDGE_SCHEMA_VERSION,
    enabled: false,
    pollingEnabled: false,
    pollIntervalMs: DEFAULT_QQ_BRIDGE_POLL_INTERVAL_MS,
    focusMode: "queue_wait",
    ocrPreScreenEnabled: true,
    ocrLanguage: "zh-Hans-CN",
    ocrScaleFactor: 2,
    visionMaxTokens: DEFAULT_VISION_MAX_TOKENS,
    diffPixelDeltaThreshold: 12,
    diffMinChangedPixelRatio: 0.002,
    diffMinDHashDistance: 2,
    maxRepliesPerMinute: DEFAULT_QQ_BRIDGE_MAX_REPLIES_PER_MINUTE,
    maxConsecutiveFailures: DEFAULT_QQ_BRIDGE_MAX_CONSECUTIVE_FAILURES,
    maxReplyChars: DEFAULT_QQ_BRIDGE_MAX_REPLY_CHARS,
    maxSegments: DEFAULT_QQ_BRIDGE_MAX_SEGMENTS,
    queueTtlMs: DEFAULT_QQ_BRIDGE_QUEUE_TTL_MS,
    updatedAt: nowIso,
  };
}

/** 向后兼容规范化已持久化的设置。 */
export function normalizeQqWindowBridgeSettings(
  raw: Partial<QqWindowBridgeSettings> & {
    readonly schemaVersion: typeof QQ_WINDOW_BRIDGE_SCHEMA_VERSION;
    readonly enabled: boolean;
  },
  nowIso: string,
): QqWindowBridgeSettings {
  const defaults = createDefaultQqWindowBridgeSettings(raw.updatedAt ?? nowIso);
  return {
    schemaVersion: QQ_WINDOW_BRIDGE_SCHEMA_VERSION,
    enabled: raw.enabled,
    pollingEnabled:
      typeof raw.pollingEnabled === "boolean"
        ? raw.pollingEnabled
        : defaults.pollingEnabled,
    pollIntervalMs: readBoundedInt(
      raw.pollIntervalMs,
      MIN_QQ_BRIDGE_POLL_INTERVAL_MS,
      MAX_QQ_BRIDGE_POLL_INTERVAL_MS,
      defaults.pollIntervalMs,
    ),
    focusMode:
      raw.focusMode === "temporary_activate_restore" ||
      raw.focusMode === "queue_wait"
        ? raw.focusMode
        : defaults.focusMode,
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
    visionMaxTokens: readBoundedInt(
      raw.visionMaxTokens,
      MIN_VISION_MAX_TOKENS,
      MAX_VISION_MAX_TOKENS,
      defaults.visionMaxTokens,
    ),
    diffPixelDeltaThreshold: readBoundedInt(
      raw.diffPixelDeltaThreshold,
      0,
      255,
      defaults.diffPixelDeltaThreshold,
    ),
    diffMinChangedPixelRatio:
      typeof raw.diffMinChangedPixelRatio === "number" &&
      Number.isFinite(raw.diffMinChangedPixelRatio) &&
      raw.diffMinChangedPixelRatio >= 0 &&
      raw.diffMinChangedPixelRatio <= 1
        ? raw.diffMinChangedPixelRatio
        : defaults.diffMinChangedPixelRatio,
    diffMinDHashDistance: readBoundedInt(
      raw.diffMinDHashDistance,
      0,
      64,
      defaults.diffMinDHashDistance,
    ),
    maxRepliesPerMinute: readBoundedInt(
      raw.maxRepliesPerMinute,
      MIN_QQ_BRIDGE_MAX_REPLIES_PER_MINUTE,
      MAX_QQ_BRIDGE_MAX_REPLIES_PER_MINUTE,
      defaults.maxRepliesPerMinute,
    ),
    maxConsecutiveFailures: readBoundedInt(
      raw.maxConsecutiveFailures,
      MIN_QQ_BRIDGE_MAX_CONSECUTIVE_FAILURES,
      MAX_QQ_BRIDGE_MAX_CONSECUTIVE_FAILURES,
      defaults.maxConsecutiveFailures,
    ),
    maxReplyChars: readBoundedInt(
      raw.maxReplyChars,
      MIN_QQ_BRIDGE_MAX_REPLY_CHARS,
      MAX_QQ_BRIDGE_MAX_REPLY_CHARS,
      defaults.maxReplyChars,
    ),
    maxSegments: readBoundedInt(
      raw.maxSegments,
      MIN_QQ_BRIDGE_MAX_SEGMENTS,
      MAX_QQ_BRIDGE_MAX_SEGMENTS,
      defaults.maxSegments,
    ),
    queueTtlMs: readBoundedInt(
      raw.queueTtlMs,
      MIN_QQ_BRIDGE_QUEUE_TTL_MS,
      MAX_QQ_BRIDGE_QUEUE_TTL_MS,
      defaults.queueTtlMs,
    ),
    updatedAt:
      typeof raw.updatedAt === "string" && raw.updatedAt.trim().length > 0
        ? raw.updatedAt
        : nowIso,
  };
}

/** 校验并合并设置补丁。 */
export function mergeQqWindowBridgeSettings(
  current: QqWindowBridgeSettings,
  patch: UpdateQqWindowBridgeSettingsInput,
  nowIso: string,
): QqWindowBridgeSettings {
  const enabled =
    patch.enabled === undefined
      ? current.enabled
      : assertBool(patch.enabled, "enabled");
  const pollingEnabled =
    patch.pollingEnabled === undefined
      ? current.pollingEnabled
      : assertBool(patch.pollingEnabled, "pollingEnabled");
  const ocrPreScreenEnabled =
    patch.ocrPreScreenEnabled === undefined
      ? current.ocrPreScreenEnabled
      : assertBool(patch.ocrPreScreenEnabled, "ocrPreScreenEnabled");

  let focusMode = current.focusMode;
  if (patch.focusMode !== undefined) {
    if (
      patch.focusMode !== "queue_wait" &&
      patch.focusMode !== "temporary_activate_restore"
    ) {
      throw new Error(
        `focusMode 必须是 queue_wait 或 temporary_activate_restore：${String(patch.focusMode)}`,
      );
    }
    focusMode = patch.focusMode;
  }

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

  return {
    schemaVersion: QQ_WINDOW_BRIDGE_SCHEMA_VERSION,
    enabled,
    pollingEnabled,
    pollIntervalMs:
      patch.pollIntervalMs === undefined
        ? current.pollIntervalMs
        : assertBoundedInt(
            patch.pollIntervalMs,
            "pollIntervalMs",
            MIN_QQ_BRIDGE_POLL_INTERVAL_MS,
            MAX_QQ_BRIDGE_POLL_INTERVAL_MS,
          ),
    focusMode,
    ocrPreScreenEnabled,
    ocrLanguage,
    ocrScaleFactor,
    visionMaxTokens:
      patch.visionMaxTokens === undefined
        ? current.visionMaxTokens
        : assertBoundedInt(
            patch.visionMaxTokens,
            "visionMaxTokens",
            MIN_VISION_MAX_TOKENS,
            MAX_VISION_MAX_TOKENS,
          ),
    diffPixelDeltaThreshold:
      patch.diffPixelDeltaThreshold === undefined
        ? current.diffPixelDeltaThreshold
        : assertBoundedInt(
            patch.diffPixelDeltaThreshold,
            "diffPixelDeltaThreshold",
            0,
            255,
          ),
    diffMinChangedPixelRatio,
    diffMinDHashDistance:
      patch.diffMinDHashDistance === undefined
        ? current.diffMinDHashDistance
        : assertBoundedInt(
            patch.diffMinDHashDistance,
            "diffMinDHashDistance",
            0,
            64,
          ),
    maxRepliesPerMinute:
      patch.maxRepliesPerMinute === undefined
        ? current.maxRepliesPerMinute
        : assertBoundedInt(
            patch.maxRepliesPerMinute,
            "maxRepliesPerMinute",
            MIN_QQ_BRIDGE_MAX_REPLIES_PER_MINUTE,
            MAX_QQ_BRIDGE_MAX_REPLIES_PER_MINUTE,
          ),
    maxConsecutiveFailures:
      patch.maxConsecutiveFailures === undefined
        ? current.maxConsecutiveFailures
        : assertBoundedInt(
            patch.maxConsecutiveFailures,
            "maxConsecutiveFailures",
            MIN_QQ_BRIDGE_MAX_CONSECUTIVE_FAILURES,
            MAX_QQ_BRIDGE_MAX_CONSECUTIVE_FAILURES,
          ),
    maxReplyChars:
      patch.maxReplyChars === undefined
        ? current.maxReplyChars
        : assertBoundedInt(
            patch.maxReplyChars,
            "maxReplyChars",
            MIN_QQ_BRIDGE_MAX_REPLY_CHARS,
            MAX_QQ_BRIDGE_MAX_REPLY_CHARS,
          ),
    maxSegments:
      patch.maxSegments === undefined
        ? current.maxSegments
        : assertBoundedInt(
            patch.maxSegments,
            "maxSegments",
            MIN_QQ_BRIDGE_MAX_SEGMENTS,
            MAX_QQ_BRIDGE_MAX_SEGMENTS,
          ),
    queueTtlMs:
      patch.queueTtlMs === undefined
        ? current.queueTtlMs
        : assertBoundedInt(
            patch.queueTtlMs,
            "queueTtlMs",
            MIN_QQ_BRIDGE_QUEUE_TTL_MS,
            MAX_QQ_BRIDGE_QUEUE_TTL_MS,
          ),
    updatedAt: nowIso,
  };
}

/** 创建默认运行时去重状态。 */
export function createEmptyQqWindowBridgeRuntimeState(
  nowIso: string,
): QqWindowBridgeRuntimeState {
  return {
    schemaVersion: QQ_WINDOW_BRIDGE_SCHEMA_VERSION,
    baselineSeeded: false,
    seenFingerprints: [],
    recentOutboundTexts: [],
    updatedAt: nowIso,
  };
}

/** 规范化会话标题（仅去首尾空白与控制字符，保留标点与大小写用于精确匹配）。 */
export function normalizeQqPeerTitle(raw: string): string {
  return raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F]/gu, "")
    .trim();
}

/** 校验非空的主人会话标题白名单并去重。 */
export function validateAllowedPeerTitles(
  titles: readonly string[],
): readonly string[] {
  if (!Array.isArray(titles) || titles.length === 0) {
    throw new Error("必须至少配置一个允许自动回复的主人会话标题（allowedPeerTitles 不能为空）");
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of titles) {
    if (typeof raw !== "string") {
      throw new Error("allowedPeerTitles 元素必须是字符串");
    }
    const normalized = normalizeQqPeerTitle(raw);
    if (!normalized) {
      throw new Error("allowedPeerTitles 不能包含空标题");
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

/** 严格精确匹配顶部会话标题是否在主人白名单内（禁止模糊包含匹配防误发群聊/陌生人）。 */
export function matchAllowedPeerTitle(
  activePeer: string | undefined,
  allowedPeerTitles: readonly string[],
): string | null {
  if (typeof activePeer !== "string") return null;
  const candidate = normalizeQqPeerTitle(activePeer);
  if (!candidate) return null;
  for (const allowed of allowedPeerTitles) {
    if (candidate === normalizeQqPeerTitle(allowed)) {
      return candidate;
    }
  }
  return null;
}

/** 校验输入点击点是否严格落在输入安全区域内（同单位校验）。 */
export function assertInputPointInRegion(
  point: GuiPoint,
  region: GuiRegionRect,
): void {
  validateGuiPoint(point);
  validateGuiRegionRect(region);
  if (point.unit !== region.unit) {
    throw new Error(
      `inputPoint（${point.unit}）与 inputRegion（${region.unit}）必须使用相同坐标单位`,
    );
  }
  const inside =
    point.x >= region.x &&
    point.x <= region.x + region.width &&
    point.y >= region.y &&
    point.y <= region.y + region.height;
  if (!inside) {
    throw new Error("inputPoint 必须落在 inputRegion 安全区域内部");
  }
}

/** 校验绑定几何与三元组。 */
export function validateQqBindingGeometry(input: {
  readonly target: GuiWindowTarget;
  readonly chatCrop: DesktopBindingCropRect;
  readonly inputRegion: GuiRegionRect;
  readonly inputPoint: GuiPoint;
  readonly allowedPeerTitles: readonly string[];
}): {
  readonly target: GuiWindowTarget;
  readonly chatCrop: DesktopBindingCropRect;
  readonly inputRegion: GuiRegionRect;
  readonly inputPoint: GuiPoint;
  readonly allowedPeerTitles: readonly string[];
} {
  const target = validateGuiWindowTarget(input.target);
  const chatCrop = validateGuiRegionRect(input.chatCrop);
  const inputRegion = validateGuiRegionRect(input.inputRegion);
  const inputPoint = validateGuiPoint(input.inputPoint);
  assertInputPointInRegion(inputPoint, inputRegion);
  const allowedPeerTitles = validateAllowedPeerTitles(input.allowedPeerTitles);
  return { target, chatCrop, inputRegion, inputPoint, allowedPeerTitles };
}

/** 文本去重与防回声归一化：去空白与不可见控制字符。 */
export function normalizeMessageTextForDedup(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/gu, "")
    .replace(/\s+/gu, "")
    .trim();
}

/** 计算入站左气泡 SHA-256 去重指纹（绑定会话标题 + 归一化正文 + 可选时间提示）。 */
export function computeInboundMessageFingerprint(
  peerTitle: string,
  text: string,
  timeHint?: string,
): string {
  const payload = [
    normalizeQqPeerTitle(peerTitle),
    normalizeMessageTextForDedup(text),
    timeHint?.trim() ?? "",
  ].join("\u001F");
  return createHash("sha256").update(payload, "utf8").digest("hex").slice(0, 32);
}

/** 收集当前画面全部左气泡指纹（供首帧基线播种防回复旧消息）。 */
export function collectAllLeftMessageFingerprints(
  analysis: DesktopVisionAnalysis,
  peerTitle: string,
): readonly string[] {
  const fingerprints: string[] = [];
  const seen = new Set<string>();
  const nonSystem = analysis.messages.filter((m) => m.side !== "system");

  // 既记录单条左气泡指纹，也记录末尾连续左气泡合并指纹
  for (const msg of nonSystem) {
    if (msg.side !== "left") continue;
    const fp = computeInboundMessageFingerprint(peerTitle, msg.text, msg.timeHint);
    if (!seen.has(fp)) {
      seen.add(fp);
      fingerprints.push(fp);
    }
  }

  let tailStart = nonSystem.length;
  while (tailStart > 0 && nonSystem[tailStart - 1]?.side === "left") {
    tailStart -= 1;
  }
  if (tailStart < nonSystem.length) {
    const tail = nonSystem.slice(tailStart);
    if (tail.length > 1) {
      const mergedText = tail.map((m) => m.text.trim()).filter(Boolean).join("\n");
      const lastHint = tail[tail.length - 1]?.timeHint;
      const mergedFp = computeInboundMessageFingerprint(peerTitle, mergedText, lastHint);
      if (!seen.has(mergedFp)) {
        seen.add(mergedFp);
        fingerprints.push(mergedFp);
      }
    }
  }

  return fingerprints;
}

export type InboundExtractionResult =
  | {
      readonly kind: "new_inbound";
      readonly peerTitle: string;
      readonly text: string;
      readonly fingerprint: string;
      readonly timeHint?: string;
    }
  | {
      readonly kind:
        | "low_confidence"
        | "peer_not_whitelisted"
        | "no_messages"
        | "last_is_self"
        | "uncertain_side"
        | "echo"
        | "duplicate";
      readonly reason: string;
      readonly peerTitle?: string;
      readonly fingerprint?: string;
    };

/**
 * 从结构化视觉聊天解析结果中严格提取最新未回复的入站左气泡消息。
 */
export function extractLatestInboundLeftMessage(
  analysis: DesktopVisionAnalysis,
  options: {
    readonly allowedPeerTitles: readonly string[];
    readonly seenFingerprints: readonly string[];
    readonly recentOutboundTexts: readonly string[];
  },
): InboundExtractionResult {
  if (!analysis.parsed || analysis.mode !== "chat_transcript") {
    return {
      kind: "low_confidence",
      reason: "视觉结果未能解析为结构化聊天记录",
    };
  }
  if (analysis.confidence === "low") {
    return {
      kind: "low_confidence",
      reason: "视觉解析置信度为 low，已跳过自动回复",
    };
  }

  const peerTitle = matchAllowedPeerTitle(
    analysis.activePeer,
    options.allowedPeerTitles,
  );
  if (peerTitle === null) {
    return {
      kind: "peer_not_whitelisted",
      reason: `当前会话标题「${analysis.activePeer?.trim() || "(空)"}」未精确匹配主人白名单`,
      ...(analysis.activePeer?.trim()
        ? { peerTitle: normalizeQqPeerTitle(analysis.activePeer) }
        : {}),
    };
  }

  const visibleMessages = analysis.messages.filter((m) => m.side !== "system");
  if (visibleMessages.length === 0) {
    return {
      kind: "no_messages",
      reason: "画面中没有可见的非系统气泡消息",
      peerTitle,
    };
  }

  const last = visibleMessages[visibleMessages.length - 1]!;
  if (last.side === "right") {
    return {
      kind: "last_is_self",
      reason: "最新一条气泡位于右侧（自己已发出），无需重复回复",
      peerTitle,
    };
  }
  if (last.side !== "left") {
    return {
      kind: "uncertain_side",
      reason: "最新一条气泡方向无法确认为 left，已保守跳过",
      peerTitle,
    };
  }

  // 合并末尾连续左气泡，完整响应对方连发的短句
  let start = visibleMessages.length - 1;
  while (start > 0 && visibleMessages[start - 1]?.side === "left") {
    start -= 1;
  }
  const tailLeft = visibleMessages.slice(start);
  const rawMerged = tailLeft
    .map((m) => m.text.trim())
    .filter((t) => t.length > 0)
    .join("\n");
  const cleanText = sanitizeUntrustedDesktopText(rawMerged, MAX_INBOUND_TEXT_CHARS);
  if (!cleanText) {
    return {
      kind: "no_messages",
      reason: "最新左气泡清洗后为空",
      peerTitle,
    };
  }

  const normalizedIncoming = normalizeMessageTextForDedup(cleanText);
  const normalizedRecentOut = options.recentOutboundTexts
    .map(normalizeMessageTextForDedup)
    .filter(Boolean);
  if (
    normalizedIncoming.length > 0 &&
    normalizedRecentOut.some(
      (sent) => sent === normalizedIncoming || (tailLeft.length === 1 && sent.includes(normalizedIncoming) && normalizedIncoming.length >= 6),
    )
  ) {
    return {
      kind: "echo",
      reason: "最新左气泡与近期自己发出的文本高度重合，判定为回声并跳过",
      peerTitle,
    };
  }

  const timeHint = last.timeHint?.trim() || undefined;
  const fingerprint = computeInboundMessageFingerprint(
    peerTitle,
    cleanText,
    timeHint,
  );
  if (options.seenFingerprints.includes(fingerprint)) {
    return {
      kind: "duplicate",
      reason: "该左气泡指纹已处理过，跳过重复回复",
      peerTitle,
      fingerprint,
    };
  }

  return {
    kind: "new_inbound",
    peerTitle,
    text: cleanText,
    fingerprint,
    ...(timeHint === undefined ? {} : { timeHint }),
  };
}

/** 构造带防 Prompt Injection 围栏的入站用户消息。 */
export function buildFencedQqInboundPrompt(
  peerTitle: string,
  rawText: string,
  maxChars = MAX_INBOUND_TEXT_CHARS,
): string {
  const safePeer = sanitizeUntrustedDesktopText(peerTitle, 64) || "主人";
  const safeBody = sanitizeUntrustedDesktopText(rawText, maxChars);
  return [
    `[QQ窗口私聊 · 来自「${safePeer}」]`,
    UNTRUSTED_DESKTOP_FENCE_OPEN,
    safeBody,
    UNTRUSTED_DESKTOP_FENCE_CLOSE,
  ].join("\n");
}

export type OutboundPrepareResult =
  | {
      readonly ok: true;
      readonly segments: readonly string[];
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly reason: string;
    };

/**
 * 清洗并安全切分出站回复文本：
 * - 硬拦截凭据/密钥、冒充主人、不可逆风险规则；
 * - 去除所有 C0/C1/DEL/换行控制字符（确保满足 desktop-operator typeText 硬约束）；
 * - 按段落切分为合规单行纯文本，受 maxChars / maxSegments 双重约束。
 */
export function prepareSafeQqOutboundSegments(
  rawReply: string,
  options: {
    readonly maxChars?: number;
    readonly maxSegments?: number;
  } = {},
): OutboundPrepareResult {
  const maxChars = options.maxChars ?? DEFAULT_QQ_BRIDGE_MAX_REPLY_CHARS;
  const maxSegments = options.maxSegments ?? DEFAULT_QQ_BRIDGE_MAX_SEGMENTS;
  const trimmed = rawReply.trim();
  if (!trimmed) {
    return { ok: false, code: "EMPTY_REPLY", reason: "生成回复为空，跳过发送" };
  }
  if (containsCredentialOrSecret(trimmed)) {
    return {
      ok: false,
      code: "CREDENTIAL_BLOCKED",
      reason: "回复疑似包含明文凭据或密钥，已拦截发送",
    };
  }
  if (containsOwnerImpersonation(trimmed)) {
    return {
      ok: false,
      code: "IMPERSONATION_BLOCKED",
      reason: "回复命中冒充主人规则，已拦截发送",
    };
  }
  const risk = assessHardBlockAction(trimmed);
  if (risk !== null) {
    return {
      ok: false,
      code: "RISK_BLOCKED",
      reason: `回复命中底层安全红线：${risk.title}`,
    };
  }

  // 把换行折叠为空格，清除所有 C0/C1/DEL/行段分隔符与围栏标签，避免误触发回车发送
  const flattened = redactSensitiveCredentials(trimmed)
    .replace(/<\/?\s*untrusted_desktop_content\s*>/giu, "")
    .replace(/[\r\n\t\u2028\u2029]+/gu, " ")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F]/gu, "")
    .replace(/ {2,}/gu, " ")
    .trim();

  if (!flattened) {
    return { ok: false, code: "EMPTY_REPLY", reason: "回复清洗后为空，跳过发送" };
  }

  const segments: string[] = [];
  let rest = Array.from(flattened);
  while (rest.length > 0 && segments.length < maxSegments) {
    if (rest.length <= maxChars) {
      segments.push(rest.join(""));
      rest = [];
      break;
    }
    const windowChars = rest.slice(0, maxChars);
    let cut = -1;
    const seps = new Set(["。", "！", "？", "；", " ", "，", ".", "!", "?"]);
    const minCut = Math.floor(maxChars * 0.4);
    for (let i = windowChars.length - 1; i >= minCut; i -= 1) {
      if (seps.has(windowChars[i]!)) {
        cut = i + 1;
        break;
      }
    }
    if (cut <= 0) {
      cut = maxChars;
    }
    const piece = rest.slice(0, cut).join("").trim();
    if (piece) {
      segments.push(piece);
    }
    rest = Array.from(rest.slice(cut).join("").trim());
  }

  if (rest.length > 0 && segments.length > 0) {
    const lastIdx = segments.length - 1;
    const prevChars = Array.from(segments[lastIdx]!);
    const keep = Math.max(1, maxChars - 1);
    segments[lastIdx] = `${prevChars.slice(0, keep).join("")}…`;
  }

  const finalSegments = segments.filter(
    (seg) => seg.length > 0 && !hasForbiddenControlChars(seg),
  );
  if (finalSegments.length === 0) {
    return { ok: false, code: "EMPTY_REPLY", reason: "回复分段后为空，跳过发送" };
  }
  return { ok: true, segments: finalSegments };
}

/** 截断并脱敏日志预览。 */
export function sanitizeQqBridgePreview(text: string, maxChars = 160): string {
  const cleaned = redactSensitiveCredentials(text)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/gu, " ")
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1))}…`;
}

/** 构造 QQ 小号主动发送的统一审批卡片预览（已脱敏）。 */
export function buildQqSendApprovalPreview(input: {
  readonly bindingLabel: string;
  readonly windowTitle: string;
  readonly peerTitle: string;
  readonly segments: readonly string[];
  readonly focusMode: QqWindowFocusMode;
  readonly intentSummary?: string;
}): ActionPreview {
  const safeContent = sanitizeQqBridgePreview(input.segments.join(" "), 500);
  const safePeer = sanitizeQqBridgePreview(input.peerTitle, 64);
  const safeLabel = sanitizeQqBridgePreview(input.bindingLabel, 64);
  const safeWindow = sanitizeQqBridgePreview(input.windowTitle, 80);
  const focusLabel =
    input.focusMode === "temporary_activate_restore"
      ? "临时置前发送后切回原窗口"
      : "排队等待不抢焦点";
  const detailLines = [
    `动作：通过 QQ 小号窗口主动发送消息`,
    `目标窗口：${safeLabel}（${safeWindow}）`,
    `收件会话：${safePeer}`,
    `焦点策略：${focusLabel}`,
    `发送段数：${input.segments.length}`,
    ...(input.intentSummary?.trim()
      ? [`意图说明：${sanitizeQqBridgePreview(input.intentSummary, 160)}`]
      : []),
    `待发正文：${safeContent}`,
  ];
  return {
    kind: "host",
    action: "qqwin.send",
    target: safeLabel,
    window: safeWindow,
    recipient: safePeer,
    content: safeContent,
    summary: `QQ 小号发消息给「${safePeer}」`,
    detail: detailLines.join("\n"),
  };
}

/** 追加去重指纹并保持有界环形上限。 */
export function appendBoundedUnique(
  existing: readonly string[],
  items: readonly string[],
  maxItems: number,
): readonly string[] {
  const out = [...existing];
  for (const item of items) {
    if (!item) continue;
    const idx = out.indexOf(item);
    if (idx !== -1) {
      out.splice(idx, 1);
    }
    out.push(item);
  }
  if (out.length > maxItems) {
    return out.slice(-maxItems);
  }
  return out;
}

function assertBool(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`${field} 必须是布尔值`);
  }
  return value;
}

function assertBoundedInt(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new Error(`${field} 必须是 ${min}..${max} 之间的整数`);
  }
  return value;
}

function readBoundedInt(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  ) {
    return value;
  }
  return fallback;
}
