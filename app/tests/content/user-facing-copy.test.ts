/**
 * 用户可见文案的静态检查。
 *
 * 只扫描面向用户的源码位置：CLI / QQ 输出、错误与风险文案、桌宠与系统通知、
 * 值班台页面。注释、变量名、英文错误码和命令名不参与检查；字符串里出现禁用
 * 术语或客服腔就直接失败，避免后续改动把文案改回去。
 *
 * 术语表：
 * - 派活：把任务交给执行者；不用“派单、派发、分发、调度”。
 * - 执行者：接活的一方；不用“agent、智能体、下属、执行器”。
 * - 工单：一次派活的记录；不用“任务单、派活记录”。
 * - 主界面：本界面；不用“值班台、控制台、仪表盘、后台、Web 端”。
 * - 记忆：长期记忆；不用“知识库、记忆库”。
 * - 模型服务：模型接入方；不用“Provider、供应商”。
 * - Kotana 主程序：Kotana 进程；不用“Runtime”。
 * - 自动派活；不用“自动派单”。
 * - 审批：确认后执行；入口不用“授权”。
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ts = require("typescript") as {
  createSourceFile: (
    file: string,
    source: string,
    target: unknown,
    setParentNodes: boolean,
    kind: unknown,
  ) => {
    getLineAndCharacterOfPosition: (position: number) => { line: number };
    [key: string]: unknown;
  };
  ScriptTarget: { Latest: unknown };
  ScriptKind: { TS: unknown; TSX: unknown; JS: unknown };
  isImportDeclaration: (node: never) => boolean;
  isExportDeclaration: (node: never) => boolean;
  isStringLiteral: (node: never) => boolean;
  isNoSubstitutionTemplateLiteral: (node: never) => boolean;
  isJsxText: (node: never) => boolean;
  forEachChild: (node: never, visit: (child: never) => void) => void;
};

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

/** 需要检查的用户可见源码。 */
const STATIC_FILES = [
  "app/src/cli/main.ts",
  "app/src/cli/message-handler.ts",
  "app/src/cli/options.ts",
  "app/src/cli/format.ts",
  "app/src/cli/headless.ts",
  "app/src/cli/entry.ts",
  "app/src/application/error-catalog.ts",
  "app/src/application/task-result-notifier.ts",
  "app/src/application/dispatch-service.ts",
  "app/src/application/approval-service.ts",
  "app/src/application/onboarding-service.ts",
  "app/src/application/runtime-facade.ts",
  "app/src/application/runtime-service.ts",
  "app/src/domain/onboarding.ts",
  "app/src/domain/risk-policy.ts",
  "app/src/message/capability-routing.ts",
  "app/src/runtime/agents-service.ts",
  "app/src/runtime/capabilities-service.ts",
  "app/src/runtime/web-console-service.ts",
  "app/src/runtime/provider-config.ts",
  "app/src/runtime/settings.ts",
  "app/src/runtime/control-server.ts",
  "packages/companion-presence/src/adapters/delivery/pet-bubble-channel.ts",
  "packages/companion-presence/src/adapters/delivery/system-notification-channel.ts",
  "packages/companion-presence/src/adapters/delivery/web-inbox-channel.ts",
  "packages/runtime-doctor/src/application/self-check-service.ts",
  "packages/runtime-doctor/src/domain/diagnostics.ts",
  "surfaces/qq-channel/src/server.js",
  "surfaces/qq-channel/src/main.js",
  "surfaces/qq-channel/src/index.js",
  "surfaces/qq-channel/src/qqbot-channel.js",
  "surfaces/qq-channel/src/outbox.js",
];

const SCAN_DIRECTORIES = ["surfaces/web-console/web/src"];

