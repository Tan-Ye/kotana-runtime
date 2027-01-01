/**
 * 日常对话受控 GUI 操作提案领域模型与纯规则（Module 5 / V1.1-M1）。
 *
 * 硬边界（严格纯领域层，零 I/O、零 ports/adapters 依赖）：
 * - 允许 T1（click / scroll）、T2（type_text / hotkey）与 T3（submit_key / submit_click）；
 *   其中 T3 必须使用显式 `submit_key` / `submit_click` 且许可白名单已开启，禁止通过 `hotkey` 伪装；
 * - 单轮最多 1 条提案，且全部来自日常对话的提案（含 T1/T2/T3）都必须经过 ApprovalService 审批；
 * - 底层死线（系统文件/系统核心配置、明文凭据）与 Prompt Injection 严格拦截；
 * - 不允许新建/修改许可、开启 allowActivate 或指定未登记的 hwnd/pid。
 */
import {
  GUI_ALLOWED_KEYS,
  GUI_SUBMIT_KEYS,
  containsOwnerImpersonation,
  isGuiSubmitKey,
  normalizeGuiKeyName,
  sanitizeGuiAuditText,
  validateGuiPoint,
  type GuiAction,
  type GuiFocusPolicy,
  type GuiPoint,
  type GuiRegionRect,
  type GuiWriteGrant,
} from "./desktop-operator.js";
import { assessHardBlockAction } from "./risk-policy.js";
import { containsCredentialOrSecret } from "./sensitive-text.js";

/** 原生工具调用名（与 DeepSeek / OpenAI 兼容函数工具一致）。 */
export const CHAT_GUI_PROPOSAL_TOOL_NAME = "propose_gui_action" as const;

/** 日常对话允许提案的动作类型（T1 + T2 + 强制审批 T3）。 */
export const CHAT_GUI_ALLOWED_ACTION_KINDS = [
  "click",
  "scroll",
  "type_text",
  "hotkey",
  "submit_key",
  "submit_click",
] as const;

export type ChatGuiAllowedActionKind =
  (typeof CHAT_GUI_ALLOWED_ACTION_KINDS)[number];

/** 日常对话 hotkey 允许提案的编辑/导航热键（剔除 enter / ctrl+enter 两个 T3 提交键，防伪装绕过）。 */
export const CHAT_GUI_ALLOWED_HOTKEYS: readonly string[] =
  GUI_ALLOWED_KEYS.filter((key) => !isGuiSubmitKey(key));

/** 日常对话 submit_key 允许的提交键。 */
export const CHAT_GUI_SUBMIT_KEYS: readonly string[] = [...GUI_SUBMIT_KEYS];

/** 单轮对话允许提交的 GUI 提案数量硬上限。 */
export const MAX_CHAT_GUI_PROPOSALS_PER_TURN = 1;

/** 意图说明最大长度。 */
const MAX_INTENT_SUMMARY_LENGTH = 160;

/** 供 PromptAssembler 渲染的单个可提案操作许可摘要。 */
export interface GuiProposalGrantSummary {
  readonly id: string;
  readonly label: string;
  readonly processName: string;
  readonly allowedActions: readonly ChatGuiAllowedActionKind[];
  readonly regionsSummary: string;
  readonly focusPolicy: GuiFocusPolicy;
}

/** 供 PromptAssembler 渲染的日常对话 GUI 提案上下文。 */
export interface GuiProposalPromptContext {
  readonly generatedAt: string;
  readonly maxTextLength: number;
  readonly grants: readonly GuiProposalGrantSummary[];
}

/** 单次工具提案的处理结果（已进入审批队列 / 已被拦截）。 */
export type ChatGuiProposalOutcome =
  | {
      readonly status: "queued";
      readonly toolCallId: string;
      readonly approvalId: string;
      readonly grantId: string;
      readonly grantLabel: string;
      readonly tier: "T1" | "T2" | "T3";
      readonly actionKind: ChatGuiAllowedActionKind;
      readonly summary: string;
      readonly expiresAt: string;
    }
  | {
      readonly status: "blocked";
      readonly toolCallId: string;
      readonly code: string;
      readonly reason: string;
      readonly grantId?: string;
      readonly actionKind?: string;
    };

/** 解析工具参数的结果。 */
export type ParseChatGuiProposalArgsResult =
  | {
      readonly ok: true;
      readonly grantId: string;
      readonly action: GuiAction;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly reason: string;
      readonly grantId?: string;
      readonly actionKind?: string;
    };

