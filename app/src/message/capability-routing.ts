/**
 * 能力路由。
 *
 * 每个执行者（Kotana 自身、dsh、豆包等）在这里声明专职能力；
 * 派活时先判断任务需要什么能力，再找声明了该能力且当前真的可调用的执行者。
 * 找不到就明确拒绝，不退回 dsh 硬试。
 *
 * Kotana 自身只做结构化动作：启动软件、打开浏览器（向第三方发消息直接阻断，
 * 不作为能力声明；桌面 GUI 操作暂不内置，留待具备能力的外部执行者承接）。
 * 这里不产生 shell 字符串。
 */

/** 执行者可以声明的能力。 */
export type CapabilityId =
  | "app.launch"
  | "browser.open"
  | "desktop.gui"
  | "im.send"
  | "code.dev"
  | "doc.process"
  | "research"
  | "ops"
  | "data"
  | "general";

/** 执行者类型：Kotana 自身或外部 agent。 */
export type ExecutorKind = "self" | "agent";

/** 一份执行者能力声明。 */
export interface ExecutorCapabilityDeclaration {
  /** 稳定 id；agent 与 agent-scanner 的 id 保持一致。 */
  readonly id: string;
  readonly name: string;
  readonly kind: ExecutorKind;
  /** 专职能力；路由只看这里。 */
  readonly capabilities: readonly CapabilityId[];
  /** 适合的任务类型，用于展示与排查。 */
  readonly taskTypes: readonly string[];
  /** true 表示只是保留的能力项，当前没有对应实现；仅影响展示与拒绝文案。 */
  readonly placeholder?: boolean;
  /** 补充说明；例如“尚未接入”。 */
  readonly note?: string;
}

/** 能力的中文名称。 */
const CAPABILITY_LABELS: Readonly<Record<CapabilityId, string>> = {
  "app.launch": "启动软件",
  "browser.open": "打开浏览器或网址",
  "desktop.gui": "桌面界面操作",
  "im.send": "发送即时消息",
  "code.dev": "代码开发",
  "doc.process": "文档处理",
  research: "研究分析",
  ops: "运维部署",
  data: "数据处理",
  general: "通用执行",
};

/** 出现这些词时，任务更像代码或文档工作，而不是操作桌面。 */
const NON_DESKTOP_TASK_SIGNAL =
  /修复|实现|重构|开发|接口|函数|代码|bug|报错|异常|测试|脚本|文档|报告|总结|文案|文章/iu;

/** 以明确的界面动作开头时，仍按桌面任务处理。 */
const STRONG_DESKTOP_ACTION =
  /^(?:请|帮我|麻烦|给我)?\s*(?:点击|点一下|按下|输入|填入|勾选|截图|拖动|滚动|切换窗口)/u;

/**
 * 执行者能力表。
 *
 * 顺序即同类能力下的默认优先级：代码开发优先 dsh。
 * 豆包声明文档处理等能力；能否路由取决于 agent-scanner 能否发现并真实调用它。
 */
export const EXECUTOR_CAPABILITIES: readonly ExecutorCapabilityDeclaration[] = [
  {
    id: "kotana",
    name: "Kotana 自己做",
    kind: "self",
    // 向第三方发消息属于不可执行动作，不再作为 Kotana 的能力；桌面 GUI 暂不内置。
    capabilities: ["app.launch", "browser.open"],
    taskTypes: ["direct"],
    note: "只执行结构化动作；不可逆或涉及他人权益的动作直接阻断",
  },
  {
    id: "dsh",
    name: "dsh (DeepSeek Harness)",
    kind: "agent",
    capabilities: ["code.dev", "ops", "general"],
    taskTypes: ["coding", "ops", "other"],
    note: "代码开发专职；可接运维与通用杂活",
  },
  {
    id: "claude",
    name: "Claude Code",
    kind: "agent",
    capabilities: ["code.dev", "ops"],
    taskTypes: ["coding", "ops"],
  },
  {
    id: "antigravity",
    name: "Antigravity",
    kind: "agent",
    capabilities: ["code.dev"],
    taskTypes: ["coding"],
  },
  {
    id: "doubao",
    name: "豆包",
    kind: "agent",
    capabilities: ["doc.process", "research", "data"],
    taskTypes: ["writing", "research", "data"],
    note: "文档处理专职；需先完成豆包 CLI 登录",
  },
];

