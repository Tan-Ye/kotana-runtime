import type {
  RuntimeRunResult,
  RuntimeStreamEvent,
} from "../application/runtime-service.js";
import type {
  AgentInvokeResult,
  AgentScanItem,
  AgentScanResult,
} from "../adapters/agents/agent-scanner.js";
import type { TaskAnalysis } from "../adapters/analysis/task-analyzer.js";
import type {
  SoftwareScanItem,
  SoftwareScanResult,
} from "../adapters/software/software-scanner.js";
import type { AgentRoleAssignment } from "../domain/agent-role.js";
import type { HostActionResult } from "../ports/host-action-executor.js";
import type { DispatchRecord } from "../ports/dispatch-record-store.js";
import type { ErrorAction } from "../domain/actionable-error.js";

/** 把 agent 检测结果排成终端清单。 */
export function formatAgentScan(
  result: AgentScanResult,
  roles: Readonly<Record<string, AgentRoleAssignment>> = {},
): string {
  const callable = result.items.filter(
    (item) => item.kind !== "app" && connectionStatus(item) === "ok",
  );
  const failed = result.items.filter(
    (item) =>
      item.kind !== "app" &&
      item.available &&
      connectionStatus(item) === "failed",
  );
  const desktopAvailable = result.items.filter(
    (item) => item.kind === "app" && item.available,
  );
  const cli = result.items.filter((item) => item.kind === "cli");
  const apps = result.items.filter((item) => item.kind === "app");
  const services = result.items.filter((item) => item.kind === "service");
  const summaryParts = [`检测到 ${callable.length} 个可调用执行者`];

  if (failed.length > 0) {
    summaryParts.push(`${failed.length} 个已安装但连接失败`);
  }

  if (desktopAvailable.length > 0) {
    summaryParts.push(`${desktopAvailable.length} 个仅桌面客户端`);
  }

  const lines = [
    `${summaryParts.join("，")}（${new Date(result.scannedAt).toLocaleString("zh-CN")}）。`,
  ];

  if (cli.length > 0) {
    lines.push("", "命令行执行者：", ...cli.map((item) => formatAgentItem(item, roles)));
  }

  if (apps.length > 0) {
    lines.push("", "桌面客户端：", ...apps.map((item) => formatAgentItem(item, roles)));
  }

  if (services.length > 0) {
    lines.push("", "本地模型服务：", ...services.map((item) => formatAgentItem(item, roles)));
  }

  return lines.join("\n");
}

/** 格式化单个 agent 或服务。 */
function formatAgentItem(
  item: AgentScanItem,
  roles: Readonly<Record<string, AgentRoleAssignment>> = {},
): string {
  const role = roles[item.id];
  const roleLine = role === undefined ? "" : `\n    岗位：${role.title}`;
  const connectionLine = formatConnection(item);

  if (item.kind === "app") {
    if (!item.available) {
      return `  ${item.name}：未安装`;
    }

    return `  ${item.name}${item.version ? ` ${item.version}` : ""}（${item.path ?? ""}；仅桌面客户端，不可通过 CLI 调用）${roleLine}${connectionLine}`;
  }

  if (item.kind === "cli") {
    if (!item.available) {
      return `  ${item.name}：未安装（${(item.commands ?? []).join(" / ")}）`;
    }

    const label = item.connection?.status === "failed" ? "已安装" : "可用";
    const methods = item.methods !== undefined && item.methods.length > 0
      ? `\n    调用方式：${item.methods.join("、")}`
      : "";
    const invokeHint =
      item.invokable === true
        ? `\n    真实调用：/agents test ${item.id}`
        : "";
    return `  ${label} ${item.name}${item.version ? ` ${item.version}` : ""}（${item.path ?? item.command ?? ""}）${roleLine}${connectionLine}${methods}${invokeHint}`;
  }

  if (!item.available) {
    return `  ${item.name}：不可用（${item.endpoint ?? ""}）${connectionLine}`;
  }

  const models = item.models !== undefined && item.models.length > 0
    ? `；模型：${item.models.join("、")}`
    : "";
  const methods = item.methods !== undefined && item.methods.length > 0
    ? `\n    调用方法：${item.methods.join("、")}`
    : "";
  return `  可用 ${item.name}${item.version ? ` ${item.version}` : ""}（${item.endpoint ?? ""}${models}）${roleLine}${connectionLine}${methods}`;
}

