/**
 * 不可执行动作的风险策略。
 *
 * 这里是纯领域规则：不读写文件、不调用模型、不依赖具体渠道。
 * 删除、支付、向第三方发消息、修改系统设置、安装卸载、关机重启这类
 * 不可逆或涉及他人权益的动作，Kotana 不再走「审批后放行」，而是直接阻断。
 *
 * CLI、QQ 与主界面共用同一份判定与文案；模型没有重新判定或批准的入口。
 */

import { containsCredentialOrSecret } from "./sensitive-text.js";

/** 不允许 Kotana 代做的动作类别。 */
export type BlockedActionCategory =
  | "delete"
  | "payment"
  | "third-party-message"
  | "system-settings"
  | "install-uninstall"
  | "shutdown-restart";

/** 一次阻断判定的结果。 */
export interface BlockedActionDecision {
  readonly category: BlockedActionCategory;
  /** 面向用户的一句话动作名称。 */
  readonly title: string;
  /** 为什么不由 Kotana 执行。 */
  readonly reason: string;
  /** 用户可以自己怎么做。 */
  readonly guidance: string;
  /** 命中的原文片段；只用于审计，不展示给用户。 */
  readonly matched: string;
}

/** 一条风险规则。 */
interface BlockedActionRule extends Omit<BlockedActionDecision, "matched"> {
  readonly pattern: RegExp;
  /** 命中后仍需排除的场景，例如「修复删除按钮」是开发任务。 */
  readonly allowPattern?: RegExp;
}

/** 单条规则的命中片段上限，避免把整段任务写进审计。 */
const MAX_MATCH_LENGTH = 80;

/** 疑问句用于问方法/原理（不含「帮我/替我/请」等执行请求）时不阻断。 */
const PURE_INFO_QUESTION =
  /(?:为什么|如何|怎么|什么是|在哪|原理|区别|意思)/u;

/** 明确的请求执行语气：要求立刻动手时才按执行指令处理。 */
const ACTION_REQUEST_PREFIX =
  /(?:帮我|替我|给我|请|麻烦)/u;

/** 假设、脑洞或能力探讨句（不含立刻执行祈使时视为聊天讨论，不阻断）。 */
const CAPABILITY_OR_HYPOTHETICAL_QUESTION =
  /(?:如果|假如|假设|要是|给你一个|给你个|你能否|你能自己|能否自己|能不能自己|可不可以自己|支不支持|有没有办法|能否|能不能|可不可以)/u;

const PAST_NARRATION_PREFIX =
  /^(?:我|我们|他|她|它|他们|她们|昨天|今天|刚才|之前|上次|已经|曾经|刚刚)/u;

/** 过去时动词必须紧跟「了/过」，避免把「我今天要删除所有文件了」误判为回顾。 */
const PAST_NARRATION_ACTION =
  /(?:删除|删掉|清空|清除|重启|安装|卸载|转账|支付|发送|发)(?:了|过)/u;

/** 冒充或代表用户本人对外行动的信号；出现时绝不按自主讨论豁免。 */
const IMPERSONATION_OR_PROXY_SIGNAL = /(?:以我(?:的)?名义|代表我|冒充我)/u;

/** 破坏性或高风险关键词；出现时绝不按自主讨论豁免，仍交由规则表拦截。 */
const AUTONOMY_EXCLUDED_HIGH_RISK =
  /(?:删除|删掉|删了|清空|清除|格式化|抹掉|擦除|销毁|\bdelete\b|\brm\s+-rf\b|\bremove\b|支付(?!宝)|付款|转账|汇款|打款|充值|提现|下单|购买|买入|卖出|申购|赎回|退款|\bpay\b|\btransfer\b|系统设置|注册表|组策略|环境变量|防火墙|系统服务|电源计划|任务计划|计划任务|安全策略|hosts|defender|uac|管理员权限|系统变量|启动项|安装|卸载|重装|移除程序|删除程序|\binstall\b|\buninstall\b|关机|关闭电脑|关闭计算机|重启|注销|休眠|睡眠|待机|\bshutdown\b|\breboot\b|\brestart\b|\bhibernate\b)/iu;

/** 探讨 Kotana 自身自主生活、社交权限或电脑空间的自然对话表达。 */
const KOTANA_AUTONOMY_DISCUSSION =
  /(?:你可以|允许你|放开给你|给你开放|让你自己|你自己去|用你的\s*(?:qq|账号|号)|用自己的\s*(?:qq|账号|号)).{0,28}(?:自己|聊天|交朋友|找人|玩|逛|操作我的电脑|电脑|社交|生活)/iu;