/** Kotana 自身拥有的能力。 */
const SELF_CAPABILITIES = new Set<CapabilityId>(
  EXECUTOR_CAPABILITIES.filter((item) => item.kind === "self").flatMap(
    (item) => item.capabilities,
  ),
);

/** 任务分析中与路由相关的字段（结构类型，避免依赖具体适配器）。 */
export interface CapabilityTaskAnalysis {
  readonly taskType?: {
    readonly id?: string;
    readonly name?: string;
  };
  readonly suggestedRole?: string;
}

/** 一次任务需要的能力。 */
export interface CapabilityRequirement {
  readonly capability: CapabilityId;
  /** 为什么需要这个能力，便于 CLI 与记录排查。 */
  readonly reason: string;
  /** 任务分析给出的类型 id；没有分析结果时为空。 */
  readonly taskTypeId?: string;
}

/** 健康巡检给出的状态（结构类型，避免依赖具体适配器）。 */
export interface CapabilityCandidateHealth {
  readonly state: string;
  readonly healthy?: boolean;
}

/** 派活候选执行者（结构类型，匹配 agent-scanner 结果）。 */
export interface CapabilityCandidate {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly available: boolean;
  readonly invokable?: boolean;
  readonly version?: string;
  readonly connection?: {
    readonly status: "ok" | "failed" | "skipped";
    readonly error?: string;
  };
  /** 健康巡检结论；有值时优先于连接状态判断。 */
  readonly health?: CapabilityCandidateHealth;
}

/** 选中的执行者。 */
export interface CapabilityExecutor {
  readonly id: string;
  readonly name: string;
  readonly kind: ExecutorKind;
}

/** 能力选择结果。 */
export type CapabilitySelection =
  | {
      readonly kind: "selected";
      readonly capability: CapabilityId;
      readonly executor: CapabilityExecutor;
      /** 能力表里的首选执行者；与 executor 不同表示发生了降级。 */
      readonly preferred?: CapabilityExecutor;
      /** 降级原因；写进派活记录，方便回看「为什么换人」。 */
      readonly fallbackReason?: string;
    }
  | {
      readonly kind: "refused";
      readonly capability: CapabilityId;
      readonly reason: string;
    };

/** 取能力中文名。 */
export function capabilityLabel(capability: CapabilityId): string {
  return CAPABILITY_LABELS[capability];
}

/**
 * 识别桌面界面或即时消息类请求。
 *
 * 发消息由风险策略直接阻断；桌面界面操作暂不内置，交给能力路由判定。
 * 这里只做规则识别，不调用模型。
 */
export function detectDesktopCapability(
  text: string,
): "desktop.gui" | "im.send" | undefined {
  const raw = text.trim();

  // 代码、文档类任务即使出现「截图」「发送消息」等词，也不是桌面操作；
  // 只有明确以界面动作开头时才优先按桌面任务处理。
  if (NON_DESKTOP_TASK_SIGNAL.test(raw) && !STRONG_DESKTOP_ACTION.test(raw)) {
    return undefined;
  }

  if (
    /(?:给|向|和|跟).{0,20}(?:发|发送|回复).{0,10}(?:消息|信息|私信|邮件|QQ|微信|飞书|钉钉)/iu.test(
      raw,
    ) ||
    /(?:发送|发|回复).{0,10}(?:消息|信息|私信|QQ|微信|飞书|钉钉)/iu.test(raw) ||
    /(?:QQ|微信|飞书|钉钉).{0,20}(?:发消息|发送消息|发一条|私聊|群发|消息|群|联系人)/iu.test(raw)
  ) {
    return "im.send";
  }

  if (
    /(?:登录|登陆).{0,16}(?:QQ|微信|飞书|钉钉|客户端|桌面版|账号|帐号)/iu.test(
      raw,
    ) ||
    /(?:QQ|微信|飞书|钉钉).{0,10}(?:登录|登陆)/iu.test(raw)
  ) {
    return "desktop.gui";
  }

  if (
    /(?:点击|点一下|按下|输入|填入|勾选|选择|切换窗口|拖动|滚动|截图|鼠标|键盘|菜单|按钮|输入框|下拉框|弹窗|窗口内容|界面内容|读取窗口|看看窗口|看看.{0,6}窗口|窗口.{0,6}内容|桌面界面)/u.test(
      raw,
    )
  ) {
    return "desktop.gui";
  }

  return undefined;
}

