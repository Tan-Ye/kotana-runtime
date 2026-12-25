/**
 * 一键诊断包用例。
 *
 * 固定来源：运行日志、无头模式日志、控制面审计与最近错误；另加健康快照、
 * 环境信息与 manifest。所有内容按时间范围截取、按体积上限裁剪并脱敏。
 */
import {
  DIAGNOSTICS_EXCLUDED,
  DIAGNOSTICS_FORMAT,
  DIAGNOSTICS_REDACTION_RULES,
  DIAGNOSTICS_SCHEMA_VERSION,
  MAX_BUNDLE_BYTES,
  MAX_RANGE_DAYS,
  MAX_SOURCE_BYTES,
  buildRange,
  normalizeRangeDays,
  type DiagnosticsEntry,
  type DiagnosticsEnvironment,
  type DiagnosticsExportResult,
  type DiagnosticsManifest,
  type DiagnosticsPreview,
  type DiagnosticsRange,
  type DiagnosticsRequest,
} from "../domain/diagnostics.js";
import { RuntimeDoctorError } from "../domain/errors.js";
import {
  redactJsonLine,
  redactSecretPatterns,
  redactTextLine,
  redactUserHomePath,
  redactValue,
} from "../domain/redaction.js";
import { createZip } from "../domain/zip.js";
import type {
  DiagnosticsEnvironmentProvider,
  DiagnosticsHealthProvider,
  DiagnosticsIo,
} from "../ports/diagnostics.js";

/** 诊断服务依赖。 */
export interface DiagnosticsServiceOptions {
  readonly io: DiagnosticsIo;
  readonly environment: DiagnosticsEnvironmentProvider;
  readonly health?: DiagnosticsHealthProvider;
  /** 测试注入的当前时间。 */
  readonly now?: () => Date;
  /** 单来源未压缩上限；默认 2 MiB。 */
  readonly maxSourceBytes?: number;
  /** 整包压缩上限；默认 8 MiB。 */
  readonly maxBundleBytes?: number;
}

/** 诊断服务。 */
export class DiagnosticsService {
  private readonly io: DiagnosticsIo;
  private readonly environment: DiagnosticsEnvironmentProvider;
  private readonly health: DiagnosticsHealthProvider | undefined;
  private readonly now: () => Date;
  private readonly maxSourceBytes: number;
  private readonly maxBundleBytes: number;

  constructor(options: DiagnosticsServiceOptions) {
    const maxSourceBytes = options.maxSourceBytes ?? MAX_SOURCE_BYTES;
    const maxBundleBytes = options.maxBundleBytes ?? MAX_BUNDLE_BYTES;

    if (!Number.isInteger(maxSourceBytes) || maxSourceBytes <= 0) {
      throw new RuntimeDoctorError(
        "INVALID_CONFIG",
        "maxSourceBytes 必须是正整数。",
      );
    }
    if (!Number.isInteger(maxBundleBytes) || maxBundleBytes <= 0) {
      throw new RuntimeDoctorError(
        "INVALID_CONFIG",
        "maxBundleBytes 必须是正整数。",
      );
    }

    this.io = options.io;
    this.environment = options.environment;
    this.health = options.health;
    this.now = options.now ?? (() => new Date());
    this.maxSourceBytes = maxSourceBytes;
    this.maxBundleBytes = maxBundleBytes;
  }

  /** 预览将要包含的内容；不写文件。 */
  async preview(request: DiagnosticsRequest = {}): Promise<DiagnosticsPreview> {
    const now = this.now();
    const range = buildRange(normalizeRangeDays(request.days), now);
    const built = await this.build(range);
    const totalBytes = built.reduce(
      (sum, item) => sum + Buffer.byteLength(item.text, "utf8"),
      0,
    );

    return {
      schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
      format: DIAGNOSTICS_FORMAT,
      generatedAt: now.toISOString(),
      range,
      entries: built.map(toEntry),
      excluded: DIAGNOSTICS_EXCLUDED,
      totalBytes,
      estimatedZipBytes: Math.max(512, Math.floor(totalBytes * 0.4)),
      maxBytes: this.maxBundleBytes,
    };
  }

