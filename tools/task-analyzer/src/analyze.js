/** 任务类型定义：按关键词命中最多的类型作为主类型。 */
const TASK_TYPES = [
  {
    id: "coding",
    name: "编码实现",
    role: "执行工程师",
    keywords: [
      "代码",
      "实现",
      "修复",
      "bug",
      "报错",
      "异常",
      "接口",
      "函数",
      "重构",
      "测试",
      "前端",
      "后端",
      "页面",
      "组件",
      "脚本",
      "面板",
      "设置",
      "界面",
      "交互",
      "主题",
      "快捷键",
      "按钮",
      "弹窗",
      "存储",
      "桌面端",
      "客户端",
      "切换",
      "typescript",
      "javascript",
      "node",
      "react",
      "vue",
      "python",
      "java",
      "sql",
      "数据库",
    ],
  },
  {
    id: "writing",
    name: "文档写作",
    role: "文档写作",
    keywords: [
      "文档",
      "readme",
      "说明",
      "文案",
      "报告",
      "总结",
      "邮件",
      "撰写",
      "写一篇",
      "措辞",
      "润色",
      "翻译",
    ],
  },
  {
    id: "research",
    name: "研究分析",
    role: "研究分析",
    keywords: [
      "调研",
      "研究",
      "对比",
      "比较",
      "分析",
      "资料",
      "搜索",
      "查一下",
      "评估",
      "方案",
      "选型",
      "竞品",
    ],
  },
  {
    id: "ops",
    name: "运维部署",
    role: "运维部署",
    keywords: [
      "部署",
      "上线",
      "发布",
      "服务器",
      "日志",
      "监控",
      "环境",
      "docker",
      "nginx",
      "运维",
      "容器",
      "端口",
      "证书",
    ],
  },
  {
    id: "data",
    name: "数据处理",
    role: "数据分析",
    keywords: ["数据", "统计", "报表", "图表", "清洗", "excel", "csv", "指标", "趋势"],
  },
];

/** 没有命中任何类型时的兜底。 */
const OTHER_TYPE = {
  id: "other",
  name: "通用任务",
  role: "通用执行",
  keywords: [],
};

/** 技能识别规则。 */
const SKILL_RULES = [
  { name: "架构", keywords: ["架构", "重构", "迁移", "并发", "性能", "扩展性"] },
  { name: "前端", keywords: ["前端", "页面", "组件", "react", "vue", "css", "html"] },
  { name: "后端", keywords: ["后端", "接口", "api", "服务端", "node", "python", "java"] },
  {
    name: "存储",
    keywords: ["存储", "本地存储", "localstorage", "缓存", "redis", "session"],
  },
  { name: "数据库", keywords: ["数据库", "sql", "表结构", "查询"] },
  {
    name: "UI",
    keywords: ["ui", "面板", "界面", "交互", "主题", "快捷键", "按钮", "弹窗", "桌面端", "客户端"],
  },
  { name: "调试", keywords: ["bug", "报错", "异常", "修复", "日志"] },
  { name: "测试", keywords: ["测试", "用例", "回归"] },
  { name: "文档", keywords: ["文档", "readme", "说明", "报告", "文案", "截图", "常见问题", "faq"] },
  { name: "运维", keywords: ["部署", "上线", "服务器", "docker", "nginx", "环境"] },
  { name: "数据", keywords: ["数据", "统计", "报表", "图表", "excel", "csv"] },
  { name: "研究", keywords: ["调研", "研究", "对比", "比较", "选型", "竞品"] },
];

/** 多步骤/多交付物信号词。 */
const MULTI_STEP_SIGNALS = ["并", "以及", "同时", "支持", "包含", "分别", "然后", "再"];

/** 多步骤/多交付物的分隔符。 */
const MULTI_STEP_SEPARATORS = ["、", "，", ",", "；", ";"];

/** 明确的动作词（用于判断文本是否包含可执行任务意图）。 */
const ACTION_VERB_PATTERN =
  /打开|启动|运行|执行|写|编写|实现|修复|修改|重构|创建|新建|生成|整理|清理|总结|汇总|翻译|润色|分析|调研|对比|检查|测试|部署|备份|导出|打包|下载|转换|计算|统计|处理/u;