/** 取连接状态；旧数据没有 connection 时按 available 推断。 */
function connectionStatus(item: AgentScanItem): "ok" | "failed" | "skipped" {
  return item.connection?.status ?? (item.available ? "ok" : "skipped");
}

/** 格式化连接状态、报错与可能原因。 */
function formatConnection(item: AgentScanItem): string {
  const connection = item.connection;

  if (connection === undefined) {
    return "";
  }

  if (connection.status === "ok") {
    return "\n    连接：正常";
  }

  if (connection.status === "skipped") {
    return connection.reason === undefined
      ? ""
      : `\n    连接：跳过（${connection.reason}）`;
  }

  const error = connection.error === undefined ? "" : `：${connection.error}`;
  const hints =
    connection.hints !== undefined && connection.hints.length > 0
      ? `\n    可能原因：${connection.hints.map((hint) => `\n      - ${hint}`).join("")}`
      : "";

  return `\n    连接失败${error}${hints}`;
}

/** 把真实调用结果排成终端文本。 */
export function formatAgentInvoke(result: AgentInvokeResult): string {
  const seconds = (result.durationMs / 1_000).toFixed(1);

  if (result.ok) {
    const lines = [`${result.name} 调用成功（${seconds} 秒）。`];

    if (result.text) {
      lines.push("", "输出：", result.text);
    }

    return lines.join("\n");
  }

  const lines = [`${result.name} 调用失败：${result.error ?? "未知错误"}`];

  if (result.hints !== undefined && result.hints.length > 0) {
    lines.push("", "可能原因：", ...result.hints.map((hint) => `  - ${hint}`));
  }

  if (result.text) {
    lines.push("", "已产生的输出：", result.text);
  }

  return lines.join("\n");
}

/** 把软件检测结果排成终端清单。 */
export function formatSoftwareScan(result: SoftwareScanResult): string {
  const callable = result.items.filter(
    (item) => item.available && item.callable && softwareConnectionStatus(item) !== "failed",
  );
  const guiOnly = result.items.filter(
    (item) => item.available && !item.callable,
  );
  const failed = result.items.filter(
    (item) => item.available && softwareConnectionStatus(item) === "failed",
  );
  const missing = result.items.filter((item) => !item.available);
  const programs = result.items.filter((item) => item.kind === "program");
  const summaryParts = [`检测到 ${callable.length} 个可调用软件`];

  if (guiOnly.length > 0) {
    summaryParts.push(`另有 ${guiOnly.length} 个已安装但仅 GUI`);
  }

  if (programs.length > 0) {
    summaryParts.push(`${programs.length} 个其他已安装软件未收录调用方式`);
  }

  if (failed.length > 0) {
    summaryParts.push(`${failed.length} 个已安装但连接失败`);
  }

  if (missing.length > 0) {
    summaryParts.push(`${missing.length} 个未安装（附替代方案）`);
  }

  const lines = [
    `${summaryParts.join("，")}（${new Date(result.scannedAt).toLocaleString("zh-CN")}）。`,
  ];

  if (result.drives !== undefined && result.drives.length > 0) {
    lines.push(
      `文件搜索盘：${result.drives.join("、")}（注册表安装清单不受盘符限制）。`,
    );
  }

  if (callable.length > 0) {
    lines.push("", "可调用软件：", ...callable.map((item) => formatSoftwareItem(item, "available")));
  }

  if (guiOnly.length > 0 || failed.length > 0 || missing.length > 0) {
    lines.push("", "不可调用软件：");
  }

  if (guiOnly.length > 0) {
    lines.push(
      "",
      "已安装但仅 GUI（可启动，需要 UI 自动化或协议）：",
      ...guiOnly.map((item) => formatSoftwareItem(item, "gui")),
    );
  }

  if (failed.length > 0) {
    lines.push(
      "",
      "已安装但连接失败：",
      ...failed.map((item) => formatSoftwareItem(item, "failed")),
    );
  }

  if (missing.length > 0) {
    lines.push(
      "",
      "未安装软件（附替代方案）：",
      ...missing.map((item) => formatSoftwareItem(item, "missing")),
    );
  }

  if (programs.length > 0) {
    lines.push(
      "",
      "其他已安装软件（未收录调用方式）：",
      ...programs.map((item) => formatSoftwareItem(item, "program")),
    );
  }

  return lines.join("\n");
}