  /** 生成并写入诊断包；返回实际路径与体积。 */
  async export(
    request: DiagnosticsRequest = {},
  ): Promise<DiagnosticsExportResult> {
    const now = this.now();
    const range = buildRange(normalizeRangeDays(request.days), now);
    const environment = await this.environment();
    const health = this.health === undefined ? null : await this.health();
    const built = await this.build(range);
    const manifest = buildManifest({
      range,
      createdAt: now.toISOString(),
      environment,
      entries: built.map(toEntry),
      maxSourceBytes: this.maxSourceBytes,
      maxBundleBytes: this.maxBundleBytes,
    });
    const files = [
      { path: "manifest.json", content: json(manifest) },
      {
        path: "environment.json",
        content: json(sanitizeEnvironment(environment)),
      },
      {
        path: "health/self-check.json",
        content: json(health === null ? null : redactValue(health)),
      },
      { path: "README.txt", content: readme(manifest) },
      ...built.map((item) => ({ path: item.path, content: item.text })),
    ];
    const zip = createZip(
      files.map((file) => ({
        path: file.path,
        content: Buffer.from(file.content, "utf8"),
      })),
      now,
    );

    if (zip.length > this.maxBundleBytes) {
      throw new RuntimeDoctorError(
        "BUNDLE_TOO_LARGE",
        `诊断包体积 ${formatBytes(zip.length)} 超过上限 ${formatBytes(this.maxBundleBytes)}。请缩短时间范围后重试。`,
      );
    }

    const fileName = `diagnostics-${now.toISOString().replace(/[:.]/gu, "-")}.zip`;
    const relativePath = `doctor/${fileName}`;
    await this.io.write(relativePath, zip);

    return {
      schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
      format: DIAGNOSTICS_FORMAT,
      archivePath: this.io.resolve(relativePath),
      bytes: zip.length,
      createdAt: now.toISOString(),
      range,
      entries: manifest.entries,
      excluded: manifest.excluded,
      manifest,
    };
  }

  /** 读取并脱敏全部来源（单次扫描 kotana.log，边读边筛最近错误）。 */
  private async build(range: DiagnosticsRange): Promise<BuiltContent[]> {
    const from = Date.parse(range.from);
    const to = Date.parse(range.to);
    const results: BuiltContent[] = [];

    const runEvents = await this.readJsonLines(
      await this.runEventFiles(),
      (record) => readTime(record, "occurredAt"),
      from,
      to,
      true,
    );
    const kotanaLog = await this.readTextLogAndErrors(
      "logs/kotana.log",
      "无头模式日志",
      from,
      to,
    );
    const combinedErrors = [...runEvents.errors, ...kotanaLog.errors].sort(
      (left, right) => left.atMs - right.atMs,
    );
    const recentErrors = combinedErrors.slice(-200).map((item) => item.line);

    results.push(
      toContent("logs/run-events.jsonl", "运行日志", runEvents, this.maxSourceBytes),
      kotanaLog.content,
      await this.readAudit(from, to),
      toContent(
        "errors/recent-errors.jsonl",
        "最近错误",
        {
          lines: recentErrors,
          truncated: combinedErrors.length > 200,
          skipped: 0,
        },
        this.maxSourceBytes,
      ),
    );

    return this.enforceTotalCap(results);
  }

  /** 运行日志的当前文件与轮转文件（自然顺序排序）。 */
  private async runEventFiles(): Promise<readonly string[]> {
    const names = await this.io.list("logs");
    const rotated = names
      .filter(
        (name) =>
          name !== "run-events.jsonl" &&
          name.startsWith("run-events.") &&
          name.endsWith(".jsonl"),
      )
      .sort((left, right) =>
        left.localeCompare(right, undefined, { numeric: true }),
      );
    return [...rotated.map((name) => `logs/${name}`), "logs/run-events.jsonl"];
  }