/** 纯键值数据项（如 `qq:3908296207`、`id=1001`）。 */
const PURE_KV_ENTRY_PATTERN =
  /^[a-zA-Z0-9_\u4e00-\u9fff.-]{1,24}\s*[:=：]\s*\S+$/u;

/** 高复杂度信号词。 */
const COMPLEXITY_SIGNALS = [
  "架构",
  "重构",
  "迁移",
  "并发",
  "性能",
  "安全",
  "跨端",
  "从零",
  "整个",
  "系统",
  "上线",
  "多个模块",
  "数据库设计",
];

/** 各任务类型的验收建议。 */
const ACCEPTANCE_BY_TYPE = {
  coding: ["目标功能可以复现验证", "相关测试或构建通过"],
  writing: ["内容完整且符合目标读者", "没有明显事实或格式错误"],
  research: ["给出明确结论和依据来源", "覆盖关键对比维度"],
  ops: ["变更后服务状态验证通过", "保留可回滚方案"],
  data: ["数据口径和来源明确", "结果可以复核"],
  other: ["产出符合任务描述", "结果可以人工验收"],
};

/**
 * 分析一段派活文本。
 *
 * 纯规则实现：不访问网络、不调用模型，结果是确定性的。
 *
 * @param {string} text 任务文本。
 * @param {{ now?: () => string }} [options]
 * @returns {object}
 */
export function analyzeTask(text, options = {}) {
  if (typeof text !== "string" || text.trim() === "") {
    const err = new Error("任务文本不能为空");
    err.code = "EMPTY_TASK_TEXT";
    throw err;
  }

  const normalized = text.toLowerCase();
  const { type, matchedTypeKeywords } = detectTaskType(normalized);
  const { skills, matchedSkillKeywords } = detectSkills(normalized);
  const complexity = detectComplexity(text, matchedTypeKeywords.length, skills);
  const actionable =
    (matchedTypeKeywords.length > 0 ||
      skills.length > 0 ||
      ACTION_VERB_PATTERN.test(text)) &&
    !isPureKvPayload(text);
  const keywords = unique([...matchedTypeKeywords, ...matchedSkillKeywords]).slice(0, 8);
  const risks = buildRisks({ text, type, complexity, actionable });
  const acceptanceCriteria = ACCEPTANCE_BY_TYPE[type.id] ?? ACCEPTANCE_BY_TYPE.other;

  return {
    schemaVersion: 1,
    analyzedAt: options.now === undefined ? new Date().toISOString() : options.now(),
    summary: summarize(text),
    taskType: { id: type.id, name: type.name },
    complexity,
    suggestedRole: type.role,
    actionable,
    skills,
    keywords,
    risks,
    acceptanceCriteria: [...acceptanceCriteria],
  };
}

/**
 * 把分析结果排成终端可读文本。
 *
 * @param {ReturnType<typeof analyzeTask>} result
 * @returns {string}
 */
export function formatAnalysis(result) {
  const complexityLabel =
    result.complexity === "low" ? "低" : result.complexity === "high" ? "高" : "中";
  const lines = [
    `任务分析：${result.taskType.name} / ${complexityLabel}复杂度`,
    `摘要：${result.summary}`,
    `建议岗位：${result.suggestedRole}`,
  ];

  if (result.skills.length > 0) {
    lines.push(`关键技能：${result.skills.join("、")}`);
  }

  if (result.keywords.length > 0) {
    lines.push(`命中关键词：${result.keywords.join("、")}`);
  }

  if (result.risks.length > 0) {
    lines.push("风险提示：", ...result.risks.map((risk) => `  - ${risk}`));
  }

  if (result.acceptanceCriteria.length > 0) {
    lines.push(
      "验收建议：",
      ...result.acceptanceCriteria.map((item) => `  - ${item}`),
    );
  }

  return lines.join("\n");
}

