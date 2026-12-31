/**
 * DesktopObserver 主类：只读、强绑定（hwnd + pid + processStartTime）、零焦点干扰。
 * 遵守 TOOLS_API.md：构造即完成全部配置校验，不读环境变量，不建目录，不启后台守护。
 */
import crypto from "node:crypto";
import path from "node:path";
import { NativeDesktopBackend } from "./backend/native-backend.ts";
import { DESKTOP_OBSERVER_ERROR_CODES, DesktopObserverError } from "./errors.ts";
import { SCHEMA_VERSION } from "./types.ts";
import type {
  CallOptions,
  CaptureOptions,
  CaptureResult,
  DesktopBackend,
  DesktopObserverOptions,
  DiffOptions,
  DiffResult,
  InspectWindowResult,
  ListWindowsFilter,
  ListWindowsResult,
  OcrImageOptions,
  OcrResult,
  OcrWindowOptions,
  UiaTreeOptions,
  UiaTreeResult,
  WindowTarget,
} from "./types.ts";
import {
  DEFAULT_TIMEOUT_MS,
  assertAbsolutePath,
  assertPathInsideOutputDir,
  normalizeWindowTarget,
  validateCoordinateSpace,
  validateCropRect,
  validateDiffThresholds,
  validateOcrLanguage,
  validateOcrScaleFactor,
  validateTimeoutMs,
  validateUiaLimits,
} from "./validation.ts";

function isValidBackend(candidate: unknown): candidate is DesktopBackend {
  if (typeof candidate !== "object" || candidate === null) {
    return false;
  }
  const obj = candidate as Record<string, unknown>;
  return (
    typeof obj["listWindows"] === "function" &&
    typeof obj["inspectWindow"] === "function" &&
    typeof obj["capture"] === "function" &&
    typeof obj["diff"] === "function" &&
    typeof obj["ocrImage"] === "function" &&
    typeof obj["ocrWindow"] === "function" &&
    typeof obj["uiaTree"] === "function"
  );
}

/**
 * 只读 Windows 桌面感知工具主类。
 */
export class DesktopObserver {
  private readonly outputDir?: string;
  private readonly defaultTimeoutMs: number;
  private readonly backend: DesktopBackend;

  constructor(options?: DesktopObserverOptions) {
    const opts = options ?? {};

    if (opts.outputDir !== undefined) {
      this.outputDir = assertAbsolutePath(opts.outputDir, "outputDir");
    }

    let helperPath: string | undefined;
    if (opts.helperPath !== undefined) {
      helperPath = assertAbsolutePath(opts.helperPath, "helperPath");
    }

    this.defaultTimeoutMs = validateTimeoutMs(opts.timeoutMs, DEFAULT_TIMEOUT_MS);

    if (opts.backend !== undefined) {
      if (!isValidBackend(opts.backend)) {
        throw new DesktopObserverError(
          DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
          "backend 必须实现 listWindows/inspectWindow/capture/diff/ocrImage/ocrWindow/uiaTree 方法",
        );
      }
      this.backend = opts.backend;
    } else {
      this.backend = new NativeDesktopBackend(helperPath);
    }
  }

  /**
   * 仅枚举顶层窗口只读元信息（供宿主或人工挑选后构造 WindowTarget），不截图、不读正文。
   */
  async listWindows(filter?: ListWindowsFilter): Promise<ListWindowsResult> {
    const f = filter ?? {};
    if (
      f.pid !== undefined &&
      (typeof f.pid !== "number" || !Number.isInteger(f.pid) || f.pid <= 0)
    ) {
      throw new DesktopObserverError(
        DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
        `filter.pid 必须是正整数，收到: ${String(f.pid)}`,
      );
    }
    const timeoutMs = validateTimeoutMs(f.timeoutMs, this.defaultTimeoutMs);
    const result = await this.backend.listWindows(
      {
        processName: f.processName,
        titleContains: f.titleContains,
        pid: f.pid,
        includeMinimized: f.includeMinimized ?? true,
        includeHidden: f.includeHidden ?? false,
        includeCloaked: f.includeCloaked ?? false,
      },
      { timeoutMs, signal: f.signal },
    );
    return { ...result, schemaVersion: SCHEMA_VERSION };
  }

  /**
   * 校验强绑定 WindowTarget 并返回实时窗口状态及是否可后台捕获。
   */
  async inspectWindow(
    target: WindowTarget,
    options?: CallOptions,
  ): Promise<InspectWindowResult> {
    const normalizedTarget = normalizeWindowTarget(target);
    const timeoutMs = validateTimeoutMs(options?.timeoutMs, this.defaultTimeoutMs);
    const result = await this.backend.inspectWindow(normalizedTarget, {
      timeoutMs,
      signal: options?.signal,
    });
    return { ...result, schemaVersion: SCHEMA_VERSION };
  }