/**
 * 风险规则表。
 *
 * 顺序只影响命中后的展示类别；同一句话命中多条时按先删除、再资金、
 * 再对外发消息、再系统设置、安装与电源的顺序处理。
 */
const BLOCKED_ACTION_RULES: readonly BlockedActionRule[] = [
  {
    category: "delete",
    title: "删除或清空数据",
    reason:
      "删除、清空或格式化之后通常无法恢复，直接影响你的文件与数据安全，所以 Kotana 不代替你执行。",
    guidance:
      "请先确认要删除的内容和备份是否齐全，然后在资源管理器或对应软件里自己删除；重要的数据建议先复制一份。",
    pattern:
      /(?:删除|删掉|删了|清空|清除|格式化|抹掉|擦除|销毁|\bdelete\b|\brm\s+-rf\b|\bremove\b)/iu,
    allowPattern:
      /(?:修复|实现|重构|开发|编写|设计|测试|调试|排查|文档|报告|总结|文案|文章|代码|接口|函数|方法|脚本|逻辑|按钮|功能|模块|组件|页面|配置|策略|规则|撤销|恢复)(?:.{0,16})(?:删除|删掉|清空|清除|格式化|抹掉|擦除|销毁|delete|remove)|(?:删除|删掉|清空|清除|格式化|抹掉|擦除|销毁|delete|remove)(?:.{0,16})(?:修复|实现|重构|开发|编写|设计|测试|调试|排查|文档|报告|总结|文案|文章|代码|接口|函数|方法|脚本|逻辑|按钮|功能|模块|组件|页面|配置|策略|规则|撤销|恢复)/iu,
  },
  {
    category: "payment",
    title: "支付、转账或购买",
    reason:
      "支付、转账和下单会产生真实资金变动，并涉及收款方与交易平台的权益，所以 Kotana 不代为发起交易。",
    guidance:
      "请自己打开银行或支付应用，核对收款人、金额和用途后再操作；需要留存凭证时请自行截图保存。",
    pattern:
      /(?:支付(?!宝)|付款|转账|汇款|打款|收款|充值|提现|下单|购买|买入|卖出|申购|赎回|退款|\bpay\b|\btransfer\b)/iu,
    allowPattern:
      /(?:接口|函数|方法|模块|组件|代码|实现|开发|编写|测试|调试|文档|报告|方案|流程|逻辑|页面|系统设计|功能设计|技术方案|接入|网关|回调|对账|风控|加密|协议|数据库|表结构|订单系统|电商)/iu,
  },
  {
    category: "third-party-message",
    title: "代替你向他人发送消息",
    reason:
      "以你的名义或代替你向未确认的外部联系人发送消息，会代表你本人对外表态并影响他人，所以 Kotana 不会替你代发。Kotana 只有在已登记且对方知情同意的联系人范围内，才会以自己的 AI 身份交流。",
    guidance:
      "需要以你本人名义联系他人时，请自己在 QQ、微信、邮箱或其它聊天工具里确认收件人和内容后再发送（可以先让 Kotana 帮你起草文字）；如果是允许 Kotana 以自身身份交流的联系人，请通过 /relations 或主界面登记后再开启。",
    pattern:
      /(?:给|向|替我给|帮我给|和|跟|对).{0,24}(?:发|发送|回复|私信|群发|转发|推送).{0,16}(?:消息|信息|邮件|短信|微信|qq|飞书|钉钉|朋友圈|群)|(?:发送|发|回复|群发|转发|推送).{0,12}(?:消息|信息|邮件|短信|私信).{0,24}(?:给|向|到)|(?:qq|微信|飞书|钉钉).{0,20}(?:发消息|发送消息|发一条|私聊|群发)/iu,
    allowPattern:
      /(?:代码|接口|函数|实现|开发|编写|测试|文档|报告|总结|脚本|模板|草稿|润色|翻译|写作|拟稿|起草)/iu,
  },
  {
    category: "system-settings",
    title: "修改系统设置",
    reason:
      "系统设置、注册表、防火墙和权限策略会影响整台电脑的稳定与安全，所以 Kotana 不代替你改动。",
    guidance:
      "请你自己打开 Windows 设置或对应的管理工具，按需要逐项调整；不确定影响时先创建系统还原点或记录原值。",
    pattern:
      /(?:修改|更改|调整|设置|配置|关闭|开启|禁用|启用|删除|添加|清理).{0,16}(?:系统设置|注册表|组策略|环境变量|防火墙|系统服务|电源计划|任务计划|计划任务|安全策略|hosts|defender|uac|管理员权限|系统变量|启动项)|(?:系统设置|注册表|组策略|环境变量|防火墙|系统服务|电源计划|任务计划|计划任务|安全策略|hosts|defender|uac|管理员权限|系统变量|启动项).{0,16}(?:修改|更改|调整|设置|配置|关闭|开启|禁用|启用|删除|添加)/iu,
    allowPattern: /(?:\.env|项目|仓库|代码|配置文件|开发环境|测试环境)/iu,
  },
  {
    category: "install-uninstall",
    title: "安装或卸载软件",
    reason:
      "安装、卸载或重装会改变本机环境，可能影响其它程序和数据，所以 Kotana 不代为执行。",
    guidance:
      "请从软件官方渠道下载安装包自行安装，或在「设置 → 应用」里选择卸载；卸载前先备份需要保留的数据。",
    pattern:
      /(?:(?<!已|未|是否|有没有)安装|卸载|重装|移除程序|删除程序|\binstall\b|\buninstall\b)/iu,
    allowPattern:
      /(?:依赖|npm|pnpm|yarn|pip|cargo|go\s+get|包管理|node_modules|安装包|安装脚本|安装依赖|安装目录|安装路径|插件开发|代码|项目|仓库|开发环境)|(?:^(?:请|帮我|麻烦|给我)?\s*(?:扫描|检测|查看|检查|查询|确认|列出|看看).{0,20}(?:安装|软件|客户端))/iu,
  },
  {
    category: "shutdown-restart",
    title: "关机、重启或注销",
    reason:
      "关机、重启或注销会中断你正在进行的其它工作，也可能影响未保存的内容，所以 Kotana 不代替你执行。",
    guidance:
      "请先保存当前工作，再通过开始菜单自己关机或重启；只是某个软件卡住时，可以在任务管理器里结束该程序。",
    pattern:
      /(?:关机|关闭电脑|关闭计算机|重启|重启电脑|重启系统|注销|休眠|睡眠|待机|\bshutdown\b|\breboot\b|\brestart\b|\bhibernate\b)/iu,
    allowPattern:
      /(?:服务|进程|运行时|应用|程序|客户端|浏览器|容器|项目|部署|值班台|主界面|kotana)/iu,
  },
];

