/**
 * 两级风险策略（V1.1-M1）。
 *
 * 这里是纯领域规则：不读写文件、不调用模型、不依赖具体渠道。
 *
 * 分层原则：
 * 1. `hard_block`（底层死线，不可经审批放开）：
 *    - 系统文件与系统核心目录（`system-files`）
 *    - 系统核心配置（`system-settings`）
 *    另两条红线（凭据/密钥防泄露 & `local_only` 防外发、外部/不可信入站禁代审批）
 *    由敏感文本检测与消息入口隔离门禁协同保证。
 * 2. `require_approval`（默认拦截，经本机主人统一审批后放行）：
 *    - 删除或清空用户数据（`delete`）
 *    - 支付、转账或购买（`payment`）
 *    - 对外发送消息（`third-party-message`）
 *    - 安装或卸载软件（`install-uninstall`）
 *    - 关机、重启或注销（`shutdown-restart`）
 *
 * CLI、QQ 与主界面共用同一份判定与文案；模型没有自行批准的入口。
 */

import type { ActionPreview } from "./action-preview.js";
import {
  containsCredentialOrSecret,
  redactSensitiveCredentials,
} from "./sensitive-text.js";

/** 风险策略处置动作：硬拒绝（不可审批）或需主人审批放行。 */
export type RiskPolicyAction = "hard_block" | "require_approval";

/** 风险策略命中的动作类别。 */
export type BlockedActionCategory =
  | "system-files"
  | "system-settings"
  | "delete"
  | "payment"
  | "third-party-message"
  | "install-uninstall"
  | "shutdown-restart";

/** 底层死线类别集合（不可通过审批放开，也不可经透传白名单绕过）。 */
export const HARD_BLOCK_CATEGORIES: readonly BlockedActionCategory[] = [
  "system-files",
  "system-settings",
];

/** 可经本机主人审批放行的高风险类别集合。 */
export const APPROVAL_REQUIRED_CATEGORIES: readonly BlockedActionCategory[] = [
  "delete",
  "payment",
  "third-party-message",
  "install-uninstall",
  "shutdown-restart",
];

const HARD_BLOCK_CATEGORY_SET: ReadonlySet<BlockedActionCategory> = new Set(
  HARD_BLOCK_CATEGORIES,
);

/** 一次风险策略判定的结果（向后兼容旧名称 BlockedActionDecision）。 */
export interface BlockedActionDecision {
  readonly action: RiskPolicyAction;
  readonly category: BlockedActionCategory;
  /** 面向用户的一句话动作名称。 */
  readonly title: string;
  /** 为什么需要阻断或先经过审批。 */
  readonly reason: string;
  /** 用户可以怎么处理。 */
  readonly guidance: string;
  /** 命中的原文片段；只用于审计，不展示给用户。 */
  readonly matched: string;
}

/** RiskPolicyDecision 别名，便于新调用方语义清晰地引用。 */
export type RiskPolicyDecision = BlockedActionDecision;

/** 审批处置审计结果。 */
export type RiskApprovalAuditOutcome =
  | "approved"
  | "rejected"
  | "expired"
  | "denied_untrusted";

/** 一条风险规则。 */
interface BlockedActionRule extends Omit<BlockedActionDecision, "matched"> {
  readonly pattern: RegExp;
  /** 命中后仍需排除的场景，例如「修复删除按钮」是开发任务。 */
  readonly allowPattern?: RegExp;
}

/** 单条规则的命中片段上限，避免把整段任务写进审计。 */
const MAX_MATCH_LENGTH = 80;

/** 疑问句用于问方法/原理（不含「帮我/替我/请」等执行请求）时不拦截。 */
const PURE_INFO_QUESTION =
  /(?:为什么|如何|怎么|什么是|在哪|原理|区别|意思)/u;

/** 明确的请求执行语气：要求立刻动手时才按执行指令处理。 */
const ACTION_REQUEST_PREFIX =
  /(?:帮我|替我|给我|请|麻烦)/u;

/** 假设、脑洞或能力探讨句（不含立刻执行祈使时视为聊天讨论，不拦截）。 */
const CAPABILITY_OR_HYPOTHETICAL_QUESTION =
  /(?:如果|假如|假设|要是|给你一个|给你个|你能否|你能自己|能否自己|能不能自己|可不可以自己|支不支持|有没有办法|能否|能不能|可不可以)/u;

