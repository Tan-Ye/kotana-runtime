/**
 * 控制面方法白名单与风险分级。
 *
 * 主界面与控制接口只放行这里登记的方法。读方法可以自由调用；
 * 写方法必须留下审计；危险方法还要求请求额外携带确认参数，
 * 缺失或不匹配时直接拒绝，不进入 Runtime。
 */
import type { ControlRisk } from "./audit.js";

/** 危险方法要求的确认参数。 */
export interface ControlConfirmation {
  /** 请求 payload 中必须出现的字段。 */
  readonly field: string;
  /** 允许的精确值。 */
  readonly value: string | boolean;
  /** 缺失或不匹配时的可读提示。 */
  readonly message: string;
}

/** 一个控制面方法的策略。 */
export interface ControlMethodPolicy {
  /** 方法名。 */
  readonly method: string;
  /** 风险级别。 */
  readonly risk: ControlRisk;
  /** 危险方法的额外确认要求。 */
  readonly confirmation?: ControlConfirmation;
  /** 从 payload 中读取目标对象的字段优先级。 */
  readonly targetFields?: readonly string[];
}

/** 默认用于定位目标对象的字段。 */
const DEFAULT_TARGET_FIELDS = [
  "id",
  "sessionId",
  "memoryId",
  "taskId",
  "archivePath",
  "step",
  "date",
] as const;

/** 只读方法；不产生写副作用。 */
const READ_METHODS: readonly string[] = [
  "metadata.get",
  "state.get",
  "session.list",
  "session.get",
  "memory.get",
  "memory.list",
  "memory.search",
  "memory.export",
  "memory.conflicts.list",
  "persona.get",
  "individual.get",
  "individual.audit.list",
  "life.get",
  "life.activities.list",
  "life.goals.list",
  "life.home.list",
  "life.home.read",
  "life.books.list",
  "life.sources.list",
  "growth.get",
  "growth.interests.list",
  "growth.goals.list",
  "growth.works.list",
  "growth.skills.list",
  "growth.reflections.list",
  "growth.audit.list",
  "relations.list",
  "relations.get",
  "relations.settings.get",
  "relations.audit.list",
  "environment.get",
  "environment.settings.get",
  "environment.audit.list",
  "expression.status",
  "multimodal.get",
  "multimodal.observations.list",
  "multimodal.receipts.list",
  "multimodal.audit.list",
  "desktop.get",
  "desktop.windows.list",
  "desktop.observations.list",
  "desktop.audit.list",
  "gui.get",
  "gui.preflight",
  "gui.receipts.list",
  "gui.audit.list",
  "qqwin.get",
  "qqwin.windows.list",
  "qqwin.exchanges.list",
  "qqwin.audit.list",
  "web.status",
  "web.config.get",
  "web.inspect",
  "web.read",
  "web.links",
  "web.feed",
  "web.search",
  "proactive.get",
  "pet.get",
  "activity.digest",
  "task.get",
  "task.list",
  "steward.history",
  "dispatch.list",
  "dispatch.get",
  "watch.get",
  "watch.records",
  "control.get",
  "insight.daily",
  "insight.range",
  "logs.query",
  "collector.status",
  "software.list",
  "software.scan",
  "capabilities.get",
  "approval.list",
  "onboarding.get",
  "usage.summary",
  "usage.export",
  "usage.pricing.get",
  "budget.status",
  "budget.config.get",
  "cognition.routing.get",
  "backup.inspect",
  "data.clear.preview",
  "audit.query",
  "audit.export",
  "doctor.selfcheck.get",
  "doctor.diagnostics.preview",
  "storage.health.get",
];

/** 普通写方法；执行前记录审计。 */
const WRITE_METHODS: readonly string[] = [
  "chat.send",
  "session.activate",
  "memory.update",
  "memory.archive",
  "memory.delete",
  "memory.demote",
  "memory.summarizeArchive",
  "memory.resolveConflict",
  "memory.privacy.set",
  "persona.update",
  "persona.reset",
  "individual.name.set",
  "individual.style.update",
  "individual.template.apply",
  "individual.personality.evolve",
  "life.settings.update",
  "life.tick",
  "life.books.import",
  "life.books.update",
  "life.books.readNow",
  "life.explore.run",
  "life.sources.decide",
  "growth.sync",
  "growth.reflection.run",
  "growth.goal.create",
  "growth.work.advance",
  "relations.person.create",
  "relations.person.update",
  "relations.consent.set",
  "relations.stopChat.set",
  "relations.settings.update",
  "relations.outreach.preview",
  "relations.outreach.send",
  "environment.settings.update",
  "environment.refresh",
  "multimodal.settings.update",
  "multimodal.image.inspect",
  "multimodal.audio.inspect",
  "desktop.settings.update",
  "desktop.binding.update",
  "desktop.binding.remove",
  "desktop.observe",
  "desktop.uia.inspect",
  "gui.settings.update",
  "gui.grant.update",
  "gui.grant.remove",
  "gui.action.execute",
  "qqwin.settings.update",
  "qqwin.binding.update",
  "qqwin.poll",
  "web.config.update",
  "body.root.remove",
  "body.action.execute",
  "proactive.update",
  "proactive.trigger",
  "pet.update",
  "pet.skins.refresh",
  "pet.action.play",
  "watch.update",
  "activity.remember",
  "control.pause",
  "control.resume",
  "approval.respond",
  "onboarding.start",
  "onboarding.mark",
  "onboarding.dismiss",
  "onboarding.reset",
  "usage.pricing.update",
  "budget.config.update",
  "cognition.routing.update",
  "backup.create",
  "doctor.selfcheck.run",
  "doctor.diagnostics.export",
];

