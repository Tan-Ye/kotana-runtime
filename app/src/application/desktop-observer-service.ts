/**
 * 只读桌面感知应用服务（Module 2）。
 *
 * 核心链路：
 * 1. L0 只读枚举窗口元信息，不截图、不读正文；
 * 2. 新增绑定强制 confirm=true + 完整三元组（hwnd/pid/processStartTime）+ inspectWindow 核验；
 * 3. 观测流程：急停门禁 -> PrintWindow 捕获 -> 空白帧保护 -> SHA-256/diff 帧变化检测
 *    -> 可选 WinRT OCR 本地粗筛 ->（仅变化且允许外发且预算放行）L3 vision 精读（默认 maxTokens=4096）；
 * 4. 遭遇 WINDOW_BINDING_MISMATCH 立即自动解防（enabled=false, health="binding_mismatch"），
 *    杜绝 PID/HWND 复用串号；遭遇最小化/隐藏/遮罩绝不自动还原或抢焦点；
 * 5. 视觉模型返回 finishReason="length" 且正文为空时诚实标注 vision_truncated，绝不伪造内容。
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, unlink } from "node:fs/promises";
import path from "node:path";
import type { CognitionProfile } from "../domain/cognition.js";
import { CognitionGatewayError } from "../domain/cognition.js";
import {
  DESKTOP_OBSERVER_SCHEMA_VERSION,
  buildDesktopVisionPrompt,
  createDefaultDesktopObserverSettings,
  mergeDesktopObserverSettings,
  parseDesktopVisionAnalysis,
  type DesktopAuditKind,
  type DesktopAuditRecord,
  type DesktopBinding,
  type DesktopBindingCoordinateSpace,
  type DesktopBindingCropRect,
  type DesktopBindingHealth,
  type DesktopBindingPrivacy,
  type DesktopObservationRecord,
  type DesktopObservationStatus,
  type DesktopObserverSettings,
  type DesktopReadingMode,
  type UpdateDesktopObserverSettingsInput,
} from "../domain/desktop-observer.js";
import { ExecutionPausedError } from "../domain/execution-control.js";
import { createDomainId } from "../domain/identity.js";
import { createMessage } from "../domain/message.js";
import type { CognitionGateway } from "../ports/cognition-gateway.js";
import type { ExecutionControl } from "../ports/execution-control.js";
import type {
  DesktopListWindowsFilter,
  DesktopListWindowsResult,
  DesktopObserverPort,
  DesktopUiaTreeOptions,
  DesktopUiaTreeResult,
  DesktopWindowTarget,
} from "../ports/desktop-observer.js";
import {
  DESKTOP_OBSERVER_PORT_ERROR_CODES,
  isDesktopObserverPortError,
} from "../ports/desktop-observer.js";
import type {
  DesktopObservationListOptions,
  DesktopObserverStore,
} from "../ports/desktop-observer-store.js";

export interface DesktopObserverServiceOptions {
  readonly port: DesktopObserverPort;
  readonly store: DesktopObserverStore;
  /** 缓存帧目录（位于 `<dataDir>/cache/desktop-observer`，绝对路径）。 */
  readonly cacheDir: string;
  readonly cognitionGateway: Pick<
    CognitionGateway,
    "runLocal" | "evaluateAccess" | "complete"
  >;
  readonly executionControl?: Pick<
    ExecutionControl,
    "isPaused" | "registerRun"
  >;
  readonly now?: () => string;
}

export interface DesktopObserverCounters {
  readonly captures: number;
  readonly unchangedSkipped: number;
  readonly ocrSkipped: number;
  readonly blankSkipped: number;
  readonly visionCalls: number;
  readonly visionTruncated: number;
  readonly blockedByPause: number;
  readonly blockedByBudget: number;
  readonly blockedByPrivacy: number;
  readonly mismatchDisarmed: number;
}

export interface DesktopObserverSnapshot {
  readonly settings: DesktopObserverSettings;
  readonly bindings: readonly DesktopBinding[];
  readonly recentObservations: readonly DesktopObservationRecord[];
  readonly recentAudits: readonly DesktopAuditRecord[];
  readonly counters: DesktopObserverCounters;
  readonly paused: boolean;
  readonly pollingActive: boolean;
}

export interface BindDesktopWindowInput {
  readonly label: string;
  readonly target: DesktopWindowTarget;
  readonly crop?: DesktopBindingCropRect;
  readonly coordinateSpace?: DesktopBindingCoordinateSpace;
  readonly readingMode?: DesktopReadingMode;
  readonly privacy?: DesktopBindingPrivacy;
  readonly visionEnabled?: boolean;
  readonly requireOcrTextChange?: boolean;
  readonly enabled?: boolean;
  /** 新增强绑定必须显式二次确认（confirm=true）。 */
  readonly confirm?: boolean;
}

