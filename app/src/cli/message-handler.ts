import { RuntimeCancellationError } from "../application/runtime-service.js";
import { redactSensitiveText } from "../adapters/desktop/desktop-result.js";
import {
  formatActionableError,
  toActionableError,
} from "../application/error-catalog.js";
import type { ActionableError } from "../domain/actionable-error.js";
import {
  approvalInputFromPrompt,
  normalizeApprovalPrompt,
  type ApprovalPrompt,
} from "../domain/approval.js";
import { formatBlockedActionNotice } from "../domain/risk-policy.js";
import { ExecutionPausedError } from "../domain/execution-control.js";
import type { ActionPreview } from "../domain/action-preview.js";
import type { ApprovalService } from "../application/approval-service.js";
import { formatCapabilityTable } from "../message/capability-routing.js";
import type { ChannelMessageContext } from "../application/channel-router.js";
import type { MessageOrigin } from "../domain/message.js";
import { isCompanionSession } from "../domain/session.js";
import type { DispatchPlan } from "../message/dispatch-planner.js";
import type { DispatchRunOutcome } from "../application/dispatch-service.js";
import type { DispatchRecord } from "../ports/dispatch-record-store.js";
import {
  detectExplicitTaskIntent,
  type MessageIntent,
} from "../message/message-intent.js";
import type { RuntimeComponents } from "../runtime/create-runtime.js";
import {
  consumeRuntimeStream,
  formatAgentScan,
  formatDispatchRecord,
  formatHostActionResult,
  formatSoftwareScan,
  formatTaskAnalysis,
  getErrorMessage,
  parseToolsOptions,
} from "./format.js";
import { CLI_HELP } from "./options.js";

/**
 * 共享消息处理需要的最小 Runtime 能力。
 *
 * CLI 与 QQ 都通过这里处理输入；只声明用到的组件，便于测试注入假实现。
 */
export type MessageHandlerRuntime = Pick<
  RuntimeComponents,
  | "runtimeService"
  | "sessionService"
  | "memoryService"
  | "memoryWriter"
  | "memoryCapture"
  | "personaService"
  | "proactiveService"
  | "activityContext"
  | "facade"
  | "taskAnalyzer"
  | "messageIntentClassifier"
  | "agentScanner"
  | "agentRoleStore"
  | "softwareScanner"
  | "dispatchService"
  | "desktopTaskService"
  | "executionControlService"
>;

/** 处理一条输入所需的信息。 */
export interface HandleMessageOptions {
  /** 用户输入原文。 */
  readonly line: string;
  /** Runtime 组件。 */
  readonly runtime: MessageHandlerRuntime;
  /** 当前会话；undefined 表示还没有会话。 */
  readonly sessionId: string | undefined;
  /** 消息来源入口；只写入消息元数据，不改变人格与上下文。 */
  readonly origin?: MessageOrigin;
  /** 输出出口：CLI 写终端，QQ 写缓冲。 */
  readonly write: (text: string) => void;
  /**
   * 桌面写操作审批回调。
   *
   * 审批与通道无关：CLI 在终端询问，QQ 等渠道用下一条消息确认。
   * 未提供时只执行只读操作（例如单元测试或不带交互的调用方）。
   */
  readonly approveDesktopWrite?: (
    prompt: ApprovalPrompt | string,
  ) => Promise<boolean>;
  /**
   * 本轮产生了派活时回调，用于值班台把派活记录带回对话流。
   *
   * 普通聊天、桌面任务（不进入派活链路）不会触发。
   */
  readonly onDispatch?: (outcome: DispatchRunOutcome) => void;
  /**
   * 本轮出现可操作错误时回调；值班台据此渲染错误卡片。
   *
   * CLI / QQ 仍使用同一份文本输出，不依赖这个回调。
   */
  readonly onError?: (error: ActionableError) => void;
}

/** 只保留在 CLI 执行的控制类命令；QQ 里给出提示而不是交给模型。 */
const CLI_ONLY_COMMANDS = ["/qq", "/web", "/exit", "/quit", "/proactive"] as const;

/**
 * 处理一条用户输入，返回下一条输入使用的会话 ID。
 *
 * 这是 CLI 与 QQ 共用的唯一入口：普通聊天、桌面操作、/task、/tools、/analyze、
 * /memory 等命令行为完全一致；错误在这里转换为可读文本，不向调用方抛。
 */
export async function handleMessage(
  options: HandleMessageOptions,
): Promise<string | undefined> {
  try {
    return await dispatchMessage(options);
  } catch (error) {
    if (error instanceof RuntimeCancellationError) {
      options.write("已取消本次生成。\n");
      return options.sessionId;
    }

    if (error instanceof ExecutionPausedError) {
      options.write(`${error.message}\n用 /resume 恢复接受任务。\n`);
      return options.sessionId;
    }

    const actionable = toActionableError(error);
    options.onError?.(actionable);

    if (options.origin === "cli" || options.origin === undefined) {
      options.write(formatActionableError(actionable));
    } else {
      options.write(`错误：${getErrorMessage(error)}\n`);
    }

    return options.sessionId;
  }
}

