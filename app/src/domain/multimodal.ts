import { basename, extname, isAbsolute, normalize, resolve } from "node:path";

/** 多模态与受控电脑空间持久化结构版本号。 */
export const MULTIMODAL_SCHEMA_VERSION = 1 as const;

/** 支持的多模态媒体类别。 */
export type MediaKind = "image" | "audio";

/** 媒体感知检查模式。 */
export type MediaInspectMode =
  | "metadata_only"
  | "vision_describe"
  | "vision_ocr"
  | "audio_transcribe";

/** 媒体外发隐私等级；`local_only` 硬拦截任何云端外发。 */
export type MediaPrivacy = "private" | "local_only";

/** 支持读取的图片扩展名。 */
export const SUPPORTED_IMAGE_EXTENSIONS: readonly string[] = Object.freeze([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".bmp",
]);

/** 支持读取的音频扩展名。 */
export const SUPPORTED_AUDIO_EXTENSIONS: readonly string[] = Object.freeze([
  ".wav",
  ".mp3",
  ".ogg",
  ".flac",
  ".m4a",
]);

/** 支持写入受控目录的笔记扩展名。 */
export const WRITABLE_BODY_NOTE_EXTENSIONS: readonly string[] = Object.freeze([
  ".md",
  ".txt",
]);

/** 媒体本地解析元信息（L0 零 API）。 */
export interface MediaMetadata {
  readonly format: string;
  readonly width?: number;
  readonly height?: number;
  readonly durationSec?: number;
  readonly sampleRate?: number;
  readonly channels?: number;
}

/** 单条多模态观察记录。 */
export interface MediaObservationRecord {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly kind: MediaKind;
  readonly mode: MediaInspectMode;
  readonly fileName: string;
  readonly relativePath?: string;
  readonly sizeBytes: number;
  readonly mimeType: string;
  readonly privacy: MediaPrivacy;
  readonly subjectType: "self" | "owner";
  readonly usedCloudApi: boolean;
  readonly summary: string;
  readonly extractedText?: string;
  readonly transcript?: string;
  readonly metadata: MediaMetadata;
  readonly evidenceId: string;
  readonly createdAt: string;
}

/** 受控目录读写许可级别。 */
export type BodyGrantPermission = "read" | "read_write";

/** 受控电脑空间细粒度能力键名。 */
export const BODY_CAPABILITY_KEYS = [
  "workspace_read",
  "workspace_write",
  "host_open_url",
  "host_launch_app",
  "speech_tts",
] as const;

/** 受控电脑空间能力键名。 */
export type BodyCapabilityKey = (typeof BODY_CAPABILITY_KEYS)[number];

/** 单个受控开放目录条目。 */
export interface BodyAuthorizedRoot {
  readonly id: string;
  readonly path: string;
  readonly label: string;
  readonly permission: BodyGrantPermission;
  readonly addedAt: string;
}

/** 多模态与受控电脑空间设置。 */
export interface MultimodalBodySettings {
  readonly schemaVersion: 1;
  readonly bodyEnabled: boolean;
  readonly visionOutboundEnabled: boolean;
  readonly audioOutboundEnabled: boolean;
  readonly ttsEnabled: boolean;
  readonly maxImageBytes: number;
  readonly maxAudioBytes: number;
  readonly capabilities: Readonly<Record<BodyCapabilityKey, boolean>>;
  readonly authorizedRoots: readonly BodyAuthorizedRoot[];
  readonly updatedAt: string;
}

/** 更新多模态与受控空间设置的局部补丁。 */
export interface UpdateMultimodalBodySettingsInput {
  readonly bodyEnabled?: boolean;
  readonly visionOutboundEnabled?: boolean;
  readonly audioOutboundEnabled?: boolean;
  readonly ttsEnabled?: boolean;
  readonly maxImageBytes?: number;
  readonly maxAudioBytes?: number;
  readonly capabilities?: Partial<Record<BodyCapabilityKey, boolean>>;
}

/** 受控电脑空间动作联合类型。 */
export type ControlledBodyAction =
  | {
      readonly kind: "workspace.list";
      readonly rootId: string;
      readonly subpath?: string;
    }
  | {
      readonly kind: "workspace.read_text";
      readonly rootId: string;
      readonly relativePath: string;
      readonly maxChars?: number;
    }
  | {
      readonly kind: "workspace.write_note";
      readonly rootId: string;
      readonly fileName: string;
      readonly content: string;
    }
  | {
      readonly kind: "host.open_url";
      readonly url: string;
      readonly target?: "chrome" | "edge" | "default";
    }
  | {
      readonly kind: "host.launch_app";
      readonly target: string;
    }
  | {
      readonly kind: "speech.speak";
      readonly text: string;
    };