export interface UpdateDesktopBindingPatch {
  readonly label?: string;
  readonly crop?: DesktopBindingCropRect | null;
  readonly coordinateSpace?: DesktopBindingCoordinateSpace;
  readonly readingMode?: DesktopReadingMode;
  readonly privacy?: DesktopBindingPrivacy;
  readonly visionEnabled?: boolean;
  readonly requireOcrTextChange?: boolean;
  readonly enabled?: boolean;
}

export interface ObserveDesktopBindingOptions {
  readonly initiator?: "user" | "autonomous";
  readonly forceVision?: boolean;
  readonly customPrompt?: string;
  readonly channel?: string;
  readonly signal?: AbortSignal;
}

export interface PollDesktopBindingsResult {
  readonly paused: boolean;
  readonly results: readonly DesktopObservationRecord[];
}

const PAUSED_MESSAGE =
  "已急停：已停止桌面感知与视觉精读，请先恢复执行。";

export class DesktopObserverService {
  private readonly port: DesktopObserverPort;
  private readonly store: DesktopObserverStore;
  private readonly cacheDir: string;
  private readonly cognitionGateway: Pick<
    CognitionGateway,
    "runLocal" | "evaluateAccess" | "complete"
  >;
  private readonly executionControl:
    | Pick<ExecutionControl, "isPaused" | "registerRun">
    | undefined;
  private readonly now: () => string;

  private pollingTimer: ReturnType<typeof setInterval> | undefined;
  private activePollIntervalMs: number | undefined;
  private pollInFlight = false;
  /** 按 bindingId 串行化观测与解绑，避免并发覆盖缓存帧或重复调用 vision。 */
  private readonly bindingLocks = new Map<string, Promise<void>>();

  private readonly counters = {
    captures: 0,
    unchangedSkipped: 0,
    ocrSkipped: 0,
    blankSkipped: 0,
    visionCalls: 0,
    visionTruncated: 0,
    blockedByPause: 0,
    blockedByBudget: 0,
    blockedByPrivacy: 0,
    mismatchDisarmed: 0,
  };