const CHAT_GUI_ALLOWED_ACTION_SET: ReadonlySet<string> = new Set(
  CHAT_GUI_ALLOWED_ACTION_KINDS,
);

/** 纯只读窗口查看信号（不触发写操作提案工具）。 */
const READ_ONLY_WINDOW_INSPECTION_PATTERN =
  /^(?:请|帮我|麻烦|给我)?\s*(?:看看|看一下|查看|读一下|读取|观察|检查).{0,24}(?:窗口|屏幕|界面|消息|内容|说了什么|发了什么|在干嘛|状态)/u;

/** 明确的界面写动作线索（需与目标窗口或界面指代配合）。 */
const GUI_WRITE_ACTION_CUE_PATTERN =
  /(?:点击|点一下|双击|右键|滚动|上滑|下滑|翻页|输入|填入|打字|键入|写进|写上|填到|按下|按一下|按键|快捷键|全选|退格|方向键|向上|向下|向左|向右|回车|提交|ctrl\s*\+\s*(?:a|enter)|\benter\b|\besc\b|\bescape\b|\btab\b|\bbackspace\b|\bhome\b|\bend\b)/iu;

/** 界面位置或窗口指代词（当没有直呼窗口名称时作为目标线索）。 */
const GUI_SURFACE_REFERENCE_PATTERN =
  /(?:窗口|输入框|文本框|列表|页面|界面|弹窗|对话窗|聊天窗|编辑器|按钮|光标|当前窗)/u;

/** 常规代码、脚本或文档开发任务信号（防止普通开发需求误挂载桌面操作工具）。 */
const NON_GUI_DEV_TASK_PATTERN =
  /(?:代码|函数|接口|组件|重构|修复|调试|编译|单元测试|报错|异常|脚本|文档|报告|总结|文章|文案|\bbug\b|\bpr\b|\bgit\b)/iu;

/** 明确以界面操作祈使开头的短语（优先级高于开发关键词）。 */
const EXPLICIT_GUI_IMPERATIVE_PREFIX =
  /^(?:请|帮我|麻烦|给我|在|去|把|往)?\s*(?:点击|点一下|双击|右键|滚动|上滑|下滑|输入|填入|打字|键入|按下|按一下)/u;

/** 纯疑问/能力探讨句（不含立刻动手请求时返回 false）。 */
const QUESTION_OR_HYPOTHETICAL_PATTERN =
  /(?:^|\s)(?:能不能|可不可以|会不会|是不是|有没有|为什么|怎么|如何|如果|假如|假设|能否|支持不支持)/u;

const ACTION_REQUEST_PREFIX = /(?:请|帮我|替我|给我|麻烦)/u;

/** 过滤出允许日常对话提出 T1/T2 提案的活跃写许可。 */
export function filterChatProposableGrants(
  grants: readonly GuiWriteGrant[],
): readonly GuiWriteGrant[] {
  return grants.filter((grant) => {
    if (!grant.enabled || grant.health !== "active") return false;
    return grant.allowedActions.some((action) =>
      CHAT_GUI_ALLOWED_ACTION_SET.has(action),
    );
  });
}

/** 构造可放入提示上下文的单个许可摘要（仅保留 T1/T2 动作）。 */
export function toGuiProposalGrantSummary(
  grant: GuiWriteGrant,
): GuiProposalGrantSummary {
  const allowedActions = grant.allowedActions.filter(
    (action): action is ChatGuiAllowedActionKind =>
      CHAT_GUI_ALLOWED_ACTION_SET.has(action),
  );
  return {
    id: grant.id,
    label: sanitizeSingleLine(grant.label, 48),
    processName: sanitizeSingleLine(grant.processNameSnapshot, 48),
    allowedActions,
    regionsSummary: formatRegionsSummary(grant.allowedRegions),
    focusPolicy: grant.allowActivate ? "allow_activate" : "require_foreground",
  };
}

/**
 * 判断本轮用户输入是否构成明确的主人受控桌面写操作意图。
 *
 * 保守原则：宁可少挂工具让模型自然回复，也绝不因模糊闲聊、只读查看、
 * 代码开发讨论或不可逆风控词而误挂载 `propose_gui_action`。
 */
