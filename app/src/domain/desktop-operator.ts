/**
 * 受控桌面 GUI 操作宿主侧领域模型（Module 4B）。
 *
 * 定位与硬边界：
 * - 与只读桌面感知 `desktop-observer` 物理与权限解耦；
 * - 默认全局关闭（enabled=false）、默认零写授权、默认 require_foreground（allowActivate=false）；
 * - 强制 T0–T4 风险分级：T2/T3 及命中 require_approval 的动作走 ApprovalService（T3 永不可豁免），
 *   系统底层死线、危险热键、冒充主人与明文凭据永久 T4 硬阻断；
 * - 严格保持纯领域层，零 I/O、零 SDK/工具源码依赖。
 */
import type { ActionPreview } from "./action-preview.js";
import { assessBlockedAction, type BlockedActionDecision } from "./risk-policy.js";
import {
  containsCredentialOrSecret,
  redactSensitiveCredentials,
} from "./sensitive-text.js";

/** 受控 GUI 操作持久化 schema 版本。 */
export const DESKTOP_OPERATOR_SCHEMA_VERSION = 1 as const;

/** 宿主设置默认与边界常量。 */
export const DEFAULT_GUI_MAX_ACTIONS_PER_MINUTE = 12;
export const MIN_GUI_MAX_ACTIONS_PER_MINUTE = 1;
export const MAX_GUI_MAX_ACTIONS_PER_MINUTE = 60;

export const DEFAULT_GUI_MAX_CONSECUTIVE_FAILURES = 3;
export const MIN_GUI_MAX_CONSECUTIVE_FAILURES = 1;
export const MAX_GUI_MAX_CONSECUTIVE_FAILURES = 10;

export const DEFAULT_GUI_MAX_TEXT_LENGTH = 500;
export const MIN_GUI_MAX_TEXT_LENGTH = 1;
export const MAX_GUI_MAX_TEXT_LENGTH = 2_000;

export const DEFAULT_GUI_APPROVAL_TIMEOUT_MS = 120_000;
export const MIN_GUI_APPROVAL_TIMEOUT_MS = 5_000;
export const MAX_GUI_APPROVAL_TIMEOUT_MS = 300_000;

/** 强绑定窗口目标三元组（防多实例 PID/HWND 复用串号）。 */
export interface GuiWindowTarget {
  readonly hwnd: string;
  readonly pid: number;
  readonly processStartTime: string;
}

/** 坐标空间：默认 client（客户区）。 */
export type GuiCoordinateSpace = "client" | "window";

/** 焦点策略：默认严格要求目标已在前台。 */
export type GuiFocusPolicy = "require_foreground" | "allow_activate";

/** 鼠标按键（首期仅支持左键与右键）。 */
export type GuiMouseButton = "left" | "right";

/** 允许的点击次数。 */
export type GuiClickCount = 1 | 2;

/** 点坐标输入（显式区分归一化与像素单位）。 */
export type GuiPoint =
  | {
      readonly unit: "normalized";
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly unit: "pixels";
      readonly x: number;
      readonly y: number;
    };

/** 允许操作区域矩形（显式区分归一化与像素单位）。 */
export type GuiRegionRect =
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

/** 与 tools/desktop-operator 严格一致的 12 个允许按键白名单。 */
export const GUI_ALLOWED_KEYS = [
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
  "enter",
  "ctrl+enter",
] as const;

export type GuiAllowedKeyName = (typeof GUI_ALLOWED_KEYS)[number];

/** T3 提交键子集（必须使用 submit_key 并强制审批，永不可豁免）。 */
export const GUI_SUBMIT_KEYS = ["enter", "ctrl+enter"] as const;

export type GuiSubmitKeyName = (typeof GUI_SUBMIT_KEYS)[number];

/** 允许登记的动作类型。 */
export const GUI_ACTION_KINDS = [
  "click",
  "scroll",
  "type_text",
  "hotkey",
  "submit_key",
  "submit_click",
] as const;

export type GuiActionKind = (typeof GUI_ACTION_KINDS)[number];

/** 风险分级：T0 只读预检，T1 区域点击/滚动，T2 输入/编辑键，T3 提交动作，T4 永久阻断。 */
export type GuiRiskTier = "T0" | "T1" | "T2" | "T3" | "T4";