/** 按命令分发；未识别的输入按普通聊天交给 Runtime。 */
async function dispatchMessage(
  options: HandleMessageOptions,
): Promise<string | undefined> {
  const { runtime, write } = options;
  const line = options.line.trim();
  const sessionId = options.sessionId;

  if (line === "/help") {
    write(CLI_HELP);
    return sessionId;
  }

  if (line === "/stop" || line === "/estop") {
    const result = await runtime.executionControlService.pause("用户急停");
    write(
      `已急停：停掉 ${result.stopped} 个运行中或排队中的工单，暂不再接新任务。\n` +
        `用 /resume 显式恢复。\n`,
    );
    return sessionId;
  }

  if (line === "/resume") {
    const status = await runtime.executionControlService.resume();

    if (status.paused) {
      write("恢复失败：仍处于急停状态。\n");
    } else {
      write("已恢复：可以继续接受新任务。\n");
    }

    return sessionId;
  }

  if (line === "/control") {
    const status = runtime.executionControlService.status();

    if (status.paused) {
      write(
        `当前已急停：暂停接受新任务${
          status.pausedAt === undefined ? "" : `（自 ${status.pausedAt}）`
        }${status.reason === undefined ? "" : `\n原因：${status.reason}`}\n` +
          `用 /resume 恢复。\n`,
      );
    } else {
      write("当前运行正常：接受新任务。\n");
    }

    return sessionId;
  }

  if (line === "/session") {
    if (!sessionId) {
      write("当前没有会话。\n");
      return sessionId;
    }

    const session = await runtime.sessionService.get(sessionId);
    write(`${JSON.stringify(session, null, 2)}\n`);
    return sessionId;
  }

  if (line === "/sessions") {
    const sessions = await runtime.sessionService.list();
    const activeId = await runtime.sessionService.activeSessionId();

    if (sessions.length === 0) {
      write("还没有会话。发一句话开始，或输入 /new 新建一个。\n");
      return sessionId;
    }

    for (const session of sessions) {
      write(
        `${session.id}\t${session.status}\t${session.title ?? "未命名"}\t${session.messages.length} 条消息${session.id === activeId ? "\t(当前)" : ""}\n`,
      );
    }

    return sessionId;
  }

  if (line === "/new") {
    const session = await runtime.sessionService.createAndActivate();
    write(`已创建会话：${session.id}（已切换为全局活动会话）\n`);
    return session.id;
  }

  if (line === "/close") {
    if (!sessionId) {
      write("当前没有会话。\n");
      return sessionId;
    }

    // 会话结束前完整回顾一次，把仍然有效的结论写进长期记忆；
    // 写入失败不阻断关闭流程。
    const closing = await runtime.sessionService.get(sessionId).catch(() => null);
    const companion = await runtime.sessionService.closeAndFallback(sessionId);

    if (closing !== null) {
      await runtime.memoryCapture?.captureSessionClose(closing);
    }

    write(`已关闭会话：${sessionId}\n`);
    write(`已切换为全局活动会话：${companion.title ?? companion.id}\n`);

    // 关闭普通会话后回到长期聊天会话，保证 QQ 等通道仍然可用。
    return companion.id;
  }

  if (line === "/switch" || line.startsWith("/switch ")) {
    const targetId = line.slice("/switch".length).trim();

    if (!targetId) {
      write("用法：/switch <会话 ID>\n");
      return sessionId;
    }

    const session = await runtime.sessionService.activate(targetId);
    write(`已切换全局活动会话：${session.title ?? session.id}（${session.id}）\n`);
    return session.id;
  }

  if (line === "/memory" || line.startsWith("/memory ")) {
    await handleMemoryCommand(line, runtime, write);
    return sessionId;
  }

  if (line === "/persona" || line.startsWith("/persona ")) {
    await handlePersonaCommand(line, runtime, write);
    return sessionId;
  }

  if (line === "/activity" || line.startsWith("/activity ")) {
    await handleActivityCommand(line, runtime, write);
    return sessionId;
  }

  if (line === "/proactive" || line.startsWith("/proactive ")) {
    if (options.origin !== "cli" && options.origin !== undefined) {
      write("主动关心设置请在 Kotana CLI 或值班台设置里调整。\n");
      return sessionId;
    }

    await handleProactiveCommand(line, runtime, write);
    return sessionId;
  }

  if (line === "/analyze" || line.startsWith("/analyze ")) {
    const text = line.slice("/analyze".length).trim();

    if (!text) {
      write("用法：/analyze <任务文本>\n");
      return sessionId;
    }

    const analysis = await runtime.taskAnalyzer.analyze(text);
    write(`${formatTaskAnalysis(analysis)}\n`);
    return sessionId;
  }

  if (line === "/tools" || line.startsWith("/tools ")) {
    const toolsOptions = parseToolsOptions(line);

    if (toolsOptions === null) {
      write("用法：/tools [--drives C,D] [--include-uncallable | --all]\n");
      return sessionId;
    }

    const result = await runtime.softwareScanner.scan(toolsOptions);
    write(`${formatSoftwareScan(result)}\n`);

    if (!toolsOptions.includeUncallable) {
      write(
        "默认只显示可调用软件；使用 /tools --include-uncallable 查看目录内的不可调用软件，或 /tools --all 查看全部已安装软件。\n",
      );
    } else if (!toolsOptions.includeAll) {
      write("使用 /tools --all 可查看注册表里未收录的其他已安装软件。\n");
    }

    return sessionId;
  }

  if (line === "/agents" || line.startsWith("/agents ")) {
    return handleAgentsCommand(line, runtime, sessionId, write);
  }

  if (line === "/task" || line.startsWith("/task ")) {
    const text = line.slice("/task".length).trim();

    if (!text) {
      throw new Error(
        "用法：/task <要做的事>\n      /task status [id]\n      /task cancel <id>\n      /task --background <要做的事>",
      );
    }

    if (text === "status" || text.startsWith("status ")) {
      await showDispatchStatus(runtime, text.slice("status".length).trim(), write);
      return sessionId;
    }

    if (text === "cancel" || text.startsWith("cancel ")) {
      await cancelDispatch(runtime, text.slice("cancel".length).trim(), write);
      return sessionId;
    }

    if (text.startsWith("--background ")) {
      await startBackgroundDispatch(
        runtime,
        text.slice("--background".length).trim(),
        write,
        options.origin,
      );
      return sessionId;
    }

    if (text === "bg" || text.startsWith("bg ")) {
      await startBackgroundDispatch(
        runtime,
        text.slice("bg".length).trim(),
        write,
        options.origin,
      );
      return sessionId;
    }

    return runDispatch(
      runtime,
      text,
      sessionId,
      write,
      options.approveDesktopWrite,
      options.onDispatch,
      options.onError,
      options.origin,
    );
  }

  if (isCliOnlyCommand(line)) {
    write(cliOnlyHint(line));
    return sessionId;
  }

  // 风险阻断先于意图分类：词表与模型两层判定，纯闲聊和疑问不调用模型。
  // 判定与审计都在领域/应用层完成，这里只负责输出统一文案。
  const preAssessment = await runtime.dispatchService.assessRisk?.(
    line,
    options.origin,
  );

  if (preAssessment !== undefined && preAssessment.decision !== null) {
    write(`${formatBlockedActionNotice(preAssessment.decision)}\n`);
    return sessionId;
  }

  // 模型已经参与判定时，后续派活/桌面任务不再重复调用。
  const riskAlreadyAssessed = preAssessment?.modelAttempted === true;

  // 普通输入先交给模型判断用途：任务直接走派活，聊天继续由 Runtime 回复。
  const intent = await classifyMessage(runtime, line, options.origin, sessionId);

  if (intent.memory.trim() || intent.keywords.length > 0) {
    await rememberIntent(runtime, intent, sessionId, write, options.origin);
  }

  if (intent.kind === "desktop") {
    if (runtime.executionControlService?.isPaused() === true) {
      write("已急停：暂停接受新任务，请先 /resume。\n");
      return sessionId;
    }

    const taskText = intent.task.trim() || line;
    write("已识别为桌面任务，正在观察桌面。\n");
    return runDesktopTask(
      runtime,
      taskText,
      options,
      write,
      sessionId,
      riskAlreadyAssessed,
    );
  }

  if (intent.kind === "task") {
    const taskText = intent.task.trim() || line;
    write("已识别为任务，开始派活。\n");
    return runDispatch(
      runtime,
      taskText,
      sessionId,
      write,
      options.approveDesktopWrite,
      options.onDispatch,
      options.onError,
      options.origin,
      riskAlreadyAssessed,
    );
  }

  const result = await consumeRuntimeStream(
    runtime.runtimeService.runStream({
      ...(sessionId ? { sessionId } : {}),
      content: line,
      ...(options.origin ? { origin: options.origin } : {}),
    }),
    write,
  );

  for (const commandResult of result.commandResults) {
    write(
      `已执行 ${commandResult.kind}：${commandResult.status}${
        commandResult.error ? `，原因：${commandResult.error.message}` : ""
      }\n`,
    );
  }

  return result.session.id;
}

