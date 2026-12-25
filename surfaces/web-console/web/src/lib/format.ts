/** 值班台的展示格式化工具。 */

/** 把 ISO 时间格式化成 HH:mm:ss；无效时间返回 “—”。 */
export function formatTime(iso: string | undefined | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleTimeString("zh-CN", { hour12: false });
}

/** 把毫秒时间戳格式化成 HH:mm:ss。 */
export function formatClock(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "—";
  return new Date(ms).toLocaleTimeString("zh-CN", { hour12: false });
}

/** 把毫秒时间戳格式化成 HH:mm。 */
export function formatHour(ms: number): string {
  return new Date(ms).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** 年月日与星期，例如 “2026 年 12 月 1 日 星期二”。 */
export function formatDateLabel(date = new Date()): string {
  const weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日 ${
    weekdays[date.getDay()]
  }`;
}

/** 完整日期与时间，例如 “2026-12-01 09:12”。 */
export function formatDateTime(iso: string | undefined | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** 紧凑日期与时间，例如 “12-01 09:12”。 */
export function formatShortDateTime(iso: string | undefined | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}

/** 判断 ISO 时间是否落在本地时间的今天。 */
export function isToday(iso: string | undefined, now = new Date()): boolean {
  if (!iso) return false;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return false;
  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  );
}

/** 判断毫秒时间戳是否落在本地时间的今天。 */
export function isTodayMs(ms: number | null | undefined, now = new Date()): boolean {
  if (ms === null || ms === undefined) return false;
  return isToday(new Date(ms).toISOString(), now);
}

/** 毫秒时长：5m 26s / 1h 46m / 30.0s。 */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;

  const totalSeconds = ms / 1000;
  if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;

  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = Math.round(totalSeconds % 60);

  if (totalMinutes < 60) {
    return seconds === 0 ? `${totalMinutes}m` : `${totalMinutes}m ${seconds}s`;
  }

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

/** 从当前时刻到某个 ISO 时间的已过时长。 */
export function elapsedSince(iso: string, now = Date.now()): number | null {
  const started = new Date(iso).getTime();
  if (Number.isNaN(started)) return null;
  return Math.max(0, now - started);
}

/** 把日志 payload 压成一行 key=value，最多四项。 */
export function describePayload(
  payload: Readonly<Record<string, unknown>> | undefined,
): string {
  if (!payload) return "—";

  const parts: string[] = [];
  for (const [key, value] of Object.entries(payload)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      parts.push(`${key}=${value}`);
    }
    if (parts.length >= 4) break;
  }

  return parts.length > 0 ? parts.join(" · ") : "—";
}

/** 把文本压成一行，用作表格里的次要说明。 */
export function oneLine(text: string | undefined, max = 96): string {
  const normalized = (text ?? "").replace(/\s+/gu, " ").trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, max)}…`;
}

/** 读取对象里的字符串字段。 */
export function readStringField(
  value: unknown,
  key: string,
): string | null {
  if (typeof value !== "object" || value === null) return null;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string" && field.trim() ? field : null;
}