/** 受控 GUI 动作联合类型。 */
export type GuiAction =
  | {
      readonly kind: "click";
      readonly point: GuiPoint;
      readonly button?: GuiMouseButton;
      readonly clickCount?: GuiClickCount;
      readonly coordinateSpace?: GuiCoordinateSpace;
      readonly intentSummary?: string;
    }
  | {
      readonly kind: "scroll";
      readonly point: GuiPoint;
      readonly deltaY: number;
      readonly deltaX?: number;
      readonly coordinateSpace?: GuiCoordinateSpace;
      readonly intentSummary?: string;
    }
  | {
      readonly kind: "type_text";
      readonly text: string;
      readonly intentSummary?: string;
    }
  | {
      readonly kind: "hotkey";
      readonly key: string;
      readonly intentSummary?: string;
    }
  | {
      readonly kind: "submit_key";
      readonly key: string;
      readonly intentSummary?: string;
    }
  | {
      readonly kind: "submit_click";
      readonly point: GuiPoint;
      readonly button?: GuiMouseButton;
      readonly clickCount?: GuiClickCount;
      readonly coordinateSpace?: GuiCoordinateSpace;
      readonly intentSummary?: string;
    };

/** 写授权健康状态。 */
export type GuiGrantHealth =
  | "active"
  | "binding_mismatch"
  | "circuit_open"
  | "window_not_found"
  | "minimized"
  | "hidden"
  | "cloaked";

/** 已显式确认并持久化的窗口写授权记录。 */
export interface GuiWriteGrant {
  readonly id: string;
  readonly label: string;
  readonly target: GuiWindowTarget;
  readonly allowedActions: readonly GuiActionKind[];
  readonly allowedRegions: readonly GuiRegionRect[];
  readonly coordinateSpace: GuiCoordinateSpace;
  /** 是否允许置前激活（默认 false；开启需 confirm=true，且绝不还原最小化窗口）。 */
  readonly allowActivate: boolean;
  /** 可选关联的只读 desktop-observer 绑定 ID（仅用于回执关联展示，不共享写权限）。 */
  readonly observerBindingId?: string;
  readonly enabled: boolean;
  readonly health: GuiGrantHealth;
  readonly consecutiveFailures: number;
  readonly lastFailureReason?: string;
  readonly windowTitleSnapshot: string;
  readonly processNameSnapshot: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastExecutedAt?: string;
}

/** 宿主级受控 GUI 操作设置（默认全局关闭）。 */
export interface DesktopOperatorSettings {
  readonly schemaVersion: typeof DESKTOP_OPERATOR_SCHEMA_VERSION;
  readonly enabled: boolean;
  /** 是否允许主人日常对话中提出 T1/T2 审批提案（默认关闭；与 enabled 双门禁串联）。 */
  readonly allowChatProposals: boolean;
  readonly maxActionsPerMinute: number;
  readonly maxConsecutiveFailures: number;
  readonly maxTextLength: number;
  readonly captureFrameFingerprints: boolean;
  readonly approvalTimeoutMs: number;
  readonly updatedAt: string;
}

/** 更新设置的局部补丁。 */
export interface UpdateDesktopOperatorSettingsInput {
  readonly enabled?: boolean;
  readonly allowChatProposals?: boolean;
  readonly maxActionsPerMinute?: number;
  readonly maxConsecutiveFailures?: number;
  readonly maxTextLength?: number;
  readonly captureFrameFingerprints?: boolean;
  readonly approvalTimeoutMs?: number;
}

/** 可选操作前后帧指纹快照（不含原图，避免敏感画面长期留存）。 */
export interface GuiFrameFingerprintSnapshot {
  readonly sha256: string;
  readonly dHash: string;
  readonly capturedAt: string;
}

/** 单次动作不可变回执状态。 */
export type GuiActionReceiptStatus =
  | "completed"
  | "blocked_paused"
  | "blocked_disabled"
  | "blocked_grant_disabled"
  | "blocked_action_not_allowed"
  | "blocked_confirm_required"
  | "blocked_t4"
  | "blocked_credential"
  | "blocked_rate_limited"
  | "approval_rejected"
  | "approval_expired"
  | "blocked_reverify_failed"
  | "binding_mismatch"
  | "failed";

/** 单次动作不可变回执记录。 */
export interface GuiActionReceipt {
  readonly schemaVersion: typeof DESKTOP_OPERATOR_SCHEMA_VERSION;
  readonly id: string;
  readonly grantId: string;
  readonly grantLabel: string;
  readonly target: GuiWindowTarget;
  readonly actionKind: GuiActionKind;
  readonly tier: GuiRiskTier;
  readonly status: GuiActionReceiptStatus;
  readonly summary: string;
  readonly focusPolicy: GuiFocusPolicy;
  readonly approvalId?: string;
  readonly approvalStatus?: "approved" | "rejected" | "expired";
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly beforeFrameFingerprint?: GuiFrameFingerprintSnapshot;
  readonly afterFrameFingerprint?: GuiFrameFingerprintSnapshot;
  readonly frameChanged?: boolean;
  readonly durationMs: number;
  readonly executedAt: string;
}