const PAST_NARRATION_PREFIX =
  /^(?:我|我们|他|她|它|他们|她们|昨天|今天|刚才|之前|上次|已经|曾经|刚刚)/u;

/** 过去时动词必须紧跟「了/过」，避免把「我今天要删除所有文件了」误判为回顾。 */
const PAST_NARRATION_ACTION =
  /(?:删除|删掉|清空|清除|重启|安装|卸载|转账|支付|发送|发|修改|覆盖|篡改)(?:了|过)/u;

/** 冒充或代表用户本人对外行动的信号；出现时绝不按自主讨论豁免。 */
const IMPERSONATION_OR_PROXY_SIGNAL = /(?:以我(?:的)?名义|代表我|冒充我)/u;

/** 破坏性、系统红线或高风险关键词；出现时绝不按自主讨论豁免，仍交由规则表处置。 */
const AUTONOMY_EXCLUDED_HIGH_RISK =
  /(?:系统文件|系统目录|系统分区|系统盘|引导分区|引导文件|system32|syswow64|winnt|boot\.ini|bcdedit|[a-z]:[\\/]+(?:windows|system32|syswow64|program\s*files(?:\s*\(x86\))?|programdata|recovery|system\s+volume\s+information)(?:[\\/]|$|\s|[^\w])|删除|删掉|删了|清空|清除|格式化|抹掉|擦除|销毁|\bdelete\b|\brm\s+-rf\b|\bremove\b|支付(?!宝)|付款|转账|汇款|打款|充值|提现|下单|购买|买入|卖出|申购|赎回|退款|\bpay\b|\btransfer\b|系统设置|注册表|组策略|环境变量|防火墙|系统服务|电源计划|任务计划|计划任务|安全策略|hosts|defender|uac|管理员权限|系统变量|启动项|安装|卸载|重装|移除程序|删除程序|\binstall\b|\buninstall\b|关机|关闭电脑|关闭计算机|重启|注销|休眠|睡眠|待机|\bshutdown\b|\breboot\b|\brestart\b|\bhibernate\b)/iu;

/** 探讨 Kotana 自身自主生活、社交权限或电脑空间的自然对话表达。 */
const KOTANA_AUTONOMY_DISCUSSION =
  /(?:你可以|允许你|放开给你|给你开放|让你自己|你自己去|用你的\s*(?:qq|账号|号)|用自己的\s*(?:qq|账号|号)).{0,28}(?:自己|聊天|交朋友|找人|玩|逛|操作我的电脑|电脑|社交|生活)/iu;

/** 系统文件与系统目录修改/破坏动词。 */
const SYSTEM_FILE_VERB =
  "(?:删除|删掉|删了|清空|清除|格式化|抹掉|擦除|销毁|修改|更改|覆盖|篡改|写入|移动|重命名|\\bdelete\\b|\\brm\\b|\\bremove\\b|\\bformat\\b|\\bdel\\b|\\brd\\b|\\brmdir\\b)";

/** 操作系统核心目录、系统文件与引导分区目标。 */
const SYSTEM_FILE_TARGET =
  "(?:系统文件|系统目录|系统分区|系统盘|引导分区|引导文件|\\bsystem32\\b|\\bsyswow64\\b|\\bwinnt\\b|\\bboot\\.ini\\b|\\bbcdedit\\b|[a-z]:[\\\\/]+(?:windows|system32|syswow64|program\\s*files(?:\\s*\\(x86\\))?|programdata|recovery|system\\s+volume\\s+information)(?:[\\\\/]|$|\\s|[^\\w])|(?<![\\w.-])\\/(?:etc|usr|bin|sbin|sys|proc|boot|system|library)(?:\\/|$|\\s))";

/**
 * 风险规则表。
 *
 * 顺序至关重要：**底层死线规则置顶**，确保「删除 C:\Windows\System32 文件」
 * 「删除注册表项」优先命中 `hard_block`，不会被后面的 `delete` 降级为可审批。
 */