/**
 * 执行模型判定为桌面操作的输入。
 *
 * 写操作审批由调用方提供：CLI 在终端确认，QQ 通过下一条消息确认；
 * 两者能力一致，只是确认方式不同。
 */
async function runDesktopTask(
  runtime: MessageHandlerRuntime,
  text: string,
  options: HandleMessageOptions,
  write: (text: string) => void,
  sessionId: string | undefined,
  riskAlreadyAssessed = false,
): Promise<string | undefined> {
  const approve = options.approveDesktopWrite;
  const outcome = await runtime.desktopTaskService.run({
    text,
    allowWrites: approve !== undefined,
    ...(options.origin === undefined ? {} : { channel: options.origin }),
    ...(riskAlreadyAssessed ? { riskAlreadyAssessed: true } : {}),
    ...(approve === undefined
      ? {}
      : {
          approve: async (input) =>
            approve(desktopApprovalPrompt(input, text)),
        }),
    notify: write,
  });

  // 阻断不展示成桌面失败，也不触发错误卡片。
  if (outcome.status === "blocked") {
    write(`${outcome.text}\n`);
    return sessionId;
  }

  write(`${outcome.text}\n`);

  if (outcome.status !== "done") {
    write(`桌面任务状态：${outcome.status}\n`);

    if (outcome.status === "failed") {
      options.onError?.(
        toActionableError(new Error(outcome.error ?? outcome.text)),
      );
    }
  }

  return sessionId;
}

/**
 * 判断一条输入是聊天、派活还是桌面操作。
 *
 * 分类本身失败时按聊天处理：任务派发必须有明确判断，不能因为分类异常
 * 就擅自把用户的话交给下属执行；聊天路径仍会把模型错误如实报出来。
 */
async function classifyMessage(
  runtime: MessageHandlerRuntime,
  line: string,
  origin: MessageOrigin | undefined,
  sessionId: string | undefined,
): Promise<MessageIntent> {
  // 明确的祈使句（包括能力示例的普通话术）直接判为任务，不依赖模型；
  // 疑问、闲聊与含糊输入仍交给模型分类。
  const explicit = detectExplicitTaskIntent(line);

  if (explicit !== null) {
    return explicit;
  }

  try {
    return await runtime.messageIntentClassifier.classify(line, {
      channel: origin ?? "system",
      ...(sessionId === undefined ? {} : { sessionId }),
    });
  } catch {
    return {
      kind: "chat",
      task: "",
      keywords: [],
      memory: "",
      memoryType: "note",
    };
  }
}