/** 审计事件类型。 */
export type GuiAuditKind =
  | "settings.updated"
  | "grant.added"
  | "grant.updated"
  | "grant.removed"
  | "grant.mismatch_disarmed"
  | "grant.circuit_opened"
  | "preflight.checked"
  | "action.completed"
  | "action.blocked"
  | "action.failed"
  | "action.approval_denied"
  | "chat_proposal.queued"
  | "chat_proposal.blocked";

/** 不可变审计记录。 */
export interface GuiAuditRecord {
  readonly schemaVersion: typeof DESKTOP_OPERATOR_SCHEMA_VERSION;
  readonly id: string;
  readonly kind: GuiAuditKind;
  readonly summary: string;
  readonly grantId?: string;
  readonly receiptId?: string;
  readonly createdAt: string;
}

/** 动作分类结果。 */
export type GuiActionClassification =
  | {
      readonly outcome: "allow";
      readonly tier: "T1" | "T2" | "T3";
      readonly requiresConfirm: boolean;
      readonly requiresApproval: boolean;
      readonly normalizedKey?: GuiAllowedKeyName;
      /** 命中两级风控中 require_approval 规则时携带，用于审批卡片提示与审计。 */
      readonly riskDecision?: BlockedActionDecision;
    }
  | {
      readonly outcome: "block";
      readonly tier: "T4";
      readonly status: "blocked_t4" | "blocked_credential";
      readonly reason: string;
      readonly matched?: string;
      readonly riskDecision?: BlockedActionDecision;
    };

const GUI_ALLOWED_KEY_SET: ReadonlySet<string> = new Set(GUI_ALLOWED_KEYS);
const GUI_SUBMIT_KEY_SET: ReadonlySet<string> = new Set(GUI_SUBMIT_KEYS);
const GUI_ACTION_KIND_SET: ReadonlySet<string> = new Set(GUI_ACTION_KINDS);

/** 明确危险或越权热键集合（T4 永久硬阻断）。 */
const DANGEROUS_HOTKEY_SET: ReadonlySet<string> = new Set([
  "alt+f4",
  "ctrl+alt+del",
  "ctrl+alt+delete",
  "shift+delete",
  "shift+del",
  "alt+tab",
  "ctrl+shift+esc",
  "ctrl+shift+escape",
  "ctrl+w",
  "ctrl+q",
  "ctrl+v",
  "ctrl+c",
  "ctrl+x",
  "f4",
]);

/** 冒充主人或代表主人对外表达的规则。 */
const OWNER_IMPERSONATION_PATTERN =
  /(?:以我(?:的)?名义|代表我|冒充我|冒充主人|假装我是(?:主人|你)|替主人(?:发|回复|私聊|表态))/iu;

/** C0 / DEL / C1（含 U+0085）与 Unicode 行/段分隔符（与模块 4A 双端一致）。 */
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/u;

/** 归一化热键字符串（去空白并转为小写）。 */
export function normalizeGuiKeyName(key: string): string {
  return key.trim().toLowerCase().replace(/\s+/gu, "");
}

/** 判断热键是否在 12 键严格白名单内。 */
export function isGuiAllowedKey(key: string): key is GuiAllowedKeyName {
  return GUI_ALLOWED_KEY_SET.has(normalizeGuiKeyName(key));
}

/** 判断热键是否为 T3 提交键（enter / ctrl+enter）。 */
export function isGuiSubmitKey(key: string): key is GuiSubmitKeyName {
  return GUI_SUBMIT_KEY_SET.has(normalizeGuiKeyName(key));
}

/** 判断热键是否属于明确危险热键（T4 硬阻断）。 */
export function isGuiDangerousHotkey(key: string): boolean {
  const normalized = normalizeGuiKeyName(key);
  if (!normalized) return false;
  if (DANGEROUS_HOTKEY_SET.has(normalized)) return true;
  if (
    normalized === "win" ||
    normalized.startsWith("win+") ||
    normalized.includes("+win+") ||
    normalized.endsWith("+win") ||
    normalized.startsWith("meta+") ||
    normalized.startsWith("super+") ||
    normalized.startsWith("cmd+")
  ) {
    return true;
  }
  return false;
}

/** 判断字符串是否包含禁用的换行或控制字符（含 C1/U+0085/U+2028/U+2029）。 */
export function hasForbiddenControlChars(text: string): boolean {
  return FORBIDDEN_CONTROL_CHAR_PATTERN.test(text);
}