export function isChatGuiProposalIntent(
  userText: string,
  proposableGrants: readonly GuiWriteGrant[],
): boolean {
  if (proposableGrants.length === 0) return false;

  const text = userText.trim();
  if (!text || text.startsWith("/")) return false;

  // 底层死线（系统文件/系统核心配置）、明文凭据与冒充主人一律不挂载提案工具。
  if (
    assessHardBlockAction(text) !== null ||
    containsCredentialOrSecret(text) ||
    containsOwnerImpersonation(text)
  ) {
    return false;
  }

  // 纯只读观察窗口请求不挂载写操作工具。
  if (
    READ_ONLY_WINDOW_INSPECTION_PATTERN.test(text) &&
    !GUI_WRITE_ACTION_CUE_PATTERN.test(text)
  ) {
    return false;
  }

  // 纯疑问/能力探讨句（如「你能帮我点击窗口吗？」）且无祈使动词时，不触发提案工具。
  if (
    QUESTION_OR_HYPOTHETICAL_PATTERN.test(text) &&
    !ACTION_REQUEST_PREFIX.test(text)
  ) {
    return false;
  }
  if (
    /[?？]$/u.test(text) &&
    /(?:能不能|可不可以|会不会|支持|可以吗|行不行|吗[?？]$|^(?:你|你们)?(?:能|可以|会|支持))/u.test(
      text,
    )
  ) {
    return false;
  }

  // 常规代码/文档开发请求不误挂载 GUI 工具，除非以明确界面操作祈使句开头。
  if (
    NON_GUI_DEV_TASK_PATTERN.test(text) &&
    !EXPLICIT_GUI_IMPERATIVE_PREFIX.test(text)
  ) {
    return false;
  }

  if (!GUI_WRITE_ACTION_CUE_PATTERN.test(text)) {
    return false;
  }

  const lowerText = text.toLowerCase();
  const matchesGrant = proposableGrants.some((grant) => {
    const label = grant.label.trim().toLowerCase();
    const proc = grant.processNameSnapshot.trim().toLowerCase();
    const procStem = proc.replace(/\.exe$/iu, "");
    const title = grant.windowTitleSnapshot.trim().toLowerCase();
    return (
      (label.length >= 2 && lowerText.includes(label)) ||
      (proc.length >= 2 && lowerText.includes(proc)) ||
      (procStem.length >= 2 && lowerText.includes(procStem)) ||
      (title.length >= 2 && lowerText.includes(title))
    );
  });

  if (matchesGrant) return true;

  // 未直呼许可名称时，仅当句子明确指向桌面界面元素（窗口/输入框等）才视为候选意图。
  return GUI_SURFACE_REFERENCE_PATTERN.test(text);
}

/**
 * 严格解析模型发起的 `propose_gui_action` 工具调用参数。
 *
 * - 支持 T1（click / scroll）、T2（type_text / hotkey）与 T3（submit_key / submit_click）；
 * - `hotkey` 传 `enter` / `ctrl+enter` 仍硬拒（`CHAT_PROPOSAL_T3_SUBMIT_KEY_REQUIRED`），防止 T3 伪装为 T2；
 * - 坐标、步长、按键、意图摘要均做严格类型与边界校验。
 */