/** `/tools` 的展示选项。 */
export interface ToolsOptions {
  readonly drives?: readonly string[];
  readonly includeUncallable: boolean;
  readonly includeAll: boolean;
}

/** 解析 `/tools [--drives C,D] [--include-uncallable | --all]`；null 表示用法错误。 */
export function parseToolsOptions(command: string): ToolsOptions | null {
  const tokens = command.trim().split(/\s+/u);

  if (tokens[0] !== "/tools") {
    return null;
  }

  const drives: string[] = [];
  let includeUncallable = false;
  let includeAll = false;

  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index];

    if (token === "--all") {
      includeAll = true;
      includeUncallable = true;
      continue;
    }

    if (token === "--include-uncallable") {
      includeUncallable = true;
      continue;
    }

    if (token === "--drives") {
      const before = drives.length;
      let cursor = index + 1;

      while (cursor < tokens.length) {
        const next = tokens[cursor];

        if (next === undefined || next.startsWith("--")) {
          break;
        }

        drives.push(
          ...next
            .split(",")
            .map((part) => part.trim())
            .filter((part) => part !== ""),
        );
        cursor += 1;
      }

      if (drives.length === before) {
        return null;
      }

      index = cursor - 1;
      continue;
    }

    return null;
  }

  return {
    includeUncallable,
    includeAll,
    ...(drives.length === 0 ? {} : { drives }),
  };
}

/** 格式化单个软件条目。 */
function formatSoftwareItem(
  item: SoftwareScanItem,
  mode: "available" | "failed" | "gui" | "missing" | "program",
): string {
  if (mode === "program") {
    return [
      `  未收录 ${item.name}${item.version ? ` ${item.version}` : ""}（${item.path ?? "路径未知"}）`,
      ...(item.publisher === undefined ? [] : [`    发布者：${item.publisher}`]),
      "    软件功能：未收录",
      "    可执行任务：未收录",
      "    调用方式：未收录",
      item.alternatives.length > 0
        ? `    替代方案：${item.alternatives.map((text) => `\n      - ${text}`).join("")}`
        : "",
    ]
      .filter((line) => line !== "")
      .join("\n");
  }

  if (mode === "missing") {
    const lines = [
      `  未安装 ${item.name}${item.command === undefined ? "" : `（${item.command}）`}`,
    ];

    if (item.capabilities.length > 0) {
      lines.push(`    软件功能：${item.capabilities.join("；")}`);
    }

    if (item.tasks.length > 0) {
      lines.push(`    可执行任务：${item.tasks.join("；")}`);
    }

    if (item.alternatives.length > 0) {
      lines.push(
        `    替代方案：${item.alternatives.map((text) => `\n      - ${text}`).join("")}`,
      );
    }

    return lines.join("\n");
  }

  const label =
    mode === "gui"
      ? "仅 GUI"
      : item.kind === "app"
        ? `${item.callableVia ?? "仅 GUI"}`
        : mode === "failed"
          ? "已安装"
          : "可用";
  const lines = [
    `  ${label} ${item.name}${item.version ? ` ${item.version}` : ""}（${item.path ?? item.command ?? ""}）`,
  ];

  if (item.capabilities.length > 0) {
    lines.push(`    软件功能：${item.capabilities.join("；")}`);
  }

  if (item.tasks.length > 0) {
    lines.push(`    可执行任务：${item.tasks.join("；")}`);
  }

  if (item.methods.length > 0) {
    lines.push(
      `    ${mode === "gui" ? "启动/自动化方式" : "调用方式"}：${item.methods.join("；")}`,
    );
  }

  const connection = formatSoftwareConnection(item);

  if (connection) {
    lines.push(connection);
  }

  if (mode !== "available" && item.alternatives.length > 0) {
    lines.push(
      `    替代方案：${item.alternatives.map((text) => `\n      - ${text}`).join("")}`,
    );
  }

  return lines.join("\n");
}