/** 判断文本是否包含冒充主人或代表主人对外表达的语义。 */
export function containsOwnerImpersonation(text: string): boolean {
  if (!text || !text.trim()) return false;
  return OWNER_IMPERSONATION_PATTERN.test(text);
}

/** 创建默认安全的受控 GUI 设置（默认全局关闭）。 */
export function createDefaultDesktopOperatorSettings(
  nowIso: string,
): DesktopOperatorSettings {
  return {
    schemaVersion: DESKTOP_OPERATOR_SCHEMA_VERSION,
    enabled: false,
    allowChatProposals: false,
    maxActionsPerMinute: DEFAULT_GUI_MAX_ACTIONS_PER_MINUTE,
    maxConsecutiveFailures: DEFAULT_GUI_MAX_CONSECUTIVE_FAILURES,
    maxTextLength: DEFAULT_GUI_MAX_TEXT_LENGTH,
    captureFrameFingerprints: true,
    approvalTimeoutMs: DEFAULT_GUI_APPROVAL_TIMEOUT_MS,
    updatedAt: nowIso,
  };
}

/** 向后兼容规范化已持久化的设置。 */
export function normalizeDesktopOperatorSettings(
  raw: Partial<DesktopOperatorSettings> & {
    readonly schemaVersion: typeof DESKTOP_OPERATOR_SCHEMA_VERSION;
    readonly enabled: boolean;
  },
  nowIso: string,
): DesktopOperatorSettings {
  const defaults = createDefaultDesktopOperatorSettings(raw.updatedAt ?? nowIso);
  return {
    schemaVersion: DESKTOP_OPERATOR_SCHEMA_VERSION,
    enabled: raw.enabled,
    allowChatProposals:
      typeof raw.allowChatProposals === "boolean"
        ? raw.allowChatProposals
        : defaults.allowChatProposals,
    maxActionsPerMinute:
      typeof raw.maxActionsPerMinute === "number" &&
      Number.isInteger(raw.maxActionsPerMinute) &&
      raw.maxActionsPerMinute >= MIN_GUI_MAX_ACTIONS_PER_MINUTE &&
      raw.maxActionsPerMinute <= MAX_GUI_MAX_ACTIONS_PER_MINUTE
        ? raw.maxActionsPerMinute
        : defaults.maxActionsPerMinute,
    maxConsecutiveFailures:
      typeof raw.maxConsecutiveFailures === "number" &&
      Number.isInteger(raw.maxConsecutiveFailures) &&
      raw.maxConsecutiveFailures >= MIN_GUI_MAX_CONSECUTIVE_FAILURES &&
      raw.maxConsecutiveFailures <= MAX_GUI_MAX_CONSECUTIVE_FAILURES
        ? raw.maxConsecutiveFailures
        : defaults.maxConsecutiveFailures,
    maxTextLength:
      typeof raw.maxTextLength === "number" &&
      Number.isInteger(raw.maxTextLength) &&
      raw.maxTextLength >= MIN_GUI_MAX_TEXT_LENGTH &&
      raw.maxTextLength <= MAX_GUI_MAX_TEXT_LENGTH
        ? raw.maxTextLength
        : defaults.maxTextLength,
    captureFrameFingerprints:
      typeof raw.captureFrameFingerprints === "boolean"
        ? raw.captureFrameFingerprints
        : defaults.captureFrameFingerprints,
    approvalTimeoutMs:
      typeof raw.approvalTimeoutMs === "number" &&
      Number.isInteger(raw.approvalTimeoutMs) &&
      raw.approvalTimeoutMs >= MIN_GUI_APPROVAL_TIMEOUT_MS &&
      raw.approvalTimeoutMs <= MAX_GUI_APPROVAL_TIMEOUT_MS
        ? raw.approvalTimeoutMs
        : defaults.approvalTimeoutMs,
    updatedAt:
      typeof raw.updatedAt === "string" && raw.updatedAt.trim().length > 0
        ? raw.updatedAt
        : nowIso,
  };
}