/** 把模型提取的关键词和记忆写成一条长期记忆。 */
async function rememberIntent(
  runtime: MessageHandlerRuntime,
  intent: MessageIntent,
  sessionId: string | undefined,
  write: (text: string) => void,
  origin?: MessageOrigin,
): Promise<void> {
  const content =
    intent.memory.trim() ||
    (intent.keywords.length > 0 ? `用户提到：${intent.keywords.join("、")}` : "");

  if (!content) {
    return;
  }

  try {
    const session =
      sessionId === undefined
        ? null
        : ((await runtime.sessionService?.get(sessionId).catch(() => null)) ?? null);
    const sessionKind =
      session !== null && isCompanionSession(session) ? "companion" : "standard";

    if (runtime.memoryCapture !== undefined) {
      await runtime.memoryCapture.rememberExplicit({
        type: intent.memoryType,
        content,
        ...(intent.keywords.length > 0 ? { tags: intent.keywords } : {}),
        ...(origin === undefined ? {} : { source: origin }),
        sessionKind,
      });
    } else {
      // 兼容只注入 memoryService 的调用方与测试；生产组装总是有 memoryCapture。
      await runtime.memoryService.create({
        type: intent.memoryType,
        content,
        ...(intent.keywords.length > 0 ? { tags: intent.keywords } : {}),
        metadata: {
          source: "message-intent",
          ...(sessionId === undefined ? {} : { sessionId }),
        },
      });
    }
  } catch (error) {
    // 记忆写入失败不阻断本轮对话，但要让用户看到，避免以为已经记住。
    write(`自动记忆失败：${getErrorMessage(error)}（这轮对话不受影响）\n`);
  }
}

/** 允许手动修改的记忆分类。 */
const MEMORY_TYPES = new Set([
  "fact",
  "preference",
  "instruction",
  "event",
  "note",
]);

/** /memory：查看、搜索、编辑、归档、删除与导出。 */
async function handleMemoryCommand(
  line: string,
  runtime: MessageHandlerRuntime,
  write: (text: string) => void,
): Promise<void> {
  const rest = line.slice("/memory".length).trim();

  if (!rest || rest === "list" || rest === "list active") {
    const memories = (await runtime.memoryService.list({ status: "active" })).slice(
      -20,
    );

    if (memories.length === 0) {
      write("还没有生效中的记忆。聊几句，或输入 /memory add <内容> 手动添加一条。\n");
      return;
    }

    for (const memory of memories) {
      write(formatMemoryLine(memory));
    }

    write(
      `共 ${memories.length} 条。用法：/memory list [active|archived|all]、/memory search <关键词>、/memory show <id>、/memory edit <id> <内容>、/memory archive <id>、/memory delete <id>、/memory export\n`,
    );
    return;
  }

  if (rest === "list archived" || rest === "list all") {
    const status = rest === "list archived" ? "archived" : undefined;
    const memories = (
      await runtime.memoryService.list(status === undefined ? {} : { status })
    ).slice(-50);

    if (memories.length === 0) {
      write("没有符合条件的记忆。换个筛选再试：/memory list active|all。\n");
      return;
    }

    for (const memory of memories) {
      write(formatMemoryLine(memory));
    }
    return;
  }

  if (rest === "export") {
    write(`${await runtime.memoryService.exportAll()}\n`);
    return;
  }

  const [subcommand] = rest.split(/\s+/u);

  if (subcommand === "search") {
    const query = rest.slice("search".length).trim();

    if (!query) {
      throw new Error("用法：/memory search <关键词>");
    }

    await searchMemories(runtime, query, write);
    return;
  }

  if (subcommand === "show") {
    const id = rest.slice("show".length).trim();
    const memory = await runtime.memoryService.get(requireArg(id, "/memory show <id>"));

    if (memory === null) {
      write(`没有找到记忆：${id}\n`);
      return;
    }

    write(`${JSON.stringify(memory, null, 2)}\n`);
    return;
  }

  if (subcommand === "add") {
    const content = rest.slice("add".length).trim();

    if (!content) {
      throw new Error("用法：/memory add <内容>");
    }

    const result = await runtime.memoryWriter.remember({
      type: "note",
      content,
      source: "cli",
    });
    write(
      result.action === "skipped"
        ? `没有写入：${result.reason ?? "相同内容已存在"}（${result.memory.id}）\n`
        : `已写入记忆：${result.memory.id}\n`,
    );
    return;
  }

  if (subcommand === "edit") {
    const after = rest.slice("edit".length).trim();
    const separator = after.search(/\s/u);
    if (separator < 0) {
      throw new Error("用法：/memory edit <id> <新内容>");
    }

    const id = after.slice(0, separator).trim();
    const content = after.slice(separator).trim();
    const memory = await runtime.memoryService.update(id, { content });
    write(`已更新记忆：${memory.id}\n`);
    return;
  }

  if (subcommand === "type") {
    const [id, type] = rest.slice("type".length).trim().split(/\s+/u);

    if (!id || !type || !MEMORY_TYPES.has(type)) {
      throw new Error(
        "用法：/memory type <id> <fact|preference|instruction|event|note>",
      );
    }

    const memory = await runtime.memoryService.update(id, {
      type: type as "fact" | "preference" | "instruction" | "event" | "note",
    });
    write(`已更新记忆分类：${memory.id} → ${memory.type}\n`);
    return;
  }

  if (subcommand === "tags") {
    const [id, rawTags] = rest.slice("tags".length).trim().split(/\s+/u);

    if (!id || rawTags === undefined) {
      throw new Error("用法：/memory tags <id> <标签1,标签2>");
    }

    const tags = rawTags.split(",").map((tag) => tag.trim()).filter(Boolean);
    const memory = await runtime.memoryService.update(id, { tags });
    write(`已更新记忆标签：${memory.id}\n`);
    return;
  }

  if (subcommand === "archive") {
    const id = rest.slice("archive".length).trim();
    requireArg(id, "/memory archive <id>");
    const memory = await runtime.memoryService.archive(id);
    write(`已归档记忆：${memory.id}\n`);
    return;
  }

  if (subcommand === "delete") {
    const id = rest.slice("delete".length).trim();
    requireArg(id, "/memory delete <id>");
    const deleted = await runtime.memoryService.delete(id);
    write(deleted ? `已永久删除记忆：${id}\n` : `没有找到这条记忆：${id}（可能已经删除）\n`);
    return;
  }

  // 保持旧用法：/memory <关键词> 直接搜索。
  await searchMemories(runtime, rest, write);
}