/** 受控电脑空间动作执行回执。 */
export interface BodyActionReceipt {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly actionKind: ControlledBodyAction["kind"];
  readonly targetSummary: string;
  readonly status: "completed" | "blocked" | "failed";
  readonly requiresConfirm: boolean;
  readonly confirmed: boolean;
  readonly durationMs: number;
  readonly summary: string;
  readonly outputPreview?: string;
  readonly error?: string;
  readonly evidenceId?: string;
  readonly at: string;
}

/** 多模态与受控空间审计事件类型。 */
export type MultimodalAuditKind =
  | "settings.updated"
  | "media.observed"
  | "media.outbound_blocked"
  | "body.root_added"
  | "body.root_removed"
  | "body.action_completed"
  | "body.action_blocked"
  | "body.action_failed";

/** 不可变审计记录。 */
export interface MultimodalAuditRecord {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly at: string;
  readonly kind: MultimodalAuditKind;
  readonly summary: string;
  readonly detail?: string;
}

/** 默认单张图片最大字节数（4 MB）。 */
export const DEFAULT_MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/** 默认单个音频最大字节数（10 MB）。 */
export const DEFAULT_MAX_AUDIO_BYTES = 10 * 1024 * 1024;

/** 默认单次语音朗读最大字符数。 */
export const MAX_TTS_TEXT_CHARS = 500;

/** 创建默认的多模态与受控电脑空间设置（全部高权限开关默认关闭）。 */
export function createDefaultMultimodalBodySettings(
  nowIso: string,
): MultimodalBodySettings {
  return {
    schemaVersion: MULTIMODAL_SCHEMA_VERSION,
    bodyEnabled: false,
    visionOutboundEnabled: true,
    audioOutboundEnabled: false,
    ttsEnabled: false,
    maxImageBytes: DEFAULT_MAX_IMAGE_BYTES,
    maxAudioBytes: DEFAULT_MAX_AUDIO_BYTES,
    capabilities: {
      workspace_read: false,
      workspace_write: false,
      host_open_url: false,
      host_launch_app: false,
      speech_tts: false,
    },
    authorizedRoots: [],
    updatedAt: nowIso,
  };
}

/** 根据扩展名推断图片 MIME 类型。 */
export function imageMimeTypeFromExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".bmp":
      return "image/bmp";
    default:
      return "application/octet-stream";
  }
}

/** 根据扩展名推断音频 MIME 类型。 */
export function audioMimeTypeFromExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case ".wav":
      return "audio/wav";
    case ".mp3":
      return "audio/mpeg";
    case ".ogg":
      return "audio/ogg";
    case ".flac":
      return "audio/flac";
    case ".m4a":
      return "audio/mp4";
    default:
      return "application/octet-stream";
  }
}

/**
 * 纯二进制头解析图片元信息（PNG/JPEG/GIF/BMP/WebP），零外部依赖、零 API。
 */