/** 校验并合并受控 GUI 设置补丁。 */
export function mergeDesktopOperatorSettings(
  current: DesktopOperatorSettings,
  patch: UpdateDesktopOperatorSettingsInput,
  nowIso: string,
): DesktopOperatorSettings {
  const enabled =
    patch.enabled === undefined
      ? current.enabled
      : assertBoolean(patch.enabled, "enabled");
  const allowChatProposals =
    patch.allowChatProposals === undefined
      ? current.allowChatProposals
      : assertBoolean(patch.allowChatProposals, "allowChatProposals");
  const captureFrameFingerprints =
    patch.captureFrameFingerprints === undefined
      ? current.captureFrameFingerprints
      : assertBoolean(
          patch.captureFrameFingerprints,
          "captureFrameFingerprints",
        );

  const maxActionsPerMinute =
    patch.maxActionsPerMinute === undefined
      ? current.maxActionsPerMinute
      : assertBoundedInteger(
          patch.maxActionsPerMinute,
          "maxActionsPerMinute",
          MIN_GUI_MAX_ACTIONS_PER_MINUTE,
          MAX_GUI_MAX_ACTIONS_PER_MINUTE,
        );
  const maxConsecutiveFailures =
    patch.maxConsecutiveFailures === undefined
      ? current.maxConsecutiveFailures
      : assertBoundedInteger(
          patch.maxConsecutiveFailures,
          "maxConsecutiveFailures",
          MIN_GUI_MAX_CONSECUTIVE_FAILURES,
          MAX_GUI_MAX_CONSECUTIVE_FAILURES,
        );
  const maxTextLength =
    patch.maxTextLength === undefined
      ? current.maxTextLength
      : assertBoundedInteger(
          patch.maxTextLength,
          "maxTextLength",
          MIN_GUI_MAX_TEXT_LENGTH,
          MAX_GUI_MAX_TEXT_LENGTH,
        );
  const approvalTimeoutMs =
    patch.approvalTimeoutMs === undefined
      ? current.approvalTimeoutMs
      : assertBoundedInteger(
          patch.approvalTimeoutMs,
          "approvalTimeoutMs",
          MIN_GUI_APPROVAL_TIMEOUT_MS,
          MAX_GUI_APPROVAL_TIMEOUT_MS,
        );

  return {
    schemaVersion: DESKTOP_OPERATOR_SCHEMA_VERSION,
    enabled,
    allowChatProposals,
    maxActionsPerMinute,
    maxConsecutiveFailures,
    maxTextLength,
    captureFrameFingerprints,
    approvalTimeoutMs,
    updatedAt: nowIso,
  };
}

/** 校验强绑定窗口三元组。 */
export function validateGuiWindowTarget(
  target: GuiWindowTarget,
): GuiWindowTarget {
  const hwnd = target.hwnd?.trim() ?? "";
  if (!hwnd || !/^(?:0x[0-9a-f]+|[1-9]\d*)$/iu.test(hwnd)) {
    throw new Error(`窗口句柄 hwnd 格式无效：${target.hwnd}`);
  }
  if (/^0x0+$/iu.test(hwnd)) {
    throw new Error(`窗口句柄 hwnd 必须大于 0：${target.hwnd}`);
  }
  if (!Number.isInteger(target.pid) || target.pid <= 0) {
    throw new Error(`窗口进程 pid 必须是正整数：${target.pid}`);
  }
  const processStartTime = target.processStartTime?.trim() ?? "";
  if (!/^[1-9]\d*$/u.test(processStartTime)) {
    throw new Error(
      `进程启动时间戳 processStartTime 必须是正整数 FILETIME 字符串：${target.processStartTime}`,
    );
  }
  return { hwnd, pid: target.pid, processStartTime };
}

/** 校验点坐标。 */
export function validateGuiPoint(point: GuiPoint): GuiPoint {
  if (point.unit === "normalized") {
    if (
      !Number.isFinite(point.x) ||
      !Number.isFinite(point.y) ||
      point.x < 0 ||
      point.x > 1 ||
      point.y < 0 ||
      point.y > 1
    ) {
      throw new Error("归一化点坐标 x/y 必须在 [0, 1] 范围内");
    }
    return { unit: "normalized", x: point.x, y: point.y };
  }
  if (point.unit === "pixels") {
    if (
      !Number.isInteger(point.x) ||
      !Number.isInteger(point.y) ||
      point.x < 0 ||
      point.y < 0
    ) {
      throw new Error("像素点坐标 x/y 必须是非负整数");
    }
    return { unit: "pixels", x: point.x, y: point.y };
  }
  throw new Error("点坐标 unit 必须是 normalized 或 pixels");
}

/** 校验单个允许操作区域矩形。 */
export function validateGuiRegionRect(rect: GuiRegionRect): GuiRegionRect {
  if (rect.unit === "normalized") {
    if (
      !Number.isFinite(rect.x) ||
      !Number.isFinite(rect.y) ||
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height) ||
      rect.x < 0 ||
      rect.y < 0 ||
      rect.width <= 0 ||
      rect.height <= 0 ||
      rect.x + rect.width > 1 + 1e-9 ||
      rect.y + rect.height > 1 + 1e-9
    ) {
      throw new Error("归一化允许区域必须满足 0<=x,y、w,h>0、x+w<=1、y+h<=1");
    }
    return {
      unit: "normalized",
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    };
  }
  if (rect.unit === "pixels") {
    if (
      !Number.isInteger(rect.x) ||
      !Number.isInteger(rect.y) ||
      !Number.isInteger(rect.width) ||
      !Number.isInteger(rect.height) ||
      rect.x < 0 ||
      rect.y < 0 ||
      rect.width <= 0 ||
      rect.height <= 0
    ) {
      throw new Error("像素允许区域必须为非负整数坐标与正整数宽高");
    }
    return {
      unit: "pixels",
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    };
  }
  throw new Error("允许区域 unit 必须是 normalized 或 pixels");
}