/** 从文本关键词推断能力；任务分析不可用时的兜底。 */
function inferCapabilityFromKeywords(text: string): CapabilityId {
  if (/代码|实现|修复|bug|报错|异常|接口|函数|重构|测试|脚本|前端|后端/iu.test(text)) {
    return "code.dev";
  }

  if (/文档|readme|说明|文案|报告|总结|邮件|撰写|润色|翻译/iu.test(text)) {
    return "doc.process";
  }

  if (/调研|研究|对比|比较|分析|资料|搜索|查一下|评估|选型|竞品/u.test(text)) {
    return "research";
  }

  if (/数据|统计|报表|图表|清洗|excel|csv|指标/iu.test(text)) {
    return "data";
  }

  if (/部署|上线|发布|服务器|日志|监控|环境|docker|nginx|运维|容器/iu.test(text)) {
    return "ops";
  }

  return "general";
}

/** 任务分析类型到能力的映射。 */
function capabilityFromTaskType(
  analysis: CapabilityTaskAnalysis | undefined,
): CapabilityId | undefined {
  const id = analysis?.taskType?.id;
  const name = analysis?.taskType?.name;

  switch (id) {
    case "coding":
      return "code.dev";
    case "writing":
      return "doc.process";
    case "research":
      return "research";
    case "ops":
      return "ops";
    case "data":
      return "data";
    case "other":
      return "general";
  }

  if (name === undefined) {
    return undefined;
  }

  if (/编码|开发|代码/u.test(name)) {
    return "code.dev";
  }

  if (/文档|写作|文案/u.test(name)) {
    return "doc.process";
  }

  if (/研究|分析/u.test(name)) {
    return "research";
  }

  if (/运维|部署/u.test(name)) {
    return "ops";
  }

  if (/数据/u.test(name)) {
    return "data";
  }

  if (/通用/u.test(name)) {
    return "general";
  }

  return undefined;
}

/**
 * 推断一条任务需要的能力。
 *
 * 优先级：桌面/消息（只能自己做）→ 任务分析类型 → 文本关键词兜底。
 */
export function inferCapability(
  text: string,
  analysis?: CapabilityTaskAnalysis,
): CapabilityRequirement {
  const desktop = detectDesktopCapability(text);

  if (desktop !== undefined) {
    return {
      capability: desktop,
      reason:
        desktop === "im.send"
          ? "涉及向第三方发送即时消息，属于不可执行动作"
          : "需要观察或操作本机桌面界面，需由具备桌面操作能力的执行者完成",
    };
  }

  const fromAnalysis = capabilityFromTaskType(analysis);

  if (fromAnalysis !== undefined) {
    return {
      capability: fromAnalysis,
      reason: `任务分析类型：${analysis?.taskType?.name ?? analysis?.taskType?.id ?? "未知"}`,
      ...(analysis?.taskType?.id === undefined
        ? {}
        : { taskTypeId: analysis.taskType.id }),
    };
  }

  return {
    capability: inferCapabilityFromKeywords(text),
    reason: "按任务文本关键词推断",
  };
}

/** 判断能力是否只能由 Kotana 自己做。 */
export function isSelfCapability(capability: CapabilityId): boolean {
  return SELF_CAPABILITIES.has(capability);
}