/** 搜索并输出记忆。 */
async function searchMemories(
  runtime: MessageHandlerRuntime,
  query: string,
  write: (text: string) => void,
): Promise<void> {
  const memories = await runtime.memoryService.search(query, {
    status: "active",
    limit: 10,
  });

  if (memories.length === 0) {
    write("没有匹配的生效记忆。换个关键词，或先用 /memory add 记一条。\n");
    return;
  }

  for (const memory of memories) {
    write(formatMemoryLine(memory));
  }
}

/** 一行记忆摘要。 */
function formatMemoryLine(memory: {
  readonly id: string;
  readonly type: string;
  readonly status: string;
  readonly content: string;
}): string {
  return `${memory.id}\t${memory.type}\t${memory.status}\t${memory.content}\n`;
}

/** 读取必需参数。 */
function requireArg(value: string, usage: string): string {
  if (!value) {
    throw new Error(`用法：${usage}`);
  }

  return value;
}

/** /persona：查看与修改可持久化的人格。 */
async function handlePersonaCommand(
  line: string,
  runtime: MessageHandlerRuntime,
  write: (text: string) => void,
): Promise<void> {
  const rest = line.slice("/persona".length).trim();

  if (!rest) {
    const persona = await runtime.personaService.get();
    write(
      [
        `人格：${persona.name}`,
        `介绍：${persona.summary}`,
        "人设：",
        persona.description,
        `更新时间：${persona.updatedAt}`,
        "",
        "用法：/persona name <名称>、/persona summary <一句话>、/persona description <正文>、/persona reset",
      ].join("\n") + "\n",
    );
    return;
  }

  if (rest === "reset") {
    const persona = await runtime.personaService.reset();
    write(`已恢复默认人格：${persona.name}\n`);
    return;
  }

  const separator = rest.search(/\s/u);

  if (separator < 0) {
    throw new Error(
      "用法：/persona name <名称>、/persona summary <一句话>、/persona description <正文>、/persona reset",
    );
  }

  const field = rest.slice(0, separator);
  const value = rest.slice(separator).trim();
  const input =
    field === "name"
      ? { name: value }
      : field === "summary"
        ? { summary: value }
        : field === "description"
          ? { description: value }
          : null;

  if (input === null) {
    throw new Error("只支持 name、summary、description 与 reset");
  }

  const persona = await runtime.personaService.update(input);
  write(`已保存人格字段 ${field}；人格「${persona.name}」下一轮对话生效。\n`);
}

/** /activity：查看采集摘要并写入记忆。 */
async function handleActivityCommand(
  line: string,
  runtime: MessageHandlerRuntime,
  write: (text: string) => void,
): Promise<void> {
  const rest = line.slice("/activity".length).trim();

  if (rest === "remember") {
    await runtime.activityContext.syncDailyMemory();
    write("已尝试把今天的活动写入长期记忆（没有采集数据时不会写入）。\n");
    return;
  }

  const digest = await runtime.activityContext.getDigest();

  if (!digest) {
    write("暂时拿不到采集数据：请先在采集页启动行为采集，并确认分析服务已经就绪。\n");
    return;
  }

  write(`今日活动：${digest}\n`);
  write("用 /activity remember 可以把这段写入长期记忆。\n");
}

/** /proactive：主动关心的开关、间隔与立即触发。 */
async function handleProactiveCommand(
  line: string,
  runtime: MessageHandlerRuntime,
  write: (text: string) => void,
): Promise<void> {
  const rest = line.slice("/proactive".length).trim();

  if (!rest || rest === "status") {
    const status = await runtime.proactiveService.status();
    write(
      [
        `主动关心：${status.settings.enabled ? "已开启" : "已关闭"}`,
        `间隔：${status.settings.intervalMinutes} 分钟`,
        `定时器：${status.running ? "运行中" : "未运行"}`,
        status.settings.lastTriggeredAt
          ? `上次触发：${status.settings.lastTriggeredAt}`
          : "上次触发：无",
        "用法：/proactive on、/proactive off、/proactive interval <分钟>、/proactive now",
      ].join("\n") + "\n",
    );
    return;
  }

  if (rest === "on" || rest === "off") {
    const status = await runtime.proactiveService.configure({
      enabled: rest === "on",
    });
    write(
      status.settings.enabled
        ? `已开启主动关心，每 ${status.settings.intervalMinutes} 分钟一次。\n`
        : "已关闭主动关心。\n",
    );
    return;
  }

  if (rest.startsWith("interval ")) {
    const minutes = Number(rest.slice("interval".length).trim());

    if (!Number.isFinite(minutes)) {
      throw new Error("用法：/proactive interval <分钟>");
    }

    const status = await runtime.proactiveService.configure({
      intervalMinutes: minutes,
    });
    write(`主动关心间隔已设为 ${status.settings.intervalMinutes} 分钟。\n`);
    return;
  }

  if (rest === "now") {
    const text = await runtime.proactiveService.triggerNow();
    write(`已主动发起：${text}\n`);
    return;
  }

  throw new Error(
    "用法：/proactive [status|on|off|interval <分钟>|now]",
  );
}