  /** 读取一组 JSONL 文件，按时间过滤、脱敏并按需顺带提取最近 200 条错误。 */
  private async readJsonLines(
    paths: readonly string[],
    readAt: (record: Record<string, unknown>) => number,
    from: number,
    to: number,
    collectErrorLines = false,
  ): Promise<{
    lines: string[];
    truncated: boolean;
    skipped: number;
    errors: { readonly atMs: number; readonly line: string }[];
  }> {
    const lines: string[] = [];
    const errors: { readonly atMs: number; readonly line: string }[] = [];
    let skipped = 0;

    for (const filePath of paths) {
      const result = await this.io.read(filePath);
      if (result.content === null) continue;

      for (const raw of result.content.toString("utf8").split(/\r?\n/u)) {
        if (raw.trim() === "") continue;

        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          skipped += 1;
          continue;
        }

        if (!isRecord(parsed)) {
          skipped += 1;
          continue;
        }

        const at = readAt(parsed);
        if (!Number.isFinite(at) || at < from || at > to) {
          continue;
        }

        const redacted = redactJsonLine(raw);
        lines.push(redacted.text);

        if (collectErrorLines && isErrorEvent(parsed)) {
          const occurredAt = parsed["occurredAt"];
          errors.push({
            atMs: at,
            line: JSON.stringify({
              at: typeof occurredAt === "string" ? occurredAt : null,
              source: "run-events",
              line: redacted.text,
            }),
          });
          if (errors.length > 400) {
            errors.splice(0, errors.length - 200);
          }
        }
      }
    }

    const trimmed = trimLines(lines, this.maxSourceBytes);
    return {
      lines: trimmed.lines,
      truncated: trimmed.truncated,
      skipped,
      errors: errors.slice(-200),
    };
  }

  /** 单次扫描普通文本日志，同时提取脱敏日志行与错误行。 */
  private async readTextLogAndErrors(
    filePath: string,
    source: string,
    from: number,
    to: number,
  ): Promise<{
    readonly content: BuiltContent;
    readonly errors: readonly { readonly atMs: number; readonly line: string }[];
  }> {
    const result = await this.io.read(filePath);
    const lines: string[] = [];
    const errors: { readonly atMs: number; readonly line: string }[] = [];
    let skipped = 0;

    if (result.content !== null) {
      for (const raw of result.content.toString("utf8").split(/\r?\n/u)) {
        if (raw.trim() === "") continue;

        const at = readLeadingTime(raw);
        if (at === null) {
          skipped += 1;
          continue;
        }
        if (at < from || at > to) continue;

        const redactedText = redactTextLine(raw).text;
        lines.push(redactedText);

        if (/\[error\]/iu.test(raw)) {
          errors.push({
            atMs: at,
            line: JSON.stringify({
              at: new Date(at).toISOString(),
              source: "kotana.log",
              line: redactedText,
            }),
          });
          if (errors.length > 400) {
            errors.splice(0, errors.length - 200);
          }
        }
      }
    }

    return {
      content: toContent(
        filePath,
        source,
        {
          lines,
          truncated: false,
          skipped,
        },
        this.maxSourceBytes,
      ),
      errors: errors.slice(-200),
    };
  }

  /** 控制面审计。 */
  private async readAudit(from: number, to: number): Promise<BuiltContent> {
    const result = await this.readJsonLines(
      ["control/audit.jsonl"],
      (record) => readTime(record, "at"),
      from,
      to,
      false,
    );
    return toContent(
      "audit/control-audit.jsonl",
      "控制面审计",
      result,
      this.maxSourceBytes,
    );
  }

  /** 全局未压缩体积兜底：O(N) 裁剪最旧行，并去重追加截断说明。 */
  private enforceTotalCap(items: BuiltContent[]): BuiltContent[] {
    const capNote = "达到整包体积上限，已保留最新内容";
    const working = items.map((item) => {
      const lines = item.text === "" ? [] : item.text.split("\n");
      const lineBytes = lines.map((line) => Buffer.byteLength(line, "utf8"));
      return {
        item,
        lines,
        lineBytes,
        start: 0,
        bytes: item.bytes,
        truncatedByCap: false,
      };
    });

    let totalBytes = working.reduce((sum, entry) => sum + entry.bytes, 0);

    while (totalBytes > this.maxBundleBytes) {
      let largest: (typeof working)[number] | undefined;
      for (const entry of working) {
        if (entry.start >= entry.lines.length) continue;
        if (largest === undefined || entry.bytes > largest.bytes) {
          largest = entry;
        }
      }

      if (largest === undefined) break;

      const remaining = largest.lines.length - largest.start;
      const droppedBytes =
        largest.lineBytes[largest.start]! + (remaining > 1 ? 1 : 0);
      largest.start += 1;
      largest.bytes = Math.max(0, largest.bytes - droppedBytes);
      largest.truncatedByCap = true;
      totalBytes = Math.max(0, totalBytes - droppedBytes);
    }

    return working.map((entry) => {
      if (!entry.truncatedByCap) {
        return entry.item;
      }
      const keptLines = entry.lines.slice(entry.start);
      const text = keptLines.join("\n");
      const existingNotes = entry.item.notes ?? [];
      const notes = existingNotes.includes(capNote)
        ? existingNotes
        : [...existingNotes, capNote];
      return {
        ...entry.item,
        text,
        bytes: Buffer.byteLength(text, "utf8"),
        lineCount: keptLines.length,
        truncated: true,
        notes,
      };
    });
  }
}