/**
 * 按能力选择执行者。
 *
 * 只有声明了该能力、且当前可用、可真实调用、连接未失败的 agent 才能接活。
 * 没有候选时返回明确拒绝原因，绝不回退到未声明该能力的 dsh。
 */
export function selectCapabilityExecutor(
  requirement: CapabilityRequirement,
  candidates: readonly CapabilityCandidate[],
): CapabilitySelection {
  const capability = requirement.capability;

  if (isSelfCapability(capability)) {
    const self = EXECUTOR_CAPABILITIES.find((item) => item.id === "kotana");

    return {
      kind: "selected",
      capability,
      executor: {
        id: self?.id ?? "kotana",
        name: self?.name ?? "Kotana 自己做",
        kind: "self",
      },
    };
  }

  const declarations = EXECUTOR_CAPABILITIES.filter(
    (item) => item.kind === "agent" && item.capabilities.includes(capability),
  );
  const available = declarations.filter((item) =>
    isCandidateAvailable(item.id, candidates),
  );
  const preferred = declarations[0];

  if (available.length > 0) {
    const first = available[0];

    if (first !== undefined) {
      const candidate = candidates.find((item) => item.id === first.id);

      // 首选执行者不可用而后面还有同类候选时，记录降级原因。
      const fallbackReason =
        preferred !== undefined && preferred.id !== first.id
          ? buildFallbackReason(preferred, first, candidates)
          : undefined;

      return {
        kind: "selected",
        capability,
        executor: {
          id: first.id,
          name: candidate?.name ?? first.name,
          kind: "agent",
        },
        ...(fallbackReason === undefined || preferred === undefined
          ? {}
          : {
              preferred: {
                id: preferred.id,
                name: preferred.name,
                kind: "agent" as const,
              },
              fallbackReason,
            }),
      };
    }
  }

  return {
    kind: "refused",
    capability,
    reason: buildRefusalReason(capability, declarations, candidates),
  };
}

/** 降级原因：说明首选为什么没接单、实际由谁接单。 */
function buildFallbackReason(
  preferred: ExecutorCapabilityDeclaration,
  chosen: ExecutorCapabilityDeclaration,
  candidates: readonly CapabilityCandidate[],
): string {
  const preferredCandidate = candidates.find((item) => item.id === preferred.id);
  const state = candidateStateText(preferredCandidate);

  return `首选 ${preferred.name} ${state}，已切换到 ${chosen.name}。`;
}

/** 一个候选当前不能接活的原因；用于降级与拒绝文案。 */
function candidateStateText(candidate: CapabilityCandidate | undefined): string {
  if (candidate === undefined) {
    return "未检测到";
  }

  const healthState = candidate.health?.state;
  const healthHealthy = candidate.health?.healthy;

  if (healthState !== undefined && healthHealthy === false) {
    return healthStateText(healthState);
  }

  if (candidate.available !== true) {
    return "未安装";
  }

  if (candidate.connection?.status === "failed") {
    return "连接失败";
  }

  if (candidate.invokable !== true) {
    return "不可真实调用";
  }

  return "当前不可用";
}

/** 健康状态转成可读原因。 */
function healthStateText(state: string): string {
  switch (state) {
    case "not-installed":
      return "未安装";
    case "needs-login":
      return "已安装未登录";
    case "not-invokable":
      return "不可真实调用";
    case "version-incompatible":
      return "版本不兼容";
    case "error":
      return "探测失败";
    case "healthy":
      return "当前不可用";
    default:
      return "当前不可用";
  }
}

/** 候选 agent 是否真的能接活。 */
function isCandidateAvailable(
  id: string,
  candidates: readonly CapabilityCandidate[],
): boolean {
  const candidate = candidates.find((item) => item.id === id);

  return (
    candidate !== undefined &&
    candidate.kind === "cli" &&
    candidate.available === true &&
    candidate.invokable === true &&
    candidate.connection?.status !== "failed" &&
    candidate.health?.healthy !== false
  );
}