/** 禁用词与对应的统一用词。 */
const BANNED: readonly { readonly pattern: RegExp; readonly name: string }[] = [
  { pattern: /Provider/u, name: "Provider" },
  { pattern: /Runtime/u, name: "Runtime" },
  { pattern: /(?<![\w-])agent(?:s)?(?![\w-])/iu, name: "agent" },
  { pattern: /派单/u, name: "派单" },
  { pattern: /派发/u, name: "派发" },
  { pattern: /派活记录/u, name: "派活记录（统一叫工单）" },
  { pattern: /任务单/u, name: "任务单（统一叫工单）" },
  { pattern: /降级/u, name: "降级" },
  { pattern: /下属/u, name: "下属" },
  { pattern: /执行器/u, name: "执行器（统一叫执行者）" },
  { pattern: /内置件/u, name: "内置件（统一叫内置工具）" },
  { pattern: /知识库/u, name: "知识库（统一叫记忆）" },
  { pattern: /记忆库/u, name: "记忆库（统一叫记忆）" },
  { pattern: /供应商/u, name: "供应商（统一叫模型服务）" },
  { pattern: /暂无/u, name: "暂无" },
  { pattern: /自动派单/u, name: "自动派单" },
  { pattern: /butler/iu, name: "butler" },
  { pattern: /BehaviorCollector/iu, name: "BehaviorCollector" },
  { pattern: /(?<![\w-])usage(?![\w-])/iu, name: "usage" },
  { pattern: /智能体/u, name: "智能体" },
  { pattern: /值班台/u, name: "值班台（统一叫主界面）" },
  { pattern: /控制台/u, name: "控制台" },
  { pattern: /请稍候/u, name: "请稍候" },
  { pattern: /为您/u, name: "为您" },
  { pattern: /感谢您的耐心/u, name: "感谢您的耐心" },
  { pattern: /给您带来不便/u, name: "给您带来不便" },
  { pattern: /有什么可以帮您/u, name: "有什么可以帮您" },
  { pattern: /授权/u, name: "授权（统一叫审批）" },
];

/** 命令名和产品名属于技术名词，扫描前先移除。 */
const ALLOWED_TECHNICAL_TERMS = ["/agents"];

interface Finding {
  readonly file: string;
  readonly line: number;
  readonly term: string;
  readonly text: string;
}

/** 收集所有需要扫描的源码文件。 */
function collectFiles(): string[] {
  const files = [...STATIC_FILES];

  for (const directory of SCAN_DIRECTORIES) {
    walk(directory, files);
  }

  return files;
}

/** 递归收集目录下的 TS/TSX/JS 文件。 */
function walk(directory: string, files: string[]): void {
  const absolute = path.join(repoRoot, directory);

  if (!fs.existsSync(absolute)) {
    return;
  }

  for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
    const relative = path.posix.join(directory, entry.name);

    if (entry.isDirectory()) {
      walk(relative, files);
      continue;
    }

    if (/\.(?:ts|tsx|js)$/u.test(entry.name)) {
      files.push(relative);
    }
  }
}

/** 扫描一个文件里的字符串与 JSX 文本。 */
function scanFile(relative: string, findings: Finding[]): void {
  const absolute = path.join(repoRoot, relative);
  const source = fs.readFileSync(absolute, "utf8");
  const scriptKind = relative.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : relative.endsWith(".js")
      ? ts.ScriptKind.JS
      : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    absolute,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );

  const visit = (node: never): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      return;
    }

    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isJsxText(node)
    ) {
      inspectNode(relative, sourceFile, node, findings);
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile as never);
}

/** 返回命中的禁用词；没有命中返回 undefined。 */
function findBannedTerm(text: string): string | undefined {
  const masked = ALLOWED_TECHNICAL_TERMS.reduce(
    (value, allowed) => value.split(allowed).join(""),
    text,
  );

  return BANNED.find((rule) => rule.pattern.test(masked))?.name;
}

/** 检查单个字符串；只检查含中文的文案。 */
function inspectNode(
  relative: string,
  sourceFile: {
    getLineAndCharacterOfPosition: (position: number) => { line: number };
  },
  node: {
    getStart: () => number;
    getText: () => string;
    text?: string;
  },
  findings: Finding[],
): void {
  const raw = node.text ?? node.getText();
  const text = raw.replace(/\s+/gu, " ").trim();

  if (!/[\u4e00-\u9fff]/u.test(text)) {
    return;
  }

  const term = findBannedTerm(text);

  if (term === undefined) {
    return;
  }

  findings.push({
    file: relative,
    line: sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1,
    term,
    text,
  });
}

describe("用户可见文案", () => {
  it("能识别禁用词", () => {
    expect(findBannedTerm("正在等待 Provider 返回")).toBe("Provider");
    expect(findBannedTerm("请稍候，马上处理")).toBe("请稍候");
    expect(findBannedTerm("已派给下属执行")).toBe("下属");
    expect(findBannedTerm("派活给 dsh")).toBeUndefined();
  });

  it("不使用内部术语和客服腔", () => {
    const findings: Finding[] = [];

    for (const file of collectFiles()) {
      scanFile(file, findings);
    }

    const report = findings
      .map(
        (item) =>
          `${item.file}:${String(item.line)} [${item.term}] ${item.text.slice(0, 100)}`,
      )
      .join("\n");

    expect(findings, `发现禁用文案：\n${report}`).toEqual([]);
  });
});