/** 执行一条派活，并输出规划结果；/task 与自动分流共用。 */
async function runDispatch(
  runtime: MessageHandlerRuntime,
  text: string,
  sessionId: string | undefined,
  write: (text: string) => void,
  approveDesktopWrite?: (prompt: ApprovalPrompt | string) => Promise<boolean>,
  onDispatch?: (outcome: DispatchRunOutcome) => void,
  onError?: (error: ActionableError) => void,
  origin?: MessageOrigin,
  riskAlreadyAssessed = false,
): Promise<string | undefined> {
  const outcome = await runtime.dispatchService.run(text, {
    notify: write,
    ...(origin === undefined ? {} : { channel: origin }),
    ...(riskAlreadyAssessed ? { riskAlreadyAssessed: true } : {}),
    onAgentSelected: (preparation) => {
      if (preparation.kind === "desktop") {
        write(
          `由 Kotana 自己执行（${preparation.capabilityLabel}），正在通过内置桌面工具 agent-desktop 操作……\n`,
        );
        return;
      }

      const roleLabel =
        preparation.agentRole === undefined ? "" : `（岗位：${preparation.agentRole}）`;
      write(
        `已选择 ${preparation.agentName}（${preparation.capabilityLabel}${roleLabel}），正在派活……\n`,
      );

      if (preparation.fallbackReason !== undefined) {
        write(`改用备用执行者：${preparation.fallbackReason}\n`);
      }
    },
    onEvent: (event) => {
      if (event.kind === "tool_call") {
        const tool = event.raw["tool"];
        write(`正在执行：${typeof tool === "string" ? tool : "工具调用"}\n`);
      }
    },
    ...(approveDesktopWrite === undefined
      ? {}
      : {
          approveDesktopWrite: (input) =>
            approveDesktopWrite(desktopApprovalPrompt(input, text)),
        }),
  });

  // 被阻断不是任务：不回调派活记录、不写失败记忆，只输出统一文案。
  if (outcome.blocked !== undefined) {
    write(`${formatBlockedActionNotice(outcome.blocked)}\n`);
    return sessionId;
  }

  onDispatch?.(outcome);

  // 派活结果也是长期记忆来源；重复回调由 dispatch:<id> 主题键去重。
  await runtime.memoryCapture?.captureDispatch({
    id: outcome.id,
    text,
    status: outcome.status,
    ...(outcome.report?.speech ? { speech: outcome.report.speech } : {}),
    ...(outcome.report?.conclusion
      ? { reportText: outcome.report.conclusion }
      : {}),
    ...(origin === undefined ? {} : { origin }),
  });

  if (outcome.actionableError !== undefined) {
    onError?.(outcome.actionableError);
  }

  if (outcome.desktop !== undefined) {
    write(`${outcome.desktop.text}\n`);

    if (outcome.desktop.status !== "done") {
      write(`桌面任务状态：${outcome.desktop.status}\n`);
    }

    write(`工单：${outcome.id}\n`);

    if (outcome.actionableError !== undefined) {
      write(formatActionableError(outcome.actionableError));
    }

    return sessionId;
  }

  if (outcome.plan.kind !== "agent-job") {
    if (outcome.host !== undefined) {
      write(formatHostActionResult(outcome.host));
    } else {
      write(
        `这件事没有做成：${outcome.error ?? "原因不明"}。可以换一种说法再试，或用 /help 看看能做什么。\n`,
      );
    }

    write(`工单：${outcome.id}\n`);

    if (outcome.actionableError !== undefined) {
      write(formatActionableError(outcome.actionableError));
    }

    return sessionId;
  }

  writeDispatcherOutcome(outcome, write);

  if (outcome.actionableError !== undefined) {
    write(formatActionableError(outcome.actionableError));
  }

  return sessionId;
}

/** /task status：无 id 时列出最近记录，有 id 时显示单条。 */
async function showDispatchStatus(
  runtime: MessageHandlerRuntime,
  id: string,
  write: (text: string) => void,
): Promise<void> {
  if (id === "") {
    const records = await runtime.dispatchService.list(10);

    if (records.length === 0) {
      write("还没有工单。用 /task <要做的事> 派第一单。\n");
      return;
    }

    for (const record of records) {
      write(`${record.id}\t${record.status}\t${record.text}\n`);
    }

    return;
  }

  const record = await runtime.dispatchService.status(id);

  if (record === null) {
    write(`没有找到这条工单：${id}\n`);
    return;
  }

  write(formatDispatchRecord(record));
}

/** /task cancel：取消正在运行或尚未结束的派活。 */
async function cancelDispatch(
  runtime: MessageHandlerRuntime,
  id: string,
  write: (text: string) => void,
): Promise<void> {
  if (id === "") {
    write("用法：/task cancel <id>\n");
    return;
  }

  const result = await runtime.dispatchService.cancel(id);
  write(
    result.canceled
      ? `已取消派活：${id}\n`
      : `未取消：${result.reason ?? "未知原因"}\n`,
  );
}

/** /task --background：立即返回，结果写入派活记录。 */
async function startBackgroundDispatch(
  runtime: MessageHandlerRuntime,
  text: string,
  write: (text: string) => void,
  origin?: MessageOrigin,
): Promise<void> {
  if (text === "") {
    write("用法：/task --background <任务>\n");
    return;
  }

  const assessment = await runtime.dispatchService.assessRisk?.(text, origin);

  if (assessment !== undefined && assessment.decision !== null) {
    write(`${formatBlockedActionNotice(assessment.decision)}\n`);
    return;
  }

  const handle = await runtime.dispatchService.start(text, {
    ...(origin === undefined ? {} : { channel: origin }),
    ...(assessment?.modelAttempted === true
      ? { riskAlreadyAssessed: true }
      : {}),
  });

  if (handle.plan.kind === "blocked") {
    write(`${formatBlockedActionNotice(handle.plan.decision)}\n`);
    return;
  }

  write(
    `已开始后台派活 ${handle.id}（${planLabel(handle.plan)}）。用 /task status ${handle.id} 查看进度。\n`,
  );
}

