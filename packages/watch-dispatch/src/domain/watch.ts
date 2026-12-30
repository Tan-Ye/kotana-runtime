import { WatchDispatchError } from "./errors.js";

/**
 * Watch 自动派单的规则模型与纯函数。
 *
 * 这里只处理「目录、文件名模式、提示模板」的校验与渲染，
 * 不接触文件系统、计时器、派活服务或界面。
 */

/** 一条目录监听规则。 */
export interface WatchRule {
  /** 稳定 ID；用于记录与界面定位。 */
  readonly id: string;
  /** 展示名称。 */
  readonly name: string;
  /** 监听目录；绝对路径，或相对 baseDir 的路径。 */
  readonly directory: string;
  /** 文件名匹配模式；支持 `*`、`?` 与 `*.扩展名`，默认全部文件。 */
  readonly pattern: string;
  /** 任务提示模板；支持 {{fileName}}、{{filePath}}、{{fileDir}}、{{modifiedAt}}。 */
  readonly promptTemplate: string;
  /** 该条规则是否生效。 */
  readonly enabled: boolean;
}

/** 自动派单设置；默认关闭。 */
export interface WatchSettings {
  readonly enabled: boolean;
  readonly rules: readonly WatchRule[];
}

/** 新增或修改规则时的输入；id 缺省时保持不变或自动生成。 */
export interface WatchRuleInput {
  readonly id?: string;
  readonly name: string;
  readonly directory: string;
  readonly pattern?: string;
  readonly promptTemplate: string;
  readonly enabled?: boolean;
}

/** 修改设置时的输入。 */
export interface UpdateWatchSettingsInput {
  readonly enabled?: boolean;
  readonly rules?: readonly WatchRuleInput[];
}

/** 模板可以引用的字段。 */
export interface WatchTemplateContext {
  readonly fileName: string;
  readonly filePath: string;
  readonly fileDir: string;
  readonly modifiedAt: string;
}

/** 模板支持的占位符。 */
export const WATCH_TEMPLATE_TOKENS = [
  "fileName",
  "filePath",
  "fileDir",
  "modifiedAt",
] as const;

/** 默认设置：关闭且没有任何规则。 */
export const DEFAULT_WATCH_SETTINGS: WatchSettings = {
  enabled: false,
  rules: [],
};

/** 默认文件名模式。 */
export const DEFAULT_WATCH_PATTERN = "*";

/** 允许的最大规则数；避免一次配置几千条目录拖垮启动。 */
export const MAX_WATCH_RULES = 32;

/**
 * 合并并校验设置。
 *
 * 规则数组一旦提供就整体替换；未提供时保留原规则。这样主界面可以精确
 * 地保存「当前列表」，不会出现删了规则又被旧值补回来的问题。
 */
export function updateWatchSettings(
  current: WatchSettings,
  input: UpdateWatchSettingsInput,
): WatchSettings {
  const enabled = input.enabled ?? current.enabled;
  const rules =
    input.rules === undefined
      ? current.rules
      : normalizeWatchRules(input.rules, current.rules);

  return validateWatchSettings({ enabled, rules });
}

/** 校验完整设置并返回不可变副本。 */
export function validateWatchSettings(settings: WatchSettings): WatchSettings {
  if (typeof settings !== "object" || settings === null) {
    throw new WatchDispatchError("INVALID_SETTINGS", "watch 设置必须是对象");
  }

  if (typeof settings.enabled !== "boolean") {
    throw new WatchDispatchError("INVALID_SETTINGS", "watch.enabled 必须是布尔值");
  }

  if (!Array.isArray(settings.rules)) {
    throw new WatchDispatchError("INVALID_SETTINGS", "watch.rules 必须是数组");
  }

  if (settings.rules.length > MAX_WATCH_RULES) {
    throw new WatchDispatchError(
      "INVALID_SETTINGS",
      `watch.rules 最多允许 ${MAX_WATCH_RULES} 条规则`,
    );
  }

  const ids = new Set<string>();
  const rules = settings.rules.map((rule) => {
    validateWatchRule(rule);

    const normalized: WatchRule = {
      id: rule.id.trim(),
      name: rule.name.trim(),
      directory: rule.directory.trim(),
      pattern: rule.pattern.trim(),
      promptTemplate: rule.promptTemplate.trim(),
      enabled: rule.enabled,
    };

    if (ids.has(normalized.id)) {
      throw new WatchDispatchError(
        "INVALID_SETTINGS",
        `watch 规则 ID 重复：${normalized.id}`,
      );
    }

    ids.add(normalized.id);
    return normalized;
  });

  return { enabled: settings.enabled, rules };
}

/** 校验单条规则。 */
export function validateWatchRule(rule: WatchRule): void {
  if (typeof rule !== "object" || rule === null) {
    throw new WatchDispatchError("INVALID_SETTINGS", "watch 规则必须是对象");
  }

  if (typeof rule.id !== "string" || rule.id.trim() === "") {
    throw new WatchDispatchError("INVALID_SETTINGS", "watch 规则缺少 id");
  }

  if (typeof rule.name !== "string" || rule.name.trim() === "") {
    throw new WatchDispatchError(
      "INVALID_SETTINGS",
      `watch 规则 ${rule.id} 缺少名称`,
    );
  }

  if (typeof rule.directory !== "string" || rule.directory.trim() === "") {
    throw new WatchDispatchError(
      "INVALID_SETTINGS",
      `watch 规则「${rule.name}」缺少监听目录`,
    );
  }

  if (typeof rule.pattern !== "string" || rule.pattern.trim() === "") {
    throw new WatchDispatchError(
      "INVALID_SETTINGS",
      `watch 规则「${rule.name}」缺少文件名模式`,
    );
  }

  if (
    typeof rule.promptTemplate !== "string" ||
    rule.promptTemplate.trim() === ""
  ) {
    throw new WatchDispatchError(
      "INVALID_SETTINGS",
      `watch 规则「${rule.name}」缺少提示模板`,
    );
  }

  if (typeof rule.enabled !== "boolean") {
    throw new WatchDispatchError(
      "INVALID_SETTINGS",
      `watch 规则「${rule.name}」的 enabled 必须是布尔值`,
    );
  }
}

