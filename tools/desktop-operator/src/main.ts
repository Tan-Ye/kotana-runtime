#!/usr/bin/env node
/**
 * desktop-operator 独立 CLI 入口（exports["./entry"]）。
 *
 * 所有业务逻辑复用 DesktopOperator，不读取环境变量、不提供无边界点击或黑名单热键。
 * 契约：
 * - 成功时 stdout 仅输出单个 JSON 对象，退出码 0；
 * - 失败时 stderr 仅输出单个结构化错误 JSON 对象；
 *   参数/校验错误退出码 2，运行时/窗口状态/安全阻断错误退出码 1。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DESKTOP_OPERATOR_ERROR_CODES,
  DesktopOperatorError,
  isDesktopOperatorError,
} from "./errors.ts";
import { DesktopOperator } from "./operator.ts";
import type {
  ClickCount,
  CoordinateSpace,
  DesktopOperatorBackend,
  FocusPolicy,
  MouseButton,
  PointInput,
  RegionRect,
  WindowTarget,
} from "./types.ts";

export interface CliIo {
  readonly stdout?: (chunk: string) => void;
  readonly stderr?: (chunk: string) => void;
  readonly backend?: DesktopOperatorBackend;
}

const HELP_TEXT = `用法：desktop-operator <子命令> [选项]

子命令：
  preflight --hwnd <hex> --pid <int> --process-start-time <filetime>
            [--point-norm <x,y> | --point-px <x,y>]
            [--allow-region-norm <x,y,w,h> ...] [--allow-region-px <x,y,w,h> ...]
            [--coordinate-space <client|window>]
            [--helper-path <abs>] [--timeout-ms <int>]
      T0 只读预检：核验三元组、窗口可见/最小化/前景状态与可选点位遮挡，零输入注入

  click --hwnd <hex> --pid <int> --process-start-time <filetime>
        (--point-norm <x,y> | --point-px <x,y>)
        (--allow-region-norm <x,y,w,h> | --allow-region-px <x,y,w,h>)...
        [--button <left|right>] [--click-count <1|2>]
        [--coordinate-space <client|window>]
        [--focus-policy <require_foreground|allow_activate>]
        [--helper-path <abs>] [--timeout-ms <int>]
      区域受限鼠标点击（默认严格 require_foreground）

  scroll --hwnd <hex> --pid <int> --process-start-time <filetime>
         (--point-norm <x,y> | --point-px <x,y>)
         (--allow-region-norm <x,y,w,h> | --allow-region-px <x,y,w,h>)...
         --delta-y <int> [--delta-x <int>]
         [--coordinate-space <client|window>]
         [--focus-policy <require_foreground|allow_activate>]
         [--helper-path <abs>] [--timeout-ms <int>]
      区域受限滚轮滚动

  type-text --hwnd <hex> --pid <int> --process-start-time <filetime>
            --text <string> [--max-text-length <int>]
            [--focus-policy <require_foreground|allow_activate>]
            [--helper-path <abs>] [--timeout-ms <int>]
      Unicode 文本键入（零剪贴板触碰，硬拒绝换行与控制字符）

  press-key --hwnd <hex> --pid <int> --process-start-time <filetime>
            --key <allowed-key>
            [--focus-policy <require_foreground|allow_activate>]
            [--helper-path <abs>] [--timeout-ms <int>]
      白名单按键/组合键（ctrl+a, backspace, escape, tab, up, down, left, right, home, end, enter, ctrl+enter）

  restore-foreground --hwnd <hex> [--helper-path <abs>] [--timeout-ms <int>]
      尝试切回先前的前台窗口句柄（零输入注入、绝不还原最小化窗口）

  --help, -h
      显示帮助信息

退出码：
  0  成功
  1  运行时、窗口状态或安全阻断错误（如 WINDOW_BINDING_MISMATCH、WINDOW_NOT_FOREGROUND、TARGET_OCCLUDED 等）
  2  参数/校验错误（INVALID_CONFIG、INVALID_TARGET、INVALID_POINT、INVALID_REGION、INVALID_INPUT、DISALLOWED_KEY）
`;

interface ParsedArgs {
  readonly values: Map<string, string>;
  readonly multiValues: Map<string, string[]>;
  readonly booleans: Set<string>;
}

const SINGLE_VALUE_FLAGS = new Set<string>([
  "--hwnd",
  "--pid",
  "--process-start-time",
  "--point-norm",
  "--point-px",
  "--coordinate-space",
  "--focus-policy",
  "--button",
  "--click-count",
  "--delta-y",
  "--delta-x",
  "--text",
  "--max-text-length",
  "--key",
  "--helper-path",
  "--timeout-ms",
]);

const MULTI_VALUE_FLAGS = new Set<string>([
  "--allow-region-norm",
  "--allow-region-px",
]);

const BOOLEAN_FLAGS = new Set<string>(["--help", "-h"]);

const SUBCOMMAND_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  preflight: new Set([
    "--hwnd",
    "--pid",
    "--process-start-time",
    "--point-norm",
    "--point-px",
    "--allow-region-norm",
    "--allow-region-px",
    "--coordinate-space",
    "--helper-path",
    "--timeout-ms",
    "--help",
    "-h",
  ]),
  click: new Set([
    "--hwnd",
    "--pid",
    "--process-start-time",
    "--point-norm",
    "--point-px",
    "--allow-region-norm",
    "--allow-region-px",
    "--button",
    "--click-count",
    "--coordinate-space",
    "--focus-policy",
    "--helper-path",
    "--timeout-ms",
    "--help",
    "-h",
  ]),
  scroll: new Set([
    "--hwnd",
    "--pid",
    "--process-start-time",
    "--point-norm",
    "--point-px",
    "--allow-region-norm",
    "--allow-region-px",
    "--delta-y",
    "--delta-x",
    "--coordinate-space",
    "--focus-policy",
    "--helper-path",
    "--timeout-ms",
    "--help",
    "-h",
  ]),
  "type-text": new Set([
    "--hwnd",
    "--pid",
    "--process-start-time",
    "--text",
    "--max-text-length",
    "--focus-policy",
    "--helper-path",
    "--timeout-ms",
    "--help",
    "-h",
  ]),
  "press-key": new Set([
    "--hwnd",
    "--pid",
    "--process-start-time",
    "--key",
    "--focus-policy",
    "--helper-path",
    "--timeout-ms",
    "--help",
    "-h",
  ]),
  "restore-foreground": new Set([
    "--hwnd",
    "--helper-path",
    "--timeout-ms",
    "--help",
    "-h",
  ]),
};

function parseFlags(args: readonly string[], allowed: ReadonlySet<string>): ParsedArgs {
  const values = new Map<string, string>();
  const multiValues = new Map<string, string[]>();
  const booleans = new Set<string>();

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === undefined) continue;
    if (!token.startsWith("-")) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
        `不支持的位置参数: ${token}`,
      );
    }

    const eqIndex = token.indexOf("=");
    const flagName = eqIndex === -1 ? token : token.slice(0, eqIndex);
    if (!allowed.has(flagName)) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
        `未知参数: ${flagName}`,
      );
    }

    if (BOOLEAN_FLAGS.has(flagName)) {
      if (eqIndex !== -1) {
        throw new DesktopOperatorError(
          DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
          `布尔参数 ${flagName} 不接受取值`,
        );
      }
      booleans.add(flagName);
      continue;
    }

    const isMulti = MULTI_VALUE_FLAGS.has(flagName);
    if (!isMulti && !SINGLE_VALUE_FLAGS.has(flagName)) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
        `不支持的参数: ${flagName}`,
      );
    }

    let flagValue: string;
    if (eqIndex !== -1) {
      flagValue = token.slice(eqIndex + 1);
    } else {
      const next = args[i + 1];
      if (next === undefined || (flagName !== "--text" && next.startsWith("--"))) {
        throw new DesktopOperatorError(
          DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
          `参数 ${flagName} 缺少取值`,
        );
      }
      flagValue = next;
      i += 1;
    }

    if (flagValue.length === 0) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
        `参数 ${flagName} 不能为空`,
      );
    }

    if (isMulti) {
      const list = multiValues.get(flagName) ?? [];
      list.push(flagValue);
      multiValues.set(flagName, list);
    } else {
      if (values.has(flagName)) {
        throw new DesktopOperatorError(
          DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
          `参数 ${flagName} 不允许重复指定`,
        );
      }
      values.set(flagName, flagValue);
    }
  }

  return { values, multiValues, booleans };
}

function getOptionalInt(parsed: ParsedArgs, flagName: string): number | undefined {
  const raw = parsed.values.get(flagName);
  if (raw === undefined) return undefined;
  if (!/^-?\d+$/u.test(raw.trim())) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
      `参数 ${flagName} 必须是整数，收到: ${raw}`,
    );
  }
  const num = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(num)) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
      `参数 ${flagName} 超出安全整数范围`,
    );
  }
  return num;
}

function requireTarget(parsed: ParsedArgs): WindowTarget {
  const hwnd = parsed.values.get("--hwnd");
  const pidRaw = getOptionalInt(parsed, "--pid");
  const processStartTime = parsed.values.get("--process-start-time");

  if (!hwnd || pidRaw === undefined || !processStartTime) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_TARGET,
      "必须完整指定强绑定参数 --hwnd、--pid 与 --process-start-time",
    );
  }
  return { hwnd, pid: pidRaw, processStartTime };
}

function parsePointFlag(parsed: ParsedArgs, required: boolean): PointInput | undefined {
  const normRaw = parsed.values.get("--point-norm");
  const pxRaw = parsed.values.get("--point-px");
  if (normRaw !== undefined && pxRaw !== undefined) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_POINT,
      "--point-norm 与 --point-px 不能同时指定",
    );
  }
  if (normRaw !== undefined) {
    const rawParts = normRaw.split(",").map((s) => s.trim());
    const parts = rawParts.map((s) => Number(s));
    if (
      rawParts.length !== 2 ||
      rawParts.some((s) => s.length === 0) ||
      parts.some((n) => !Number.isFinite(n))
    ) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_POINT,
        `--point-norm 必须是 2 个逗号分隔数字 x,y，收到: ${normRaw}`,
      );
    }
    return {
      unit: "normalized",
      x: parts[0] as number,
      y: parts[1] as number,
    };
  }
  if (pxRaw !== undefined) {
    const parts = pxRaw.split(",").map((s) => s.trim());
    if (parts.length !== 2 || parts.some((s) => !/^-?\d+$/u.test(s))) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_POINT,
        `--point-px 必须是 2 个逗号分隔整数 x,y，收到: ${pxRaw}`,
      );
    }
    return {
      unit: "pixels",
      x: Number.parseInt(parts[0] as string, 10),
      y: Number.parseInt(parts[1] as string, 10),
    };
  }
  if (required) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_POINT,
      "必须指定目标点参数 --point-norm 或 --point-px",
    );
  }
  return undefined;
}

function parseRegionFlags(parsed: ParsedArgs, required: boolean): RegionRect[] | undefined {
  const normList = parsed.multiValues.get("--allow-region-norm") ?? [];
  const pxList = parsed.multiValues.get("--allow-region-px") ?? [];
  if (normList.length === 0 && pxList.length === 0) {
    if (required) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION,
        "必须至少指定一个允许区域（--allow-region-norm 或 --allow-region-px）",
      );
    }
    return undefined;
  }

  const regions: RegionRect[] = [];
  for (const raw of normList) {
    const rawParts = raw.split(",").map((s) => s.trim());
    const parts = rawParts.map((s) => Number(s));
    if (
      rawParts.length !== 4 ||
      rawParts.some((s) => s.length === 0) ||
      parts.some((n) => !Number.isFinite(n))
    ) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION,
        `--allow-region-norm 必须是 4 个逗号分隔数字 x,y,w,h，收到: ${raw}`,
      );
    }
    regions.push({
      unit: "normalized",
      x: parts[0] as number,
      y: parts[1] as number,
      width: parts[2] as number,
      height: parts[3] as number,
    });
  }
  for (const raw of pxList) {
    const parts = raw.split(",").map((s) => s.trim());
    if (parts.length !== 4 || parts.some((s) => !/^-?\d+$/u.test(s))) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION,
        `--allow-region-px 必须是 4 个逗号分隔整数 x,y,w,h，收到: ${raw}`,
      );
    }
    regions.push({
      unit: "pixels",
      x: Number.parseInt(parts[0] as string, 10),
      y: Number.parseInt(parts[1] as string, 10),
      width: Number.parseInt(parts[2] as string, 10),
      height: Number.parseInt(parts[3] as string, 10),
    });
  }
  return regions;
}

function exitCodeForError(error: unknown): number {
  if (
    isDesktopOperatorError(error) &&
    (error.code === DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG ||
      error.code === DESKTOP_OPERATOR_ERROR_CODES.INVALID_TARGET ||
      error.code === DESKTOP_OPERATOR_ERROR_CODES.INVALID_POINT ||
      error.code === DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION ||
      error.code === DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT ||
      error.code === DESKTOP_OPERATOR_ERROR_CODES.DISALLOWED_KEY)
  ) {
    return 2;
  }
  return 1;
}

function formatErrorPayload(error: unknown): string {
  if (isDesktopOperatorError(error)) {
    return `${JSON.stringify({ error: error.toJSON() }, null, 2)}\n`;
  }
  const message = error instanceof Error ? error.message : String(error);
  return `${JSON.stringify(
    {
      error: {
        name: "Error",
        code: DESKTOP_OPERATOR_ERROR_CODES.HELPER_EXECUTION_FAILED,
        message,
      },
    },
    null,
    2,
  )}\n`;
}

/**
 * 执行 CLI 命令并返回退出码（可供测试直接注入模拟 IO 与后端）。
 */