/** 规划结果展示文本。 */
function planLabel(plan: DispatchPlan): string {
  if (plan.kind === "blocked") {
    return `已阻断：${plan.decision.title}`;
  }

  if (plan.kind === "direct-action") {
    return `直接执行 ${plan.action.action} ${plan.target}`;
  }

  if (plan.kind === "desktop-task") {
    return `Kotana 自己执行（${plan.capability === "im.send" ? "发送消息" : "桌面操作"}）`;
  }

  return plan.kind === "app-launch"
    ? `启动软件 ${plan.target}`
    : "执行者工单";
}

/** 输出 agent 工单的最终结论。 */
function writeDispatcherOutcome(
  outcome: DispatchRunOutcome,
  write: (text: string) => void,
): void {
  if (outcome.report !== undefined) {
    write(
      `验收结论：${outcome.report.outcome}（${Math.round(outcome.report.durationMs / 1000)} 秒）\n`,
    );
    write(`${outcome.report.speech}\n`);

    if (outcome.report.text.trim()) {
      write(`\n${outcome.report.text}\n`);
    }
  } else {
    write(
      `验收结论：${outcome.status}${outcome.error === undefined ? "" : `：${outcome.error}`}\n`,
    );
  }

  write(`工单：${outcome.id}\n`);
}

/**
 * 处理 /agents 的列表与岗位设置。
 *
 * 真实调用需要终端确认，只保留在 CLI；QQ 里收到 test 时给出提示。
 */
async function handleAgentsCommand(
  line: string,
  runtime: MessageHandlerRuntime,
  sessionId: string | undefined,
  write: (text: string) => void,
): Promise<string | undefined> {
  const subcommand = line.slice("/agents".length).trim();

  if (!subcommand) {
    const [result, roles] = await Promise.all([
      runtime.agentScanner.scan(),
      runtime.agentRoleStore.list(),
    ]);
    write(`${formatAgentScan(result, roles)}\n`);
    write(`\n${formatCapabilityTable(result.items)}\n`);
    return sessionId;
  }

  if (subcommand === "test" || subcommand.startsWith("test ")) {
    write(
      "真实测试执行者需要在 Kotana CLI 里执行 /agents test（会先请你确认）。\n",
    );
    return sessionId;
  }

  if (subcommand === "role" || subcommand.startsWith("role ")) {
    const rest = subcommand.slice("role".length).trim();
    const separator = rest.search(/\s/u);

    if (separator < 0) {
      throw new Error("用法：/agents role <id> <岗位>（清除用 --clear）");
    }

    const agentId = rest.slice(0, separator);
    const title = rest.slice(separator).trim();

    if (!title) {
      throw new Error("用法：/agents role <id> <岗位>（清除用 --clear）");
    }

    if (title === "--clear") {
      const removed = await runtime.agentRoleStore.clear(agentId);
      write(
        removed ? `已清除 ${agentId} 的岗位。\n` : `${agentId} 还没有设置岗位。\n`,
      );
      return sessionId;
    }

    const scan = await runtime.agentScanner.scan();

    if (!scan.items.some((item) => item.id === agentId)) {
      throw new Error(`没有检测到执行者：${agentId}`);
    }

    const assignment = await runtime.agentRoleStore.set(agentId, title);
    write(`已设置 ${agentId} 的岗位：${assignment.title}\n`);
    return sessionId;
  }

  throw new Error(
    "用法：/agents [role <id> <岗位> | role <id> --clear | test <id> [文本]]",
  );
}

/** 桌面写操作确认提示；有结构化预览时展示目标、内容与地址。 */
function desktopApprovalPrompt(
  input: {
    readonly taskId: string;
    readonly tool: string;
    readonly arguments: Readonly<Record<string, unknown>>;
    readonly preview?: ActionPreview;
  },
  taskText: string,
): ApprovalPrompt {
  let args: string;

  try {
    args = JSON.stringify(input.arguments);
  } catch {
    args = "{}";
  }

  const redactedArgs = redactSensitiveText(args).slice(0, 300);
  const question =
    input.preview === undefined
      ? `即将执行桌面写操作：${input.tool} ${redactedArgs}`
      : `即将执行：${input.preview.summary}\n${input.preview.detail}`;
  const detail = input.preview?.detail ?? redactedArgs;

  return {
    taskId: input.taskId,
    title: `桌面写操作：${input.tool}`,
    question,
    detail,
    taskText,
    toolName: input.tool,
    argsPreview: redactedArgs,
    ...(input.preview === undefined ? {} : { preview: input.preview }),
  };
}

/** 是否是只能在 CLI 使用的控制类命令。 */
function isCliOnlyCommand(line: string): boolean {
  return CLI_ONLY_COMMANDS.some(
    (command) => line === command || line.startsWith(`${command} `),
  );
}

/** 控制类命令在非 CLI 输入窗口里的提示。 */
function cliOnlyHint(line: string): string {
  if (line === "/exit" || line === "/quit") {
    return "退出请在 Kotana CLI 里执行 /exit。\n";
  }

  if (line === "/qq" || line.startsWith("/qq ")) {
    return "QQ 绑定与连接状态请在 Kotana CLI 里用 /qq 管理。\n";
  }

  return "值班台请在 Kotana CLI 里用 /web 管理。\n";
}

/** 渠道消息处理函数；额外提供本轮派活结果，供值班台展示。 */
export interface ChannelMessageHandler {
  (text: string, context?: ChannelMessageContext): Promise<string>;
  /** 读取并清空最近一次处理产生的派活结果；普通聊天返回 null。 */
  takeLastDispatch(): DispatchRunOutcome | null;
  /** 读取并清空最近一次处理产生的可操作错误；没有错误返回 null。 */
  takeLastError(): ActionableError | null;
}

