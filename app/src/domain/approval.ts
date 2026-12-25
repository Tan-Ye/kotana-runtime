/**
 * 待审批请求的领域模型。
 *
 * 审批能力不再绑定在某个渠道的交互方式上：桌面写操作统一生成一条 pending
 * 记录，CLI、QQ、值班台读写的是同一份数据。任一渠道答复后其他渠道立即看到
 * 状态变化，且同一条请求只会被执行一次。
 *
 * 这里只放类型与纯函数，不依赖文件系统、进程或 UI。
 */
import { isActionPreview, type ActionPreview } from "./action-preview.js";

/** 发起或答复审批的渠道。 */
export type ApprovalOrigin = "cli" | "qq" | "web";

/** 审批生命周期状态。 */
export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired";

/** 当前只有桌面写操作需要审批；保留字段便于以后扩展。 */
export type ApprovalRisk = "write";

/** 一条待审批请求。 */
export interface ApprovalRequest {
  /** 文件格式版本，而不是领域模型版本。 */
  readonly schemaVersion: 1;
  readonly id: string;
  /** 发起这条请求的渠道。 */
  readonly origin: ApprovalOrigin;
  /** 发起请求的渠道内用户标识；QQ 必须绑定到这个身份。 */
  readonly requesterId?: string;
  /** 触发审批的运行/工单标识；用于防止审批脱离原任务复用。 */
  readonly taskId?: string;
  /** 一句话标题，例如「桌面写操作：desktop_click」。 */
  readonly title: string;
  /** 完整说明，包含脱敏后的参数预览。 */
  readonly detail: string;
  /** 关联的任务原文；用于回看「为什么会有这次审批」。 */
  readonly taskText?: string;
  /** 桌面工具名。 */
  readonly toolName?: string;
  /** 参数预览；已脱敏并截断。 */
  readonly argsPreview?: string;
  /** 执行前预览：目标、内容、地址与对象；用户据此决定是否放行。 */
  readonly preview?: ActionPreview;
  readonly risk: ApprovalRisk;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly status: ApprovalStatus;
}

/** 创建审批请求时允许调用方传入的字段。 */
export interface ApprovalRequestInput {
  readonly origin: ApprovalOrigin;
  /** 发起请求的渠道内用户标识；QQ 审批必须回到同一用户。 */
  readonly requesterId?: string;
  /** 触发审批的运行/工单标识。 */
  readonly taskId?: string;
  readonly title: string;
  readonly detail?: string;
  readonly taskText?: string;
  readonly toolName?: string;
  readonly argsPreview?: string;
  /** 执行前预览；由真正要执行的动作参数派生。 */
  readonly preview?: ActionPreview;
  /** 覆盖默认等待时长；不传时使用服务默认值。 */
  readonly timeoutMs?: number;
}

/** 审批结果；`approved` 是给调用方的最简判断。 */
export interface ApprovalOutcome {
  readonly approved: boolean;
  readonly status: "approved" | "rejected" | "expired";
  readonly request: ApprovalRequest;
}

/** 答复者信息；写入审计，说明「谁在哪个渠道批的」。 */
export interface ApprovalResponder {
  readonly origin: ApprovalOrigin;
  /** 渠道内的用户标识；CLI / Web 可为空。 */
  readonly userId?: string;
}

/** 答复结果；后到的答复返回 `already-handled`，不会重复执行。 */
export type ApprovalRespondResult =
  | {
      readonly ok: true;
      readonly status: "approved" | "rejected";
      readonly request: ApprovalRequest;
    }
  | {
      readonly ok: false;
      readonly reason: "not-found" | "already-handled" | "forbidden";
      readonly status?: ApprovalStatus;
    };

/** 一条审批审计事件，对应 JSONL 的一行。 */
export type ApprovalAuditEvent =
  | {
      readonly schemaVersion: 1;
      readonly kind: "requested";
      readonly at: string;
      readonly request: ApprovalRequest;
    }
  | {
      readonly schemaVersion: 1;
      readonly kind: "resolved";
      readonly at: string;
      readonly id: string;
      readonly status: "approved" | "rejected";
      readonly responder: ApprovalResponder;
    }
  | {
      readonly schemaVersion: 1;
      readonly kind: "expired";
      readonly at: string;
      readonly id: string;
      /** 超时或 Runtime 退出时统一过期。 */
      readonly reason: "timeout" | "shutdown" | "recovered";
    };