export function detectImageMetadata(
  buffer: Uint8Array,
  ext: string,
): MediaMetadata {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const lowerExt = ext.toLowerCase().replace(/^\./u, "");

  // PNG: 8 字节签名 + IHDR 块（offset 16: width u32be, 20: height u32be）
  if (
    buffer.length >= 24 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return {
      format: "png",
      width: view.getUint32(16, false),
      height: view.getUint32(20, false),
    };
  }

  // GIF: GIF87a / GIF89a + width/height u16le
  if (
    buffer.length >= 10 &&
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46
  ) {
    return {
      format: "gif",
      width: view.getUint16(6, true),
      height: view.getUint16(8, true),
    };
  }

  // BMP: BM + width/height i32le at 18/22
  if (buffer.length >= 26 && buffer[0] === 0x42 && buffer[1] === 0x4d) {
    return {
      format: "bmp",
      width: Math.abs(view.getInt32(18, true)),
      height: Math.abs(view.getInt32(22, true)),
    };
  }

  // JPEG: 扫描 SOF0/SOF1/SOF2 段提取宽高
  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 8 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = buffer[offset + 1]!;
      offset += 2;
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01) {
        continue;
      }
      if (marker >= 0xd0 && marker <= 0xd7) {
        continue;
      }
      if (offset + 2 > buffer.length) break;
      const segmentLength = view.getUint16(offset, false);
      if (segmentLength < 2 || offset + segmentLength > buffer.length) break;
      if (
        marker === 0xc0 ||
        marker === 0xc1 ||
        marker === 0xc2
      ) {
        if (offset + 7 <= buffer.length) {
          return {
            format: "jpeg",
            height: view.getUint16(offset + 3, false),
            width: view.getUint16(offset + 5, false),
          };
        }
        break;
      }
      offset += segmentLength;
    }
    return { format: "jpeg" };
  }

  // WebP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    // VP8X 扩展头：offset 24 宽高各 3 字节 LE（值需 +1）
    if (
      buffer.length >= 30 &&
      buffer[12] === 0x56 &&
      buffer[13] === 0x50 &&
      buffer[14] === 0x38 &&
      buffer[15] === 0x58
    ) {
      const width =
        1 + (buffer[24]! | (buffer[25]! << 8) | (buffer[26]! << 16));
      const height =
        1 + (buffer[27]! | (buffer[28]! << 8) | (buffer[29]! << 16));
      return { format: "webp", width, height };
    }
    return { format: "webp" };
  }

  return { format: lowerExt === "jpg" ? "jpeg" : lowerExt || "unknown" };
}

/**
 * 纯二进制头解析音频元信息（WAV 采样率/声道/时长，MP3/OGG/FLAC/M4A 格式识别）。
 */
export function detectAudioMetadata(
  buffer: Uint8Array,
  ext: string,
): MediaMetadata {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const lowerExt = ext.toLowerCase().replace(/^\./u, "");

  // WAV: RIFF....WAVE
  if (
    buffer.length >= 44 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x41 &&
    buffer[10] === 0x56 &&
    buffer[11] === 0x45
  ) {
    let offset = 12;
    let channels: number | undefined;
    let sampleRate: number | undefined;
    let byteRate: number | undefined;
    let dataSize: number | undefined;

    while (offset + 8 <= buffer.length) {
      const chunkId = String.fromCharCode(
        buffer[offset]!,
        buffer[offset + 1]!,
        buffer[offset + 2]!,
        buffer[offset + 3]!,
      );
      const chunkSize = view.getUint32(offset + 4, true);
      const bodyStart = offset + 8;

      if (chunkId === "fmt " && chunkSize >= 16 && bodyStart + 16 <= buffer.length) {
        channels = view.getUint16(bodyStart + 2, true);
        sampleRate = view.getUint32(bodyStart + 4, true);
        byteRate = view.getUint32(bodyStart + 8, true);
      } else if (chunkId === "data") {
        dataSize = chunkSize;
      }

      offset = bodyStart + chunkSize + (chunkSize % 2);
      if (channels !== undefined && dataSize !== undefined) break;
    }

    const durationSec =
      byteRate !== undefined && byteRate > 0 && dataSize !== undefined
        ? Number((dataSize / byteRate).toFixed(2))
        : undefined;

    return {
      format: "wav",
      ...(channels === undefined ? {} : { channels }),
      ...(sampleRate === undefined ? {} : { sampleRate }),
      ...(durationSec === undefined ? {} : { durationSec }),
    };
  }

  // FLAC: fLaC
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x66 &&
    buffer[1] === 0x4c &&
    buffer[2] === 0x61 &&
    buffer[3] === 0x43
  ) {
    return { format: "flac" };
  }

  // OGG: OggS
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x4f &&
    buffer[1] === 0x67 &&
    buffer[2] === 0x67 &&
    buffer[3] === 0x53
  ) {
    return { format: "ogg" };
  }

  // MP3: ID3 或 MPEG 帧同步
  if (
    (buffer.length >= 3 &&
      buffer[0] === 0x49 &&
      buffer[1] === 0x44 &&
      buffer[2] === 0x33) ||
    (buffer.length >= 2 && buffer[0] === 0xff && (buffer[1]! & 0xe0) === 0xe0)
  ) {
    return { format: "mp3" };
  }

  // M4A / MP4: ftyp
  if (
    buffer.length >= 12 &&
    buffer[4] === 0x66 &&
    buffer[5] === 0x74 &&
    buffer[6] === 0x79 &&
    buffer[7] === 0x70
  ) {
    return { format: "m4a" };
  }

  return { format: lowerExt || "unknown" };
}