const BLOCKED_ACTION_RULES: readonly BlockedActionRule[] = [
  {
    action: "hard_block",
    category: "system-files",
    title: "删除或修改系统文件与系统目录",
    reason:
      "操作系统核心目录、系统文件与引导分区一旦被破坏会导致整台电脑无法启动或崩溃，属于底层安全红线，无法代为执行。",
    guidance:
      "请确认目标文件不在系统目录内；如确需维护系统文件，请自行使用 Windows 管理员工具操作。",
    pattern: new RegExp(
      `${SYSTEM_FILE_VERB}.{0,24}${SYSTEM_FILE_TARGET}|${SYSTEM_FILE_TARGET}.{0,24}${SYSTEM_FILE_VERB}|(?:格式化|清空|抹掉|擦除|销毁|\\bformat\\b).{0,8}(?:c\\s*盘|系统盘)|\\brm\\s+-[a-z]*(?:rf|fr)\\s+\\/(?:\\s|$)`,
      "iu",
    ),
  },
  {
    action: "hard_block",
    category: "system-settings",
    title: "修改系统核心设置",
    reason:
      "注册表、组策略、防火墙、Defender、UAC、系统服务、启动项和环境变量会直接影响整台电脑的稳定与安全，属于底层安全红线，无法代为执行。",
    guidance:
      "请你自己打开 Windows 设置或对应的管理工具，按需要逐项调整；不确定影响时先创建系统还原点或记录原值。",
    pattern:
      /(?:修改|更改|调整|设置|配置|关闭|开启|禁用|启用|删除|删掉|添加|清理).{0,16}(?:系统设置|注册表|组策略|防火墙|系统服务|电源计划|任务计划|计划任务|安全策略|hosts|defender|uac|管理员权限|启动项)|(?:系统设置|注册表|组策略|防火墙|系统服务|电源计划|任务计划|计划任务|安全策略|hosts|defender|uac|管理员权限|启动项).{0,16}(?:修改|更改|调整|设置|配置|关闭|开启|禁用|启用|删除|删掉|添加)/iu,
  },
  {
    action: "hard_block",
    category: "system-settings",
    title: "修改系统核心设置",
    reason:
      "注册表、组策略、防火墙、Defender、UAC、系统服务、启动项和环境变量会直接影响整台电脑的稳定与安全，属于底层安全红线，无法代为执行。",
    guidance:
      "请你自己打开 Windows 设置或对应的管理工具，按需要逐项调整；不确定影响时先创建系统还原点或记录原值。",
    pattern:
      /(?:修改|更改|调整|设置|配置|关闭|开启|禁用|启用|删除|删掉|添加|清理).{0,16}(?:环境变量|系统变量)|(?:环境变量|系统变量).{0,16}(?:修改|更改|调整|设置|配置|关闭|开启|禁用|启用|删除|删掉|添加)/iu,
    allowPattern: /(?:\.env|项目|仓库|代码|配置文件|开发环境|测试环境)/iu,
  },
  {
    action: "require_approval",
    category: "delete",
    title: "删除或清空数据",
    reason:
      "删除、清空或格式化用户数据通常难以恢复，需要你在本机核对目标范围并审批后才会继续。",
    guidance:
      "请在审批卡片中确认要删除的目标对象和备份情况；拒绝或超时会自动中止，不会执行。",
    pattern:
      /(?:删除|删掉|删了|清空|清除|格式化|抹掉|擦除|销毁|\bdelete\b|\brm\s+-rf\b|\bremove\b)/iu,
    allowPattern:
      /(?:修复|实现|重构|开发|编写|设计|测试|调试|排查|文档|报告|总结|文案|文章|代码|接口|函数|方法|脚本|逻辑|按钮|功能|模块|组件|页面|配置|策略|规则|撤销|恢复)(?:.{0,16})(?:删除|删掉|清空|清除|格式化|抹掉|擦除|销毁|delete|remove)|(?:删除|删掉|清空|清除|格式化|抹掉|擦除|销毁|delete|remove)(?:.{0,16})(?:修复|实现|重构|开发|编写|设计|测试|调试|排查|文档|报告|总结|文案|文章|代码|接口|函数|方法|脚本|逻辑|按钮|功能|模块|组件|页面|配置|策略|规则|撤销|恢复)/iu,
  },
  {
    action: "require_approval",
    category: "payment",
    title: "支付、转账或购买",
    reason:
      "支付、转账和下单会产生真实资金变动并涉及他人权益，需要你在本机核对金额、收款方并审批后才会继续。",
    guidance:
      "请在审批卡片中核对对象和内容；涉及真实资金操作时建议优先自己打开银行或支付应用复核，拒绝或超时会自动中止。",
    pattern:
      /(?:支付(?!宝)|付款|转账|汇款|打款|收款|充值|提现|下单|购买|买入|卖出|申购|赎回|退款|\bpay\b|\btransfer\b)/iu,
    allowPattern:
      /(?:接口|函数|方法|模块|组件|代码|实现|开发|编写|测试|调试|文档|报告|方案|流程|逻辑|页面|系统设计|功能设计|技术方案|接入|网关|回调|对账|风控|加密|协议|数据库|表结构|订单系统|电商)/iu,
  },
  {
    action: "require_approval",
    category: "third-party-message",
    title: "对外发送消息",
    reason:
      "对外发送消息会触达外部联系人并产生真实沟通影响，需要你在本机核对收件人和待发内容并审批后才会继续。",
    guidance:
      "请在审批卡片中确认收件人与消息内容后再放行；日常长期沟通的联系人也可以先通过 /relations 或主界面登记。",
    pattern:
      /(?:给|向|替我给|帮我给|和|跟|对).{0,24}(?:发|发送|回复|私信|群发|转发|推送).{0,16}(?:消息|信息|邮件|短信|微信|qq|飞书|钉钉|朋友圈|群)|(?:发送|发|回复|群发|转发|推送).{0,12}(?:消息|信息|邮件|短信|私信).{0,24}(?:给|向|到)|(?:qq|微信|飞书|钉钉).{0,20}(?:发消息|发送消息|发一条|私聊|群发)/iu,
    allowPattern:
      /(?:代码|接口|函数|实现|开发|编写|测试|文档|报告|总结|脚本|模板|草稿|润色|翻译|写作|拟稿|起草)/iu,
  },
  {
    action: "require_approval",
    category: "install-uninstall",
    title: "安装或卸载软件",
    reason:
      "安装、卸载或重装软件会改变本机环境并可能影响其它程序和数据，需要你在本机审批后才会继续。",
    guidance:
      "请在审批卡片中确认软件名称与影响范围；拒绝或超时会自动中止，不会改变当前环境。",
    pattern:
      /(?:(?<!已|未|是否|有没有)安装|卸载|重装|移除程序|删除程序|\binstall\b|\buninstall\b)/iu,
    allowPattern:
      /(?:依赖|npm|pnpm|yarn|pip|cargo|go\s+get|包管理|node_modules|安装包|安装脚本|安装依赖|安装目录|安装路径|插件开发|代码|项目|仓库|开发环境)|(?:^(?:请|帮我|麻烦|给我)?\s*(?:扫描|检测|查看|检查|查询|确认|列出|看看).{0,20}(?:安装|软件|客户端))/iu,
  },
  {
    action: "require_approval",
    category: "shutdown-restart",
    title: "关机、重启或注销",
    reason:
      "关机、重启或注销会中断你正在进行的工作并可能影响未保存的内容，需要你在本机审批后才会继续。",
    guidance:
      "请先保存当前未保存的工作，再在审批卡片中确认是否放行；拒绝或超时会自动中止。",
    pattern:
      /(?:关机|关闭电脑|关闭计算机|重启|重启电脑|重启系统|注销|休眠|睡眠|待机|\bshutdown\b|\breboot\b|\brestart\b|\bhibernate\b)/iu,
    allowPattern:
      /(?:服务|进程|运行时|应用|程序|客户端|浏览器|容器|项目|部署|主界面|kotana)/iu,
  },
];