/**
 * 审批提示。
 *
 * 各入口把自己能拿到的信息交给同一个审批服务；`question` 是渠道要展示的
 * 完整问句，其余字段用于生成 pending 记录与 Web 卡片。
 */
export interface ApprovalPrompt {
  /** 一句话标题。 */
  readonly title: string;
  /** 渠道展示的完整问句，包含脱敏后的参数。 */
  readonly question: string;
  /** 触发审批的运行/工单标识。 */
  readonly taskId?: string;
  /** 发起请求的渠道内用户标识；QQ 审批必须回到同一用户。 */
  readonly requesterId?: string;
  readonly detail?: string;
  readonly taskText?: string;
  readonly toolName?: string;
  readonly argsPreview?: string;
  /** 执行前预览；渠道据此展示目标应用、输入内容与打开地址。 */
  readonly preview?: ActionPreview;
}

/** 兼容旧调用：只给一句话时包装成最小提示。 */
export function normalizeApprovalPrompt(
  prompt: ApprovalPrompt | string,
): ApprovalPrompt {
  if (typeof prompt === "string") {
    return { title: truncate(prompt, 80), question: prompt };
  }

  return prompt;
}

/** 把渠道提示转换成审批请求输入。 */
export function approvalInputFromPrompt(
  prompt: ApprovalPrompt | string,
  origin: ApprovalOrigin,
): ApprovalRequestInput {
  const normalized = normalizeApprovalPrompt(prompt);

  return {
    origin,
    ...(normalized.requesterId === undefined
      ? {}
      : { requesterId: normalized.requesterId }),
    ...(normalized.taskId === undefined ? {} : { taskId: normalized.taskId }),
    title: normalized.title,
    detail: normalized.detail ?? normalized.question,
    ...(normalized.taskText === undefined
      ? {}
      : { taskText: normalized.taskText }),
    ...(normalized.toolName === undefined
      ? {}
      : { toolName: normalized.toolName }),
    ...(normalized.argsPreview === undefined
      ? {}
      : { argsPreview: normalized.argsPreview }),
    ...(normalized.preview === undefined ? {} : { preview: normalized.preview }),
  };
}

/** 结构校验：文件读取与接口入参共用。 */
export function isApprovalRequest(value: unknown): value is ApprovalRequest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;

  return (
    record["schemaVersion"] === 1 &&
    typeof record["id"] === "string" &&
    isOrigin(record["origin"]) &&
    (record["requesterId"] === undefined ||
      typeof record["requesterId"] === "string") &&
    isBoundedText(record["requesterId"], 200) &&
    isBoundedText(record["taskId"], 200) &&
    typeof record["title"] === "string" &&
    record["title"].length > 0 &&
    record["title"].length <= 200 &&
    typeof record["detail"] === "string" &&
    record["detail"].length > 0 &&
    record["detail"].length <= 2_000 &&
    isBoundedText(record["taskText"], 2_000) &&
    isBoundedText(record["toolName"], 200) &&
    isBoundedText(record["argsPreview"], 1_000) &&
    (record["preview"] === undefined || isActionPreview(record["preview"])) &&
    record["risk"] === "write" &&
    typeof record["createdAt"] === "string" &&
    typeof record["expiresAt"] === "string" &&
    isStatus(record["status"])
  );
}

/** 可选文本字段的结构上限；防止损坏 JSONL 造成内存/界面放大。 */
function isBoundedText(value: unknown, max: number): boolean {
  return value === undefined || (typeof value === "string" && value.length <= max);
}

/** 判断未知值是否为合法答复者。 */
export function isApprovalResponder(value: unknown): value is ApprovalResponder {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;
  return (
    isOrigin(record["origin"]) &&
    (record["userId"] === undefined || typeof record["userId"] === "string")
  );
}

/** 判断未知值是否为合法来源。 */
export function isOrigin(value: unknown): value is ApprovalOrigin {
  return value === "cli" || value === "qq" || value === "web";
}

/** 判断未知值是否为合法状态。 */
export function isStatus(value: unknown): value is ApprovalStatus {
  return (
    value === "pending" ||
    value === "approved" ||
    value === "rejected" ||
    value === "expired"
  );
}

/** 截断文本，避免提示过长。 */
function truncate(text: string, max: number): string {
  const normalized = text.trim();
  return normalized.length <= max ? normalized : `${normalized.slice(0, max)}…`;
}
