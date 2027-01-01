import {
  access,
  open,
  readdir,
  readFile,
  realpath,
  stat,
} from "node:fs/promises";
import {
  basename,
  extname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  sep,
} from "node:path";
import { createDomainId } from "../domain/identity.js";
import {
  MAX_TTS_TEXT_CHARS,
  MULTIMODAL_SCHEMA_VERSION,
  SUPPORTED_AUDIO_EXTENSIONS,
  SUPPORTED_IMAGE_EXTENSIONS,
  WRITABLE_BODY_NOTE_EXTENSIONS,
  audioMimeTypeFromExt,
  createDefaultMultimodalBodySettings,
  detectAudioMetadata,
  detectImageMetadata,
  imageMimeTypeFromExt,
  isBodyActionConfirmRequired,
  isSafeHttpUrl,
  isSensitiveFileName,
  mergeMultimodalBodySettings,
  validateAuthorizedRootPath,
  type BodyActionReceipt,
  type BodyAuthorizedRoot,
  type BodyGrantPermission,
  type ControlledBodyAction,
  type MediaInspectMode,
  type MediaObservationRecord,
  type MediaPrivacy,
  type MultimodalAuditKind,
  type MultimodalAuditRecord,
  type MultimodalBodySettings,
  type UpdateMultimodalBodySettingsInput,
} from "../domain/multimodal.js";
import { assessBlockedAction } from "../domain/risk-policy.js";
import { createMessage } from "../domain/message.js";
import type { CognitionGateway } from "../ports/cognition-gateway.js";
import type { ExecutionControl } from "../ports/execution-control.js";
import type { HostActionExecutor } from "../ports/host-action-executor.js";
import type { MultimodalStore } from "../ports/multimodal-store.js";
import type { SpeechRecognizer, SpeechSynthesizer } from "../ports/speech.js";
import type { ExperienceService } from "./experience-service.js";

/** MultimodalBodyService 构造选项（构造阶段零 I/O）。 */
export interface MultimodalBodyServiceOptions {
  readonly store: MultimodalStore;
  /** Kotana 个人空间根目录（`<dataDir>/home/`）。 */
  readonly homeRoot: string;
  readonly cognitionGateway: CognitionGateway;
  readonly experienceService: ExperienceService;
  readonly hostActionExecutor?: HostActionExecutor;
  /** 可调用软件白名单解析器（与 /task 共享，禁止外部任意路径直传）。 */
  readonly resolveAppLaunch?: (
    name: string,
  ) => Promise<
    | {
        readonly ok: true;
        readonly target: {
          readonly id: string;
          readonly name: string;
          readonly path: string;
        };
      }
    | { readonly ok: false; readonly reason: string }
  >;
  readonly executionControl?: Pick<ExecutionControl, "isPaused">;
  readonly speechRecognizer?: SpeechRecognizer;
  readonly speechSynthesizer?: SpeechSynthesizer;
  readonly now?: () => string;
}

/** 多模态与受控空间只读快照。 */
export interface MultimodalBodySnapshot {
  readonly settings: MultimodalBodySettings;
  readonly recentObservations: readonly MediaObservationRecord[];
  readonly recentReceipts: readonly BodyActionReceipt[];
  readonly recentAudits: readonly MultimodalAuditRecord[];
  readonly sttAvailable: boolean;
  readonly ttsAvailable: boolean;
  readonly paused: boolean;
}

/** 检查图片输入。 */
export interface InspectImageInput {
  readonly source: "home" | "workspace";
  /** source === "home" 时相对 `home/Pictures/`；source === "workspace" 时相对开放目录。 */
  readonly relativePath: string;
  readonly rootId?: string;
  readonly mode?: "metadata_only" | "vision_describe" | "vision_ocr";
  readonly privacy?: MediaPrivacy;
  readonly prompt?: string;
  readonly channel?: string;
}

/** 检查音频输入。 */
export interface InspectAudioInput {
  readonly source: "home" | "workspace";
  /** source === "home" 时相对 `home/Music/`；source === "workspace" 时相对开放目录。 */
  readonly relativePath: string;
  readonly rootId?: string;
  readonly mode?: "metadata_only" | "audio_transcribe";
  readonly privacy?: MediaPrivacy;
  readonly channel?: string;
}

/** 受控空间执行输入。 */
export interface ExecuteBodyActionInput {
  readonly action: ControlledBodyAction;
  readonly confirm?: boolean;
  readonly recordExperience?: boolean;
}