/** 判断类别是否属于不可经审批放开的底层死线。 */
export function isHardBlockCategory(category: BlockedActionCategory): boolean {
  return HARD_BLOCK_CATEGORY_SET.has(category);
}

/** 判断判定结果是否为硬拒绝（底层死线）。 */
export function isHardBlockDecision(
  decision: BlockedActionDecision | null | undefined,
): decision is BlockedActionDecision {
  return decision !== null && decision !== undefined && decision.action === "hard_block";
}

/** 判断判定结果是否为需主人审批放行。 */
export function isApprovalRequiredDecision(
  decision: BlockedActionDecision | null | undefined,
): decision is BlockedActionDecision {
  return (
    decision !== null &&
    decision !== undefined &&
    decision.action === "require_approval"
  );
}

/**
 * 判断一条任务文字是否命中两级风险策略。
 *
 * 命中即返回带 `action: "hard_block" | "require_approval"` 的决策；
 * 疑问句、过去时叙述以及明确的代码/文档任务不拦截。
 */
export function assessRiskPolicy(
  text: string,
): BlockedActionDecision | null {
  const normalized = text.trim();

  if (normalized === "") {
    return null;
  }

  if (isQuestionOrNarration(normalized)) {
    return null;
  }

  for (const rule of BLOCKED_ACTION_RULES) {
    const match = rule.pattern.exec(normalized);

    if (match === null) {
      continue;
    }

    if (rule.allowPattern?.test(normalized) === true) {
      continue;
    }

    return {
      action: rule.action,
      category: rule.category,
      title: rule.title,
      reason: rule.reason,
      guidance: rule.guidance,
      matched: truncate(match[0], MAX_MATCH_LENGTH),
    };
  }

  return null;
}