/** 危险方法；必须带额外确认参数。 */
const DANGEROUS_METHODS: readonly {
  readonly method: string;
  readonly confirmation: ControlConfirmation;
}[] = [
  {
    method: "data.clear",
    confirmation: {
      field: "confirmation",
      value: "DELETE",
      message: 'data.clear 需要 confirmation="DELETE" 二次确认',
    },
  },
  {
    method: "backup.restore",
    confirmation: {
      field: "confirm",
      value: true,
      message: "backup.restore 需要 confirm=true 二次确认",
    },
  },
  {
    method: "dispatch.cancel",
    confirmation: {
      field: "confirm",
      value: true,
      message: "dispatch.cancel 需要 confirm=true 二次确认",
    },
  },
  {
    method: "dispatch.retry",
    confirmation: {
      field: "confirm",
      value: true,
      message: "dispatch.retry 需要 confirm=true 二次确认",
    },
  },
  {
    method: "storage.logs.clear",
    confirmation: {
      field: "confirm",
      value: true,
      message: "storage.logs.clear 需要 confirm=true 二次确认",
    },
  },
  {
    method: "individual.personality.rollback",
    confirmation: {
      field: "confirm",
      value: true,
      message: "individual.personality.rollback 需要 confirm=true 二次确认",
    },
  },
  {
    method: "memory.deleteConfirmed",
    confirmation: {
      field: "confirm",
      value: true,
      message: "memory.deleteConfirmed 需要 confirm=true 二次确认",
    },
  },
  {
    method: "relations.identity.bind",
    confirmation: {
      field: "confirm",
      value: true,
      message: "relations.identity.bind 需要 confirm=true 二次确认",
    },
  },
  {
    method: "body.root.add",
    confirmation: {
      field: "confirm",
      value: true,
      message: "新增受控开放目录必须携带 confirm=true 确认",
    },
  },
  {
    method: "desktop.binding.add",
    confirmation: {
      field: "confirm",
      value: true,
      message: "新增桌面窗口绑定必须携带 confirm=true 确认",
    },
  },
  {
    method: "gui.grant.add",
    confirmation: {
      field: "confirm",
      value: true,
      message: "新增桌面 GUI 写授权必须携带 confirm=true 确认",
    },
  },
  {
    method: "qqwin.binding.set",
    confirmation: {
      field: "confirm",
      value: true,
      message: "绑定 QQ 测试小号窗口必须携带 confirm=true 确认",
    },
  },
  {
    method: "qqwin.binding.clear",
    confirmation: {
      field: "confirm",
      value: true,
      message: "解绑 QQ 测试小号窗口必须携带 confirm=true 确认",
    },
  },
  {
    method: "qqwin.send",
    confirmation: {
      field: "confirm",
      value: true,
      message: "通过 QQ 测试小号窗口主动发送消息必须携带 confirm=true 确认",
    },
  },
];

/** 完整的方法策略表。 */
const POLICIES: readonly ControlMethodPolicy[] = [
  ...READ_METHODS.map((method) => ({ method, risk: "read" as const })),
  ...WRITE_METHODS.map((method) => ({ method, risk: "write" as const })),
  ...DANGEROUS_METHODS.map((item) => ({
    method: item.method,
    risk: "dangerous" as const,
    confirmation: item.confirmation,
  })),
];

const POLICY_BY_METHOD = new Map(
  POLICIES.map((policy) => [policy.method, policy] as const),
);

/** 查找一个方法的策略；未登记时返回 undefined。 */
export function findControlMethodPolicy(
  method: string,
): ControlMethodPolicy | undefined {
  return POLICY_BY_METHOD.get(method);
}

/** 判断方法是否在白名单内。 */
export function isAllowedControlMethod(method: string): boolean {
  return POLICY_BY_METHOD.has(method);
}

/** 返回全部方法策略；供测试与只读展示使用。 */
export function listControlMethodPolicies(): readonly ControlMethodPolicy[] {
  return POLICIES;
}

/**
 * 判断请求是否满足危险方法的确认要求。
 *
 * 返回 undefined 表示通过；否则返回可读拒绝原因。
 */
export function checkControlConfirmation(
  policy: ControlMethodPolicy,
  payload: unknown,
): string | undefined {
  if (policy.confirmation === undefined) {
    return undefined;
  }

  const value = readField(payload, policy.confirmation.field);
  return value === policy.confirmation.value
    ? undefined
    : policy.confirmation.message;
}

/** 从 payload 中提取目标对象标识。 */
export function controlMethodTarget(
  policy: ControlMethodPolicy,
  payload: unknown,
): string | null {
  const fields = policy.targetFields ?? DEFAULT_TARGET_FIELDS;

  for (const field of fields) {
    const value = readField(payload, field);
    if (typeof value === "string" && value.trim() !== "") {
      return value.trim();
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }

  return null;
}

/** 从对象 payload 中读取一个字段。 */
function readField(payload: unknown, field: string): unknown {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return undefined;
  }
  return (payload as Record<string, unknown>)[field];
}