/** 内部构建结果。 */
interface BuiltContent {
  readonly path: string;
  readonly source: string;
  readonly text: string;
  readonly bytes: number;
  readonly lineCount: number;
  readonly truncated: boolean;
  readonly notes?: readonly string[];
}

/** 把行集合转成文件内容，并应用单来源上限。 */
function toContent(
  path: string,
  source: string,
  input: {
    readonly lines: readonly string[];
    readonly truncated: boolean;
    readonly skipped: number;
  },
  maxBytes: number,
): BuiltContent {
  const trimmed = trimLines([...input.lines], maxBytes);
  const notes: string[] = [];

  if (input.skipped > 0) {
    notes.push(`跳过 ${input.skipped} 行损坏或无时间戳的日志`);
  }
  if (trimmed.truncated || input.truncated) {
    notes.push(`超过单来源上限，已保留最新内容`);
  }

  const text = trimmed.lines.join("\n");
  return {
    path,
    source,
    text,
    bytes: Buffer.byteLength(text, "utf8"),
    lineCount: trimmed.lines.length,
    truncated: trimmed.truncated || input.truncated,
    ...(notes.length === 0 ? {} : { notes }),
  };
}

/** O(N) 从尾部保留内容直到不超过上限。 */
function trimLines(
  lines: string[],
  maxBytes: number,
): { lines: string[]; truncated: boolean } {
  const kept: string[] = [];
  let bytes = 0;
  let truncated = false;

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!;
    const cost = Buffer.byteLength(line, "utf8") + (kept.length > 0 ? 1 : 0);
    if (bytes + cost > maxBytes) {
      truncated = true;
      break;
    }
    kept.push(line);
    bytes += cost;
  }

  kept.reverse();
  return { lines: kept, truncated };
}

/** 判断运行日志记录是否属于错误事件。 */
function isErrorEvent(record: Record<string, unknown>): boolean {
  const level = record["level"];
  const eventType = record["eventType"];
  return (
    level === "error" ||
    (typeof eventType === "string" && eventType.endsWith(".failed"))
  );
}

/** 读取记录里的 ISO 时间。 */
function readTime(record: Record<string, unknown>, field: string): number {
  const value = record[field];
  return typeof value === "string" ? Date.parse(value) : Number.NaN;
}