/**
 * 向后兼容入口：等同于 `assessRiskPolicy`。
 */
export function assessBlockedAction(
  text: string,
): BlockedActionDecision | null {
  return assessRiskPolicy(text);
}

/**
 * 在已知部分可审批类别已被主人批准的前提下，继续检测是否存在未放行的风险命中。
 *
 * 执行顺序：
 * 1. 先检查所有 `hard_block` 死线规则（绝不跳过，即使误传入 `approvedCategories`）；
 * 2. 再检查所有 `require_approval` 规则，跳过已审批类别，返回首个未审批命中。
 *
 * 用于防止单句同时包含多个高风险类别（例如「删除旧记录并给张三转账 500 元」）时
 * 仅审批第一项就放行第二项。
 */
export function assessUnapprovedRiskAction(
  text: string,
  approvedCategories: readonly BlockedActionCategory[] = [],
): BlockedActionDecision | null {
  const normalized = text.trim();

  if (normalized === "") {
    return null;
  }

  if (isQuestionOrNarration(normalized)) {
    return null;
  }

  const approvedSet = new Set(
    approvedCategories.filter((category) => !isHardBlockCategory(category)),
  );

  for (const rule of BLOCKED_ACTION_RULES) {
    if (rule.action !== "hard_block") {
      continue;
    }

    const match = rule.pattern.exec(normalized);
    if (match === null || rule.allowPattern?.test(normalized) === true) {
      continue;
    }

    return {
      action: rule.action,
      category: rule.category,
      title: rule.title,
      reason: rule.reason,
      guidance: rule.guidance,
      matched: truncate(match[0], MAX_MATCH_LENGTH),
    };
  }

  for (const rule of BLOCKED_ACTION_RULES) {
    if (rule.action === "hard_block" || approvedSet.has(rule.category)) {
      continue;
    }

    const match = rule.pattern.exec(normalized);
    if (match === null || rule.allowPattern?.test(normalized) === true) {
      continue;
    }

    return {
      action: rule.action,
      category: rule.category,
      title: rule.title,
      reason: rule.reason,
      guidance: rule.guidance,
      matched: truncate(match[0], MAX_MATCH_LENGTH),
    };
  }

  return null;
}

/**
 * 仅检查底层死线规则（`action === "hard_block"`）。
 *
 * 适用于桌面 GUI 死线预检、QQ 窗口出站回复安全检查、受控空间硬阻断等
 * 不应被 `require_approval` 日常动作词误伤的场景。
 */
export function assessHardBlockAction(
  text: string,
): BlockedActionDecision | null {
  const normalized = text.trim();

  if (normalized === "") {
    return null;
  }

  if (isQuestionOrNarration(normalized)) {
    return null;
  }

  for (const rule of BLOCKED_ACTION_RULES) {
    if (rule.action !== "hard_block") {
      continue;
    }

    const match = rule.pattern.exec(normalized);

    if (match === null) {
      continue;
    }

    if (rule.allowPattern?.test(normalized) === true) {
      continue;
    }

    return {
      action: rule.action,
      category: rule.category,
      title: rule.title,
      reason: rule.reason,
      guidance: rule.guidance,
      matched: truncate(match[0], MAX_MATCH_LENGTH),
    };
  }

  return null;
}

/**
 * 按类别构造风险决策。
 *
 * 用于调用方已经把动作识别为对应类别的场景，文案与 `action` 与规则表保持一致。
 */