/**
 * 多模态感知与受控电脑空间应用服务（Stage 5.5）。
 *
 * 硬边界：
 * 1. 所有文件读取/写入均通过 realpath 沙盒 containment，阻断 `..` 与符号链接逃逸；
 * 2. `local_only` 媒体严禁任何云端外发（外发次数 = 0）；
 * 3. 未接入视觉/语音识别能力或调用失败时诚实说明，绝不伪造观察结果；
 * 4. 受控电脑空间默认全部关闭，写入/打开链接/启动软件均需显式能力开关 + 二次确认，并接受全局急停与高风险动作硬阻断。
 */
export class MultimodalBodyService {
  private readonly store: MultimodalStore;
  private readonly homeRoot: string;
  private readonly cognitionGateway: CognitionGateway;
  private readonly experienceService: ExperienceService;
  private readonly hostActionExecutor: HostActionExecutor | undefined;
  private readonly resolveAppLaunch: MultimodalBodyServiceOptions["resolveAppLaunch"];
  private readonly executionControl:
    | Pick<ExecutionControl, "isPaused">
    | undefined;
  private readonly speechRecognizer: SpeechRecognizer | undefined;
  private readonly speechSynthesizer: SpeechSynthesizer | undefined;
  private readonly now: () => string;

  constructor(options: MultimodalBodyServiceOptions) {
    this.store = options.store;
    this.homeRoot = resolve(options.homeRoot);
    this.cognitionGateway = options.cognitionGateway;
    this.experienceService = options.experienceService;
    this.hostActionExecutor = options.hostActionExecutor;
    this.resolveAppLaunch = options.resolveAppLaunch;
    this.executionControl = options.executionControl;
    this.speechRecognizer = options.speechRecognizer;
    this.speechSynthesizer = options.speechSynthesizer;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 获取多模态与受控空间完整快照。 */
  async getSnapshot(): Promise<MultimodalBodySnapshot> {
    const [settings, recentObservations, recentReceipts, recentAudits] =
      await Promise.all([
        this.getSettings(),
        this.store.listObservations({ limit: 30 }),
        this.store.listReceipts(30),
        this.store.listAudits(40),
      ]);
    return {
      settings,
      recentObservations,
      recentReceipts,
      recentAudits,
      sttAvailable: this.speechRecognizer?.isAvailable() ?? false,
      ttsAvailable: this.speechSynthesizer?.isAvailable() ?? false,
      paused: this.executionControl?.isPaused() ?? false,
    };
  }

  async getSettings(): Promise<MultimodalBodySettings> {
    const stored = await this.store.loadSettings();
    if (stored !== null) return stored;
    const defaults = createDefaultMultimodalBodySettings(this.now());
    await this.store.saveSettings(defaults);
    return defaults;
  }

  async updateSettings(
    patch: UpdateMultimodalBodySettingsInput,
  ): Promise<MultimodalBodySettings> {
    const current = await this.getSettings();
    const nowIso = this.now();
    const next = mergeMultimodalBodySettings(current, patch, nowIso);
    await this.store.saveSettings(next);
    await this.appendAudit("settings.updated", "更新多模态与受控空间开关设置");
    return next;
  }

  async listObservations(options?: {
    readonly kind?: "image" | "audio";
    readonly limit?: number;
  }): Promise<readonly MediaObservationRecord[]> {
    return this.store.listObservations(options);
  }

  async listReceipts(limit = 50): Promise<readonly BodyActionReceipt[]> {
    return this.store.listReceipts(limit);
  }

  async listAudits(limit = 50): Promise<readonly MultimodalAuditRecord[]> {
    return this.store.listAudits(limit);
  }

  /** 登记一个受控开放目录（要求 confirm=true、路径安全校验且目录真实存在）。 */
  async addAuthorizedRoot(input: {
    readonly path: string;
    readonly label: string;
    readonly permission: BodyGrantPermission;
    readonly confirm?: boolean;
  }): Promise<BodyAuthorizedRoot> {
    if (input.confirm !== true) {
      throw new Error("登记受控开放目录需要显式确认（confirm=true）");
    }
    const label = input.label.trim();
    if (!label) {
      throw new Error("目录名称不能为空");
    }
    const check = validateAuthorizedRootPath(input.path);
    if (!check.ok) {
      throw new Error(check.reason);
    }

    await access(check.normalized).catch(() => {
      throw new Error(`目录不存在或无法访问：${check.normalized}`);
    });
    const real = await realpath(check.normalized);
    const realCheck = validateAuthorizedRootPath(real);
    if (!realCheck.ok) {
      throw new Error(realCheck.reason);
    }
    const info = await stat(real);
    if (!info.isDirectory()) {
      throw new Error(`目标路径不是目录：${real}`);
    }

    const settings = await this.getSettings();
    if (
      settings.authorizedRoots.some(
        (item) => normalizeForCompare(item.path) === normalizeForCompare(real),
      )
    ) {
      throw new Error(`该目录已在受控开放列表中：${real}`);
    }

    const root: BodyAuthorizedRoot = {
      id: `root-${createDomainId().slice(0, 8)}`,
      path: real,
      label,
      permission: input.permission === "read_write" ? "read_write" : "read",
      addedAt: this.now(),
    };
    await this.store.saveSettings({
      ...settings,
      authorizedRoots: [...settings.authorizedRoots, root],
      updatedAt: this.now(),
    });
    await this.appendAudit(
      "body.root_added",
      `新增开放目录：${label}（${root.permission}）`,
      real,
    );
    return root;
  }

  /** 移除一个受控开放目录。 */
  async removeAuthorizedRoot(rootId: string): Promise<boolean> {
    const settings = await this.getSettings();
    const target = settings.authorizedRoots.find((item) => item.id === rootId);
    if (!target) {
      return false;
    }
    await this.store.saveSettings({
      ...settings,
      authorizedRoots: settings.authorizedRoots.filter((item) => item.id !== rootId),
      updatedAt: this.now(),
    });
    await this.appendAudit("body.root_removed", `移除开放目录：${target.label}`, target.path);
    return true;
  }

  /** 图片与 OCR 感知闭环。 */
  async inspectImage(input: InspectImageInput): Promise<MediaObservationRecord> {
    const settings = await this.getSettings();
    const mode: MediaInspectMode = input.mode ?? "metadata_only";
    const privacy: MediaPrivacy = input.privacy ?? "private";
    const resolved = await this.resolveMediaFile({
      source: input.source,
      homeSubdir: "Pictures",
      relativePath: input.relativePath,
      ...(input.rootId === undefined ? {} : { rootId: input.rootId }),
      allowedExtensions: SUPPORTED_IMAGE_EXTENSIONS,
      maxBytes: settings.maxImageBytes,
      settings,
    });

    const buffer = await readFile(resolved.absPath);
    if (buffer.byteLength > settings.maxImageBytes) {
      throw new Error(`图片超出大小上限（${settings.maxImageBytes} 字节）`);
    }

    const ext = extname(resolved.absPath).toLowerCase();
    const mimeType = imageMimeTypeFromExt(ext);
    const metadata = detectImageMetadata(buffer, ext);
    const nowIso = this.now();
    const id = `obs-${createDomainId().slice(0, 12)}`;
    const evidenceId = `multimodal:${id}`;

    let usedCloudApi = false;
    let summary = formatImageMetadataSummary(resolved.fileName, buffer.byteLength, metadata);
    let extractedText: string | undefined;

    if (mode !== "metadata_only") {
      if (privacy === "local_only") {
        summary = `${summary}；已设为仅本地保留，跳过云端视觉分析。`;
        await this.appendAudit(
          "media.outbound_blocked",
          `拦截仅本地图片外发：${resolved.fileName}`,
          mode,
        );
      } else if (!settings.visionOutboundEnabled) {
        summary = `${summary}；当前已关闭图片外发分析，仅保留本地元信息。`;
        await this.appendAudit(
          "media.outbound_blocked",
          `图片外发分析已关闭：${resolved.fileName}`,
          mode,
        );
      } else {
        const promptText =
          input.prompt?.trim() ||
          (mode === "vision_ocr"
            ? "请逐行准确提取这张图片中的可见文字，只输出提取出的文字内容，不要臆测看不清的部分。"
            : "请客观简洁地描述这张图片中的可见内容，不猜测图片以外的背景信息。");
        const response = await this.cognitionGateway.complete({
          messages: [
            createMessage({
              role: "user",
              content: promptText,
              createdAt: nowIso,
            }),
          ],
          attachments: [
            {
              kind: "image",
              mimeType,
              dataBase64: buffer.toString("base64"),
              name: resolved.fileName,
            },
          ],
          metadata: {
            purpose: mode === "vision_ocr" ? "vision.ocr" : "vision.describe",
            channel: input.channel ?? "system",
          },
        });
        usedCloudApi = true;
        const content = response.content.trim();
        if (mode === "vision_ocr") {
          extractedText = content;
          summary = content
            ? `OCR 提取完成（${content.length} 字）：${content.slice(0, 120)}`
            : "OCR 完成，未识别出明确文字。";
        } else {
          summary = content || "图片分析完成，未返回描述正文。";
        }
      }
    }

    const record: MediaObservationRecord = {
      schemaVersion: MULTIMODAL_SCHEMA_VERSION,
      id,
      kind: "image",
      mode,
      fileName: resolved.fileName,
      relativePath: resolved.displayPath,
      sizeBytes: buffer.byteLength,
      mimeType,
      privacy,
      subjectType: "self",
      usedCloudApi,
      summary,
      ...(extractedText === undefined ? {} : { extractedText }),
      metadata,
      evidenceId,
      createdAt: nowIso,
    };

    await this.store.appendObservation(record);
    await this.appendAudit("media.observed", `完成图片感知：${resolved.fileName}（${mode}）`);
    await this.recordMediaExperience(record);
    return record;
  }

  /** 音频与语音感知闭环。 */
  async inspectAudio(input: InspectAudioInput): Promise<MediaObservationRecord> {
    const settings = await this.getSettings();
    const mode: MediaInspectMode = input.mode ?? "metadata_only";
    const privacy: MediaPrivacy = input.privacy ?? "private";
    const resolved = await this.resolveMediaFile({
      source: input.source,
      homeSubdir: "Music",
      relativePath: input.relativePath,
      ...(input.rootId === undefined ? {} : { rootId: input.rootId }),
      allowedExtensions: SUPPORTED_AUDIO_EXTENSIONS,
      maxBytes: settings.maxAudioBytes,
      settings,
    });

    const buffer = await readFile(resolved.absPath);
    if (buffer.byteLength > settings.maxAudioBytes) {
      throw new Error(`音频超出大小上限（${settings.maxAudioBytes} 字节）`);
    }

    const ext = extname(resolved.absPath).toLowerCase();
    const mimeType = audioMimeTypeFromExt(ext);
    const metadata = detectAudioMetadata(buffer, ext);
    const nowIso = this.now();
    const id = `obs-${createDomainId().slice(0, 12)}`;
    const evidenceId = `multimodal:${id}`;

    let usedCloudApi = false;
    let summary = formatAudioMetadataSummary(resolved.fileName, buffer.byteLength, metadata);
    let transcript: string | undefined;

    if (mode === "audio_transcribe") {
      if (privacy === "local_only") {
        summary = `${summary}；已设为仅本地保留，跳过语音转写外发。`;
        await this.appendAudit(
          "media.outbound_blocked",
          `拦截仅本地音频外发：${resolved.fileName}`,
          mode,
        );
      } else if (!settings.audioOutboundEnabled) {
        summary = `${summary}；当前已关闭音频外发转写，仅保留本地元信息。`;
        await this.appendAudit(
          "media.outbound_blocked",
          `音频外发转写已关闭：${resolved.fileName}`,
          mode,
        );
      } else if (!this.speechRecognizer || !this.speechRecognizer.isAvailable()) {
        summary = `${summary}；当前未接入可用语音转写能力，仅保留本地元信息。`;
      } else {
        const result = await this.speechRecognizer.transcribe({
          audioBytes: buffer,
          mimeType,
          fileName: resolved.fileName,
        });
        usedCloudApi = result.usedCloudApi;
        transcript = result.text.trim();
        summary = transcript
          ? `语音转写完成（${transcript.length} 字）：${transcript.slice(0, 120)}`
          : "语音转写完成，未识别出明确语音内容。";
      }
    }

    const record: MediaObservationRecord = {
      schemaVersion: MULTIMODAL_SCHEMA_VERSION,
      id,
      kind: "audio",
      mode,
      fileName: resolved.fileName,
      relativePath: resolved.displayPath,
      sizeBytes: buffer.byteLength,
      mimeType,
      privacy,
      subjectType: "self",
      usedCloudApi,
      summary,
      ...(transcript === undefined ? {} : { transcript }),
      metadata,
      evidenceId,
      createdAt: nowIso,
    };

    await this.store.appendObservation(record);
    await this.appendAudit("media.observed", `完成音频感知：${resolved.fileName}（${mode}）`);
    await this.recordMediaExperience(record);
    return record;
  }

  /** 执行受控电脑空间动作并返回可审计回执。 */
  async executeBodyAction(
    input: ExecuteBodyActionInput,
  ): Promise<BodyActionReceipt> {
    const startedAt = Date.now();
    const at = this.now();
    const id = `rcp-${createDomainId().slice(0, 12)}`;
    const { action } = input;
    const requiresConfirm = isBodyActionConfirmRequired(action);
    const confirmed = input.confirm === true;
    const targetSummary = describeBodyTarget(action);

    const finalize = async (
      status: BodyActionReceipt["status"],
      summary: string,
      extra?: {
        readonly outputPreview?: string;
        readonly error?: string;
        readonly recordExperience?: boolean;
      },
    ): Promise<BodyActionReceipt> => {
      const evidenceId =
        status === "completed" && extra?.recordExperience !== false
          ? `body:${id}`
          : undefined;
      const receipt: BodyActionReceipt = {
        schemaVersion: MULTIMODAL_SCHEMA_VERSION,
        id,
        actionKind: action.kind,
        targetSummary,
        status,
        requiresConfirm,
        confirmed,
        durationMs: Math.max(0, Date.now() - startedAt),
        summary,
        ...(extra?.outputPreview === undefined
          ? {}
          : { outputPreview: extra.outputPreview }),
        ...(extra?.error === undefined ? {} : { error: extra.error }),
        ...(evidenceId === undefined ? {} : { evidenceId }),
        at,
      };
      await this.store.appendReceipt(receipt);
      const auditKind: MultimodalAuditKind =
        status === "completed"
          ? "body.action_completed"
          : status === "blocked"
            ? "body.action_blocked"
            : "body.action_failed";
      await this.appendAudit(auditKind, summary, `${action.kind} -> ${targetSummary}`);

      if (
        status === "completed" &&
        input.recordExperience !== false &&
        evidenceId !== undefined
      ) {
        await this.experienceService
          .recordExperience({
            type: "event",
            channelSource: "system",
            content: `我在受控电脑空间完成操作：${summary}`,
            subjectType: "self",
            subjectId: "self",
            source: "action_result",
            confidence: 1,
            importance: 0.45,
            occurredAt: at,
            evidenceIds: [evidenceId],
            privacy: "private",
            verification: "confirmed",
          })
          .catch(() => undefined);
      }

      return receipt;
    };

    if (this.executionControl?.isPaused()) {
      return finalize("blocked", "当前处于急停暂停状态，已拦截受控空间操作。", {
        error: "PAUSED",
        recordExperience: false,
      });
    }

    const settings = await this.getSettings();
    if (!settings.bodyEnabled) {
      return finalize("blocked", "受控电脑空间总开关未开启，操作已拦截。", {
        error: "BODY_DISABLED",
        recordExperience: false,
      });
    }

    const riskText = actionRiskText(action);
    if (riskText) {
      const decision = assessBlockedAction(riskText);
      if (decision !== null && decision.action === "hard_block") {
        return finalize("blocked", `命中底层安全红线：${decision.title}。`, {
          error: decision.category,
          recordExperience: false,
        });
      }
      if (
        decision !== null &&
        decision.action === "require_approval" &&
        !confirmed
      ) {
        return finalize(
          "blocked",
          `该操作命中需审批风险规则（${decision.title}），需要显式确认（confirm=true）。`,
          {
            error: "CONFIRM_REQUIRED",
            recordExperience: false,
          },
        );
      }
    }

    const capabilityKey = capabilityForAction(action);
    if (!settings.capabilities[capabilityKey]) {
      return finalize(
        "blocked",
        `未开启对应能力开关（${capabilityKey}），操作已拦截。`,
        { error: "CAPABILITY_DISABLED", recordExperience: false },
      );
    }

    if (requiresConfirm && !confirmed) {
      return finalize("blocked", "该操作需要显式二次确认（confirm=true）。", {
        error: "CONFIRM_REQUIRED",
        recordExperience: false,
      });
    }

    try {
      switch (action.kind) {
        case "workspace.list": {
          const root = requireRoot(settings, action.rootId);
          const dirPath = await resolveSafeWithinRoot(
            root.path,
            action.subpath ?? ".",
            { enforceRootPolicy: true },
          );
          const entries = await readdir(dirPath, { withFileTypes: true });
          const visible = entries
            .filter((entry) => !isSensitiveFileName(entry.name))
            .slice(0, 100)
            .map((entry) => `${entry.isDirectory() ? "[目录]" : "[文件]"} ${entry.name}`);
          return finalize(
            "completed",
            `列出开放目录「${root.label}」共 ${visible.length} 项。`,
            { outputPreview: visible.join("\n") },
          );
        }

        case "workspace.read_text": {
          const root = requireRoot(settings, action.rootId);
          if (isSensitiveFileName(action.relativePath)) {
            return finalize("blocked", "敏感凭据或密钥文件禁止读取。", {
              error: "SENSITIVE_FILE",
              recordExperience: false,
            });
          }
          const filePath = await resolveSafeWithinRoot(
            root.path,
            action.relativePath,
            { enforceRootPolicy: true },
          );
          const maxChars = Math.max(200, Math.min(32_000, action.maxChars ?? 8_000));
          const text = await readFile(filePath, "utf8");
          const truncated = text.length > maxChars;
          const preview = truncated ? text.slice(0, maxChars) : text;
          return finalize(
            "completed",
            `读取文件 ${basename(filePath)}（${text.length} 字符${truncated ? "，已截断" : ""}）。`,
            { outputPreview: preview },
          );
        }

        case "workspace.write_note": {
          const root = requireRoot(settings, action.rootId);
          if (root.permission !== "read_write") {
            return finalize("blocked", `开放目录「${root.label}」仅为只读许可，禁止写入。`, {
              error: "READ_ONLY_ROOT",
              recordExperience: false,
            });
          }
          const cleanName = sanitizeNoteFileName(action.fileName);
          const ext = extname(cleanName).toLowerCase();
          if (!WRITABLE_BODY_NOTE_EXTENSIONS.includes(ext)) {
            return finalize("blocked", "受控空间仅允许写入 .md 或 .txt 笔记文件。", {
              error: "DISALLOWED_EXTENSION",
              recordExperience: false,
            });
          }
          if (isSensitiveFileName(cleanName)) {
            return finalize("blocked", "禁止写入敏感文件名。", {
              error: "SENSITIVE_FILE",
              recordExperience: false,
            });
          }
          const realRoot = await realpath(root.path);
          const rootCheck = validateAuthorizedRootPath(realRoot);
          if (!rootCheck.ok) {
            return finalize("blocked", rootCheck.reason, {
              error: "ROOT_POLICY_VIOLATION",
              recordExperience: false,
            });
          }
          const written = await writeUniqueNoteFile(realRoot, cleanName, action.content);
          return finalize(
            "completed",
            `已在「${root.label}」新建笔记 ${written.fileName}（${written.bytes} 字节）。`,
            { outputPreview: written.fileName },
          );
        }

        case "host.open_url": {
          if (!isSafeHttpUrl(action.url)) {
            return finalize("blocked", "仅允许打开 http:// 或 https:// 安全网页地址。", {
              error: "UNSAFE_URL",
              recordExperience: false,
            });
          }
          if (!this.hostActionExecutor) {
            return finalize("failed", "当前环境未接入宿主动作工具。", {
              error: "HOST_EXECUTOR_MISSING",
              recordExperience: false,
            });
          }
          const result = await this.hostActionExecutor.run({
            action: "browser.open",
            ...(action.target === undefined ? {} : { target: action.target }),
            url: action.url,
            risk: "low",
          });
          if (!result.ok) {
            return finalize(
              "failed",
              `打开网页失败：${result.error?.message ?? "未知错误"}`,
              { error: result.error?.code ?? "HOST_ERROR", recordExperience: false },
            );
          }
          return finalize("completed", `已打开网页：${action.url}`);
        }

        case "host.launch_app": {
          if (!this.resolveAppLaunch) {
            return finalize("blocked", "当前环境未配置可调用软件名单校验，已拒绝启动。", {
              error: "APP_ALLOWLIST_UNAVAILABLE",
              recordExperience: false,
            });
          }
          const allowed = await this.resolveAppLaunch(action.target);
          if (!allowed.ok) {
            return finalize("blocked", allowed.reason, {
              error: "APP_NOT_ALLOWED",
              recordExperience: false,
            });
          }
          if (!this.hostActionExecutor) {
            return finalize("failed", "当前环境未接入宿主动作工具。", {
              error: "HOST_EXECUTOR_MISSING",
              recordExperience: false,
            });
          }
          const result = await this.hostActionExecutor.run({
            action: "app.launch",
            target: allowed.target.id,
            path: allowed.target.path,
            risk: "low",
          });
          if (!result.ok) {
            return finalize(
              "failed",
              `启动软件失败：${result.error?.message ?? "未知错误"}`,
              { error: result.error?.code ?? "HOST_ERROR", recordExperience: false },
            );
          }
          return finalize("completed", `已启动软件：${allowed.target.name}`);
        }

        case "speech.speak": {
          if (!settings.ttsEnabled) {
            return finalize("blocked", "语音播报开关未开启。", {
              error: "TTS_DISABLED",
              recordExperience: false,
            });
          }
          if (!this.speechSynthesizer || !this.speechSynthesizer.isAvailable()) {
            return finalize("failed", "当前环境未提供可用本地语音合成引擎。", {
              error: "TTS_UNAVAILABLE",
              recordExperience: false,
            });
          }
          const text = action.text.trim();
          if (!text) {
            return finalize("blocked", "朗读内容不能为空。", {
              error: "EMPTY_TEXT",
              recordExperience: false,
            });
          }
          if (text.length > MAX_TTS_TEXT_CHARS) {
            return finalize(
              "blocked",
              `单次朗读超过长度上限（最多 ${MAX_TTS_TEXT_CHARS} 字）。`,
              { error: "TEXT_TOO_LONG", recordExperience: false },
            );
          }
          const spoken = await this.speechSynthesizer.speak({ text });
          return finalize(
            "completed",
            `已完成语音播报（${spoken.engine}，${text.length} 字）。`,
          );
        }
      }
    } catch (error) {
      return finalize(
        "failed",
        error instanceof Error ? error.message : String(error),
        {
          error: error instanceof Error ? error.name : "ERROR",
          recordExperience: false,
        },
      );
    }
  }

  private async resolveMediaFile(input: {
    readonly source: "home" | "workspace";
    readonly homeSubdir: "Pictures" | "Music";
    readonly relativePath: string;
    readonly rootId?: string;
    readonly allowedExtensions: readonly string[];
    readonly maxBytes: number;
    readonly settings: MultimodalBodySettings;
  }): Promise<{
    readonly absPath: string;
    readonly fileName: string;
    readonly displayPath: string;
  }> {
    let baseDir: string;
    let displayPrefix: string;
    if (input.source === "home") {
      baseDir = join(this.homeRoot, input.homeSubdir);
      displayPrefix = `home/${input.homeSubdir}`;
    } else {
      if (this.executionControl?.isPaused()) {
        throw new Error("当前处于急停暂停状态，已拒绝读取受控开放目录媒体文件。");
      }
      if (!input.settings.bodyEnabled || !input.settings.capabilities.workspace_read) {
        throw new Error("受控电脑空间总开关或读取目录能力未开启，无法读取开放目录媒体文件。");
      }
      if (!input.rootId) {
        throw new Error("读取开放目录媒体文件必须指定 rootId");
      }
      const root = requireRoot(input.settings, input.rootId);
      baseDir = root.path;
      displayPrefix = `workspace/${root.label}`;
    }

    if (isSensitiveFileName(input.relativePath)) {
      throw new Error("禁止读取敏感文件名");
    }

    const absPath = await resolveSafeWithinRoot(baseDir, input.relativePath, {
      enforceRootPolicy: input.source === "workspace",
    });
    const info = await stat(absPath);
    if (!info.isFile()) {
      throw new Error("目标路径不是普通文件");
    }
    const ext = extname(absPath).toLowerCase();
    if (!input.allowedExtensions.includes(ext)) {
      throw new Error(`不支持的文件类型：${ext || "(无扩展名)"}`);
    }
    if (info.size > input.maxBytes) {
      throw new Error(`文件大小超过上限（${input.maxBytes} 字节）`);
    }
    const fileName = basename(absPath);
    const rel = relative(await realpath(baseDir), absPath).replace(/\\/gu, "/");
    return {
      absPath,
      fileName,
      displayPath: `${displayPrefix}/${rel}`,
    };
  }

  private async recordMediaExperience(record: MediaObservationRecord): Promise<void> {
    await this.experienceService
      .recordExperience({
        type: "event",
        channelSource: "system",
        content: `[${record.kind === "image" ? "图片观察" : "音频观察"}:${record.fileName}] ${record.summary}`,
        subjectType: record.subjectType,
        subjectId: record.subjectType,
        source: "observed",
        confidence: record.usedCloudApi ? 0.8 : 0.95,
        importance: record.usedCloudApi ? 0.55 : 0.35,
        occurredAt: record.createdAt,
        evidenceIds: [record.evidenceId],
        privacy: record.privacy,
        verification: "confirmed",
      })
      .catch(() => undefined);
  }

  private async appendAudit(
    kind: MultimodalAuditKind,
    summary: string,
    detail?: string,
  ): Promise<void> {
    await this.store.appendAudit({
      schemaVersion: MULTIMODAL_SCHEMA_VERSION,
      id: `maud-${createDomainId().slice(0, 12)}`,
      at: this.now(),
      kind,
      summary,
      ...(detail === undefined ? {} : { detail }),
    });
  }
}

function requireRoot(
  settings: MultimodalBodySettings,
  rootId: string,
): BodyAuthorizedRoot {
  const root = settings.authorizedRoots.find((item) => item.id === rootId);
  if (!root) {
    throw new Error(`未找到受控开放目录：${rootId}`);
  }
  return root;
}

/** 严格基于 realpath 的沙盒包含校验，阻断 `..`、符号链接逃逸与受控根目录策略漂移。 */
async function resolveSafeWithinRoot(
  rootDir: string,
  subPath: string,
  options: { readonly enforceRootPolicy?: boolean } = {},
): Promise<string> {
  const trimmed = subPath.trim();
  if (isAbsolute(trimmed)) {
    throw new Error("沙盒路径必须是相对路径");
  }
  const realRoot = await realpath(rootDir);
  if (options.enforceRootPolicy) {
    const rootCheck = validateAuthorizedRootPath(realRoot);
    if (!rootCheck.ok) {
      throw new Error(rootCheck.reason);
    }
  }
  const candidate = resolve(realRoot, normalize(trimmed || "."));
  const rel = relative(realRoot, candidate);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`路径越界，已拒绝访问：${subPath}`);
  }
  const realTarget = await realpath(candidate);
  const realRel = relative(realRoot, realTarget);
  if (realRel === ".." || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
    throw new Error(`符号链接越界，已拒绝访问：${subPath}`);
  }
  return realTarget;
}