/** 选择命中最多的任务类型；并列时取定义顺序靠前的类型。 */
function detectTaskType(normalized) {
  let bestType = OTHER_TYPE;
  let bestMatched = [];

  for (const type of TASK_TYPES) {
    const matched = type.keywords.filter((keyword) => matchesKeyword(normalized, keyword));

    if (matched.length > bestMatched.length) {
      bestType = type;
      bestMatched = matched;
    }
  }

  return { type: bestType, matchedTypeKeywords: bestMatched };
}

/** 识别任务涉及的技能。 */
function detectSkills(normalized) {
  const skills = [];
  const matchedKeywords = [];

  for (const rule of SKILL_RULES) {
    const matched = rule.keywords.filter((keyword) => matchesKeyword(normalized, keyword));

    if (matched.length === 0) {
      continue;
    }

    skills.push(rule.name);
    matchedKeywords.push(...matched);
  }

  return { skills, matchedSkillKeywords: matchedKeywords };
}

/** 匹配关键词：纯 ASCII 英文词使用词边界，避免 javascript 命中 java、build 命中 ui。 */
function matchesKeyword(normalized, keyword) {
  if (/^[a-z0-9._+-]+$/u.test(keyword)) {
    const escaped = keyword.replace(/[.*+?^$()|[\]\\]/gu, "\\$&");
    return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "iu").test(normalized);
  }
  return normalized.includes(keyword);
}

/** 按折叠空白后的文本长度、信号词和技能数量判断复杂度。 */
function detectComplexity(text, matchedTypeCount, skills) {
  const clean = text.trim().replace(/\s+/gu, " ");
  if (clean.length >= 200) {
    return "high";
  }

  if (COMPLEXITY_SIGNALS.some((signal) => clean.includes(signal))) {
    return "high";
  }

  if (skills.length >= 4) {
    return "high";
  }

  if (clean.length <= 40 && matchedTypeCount <= 1 && countMultiStepSignals(clean) === 0) {
    return "low";
  }

  return "medium";
}

/** 统计文本里的多步骤/多交付物信号数量。 */
function countMultiStepSignals(text) {
  let count = 0;

  for (const signal of MULTI_STEP_SIGNALS) {
    count += countOccurrences(text, signal);
  }

  for (const separator of MULTI_STEP_SEPARATORS) {
    count += countOccurrences(text, separator);
  }

  return count;
}

/** 统计子串出现次数。 */
function countOccurrences(text, keyword) {
  return text.split(keyword).length - 1;
}

/** 判断文本是否为纯键值数据负载（非网址且不含任务动作）。 */
function isPureKvPayload(text) {
  const trimmed = text.trim();
  if (!trimmed || /https?:\/\//iu.test(trimmed)) {
    return false;
  }
  const parts = trimmed
    .split(/[,，;；\n]+/u)
    .map((item) => item.trim())
    .filter(Boolean);
  return parts.length > 0 && parts.every((part) => PURE_KV_ENTRY_PATTERN.test(part));
}

/** 生成风险提示，最多三条。 */
function buildRisks({ text, type, complexity, actionable }) {
  const risks = [];

  if (!actionable) {
    risks.push("未识别出明确的动作或交付目标，可能属于对话上下文而非独立任务");
  }

  if (text.trim().length < 20) {
    risks.push("任务描述较短，验收标准可能不明确");
  }

  if (complexity === "high") {
    risks.push("任务范围较大，建议拆分步骤并分阶段验收");
  }

  if (type.id === "coding") {
    risks.push("可能涉及现有代码改动，需要回归测试");
  }

  if (type.id === "ops") {
    risks.push("涉及运行环境，操作前需要确认回滚方案");
  }

  if (type.id === "research") {
    risks.push("结论依赖资料来源，需要标注依据");
  }

  return risks.slice(0, 3);
}

/** 生成短摘要。 */
function summarize(text) {
  const collapsed = text.replace(/\s+/gu, " ").trim();

  return collapsed.length <= 120 ? collapsed : `${collapsed.slice(0, 120)}…`;
}

/** 去重并保留原顺序。 */
function unique(values) {
  return [...new Set(values)];
}