/**
 * 创建渠道（QQ / 值班台）专用的消息处理。
 *
 * 每条消息先读取共享的活动会话，处理完把结果会话写回指针；
 * 因此任一入口切换会话后，其他入口下一条消息都会进入同一会话。
 * 输出先写缓冲，处理完一次性返回，由渠道路由统一分片发送。
 * 渠道提供审批能力时，桌面写操作与该渠道的对话能力一致；值班台没有
 * 「下一条消息」式的交互，因此由统一审批服务登记 pending，等 Web 收件箱答复。
 */
export function createChannelMessageHandler(
  runtime: MessageHandlerRuntime,
  origin: MessageOrigin,
  options: { readonly approvals?: ApprovalService } = {},
): ChannelMessageHandler {
  let lastDispatch: DispatchRunOutcome | null = null;
  let lastError: ActionableError | null = null;
  // 值班台的审批走统一收件箱：chat.send 挂起等待 approval.respond 或超时。
  const webApprove =
    origin === "web" && options.approvals !== undefined
      ? (prompt: ApprovalPrompt | string) =>
          requestWebApproval(options.approvals as ApprovalService, prompt)
      : undefined;

  const handler = (async (
    text: string,
    context: ChannelMessageContext = {},
  ): Promise<string> => {
    // 渠道活跃记录只用于主动问候优先回到用户刚用过的入口；失败不阻断聊天。
    if (origin === "qq" || origin === "web") {
      await runtime.proactiveService
        ?.recordActivity(origin)
        .catch(() => undefined);
    }
    const active = await runtime.sessionService.getActive();
    const chunks: string[] = [];
    const approve = context.requestApproval ?? webApprove;
    lastDispatch = null;
    lastError = null;
    const nextSessionId = await handleMessage({
      line: text,
      runtime,
      sessionId: active.id,
      origin,
      write: (chunk) => chunks.push(chunk),
      ...(approve === undefined ? {} : { approveDesktopWrite: approve }),
      onDispatch: (outcome) => {
        lastDispatch = outcome;
      },
      onError: (error) => {
        lastError = error;
      },
    });

    if (nextSessionId !== undefined && nextSessionId !== active.id) {
      await runtime.sessionService.activate(nextSessionId);
    }

    return chunks.join("").trim();
  }) as ChannelMessageHandler;

  handler.takeLastDispatch = () => {
    const outcome = lastDispatch;
    lastDispatch = null;
    return outcome;
  };

  handler.takeLastError = () => {
    const error = lastError;
    lastError = null;
    return error;
  };

  return handler;
}

/** 本轮写入长期记忆的轻提示；值班台据此告诉用户「Kotana 记住了什么」。 */
export interface WebChatMemoryHint {
  readonly id: string;
  readonly type: "fact" | "preference" | "instruction" | "event" | "note";
  readonly content: string;
}

/** 值班台一轮对话的完整结果。 */
export interface WebChatTurnResult {
  readonly text: string;
  readonly dispatch: DispatchRecord | null;
  readonly error: ActionableError | null;
  readonly memoryWritten: readonly WebChatMemoryHint[];
}

/**
 * 创建值班台专用的对话处理。
 *
 * 复用与 CLI / QQ 完全相同的消息处理，只在外面补两件值班台需要的事实：
 * 本轮派活记录，以及本轮真正写入（新增或覆盖）的长期记忆。
 * 记忆写入由共享链路完成，这里只做前后快照比较，不另写一套抽取逻辑。
 */
export function createWebChatHandler(
  runtime: MessageHandlerRuntime,
  options: { readonly approvals?: ApprovalService } = {},
): (text: string) => Promise<WebChatTurnResult> {
  const channel = createChannelMessageHandler(runtime, "web", options);

  return async (text: string): Promise<WebChatTurnResult> => {
    const before = await activeMemorySignatures(runtime).catch(() => null);
    const reply = await channel(text);
    const outcome = channel.takeLastDispatch();
    const error = channel.takeLastError();
    const dispatch =
      outcome === null ? null : await runtime.dispatchService.status(outcome.id);
    const memoryWritten =
      before === null ? [] : await newMemories(runtime, before).catch(() => []);

    return { text: reply, dispatch, error, memoryWritten };
  };
}

/** 当前生效记忆的签名；用于比较一轮对话前后发生了什么变化。 */
async function activeMemorySignatures(
  runtime: MessageHandlerRuntime,
): Promise<ReadonlyMap<string, string>> {
  const memories = await runtime.memoryService.list({ status: "active" });

  return new Map(
    memories.map((memory) => [
      memory.id,
      `${memory.type}|${memory.updatedAt}|${memory.content}`,
    ]),
  );
}

/** 只返回本轮新增或覆盖、且来源是值班台的记忆，避免把并发写入算进来。 */
async function newMemories(
  runtime: MessageHandlerRuntime,
  before: ReadonlyMap<string, string>,
): Promise<readonly WebChatMemoryHint[]> {
  const memories = await runtime.memoryService.list({
    status: "active",
    source: "web",
  });

  return memories
    .filter(
      (memory) =>
        before.get(memory.id) !==
        `${memory.type}|${memory.updatedAt}|${memory.content}`,
    )
    .map((memory) => ({
      id: memory.id,
      type: memory.type,
      content: memory.content,
    }));
}

/**
 * Web 渠道的审批：登记 pending 后挂起，等值班台调用 approval.respond。
 *
 * 审批卡由 Web 定时读取 `approval.list` 渲染；这里不能默认拒绝，
 * 也不能自己再开一条终端或消息问答通道。
 */
async function requestWebApproval(
  approvals: ApprovalService,
  prompt: ApprovalPrompt | string,
): Promise<boolean> {
  const normalized = normalizeApprovalPrompt(prompt);
  const { result } = await approvals.request(
    approvalInputFromPrompt(normalized, "web"),
  );
  const outcome = await result;

  if (outcome.status === "expired") {
    throw new Error("桌面写操作审批超时，已取消执行。");
  }

  return outcome.approved;
}