/** 排他新建笔记（永不覆写已有文件）。 */
async function writeUniqueNoteFile(
  realRoot: string,
  fileName: string,
  content: string,
): Promise<{ readonly fileName: string; readonly bytes: number }> {
  const ext = extname(fileName);
  const stem = fileName.slice(0, fileName.length - ext.length);
  const bytes = Buffer.byteLength(content, "utf8");

  for (let i = 0; i < 100; i += 1) {
    const candidateName = i === 0 ? fileName : `${stem}-${i + 1}${ext}`;
    const candidatePath = join(realRoot, candidateName);
    try {
      const handle = await open(candidatePath, "wx");
      try {
        await handle.writeFile(content, "utf8");
      } finally {
        await handle.close();
      }
      return { fileName: candidateName, bytes };
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as { code?: unknown }).code === "EEXIST"
      ) {
        continue;
      }
      throw error;
    }
  }
  throw new Error(`无法创建唯一文件名：${fileName}`);
}

function sanitizeNoteFileName(raw: string): string {
  const base = basename(raw.trim()).replace(/[<>:"/\\|?*\x00-\x1f]/gu, "-");
  if (!base || base === "." || base === "..") {
    throw new Error("笔记文件名无效");
  }
  return base;
}

function capabilityForAction(
  action: ControlledBodyAction,
): keyof MultimodalBodySettings["capabilities"] {
  switch (action.kind) {
    case "workspace.list":
    case "workspace.read_text":
      return "workspace_read";
    case "workspace.write_note":
      return "workspace_write";
    case "host.open_url":
      return "host_open_url";
    case "host.launch_app":
      return "host_launch_app";
    case "speech.speak":
      return "speech_tts";
  }
}

function describeBodyTarget(action: ControlledBodyAction): string {
  switch (action.kind) {
    case "workspace.list":
      return `${action.rootId}:${action.subpath ?? "."}`;
    case "workspace.read_text":
      return `${action.rootId}:${action.relativePath}`;
    case "workspace.write_note":
      return `${action.rootId}:${action.fileName}`;
    case "host.open_url":
      return action.url;
    case "host.launch_app":
      return action.target;
    case "speech.speak":
      return action.text.slice(0, 40);
  }
}

function actionRiskText(action: ControlledBodyAction): string | undefined {
  switch (action.kind) {
    case "host.launch_app":
      return `打开 ${action.target}`;
    case "host.open_url":
      return action.url;
    default:
      return undefined;
  }
}

function formatImageMetadataSummary(
  fileName: string,
  sizeBytes: number,
  metadata: ReturnType<typeof detectImageMetadata>,
): string {
  const dims =
    metadata.width !== undefined && metadata.height !== undefined
      ? `，${metadata.width}x${metadata.height}`
      : "";
  return `本地图片 ${fileName}（${metadata.format}${dims}，${sizeBytes} 字节）`;
}

function formatAudioMetadataSummary(
  fileName: string,
  sizeBytes: number,
  metadata: ReturnType<typeof detectAudioMetadata>,
): string {
  const parts: string[] = [metadata.format];
  if (metadata.durationSec !== undefined) parts.push(`${metadata.durationSec}秒`);
  if (metadata.sampleRate !== undefined) parts.push(`${metadata.sampleRate}Hz`);
  if (metadata.channels !== undefined) parts.push(`${metadata.channels}声道`);
  parts.push(`${sizeBytes} 字节`);
  return `本地音频 ${fileName}（${parts.join("，")}）`;
}

function normalizeForCompare(value: string): string {
  const normalized = normalize(value).replace(/[\\/]+$/u, "");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}
