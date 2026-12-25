/**
 * runtime-doctor 稳定入口。
 *
 * 只导出领域模型、端口、用例与纯函数；文件与网络适配器在
 * `runtime-doctor/adapters`，由宿主装配层显式引入。导入本入口没有副作用。
 */
export {
  RuntimeDoctorError,
  type RuntimeDoctorErrorCode,
} from "./domain/errors.js";
export {
  SELF_CHECK_SCHEMA_VERSION,
  SELF_CHECK_TYPE,
  summarizeOverall,
  hasBlockingFailure,
  isSelfCheckResult,
  formatSelfCheckReport,
  statusLabel,
} from "./domain/self-check.js";
export type {
  AgentSelfCheckInput,
  ProbeResult,
  ProviderSelfCheckInput,
  SelfCheckCheck,
  SelfCheckEnvironment,
  SelfCheckOverall,
  SelfCheckResult,
  SelfCheckStatus,
} from "./domain/self-check.js";

export {
  DIAGNOSTICS_FORMAT,
  DIAGNOSTICS_SCHEMA_VERSION,
  DIAGNOSTICS_EXCLUDED,
  DIAGNOSTICS_REDACTION_RULES,
  DEFAULT_RANGE_DAYS,
  MIN_RANGE_DAYS,
  MAX_RANGE_DAYS,
  MAX_SOURCE_BYTES,
  MAX_BUNDLE_BYTES,
  normalizeRangeDays,
  buildRange,
} from "./domain/diagnostics.js";
export type {
  DiagnosticsEntry,
  DiagnosticsEnvironment,
  DiagnosticsExclusion,
  DiagnosticsExportResult,
  DiagnosticsManifest,
  DiagnosticsPreview,
  DiagnosticsRange,
  DiagnosticsRequest,
} from "./domain/diagnostics.js";

export {
  REDACTED_VALUE,
  REDACTED_TEXT,
  MAX_LINE_CHARS,
  MAX_STRING_CHARS,
  redactSecretPatterns,
  truncateLine,
  redactValue,
  redactJsonLine,
  redactTextLine,
} from "./domain/redaction.js";
export type { RedactedLine } from "./domain/redaction.js";

export { crc32, createZip } from "./domain/zip.js";
export type { ZipInputFile } from "./domain/zip.js";

export type { SelfCheckProbes, SelfCheckStore, SelfCheckEnvironmentProvider } from "./ports/self-check.js";
export type {
  DiagnosticsIo,
  DiagnosticsReadResult,
  DiagnosticsEnvironmentProvider,
  DiagnosticsHealthProvider,
} from "./ports/diagnostics.js";

export { SelfCheckService } from "./application/self-check-service.js";
export type { SelfCheckServiceOptions } from "./application/self-check-service.js";
export { DiagnosticsService } from "./application/diagnostics-service.js";
export type { DiagnosticsServiceOptions } from "./application/diagnostics-service.js";
