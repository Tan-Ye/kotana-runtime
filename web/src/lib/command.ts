import type { RuntimeCommand } from "../../../src/domain/runtime-command.js";
import { memoryTypeLabel, modeLabel } from "./format";

/** 把命令提案翻译成一句中文动作说明，供审批卡片展示。 */
export function describeCommand(command: RuntimeCommand): string {
  switch (command.kind) {
    case "mode.switch":
      return `切换到${modeLabel(command.mode)}`;
    case "task.create":
      return `新建任务「${command.title}」`;
    case "task.start":
      return "开始一个任务";
    case "task.pause":
      return "暂停一个任务";
    case "task.resume":
      return "恢复一个任务";
    case "memory.create":
      return `写入一条${memoryTypeLabel(command.type ?? "note")}记忆：${truncate(command.content)}`;
    case "memory.update":
      return "更新一条已有记忆";
    case "memory.archive":
      return "归档一条记忆";
  }
}

/** 截断长文本。 */
function truncate(text: string, limit = 48): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}