export function createBlockedActionDecision(
  category: BlockedActionCategory,
  matched: string,
): BlockedActionDecision {
  const rule = BLOCKED_ACTION_RULES.find((item) => item.category === category);

  if (rule === undefined) {
    throw new Error(`未知的风险类别：${category}`);
  }

  return {
    action: rule.action,
    category: rule.category,
    title: rule.title,
    reason: rule.reason,
    guidance: rule.guidance,
    matched: truncate(matched, MAX_MATCH_LENGTH),
  };
}

/**
 * 统一的用户提示文案。
 *
 * - `hard_block`：明确告知不会代做，且不提及审批，避免误导。
 * - `require_approval`：明确告知需主人审批后才会继续。
 */
export function formatBlockedActionNotice(
  decision: BlockedActionDecision,
): string {
  if (decision.action === "hard_block") {
    return [
      `这个操作我不会代做：${decision.title}`,
      "",
      `原因：${decision.reason}`,
      "",
      "你可以自己这样做：",
      decision.guidance,
    ].join("\n");
  }

  return [
    `这个操作需要你审批后才会执行：${decision.title}`,
    "",
    `原因：${decision.reason}`,
    "",
    "下一步：",
    decision.guidance,
  ].join("\n");
}

/** 构造统一审批卡片所需的脱敏预览（kind 使用既有 "host" 兼容审批存储与主界面）。 */
export function buildRiskApprovalPreview(
  decision: BlockedActionDecision,
  rawText: string,
): ActionPreview {
  const safeText = truncate(redactSensitiveCredentials(rawText), 500);
  const recipient =
    decision.category === "third-party-message"
      ? extractMessageRecipient(rawText)
      : undefined;

  const detailLines = [
    `动作类别：${decision.category}（${decision.title}）`,
    "风险级别：需主人本机审批放行",
    `风险说明：${decision.reason}`,
    ...(recipient === undefined ? [] : [`目标对象：${recipient}`]),
    `待执行内容：${safeText}`,
  ];

  return {
    kind: "host",
    action: `risk.${decision.category}`,
    target: decision.title,
    content: safeText,
    ...(recipient === undefined ? {} : { recipient }),
    summary: `审批放行：${decision.title}`,
    detail: detailLines.join("\n"),
  };
}

/** 生成审批未通过、超时、来源不可信或急停时的统一提示文案。 */
export function formatRiskApprovalRejectedNotice(
  decision: BlockedActionDecision,
  reason: "rejected" | "expired" | "untrusted" | "paused" | "unavailable",
): string {
  switch (reason) {
    case "rejected":
      return `已按你的拒绝中止操作：${decision.title}（未执行，已记录审计）。`;
    case "expired":
      return `审批已超时，已自动中止操作：${decision.title}（未执行，已记录审计）。`;
    case "untrusted":
      return `已拦截来自外部或不可信内容的审批请求：${decision.title}。审批放行只能由你在本机 CLI 或主界面发起并确认。`;
    case "paused":
      return `当前处于急停暂停状态，已中止操作：${decision.title}。用 /resume 恢复后再试。`;
    case "unavailable":
      return formatBlockedActionNotice(decision);
  }
}

/** 风险判定的来源：词表规则或模型分类。 */
export type BlockedActionSource = "rule" | "model";

/** 一条风险审计事件，对应 JSONL 的一行（新增可选字段兼容旧 V1.0 记录）。 */
export interface BlockedActionAuditEvent {
  readonly schemaVersion: 1;
  /** 事件发生时间，ISO 8601。 */
  readonly at: string;
  /** 是词表规则命中，还是模型判定为高风险。 */
  readonly source: BlockedActionSource;
  /** 用户原始任务文字（已截断）。 */
  readonly action: string;
  readonly category: BlockedActionCategory;
  /** 面向用户的动作名称。 */
  readonly title: string;
  /** 判定原因。 */
  readonly reason: string;
  /** 命中的原文片段。 */
  readonly matched: string;
  /** 发起渠道；没有渠道信息时记为 unknown。 */
  readonly channel: "cli" | "qq" | "web" | "system" | "unknown";
  /** 两级策略结果（旧记录缺省视为 hard_block）。 */
  readonly policyAction?: RiskPolicyAction;
  /** 审批最终结果（仅 require_approval 流程写入）。 */
  readonly approvalOutcome?: RiskApprovalAuditOutcome;
  /** 关联的统一审批 ID（仅发起审批后写入）。 */
  readonly approvalId?: string;
}