export function parseChatGuiProposalToolArgs(
  rawArgs: Readonly<Record<string, unknown>>,
): ParseChatGuiProposalArgsResult {
  const grantId =
    typeof rawArgs["grantId"] === "string" ? rawArgs["grantId"].trim() : "";
  const actionKind =
    typeof rawArgs["actionKind"] === "string"
      ? rawArgs["actionKind"].trim()
      : "";
  const rawIntent =
    typeof rawArgs["intentSummary"] === "string"
      ? rawArgs["intentSummary"].trim()
      : "";

  if (!grantId) {
    return {
      ok: false,
      code: "INVALID_ARGS",
      reason: "缺少有效的目标许可 ID（grantId）。",
      ...(actionKind ? { actionKind } : {}),
    };
  }

  if (!CHAT_GUI_ALLOWED_ACTION_SET.has(actionKind)) {
    return {
      ok: false,
      code: "INVALID_ACTION",
      reason: `日常对话仅允许提案 click、scroll、type_text、hotkey、submit_key、submit_click，收到：${sanitizeSingleLine(actionKind || "(空)", 40)}。`,
      grantId,
      ...(actionKind ? { actionKind } : {}),
    };
  }

  if (!rawIntent) {
    return {
      ok: false,
      code: "INVALID_ARGS",
      reason: "缺少操作意图说明（intentSummary）。",
      grantId,
      actionKind,
    };
  }
  const intentSummary = rawIntent.slice(0, MAX_INTENT_SUMMARY_LENGTH);

  switch (actionKind as ChatGuiAllowedActionKind) {
    case "click": {
      const pointResult = parseToolPoint(rawArgs["point"]);
      if (!pointResult.ok) {
        return { ok: false, code: "INVALID_ARGS", reason: pointResult.reason, grantId, actionKind };
      }
      const button = rawArgs["button"];
      if (button !== undefined && button !== "left" && button !== "right") {
        return { ok: false, code: "INVALID_ARGS", reason: "button 仅支持 left 或 right。", grantId, actionKind };
      }
      const clickCount = rawArgs["clickCount"];
      if (clickCount !== undefined && clickCount !== 1 && clickCount !== 2) {
        return { ok: false, code: "INVALID_ARGS", reason: "clickCount 仅支持 1 或 2。", grantId, actionKind };
      }
      return {
        ok: true,
        grantId,
        action: {
          kind: "click",
          point: pointResult.point,
          ...(button === undefined ? {} : { button }),
          ...(clickCount === undefined ? {} : { clickCount }),
          intentSummary,
        },
      };
    }

    case "scroll": {
      const pointResult = parseToolPoint(rawArgs["point"]);
      if (!pointResult.ok) {
        return { ok: false, code: "INVALID_ARGS", reason: pointResult.reason, grantId, actionKind };
      }
      const deltaY = rawArgs["deltaY"];
      const deltaX = rawArgs["deltaX"] ?? 0;
      if (
        typeof deltaY !== "number" ||
        !Number.isInteger(deltaY) ||
        typeof deltaX !== "number" ||
        !Number.isInteger(deltaX)
      ) {
        return { ok: false, code: "INVALID_ARGS", reason: "scroll 的 deltaY / deltaX 必须是整数。", grantId, actionKind };
      }
      if (deltaY === 0 && deltaX === 0) {
        return { ok: false, code: "INVALID_ARGS", reason: "scroll 的 deltaY 与 deltaX 不能同时为 0。", grantId, actionKind };
      }
      return {
        ok: true,
        grantId,
        action: {
          kind: "scroll",
          point: pointResult.point,
          deltaY,
          deltaX,
          intentSummary,
        },
      };
    }

    case "type_text": {
      const text = rawArgs["text"];
      if (typeof text !== "string" || text.length === 0) {
        return { ok: false, code: "INVALID_ARGS", reason: "type_text 的 text 不能为空字符串。", grantId, actionKind };
      }
      return {
        ok: true,
        grantId,
        action: {
          kind: "type_text",
          text,
          intentSummary,
        },
      };
    }

    case "hotkey": {
      const rawKey = typeof rawArgs["key"] === "string" ? rawArgs["key"] : "";
      const key = normalizeGuiKeyName(rawKey);
      if (!key) {
        return { ok: false, code: "INVALID_ARGS", reason: "hotkey 的 key 不能为空。", grantId, actionKind };
      }
      if (isGuiSubmitKey(key)) {
        return {
          ok: false,
          code: "CHAT_PROPOSAL_T3_SUBMIT_KEY_REQUIRED",
          reason: `提交键「${key}」禁止通过 hotkey 提案，必须使用 submit_key 并经强制审批。`,
          grantId,
          actionKind,
        };
      }
      return {
        ok: true,
        grantId,
        action: {
          kind: "hotkey",
          key,
          intentSummary,
        },
      };
    }

    case "submit_key": {
      const rawKey = typeof rawArgs["key"] === "string" ? rawArgs["key"] : "";
      const key = normalizeGuiKeyName(rawKey);
      if (!key) {
        return { ok: false, code: "INVALID_ARGS", reason: "submit_key 的 key 不能为空。", grantId, actionKind };
      }
      if (!isGuiSubmitKey(key)) {
        return {
          ok: false,
          code: "INVALID_ARGS",
          reason: `submit_key 仅支持 enter 或 ctrl+enter，收到：${sanitizeSingleLine(key, 40)}。`,
          grantId,
          actionKind,
        };
      }
      return {
        ok: true,
        grantId,
        action: {
          kind: "submit_key",
          key,
          intentSummary,
        },
      };
    }

    case "submit_click": {
      const pointResult = parseToolPoint(rawArgs["point"]);
      if (!pointResult.ok) {
        return { ok: false, code: "INVALID_ARGS", reason: pointResult.reason, grantId, actionKind };
      }
      const button = rawArgs["button"];
      if (button !== undefined && button !== "left" && button !== "right") {
        return { ok: false, code: "INVALID_ARGS", reason: "button 仅支持 left 或 right。", grantId, actionKind };
      }
      const clickCount = rawArgs["clickCount"];
      if (clickCount !== undefined && clickCount !== 1 && clickCount !== 2) {
        return { ok: false, code: "INVALID_ARGS", reason: "clickCount 仅支持 1 或 2。", grantId, actionKind };
      }
      return {
        ok: true,
        grantId,
        action: {
          kind: "submit_click",
          point: pointResult.point,
          ...(button === undefined ? {} : { button }),
          ...(clickCount === undefined ? {} : { clickCount }),
          intentSummary,
        },
      };
    }
  }
}