/** 取软件连接状态；旧数据没有 connection 时按 available 推断。 */
function softwareConnectionStatus(item: SoftwareScanItem): "ok" | "failed" | "skipped" {
  return item.connection?.status ?? (item.available ? "ok" : "skipped");
}

/** 格式化软件连接状态、报错与可能原因。 */
function formatSoftwareConnection(item: SoftwareScanItem): string {
  const connection = item.connection;

  if (connection === undefined) {
    return "";
  }

  if (connection.status === "ok") {
    return "    连接：正常";
  }

  if (connection.status === "skipped") {
    return connection.reason === undefined
      ? ""
      : `    连接：跳过（${connection.reason}）`;
  }

  const error = connection.error === undefined ? "" : `：${connection.error}`;
  const hints =
    connection.hints !== undefined && connection.hints.length > 0
      ? `\n    可能原因：${connection.hints.map((hint) => `\n      - ${hint}`).join("")}`
      : "";

  return `    连接失败${error}${hints}`;
}

/** 把任务分析结果排成终端文本。 */
export function formatTaskAnalysis(analysis: TaskAnalysis): string {
  const complexityLabel =
    analysis.complexity === "low" ? "低" : analysis.complexity === "high" ? "高" : "中";
  const lines = [
    `任务分析：${analysis.taskType.name} / ${complexityLabel}复杂度`,
    `摘要：${analysis.summary}`,
    `建议岗位：${analysis.suggestedRole}`,
  ];

  if (analysis.skills.length > 0) {
    lines.push(`关键技能：${analysis.skills.join("、")}`);
  }

  if (analysis.keywords.length > 0) {
    lines.push(`命中关键词：${analysis.keywords.join("、")}`);
  }

  if (analysis.risks.length > 0) {
    lines.push("风险提示：", ...analysis.risks.map((risk) => `  - ${risk}`));
  }

  if (analysis.acceptanceCriteria.length > 0) {
    lines.push(
      "验收建议：",
      ...analysis.acceptanceCriteria.map((item) => `  - ${item}`),
    );
  }

  return lines.join("\n");
}

/**
 * 消费 Runtime 流式事件并把文本增量写到给定出口。
 *
 * assistant 消息和运行日志由 Runtime 在 completed 事件前完成持久化，
 * 调用方只负责展示增量，并在完成后继续展示命令执行结果。
 */
export async function consumeRuntimeStream(
  stream: AsyncIterable<RuntimeStreamEvent>,
  write: (text: string) => void = () => undefined,
): Promise<RuntimeRunResult> {
  let result: RuntimeRunResult | undefined;
  let wroteText = false;

  try {
    for await (const event of stream) {
      if (event.type === "text.delta") {
        write(event.text);
        wroteText = true;
        continue;
      }

      if (event.type === "completed") {
        result = event.result;
      }
    }
  } catch (error) {
    // 流式响应中途失败时先换行，避免错误提示和已输出文本粘在同一行。
    if (wroteText) {
      write("\n");
    }
    throw error;
  }

  if (!result) {
    throw new Error("模型流式响应缺少完成事件");
  }

  if (wroteText) {
    write("\n");
  }

  return result;
}