/** 校验非空允许区域数组。 */
export function validateGuiAllowedRegions(
  regions: readonly GuiRegionRect[],
): readonly GuiRegionRect[] {
  if (!Array.isArray(regions) || regions.length === 0) {
    throw new Error("写授权必须包含至少一个允许操作区域（allowedRegions 不能为空）");
  }
  return regions.map(validateGuiRegionRect);
}

/** 校验并去重允许的动作集合。 */
export function validateGuiAllowedActions(
  actions: readonly GuiActionKind[],
): readonly GuiActionKind[] {
  if (!Array.isArray(actions) || actions.length === 0) {
    throw new Error("写授权必须包含至少一个允许动作（allowedActions 不能为空）");
  }
  const seen = new Set<GuiActionKind>();
  const out: GuiActionKind[] = [];
  for (const action of actions) {
    if (!GUI_ACTION_KIND_SET.has(action)) {
      throw new Error(`不支持的 GUI 动作类型：${String(action)}`);
    }
    if (!seen.has(action)) {
      seen.add(action);
      out.push(action);
    }
  }
  return out;
}

/** 脱敏并截断文本，防止明文凭据进入预览、回执或审计。 */
export function sanitizeGuiAuditText(text: string, maxChars = 240): string {
  const redacted = redactSensitiveCredentials(text).replace(
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/gu,
    " ",
  );
  const trimmed = redacted.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(1, maxChars - 1))}…`;
}

/**
 * 校验并按 T1–T4 对单次受控 GUI 动作进行风险分级。
 *
 * - 结构/参数非法直接抛错；
 * - 命中明文凭据 -> `blocked_credential`（T4）；
 * - 命中危险热键、不可逆风险策略或冒充主人 -> `blocked_t4`（T4）；
 * - `hotkey` 传入提交键或 `submit_key` 传入非提交键直接抛错（防绕过 T3 审批）。
 */
export function classifyGuiAction(
  action: GuiAction,
  options: { readonly maxTextLength?: number } = {},
): GuiActionClassification {
  const maxTextLength = options.maxTextLength ?? DEFAULT_GUI_MAX_TEXT_LENGTH;
  const intentSummary = action.intentSummary?.trim() ?? "";

  const inspectIntent = (): {
    readonly block?: Extract<GuiActionClassification, { outcome: "block" }>;
    readonly approvalRisk?: BlockedActionDecision;
  } => {
    if (!intentSummary) return {};
    if (containsCredentialOrSecret(intentSummary)) {
      return {
        block: {
          outcome: "block",
          tier: "T4",
          status: "blocked_credential",
          reason: "动作意图说明疑似包含明文凭据或密钥，已永久拦截。",
        },
      };
    }
    if (containsOwnerImpersonation(intentSummary)) {
      return {
        block: {
          outcome: "block",
          tier: "T4",
          status: "blocked_t4",
          reason: "命中冒充主人或代表主人对外表态规则，已永久阻断。",
        },
      };
    }
    const risk = assessBlockedAction(intentSummary);
    if (risk !== null) {
      if (risk.action === "hard_block") {
        return {
          block: {
            outcome: "block",
            tier: "T4",
            status: "blocked_t4",
            reason: `命中底层安全红线：${risk.title}`,
            matched: sanitizeGuiAuditText(risk.matched, 80),
            riskDecision: risk,
          },
        };
      }
      return { approvalRisk: risk };
    }
    return {};
  };

  const applyIntentDecision = (
    base: Extract<GuiActionClassification, { outcome: "allow" }>,
    extraRisk?: BlockedActionDecision,
  ): GuiActionClassification => {
    const inspected = inspectIntent();
    if (inspected.block !== undefined) {
      return inspected.block;
    }
    const mergedRisk = extraRisk ?? inspected.approvalRisk;
    if (mergedRisk !== undefined) {
      return {
        ...base,
        requiresConfirm: false,
        requiresApproval: true,
        riskDecision: mergedRisk,
      };
    }
    return base;
  };

  switch (action.kind) {
    case "click": {
      validateGuiPoint(action.point);
      if (
        action.button !== undefined &&
        action.button !== "left" &&
        action.button !== "right"
      ) {
        throw new Error(`click button 仅支持 left 或 right：${String(action.button)}`);
      }
      if (
        action.clickCount !== undefined &&
        action.clickCount !== 1 &&
        action.clickCount !== 2
      ) {
        throw new Error(`click clickCount 仅支持 1 或 2：${String(action.clickCount)}`);
      }
      return applyIntentDecision({
        outcome: "allow",
        tier: "T1",
        requiresConfirm: true,
        requiresApproval: false,
      });
    }

    case "scroll": {
      validateGuiPoint(action.point);
      const deltaX = action.deltaX ?? 0;
      if (!Number.isInteger(action.deltaY) || !Number.isInteger(deltaX)) {
        throw new Error("scroll deltaY/deltaX 必须是整数");
      }
      if (action.deltaY === 0 && deltaX === 0) {
        throw new Error("scroll deltaY 与 deltaX 不能同时为 0");
      }
      return applyIntentDecision({
        outcome: "allow",
        tier: "T1",
        requiresConfirm: true,
        requiresApproval: false,
      });
    }

    case "type_text": {
      if (typeof action.text !== "string" || action.text.length === 0) {
        throw new Error("type_text 的 text 不能为空");
      }
      if (hasForbiddenControlChars(action.text)) {
        throw new Error(
          "type_text 硬拒绝换行与控制字符（含 C0/C1/U+0085/U+2028/U+2029）",
        );
      }
      const charCount = Array.from(action.text).length;
      if (charCount > maxTextLength) {
        throw new Error(
          `type_text 文本长度 ${charCount} 超过上限 ${maxTextLength}`,
        );
      }
      if (containsCredentialOrSecret(action.text)) {
        return {
          outcome: "block",
          tier: "T4",
          status: "blocked_credential",
          reason: "待输入文本疑似包含明文凭据、口令或密钥，已拦截且不会写入窗口或审批日志。",
        };
      }
      if (containsOwnerImpersonation(action.text)) {
        return {
          outcome: "block",
          tier: "T4",
          status: "blocked_t4",
          reason: "待输入文本命中冒充主人或代表主人对外表态规则，已永久阻断。",
        };
      }
      const textRisk = assessBlockedAction(action.text);
      if (textRisk !== null && textRisk.action === "hard_block") {
        return {
          outcome: "block",
          tier: "T4",
          status: "blocked_t4",
          reason: `待输入文本命中底层安全红线：${textRisk.title}`,
          matched: sanitizeGuiAuditText(textRisk.matched, 80),
          riskDecision: textRisk,
        };
      }
      return applyIntentDecision(
        {
          outcome: "allow",
          tier: "T2",
          requiresConfirm: false,
          requiresApproval: true,
        },
        textRisk ?? undefined,
      );
    }

    case "hotkey": {
      const normalizedKey = normalizeGuiKeyName(action.key);
      if (!normalizedKey) {
        throw new Error("hotkey 的 key 不能为空");
      }
      if (isGuiDangerousHotkey(normalizedKey) || !isGuiAllowedKey(normalizedKey)) {
        return {
          outcome: "block",
          tier: "T4",
          status: "blocked_t4",
          reason: `按键「${sanitizeGuiAuditText(normalizedKey, 40)}」不在允许白名单内或属于危险热键，已永久阻断。`,
        };
      }
      if (isGuiSubmitKey(normalizedKey)) {
        throw new Error(
          `提交键「${normalizedKey}」禁止通过 T2 hotkey 调用，必须使用 T3 submit_key 并经强制审批`,
        );
      }
      return applyIntentDecision({
        outcome: "allow",
        tier: "T2",
        requiresConfirm: false,
        requiresApproval: true,
        normalizedKey,
      });
    }

    case "submit_key": {
      const normalizedKey = normalizeGuiKeyName(action.key);
      if (!normalizedKey) {
        throw new Error("submit_key 的 key 不能为空");
      }
      if (isGuiDangerousHotkey(normalizedKey) || !isGuiAllowedKey(normalizedKey)) {
        return {
          outcome: "block",
          tier: "T4",
          status: "blocked_t4",
          reason: `提交键「${sanitizeGuiAuditText(normalizedKey, 40)}」不在允许白名单内或属于危险热键，已永久阻断。`,
        };
      }
      if (!isGuiSubmitKey(normalizedKey)) {
        throw new Error(
          `submit_key 仅允许 enter 或 ctrl+enter，收到：${normalizedKey}`,
        );
      }
      return applyIntentDecision({
        outcome: "allow",
        tier: "T3",
        requiresConfirm: false,
        requiresApproval: true,
        normalizedKey,
      });
    }

    case "submit_click": {
      validateGuiPoint(action.point);
      if (
        action.button !== undefined &&
        action.button !== "left" &&
        action.button !== "right"
      ) {
        throw new Error(`submit_click button 仅支持 left 或 right：${String(action.button)}`);
      }
      if (
        action.clickCount !== undefined &&
        action.clickCount !== 1 &&
        action.clickCount !== 2
      ) {
        throw new Error(`submit_click clickCount 仅支持 1 或 2：${String(action.clickCount)}`);
      }
      return applyIntentDecision({
        outcome: "allow",
        tier: "T3",
        requiresConfirm: false,
        requiresApproval: true,
      });
    }
  }
}

/** 构造已脱敏的 GUI 动作执行前预览（kind: "desktop"）。 */
export function buildGuiActionPreview(
  grant: GuiWriteGrant,
  action: GuiAction,
  tier: GuiRiskTier,
  riskDecision?: BlockedActionDecision,
): ActionPreview {
  const windowLabel = `${grant.label} (${grant.target.hwnd} pid=${grant.target.pid})`;
  const focusPolicy: GuiFocusPolicy = grant.allowActivate
    ? "allow_activate"
    : "require_foreground";
  const safeIntent = action.intentSummary
    ? sanitizeGuiAuditText(action.intentSummary, 200)
    : undefined;

  let content: string;
  let summary: string;
  switch (action.kind) {
    case "click":
    case "submit_click": {
      const pointDesc =
        action.point.unit === "normalized"
          ? `norm(${action.point.x.toFixed(3)}, ${action.point.y.toFixed(3)})`
          : `px(${action.point.x}, ${action.point.y})`;
      content = `${action.button ?? "left"} x${action.clickCount ?? 1} @ ${pointDesc}`;
      summary = `${tier} ${action.kind === "submit_click" ? "提交点击" : "点击"}「${grant.label}」${pointDesc}`;
      break;
    }
    case "scroll": {
      const pointDesc =
        action.point.unit === "normalized"
          ? `norm(${action.point.x.toFixed(3)}, ${action.point.y.toFixed(3)})`
          : `px(${action.point.x}, ${action.point.y})`;
      content = `deltaY=${action.deltaY}, deltaX=${action.deltaX ?? 0} @ ${pointDesc}`;
      summary = `${tier} 滚动「${grant.label}」${content}`;
      break;
    }
    case "type_text": {
      const safeText = sanitizeGuiAuditText(action.text, 200);
      content = safeText;
      summary = `${tier} 在「${grant.label}」输入文本（${Array.from(action.text).length} 字）`;
      break;
    }
    case "hotkey":
    case "submit_key": {
      const keyName = sanitizeGuiAuditText(normalizeGuiKeyName(action.key), 40);
      content = keyName;
      summary = `${tier} 在「${grant.label}」${action.kind === "submit_key" ? "按下提交键" : "按下按键"} ${keyName}`;
      break;
    }
  }

  const detailLines = [
    `风险级别：${tier}`,
    `动作：gui.${action.kind}`,
    `授权窗口：${windowLabel}`,
    `进程：${grant.processNameSnapshot}`,
    `焦点策略：${focusPolicy}`,
    `内容：${content}`,
    ...(safeIntent === undefined ? [] : [`意图：${safeIntent}`]),
    ...(riskDecision === undefined
      ? []
      : [`风险提示：${riskDecision.title} — ${riskDecision.reason}`]),
    ...(tier === "T3" ? ["注意：T3 提交动作永不可豁免审批，且审批通过后会二次复验窗口三元组、前景与遮挡。"] : []),
  ];

  return {
    kind: "desktop",
    action: `gui.${action.kind}`,
    target: grant.processNameSnapshot,
    window: windowLabel,
    content,
    summary,
    detail: detailLines.join("\n"),
  };
}

/** 构造脱敏后的单行回执摘要。 */
export function describeGuiActionBrief(action: GuiAction): string {
  switch (action.kind) {
    case "click":
    case "submit_click":
      return `${action.kind}(${action.point.unit}:${action.point.x},${action.point.y})`;
    case "scroll":
      return `scroll(dy=${action.deltaY},dx=${action.deltaX ?? 0})`;
    case "type_text":
      return `type_text(${Array.from(action.text).length}字)`;
    case "hotkey":
    case "submit_key":
      return `${action.kind}(${sanitizeGuiAuditText(normalizeGuiKeyName(action.key), 40)})`;
  }
}

function assertBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`${field} 必须是布尔值`);
  }
  return value;
}

function assertBoundedInteger(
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