/**
 * 归一化区域前置边界检查。
 *
 * 仅当点与许可的全部区域均为 `normalized` 单位时在主机侧提前拒绝明显越界点；
 * 混合单位或像素坐标交由底层 helper 结合实时窗口尺寸精确核验。
 */
export function isPointWithinNormalizedGrantRegions(
  point: GuiPoint,
  regions: readonly GuiRegionRect[],
): boolean {
  if (point.unit !== "normalized") return true;
  if (regions.length === 0) return false;
  if (regions.some((region) => region.unit !== "normalized")) return true;
  const eps = 1e-9;
  return regions.some(
    (region) =>
      point.x >= region.x - eps &&
      point.x <= region.x + region.width + eps &&
      point.y >= region.y - eps &&
      point.y <= region.y + region.height + eps,
  );
}

/** 当模型仅返回工具调用且正文为空时，生成诚实、无禁用词的中文说明。 */
export function formatChatGuiProposalFallbackReply(
  outcomes: readonly ChatGuiProposalOutcome[],
): string {
  if (outcomes.length === 0) {
    return "本轮没有可提交的桌面操作提案。";
  }

  const lines: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.status === "queued") {
      lines.push(
        `我已把这项桌面操作放进待审批列表（还没有执行）：${outcome.summary}。`,
        `审批编号：${outcome.approvalId}。请在对话上方的审批条或右上角审批收件箱确认后再执行。`,
      );
    } else {
      lines.push(
        `这项桌面操作提案没有进入审批：${outcome.reason}`,
      );
    }
  }
  return lines.join("\n");
}

/** 生成写入 `role: "tool"` 会话消息的紧凑脱敏 JSON 字符串。 */
export function formatChatGuiProposalToolMessage(
  outcome: ChatGuiProposalOutcome,
): string {
  if (outcome.status === "queued") {
    return JSON.stringify({
      status: "queued_for_approval",
      executed: false,
      approvalId: outcome.approvalId,
      grantId: outcome.grantId,
      tier: outcome.tier,
      actionKind: outcome.actionKind,
      summary: sanitizeGuiAuditText(outcome.summary, 180),
      expiresAt: outcome.expiresAt,
    });
  }
  return JSON.stringify({
    status: "blocked",
    executed: false,
    code: outcome.code,
    reason: sanitizeGuiAuditText(outcome.reason, 200),
    ...(outcome.grantId === undefined ? {} : { grantId: outcome.grantId }),
    ...(outcome.actionKind === undefined ? {} : { actionKind: outcome.actionKind }),
  });
}

function parseToolPoint(
  raw: unknown,
): { readonly ok: true; readonly point: GuiPoint } | { readonly ok: false; readonly reason: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, reason: "point 必须是包含 unit、x、y 的对象。" };
  }
  const obj = raw as Record<string, unknown>;
  const unit = obj["unit"];
  const x = obj["x"];
  const y = obj["y"];
  if (unit !== "normalized" && unit !== "pixels") {
    return { ok: false, reason: "point.unit 必须是 normalized 或 pixels。" };
  }
  if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) {
    return { ok: false, reason: "point.x 与 point.y 必须是有限数字。" };
  }
  try {
    return { ok: true, point: validateGuiPoint({ unit, x, y }) };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "点坐标无效。",
    };
  }
}

function formatRegionsSummary(regions: readonly GuiRegionRect[]): string {
  const shown = regions.slice(0, 3).map((region) => {
    if (region.unit === "normalized") {
      return `norm(${region.x.toFixed(2)},${region.y.toFixed(2)},${region.width.toFixed(2)}×${region.height.toFixed(2)})`;
    }
    return `px(${region.x},${region.y},${region.width}×${region.height})`;
  });
  return regions.length > 3 ? `${shown.join("; ")} 等 ${regions.length} 个` : shown.join("; ");
}

function sanitizeSingleLine(text: string, maxChars: number): string {
  const cleaned = text.replace(/\s+/gu, " ").trim();
  return sanitizeGuiAuditText(cleaned, maxChars);
}