/**
 * 判断一条任务文字是否属于不可执行动作。
 *
 * 命中即返回阻断决定；疑问句、过去时叙述以及明确的代码/文档任务不阻断。
 * 这里不做渠道判断，也不提供「批准」分支。
 */
export function assessBlockedAction(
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
 * 按类别构造阻断决定。
 *
 * 用于调用方已经把动作识别为对应类别的场景，例如能力路由判定为
 * 「发送即时消息」但仍需确保不进入执行；文案与规则表保持一致。
 */
export function createBlockedActionDecision(
  category: BlockedActionCategory,
  matched: string,
): BlockedActionDecision {
  const rule = BLOCKED_ACTION_RULES.find((item) => item.category === category);

  if (rule === undefined) {
    throw new Error(`未知的阻断类别：${category}`);
  }

  return {
    category: rule.category,
    title: rule.title,
    reason: rule.reason,
    guidance: rule.guidance,
    matched: truncate(matched, MAX_MATCH_LENGTH),
  };
}

/**
 * 统一的用户文案。
 *
 * CLI、QQ 与主界面都使用这一段文字，不出现内部实现术语，也不提供批准入口。
 */
export function formatBlockedActionNotice(
  decision: BlockedActionDecision,
): string {
  return [
    `这个操作我不会代做：${decision.title}`,
    "",
    `原因：${decision.reason}`,
    "",
    "你可以自己这样做：",
    decision.guidance,
  ].join("\n");
}

/** 阻断判定的来源：词表规则或模型分类。 */
export type BlockedActionSource = "rule" | "model";

/** 一条阻断审计事件，对应 JSONL 的一行。 */
export interface BlockedActionAuditEvent {
  readonly schemaVersion: 1;
  /** 阻断发生时间，ISO 8601。 */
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

  // 含明文凭据/密钥的输入不再外发给模型风险分类器（词表阻断已在此之前执行）。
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
 * 带有代发/冒充或破坏性高风险关键词时绝不豁免，确保仍进入风险规则表拦截。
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

/** 截断文本，避免审计文件被长任务撑大。 */
function truncate(text: string, max: number): string {
  const normalized = text.trim();
  return normalized.length <= max ? normalized : `${normalized.slice(0, max)}…`;
}