export async function runCli(argv: readonly string[], io?: CliIo): Promise<number> {
  const writeStdout = io?.stdout ?? ((chunk: string) => { process.stdout.write(chunk); });
  const writeStderr = io?.stderr ?? ((chunk: string) => { process.stderr.write(chunk); });

  try {
    if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
      writeStdout(HELP_TEXT);
      return 0;
    }

    const command = argv[0];
    if (!command || !(command in SUBCOMMAND_FLAGS)) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
        `未知子命令: ${command ?? "(空)"}；可选值为 preflight | click | scroll | type-text | press-key | restore-foreground`,
      );
    }

    const allowedFlags = SUBCOMMAND_FLAGS[command] as ReadonlySet<string>;
    const parsed = parseFlags(argv.slice(1), allowedFlags);
    if (parsed.booleans.has("--help") || parsed.booleans.has("-h")) {
      writeStdout(HELP_TEXT);
      return 0;
    }

    const operator = new DesktopOperator({
      helperPath: parsed.values.get("--helper-path"),
      timeoutMs: getOptionalInt(parsed, "--timeout-ms"),
      maxTextLength: getOptionalInt(parsed, "--max-text-length"),
      backend: io?.backend,
    });

    let result: unknown;

    switch (command) {
      case "preflight": {
        result = await operator.preflight(requireTarget(parsed), {
          coordinateSpace: parsed.values.get("--coordinate-space") as CoordinateSpace | undefined,
          point: parsePointFlag(parsed, false),
          allowedRegions: parseRegionFlags(parsed, false),
        });
        break;
      }

      case "click": {
        const point = parsePointFlag(parsed, true) as PointInput;
        const allowedRegions = parseRegionFlags(parsed, true) as RegionRect[];
        const clickCountRaw = getOptionalInt(parsed, "--click-count");
        result = await operator.click(requireTarget(parsed), {
          point,
          allowedRegions,
          button: parsed.values.get("--button") as MouseButton | undefined,
          clickCount: clickCountRaw as ClickCount | undefined,
          coordinateSpace: parsed.values.get("--coordinate-space") as CoordinateSpace | undefined,
          focusPolicy: parsed.values.get("--focus-policy") as FocusPolicy | undefined,
        });
        break;
      }

      case "scroll": {
        const point = parsePointFlag(parsed, true) as PointInput;
        const allowedRegions = parseRegionFlags(parsed, true) as RegionRect[];
        const deltaY = getOptionalInt(parsed, "--delta-y");
        if (deltaY === undefined) {
          throw new DesktopOperatorError(
            DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT,
            "scroll 必须显式指定整数参数 --delta-y",
          );
        }
        result = await operator.scroll(requireTarget(parsed), {
          point,
          allowedRegions,
          deltaY,
          deltaX: getOptionalInt(parsed, "--delta-x"),
          coordinateSpace: parsed.values.get("--coordinate-space") as CoordinateSpace | undefined,
          focusPolicy: parsed.values.get("--focus-policy") as FocusPolicy | undefined,
        });
        break;
      }

      case "type-text": {
        const text = parsed.values.get("--text");
        if (text === undefined) {
          throw new DesktopOperatorError(
            DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT,
            "type-text 必须显式指定 --text",
          );
        }
        result = await operator.typeText(requireTarget(parsed), {
          text,
          focusPolicy: parsed.values.get("--focus-policy") as FocusPolicy | undefined,
        });
        break;
      }

      case "press-key": {
        const key = parsed.values.get("--key");
        if (key === undefined) {
          throw new DesktopOperatorError(
            DESKTOP_OPERATOR_ERROR_CODES.DISALLOWED_KEY,
            "press-key 必须显式指定 --key",
          );
        }
        result = await operator.pressKey(requireTarget(parsed), {
          key: key as Parameters<DesktopOperator["pressKey"]>[1]["key"],
          focusPolicy: parsed.values.get("--focus-policy") as FocusPolicy | undefined,
        });
        break;
      }

      case "restore-foreground": {
        const hwnd = parsed.values.get("--hwnd");
        if (!hwnd) {
          throw new DesktopOperatorError(
            DESKTOP_OPERATOR_ERROR_CODES.INVALID_TARGET,
            "restore-foreground 必须显式指定 --hwnd",
          );
        }
        result = await operator.restoreForeground(hwnd);
        break;
      }

      default:
        throw new DesktopOperatorError(
          DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
          `未知子命令: ${command}`,
        );
    }

    writeStdout(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (error) {
    writeStderr(formatErrorPayload(error));
    return exitCodeForError(error);
  }
}

function isDirectExecution(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) return false;
  const currentFile = path.resolve(fileURLToPath(import.meta.url));
  const invokedFile = path.resolve(entryArg);
  if (process.platform === "win32") {
    return currentFile.toLowerCase() === invokedFile.toLowerCase();
  }
  return currentFile === invokedFile;
}

if (isDirectExecution()) {
  const code = await runCli(process.argv.slice(2));
  process.exitCode = code;
}