/** 读取行首 `[ISO-8601]` 时间，拒绝纯数字误匹配。 */
function readLeadingTime(line: string): number | null {
  const match = /^\[(\d{4}-\d{2}-\d{2}[T ][^\]]+)\]/u.exec(line.trim());
  if (match === null) return null;
  const parsed = Date.parse(match[1]!);
  return Number.isNaN(parsed) ? null : parsed;
}

/** 把构建结果转成预览条目。 */
function toEntry(item: BuiltContent): DiagnosticsEntry {
  return {
    path: item.path,
    source: item.source,
    bytes: item.bytes,
    truncated: item.truncated,
    ...(item.notes === undefined ? {} : { notes: item.notes }),
  };
}

/** 生成 manifest。 */
function buildManifest(input: {
  readonly range: DiagnosticsRange;
  readonly createdAt: string;
  readonly environment: DiagnosticsEnvironment;
  readonly entries: readonly DiagnosticsEntry[];
  readonly maxSourceBytes: number;
  readonly maxBundleBytes: number;
}): DiagnosticsManifest {
  return {
    schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
    format: DIAGNOSTICS_FORMAT,
    createdAt: input.createdAt,
    range: input.range,
    appVersion: input.environment.appVersion,
    environment: input.environment.environment,
    platform: input.environment.os.platform,
    nodeVersion: input.environment.nodeVersion,
    entries: input.entries,
    excluded: DIAGNOSTICS_EXCLUDED,
    redaction: DIAGNOSTICS_REDACTION_RULES,
    limits: {
      maxSourceBytes: input.maxSourceBytes,
      maxBundleBytes: input.maxBundleBytes,
      maxRangeDays: MAX_RANGE_DAYS,
    },
  };
}

/** 环境信息只保留排障需要的字段，并对密钥形态与本机用户路径脱敏。 */
function sanitizeEnvironment(environment: DiagnosticsEnvironment): unknown {
  const cleanText = (value: string): string =>
    redactSecretPatterns(redactUserHomePath(value));

  return {
    os: environment.os,
    nodeVersion: environment.nodeVersion,
    appVersion: environment.appVersion,
    shellVersion: environment.shellVersion,
    environment: environment.environment,
    dataDir: cleanText(environment.dataDir),
    installDir: cleanText(environment.installDir),
    provider: environment.provider,
    agents: environment.agents.map((agent) => ({
      id: agent.id,
      name: cleanText(agent.name),
      status: agent.status,
      version: agent.version ?? null,
    })),
  };
}

/** 包内 README。 */
function readme(manifest: DiagnosticsManifest): string {
  return [
    "Kotana 诊断包",
    `生成时间：${manifest.createdAt}`,
    `时间范围：${manifest.range.from} ~ ${manifest.range.to}（${manifest.range.days} 天）`,
    `运行时版本：${manifest.appVersion}；平台：${manifest.platform}；Node：${manifest.nodeVersion}`,
    "",
    "包含内容：",
    ...manifest.entries.map(
      (entry) =>
        `- ${entry.path}（${entry.source}，${entry.bytes} 字节${entry.truncated ? "，已截断" : ""}）`,
    ),
    "",
    "不包含：",
    ...manifest.excluded.map((item) => `- ${item.path}：${item.reason}`),
    "",
    "脱敏规则：",
    ...manifest.redaction.map((rule) => `- ${rule}`),
    "",
    "体积上限：",
    `- 单来源未压缩：${formatBytes(manifest.limits.maxSourceBytes)}`,
    `- 整包压缩：${formatBytes(manifest.limits.maxBundleBytes)}`,
    `- 最大时间范围：${manifest.limits.maxRangeDays} 天`,
    "",
  ].join("\n");
}

/** 序列化成带换行的 JSON。 */
function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** 字节数的可读形式。 */
function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${bytes} B`;
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