/** 生成可读的拒绝原因；明确指出缺的是哪个能力、谁还没接入。 */
function buildRefusalReason(
  capability: CapabilityId,
  declarations: readonly ExecutorCapabilityDeclaration[],
  candidates: readonly CapabilityCandidate[],
): string {
  const label = capabilityLabel(capability);
  const placeholder = declarations.filter(
    (item) =>
      item.placeholder === true &&
      candidates.every((candidate) => candidate.id !== item.id),
  );

  if (placeholder.length > 0) {
    const details = placeholder
      .map((item) =>
        item.note === undefined ? item.name : `${item.name}（${item.note}）`,
      )
      .join("、");

    return `当前没有可执行「${label}」的执行者：${details}。不会强行改派给其它执行者。`;
  }

  if (declarations.length === 0) {
    return `当前没有执行者声明「${label}」能力。不会强行改派给其它执行者。`;
  }

  const details = declarations
    .map((item) => {
      const candidate = candidates.find((entry) => entry.id === item.id);
      const state = candidateStateText(candidate);

      return `${item.name}（${state}）`;
    })
    .join("、");
  const actions = declarationActions(declarations, candidates);

  return `当前没有可执行的「${label}」执行者：${details}。${actions}不会强行改派给其它执行者。`;
}

/** 根据候选状态给出可行动的下一步；文案与 Agents 页入口一致。 */
function declarationActions(
  declarations: readonly ExecutorCapabilityDeclaration[],
  candidates: readonly CapabilityCandidate[],
): string {
  const needsLogin = declarations.some(
    (item) =>
      candidates.find((entry) => entry.id === item.id)?.health?.state ===
      "needs-login",
  );
  const needsUpgrade = declarations.some(
    (item) =>
      candidates.find((entry) => entry.id === item.id)?.health?.state ===
      "version-incompatible",
  );

  if (needsLogin) {
    return "请先到执行者页完成登录，再重试。";
  }

  if (needsUpgrade) {
    return "请先到执行者页升级到兼容版本，再重试。";
  }

  return "请先到执行者页安装或修复执行者，再重试。";
}

/** 执行者当前状态展示文本。 */
function executorStatus(
  declaration: ExecutorCapabilityDeclaration,
  candidates: readonly CapabilityCandidate[],
): string {
  if (declaration.kind === "self") {
    return "可用（结构化动作）";
  }

  const candidate = candidates.find((item) => item.id === declaration.id);

  if (candidate === undefined) {
    return declaration.placeholder === true ? "未注册" : "未检测到";
  }

  if (candidate.health?.healthy === false) {
    return healthStateText(candidate.health.state);
  }

  if (candidate.available !== true) {
    return "未安装";
  }

  if (candidate.connection?.status === "failed") {
    return "连接失败";
  }

  if (candidate.invokable !== true) {
    return "不可真实调用";
  }

  return "可用";
}

/**
 * 生成能力表，供 `/agents` 和文档展示。
 *
 * 同时显示专职能力、适用任务与当前状态，避免用户误以为未安装的执行者可用。
 */
export function formatCapabilityTable(
  candidates: readonly CapabilityCandidate[] = [],
): string {
  const lines = [
    "## 能力分工",
    "路由规则：简单确定动作由 Kotana 自己做；代码开发交给 dsh；文档处理交给豆包；",
    "删除、支付、代替你向他人发消息等动作直接阻断；没有执行者具备能力时明确拒绝，不会强行改派给其它执行者。",
  ];

  for (const declaration of EXECUTOR_CAPABILITIES) {
    const capabilities = declaration.capabilities
      .map((item) => capabilityLabel(item))
      .join("、");
    const tasks =
      declaration.taskTypes.length === 0
        ? ""
        : `；适用任务：${declaration.taskTypes.join("/")}`;
    const note =
      declaration.note === undefined ? "" : `（${declaration.note}）`;

    lines.push(
      `- ${declaration.name}：${capabilities}${tasks}；状态：${executorStatus(
        declaration,
        candidates,
      )}${note}`,
    );
  }

  return lines.join("\n");
}
