#!/usr/bin/env node
/**
 * desktop-observer 独立 CLI 入口（exports["./entry"]）。
 *
 * 所有业务逻辑复用 DesktopObserver，不读取环境变量、不默认写盘、不提供盲抓/全屏接口。
 * 契约：
 * - 成功时 stdout 仅输出单个 JSON 对象，退出码 0；
 * - 失败时 stderr 仅输出单个结构化错误 JSON 对象；
 *   参数/目标/裁剪/路径越界错误退出码 2，运行时/窗口状态错误退出码 1。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DESKTOP_OBSERVER_ERROR_CODES,
  DesktopObserverError,
  isDesktopObserverError,
} from "./errors.ts";
import { DesktopObserver } from "./observer.ts";
import type { CoordinateSpace, CropRect, DesktopBackend, WindowTarget } from "./types.ts";

export interface CliIo {
  readonly stdout?: (chunk: string) => void;
  readonly stderr?: (chunk: string) => void;
  readonly backend?: DesktopBackend;
}

const HELP_TEXT = `用法：desktop-observer <子命令> [选项]

子命令：
  list-windows [--process-name <name>] [--title-contains <text>] [--pid <int>]
               [--exclude-minimized] [--include-hidden] [--include-cloaked]
               [--helper-path <abs>] [--timeout-ms <int>]
      仅枚举顶层窗口只读元数据（不截图、不读正文）

  inspect-window --hwnd <hex> --pid <int> --process-start-time <filetime>
                 [--helper-path <abs>] [--timeout-ms <int>]
      校验强绑定窗口身份并返回实时状态及可捕获性

  capture --hwnd <hex> --pid <int> --process-start-time <filetime>
          [--output-dir <abs>] [--output-path <abs>] [--include-base64]
          [--crop-norm <x,y,w,h> | --crop-px <x,y,w,h>]
          [--coordinate-space <window|client>]
          [--helper-path <abs>] [--timeout-ms <int>]
      后台 PrintWindow(PW_RENDERFULLCONTENT) 截图与帧指纹计算

  diff --before <abs-png> --after <abs-png>
       [--pixel-delta <int>] [--min-changed-ratio <float>] [--min-dhash-distance <int>]
       [--helper-path <abs>] [--timeout-ms <int>]
      零成本本地 PNG 帧差异检测

  ocr (--image <abs-png> | --hwnd <hex> --pid <int> --process-start-time <filetime>
       [--crop-norm <x,y,w,h> | --crop-px <x,y,w,h>] [--coordinate-space <window|client>])
      [--language <tag>] [--scale-factor <num>]
      [--helper-path <abs>] [--timeout-ms <int>]
      WinRT 本地 OCR 粗筛（默认 zh-Hans-CN + 2x 放大，非云端精读）

  uia-tree --hwnd <hex> --pid <int> --process-start-time <filetime>
           [--max-depth <int>] [--max-nodes <int>] [--include-offscreen]
           [--helper-path <abs>] [--timeout-ms <int>]
      可选只读 UIA 树遍历探针

  --help, -h
      显示帮助信息

退出码：
  0  成功
  1  运行时或窗口状态错误（如 WINDOW_NOT_FOUND、WINDOW_MINIMIZED、WINDOW_BINDING_MISMATCH 等）
  2  参数/目标/裁剪/路径越界错误（INVALID_CONFIG、INVALID_TARGET、INVALID_CROP_RECT、PATH_OUTSIDE_OUTPUT_DIR）
`;

interface ParsedArgs {
  readonly values: Map<string, string>;
  readonly booleans: Set<string>;
}

const VALUE_FLAGS = new Set<string>([
  "--process-name",
  "--title-contains",
  "--pid",
  "--hwnd",
  "--process-start-time",
  "--output-dir",
  "--output-path",
  "--crop-norm",
  "--crop-px",
  "--coordinate-space",
  "--before",
  "--after",
  "--pixel-delta",
  "--min-changed-ratio",
  "--min-dhash-distance",
  "--image",
  "--language",
  "--scale-factor",
  "--max-depth",
  "--max-nodes",
  "--helper-path",
  "--timeout-ms",
]);

const BOOLEAN_FLAGS = new Set<string>([
  "--exclude-minimized",
  "--include-hidden",
  "--include-cloaked",
  "--include-base64",
  "--include-offscreen",
  "--help",
  "-h",
]);

const SUBCOMMAND_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  "list-windows": new Set([
    "--process-name",
    "--title-contains",
    "--pid",
    "--exclude-minimized",
    "--include-hidden",
    "--include-cloaked",
    "--helper-path",
    "--timeout-ms",
    "--help",
    "-h",
  ]),
  "inspect-window": new Set([
    "--hwnd",
    "--pid",
    "--process-start-time",
    "--helper-path",
    "--timeout-ms",
    "--help",
    "-h",
  ]),
  capture: new Set([
    "--hwnd",
    "--pid",
    "--process-start-time",
    "--output-dir",
    "--output-path",
    "--include-base64",
    "--crop-norm",
    "--crop-px",
    "--coordinate-space",
    "--helper-path",
    "--timeout-ms",
    "--help",
    "-h",
  ]),
  diff: new Set([
    "--before",
    "--after",
    "--pixel-delta",
    "--min-changed-ratio",
    "--min-dhash-distance",
    "--helper-path",
    "--timeout-ms",
    "--help",
    "-h",
  ]),
  ocr: new Set([
    "--image",
    "--hwnd",
    "--pid",
    "--process-start-time",
    "--crop-norm",
    "--crop-px",
    "--coordinate-space",
    "--language",
    "--scale-factor",
    "--helper-path",
    "--timeout-ms",
    "--help",
    "-h",
  ]),
  "uia-tree": new Set([
    "--hwnd",
    "--pid",
    "--process-start-time",
    "--max-depth",
    "--max-nodes",
    "--include-offscreen",
    "--helper-path",
    "--timeout-ms",
    "--help",
    "-h",
  ]),
};

function parseFlags(args: readonly string[], allowed: ReadonlySet<string>): ParsedArgs {
  const values = new Map<string, string>();
  const booleans = new Set<string>();

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === undefined) continue;
    if (!token.startsWith("-")) {
      throw new DesktopObserverError(
        DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
        `不支持的位置参数: ${token}`,
      );
    }

    const eqIndex = token.indexOf("=");
    const flagName = eqIndex === -1 ? token : token.slice(0, eqIndex);
    if (!allowed.has(flagName)) {
      throw new DesktopObserverError(
        DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
        `未知参数: ${flagName}`,
      );
    }

    if (BOOLEAN_FLAGS.has(flagName)) {
      if (eqIndex !== -1) {
        throw new DesktopObserverError(
          DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
          `布尔参数 ${flagName} 不接受取值`,
        );
      }
      booleans.add(flagName);
      continue;
    }

    if (!VALUE_FLAGS.has(flagName)) {
      throw new DesktopObserverError(
        DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
        `不支持的参数: ${flagName}`,
      );
    }

    let flagValue: string;
    if (eqIndex !== -1) {
      flagValue = token.slice(eqIndex + 1);
    } else {
      const next = args[i + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new DesktopObserverError(
          DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
          `参数 ${flagName} 缺少取值`,
        );
      }
      flagValue = next;
      i += 1;
    }

    if (flagValue.length === 0) {
      throw new DesktopObserverError(
        DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
        `参数 ${flagName} 不能为空`,
      );
    }

    if (values.has(flagName)) {
      throw new DesktopObserverError(
        DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
        `参数 ${flagName} 不允许重复指定`,
      );
    }
    values.set(flagName, flagValue);
  }

  return { values, booleans };
}

function requireValue(parsed: ParsedArgs, flagName: string): string {
  const val = parsed.values.get(flagName);
  if (val === undefined || val.trim().length === 0) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
      `缺少必需参数 ${flagName}`,
    );
  }
  return val;
}

function getOptionalInt(parsed: ParsedArgs, flagName: string): number | undefined {
  const raw = parsed.values.get(flagName);
  if (raw === undefined) return undefined;
  if (!/^-?\d+$/u.test(raw.trim())) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
      `参数 ${flagName} 必须是整数，收到: ${raw}`,
    );
  }
  const num = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(num)) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
      `参数 ${flagName} 超出安全整数范围`,
    );
  }
  return num;
}

function getOptionalFloat(parsed: ParsedArgs, flagName: string): number | undefined {
  const raw = parsed.values.get(flagName);
  if (raw === undefined) return undefined;
  const num = Number(raw.trim());
  if (!Number.isFinite(num)) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
      `参数 ${flagName} 必须是有限数字，收到: ${raw}`,
    );
  }
  return num;
}

function requireTarget(parsed: ParsedArgs): WindowTarget {
  const hwnd = parsed.values.get("--hwnd");
  const pidRaw = getOptionalInt(parsed, "--pid");
  const processStartTime = parsed.values.get("--process-start-time");

  if (!hwnd || pidRaw === undefined || !processStartTime) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_TARGET,
      "必须完整指定强绑定参数 --hwnd、--pid 与 --process-start-time",
    );
  }
  return { hwnd, pid: pidRaw, processStartTime };
}

function parseCropFlag(parsed: ParsedArgs): CropRect | undefined {
  const normRaw = parsed.values.get("--crop-norm");
  const pxRaw = parsed.values.get("--crop-px");
  if (normRaw !== undefined && pxRaw !== undefined) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_CROP_RECT,
      "--crop-norm 与 --crop-px 不能同时指定",
    );
  }
  if (normRaw !== undefined) {
    const parts = normRaw.split(",").map((s) => Number(s.trim()));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
      throw new DesktopObserverError(
        DESKTOP_OBSERVER_ERROR_CODES.INVALID_CROP_RECT,
        `--crop-norm 必须是 4 个逗号分隔数字 x,y,w,h，收到: ${normRaw}`,
      );
    }
    return {
      unit: "normalized",
      x: parts[0] as number,
      y: parts[1] as number,
      width: parts[2] as number,
      height: parts[3] as number,
    };
  }
  if (pxRaw !== undefined) {
    const parts = pxRaw.split(",").map((s) => s.trim());
    if (parts.length !== 4 || parts.some((s) => !/^-?\d+$/u.test(s))) {
      throw new DesktopObserverError(
        DESKTOP_OBSERVER_ERROR_CODES.INVALID_CROP_RECT,
        `--crop-px 必须是 4 个逗号分隔整数 x,y,w,h，收到: ${pxRaw}`,
      );
    }
    return {
      unit: "pixels",
      x: Number.parseInt(parts[0] as string, 10),
      y: Number.parseInt(parts[1] as string, 10),
      width: Number.parseInt(parts[2] as string, 10),
      height: Number.parseInt(parts[3] as string, 10),
    };
  }
  return undefined;
}

function exitCodeForError(error: unknown): number {
  if (
    isDesktopObserverError(error) &&
    (error.code === DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG ||
      error.code === DESKTOP_OBSERVER_ERROR_CODES.INVALID_TARGET ||
      error.code === DESKTOP_OBSERVER_ERROR_CODES.INVALID_CROP_RECT ||
      error.code === DESKTOP_OBSERVER_ERROR_CODES.PATH_OUTSIDE_OUTPUT_DIR)
  ) {
    return 2;
  }
  return 1;
}

function formatErrorPayload(error: unknown): string {
  if (isDesktopObserverError(error)) {
    return `${JSON.stringify({ error: error.toJSON() }, null, 2)}\n`;
  }
  const message = error instanceof Error ? error.message : String(error);
  return `${JSON.stringify(
    {
      error: {
        name: "Error",
        code: DESKTOP_OBSERVER_ERROR_CODES.HELPER_EXECUTION_FAILED,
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
      throw new DesktopObserverError(
        DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
        `未知子命令: ${command ?? "(空)"}；可选值为 list-windows | inspect-window | capture | diff | ocr | uia-tree`,
      );
    }

    const allowedFlags = SUBCOMMAND_FLAGS[command] as ReadonlySet<string>;
    const parsed = parseFlags(argv.slice(1), allowedFlags);
    if (parsed.booleans.has("--help") || parsed.booleans.has("-h")) {
      writeStdout(HELP_TEXT);
      return 0;
    }

    const observer = new DesktopObserver({
      outputDir: parsed.values.get("--output-dir"),
      helperPath: parsed.values.get("--helper-path"),
      timeoutMs: getOptionalInt(parsed, "--timeout-ms"),
      backend: io?.backend,
    });

    let result: unknown;

    switch (command) {
      case "list-windows": {
        result = await observer.listWindows({
          processName: parsed.values.get("--process-name"),
          titleContains: parsed.values.get("--title-contains"),
          pid: getOptionalInt(parsed, "--pid"),
          includeMinimized: !parsed.booleans.has("--exclude-minimized"),
          includeHidden: parsed.booleans.has("--include-hidden"),
          includeCloaked: parsed.booleans.has("--include-cloaked"),
        });
        break;
      }

      case "inspect-window": {
        result = await observer.inspectWindow(requireTarget(parsed));
        break;
      }

      case "capture": {
        result = await observer.capture(requireTarget(parsed), {
          crop: parseCropFlag(parsed),
          coordinateSpace: parsed.values.get("--coordinate-space") as CoordinateSpace | undefined,
          outputPath: parsed.values.get("--output-path"),
          includeBase64: parsed.booleans.has("--include-base64"),
        });
        break;
      }

      case "diff": {
        const before = requireValue(parsed, "--before");
        const after = requireValue(parsed, "--after");
        result = await observer.diff(before, after, {
          pixelDeltaThreshold: getOptionalInt(parsed, "--pixel-delta"),
          minChangedPixelRatio: getOptionalFloat(parsed, "--min-changed-ratio"),
          minDHashDistance: getOptionalInt(parsed, "--min-dhash-distance"),
        });
        break;
      }

      case "ocr": {
        const imagePath = parsed.values.get("--image");
        const hasTargetAny =
          parsed.values.has("--hwnd") ||
          parsed.values.has("--pid") ||
          parsed.values.has("--process-start-time");

        if (imagePath !== undefined && hasTargetAny) {
          throw new DesktopObserverError(
            DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
            "ocr 子命令中 --image 与窗口目标参数（--hwnd/--pid/--process-start-time）互斥",
          );
        }
        if (imagePath !== undefined) {
          result = await observer.ocrImage(imagePath, {
            language: parsed.values.get("--language"),
            scaleFactor: getOptionalFloat(parsed, "--scale-factor"),
          });
        } else {
          result = await observer.ocrWindow(requireTarget(parsed), {
            crop: parseCropFlag(parsed),
            coordinateSpace: parsed.values.get("--coordinate-space") as CoordinateSpace | undefined,
            language: parsed.values.get("--language"),
            scaleFactor: getOptionalFloat(parsed, "--scale-factor"),
          });
        }
        break;
      }

      case "uia-tree": {
        result = await observer.uiaTree(requireTarget(parsed), {
          maxDepth: getOptionalInt(parsed, "--max-depth"),
          maxNodes: getOptionalInt(parsed, "--max-nodes"),
          includeOffscreen: parsed.booleans.has("--include-offscreen"),
        });
        break;
      }

      default:
        throw new DesktopObserverError(
          DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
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