/** 判断文件是否为规则关注的新文件（O(n*m) 双指针通配符匹配，杜绝 ReDoS）。 */
export function matchesWatchPattern(fileName: string, pattern: string): boolean {
  const normalized = pattern.trim();

  if (normalized === "" || normalized === "*") {
    return true;
  }

  return wildcardMatch(fileName.toLowerCase(), normalized.toLowerCase());
}

/**
 * 渲染提示模板。
 *
 * 只替换已知占位符；未知的 `{{...}}` 原样保留，方便用户写文档时使用
 * 其它模板语法而不被误删。字段值里的控制字符与换行会被压平，降低 Prompt 注入风险。
 */
export function renderWatchPrompt(
  template: string,
  context: WatchTemplateContext,
): string {
  const clean = (value: string): string =>
    value.replace(/[\r\n\u0000-\u001f]+/gu, " ");

  return template.replace(
    /\{\{\s*(fileName|filePath|fileDir|modifiedAt)\s*\}\}/gu,
    (_match, token: string) => {
      switch (token) {
        case "fileName":
          return clean(context.fileName);
        case "filePath":
          return clean(context.filePath);
        case "fileDir":
          return clean(context.fileDir);
        case "modifiedAt":
          return clean(context.modifiedAt);
        default:
          return `{{${token}}}`;
      }
    },
  );
}

/** 把规则输入补齐为完整规则；保留旧 ID 且自动生成的 ID 避开已有冲突。 */
function normalizeWatchRules(
  inputs: readonly WatchRuleInput[],
  previous: readonly WatchRule[],
): readonly WatchRule[] {
  if (!Array.isArray(inputs)) {
    throw new WatchDispatchError("INVALID_SETTINGS", "watch.rules 必须是数组");
  }

  if (inputs.length > MAX_WATCH_RULES) {
    throw new WatchDispatchError(
      "INVALID_SETTINGS",
      `watch.rules 最多允许 ${MAX_WATCH_RULES} 条规则`,
    );
  }

  const previousByName = new Map(previous.map((rule) => [rule.name, rule.id]));
  const usedIds = new Set<string>();
  for (const input of inputs) {
    if (
      typeof input === "object" &&
      input !== null &&
      typeof input.id === "string" &&
      input.id.trim() !== ""
    ) {
      usedIds.add(input.id.trim());
    }
  }

  let autoCounter = 1;
  const allocateId = (): string => {
    while (usedIds.has(`rule-${autoCounter}`)) {
      autoCounter += 1;
    }
    const id = `rule-${autoCounter}`;
    usedIds.add(id);
    autoCounter += 1;
    return id;
  };

  return inputs.map((input, index) => {
    if (typeof input !== "object" || input === null) {
      throw new WatchDispatchError("INVALID_SETTINGS", "watch 规则必须是对象");
    }

    const name = readRequired(input.name, `第 ${index + 1} 条规则的名称`);
    const directory = readRequired(
      input.directory,
      `规则「${name}」的监听目录`,
    );
    const promptTemplate = readRequired(
      input.promptTemplate,
      `规则「${name}」的提示模板`,
    );
    const pattern =
      input.pattern === undefined
        ? DEFAULT_WATCH_PATTERN
        : typeof input.pattern === "string"
          ? input.pattern.trim() || DEFAULT_WATCH_PATTERN
          : (() => {
              throw new WatchDispatchError(
                "INVALID_SETTINGS",
                `规则「${name}」的文件名模式必须是字符串`,
              );
            })();

    let id: string;
    if (input.id !== undefined) {
      if (typeof input.id !== "string") {
        throw new WatchDispatchError(
          "INVALID_SETTINGS",
          `规则「${name}」的 id 必须是字符串`,
        );
      }
      id = input.id.trim() || allocateId();
    } else {
      const inherited = previousByName.get(name);
      if (inherited !== undefined && !usedIds.has(inherited)) {
        usedIds.add(inherited);
        id = inherited;
      } else {
        id = allocateId();
      }
    }

    return {
      id,
      name,
      directory,
      pattern,
      promptTemplate,
      enabled: input.enabled ?? true,
    };
  });
}

/** 读取必填字符串。 */
function readRequired(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new WatchDispatchError("INVALID_SETTINGS", `${label}不能为空`);
  }

  return value.trim();
}

/** 双指针通配符匹配：`*` 匹配任意长度字符，`?` 匹配单个字符，线性/无回溯。 */
function wildcardMatch(text: string, pattern: string): boolean {
  let ti = 0;
  let pi = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (ti < text.length) {
    if (pi < pattern.length && (pattern[pi] === "?" || pattern[pi] === text[ti])) {
      ti += 1;
      pi += 1;
    } else if (pi < pattern.length && pattern[pi] === "*") {
      starIdx = pi;
      matchIdx = ti;
      pi += 1;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx += 1;
      ti = matchIdx;
    } else {
      return false;
    }
  }

  while (pi < pattern.length && pattern[pi] === "*") {
    pi += 1;
  }

  return pi === pattern.length;
}