/** 拦截敏感文件名（防止受控目录读写泄露密钥或凭据）。 */
export function isSensitiveFileName(filePath: string): boolean {
  const name = basename(filePath).toLowerCase();
  if (!name) return false;
  if (name === ".env" || name.startsWith(".env.")) return true;
  if (name === "credentials.json" || name === "auth.json") return true;
  if (name === "id_rsa" || name === "id_ed25519" || name === "id_ecdsa") return true;
  const ext = extname(name);
  if (ext === ".key" || ext === ".pem" || ext === ".p12" || ext === ".pfx" || ext === ".kdbx") {
    return true;
  }
  if (/(?:secret|token|password|apikey|api[-_]?key|credential)/u.test(name)) {
    return true;
  }
  return false;
}

/** 校验拟加入受控电脑空间的根目录路径（拒绝盘符根、系统目录与凭据目录）。 */
export function validateAuthorizedRootPath(
  rawPath: string,
):
  | { readonly ok: true; readonly normalized: string }
  | { readonly ok: false; readonly reason: string } {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return { ok: false, reason: "目录路径不能为空" };
  }
  if (!isAbsolute(trimmed)) {
    return { ok: false, reason: "受控开放目录必须是绝对路径" };
  }

  const normalized = resolve(normalize(trimmed));
  const posixLower = normalized.replace(/\\/gu, "/").toLowerCase();

  // 拒绝 Windows 盘符根目录或 POSIX 根目录
  if (/^[a-z]:\/?$/iu.test(posixLower) || posixLower === "/") {
    return { ok: false, reason: "禁止直接开放整个磁盘根目录" };
  }

  const forbiddenPrefixes = [
    "/etc",
    "/usr",
    "/bin",
    "/sbin",
    "/sys",
    "/proc",
    "/system",
    "/library",
  ];
  for (const prefix of forbiddenPrefixes) {
    if (posixLower === prefix || posixLower.startsWith(`${prefix}/`)) {
      return { ok: false, reason: `禁止开放系统目录：${normalized}` };
    }
  }

  if (
    /^[a-z]:\/(?:windows|program files|program files \(x86\)|programdata|recovery|system volume information)(?:\/|$)/iu.test(
      posixLower,
    )
  ) {
    return { ok: false, reason: `禁止开放系统目录：${normalized}` };
  }

  if (/(?:^|\/)(?:\.git|\.ssh|\.gnupg|secrets|channels\/qq)(?:\/|$)/iu.test(posixLower)) {
    return { ok: false, reason: "禁止开放凭据、版本库内部或密钥目录" };
  }

  return { ok: true, normalized };
}

/** 判断受控空间动作是否需要二次确认（confirm=true）。 */
export function isBodyActionConfirmRequired(
  action: ControlledBodyAction,
): boolean {
  return (
    action.kind === "workspace.write_note" ||
    action.kind === "host.open_url" ||
    action.kind === "host.launch_app"
  );
}

/** 仅允许 http: / https: 安全网页地址。 */
export function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** 合并更新多模态与受控空间设置补丁。 */
export function mergeMultimodalBodySettings(
  current: MultimodalBodySettings,
  patch: UpdateMultimodalBodySettingsInput,
  nowIso: string,
): MultimodalBodySettings {
  const maxImageBytes =
    patch.maxImageBytes === undefined
      ? current.maxImageBytes
      : Math.max(64 * 1024, Math.min(20 * 1024 * 1024, Math.floor(patch.maxImageBytes)));
  const maxAudioBytes =
    patch.maxAudioBytes === undefined
      ? current.maxAudioBytes
      : Math.max(64 * 1024, Math.min(50 * 1024 * 1024, Math.floor(patch.maxAudioBytes)));

  return {
    ...current,
    bodyEnabled: patch.bodyEnabled ?? current.bodyEnabled,
    visionOutboundEnabled:
      patch.visionOutboundEnabled ?? current.visionOutboundEnabled,
    audioOutboundEnabled:
      patch.audioOutboundEnabled ?? current.audioOutboundEnabled,
    ttsEnabled: patch.ttsEnabled ?? current.ttsEnabled,
    maxImageBytes,
    maxAudioBytes,
    capabilities: {
      ...current.capabilities,
      ...(patch.capabilities ?? {}),
    },
    updatedAt: nowIso,
  };
}