  constructor(options: DesktopObserverServiceOptions) {
    const trimmedCache = options.cacheDir.trim();
    if (!trimmedCache || !path.isAbsolute(trimmedCache)) {
      throw new Error(
        `DesktopObserverService cacheDir 必须是非空绝对路径: ${options.cacheDir}`,
      );
    }
    this.port = options.port;
    this.store = options.store;
    this.cacheDir = path.resolve(trimmedCache);
    this.cognitionGateway = options.cognitionGateway;
    this.executionControl = options.executionControl;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 读取完整只读状态快照。 */
  async getSnapshot(): Promise<DesktopObserverSnapshot> {
    const [settings, bindings, recentObservations, recentAudits] =
      await Promise.all([
        this.getSettings(),
        this.store.listBindings(),
        this.store.listObservations({ limit: 30 }),
        this.store.listAudits(40),
      ]);
    return {
      settings,
      bindings,
      recentObservations,
      recentAudits,
      counters: { ...this.counters },
      paused: this.executionControl?.isPaused() ?? false,
      pollingActive: this.pollingTimer !== undefined,
    };
  }

  async getSettings(): Promise<DesktopObserverSettings> {
    const stored = await this.store.loadSettings();
    if (stored !== null) return stored;
    const defaults = createDefaultDesktopObserverSettings(this.now());
    await this.store.saveSettings(defaults);
    return defaults;
  }

  async updateSettings(
    patch: UpdateDesktopObserverSettingsInput,
  ): Promise<DesktopObserverSettings> {
    const current = await this.getSettings();
    const next = mergeDesktopObserverSettings(current, patch, this.now());
    await this.store.saveSettings(next);
    await this.appendAudit(
      "settings.updated",
      `更新桌面感知设置（visionOutbound=${next.visionOutboundEnabled}, ocrPreScreen=${next.ocrPreScreenEnabled}, maxTokens=${next.visionMaxTokens}, polling=${next.pollingEnabled}）`,
    );
    // 联动轮询定时器热生效：急停态或关闭开关时立即停止，开启或改间隔时按新配置重建
    if (!next.pollingEnabled || this.executionControl?.isPaused()) {
      this.stopPolling();
    } else if (
      this.pollingTimer === undefined ||
      this.activePollIntervalMs !== next.pollIntervalMs
    ) {
      await this.startPolling();
    }
    return next;
  }

  async listObservations(
    options?: DesktopObservationListOptions,
  ): Promise<readonly DesktopObservationRecord[]> {
    return this.store.listObservations(options);
  }

  async listAudits(limit = 50): Promise<readonly DesktopAuditRecord[]> {
    return this.store.listAudits(limit);
  }

  async listBindings(): Promise<readonly DesktopBinding[]> {
    return this.store.listBindings();
  }

  /** 只读枚举顶层窗口元信息（不截图、不读正文）。 */
  async listWindows(
    filter?: DesktopListWindowsFilter,
  ): Promise<DesktopListWindowsResult> {
    return this.withAbortControl(filter?.signal, async (signal) =>
      this.cognitionGateway.runLocal("L0", () =>
        this.port.listWindows({
          ...(filter ?? {}),
          signal,
        }),
      ),
    );
  }

  /** 新增显式确认的强绑定窗口。 */
  async bindWindow(input: BindDesktopWindowInput): Promise<DesktopBinding> {
    if (input.confirm !== true) {
      throw new Error("新增桌面窗口绑定需要显式确认（confirm=true）");
    }
    const label = input.label.trim();
    if (!label) {
      throw new Error("绑定标签 label 不能为空");
    }

    const inspected = await this.withAbortControl(undefined, (signal) =>
      this.port.inspectWindow(input.target, { signal }),
    );
    const win = inspected.window;
    const target: DesktopWindowTarget = {
      hwnd: win.hwnd,
      pid: win.pid,
      processStartTime: win.processStartTime,
    };

    const existing = await this.store.listBindings();
    const duplicate = existing.find(
      (item) =>
        item.target.hwnd.toLowerCase() === target.hwnd.toLowerCase() &&
        item.target.pid === target.pid &&
        item.target.processStartTime === target.processStartTime,
    );
    if (duplicate !== undefined) {
      throw new Error(
        `该窗口三元组已绑定（bindingId=${duplicate.id}, label=${duplicate.label}）`,
      );
    }

    const nowIso = this.now();
    const binding: DesktopBinding = {
      id: `bind-${createDomainId().slice(0, 8)}`,
      label,
      target,
      ...(input.crop === undefined ? {} : { crop: input.crop }),
      coordinateSpace: input.coordinateSpace ?? "window",
      readingMode: input.readingMode ?? "chat_transcript",
      privacy: input.privacy ?? "private",
      visionEnabled: input.visionEnabled ?? true,
      requireOcrTextChange: input.requireOcrTextChange ?? false,
      enabled: input.enabled ?? true,
      health: windowStateToHealth(win.state),
      windowTitleSnapshot: win.title,
      processNameSnapshot: win.processName,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await this.store.saveBindings([...existing, binding]);
    await this.appendAudit(
      "binding.added",
      `新增桌面绑定：${binding.label}（${win.processName} ${win.hwnd} pid=${win.pid}）`,
      binding.id,
    );
    return binding;
  }

  /** 更新绑定配置（不能篡改强绑定三元组 target）。 */
  async updateBinding(
    bindingId: string,
    patch: UpdateDesktopBindingPatch,
  ): Promise<DesktopBinding> {
    const bindings = await this.store.listBindings();
    const index = bindings.findIndex((item) => item.id === bindingId);
    if (index === -1) {
      throw new Error(`未找到桌面绑定：${bindingId}`);
    }
    const current = bindings[index] as DesktopBinding;
    const label =
      patch.label === undefined ? current.label : patch.label.trim();
    if (!label) {
      throw new Error("绑定标签 label 不能为空");
    }

    const nextBase: DesktopBinding = {
      ...current,
      label,
      coordinateSpace: patch.coordinateSpace ?? current.coordinateSpace,
      readingMode: patch.readingMode ?? current.readingMode,
      privacy: patch.privacy ?? current.privacy,
      visionEnabled: patch.visionEnabled ?? current.visionEnabled,
      requireOcrTextChange:
        patch.requireOcrTextChange ?? current.requireOcrTextChange,
      enabled: patch.enabled ?? current.enabled,
      updatedAt: this.now(),
    };

    let next: DesktopBinding;
    if (patch.crop === null) {
      const { crop: _removed, ...withoutCrop } = nextBase;
      next = withoutCrop;
    } else if (patch.crop !== undefined) {
      next = { ...nextBase, crop: patch.crop };
    } else {
      next = nextBase;
    }

    const updated = [...bindings];
    updated[index] = next;
    await this.store.saveBindings(updated);
    await this.appendAudit(
      "binding.updated",
      `更新桌面绑定：${next.label}`,
      next.id,
    );
    return next;
  }

  /** 移除绑定并清理对应本地缓存帧（与同 bindingId 的观测串行）。 */
  async removeBinding(bindingId: string): Promise<boolean> {
    return this.withBindingLock(bindingId, async () => {
      const bindings = await this.store.listBindings();
      const target = bindings.find((item) => item.id === bindingId);
      if (target === undefined) {
        return false;
      }
      await this.store.saveBindings(
        bindings.filter((item) => item.id !== bindingId),
      );
      await rm(this.bindingCacheDir(bindingId), {
        recursive: true,
        force: true,
      }).catch(() => undefined);
      await this.appendAudit(
        "binding.removed",
        `移除桌面绑定：${target.label}`,
        bindingId,
      );
      return true;
    });
  }

  /** 执行单次绑定窗口只读观测（变化检测 + OCR 粗筛 + 按需 vision 精读，同绑定严格串行）。 */
  async observeBinding(
    bindingId: string,
    options?: ObserveDesktopBindingOptions,
  ): Promise<DesktopObservationRecord> {
    return this.withBindingLock(bindingId, () =>
      this.observeBindingUnlocked(bindingId, options),
    );
  }

  private async observeBindingUnlocked(
    bindingId: string,
    options?: ObserveDesktopBindingOptions,
  ): Promise<DesktopObservationRecord> {
    const startedMs = Date.now();
    const initiator = options?.initiator ?? "user";
    const forceVision = options?.forceVision ?? false;

    if (this.executionControl?.isPaused()) {
      this.counters.blockedByPause += 1;
      await this.appendAudit(
        "observe.blocked_paused",
        `急停状态拦截桌面观测（bindingId=${bindingId}, initiator=${initiator}）`,
        bindingId,
      );
      throw new ExecutionPausedError(PAUSED_MESSAGE);
    }

    const bindings = await this.store.listBindings();
    const binding = bindings.find((item) => item.id === bindingId);
    if (binding === undefined) {
      throw new Error(`未找到桌面绑定：${bindingId}`);
    }

    const settings = await this.getSettings();
    const dir = this.bindingCacheDir(binding.id);
    const currentPath = path.join(dir, "current.png");
    const previousPath = path.join(dir, "previous.png");
    await mkdir(dir, { recursive: true });

    return this.withAbortControl(options?.signal, async (signal) => {
      // 1. L1 后台局部截图
      let capture;
      try {
        capture = await this.cognitionGateway.runLocal("L1", () =>
          this.port.capture(binding.target, {
            ...(binding.crop === undefined ? {} : { crop: binding.crop }),
            coordinateSpace: binding.coordinateSpace,
            outputPath: currentPath,
            includeBase64: false,
            signal,
          }),
        );
        this.counters.captures += 1;
      } catch (error) {
        return this.handleCaptureError(binding, error, startedMs);
      }

      const nowIso = this.now();
      const frameSha256 = capture.fingerprint.sha256;

      // 2. 空白帧保护
      if (capture.fingerprint.isLikelyBlank) {
        this.counters.blankSkipped += 1;
        await this.patchBindingState(binding.id, {
          health: "active",
          lastCheckedAt: nowIso,
        });
        return this.recordObservation({
          binding,
          status: "blank_frame",
          changed: false,
          usedCloudApi: false,
          frameSha256,
          diagnostic: "捕获帧近似空白/纯色，已跳过 OCR 与云端视觉精读。",
          capturedAt: nowIso,
          startedMs,
        });
      }

      // 3. L1 帧变化检测（SHA-256 短路 -> diff 像素/dHash）
      const hasPrevious = existsSync(previousPath);
      let changed = true;
      let diffReason = "initial_frame";
      let changedPixelRatio: number | undefined;
      let dHashDistance: number | undefined;

      if (hasPrevious && binding.lastFrameSha256 === frameSha256) {
        changed = false;
        diffReason = "exact_match";
        changedPixelRatio = 0;
        dHashDistance = 0;
      } else if (hasPrevious) {
        const diffRes = await this.cognitionGateway.runLocal("L1", () =>
          this.port.diff(previousPath, currentPath, {
            pixelDeltaThreshold: settings.diffPixelDeltaThreshold,
            minChangedPixelRatio: settings.diffMinChangedPixelRatio,
            minDHashDistance: settings.diffMinDHashDistance,
            signal,
          }),
        );
        changed = diffRes.changed;
        diffReason = diffRes.reason;
        changedPixelRatio = diffRes.changedPixelRatio;
        dHashDistance = diffRes.dHashDistance;
      }

      if (!changed && !forceVision) {
        this.counters.unchangedSkipped += 1;
        await this.patchBindingState(binding.id, {
          health: "active",
          lastCheckedAt: nowIso,
        });
        return this.recordObservation({
          binding,
          status: "unchanged",
          changed: false,
          diffReason,
          changedPixelRatio,
          dHashDistance,
          usedCloudApi: false,
          frameSha256,
          capturedAt: nowIso,
          startedMs,
        });
      }

      // 4. 可选 WinRT OCR 本地粗筛（失败不阻断主流程）
      let ocrText: string | undefined;
      let ocrNormalizedText: string | undefined;
      let ocrTextSha256: string | undefined;
      let ocrError: string | undefined;

      if (settings.ocrPreScreenEnabled) {
        try {
          const ocrRes = await this.cognitionGateway.runLocal("L1", () =>
            this.port.ocrImage(currentPath, {
              language: settings.ocrLanguage,
              scaleFactor: settings.ocrScaleFactor,
              signal,
            }),
          );
          ocrText = ocrRes.text;
          ocrNormalizedText = ocrRes.normalizedText;
          ocrTextSha256 = ocrRes.textSha256;
        } catch (error) {
          ocrError =
            error instanceof Error ? error.message : String(error);
        }
      }

      if (
        !forceVision &&
        binding.requireOcrTextChange &&
        ocrTextSha256 !== undefined &&
        binding.lastOcrTextSha256 !== undefined &&
        ocrTextSha256 === binding.lastOcrTextSha256
      ) {
        this.counters.ocrSkipped += 1;
        await this.promoteFrame(currentPath, previousPath);
        await this.patchBindingState(binding.id, {
          health: "active",
          lastCheckedAt: nowIso,
          lastFrameSha256: frameSha256,
        });
        return this.recordObservation({
          binding,
          status: "ocr_unchanged",
          changed: true,
          diffReason,
          changedPixelRatio,
          dHashDistance,
          ocrText,
          ocrNormalizedText,
          ocrTextSha256,
          usedCloudApi: false,
          frameSha256,
          diagnostic: "画面像素有变化，但 WinRT OCR 文本指纹未变化，已跳过云端精读。",
          capturedAt: nowIso,
          startedMs,
        });
      }

      // 5. 隐私与外发开关门禁
      if (binding.privacy === "local_only") {
        this.counters.blockedByPrivacy += 1;
        await this.promoteFrame(currentPath, previousPath);
        await this.patchBindingState(binding.id, {
          health: "active",
          lastCheckedAt: nowIso,
          lastFrameSha256: frameSha256,
          ...(ocrTextSha256 === undefined
            ? {}
            : { lastOcrTextSha256: ocrTextSha256 }),
        });
        await this.appendAudit(
          "vision.outbound_blocked",
          `拦截 local_only 桌面绑定外发：${binding.label}`,
          binding.id,
        );
        return this.recordObservation({
          binding,
          status: "local_only_skipped",
          changed: true,
          diffReason,
          changedPixelRatio,
          dHashDistance,
          ocrText,
          ocrNormalizedText,
          ocrTextSha256,
          ocrError,
          usedCloudApi: false,
          frameSha256,
          diagnostic: "该绑定设为仅本地保留（local_only），已跳过云端视觉精读。",
          capturedAt: nowIso,
          startedMs,
        });
      }

      if (!settings.visionOutboundEnabled || !binding.visionEnabled) {
        this.counters.blockedByPrivacy += 1;
        await this.promoteFrame(currentPath, previousPath);
        await this.patchBindingState(binding.id, {
          health: "active",
          lastCheckedAt: nowIso,
          lastFrameSha256: frameSha256,
          ...(ocrTextSha256 === undefined
            ? {}
            : { lastOcrTextSha256: ocrTextSha256 }),
        });
        await this.appendAudit(
          "vision.outbound_blocked",
          `视觉外发开关关闭，跳过云端精读：${binding.label}`,
          binding.id,
        );
        return this.recordObservation({
          binding,
          status: "vision_disabled",
          changed: true,
          diffReason,
          changedPixelRatio,
          dHashDistance,
          ocrText,
          ocrNormalizedText,
          ocrTextSha256,
          ocrError,
          usedCloudApi: false,
          frameSha256,
          diagnostic: !settings.visionOutboundEnabled
            ? "宿主级 visionOutboundEnabled 已关闭，仅完成本地变化检测与 OCR 粗筛。"
            : "该绑定已禁用 visionEnabled，仅完成本地变化检测与 OCR 粗筛。",
          capturedAt: nowIso,
          startedMs,
        });
      }

      // 6. CognitionGateway 预算水位预检（拒绝时不覆盖 previous.png，保留变化待恢复再读）
      const profile: CognitionProfile = {
        level: "L3",
        role: "vision",
        category: "multimodal",
        autonomous: initiator === "autonomous",
        priority: initiator === "autonomous" ? "background" : "normal",
        purpose: "vision.desktop_observe",
      };
      const access = await this.cognitionGateway.evaluateAccess(profile);
      if (!access.allowed) {
        if (access.code === "AUTONOMOUS_PAUSED") {
          this.counters.blockedByPause += 1;
        } else {
          this.counters.blockedByBudget += 1;
        }
        await this.patchBindingState(binding.id, {
          health: "active",
          lastCheckedAt: nowIso,
        });
        await this.appendAudit(
          "vision.budget_blocked",
          `网关拦截桌面视觉精读（${access.code ?? "DENIED"}）：${access.reason ?? "预算或暂停限制"}`,
          binding.id,
        );
        return this.recordObservation({
          binding,
          status: "budget_blocked",
          changed: true,
          diffReason,
          changedPixelRatio,
          dHashDistance,
          ocrText,
          ocrNormalizedText,
          ocrTextSha256,
          ocrError,
          usedCloudApi: false,
          frameSha256,
          diagnostic: access.reason ?? "认知网关已拦截本次视觉精读请求。",
          capturedAt: nowIso,
          startedMs,
        });
      }

      // 7. 调用 CognitionGateway vision 角色精读（强制默认 maxTokens=4096 防推理思考耗尽）
      const imageBuffer = await readFile(currentPath);
      const prompt = buildDesktopVisionPrompt(
        binding.readingMode,
        binding.label,
        options?.customPrompt,
      );
      let response;
      try {
        response = await this.cognitionGateway.complete({
          messages: [
            createMessage({
              role: "user",
              content: prompt,
              createdAt: nowIso,
            }),
          ],
          attachments: [
            {
              kind: "image",
              mimeType: "image/png",
              dataBase64: imageBuffer.toString("base64"),
              name: `${binding.id}.png`,
            },
          ],
          temperature: 0.1,
          maxTokens: settings.visionMaxTokens,
          metadata: {
            purpose: "vision.desktop_observe",
            channel: options?.channel ?? (initiator === "autonomous" ? "system" : "cli"),
            cognition: profile,
          },
          signal,
        });
      } catch (error) {
        if (error instanceof CognitionGatewayError) {
          if (error.code === "AUTONOMOUS_PAUSED") {
            this.counters.blockedByPause += 1;
          } else {
            this.counters.blockedByBudget += 1;
          }
          await this.patchBindingState(binding.id, {
            health: "active",
            lastCheckedAt: nowIso,
          });
          await this.appendAudit(
            "vision.budget_blocked",
            `网关并发阶段拦截桌面视觉精读（${error.code}）：${error.message}`,
            binding.id,
          );
          return this.recordObservation({
            binding,
            status: "budget_blocked",
            changed: true,
            diffReason,
            changedPixelRatio,
            dHashDistance,
            ocrText,
            ocrNormalizedText,
            ocrTextSha256,
            ocrError,
            usedCloudApi: false,
            frameSha256,
            diagnostic: error.message,
            capturedAt: nowIso,
            startedMs,
          });
        }
        throw error;
      }
      this.counters.visionCalls += 1;

      const trimmedContent = response.content.trim();
      if (response.finishReason === "length" && trimmedContent.length === 0) {
        this.counters.visionTruncated += 1;
        await this.patchBindingState(binding.id, {
          health: "active",
          lastCheckedAt: nowIso,
        });
        await this.appendAudit(
          "vision.truncated",
          `视觉精读输出被截断（maxTokens=${settings.visionMaxTokens}，思考 token 耗尽导致正文为空）`,
          binding.id,
        );
        return this.recordObservation({
          binding,
          status: "vision_truncated",
          changed: true,
          diffReason,
          changedPixelRatio,
          dHashDistance,
          ocrText,
          ocrNormalizedText,
          ocrTextSha256,
          ocrError,
          usedCloudApi: true,
          frameSha256,
          diagnostic: `视觉模型在 maxTokens=${settings.visionMaxTokens} 下返回 finishReason="length" 且正文为空（可能推理思考耗尽上限），请适当提高 visionMaxTokens。`,
          capturedAt: nowIso,
          startedMs,
        });
      }

      const analysis = parseDesktopVisionAnalysis(
        trimmedContent,
        binding.readingMode,
      );
      await this.promoteFrame(currentPath, previousPath);
      await this.patchBindingState(binding.id, {
        health: "active",
        lastCheckedAt: nowIso,
        lastObservedAt: nowIso,
        lastFrameSha256: frameSha256,
        ...(ocrTextSha256 === undefined
          ? {}
          : { lastOcrTextSha256: ocrTextSha256 }),
      });
      await this.appendAudit(
        "vision.completed",
        `完成桌面视觉精读：${binding.label}（${analysis.summary.slice(0, 80)}）`,
        binding.id,
      );
      return this.recordObservation({
        binding,
        status: "observed",
        changed: true,
        diffReason,
        changedPixelRatio,
        dHashDistance,
        ocrText,
        ocrNormalizedText,
        ocrTextSha256,
        ocrError,
        usedCloudApi: true,
        visionAnalysis: analysis,
        frameSha256,
        capturedAt: nowIso,
        startedMs,
      });
    });
  }

  /** 对所有已启用且未失配的绑定执行一轮自主观测（急停时立即返回 0 API 调用）。 */
  async pollEnabledBindings(options?: {
    readonly signal?: AbortSignal;
  }): Promise<PollDesktopBindingsResult> {
    if (this.executionControl?.isPaused()) {
      return { paused: true, results: [] };
    }
    const bindings = await this.store.listBindings();
    const active = bindings.filter(
      (item) => item.enabled && item.health !== "binding_mismatch",
    );
    const results: DesktopObservationRecord[] = [];
    for (const binding of active) {
      if (this.executionControl?.isPaused()) {
        return { paused: true, results };
      }
      try {
        const rec = await this.observeBinding(binding.id, {
          initiator: "autonomous",
          channel: "system",
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
        });
        results.push(rec);
      } catch (error) {
        if (error instanceof ExecutionPausedError) {
          return { paused: true, results };
        }
        results.push(
          await this.recordObservation({
            binding,
            status: "error",
            changed: false,
            usedCloudApi: false,
            diagnostic:
              error instanceof Error ? error.message : String(error),
            capturedAt: this.now(),
            startedMs: Date.now(),
          }),
        );
      }
    }
    return { paused: false, results };
  }

  /** 对绑定窗口执行可选只读 UIA 树遍历。 */
  async inspectUiaTree(
    bindingId: string,
    options?: DesktopUiaTreeOptions,
  ): Promise<DesktopUiaTreeResult> {
    if (this.executionControl?.isPaused()) {
      throw new ExecutionPausedError(PAUSED_MESSAGE);
    }
    const bindings = await this.store.listBindings();
    const binding = bindings.find((item) => item.id === bindingId);
    if (binding === undefined) {
      throw new Error(`未找到桌面绑定：${bindingId}`);
    }
    const result = await this.withAbortControl(options?.signal, (signal) =>
      this.cognitionGateway.runLocal("L0", () =>
        this.port.uiaTree(binding.target, {
          ...(options ?? {}),
          signal,
        }),
      ),
    );
    await this.appendAudit(
      "uia.inspected",
      `完成只读 UIA 探测：${binding.label}（nodes=${result.nodeCount}）`,
      binding.id,
    );
    return result;
  }

  /** 按当前设置启动受控后台轮询（单飞防重入，急停时拒绝启动，使用 unref 不阻止进程退出）。 */
  async startPolling(): Promise<boolean> {
    if (this.executionControl?.isPaused()) {
      this.stopPolling();
      return false;
    }
    const settings = await this.getSettings();
    if (!settings.pollingEnabled) {
      this.stopPolling();
      return false;
    }
    if (
      this.pollingTimer !== undefined &&
      this.activePollIntervalMs === settings.pollIntervalMs
    ) {
      return true;
    }
    this.stopPolling();
    this.activePollIntervalMs = settings.pollIntervalMs;
    this.pollingTimer = setInterval(() => {
      if (this.pollInFlight) return;
      this.pollInFlight = true;
      void this.pollEnabledBindings().finally(() => {
        this.pollInFlight = false;
      });
    }, settings.pollIntervalMs);
    this.pollingTimer.unref?.();
    return true;
  }

  /** 停止后台轮询定时器。 */
  stopPolling(): void {
    if (this.pollingTimer !== undefined) {
      clearInterval(this.pollingTimer);
      this.pollingTimer = undefined;
      this.activePollIntervalMs = undefined;
    }
  }

  /** 按 bindingId 串行执行异步临界区，防止并发覆盖缓存帧与重复调用 vision。 */
  private async withBindingLock<T>(
    bindingId: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const previous = this.bindingLocks.get(bindingId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.bindingLocks.set(bindingId, tail);
    await previous;
    try {
      return await task();
    } finally {
      release();
      if (this.bindingLocks.get(bindingId) === tail) {
        this.bindingLocks.delete(bindingId);
      }
    }
  }

  private async handleCaptureError(
    binding: DesktopBinding,
    error: unknown,
    startedMs: number,
  ): Promise<DesktopObservationRecord> {
    const nowIso = this.now();
    const message = error instanceof Error ? error.message : String(error);

    if (isDesktopObserverPortError(error)) {
      switch (error.code) {
        case DESKTOP_OBSERVER_PORT_ERROR_CODES.WINDOW_BINDING_MISMATCH: {
          this.counters.mismatchDisarmed += 1;
          await this.patchBindingState(binding.id, {
            enabled: false,
            health: "binding_mismatch",
            lastCheckedAt: nowIso,
          });
          await this.appendAudit(
            "binding.mismatch_disarmed",
            `检测到窗口身份不匹配，已自动禁用绑定以防串号：${binding.label}（${message}）`,
            binding.id,
          );
          return this.recordObservation({
            binding,
            status: "binding_mismatch",
            changed: false,
            usedCloudApi: false,
            diagnostic: message,
            capturedAt: nowIso,
            startedMs,
          });
        }
        case DESKTOP_OBSERVER_PORT_ERROR_CODES.WINDOW_MINIMIZED:
          await this.patchBindingState(binding.id, {
            health: "minimized",
            lastCheckedAt: nowIso,
          });
          return this.recordObservation({
            binding,
            status: "window_minimized",
            changed: false,
            usedCloudApi: false,
            diagnostic: message,
            capturedAt: nowIso,
            startedMs,
          });
        case DESKTOP_OBSERVER_PORT_ERROR_CODES.WINDOW_HIDDEN:
          await this.patchBindingState(binding.id, {
            health: "hidden",
            lastCheckedAt: nowIso,
          });
          return this.recordObservation({
            binding,
            status: "window_hidden",
            changed: false,
            usedCloudApi: false,
            diagnostic: message,
            capturedAt: nowIso,
            startedMs,
          });
        case DESKTOP_OBSERVER_PORT_ERROR_CODES.WINDOW_CLOAKED:
          await this.patchBindingState(binding.id, {
            health: "cloaked",
            lastCheckedAt: nowIso,
          });
          return this.recordObservation({
            binding,
            status: "window_cloaked",
            changed: false,
            usedCloudApi: false,
            diagnostic: message,
            capturedAt: nowIso,
            startedMs,
          });
        case DESKTOP_OBSERVER_PORT_ERROR_CODES.WINDOW_NOT_FOUND:
          await this.patchBindingState(binding.id, {
            health: "window_not_found",
            lastCheckedAt: nowIso,
          });
          return this.recordObservation({
            binding,
            status: "window_not_found",
            changed: false,
            usedCloudApi: false,
            diagnostic: message,
            capturedAt: nowIso,
            startedMs,
          });
        default:
          break;
      }
    }

    await this.patchBindingState(binding.id, { lastCheckedAt: nowIso });
    return this.recordObservation({
      binding,
      status: "error",
      changed: false,
      usedCloudApi: false,
      diagnostic: message,
      capturedAt: nowIso,
      startedMs,
    });
  }

  private async patchBindingState(
    bindingId: string,
    patch: Partial<
      Pick<
        DesktopBinding,
        | "enabled"
        | "health"
        | "lastCheckedAt"
        | "lastObservedAt"
        | "lastFrameSha256"
        | "lastOcrTextSha256"
      >
    >,
  ): Promise<void> {
    const bindings = await this.store.listBindings();
    const index = bindings.findIndex((item) => item.id === bindingId);
    if (index === -1) return;
    const current = bindings[index] as DesktopBinding;
    const next: DesktopBinding = {
      ...current,
      ...patch,
      updatedAt: this.now(),
    };
    const updated = [...bindings];
    updated[index] = next;
    await this.store.saveBindings(updated);
  }

  private async recordObservation(input: {
    readonly binding: DesktopBinding;
    readonly status: DesktopObservationStatus;
    readonly changed: boolean;
    readonly diffReason?: string | undefined;
    readonly changedPixelRatio?: number | undefined;
    readonly dHashDistance?: number | undefined;
    readonly ocrText?: string | undefined;
    readonly ocrNormalizedText?: string | undefined;
    readonly ocrTextSha256?: string | undefined;
    readonly ocrError?: string | undefined;
    readonly usedCloudApi: boolean;
    readonly visionAnalysis?: DesktopObservationRecord["visionAnalysis"] | undefined;
    readonly diagnostic?: string | undefined;
    readonly frameSha256?: string | undefined;
    readonly capturedAt: string;
    readonly startedMs: number;
  }): Promise<DesktopObservationRecord> {
    const record: DesktopObservationRecord = {
      schemaVersion: DESKTOP_OBSERVER_SCHEMA_VERSION,
      id: `dobs-${createDomainId().slice(0, 12)}`,
      bindingId: input.binding.id,
      bindingLabel: input.binding.label,
      status: input.status,
      changed: input.changed,
      ...(input.diffReason === undefined
        ? {}
        : { diffReason: input.diffReason }),
      ...(input.changedPixelRatio === undefined
        ? {}
        : { changedPixelRatio: input.changedPixelRatio }),
      ...(input.dHashDistance === undefined
        ? {}
        : { dHashDistance: input.dHashDistance }),
      ...(input.ocrText === undefined ? {} : { ocrText: input.ocrText }),
      ...(input.ocrNormalizedText === undefined
        ? {}
        : { ocrNormalizedText: input.ocrNormalizedText }),
      ...(input.ocrTextSha256 === undefined
        ? {}
        : { ocrTextSha256: input.ocrTextSha256 }),
      ...(input.ocrError === undefined ? {} : { ocrError: input.ocrError }),
      usedCloudApi: input.usedCloudApi,
      ...(input.visionAnalysis === undefined
        ? {}
        : { visionAnalysis: input.visionAnalysis }),
      ...(input.diagnostic === undefined
        ? {}
        : { diagnostic: input.diagnostic }),
      ...(input.frameSha256 === undefined
        ? {}
        : { frameSha256: input.frameSha256 }),
      capturedAt: input.capturedAt,
      durationMs: Math.max(0, Date.now() - input.startedMs),
    };
    await this.store.appendObservation(record);
    return record;
  }

  private async appendAudit(
    kind: DesktopAuditKind,
    summary: string,
    bindingId?: string,
  ): Promise<void> {
    await this.store.appendAudit({
      schemaVersion: DESKTOP_OBSERVER_SCHEMA_VERSION,
      id: `daud-${createDomainId().slice(0, 12)}`,
      kind,
      summary,
      ...(bindingId === undefined ? {} : { bindingId }),
      createdAt: this.now(),
    });
  }

  private bindingCacheDir(bindingId: string): string {
    return path.join(this.cacheDir, bindingId);
  }

  private async promoteFrame(
    currentPath: string,
    previousPath: string,
  ): Promise<void> {
    try {
      if (existsSync(previousPath)) {
        await unlink(previousPath).catch(() => undefined);
      }
      await rename(currentPath, previousPath);
    } catch {
      // 保留失败不中断本次结果
    }
  }

  private async withAbortControl<T>(
    outerSignal: AbortSignal | undefined,
    task: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    if (outerSignal !== undefined) {
      if (outerSignal.aborted) {
        controller.abort();
      } else {
        outerSignal.addEventListener("abort", onOuterAbort, { once: true });
      }
    }
    const unregister = this.executionControl?.registerRun(controller);
    try {
      return await task(controller.signal);
    } finally {
      unregister?.();
      outerSignal?.removeEventListener("abort", onOuterAbort);
    }
  }
}

function windowStateToHealth(state: string): DesktopBindingHealth {
  switch (state) {
    case "minimized":
      return "minimized";
    case "hidden":
      return "hidden";
    case "cloaked":
      return "cloaked";
    default:
      return "active";
  }
}
