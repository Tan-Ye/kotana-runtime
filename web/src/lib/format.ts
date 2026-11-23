import type { MemoryType } from "../../../src/domain/memory.js";
import type { Mode } from "../../../src/domain/mode.js";
import type { TaskStatus } from "../../../src/domain/task.js";
import type { Session } from "../../../src/domain/session.js";

/** 会话标题；没有标题时退回一句中性描述。 */
export function sessionTitle(session: Session): string {
  const title = session.title?.trim();
  if (title) return title;
  const firstUser = session.messages.find((message) => message.role === "user");
  const text = firstUser?.content.trim();
  if (text) return text.slice(0, 24);
  return "未命名会话";
}

/** 把 ISO 时间格式化成 HH:mm。 */
export function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--:--";
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 把 ISO 时间格式化成「今天 / 昨天 / 11月21日」。 */
export function formatDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "未知日期";
  const today = startOfDay(new Date());
  const target = startOfDay(date);
  const diff = Math.round((today.getTime() - target.getTime()) / 86_400_000);
  if (diff === 0) return "今天";
  if (diff === 1) return "昨天";
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

/** 把 ISO 时间格式化成「11月21日 15:04」。 */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "未知时间";
  return `${date.getMonth() + 1}月${date.getDate()}日 ${formatClock(iso)}`;
}

/**
 * 相对时间：刚刚 / 5 分钟前 / 今天 15:04 / 昨天 15:04 / 11月21日。
 * 会话列表用它替代「进行中」这类恒真状态，信息量更高。
 */
export function formatRelative(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "未知时间";

  const diffMs = now.getTime() - date.getTime();
  if (diffMs < 60_000) return "刚刚";
  if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)} 分钟前`;

  const today = startOfDay(now);
  const target = startOfDay(date);
  const days = Math.round((today.getTime() - target.getTime()) / 86_400_000);
  if (days === 0) return `今天 ${formatClock(iso)}`;
  if (days === 1) return `昨天 ${formatClock(iso)}`;
  if (days < 7) return `${days} 天前`;
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

/** 会话按天分组时的稳定键。 */
export function dayKey(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "unknown";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 模式的中文名称。 */
export function modeLabel(mode: Mode): string {
  return mode === "work" ? "工作模式" : "休闲模式";
}

/** 任务状态的中文名称。 */
export function taskStatusLabel(status: TaskStatus): string {
  const labels: Record<TaskStatus, string> = {
    pending: "待开始",
    running: "进行中",
    paused: "已暂停",
    completed: "已完成",
    failed: "已失败",
    cancelled: "已取消",
  };
  return labels[status];
}

/** 记忆分类的中文名称。 */
export function memoryTypeLabel(type: MemoryType): string {
  const labels: Record<MemoryType, string> = {
    fact: "事实",
    preference: "偏好",
    instruction: "要求",
    event: "事件",
    note: "笔记",
  };
  return labels[type];
}

/** 角色在界面上的称呼。 */
export function roleLabel(role: string): string {
  switch (role) {
    case "user":
      return "你";
    case "assistant":
      return "大肥鱼";
    case "tool":
      return "工具结果";
    default:
      return "系统";
  }
}

/** 补零。 */
function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

/** 取某天的零点。 */
function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}