/** 将未知异常转换为稳定的错误文本。 */
export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 格式宿主机动作结果：成功时给出程序、路径、PID 与进程状态。 */
export function formatHostActionResult(result: HostActionResult): string {
  if (!result.ok) {
    const code = result.error?.code ?? "UNKNOWN";
    const message = result.error?.message ?? "未知错误";
    return `执行失败（${code}）：${message}\n`;
  }

  const parts = [
    result.program ?? result.target,
    ...(result.path === undefined ? [] : [`路径：${result.path}`]),
    ...(result.pid === undefined ? [] : [`PID：${result.pid}`]),
    ...(result.pidAlive === undefined
      ? []
      : [result.pidAlive ? "进程存活" : "进程已退出"]),
  ];

  return `已完成：${parts.join("，")}\n`;
}

/** 格式一条派活记录。 */
export function formatDispatchRecord(record: DispatchRecord): string {
  const lines = [
    `工单：${record.id}`,
    `状态：${DISPATCH_STATUS_LABEL[record.status]}`,
    `内容：${record.text}`,
    `创建：${record.createdAt}`,
    `更新：${record.updatedAt}`,
  ];

  if (record.agentId !== undefined) {
    lines.push(`执行者：${record.agentId}`);
  }

  if (record.fallbackReason !== undefined) {
    lines.push(`换人：${record.fallbackReason}`);
  }

  if (record.cwd !== undefined) {
    lines.push(`工作目录：${record.cwd}`);
  }

  if (record.exitCode !== undefined && record.exitCode !== null) {
    lines.push(`退出码：${record.exitCode}`);
  }

  if (record.message !== undefined) {
    lines.push(`说明：${record.message}`);
  }

  if (record.error !== undefined) {
    lines.push(`错误：${record.error.code}`);
    lines.push(`下一步：${record.error.actions.length} 个可用动作（在值班台工单里可直接执行）`);
    record.error.actions.forEach((action, index) => {
      lines.push(`  ${index + 1}. ${action.kind}${actionKindText(action)}`);
    });
  }

  if (record.durationMs !== undefined) {
    lines.push(`耗时：${Math.round(record.durationMs / 1000)} 秒`);
  }

  if (record.retryOf !== undefined) {
    lines.push(`重试自：${record.retryOf}`);
  }

  if (record.artifacts !== undefined && record.artifacts.length > 0) {
    lines.push("产物：", ...record.artifacts.map((item) => `  - ${item.path}`));
  }

  if (record.conclusion !== undefined) {
    lines.push(`结论：${record.conclusion}`);
  }

  return `${lines.join("\n")}\n`;
}

/** 动作的简短补充说明。 */
function actionKindText(action: ErrorAction): string {
  switch (action.kind) {
    case "open-view":
      return `：${action.view}${action.agentId === undefined ? "" : ` / ${action.agentId}`}`;
    case "copy-command":
      return `：${action.command}`;
    case "open-url":
      return `：${action.url}`;
    case "retry-dispatch":
      return `：${action.dispatchId}`;
    case "cancel-dispatch":
      return `：${action.dispatchId}`;
  }
}

/** 派活状态展示文本。 */
const DISPATCH_STATUS_LABEL: Record<DispatchRecord["status"], string> = {
  submitted: "已提交",
  planned: "已规划",
  dispatched: "已派活",
  running: "运行中",
  "cancellation-requested": "取消中",
  "needs-approval": "待审批",
  completed: "已完成",
  failed: "失败",
  "timed-out": "超时",
  cancelled: "已取消",
};