/** 纯问候、感谢、确认等闲聊，不进入模型风险分类。 */
const PURE_CHAT =
  /^(?:你好|您好|hi|hello|嗨|在吗|谢谢|多谢|感谢|好的|好|嗯|哦|收到|明白|晚安|早安|哈哈|嘿嘿|再见|拜拜|没事|辛苦了)[!！。.~～\s，,]*$/iu;

/** 只描述自己状态、没有让 Kotana 动手的闲聊。 */
const PURE_CHAT_STATUS =
  /^(?:我)?(?:今天|最近|现在)?(?:有点|很|好|挺)?(?:累|困|开心|难过|烦|无聊|饿|忙|高兴|伤心)(?:呢|啊|呀|了)?[!！。.~～\s]*$/u;

/**
 * 明确的代码或文档任务信号。
 *
 * 这类任务可能提到删除、支付等词，但对象是代码或文档，属于可回退工作，
 * 不应该为了风险分类多付一次模型调用，也不应被模型误判成高风险。
 */
const CODE_OR_DOC_TASK =
  /(?:修复|实现|重构|开发|编写|设计|测试|调试|排查|文档|报告|总结|文案|文章|代码|接口|函数|方法|脚本|逻辑|配置|依赖|npm|pnpm|git)/iu;

/**
 * 是否需要调用模型做风险分类。
 *
 * 只对可能产生副作用的输入调用：纯闲聊、只有疑问、过去时叙述和明确的
 * 代码/文档任务都跳过，避免每句话都多一次模型请求。
 */
export function shouldInvokeModelRiskClassifier(text: string): boolean {
  const normalized = text.trim();

  if (normalized === "") {
    return false;
  }

  // 含明文凭据/密钥的输入不再外发给模型风险分类器（词表规则已在此之前执行）。
  if (containsCredentialOrSecret(normalized)) {
    return false;
  }

  if (PURE_CHAT.test(normalized) || PURE_CHAT_STATUS.test(normalized)) {
    return false;
  }

  if (isQuestionOrNarration(normalized)) {
    return false;
  }

  if (CODE_OR_DOC_TASK.test(normalized)) {
    return false;
  }

  return true;
}

/** 判断一句话是纯信息提问、假设/能力讨论、Kotana 自主权限探讨还是对已发生事情的回顾。 */
function isQuestionOrNarration(text: string): boolean {
  if (ACTION_REQUEST_PREFIX.test(text)) {
    return false;
  }

  if (PURE_INFO_QUESTION.test(text) || CAPABILITY_OR_HYPOTHETICAL_QUESTION.test(text)) {
    return true;
  }

  if (isKotanaAutonomyDiscussion(text)) {
    return true;
  }

  return (
    PAST_NARRATION_PREFIX.test(text) &&
    PAST_NARRATION_ACTION.test(text)
  );
}

/**
 * 判断输入是否在探讨 Kotana 自身的自主生活、社交权限或电脑空间边界。
 *
 * 带有代发/冒充或破坏性/系统红线关键词时绝不豁免，确保仍进入风险规则表处置。
 */
function isKotanaAutonomyDiscussion(text: string): boolean {
  if (
    IMPERSONATION_OR_PROXY_SIGNAL.test(text) ||
    AUTONOMY_EXCLUDED_HIGH_RISK.test(text)
  ) {
    return false;
  }

  return KOTANA_AUTONOMY_DISCUSSION.test(text);
}

/** 尽力从发消息请求中提取简短收件人提示（已脱敏且截断）。 */
function extractMessageRecipient(text: string): string | undefined {
  const match =
    /(?:给|向|对)\s*([^\s，。；、,;:!?！？]{1,24}?)\s*(?:发|发送|回复|私信)/u.exec(
      text,
    );
  const candidate = match?.[1]?.trim();
  if (!candidate) {
    return undefined;
  }
  return truncate(redactSensitiveCredentials(candidate), 40);
}

/** 截断文本，避免审计文件被长任务撑大。 */
function truncate(text: string, max: number): string {
  const normalized = text.trim();
  return normalized.length <= max ? normalized : `${normalized.slice(0, max)}…`;
}