  /**
   * 对强绑定窗口执行后台 PrintWindow(PW_RENDERFULLCONTENT) 截图与可选裁剪。
   * 未传 outputPath 且未配置 outputDir 时，必须设置 includeBase64=true 以纯内存返回。
   */
  async capture(target: WindowTarget, options?: CaptureOptions): Promise<CaptureResult> {
    const normalizedTarget = normalizeWindowTarget(target);
    const opts = options ?? {};
    const timeoutMs = validateTimeoutMs(opts.timeoutMs, this.defaultTimeoutMs);
    const coordinateSpace = validateCoordinateSpace(opts.coordinateSpace);
    const crop = opts.crop !== undefined ? validateCropRect(opts.crop) : undefined;
    const includeBase64 = opts.includeBase64 ?? false;

    let resolvedOutputPath: string | undefined;
    if (opts.outputPath !== undefined) {
      if (this.outputDir !== undefined) {
        resolvedOutputPath = assertPathInsideOutputDir(opts.outputPath, this.outputDir);
      } else {
        resolvedOutputPath = assertAbsolutePath(opts.outputPath, "outputPath");
      }
    } else if (this.outputDir !== undefined) {
      const nonce = crypto.randomBytes(4).toString("hex");
      const filename = `capture-${Date.now()}-${nonce}.png`;
      resolvedOutputPath = assertPathInsideOutputDir(
        path.join(this.outputDir, filename),
        this.outputDir,
      );
    }

    if (resolvedOutputPath === undefined && !includeBase64) {
      throw new DesktopObserverError(
        DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
        "capture 必须显式提供 outputPath、构造时指定 outputDir，或设置 includeBase64=true",
      );
    }

    const result = await this.backend.capture(
      {
        target: normalizedTarget,
        crop,
        coordinateSpace,
        outputPath: resolvedOutputPath,
        includeBase64,
      },
      { timeoutMs, signal: opts.signal },
    );
    return { ...result, schemaVersion: SCHEMA_VERSION };
  }

  /**
   * 比较两张本地 PNG 文件的像素与 dHash 差异（零 API 成本）。
   */
  async diff(
    beforeImagePath: string,
    afterImagePath: string,
    options?: DiffOptions,
  ): Promise<DiffResult> {
    const beforePath = assertAbsolutePath(beforeImagePath, "beforeImagePath");
    const afterPath = assertAbsolutePath(afterImagePath, "afterImagePath");
    const thresholds = validateDiffThresholds(options);
    const timeoutMs = validateTimeoutMs(options?.timeoutMs, this.defaultTimeoutMs);

    const result = await this.backend.diff(
      {
        beforePath,
        afterPath,
        pixelDeltaThreshold: thresholds.pixelDeltaThreshold,
        minChangedPixelRatio: thresholds.minChangedPixelRatio,
        minDHashDistance: thresholds.minDHashDistance,
      },
      { timeoutMs, signal: options?.signal },
    );
    return { ...result, schemaVersion: SCHEMA_VERSION };
  }

  /**
   * 对本地 PNG 文件执行 WinRT OCR 本地粗筛。
   */
  async ocrImage(imagePath: string, options?: OcrImageOptions): Promise<OcrResult> {
    const absImagePath = assertAbsolutePath(imagePath, "imagePath");
    const language = validateOcrLanguage(options?.language);
    const scaleFactor = validateOcrScaleFactor(options?.scaleFactor);
    const timeoutMs = validateTimeoutMs(options?.timeoutMs, this.defaultTimeoutMs);

    const result = await this.backend.ocrImage(
      {
        imagePath: absImagePath,
        language,
        scaleFactor,
      },
      { timeoutMs, signal: options?.signal },
    );
    return { ...result, schemaVersion: SCHEMA_VERSION };
  }

  /**
   * 对强绑定窗口内存直连捕获并执行 WinRT OCR 本地粗筛（零磁盘临时文件）。
   */
  async ocrWindow(target: WindowTarget, options?: OcrWindowOptions): Promise<OcrResult> {
    const normalizedTarget = normalizeWindowTarget(target);
    const opts = options ?? {};
    const coordinateSpace = validateCoordinateSpace(opts.coordinateSpace);
    const crop = opts.crop !== undefined ? validateCropRect(opts.crop) : undefined;
    const language = validateOcrLanguage(opts.language);
    const scaleFactor = validateOcrScaleFactor(opts.scaleFactor);
    const timeoutMs = validateTimeoutMs(opts.timeoutMs, this.defaultTimeoutMs);

    const result = await this.backend.ocrWindow(
      {
        target: normalizedTarget,
        crop,
        coordinateSpace,
        language,
        scaleFactor,
      },
      { timeoutMs, signal: opts.signal },
    );
    return { ...result, schemaVersion: SCHEMA_VERSION };
  }

  /**
   * 对强绑定窗口执行只读 UIA 树遍历（受 maxDepth / maxNodes 硬上限保护）。
   */
  async uiaTree(target: WindowTarget, options?: UiaTreeOptions): Promise<UiaTreeResult> {
    const normalizedTarget = normalizeWindowTarget(target);
    const opts = options ?? {};
    const { maxDepth, maxNodes } = validateUiaLimits(opts.maxDepth, opts.maxNodes);
    const timeoutMs = validateTimeoutMs(opts.timeoutMs, this.defaultTimeoutMs);

    const result = await this.backend.uiaTree(
      {
        target: normalizedTarget,
        maxDepth,
        maxNodes,
        includeOffscreen: opts.includeOffscreen ?? false,
      },
      { timeoutMs, signal: opts.signal },
    );
    return { ...result, schemaVersion: SCHEMA_VERSION };
  }
}
