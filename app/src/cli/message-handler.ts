import { RuntimeCancellationError } from "../application/runtime-service.js";
import {
  formatActionableError,
  toActionableError,
} from "../application/error-catalog.js";
import type { ActionableError } from "../domain/actionable-error.js";
import {
  APPROVAL_REQUIRED_CATEGORIES,
  assessUnapprovedRiskAction,
  buildRiskApprovalPreview,
  formatBlockedActionNotice,
  formatRiskApprovalRejectedNotice,
  type BlockedActionCategory,
  type BlockedActionDecision,
  type BlockedActionSource,
} from "../domain/risk-policy.js";
import type { ApprovalRequest } from "../domain/approval.js";
import { ExecutionPausedError } from "../domain/execution-control.js";
import type { ApprovalService } from "../application/approval-service.js";
import {
  detectDesktopCapability,
  formatCapabilityTable,
} from "../message/capability-routing.js";
import type { ChannelMessageContext } from "../application/channel-router.js";
import type { MessageOrigin } from "../domain/message.js";
import {
  isCompanionSession,
  isExternalContactSessionId,
} from "../domain/session.js";
import { planDispatch, type DispatchPlan } from "../message/dispatch-planner.js";
import type { DispatchRunOutcome } from "../application/dispatch-service.js";
import type { DispatchRecord } from "../ports/dispatch-record-store.js";
import {
  detectExplicitTaskIntent,
  hasActionableTaskCue,
  isNonDispatchableChatInput,
  type MessageIntent,
} from "../message/message-intent.js";
import {
  containsCredentialOrSecret,
  redactSensitiveCredentials,
} from "../domain/sensitive-text.js";
import { isDirectChatWebResearchIntent } from "../domain/chat-web-research.js";
import {
  matchDesktopInspectionBindings,
  sanitizeUntrustedDesktopText,
  type DesktopBinding,
} from "../domain/desktop-observer.js";
import {
  filterChatProposableGrants,
  isChatGuiProposalIntent,
} from "../domain/chat-gui-proposal.js";
import { isChatQqSendProposalIntent } from "../domain/chat-qq-send-proposal.js";
import type { RuntimeComponents } from "../runtime/create-runtime.js";
import {
  PERSONALITY_TRAIT_KEYS,
  PERSONALITY_TRAIT_LABELS,
  formatSentenceLength,
} from "../domain/individual.js";
import {
  LIFE_ACTIVITY_LABELS,
  MOOD_LABELS,
  NEED_KEYS,
  NEED_LABELS,
  EMOTION_KEYS,
  EMOTION_LABELS,
} from "../domain/life.js";
import {
  INTEREST_STAGE_LABELS,
  REFLECTION_PERIOD_LABELS,
  type ReflectionPeriod,
} from "../domain/growth.js";
import {
  RELATIONSHIP_METRIC_KEYS,
  RELATIONSHIP_METRIC_LABELS,
  summarizeRelationshipMetrics,
} from "../domain/relationship.js";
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
  | "executionControlService"
> &
  Partial<
    Pick<
      RuntimeComponents,
      | "individualService"
      | "experienceService"
      | "lifeEngine"
      | "growthService"
      | "relationshipService"
      | "environmentService"
      | "multimodalService"
      | "webExplorerService"
      | "desktopObserverService"
      | "desktopOperatorService"
      | "qqWindowBridgeService"
      | "approvalService"
    >
  >;

/** 风险审批默认超时时长（90 秒，小于主界面 120 秒默认 IPC 超时以避免竞态）。 */
const DEFAULT_RISK_APPROVAL_TIMEOUT_MS = 90_000;

/** 不可信外部内容围栏标签检测（命中时严禁代发起或批准风险审批）。 */
const UNTRUSTED_CONTENT_FENCE_PATTERN =
  /<\/?\s*untrusted_(?:desktop|web)_content\s*>/iu;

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
  /** 可选：关联的人物档案 ID（用于关系视角与多维关系演进）。 */
  readonly personId?: string;
  /** 输出出口：CLI 写终端，QQ 写缓冲。 */
  readonly write: (text: string) => void;
  /**
   * 本轮产生了派活时回调，用于主界面把派活记录带回对话流。
   *
   * 普通聊天不会触发。
   */
  readonly onDispatch?: (outcome: DispatchRunOutcome) => void;
  /**
   * 本轮出现可操作错误时回调；主界面据此渲染错误卡片。
   *
   * CLI / QQ 仍使用同一份文本输出，不依赖这个回调。
   */
  readonly onError?: (error: ActionableError) => void;
  /** 模型流式文本增量回调；只透传普通聊天的真实增量，不混入派活或系统日志。 */
  readonly onTextDelta?: (delta: string) => void;
  /**
   * 终端风险审批提示回调（仅交互式 CLI 传入）。
   *
   * 会与主界面审批收件箱并发竞态：任意一端答复或触发急停后均会通过 signal 中止。
   */
  readonly promptTerminalApproval?: (
    request: ApprovalRequest,
    signal: AbortSignal,
  ) => Promise<boolean>;
  /** 可审批高风险动作的审批等待超时毫秒数；默认 90 秒。 */
  readonly riskApprovalTimeoutMs?: number;
}

/** 只保留在 CLI 执行的控制类命令；外部渠道里给出提示而不是交给模型。 */
const CLI_ONLY_COMMANDS = ["/web", "/exit", "/quit", "/proactive"] as const;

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

  if (line === "/individual" || line.startsWith("/individual ")) {
    await handleIndividualCommand(line, runtime, write);
    return sessionId;
  }

  if (line === "/life" || line.startsWith("/life ")) {
    await handleLifeCommand(line, runtime, write, options.origin);
    return sessionId;
  }

  if (line === "/growth" || line.startsWith("/growth ")) {
    await handleGrowthCommand(line, runtime, write);
    return sessionId;
  }

  if (
    line === "/relations" ||
    line.startsWith("/relations ") ||
    line === "/social" ||
    line.startsWith("/social ")
  ) {
    await handleRelationsCommand(line, runtime, write);
    return sessionId;
  }

  if (
    line === "/activity" ||
    line.startsWith("/activity ") ||
    line === "/env"
  ) {
    await handleActivityCommand(line === "/env" ? "/activity world" : line, runtime, write);
    return sessionId;
  }

  if (
    line === "/media" ||
    line.startsWith("/media ") ||
    line === "/multimodal" ||
    line.startsWith("/multimodal ")
  ) {
    await handleMediaCommand(line, runtime, write);
    return sessionId;
  }

  if (line === "/body" || line.startsWith("/body ")) {
    await handleBodyCommand(line, runtime, write);
    return sessionId;
  }

  if (
    line === "/browse" ||
    line.startsWith("/browse ") ||
    line === "/explore" ||
    line.startsWith("/explore ")
  ) {
    await handleBrowseCommand(line, runtime, write, options.origin);
    return sessionId;
  }

  if (line === "/desktop" || line.startsWith("/desktop ")) {
    await handleDesktopCommand(line, runtime, write, options);
    return sessionId;
  }

  if (line === "/gui" || line.startsWith("/gui ")) {
    await handleGuiCommand(line, runtime, write, options);
    return sessionId;
  }

  if (line === "/qqwin" || line.startsWith("/qqwin ")) {
    await handleQqWinCommand(line, runtime, write, options);
    return sessionId;
  }

  if (line === "/proactive" || line.startsWith("/proactive ")) {
    if (options.origin !== "cli" && options.origin !== undefined) {
      write("主动关心设置请在 Kotana CLI 或主界面设置里调整。\n");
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
        sessionId,
        options,
      );
      return sessionId;
    }

    if (text === "bg" || text.startsWith("bg ")) {
      await startBackgroundDispatch(
        runtime,
        text.slice("bg".length).trim(),
        write,
        options.origin,
        sessionId,
        options,
      );
      return sessionId;
    }

    // 顺手动作即使用 /task 发起也不建工单。
    if (await runQuickAction(runtime, text, write)) {
      return sessionId;
    }

    return runDispatch(
      runtime,
      text,
      sessionId,
      write,
      options.onDispatch,
      options.onError,
      options.origin,
      false,
      [],
      options,
    );
  }

  if (isCliOnlyCommand(line)) {
    write(cliOnlyHint(line));
    return sessionId;
  }

  // 打开网址/浏览器/已登记软件这类短指令是顺手动作：规则规划里已先做词表风险判定，
  // 不再调用模型做风险或意图分类，也不建工单、不走审批。
  if (await runQuickAction(runtime, line, write)) {
    return sessionId;
  }

  const isExternalPerson =
    (sessionId !== undefined && isExternalContactSessionId(sessionId)) ||
    (await isExternalContactPerson(runtime, options.personId));

  // 风险判定先于意图分类：
  // - 底层死线（hard_block）直接拒绝，零审批；
  // - 单一可审批 third-party-message 且命中已启用 QQ 小号主动发送提案意图时，
  //   直通对话层由 propose_qqwin_send 生成唯一审批卡片（消除双重审批）；
  // - 其余可审批高风险经本机主人统一审批放行后继续流程；
  // - 外部联系人/QQ/不可信围栏输入绝不允许代审批。
  const preAssessment = await runtime.dispatchService.assessRisk?.(
    line,
    options.origin,
  );
  const approvedRiskCategories: BlockedActionCategory[] = [];

  if (preAssessment !== undefined && preAssessment.decision !== null) {
    const isSingleThirdPartyMessage =
      preAssessment.decision.action === "require_approval" &&
      preAssessment.decision.category === "third-party-message" &&
      assessUnapprovedRiskAction(line, ["third-party-message"]) === null;

    if (
      isSingleThirdPartyMessage &&
      (await shouldRouteToChatQqSendProposal(
        runtime,
        line,
        options,
        isExternalPerson,
      ))
    ) {
      if (runtime.executionControlService?.isPaused() === true) {
        write("已急停：当前已暂停 QQ 窗口主动发送，请先用 /resume 恢复。\n");
        return sessionId;
      }
      return runChatTurn(options, line, sessionId);
    }

    const verdict = await resolveRiskDecision(
      runtime,
      options,
      line,
      preAssessment.decision,
      preAssessment.source === "model" ? "model" : "rule",
    );
    if (!verdict.allowed) {
      return sessionId;
    }
    approvedRiskCategories.push(verdict.approvedCategory);

    // 同一句话可能命中多个可审批类别（如「删除旧记录并给张三转账 500 元」），逐项审批不漏审。
    for (let i = 0; i < APPROVAL_REQUIRED_CATEGORIES.length; i += 1) {
      const nextDecision = assessUnapprovedRiskAction(
        line,
        approvedRiskCategories,
      );
      if (nextDecision === null) {
        break;
      }
      const nextVerdict = await resolveRiskDecision(
        runtime,
        options,
        line,
        nextDecision,
        "rule",
      );
      if (!nextVerdict.allowed) {
        return sessionId;
      }
      if (!approvedRiskCategories.includes(nextVerdict.approvedCategory)) {
        approvedRiskCategories.push(nextVerdict.approvedCategory);
      }
    }
  }

  // 前置已经完成风险评估与审批（避免后续同文本重复写命中审计）。
  const preRiskAssessed = preAssessment !== undefined;

  // 读取最近几轮对话供只读扫描关键词识别与意图分类器理解语境。
  const recentMessages = await loadRecentIntentMessages(runtime, sessionId, 4);

  // 用户让 Kotana 扫描/检查本机是否装有某软件时，在对话内直接调用内置只读扫描，
  // 把真实结果交给模型自然回答，不再硬拆成外部工单或误撞风控。
  if (!isExternalPerson && isLocalSoftwareInspectionRequest(line)) {
    const observation = await collectLocalSoftwareObservation(
      runtime,
      line,
      recentMessages,
    );
    return runChatTurn(options, line, sessionId, [observation]);
  }

  // 用户在主人会话里询问已绑定的桌面窗口时，按需触发只读观察并注入简洁状态回执（详情由 desktopObservation 统一渲染防重复）。
  if (!isExternalPerson && runtime.desktopObserverService !== undefined) {
    const desktopSettings = await runtime.desktopObserverService
      .getSettings()
      .catch(() => undefined);
    if (desktopSettings?.injectToPrompt !== false) {
      const matchedBindings = matchDesktopInspectionBindings(
        line,
        await runtime.desktopObserverService.listBindings().catch(() => []),
      );
      if (matchedBindings.length > 0) {
        const observations = await collectDesktopLiveObservations(
          runtime.desktopObserverService,
          matchedBindings,
          options.origin ?? "cli",
        );
        return runChatTurn(options, line, sessionId, observations);
      }
    }
  }

  // 主人本机明确请求操作已许可桌面窗口时，在双开关开启且未进入复合风险审批放行流程的前提下分流到对话提案层，
  // 由原生工具生成待审批提案，避免被派活分类器直接拒绝或截胡已审批派活。
  if (
    approvedRiskCategories.length === 0 &&
    !isExternalPerson &&
    options.origin !== "qq" &&
    runtime.desktopOperatorService !== undefined
  ) {
    const guiSettings = await runtime.desktopOperatorService
      .getSettings()
      .catch(() => undefined);
    if (guiSettings?.enabled && guiSettings.allowChatProposals) {
      const grants = await runtime.desktopOperatorService
        .listGrants()
        .catch(() => []);
      if (isChatGuiProposalIntent(line, filterChatProposableGrants(grants))) {
        if (runtime.executionControlService?.isPaused() === true) {
          write("已急停：当前已暂停受控桌面操作，请先用 /resume 恢复。\n");
          return sessionId;
        }
        return runChatTurn(options, line, sessionId);
      }
    }
  }

  // 主人本机明确请求通过已启用 QQ 小号发消息时，直通对话提案层（防止未命中通用风控正则的表达被误派活；
  // 复合高风险已经走完通用审批放行时不再截胡，避免丢弃原派活并二次弹审批）。
  if (
    approvedRiskCategories.length === 0 &&
    (await shouldRouteToChatQqSendProposal(
      runtime,
      line,
      options,
      isExternalPerson,
    ))
  ) {
    if (runtime.executionControlService?.isPaused() === true) {
      write("已急停：当前已暂停 QQ 窗口主动发送，请先用 /resume 恢复。\n");
      return sessionId;
    }
    return runChatTurn(options, line, sessionId);
  }

  // 纯只读网页阅读或实时查资料请求直接进入对话层（由 RuntimeService 触发查资料与防护），
  // 避免误派活给外部执行者；带写文件/代码交付物的任务仍走下方分类与派活。
  if (
    !isExternalPerson &&
    runtime.webExplorerService !== undefined &&
    isDirectChatWebResearchIntent(line)
  ) {
    return runChatTurn(options, line, sessionId);
  }

  // 明显属于纯数据/账号凭据/简短附和的输入直接进入对话，不自动派活也不写入未脱敏记忆。
  if (isNonDispatchableChatInput(line)) {
    return runChatTurn(options, line, sessionId);
  }

  // 普通输入先交给模型判断用途：任务直接走派活，聊天继续由 Runtime 回复。
  const intent = await classifyMessage(
    runtime,
    line,
    options.origin,
    sessionId,
    recentMessages,
  );

  if (intent.memory.trim() || intent.keywords.length > 0) {
    await rememberIntent(runtime, intent, sessionId, write, options.origin);
  }

  if (
    intent.kind === "task" &&
    !containsCredentialOrSecret(line) &&
    !containsCredentialOrSecret(intent.task)
  ) {
    const rewritten = intent.task.trim() || line;
    let taskText = rewritten;
    const rewrittenPlan = planDispatch(rewritten, { approvedRiskCategories });
    if (rewrittenPlan.kind === "blocked") {
      // 分类器改写可能把只读查询或上下文回复改写成命中风险规则的文本；
      // 先复核原话：原话也命中则按两级策略处理（死线硬拒 / 未审批可审批类别走审批）；
      // 原话未命中时，仅当原话自身有明确动手请求才退回原话派活，否则转回对话。
      const originalPlan =
        rewritten !== line
          ? planDispatch(line, { approvedRiskCategories })
          : rewrittenPlan;
      if (originalPlan.kind === "blocked") {
        const verdict = await resolveRiskDecision(
          runtime,
          options,
          line,
          originalPlan.decision,
          "rule",
        );
        if (!verdict.allowed) {
          return sessionId;
        }
        if (!approvedRiskCategories.includes(verdict.approvedCategory)) {
          approvedRiskCategories.push(verdict.approvedCategory);
        }
      } else {
        if (!hasActionableTaskCue(line)) {
          return runChatTurn(options, line, sessionId);
        }
        taskText = line;
      }
    }

    let finalPlan = planDispatch(taskText, { approvedRiskCategories });
    if (finalPlan.kind === "blocked") {
      // 分类改写后的文本仍可能触发未审批风险或底层死线；绝不先打印「已识别为任务，开始派活。」。
      if (taskText !== line) {
        const linePlan = planDispatch(line, { approvedRiskCategories });
        if (linePlan.kind !== "blocked") {
          if (!hasActionableTaskCue(line)) {
            return runChatTurn(options, line, sessionId);
          }
          taskText = line;
          finalPlan = linePlan;
        }
      }
      if (finalPlan.kind === "blocked") {
        const verdict = await resolveRiskDecision(
          runtime,
          options,
          taskText,
          finalPlan.decision,
          "rule",
        );
        if (!verdict.allowed) {
          return sessionId;
        }
        if (!approvedRiskCategories.includes(verdict.approvedCategory)) {
          approvedRiskCategories.push(verdict.approvedCategory);
        }
        finalPlan = planDispatch(taskText, { approvedRiskCategories });
        if (finalPlan.kind === "blocked") {
          write(`${formatBlockedActionNotice(finalPlan.decision)}\n`);
          return sessionId;
        }
      }
    }
    if (finalPlan.kind === "agent-job") {
      // 自动分流兜底防线：
      // 1) 若误改写成桌面客户端登录/界面操作工单且原话并非强界面动作祈使句，回到对话说明能力边界；
      // 2) 若最终任务文本本身都不含任何可执行动作线索，回到对话。
      const isDesktopMisrewrite =
        detectDesktopCapability(taskText) === "desktop.gui" &&
        !EXPLICIT_DESKTOP_ACTION_PREFIX.test(line);
      if (isDesktopMisrewrite || !hasActionableTaskCue(taskText)) {
        return runChatTurn(options, line, sessionId);
      }
    }

    write("已识别为任务，开始派活。\n");
    return runDispatch(
      runtime,
      taskText,
      sessionId,
      write,
      options.onDispatch,
      options.onError,
      options.origin,
      taskText === line ? preRiskAssessed : false,
      approvedRiskCategories,
      options,
    );
  }

  return runChatTurn(options, line, sessionId);
}

/** 明确的桌面界面动作祈使句开头（用于区分主动界面请求与聊天上下文误改写）。 */
const EXPLICIT_DESKTOP_ACTION_PREFIX =
  /^(?:请|帮我|麻烦|给我)?\s*(?:点击|点一下|按下|输入|填入|勾选|截图|拖动|滚动|切换窗口)/u;

/** 执行一轮普通流式对话并输出命令执行结果。 */
async function runChatTurn(
  options: HandleMessageOptions,
  content: string,
  sessionId: string | undefined,
  liveObservations?: readonly string[],
): Promise<string> {
  const { runtime, write } = options;
  const result = await consumeRuntimeStream(
    runtime.runtimeService.runStream({
      ...(sessionId ? { sessionId } : {}),
      content,
      ...(options.origin ? { origin: options.origin } : {}),
      ...(options.personId ? { personId: options.personId } : {}),
      ...(liveObservations ? { liveObservations } : {}),
    }),
    (delta) => {
      write(delta);
      options.onTextDelta?.(delta);
    },
  );

  for (const commandResult of result.commandResults) {
    write(
      `已执行 ${commandResult.kind}：${commandResult.status}${
        commandResult.error ? `，原因：${commandResult.error.message}` : ""
      }\n`,
    );
  }

  for (const proposal of result.guiProposals ?? []) {
    if (proposal.status === "queued") {
      if (!result.response.content.includes(proposal.approvalId)) {
        write(
          `\n[待审批] id=${proposal.approvalId}（${proposal.tier} ${proposal.actionKind}，还没有执行）\n`,
        );
      }
    } else if (!result.response.content.includes(proposal.reason)) {
      write(`\n[提案已拦截] ${proposal.reason}\n`);
    }
  }

  for (const proposal of result.qqSendProposals ?? []) {
    if (proposal.status === "queued") {
      if (!result.response.content.includes(proposal.approvalId)) {
        write(
          `\n[待审批] id=${proposal.approvalId}（QQ 主动发送给「${proposal.peerTitle}」，还没有发出）\n`,
        );
      }
    } else if (!result.response.content.includes(proposal.reason)) {
      write(`\n[提案已拦截] ${proposal.reason}\n`);
    }
  }

  return result.session.id;
}

/** 判断当前输入是否应直通对话层 `propose_qqwin_send` 提案工具。 */
async function shouldRouteToChatQqSendProposal(
  runtime: MessageHandlerRuntime,
  line: string,
  options: HandleMessageOptions,
  isExternalPerson: boolean,
): Promise<boolean> {
  if (
    isExternalPerson ||
    (options.origin !== undefined &&
      options.origin !== "cli" &&
      options.origin !== "web") ||
    UNTRUSTED_CONTENT_FENCE_PATTERN.test(line) ||
    runtime.qqWindowBridgeService === undefined
  ) {
    return false;
  }

  const snap = await runtime.qqWindowBridgeService
    .getSnapshot()
    .catch(() => undefined);
  if (
    !snap ||
    !snap.settings.enabled ||
    snap.binding === null ||
    !snap.binding.enabled ||
    snap.binding.health === "binding_mismatch" ||
    snap.binding.health === "circuit_open"
  ) {
    return false;
  }

  return isChatQqSendProposalIntent(line, snap.binding);
}

/**
 * 判断一条输入是聊天还是派活。
 *
 * 分类本身失败时按聊天处理：任务派发必须有明确判断，不能因为分类异常
 * 就擅自把用户的话交给下属执行；聊天路径仍会把模型错误如实报出来。
 */
async function classifyMessage(
  runtime: MessageHandlerRuntime,
  line: string,
  origin: MessageOrigin | undefined,
  sessionId: string | undefined,
  recentMessages: readonly {
    readonly role: "user" | "assistant";
    readonly content: string;
  }[] = [],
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
      ...(recentMessages.length > 0 ? { recentMessages } : {}),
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

/** 是否为明确的只读软件扫描/检查请求（在对话内直接调用内置只读扫描）。 */
const SOFTWARE_INSPECT_VERB = /(?:扫描|扫一下|查一下|查看|检查|检测|看看|确认)/u;
const SOFTWARE_INSPECT_TARGET =
  /(?:软件|客户端|程序|应用|qq|微信|chrome|edge|vscode|钉钉|飞书|steam|电脑|本机|工具|装了|装没装|有没有装|已安装)/iu;
const SOFTWARE_INSPECT_EXCLUDE =
  /(?:代码|仓库|修复|重构|bug|报错|编译|部署|测试|删除|卸载|重装|安装(?!目录|路径|状态))/iu;

/** 判断一句话是否在请求 Kotana 只读扫描或查看本机软件。 */
export function isLocalSoftwareInspectionRequest(text: string): boolean {
  const normalized = text.trim();
  if (!normalized) return false;
  if (/https?:\/\//iu.test(normalized)) return false;
  if (SOFTWARE_INSPECT_EXCLUDE.test(normalized)) return false;
  return (
    SOFTWARE_INSPECT_VERB.test(normalized) &&
    SOFTWARE_INSPECT_TARGET.test(normalized)
  );
}

/** 读取当前会话最近几条消息供意图分类与只读扫描关键词提取使用。 */
async function loadRecentIntentMessages(
  runtime: MessageHandlerRuntime,
  sessionId: string | undefined,
  limit: number,
): Promise<readonly { readonly role: "user" | "assistant"; readonly content: string }[]> {
  if (!sessionId) return [];
  try {
    const session = await runtime.sessionService.get(sessionId);
    if (!session) return [];
    return session.messages
      .filter((item) => item.role === "user" || item.role === "assistant")
      .slice(-limit)
      .map((item) => ({
        role: item.role as "user" | "assistant",
        content: item.content,
      }));
  } catch {
    return [];
  }
}

/** 判断当前 personId 是否属于外部联系人（外部联系人屏蔽本机软件与宿主状态）。 */
async function isExternalContactPerson(
  runtime: MessageHandlerRuntime,
  personId: string | undefined,
): Promise<boolean> {
  if (!personId || !runtime.relationshipService) return false;
  try {
    const profile = await runtime.relationshipService.getProfile(personId);
    return profile?.role === "contact";
  } catch {
    return false;
  }
}

/** 提取常见软件关键词用于从扫描结果中精准匹配。 */
const KNOWN_SOFTWARE_KEYWORDS: readonly {
  readonly label: string;
  readonly pattern: RegExp;
}[] = [
  { label: "QQ", pattern: /\bqq\b/iu },
  { label: "微信", pattern: /微信|wechat/iu },
  { label: "Chrome", pattern: /chrome|谷歌浏览器/iu },
  { label: "Edge", pattern: /edge/iu },
  { label: "VS Code", pattern: /vs\s*code|vscode/iu },
  { label: "钉钉", pattern: /钉钉|dingtalk/iu },
  { label: "飞书", pattern: /飞书|feishu|lark/iu },
  { label: "Steam", pattern: /steam/iu },
  { label: "网易云音乐", pattern: /网易云|cloudmusic/iu },
];

/** 在对话内执行只读本机软件扫描并压成简明事实观察。 */
async function collectLocalSoftwareObservation(
  runtime: MessageHandlerRuntime,
  line: string,
  recentMessages: readonly { readonly role: "user" | "assistant"; readonly content: string }[],
): Promise<string> {
  try {
    const result = await runtime.softwareScanner.scan({ includeAll: true });
    const installed = result.items.filter((item) => item.available);
    const callable = installed.filter((item) => item.callable);
    const contextText = [line, ...recentMessages.slice(-2).map((m) => m.content)].join(" ");
    const wanted = KNOWN_SOFTWARE_KEYWORDS.filter((entry) =>
      entry.pattern.test(contextText),
    );
    const lines: string[] = [
      `本机软件只读扫描已完成：共检测到 ${installed.length} 个已安装项（其中可直接调用/启动 ${callable.length} 个）。`,
    ];

    for (const target of wanted) {
      const hits = installed.filter((item) =>
        target.pattern.test(`${item.id} ${item.name} ${item.path ?? ""}`),
      );
      if (hits.length === 0) {
        lines.push(`未在本次扫描中检测到「${target.label}」。`);
      } else {
        for (const hit of hits.slice(0, 3)) {
          const cap = hit.callable ? "可直接启动/调用" : "已安装（无内置命令行入口）";
          const loc = hit.path ? `，路径：${hit.path}` : "";
          lines.push(`检测到「${hit.name}」：${cap}${loc}。`);
        }
      }
    }

    if (callable.length > 0 && wanted.length === 0) {
      const sample = callable.slice(0, 8).map((item) => item.name).join("、");
      lines.push(`可调用样例：${sample}。`);
    }

    const joined = lines.join(" ");
    return joined.length <= 600 ? joined : `${joined.slice(0, 600)}…`;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `本机软件只读扫描执行失败：${message}（未修改任何软件或系统状态）。`;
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
  const safeKeywords = intent.keywords.filter(
    (keyword) => !containsCredentialOrSecret(keyword),
  );
  const rawContent =
    intent.memory.trim() ||
    (safeKeywords.length > 0 ? `用户提到：${safeKeywords.join("、")}` : "");
  const content = redactSensitiveCredentials(rawContent);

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
        ...(safeKeywords.length > 0 ? { tags: safeKeywords } : {}),
        ...(origin === undefined ? {} : { source: origin }),
        sessionKind,
      });
    } else {
      // 兼容只注入 memoryService 的调用方与测试；生产组装总是有 memoryCapture。
      await runtime.memoryService.create({
        type: intent.memoryType,
        content,
        ...(safeKeywords.length > 0 ? { tags: safeKeywords } : {}),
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
    const rawArgs = rest.slice("add".length).trim();
    const isLocalOnly = rawArgs.startsWith("--local-only ");
    const content = isLocalOnly
      ? rawArgs.slice("--local-only ".length).trim()
      : rawArgs;

    if (!content) {
      throw new Error("用法：/memory add [--local-only] <内容>");
    }

    if (isLocalOnly) {
      if (runtime.experienceService !== undefined) {
        const recorded = await runtime.experienceService.recordExperience({
          type: "note",
          content,
          channelSource: "cli",
          subjectType: "owner",
          source: "conversation",
          privacy: "local_only",
          verification: "confirmed",
        });
        write(
          recorded.writeResult.action === "skipped"
            ? `没有写入：${recorded.writeResult.reason ?? "相同内容已存在"}（${recorded.writeResult.memory.id}）\n`
            : `已写入仅本地记忆：${recorded.writeResult.memory.id}\n`,
        );
        return;
      }

      const result = await runtime.memoryWriter.remember({
        type: "note",
        content,
        source: "cli",
        metadata: {
          kotana: {
            schemaVersion: 1,
            subjectId: "owner",
            subjectType: "owner",
            source: "conversation",
            confidence: 0.9,
            importance: 0.6,
            occurredAt: new Date().toISOString(),
            evidenceIds: [],
            privacy: "local_only",
            verification: "confirmed",
          },
        },
      });
      write(
        result.action === "skipped"
          ? `没有写入：${result.reason ?? "相同内容已存在"}（${result.memory.id}）\n`
          : `已写入仅本地记忆：${result.memory.id}\n`,
      );
      return;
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

  if (subcommand === "conflicts") {
    if (!runtime.experienceService) {
      write("当前未启用经历冲突管理。\n");
      return;
    }
    const conflicts = await runtime.experienceService.listConflicts();
    if (conflicts.length === 0) {
      write("当前没有待处理的冲突记忆。\n");
      return;
    }
    for (const memory of conflicts) {
      write(formatMemoryLine(memory));
    }
    return;
  }

  if (subcommand === "demote") {
    if (!runtime.experienceService) {
      throw new Error("当前未启用记忆权重管理");
    }
    const after = rest.slice("demote".length).trim();
    const separator = after.search(/\s/u);
    const id = separator < 0 ? after : after.slice(0, separator).trim();
    const reason = separator < 0 ? undefined : after.slice(separator).trim();
    requireArg(id, "/memory demote <id> [原因]");
    const memory = await runtime.experienceService.demoteMemory({
      memoryId: id,
      ...(reason ? { reason } : {}),
    });
    write(`已降低记忆检索权重：${memory.id}\n`);
    return;
  }

  if (subcommand === "summarize") {
    if (!runtime.experienceService) {
      throw new Error("当前未启用归档摘要功能");
    }
    const after = rest.slice("summarize".length).trim();
    const separator = after.search(/\s/u);
    const rawIds = separator < 0 ? after : after.slice(0, separator).trim();
    const summaryContent =
      separator < 0 ? undefined : after.slice(separator).trim();
    const memoryIds = rawIds.split(",").map((item) => item.trim()).filter(Boolean);
    if (memoryIds.length === 0) {
      throw new Error("用法：/memory summarize <id1,id2,...> [摘要内容]");
    }
    const result = await runtime.experienceService.archiveWithSummary({
      memoryIds,
      ...(summaryContent ? { summaryContent } : {}),
    });
    write(
      `已生成归档摘要：${result.summary.id}（已归档 ${result.archivedIds.length} 条原记忆）\n`,
    );
    return;
  }

  if (subcommand === "resolve") {
    if (!runtime.experienceService) {
      throw new Error("当前未启用经历冲突管理");
    }
    const parts = rest.slice("resolve".length).trim().split(/\s+/u);
    const winnerId = parts[0]?.trim() ?? "";
    const loserId = parts[1]?.trim() ?? "";
    const reason = parts.slice(2).join(" ").trim();
    if (!winnerId || !loserId) {
      throw new Error("用法：/memory resolve <保留id> <替代id> [原因]");
    }
    const result = await runtime.experienceService.resolveConflict({
      winnerId,
      loserIds: [loserId],
      ...(reason ? { reason } : {}),
    });
    write(
      `已处理冲突：保留 ${result.winner.id}，归档替代 ${result.supersededIds.join("、")}\n`,
    );
    return;
  }

  if (subcommand === "privacy") {
    if (!runtime.experienceService) {
      throw new Error("当前未启用记忆隐私设置");
    }
    const [id, privacy] = rest.slice("privacy".length).trim().split(/\s+/u);
    if (
      !id ||
      (privacy !== "public" && privacy !== "private" && privacy !== "local_only")
    ) {
      throw new Error("用法：/memory privacy <id> <public|private|local_only>");
    }
    const memory = await runtime.experienceService.setPrivacy(id, privacy);
    write(`已更新记忆隐私级别：${memory.id} → ${privacy}\n`);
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
    const lines = [
      `人格：${persona.name}`,
      `介绍：${persona.summary}`,
      "人设：",
      persona.description,
      `更新时间：${persona.updatedAt}`,
    ];
    if (runtime.individualService) {
      const snap = await runtime.individualService.getSnapshot();
      lines.push(
        `个体模式：${snap.state.identity.originMode}（ID：${snap.state.identity.individualId.slice(0, 8)}，名称：${snap.state.identity.name ?? "未命名"}）`,
      );
      lines.push("提示：summary/description 仅作兼容投影，不会覆写后天人格维度；更多操作请用 /individual。");
    }
    lines.push(
      "",
      "用法：/persona name <名称>、/persona summary <一句话>、/persona description <正文>、/persona reset",
    );
    write(lines.join("\n") + "\n");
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
  if (field === "summary" || field === "description") {
    write(
      `已保存兼容人格投影字段 ${field}（不影响先天基线与后天人格维度）；下一轮对话生效。\n`,
    );
    return;
  }
  write(`已保存人格字段 ${field}；人格「${persona.name}」下一轮对话生效。\n`);
}

/** /individual：查看持续个体身份、三套时间、人格对比、模板切换与审计回滚。 */
async function handleIndividualCommand(
  line: string,
  runtime: MessageHandlerRuntime,
  write: (text: string) => void,
): Promise<void> {
  const service = runtime.individualService;
  if (!service) {
    write("当前运行环境未启用个体核心服务（Individual Core）。\n");
    return;
  }

  const rest = line.slice("/individual".length).trim();

  if (!rest) {
    const { state, timeView } = await service.getSnapshot();
    const traitLines = PERSONALITY_TRAIT_KEYS.map((key) => {
      const base = state.personality.baseline[key];
      const curr = state.personality.current[key];
      const diff = curr - base;
      const diffText =
        Math.abs(diff) < 0.0001
          ? ""
          : `（${diff > 0 ? "+" : ""}${diff.toFixed(4)}）`;
      return `  ${PERSONALITY_TRAIT_LABELS[key]}：先天 ${base.toFixed(4)} / 后天 ${curr.toFixed(4)}${diffText}`;
    });
    const lines = [
      `个体 ID：${state.identity.individualId}`,
      `名称：${state.identity.name ?? "未命名"}`,
      `来源模式：${state.identity.originMode}`,
      `出生时间：${state.birth.bornAt}（${state.birth.birthTimezone}）`,
      `现实时间：${timeView.realNow}（${timeView.timezone}）`,
      `存在时长：${formatIndividualDuration(timeView.existenceMs)}`,
      `累计实际活跃时长：${formatIndividualDuration(timeView.activeMs)}${timeView.isActive ? "（计时中）" : "（已暂停/未计时）"}`,
      `最近离线间隔：${formatIndividualDuration(timeView.lastOfflineGapMs)}`,
      `表达风格：句长=${formatSentenceLength(state.expressionStyle.sentenceLength)}，称呼=${state.expressionStyle.preferredAddressing}，直接度=${state.expressionStyle.directness.toFixed(2)}，正式度=${state.expressionStyle.formality.toFixed(2)}，幽默=${state.expressionStyle.humorFrequency.toFixed(2)}，表情=${state.expressionStyle.emojiFrequency.toFixed(2)}`,
      `人格维度（版本 r${state.revision}）：`,
      ...traitLines,
      "",
      "用法：/individual name <名称|--clear> | /individual template <fresh|dafeiyu> | /individual style <字段> <值> | /individual audit [条数] | /individual rollback <changeId> [原因]",
    ];
    write(lines.join("\n") + "\n");
    return;
  }

  const separator = rest.search(/\s/u);
  const sub = separator < 0 ? rest : rest.slice(0, separator);
  const arg = separator < 0 ? "" : rest.slice(separator).trim();

  if (sub === "name") {
    if (!arg) {
      throw new Error("用法：/individual name <名称> 或 /individual name --clear");
    }
    const nextName = arg === "--clear" ? null : arg;
    const state = await service.setName(nextName, "CLI 命名");
    write(
      state.identity.name === null
        ? "已清除名称，当前恢复为未命名状态。\n"
        : `已将个体名称设为「${state.identity.name}」。\n`,
    );
    return;
  }

  if (sub === "template") {
    if (arg !== "fresh" && arg !== "dafeiyu") {
      throw new Error("用法：/individual template <fresh|dafeiyu>");
    }
    const template = arg === "dafeiyu" ? "legacy_dafeiyu" : "fresh_birth";
    const state = await service.applyTemplate(template);
    write(
      `已切换模板为 ${template}（individualId=${state.identity.individualId.slice(0, 8)} 与出生时间保持不变）。\n`,
    );
    return;
  }

  if (sub === "style") {
    const fieldSep = arg.search(/\s/u);
    if (fieldSep < 0) {
      throw new Error(
        "用法：/individual style <sentenceLength|directness|formality|humor|emoji|addressing> <值>",
      );
    }
    const field = arg.slice(0, fieldSep);
    const value = arg.slice(fieldSep).trim();
    if (field === "sentenceLength") {
      if (value !== "concise" && value !== "balanced" && value !== "elaborate") {
        throw new Error("sentenceLength 只支持 concise、balanced 或 elaborate");
      }
      await service.updateExpressionStyle({ sentenceLength: value });
    } else if (field === "addressing") {
      await service.updateExpressionStyle({ preferredAddressing: value });
    } else if (
      field === "directness" ||
      field === "formality" ||
      field === "humor" ||
      field === "emoji"
    ) {
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) {
        throw new Error(`${field} 需要是 0 到 1 之间的数字`);
      }
      await service.updateExpressionStyle(
        field === "directness"
          ? { directness: numeric }
          : field === "formality"
            ? { formality: numeric }
            : field === "humor"
              ? { humorFrequency: numeric }
              : { emojiFrequency: numeric },
      );
    } else {
      throw new Error(
        "style 只支持 sentenceLength、directness、formality、humor、emoji、addressing",
      );
    }
    write(`已更新表达风格字段 ${field}。\n`);
    return;
  }

  if (sub === "audit") {
    const limit = arg ? Number.parseInt(arg, 10) : 10;
    const records = await service.listPersonalityAudits({
      limit: Number.isInteger(limit) && limit > 0 ? limit : 10,
    });
    if (records.length === 0) {
      write("暂时没有后天人格变更或回滚审计记录。\n");
      return;
    }
    const lines = records.map(
      (record) =>
        `- [${record.changeId.slice(0, 8)}] ${record.kind} r${record.revisionBefore}→r${record.revisionAfter} · ${record.occurredAt} · ${record.actor} · ${record.reason}`,
    );
    write(`人格变更审计（最近 ${records.length} 条）：\n${lines.join("\n")}\n`);
    return;
  }

  if (sub === "rollback") {
    const idSep = arg.search(/\s/u);
    const targetId = idSep < 0 ? arg : arg.slice(0, idSep);
    const reason = idSep < 0 ? "CLI 确认回滚" : arg.slice(idSep).trim();
    if (!targetId) {
      throw new Error("用法：/individual rollback <changeId> [原因]");
    }
    const all = await service.listPersonalityAudits();
    const matched = all.find(
      (item) => item.changeId === targetId || item.changeId.startsWith(targetId),
    );
    if (!matched) {
      throw new Error(`未找到匹配的人格变更记录：${targetId}`);
    }
    const result = await service.rollbackPersonality({
      targetChangeId: matched.changeId,
      reason,
    });
    write(
      `已回滚变更 ${matched.changeId.slice(0, 8)}，新审计记录 ${result.audit.changeId.slice(0, 8)}（当前版本 r${result.state.revision}）。\n`,
    );
    return;
  }

  throw new Error(
    "用法：/individual [name|template|style|audit|rollback]",
  );
}

/** /life：查看与控制内在状态、自主活动、目标与个人空间。 */
async function handleLifeCommand(
  line: string,
  runtime: MessageHandlerRuntime,
  write: (text: string) => void,
  origin?: string,
): Promise<void> {
  const engine = runtime.lifeEngine;
  if (!engine) {
    write("当前环境未开启自主生活服务。\n");
    return;
  }

  const rest = line.slice("/life".length).trim();
  const [sub = "status"] = rest.split(/\s+/u);

  if (sub === "status") {
    const snap = await engine.getSnapshot();
    const { state, settings, checkpoint } = snap;
    const emotions = EMOTION_KEYS.map(
      (key) => `${EMOTION_LABELS[key]} ${state.emotions[key].toFixed(2)}`,
    ).join(" · ");
    const needs = NEED_KEYS.map(
      (key) => `${NEED_LABELS[key]} ${state.needs[key].toFixed(2)}`,
    ).join(" · ");
    const lines = [
      `状态：${snap.paused ? "已暂停" : settings.enabled ? "运行中" : "已关闭"}（心境：${MOOD_LABELS[state.mood.current]}，精力：${state.energy.toFixed(2)}）`,
      `注意力：${state.attention.focus}（优先级 ${state.attention.priority}）`,
      `情绪：${emotions}`,
      `需求：${needs}`,
      `目标数（待推进）：${snap.activeGoalsCount}；最近活动记录：${snap.recentActivitiesCount} 条`,
      `轻分享：${settings.shareEnabled ? "开启" : "关闭"}（今日 ${state.shareState.sharesToday}/${settings.maxSharesPerDay}，免打扰 ${settings.dndStartHour}:00–${settings.dndEndHour}:00）`,
      `网页探索：${settings.webExploreEnabled ? "开启" : "关闭"}（订阅源 ${(settings.webFeedUrls ?? []).length} 个，待读网页 ${(settings.webBookmarkUrls ?? []).length} 个）`,
      `自主主题探索：${settings.webTopicExploreEnabled ? "开启" : "关闭"}（每日上限 ${settings.maxTopicExplorationsPerDay ?? 3} 次）`,
      ...(checkpoint
        ? [`最近检查点：${checkpoint.reason}（${checkpoint.savedAt}）— ${checkpoint.note}`]
        : []),
      "",
      "用法：/life [status|activities|goals|home|books|on|off|tick|web|explore]",
    ];
    write(lines.join("\n") + "\n");
    return;
  }

  if (sub === "web") {
    const parts = rest.split(/\s+/u).slice(1);
    const action = parts[0] ?? "list";
    const targetUrl = parts[1]?.trim();
    const settings = (await engine.getSnapshot()).settings;
    const feeds = settings.webFeedUrls ?? [];
    const bookmarks = settings.webBookmarkUrls ?? [];

    if (action === "list") {
      const lines = [
        `网页自主探索：${settings.webExploreEnabled ? "开启" : "关闭"}`,
        `订阅源（${feeds.length}）：${feeds.length > 0 ? `\n${feeds.map((u) => `  - ${u}`).join("\n")}` : "无"}`,
        `待读网页（${bookmarks.length}）：${bookmarks.length > 0 ? `\n${bookmarks.map((u) => `  - ${u}`).join("\n")}` : "无"}`,
      ];
      write(`${lines.join("\n")}\n`);
      return;
    }
    if (action === "on") {
      await engine.updateSettings({ webExploreEnabled: true });
      write("已开启自主网页与订阅阅读探索。\n");
      return;
    }
    if (action === "off") {
      await engine.updateSettings({ webExploreEnabled: false });
      write("已关闭自主网页与订阅阅读探索。\n");
      return;
    }
    if (action === "add-feed") {
      if (!targetUrl) throw new Error("用法：/life web add-feed <url>");
      await engine.updateSettings({ webFeedUrls: [...feeds, targetUrl] });
      write(`已添加订阅源：${targetUrl}\n`);
      return;
    }
    if (action === "remove-feed") {
      if (!targetUrl) throw new Error("用法：/life web remove-feed <url>");
      await engine.updateSettings({
        webFeedUrls: feeds.filter((u) => u !== targetUrl),
      });
      write(`已移除订阅源：${targetUrl}\n`);
      return;
    }
    if (action === "add-page") {
      if (!targetUrl) throw new Error("用法：/life web add-page <url>");
      await engine.updateSettings({ webBookmarkUrls: [...bookmarks, targetUrl] });
      write(`已添加待读网页：${targetUrl}\n`);
      return;
    }
    if (action === "remove-page") {
      if (!targetUrl) throw new Error("用法：/life web remove-page <url>");
      await engine.updateSettings({
        webBookmarkUrls: bookmarks.filter((u) => u !== targetUrl),
      });
      write(`已移除待读网页：${targetUrl}\n`);
      return;
    }
    throw new Error(
      "用法：/life web [list|on|off|add-feed <url>|remove-feed <url>|add-page <url>|remove-page <url>]",
    );
  }

  if (sub === "explore") {
    const exploreRest = rest.slice("explore".length).trim();
    const parts = exploreRest ? exploreRest.split(/\s+/u) : [];
    const action = parts[0] ?? "status";
    const argRest = exploreRest.slice(action.length).trim();
    const settings = (await engine.getSnapshot()).settings;

    if (action === "status") {
      write(
        [
          `好奇心自主主题探索：${settings.webTopicExploreEnabled ? "开启" : "关闭"}`,
          `每日上限：${settings.maxTopicExplorationsPerDay ?? 3} 次`,
          "用法：/life explore [status|on|off|limit <0-10>|now [主题]|sources [pending|approved|dismissed|all]|approve <id> [--feed|--bookmark]|dismiss <id> [原因]]",
        ].join("\n") + "\n",
      );
      return;
    }

    if (action === "sources") {
      const filterRaw = parts[1] ?? "pending";
      const statusFilter =
        filterRaw === "pending" ||
        filterRaw === "approved" ||
        filterRaw === "dismissed"
          ? filterRaw
          : filterRaw === "all"
            ? undefined
            : null;
      if (statusFilter === null) {
        throw new Error("用法：/life explore sources [pending|approved|dismissed|all]");
      }
      const list = await engine.listSourceRecommendations(
        statusFilter === undefined ? {} : { status: statusFilter },
      );
      if (list.length === 0) {
        write("当前没有匹配的候选资料源记录。\n");
        return;
      }
      const statusLabels = {
        pending: "待确认",
        approved: "已加入",
        dismissed: "已忽略",
      } as const;
      const lines = list.map((item) => {
        const kindLabel = item.kind === "feed" ? "订阅源" : "待读网页";
        return `  ${item.id.slice(0, 8)} [${statusLabels[item.status]}·${kindLabel}] ${item.title} — ${item.url}\n    理由：${item.reason}`;
      });
      write(`候选资料源（${list.length} 条）：\n${lines.join("\n")}\n`);
      return;
    }

    if (origin === "qq") {
      throw new Error("远程渠道不允许修改探索设置或触发自主探索，请在本机命令行或主界面操作。");
    }

    if (action === "approve" || action === "dismiss") {
      const idPrefix = parts[1]?.trim();
      if (!idPrefix) {
        throw new Error(
          action === "approve"
            ? "用法：/life explore approve <id前缀> [--feed|--bookmark]"
            : "用法：/life explore dismiss <id前缀> [原因]",
        );
      }
      const pending = await engine.listSourceRecommendations({ status: "pending" });
      const matches = pending.filter(
        (item) => item.id === idPrefix || item.id.startsWith(idPrefix),
      );
      if (matches.length === 0) {
        throw new Error(`未找到待确认的候选资料源：${idPrefix}`);
      }
      if (matches.length > 1) {
        throw new Error(`前缀 ${idPrefix} 匹配到多条记录，请提供更长 ID。`);
      }
      const target = matches[0]!;
      if (action === "approve") {
        const flag = parts[2]?.trim();
        if (
          flag !== undefined &&
          flag !== "" &&
          flag !== "--feed" &&
          flag !== "--bookmark"
        ) {
          throw new Error("用法：/life explore approve <id前缀> [--feed|--bookmark]");
        }
        const kind =
          flag === "--feed"
            ? "feed"
            : flag === "--bookmark"
              ? "bookmark"
              : undefined;
        const result = await engine.decideSourceRecommendation({
          id: target.id,
          decision: "approve",
          ...(kind === undefined ? {} : { kind }),
        });
        const label = result.addedToList === "feed" ? "订阅源" : "待读网页";
        write(`已确认加入${label}：${result.recommendation.title}（${result.recommendation.url}）\n`);
        return;
      }
      const note = parts.slice(2).join(" ").trim();
      const result = await engine.decideSourceRecommendation({
        id: target.id,
        decision: "dismiss",
        ...(note ? { note } : {}),
      });
      write(`已忽略候选资料源：${result.recommendation.title}\n`);
      return;
    }

    if (action === "on") {
      await engine.updateSettings({ webTopicExploreEnabled: true });
      write("已开启好奇心自主主题探索。\n");
      return;
    }
    if (action === "off") {
      await engine.updateSettings({ webTopicExploreEnabled: false });
      write("已关闭好奇心自主主题探索。\n");
      return;
    }
    if (action === "limit") {
      const num = Number(argRest);
      if (!Number.isInteger(num) || num < 0 || num > 10) {
        throw new Error("用法：/life explore limit <0-10>");
      }
      await engine.updateSettings({ maxTopicExplorationsPerDay: num });
      write(`已将每日自主主题探索上限设为 ${num} 次。\n`);
      return;
    }
    if (action === "now") {
      const result = await engine.exploreTopicNow(
        argRest ? { topic: argRest } : {},
      );
      if (result.activity) {
        write(
          `已完成自主主题探索（${result.activity.status}）：${result.activity.summary}\n`,
        );
        return;
      }
      write(`未执行自主主题探索：${result.skippedReason ?? "当前条件不满足"}\n`);
      return;
    }

    throw new Error(
      "用法：/life explore [status|on|off|limit <0-10>|now [主题]|sources [pending|approved|dismissed|all]|approve <id> [--feed|--bookmark]|dismiss <id> [原因]]",
    );
  }

  if (sub === "activities") {
    const list = await engine.listActivities({ limit: 15 });
    if (list.length === 0) {
      write("还没有自主活动记录。\n");
      return;
    }
    for (const item of list) {
      const files =
        item.outputFiles.length > 0 ? ` [${item.outputFiles.join(", ")}]` : "";
      write(
        `${item.endedAt.slice(0, 19)}\t${LIFE_ACTIVITY_LABELS[item.kind]}\t${item.status}\t${item.summary}${files}\n`,
      );
    }
    return;
  }

  if (sub === "goals") {
    const goals = await engine.listGoals();
    if (goals.length === 0) {
      write("还没有记录探索目标。\n");
      return;
    }
    for (const goal of goals) {
      write(
        `${goal.id.slice(0, 8)}\t${goal.status}\t${goal.title} — ${goal.question}\n`,
      );
    }
    return;
  }

  if (sub === "books") {
    const booksRest = rest.slice("books".length).trim();
    const parts = booksRest ? booksRest.split(/\s+/u) : [];
    const action = parts[0] ?? "list";
    const argRest = booksRest.slice(action.length).trim();
    const shelf = await engine.listBookshelf();

    const findBook = (query: string) => {
      const normalized = query.trim().replace(/^["']|["']$/gu, "").replaceAll("\\", "/");
      return shelf.books.find(
        (b) =>
          b.relativePath === normalized ||
          b.title === normalized ||
          b.relativePath.endsWith(`/${normalized}`) ||
          b.title.includes(normalized),
      );
    };

    if (action === "list") {
      if (shelf.books.length === 0) {
        write(
          `书架还没有书籍。可将 .epub、.txt 或 .md 放入 ${shelf.booksDir}，或运行 /life books import <本地路径>。\n`,
        );
        return;
      }
      const lines = [`书架目录：${shelf.booksDir}（共 ${shelf.books.length} 本）`];
      for (const b of shelf.books) {
        const flags = [
          b.priority ? "优先" : "",
          b.paused ? "暂缓" : "",
          b.completed ? "已读完" : `${b.progressPercent}%`,
        ]
          .filter(Boolean)
          .join(" · ");
        lines.push(
          `  - 《${b.title}》${b.author ? `（${b.author}）` : ""} [${b.format.toUpperCase()} · ${flags}]${b.currentChapter ? ` · ${b.currentChapter}` : ""}  ${b.relativePath}`,
        );
      }
      lines.push(
        "用法：/life books [list|import <本地路径>|pin <书名>|pause <书名>|resume <书名>|read [书名]]",
      );
      write(`${lines.join("\n")}\n`);
      return;
    }

    if (action === "import") {
      if (origin === "qq") {
        throw new Error("远程渠道不允许导入本机文件，请在本机命令行或主界面操作。");
      }
      if (!argRest) throw new Error("用法：/life books import <本地文件路径>");
      const imported = await engine.importBook({ sourcePath: argRest });
      write(
        `已导入《${imported.title}》${imported.author ? `（${imported.author}）` : ""} [${imported.format.toUpperCase()}] -> ${imported.relativePath}\n`,
      );
      return;
    }

    if (action === "pin") {
      if (!argRest) throw new Error("用法：/life books pin <书名或路径>");
      const target = findBook(argRest);
      if (!target) throw new Error(`书架中未找到：${argRest}`);
      const updated = await engine.updateBookState({
        relativePath: target.relativePath,
        priority: true,
      });
      write(`已将《${updated.title}》设为优先在读。\n`);
      return;
    }

    if (action === "pause" || action === "resume") {
      if (!argRest) throw new Error(`用法：/life books ${action} <书名或路径>`);
      const target = findBook(argRest);
      if (!target) throw new Error(`书架中未找到：${argRest}`);
      const updated = await engine.updateBookState({
        relativePath: target.relativePath,
        paused: action === "pause",
      });
      write(
        action === "pause"
          ? `已暂缓阅读《${updated.title}》。\n`
          : `已恢复阅读《${updated.title}》。\n`,
      );
      return;
    }

    if (action === "read") {
      const target = argRest ? findBook(argRest) : undefined;
      if (argRest && !target) throw new Error(`书架中未找到：${argRest}`);
      const result = await engine.readBookNow(
        target ? { relativePath: target.relativePath } : {},
      );
      if (result.activity) {
        write(
          `已完成一节阅读（${result.activity.status}）：${result.activity.summary}\n`,
        );
        return;
      }
      write(`未执行阅读：${result.skippedReason ?? "当前条件不满足"}\n`);
      return;
    }

    throw new Error(
      "用法：/life books [list|import <本地路径>|pin <书名>|pause <书名>|resume <书名>|read [书名]]",
    );
  }

  if (sub === "home") {
    const files = await engine.listHomeSpace();
    if (files.length === 0) {
      write("个人空间目录下还没有文件（可在 home/Books/ 放入 .md 或 .txt 书籍）。\n");
      return;
    }
    for (const file of files) {
      write(`${file.relativePath}\t${file.size} B\t${file.modifiedAt.slice(0, 19)}\n`);
    }
    return;
  }

  if (sub === "on") {
    await engine.updateSettings({ enabled: true });
    write("已开启自主生活循环。\n");
    return;
  }

  if (sub === "off") {
    await engine.updateSettings({ enabled: false });
    write("已关闭自主生活循环（纯本地状态查询仍可用）。\n");
    return;
  }

  if (sub === "tick") {
    const result = await engine.tick({ allowActivity: true });
    if (result.activity) {
      write(
        `已执行一轮：${LIFE_ACTIVITY_LABELS[result.activity.kind]}（${result.activity.status}）— ${result.activity.summary}${result.shared ? "（已轻分享）" : ""}\n`,
      );
      return;
    }
    write(
      `已完成状态更新（精力 ${result.state.energy.toFixed(2)}，心境 ${MOOD_LABELS[result.state.mood.current]}）${result.skippedReason ? `：${result.skippedReason}` : ""}。\n`,
    );
    return;
  }

  throw new Error("用法：/life [status|activities|goals|home|books|on|off|tick|web]");
}

/** /growth：查看成长与反思进度（兴趣、长期目标、作品、实证技能、周期反思）。 */
async function handleGrowthCommand(
  line: string,
  runtime: MessageHandlerRuntime,
  write: (text: string) => void,
): Promise<void> {
  const service = runtime.growthService;
  if (!service) {
    write("当前环境未开启成长与反思服务。\n");
    return;
  }

  const rest = line.slice("/growth".length).trim();
  const [sub = "status", arg = ""] = rest.split(/\s+/u);

  if (sub === "status") {
    const summary = await service.getSummary();
    write(
      [
        `兴趣：${summary.activeInterestsCount} 项活跃（共 ${summary.interestsCount} 项）`,
        `长期目标：${summary.activeGoalsCount} 项进行中，${summary.completedGoalsCount} 项已完成`,
        `个人作品：${summary.worksCount} 件；已验证技能：${summary.verifiedSkillsCount} 项`,
        `反思报告：${summary.reflectionsCount} 份${summary.lastReflectionAt ? `（最近：${summary.lastReflectionAt.slice(0, 19)}）` : ""}`,
        "",
        "用法：/growth [status|interests|goals|works|skills|sync|reflect <daily|weekly|monthly>]",
      ].join("\n") + "\n",
    );
    return;
  }

  if (sub === "interests") {
    const items = await service.listInterests();
    if (items.length === 0) {
      write("还没有兴趣演化记录。先执行 /growth sync 或积累一些自主活动。\n");
      return;
    }
    for (const item of items) {
      write(
        `${item.topic}\t${INTEREST_STAGE_LABELS[item.stage]}\t强度 ${item.strength.toFixed(2)}\t接触 ${item.engagementCount} 次\n`,
      );
    }
    return;
  }

  if (sub === "goals") {
    const goals = await service.listGoals();
    if (goals.length === 0) {
      write("还没有跨日长期目标。\n");
      return;
    }
    for (const goal of goals) {
      const done = goal.planSteps.filter((s) => s.status === "completed").length;
      write(
        `${goal.id.slice(0, 10)}\t${goal.status}\t${goal.title}（${done}/${goal.planSteps.length} 步）\n`,
      );
    }
    return;
  }

  if (sub === "works") {
    const works = await service.listWorks();
    if (works.length === 0) {
      write("还没有个人作品档案。\n");
      return;
    }
    for (const work of works) {
      write(
        `${work.title}\tv${work.version}\t${work.status}\t${work.filePath}\n`,
      );
    }
    return;
  }

  if (sub === "skills") {
    const skills = await service.listSkills();
    if (skills.length === 0) {
      write("还没有经过真实执行验证的技能。\n");
      return;
    }
    for (const skill of skills) {
      write(
        `${skill.name}\t${skill.category}\t实证 ${skill.verifiedExecutionCount} 次\n`,
      );
    }
    return;
  }

  if (sub === "sync") {
    const res = await service.syncFromLifeActivities();
    write(
      `已同步 ${res.syncedActivities} 条真实活动：兴趣跃迁 ${res.transitionedInterests} 项，技能更新 ${res.updatedSkills} 项，淡化 ${res.fadedTopics.length} 项，停滞暂停目标 ${res.pausedGoalIds.length} 项。\n`,
    );
    return;
  }

  if (sub === "reflect") {
    const period: ReflectionPeriod =
      arg === "weekly" || arg === "monthly" ? arg : "daily";
    const report = await service.runReflection(period, { force: true });
    write(
      `已完成 ${report.periodKey} ${REFLECTION_PERIOD_LABELS[period]}${report.usedApi ? "" : "（纯本地汇总）"}：\n${report.summary}${report.outputFile ? `\n产物：${report.outputFile}` : ""}\n`,
    );
    return;
  }

  throw new Error(
    "用法：/growth [status|interests|goals|works|skills|sync|reflect <daily|weekly|monthly>]",
  );
}

/** 处理 /relations（或 /social）：多维人际关系、主动联系许可与停聊管理。 */
async function handleRelationsCommand(
  line: string,
  runtime: MessageHandlerRuntime,
  write: (text: string) => void,
): Promise<void> {
  const service = runtime.relationshipService;
  if (!service) {
    write("当前环境未启用人际关系服务。\n");
    return;
  }

  const rawRest = line.startsWith("/social")
    ? line.slice("/social".length).trim()
    : line.slice("/relations".length).trim();
  const sep = rawRest.search(/\s/u);
  const sub = sep < 0 ? rawRest : rawRest.slice(0, sep);
  const arg = sep < 0 ? "" : rawRest.slice(sep).trim();

  if (!sub || sub === "list") {
    const [profiles, settings] = await Promise.all([
      service.listProfiles(),
      service.getSettings(),
    ]);
    const lines = [
      `社交总开关：${settings.enabled ? "开启" : "关闭"}；免打扰：${settings.defaultDnd.enabled ? `${settings.defaultDnd.startHour}:00–${settings.defaultDnd.endHour}:00` : "关闭"}；全局每日上限：${settings.globalMaxProactivePerDay} 条`,
    ];
    if (profiles.length === 0) {
      lines.push("还没有任何人物档案。用 /relations add <名称> [--qq <openid>] 新增。");
    } else {
      for (const p of profiles) {
        const consent =
          p.proactiveConsent === "granted"
            ? "已同意"
            : p.proactiveConsent === "revoked"
              ? "已撤回"
              : "未开启";
        const stop = p.stopChat.active ? " · 停聊中" : "";
        const ids = p.identities.map((i) => `${i.channel}:${i.externalId}`).join(", ") || "未绑定";
        lines.push(
          `- [${p.id}] ${p.displayName}（${p.role === "owner" ? "绑定人" : "联系人"} · ${consent}${stop}）｜${ids}｜熟悉 ${p.metrics.familiarity.toFixed(2)} 信任 ${p.metrics.trust.toFixed(2)}`,
        );
      }
    }
    write(`${lines.join("\n")}\n`);
    return;
  }

  if (sub === "show") {
    if (!arg) throw new Error("用法：/relations show <personId>");
    const detail = await service.getPersonDetail(arg, { interactionLimit: 10 });
    if (!detail) throw new Error(`找不到人物档案：${arg}`);
    const p = detail.person;
    const lines = [
      `人物：${p.displayName}（${p.id}，${p.role === "owner" ? "绑定人" : "联系人"}）`,
      `关系：${summarizeRelationshipMetrics(p.metrics)}`,
      `主动联系许可：${p.proactiveConsent}；停聊：${p.stopChat.active ? "生效中" : "否"}；AI 身份披露：${p.aiIdentityDisclosed ? "已披露" : "未披露"}`,
      `外部身份：${p.identities.map((i) => `${i.channel}:${i.externalId}`).join("、") || "无"}`,
      `共同话题：${p.sharedTopics.join("、") || "无"}`,
      `互动边界：${p.boundaries.join("；") || "无"}`,
      `今日主动联系：${p.outreachStats.sentToday}/${p.frequencyLimit.maxProactivePerDay}；累计互动：${p.outreachStats.totalInteractions}`,
    ];
    if (detail.possibleDuplicateNickname) {
      lines.push("提示：存在同名人物档案，已严格按独立 ID 隔离。");
    }
    write(`${lines.join("\n")}\n`);
    return;
  }

  if (sub === "add") {
    const qqMatch = /\s--qq\s+(\S+)/u.exec(` ${arg}`);
    const qqOpenid = qqMatch?.[1];
    const displayName = arg.replace(/\s*--qq\s+\S+/u, "").trim();
    if (!displayName) throw new Error("用法：/relations add <名称> [--qq <openid>]");
    const result = await service.createPerson({
      displayName,
      ...(qqOpenid ? { qqOpenid } : {}),
      role: "contact",
      consentSource: "cli",
    });
    write(
      `已创建独立人物档案：${result.person.displayName}（${result.person.id}）${result.possibleDuplicateNickname ? "，注意存在同名档案，已独立隔离。" : "。"}\n`,
    );
    return;
  }

  if (sub === "consent") {
    const parts = arg.split(/\s+/u).filter(Boolean);
    const id = parts[0];
    const action = parts[1];
    if (!id || (action !== "grant" && action !== "revoke" && action !== "deny")) {
      throw new Error("用法：/relations consent <personId> <grant|revoke|deny>");
    }
    const status =
      action === "grant" ? "granted" : action === "revoke" ? "revoked" : "denied";
    const updated = await service.setConsent(id, status, { source: "cli" });
    write(`已更新 ${updated.displayName} 的主动联系许可为：${status}。\n`);
    return;
  }

  if (sub === "stop") {
    const parts = arg.split(/\s+/u).filter(Boolean);
    const id = parts[0];
    const mode = parts[1];
    const reason = parts.slice(2).join(" ").trim() || undefined;
    if (!id || (mode !== "on" && mode !== "off" && mode !== "24h")) {
      throw new Error("用法：/relations stop <personId> <on|off|24h> [原因]");
    }
    const updated = await service.setStopChat(
      id,
      mode !== "off",
      mode === "24h"
        ? { durationMs: 24 * 3_600_000, ...(reason ? { reason } : {}) }
        : reason
          ? { reason }
          : {},
    );
    write(
      updated.stopChat.active
        ? `已开启 ${updated.displayName} 的停聊保护。\n`
        : `已解除 ${updated.displayName} 的停聊状态。\n`,
    );
    return;
  }

  if (sub === "boundary") {
    const firstSep = arg.search(/\s/u);
    if (firstSep < 0) {
      throw new Error("用法：/relations boundary <personId> <边界内容>");
    }
    const id = arg.slice(0, firstSep);
    const text = arg.slice(firstSep).trim();
    const existing = await service.getProfile(id);
    if (!existing) throw new Error(`找不到人物档案：${id}`);
    const updated = await service.updatePerson(id, {
      boundaries: [...existing.boundaries, text],
    });
    write(`已为 ${updated.displayName} 记录互动边界。\n`);
    return;
  }

  if (sub === "outreach") {
    const firstSep = arg.search(/\s/u);
    if (firstSep < 0) {
      throw new Error("用法：/relations outreach <personId> <消息内容>");
    }
    const id = arg.slice(0, firstSep);
    const text = arg.slice(firstSep).trim();
    const result = await service.sendProactiveOutreach({
      personId: id,
      text,
      manual: true,
    });
    if (!result.sent) {
      write(`未发送：${result.blockedReason ?? result.reasonCode ?? "不满足发送条件"}\n`);
      return;
    }
    write(`已发送（${result.channel}）：${result.text}\n`);
    return;
  }

  if (sub === "audit") {
    const limit = arg ? Number.parseInt(arg, 10) : 15;
    const records = await service.listAudits({
      limit: Number.isInteger(limit) && limit > 0 ? limit : 15,
    });
    if (records.length === 0) {
      write("还没有人际与社交审计记录。\n");
      return;
    }
    write(
      records.map((r) => `- ${r.at} [${r.kind}] ${r.summary}`).join("\n") + "\n",
    );
    return;
  }

  if (sub === "metrics") {
    if (!arg) throw new Error("用法：/relations metrics <personId>");
    const person = await service.getProfile(arg);
    if (!person) throw new Error(`找不到人物档案：${arg}`);
    write(
      RELATIONSHIP_METRIC_KEYS.map(
        (key) => `${RELATIONSHIP_METRIC_LABELS[key]}：${person.metrics[key].toFixed(2)}`,
      ).join("\n") + "\n",
    );
    return;
  }

  throw new Error(
    "用法：/relations [list|show|add|consent|stop|boundary|outreach|audit|metrics]",
  );
}

/** 处理 /media（或 /multimodal）：图片/OCR 与音频本地元信息感知。 */
async function handleMediaCommand(
  line: string,
  runtime: MessageHandlerRuntime,
  write: (text: string) => void,
): Promise<void> {
  const rest = line.startsWith("/multimodal")
    ? line.slice("/multimodal".length).trim()
    : line.slice("/media".length).trim();
  const tokens = rest.split(/\s+/u).filter(Boolean);
  const sub = tokens[0] ?? "status";
  const service = runtime.multimodalService;
  if (!service) {
    throw new Error("当前环境未开启多模态能力。");
  }

  if (sub === "status") {
    const snap = await service.getSnapshot();
    write(
      [
        `多模态状态：图片外发 ${snap.settings.visionOutboundEnabled ? "开启" : "关闭"}，音频外发 ${snap.settings.audioOutboundEnabled ? "开启" : "关闭"}`,
        `语音能力：转写 ${snap.sttAvailable ? "可用" : "未接入"}，本地朗读 ${snap.ttsAvailable ? "可用" : "不可用"}`,
        `最近观察记录：${snap.recentObservations.length} 条`,
      ].join("\n") + "\n",
    );
    return;
  }

  if (sub === "image") {
    const relPath = tokens[1];
    if (!relPath) {
      throw new Error("用法：/media image <相对Pictures路径> [--ocr] [--local-only]");
    }
    const useOcr = tokens.includes("--ocr");
    const localOnly = tokens.includes("--local-only");
    const record = await service.inspectImage({
      source: "home",
      relativePath: relPath,
      mode: localOnly ? "metadata_only" : useOcr ? "vision_ocr" : "vision_describe",
      privacy: localOnly ? "local_only" : "private",
      channel: "cli",
    });
    write(
      [
        `[图片] ${record.fileName}（${record.metadata.format}${record.metadata.width ? ` ${record.metadata.width}x${record.metadata.height}` : ""}）`,
        `云端调用：${record.usedCloudApi ? "是" : "否（仅本地）"}`,
        `摘要：${record.summary}`,
        ...(record.extractedText ? [`提取文字：\n${record.extractedText}`] : []),
      ].join("\n") + "\n",
    );
    return;
  }

  if (sub === "audio") {
    const relPath = tokens[1];
    if (!relPath) {
      throw new Error("用法：/media audio <相对Music路径> [--transcribe] [--local-only]");
    }
    const transcribe = tokens.includes("--transcribe");
    const localOnly = tokens.includes("--local-only");
    const record = await service.inspectAudio({
      source: "home",
      relativePath: relPath,
      mode: transcribe ? "audio_transcribe" : "metadata_only",
      privacy: localOnly ? "local_only" : "private",
      channel: "cli",
    });
    write(
      [
        `[音频] ${record.fileName}（${record.metadata.format}）`,
        `摘要：${record.summary}`,
        ...(record.transcript ? [`转写：\n${record.transcript}`] : []),
      ].join("\n") + "\n",
    );
    return;
  }

  throw new Error("用法：/media [status|image|audio]");
}

/** 处理 /body：受控电脑空间开放目录与只读查看。 */
async function handleBodyCommand(
  line: string,
  runtime: MessageHandlerRuntime,
  write: (text: string) => void,
): Promise<void> {
  const rest = line.slice("/body".length).trim();
  const tokens = rest.split(/\s+/u).filter(Boolean);
  const sub = tokens[0] ?? "status";
  const service = runtime.multimodalService;
  if (!service) {
    throw new Error("当前环境未开启受控电脑空间能力。");
  }

  if (sub === "status") {
    const snap = await service.getSnapshot();
    const caps = Object.entries(snap.settings.capabilities)
      .map(([k, v]) => `${k}=${v ? "开" : "关"}`)
      .join("，");
    write(
      [
        `受控电脑空间：${snap.settings.bodyEnabled ? "开启" : "关闭"}（急停：${snap.paused ? "暂停中" : "正常"}）`,
        `能力开关：${caps}`,
        `已开放目录：${snap.settings.authorizedRoots.length} 个`,
        `最近回执：${snap.recentReceipts.length} 条`,
      ].join("\n") + "\n",
    );
    return;
  }

  if (sub === "roots") {
    const snap = await service.getSnapshot();
    if (snap.settings.authorizedRoots.length === 0) {
      write("还没有登记受控开放目录。\n");
      return;
    }
    write(
      snap.settings.authorizedRoots
        .map((r) => `- ${r.id} | ${r.label} | ${r.permission} | ${r.path}`)
        .join("\n") + "\n",
    );
    return;
  }

  if (sub === "enable" || sub === "disable") {
    const next = await service.updateSettings({ bodyEnabled: sub === "enable" });
    write(`受控电脑空间已${next.bodyEnabled ? "开启" : "关闭"}。\n`);
    return;
  }

  if (sub === "list") {
    const rootId = tokens[1];
    if (!rootId) throw new Error("用法：/body list <rootId> [subpath]");
    const receipt = await service.executeBodyAction({
      action: {
        kind: "workspace.list",
        rootId,
        ...(tokens[2] ? { subpath: tokens[2] } : {}),
      },
      confirm: false,
    });
    write(`${receipt.summary}\n${receipt.outputPreview ? `${receipt.outputPreview}\n` : ""}`);
    return;
  }

  if (sub === "read") {
    const rootId = tokens[1];
    const relPath = tokens[2];
    if (!rootId || !relPath) throw new Error("用法：/body read <rootId> <relPath>");
    const receipt = await service.executeBodyAction({
      action: {
        kind: "workspace.read_text",
        rootId,
        relativePath: relPath,
      },
      confirm: false,
    });
    write(`${receipt.summary}\n${receipt.outputPreview ? `${receipt.outputPreview}\n` : ""}`);
    return;
  }

  if (sub === "audit") {
    const audits = await service.listAudits(20);
    if (audits.length === 0) {
      write("还没有受控空间审计记录。\n");
      return;
    }
    write(audits.map((a) => `- ${a.at} [${a.kind}] ${a.summary}`).join("\n") + "\n");
    return;
  }

  throw new Error("用法：/body [status|roots|enable|disable|list|read|audit]");
}

const BROWSE_READ_DISPLAY_LIMIT = 2_000;
const BROWSE_LINKS_DISPLAY_LIMIT = 30;

/**
 * 解析命令行中的正整数参数（支持 --flag value 与 --flag=value）。
 */
function parsePositiveIntOption(raw: string, flagName: string): number {
  if (!/^\d+$/u.test(raw.trim())) {
    throw new Error(`参数 ${flagName} 必须是正整数`);
  }
  const value = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`参数 ${flagName} 必须是正整数`);
  }
  return value;
}

/**
 * 处理 /browse（别名 /explore）：只读网页检查、正文阅读、链接/订阅源解析与检索。
 * 不改动既有 /web 主界面控制命令；不接受 endpoint/apiKey/allowProxyFakeIp 等安全覆盖参数。
 */
async function handleBrowseCommand(
  line: string,
  runtime: MessageHandlerRuntime,
  write: (text: string) => void,
  origin: MessageOrigin | undefined,
): Promise<void> {
  const service = runtime.webExplorerService;
  if (!service) {
    throw new Error("当前环境未开启网页阅读与检索能力。");
  }

  const rest = line.startsWith("/explore")
    ? line.slice("/explore".length).trim()
    : line.slice("/browse".length).trim();
  const tokens = rest ? rest.split(/\s+/u).filter(Boolean) : [];
  const sub = tokens[0] ?? "status";
  const args = tokens.slice(1);
  const channel = origin ?? "cli";

  if (sub === "status") {
    if (args.length > 0) {
      throw new Error("用法：/browse status");
    }
    const status = await service.getStatus();
    const searchLine = status.searchConfigured
      ? `已配置（${status.searchProvider ?? "未知"}）`
      : `未配置${status.searchConfigError ? `（${status.searchConfigError}）` : ""}`;
    write(
      [
        `网页阅读状态：${status.paused ? "已急停" : "正常"}`,
        `预算水位：${status.waterline ?? "未接入"}`,
        `磁盘缓存：${status.cacheEnabled ? `开启（${status.cacheDir ?? "未设置目录"}）` : "关闭"}`,
        `TUN Fake-IP 放行：${status.allowProxyFakeIp ? "开启" : "关闭"}`,
        `搜索源：${searchLine}`,
        `计数：检查 ${status.counters.inspect} / 阅读 ${status.counters.read} / 链接 ${status.counters.links} / 订阅 ${status.counters.feed} / 搜索 ${status.counters.search}`,
        `拦截：急停 ${status.counters.blockedByPause} / 预算 ${status.counters.blockedByBudget}`,
      ].join("\n") + "\n",
    );
    return;
  }

  if (sub === "inspect") {
    const url = args[0];
    if (!url || url.startsWith("-") || args.length > 1) {
      throw new Error("用法：/browse inspect <url>");
    }
    const result = await service.inspectUrl(url, {
      initiator: "user",
      channel,
    });
    write(
      [
        `检查通过：${result.normalizedUrl}`,
        `主机名：${result.hostname}${result.port ? `:${result.port}` : ""}`,
        `解析地址：${result.resolvedAddresses.join(", ") || "无"}`,
      ].join("\n") + "\n",
    );
    return;
  }

  if (sub === "read") {
    let url: string | undefined;
    let maxChars: number | undefined;
    let skipCache = false;

    for (let i = 0; i < args.length; i += 1) {
      const token = args[i]!;
      if (token === "--skip-cache") {
        skipCache = true;
        continue;
      }
      if (token === "--max-chars") {
        const next = args[++i];
        if (!next) {
          throw new Error("参数 --max-chars 缺少正整数取值");
        }
        maxChars = parsePositiveIntOption(next, "--max-chars");
        continue;
      }
      if (token.startsWith("--max-chars=")) {
        maxChars = parsePositiveIntOption(
          token.slice("--max-chars=".length),
          "--max-chars",
        );
        continue;
      }
      if (token.startsWith("-")) {
        throw new Error(`未知参数：${token}\n用法：/browse read <url> [--max-chars <正整数>] [--skip-cache]`);
      }
      if (url !== undefined) {
        throw new Error("用法：/browse read <url> [--max-chars <正整数>] [--skip-cache]");
      }
      url = token;
    }

    if (!url) {
      throw new Error("用法：/browse read <url> [--max-chars <正整数>] [--skip-cache]");
    }

    const result = await service.readPage(url, {
      ...(maxChars === undefined ? {} : { maxChars }),
      ...(skipCache ? { skipCache: true } : {}),
      initiator: "user",
      channel,
    });
    const shouldClip =
      maxChars === undefined && result.text.length > BROWSE_READ_DISPLAY_LIMIT;
    const body = shouldClip
      ? `${result.text.slice(0, BROWSE_READ_DISPLAY_LIMIT)}…\n（已截断展示，共 ${result.text.length} 字，可用 --max-chars 指定读取长度）`
      : result.text;
    write(
      [
        `标题：${result.title || "未命名页面"}`,
        `地址：${result.finalUrl}`,
        `状态：HTTP ${result.statusCode} | ${result.contentType} | ${result.fromCache ? "缓存命中" : "实时抓取"}`,
        "",
        body,
      ].join("\n") + "\n",
    );
    return;
  }

  if (sub === "links") {
    let url: string | undefined;
    let sameOriginOnly = false;
    for (const token of args) {
      if (token === "--same-origin") {
        sameOriginOnly = true;
        continue;
      }
      if (token.startsWith("-")) {
        throw new Error(`未知参数：${token}\n用法：/browse links <url> [--same-origin]`);
      }
      if (url !== undefined) {
        throw new Error("用法：/browse links <url> [--same-origin]");
      }
      url = token;
    }
    if (!url) {
      throw new Error("用法：/browse links <url> [--same-origin]");
    }
    const result = await service.extractLinks(url, {
      ...(sameOriginOnly ? { sameOriginOnly: true } : {}),
      initiator: "user",
      channel,
    });
    const visible = result.links.slice(0, BROWSE_LINKS_DISPLAY_LIMIT);
    const lines = [
      `地址：${result.finalUrl}`,
      `共提取 ${result.total} 条链接${sameOriginOnly ? "（仅同源）" : ""}：`,
      ...visible.map(
        (link, idx) =>
          `${idx + 1}. ${link.text ? `${link.text} — ` : ""}${link.href}`,
      ),
    ];
    if (result.total > visible.length) {
      lines.push(`……其余 ${result.total - visible.length} 条未展开`);
    }
    write(`${lines.join("\n")}\n`);
    return;
  }

  if (sub === "feed") {
    let url: string | undefined;
    let limit: number | undefined;
    for (let i = 0; i < args.length; i += 1) {
      const token = args[i]!;
      if (token === "--limit") {
        const next = args[++i];
        if (!next) {
          throw new Error("参数 --limit 缺少正整数取值");
        }
        limit = parsePositiveIntOption(next, "--limit");
        continue;
      }
      if (token.startsWith("--limit=")) {
        limit = parsePositiveIntOption(
          token.slice("--limit=".length),
          "--limit",
        );
        continue;
      }
      if (token.startsWith("-")) {
        throw new Error(`未知参数：${token}\n用法：/browse feed <url> [--limit <正整数>]`);
      }
      if (url !== undefined) {
        throw new Error("用法：/browse feed <url> [--limit <正整数>]");
      }
      url = token;
    }
    if (!url) {
      throw new Error("用法：/browse feed <url> [--limit <正整数>]");
    }
    const result = await service.readFeed(url, {
      ...(limit === undefined ? {} : { limit }),
      initiator: "user",
      channel,
    });
    const lines = [
      `订阅源：${result.feedTitle || "未命名订阅"}（${result.feedFormat.toUpperCase()}）`,
      `地址：${result.finalUrl}`,
      `条目：${result.items.length} 条`,
      ...result.items.map(
        (item, idx) =>
          `${idx + 1}. ${item.title}${item.publishedAt ? `（${item.publishedAt}）` : ""}\n   ${item.url}`,
      ),
    ];
    write(`${lines.join("\n")}\n`);
    return;
  }

  if (sub === "search") {
    const queryParts: string[] = [];
    let limit: number | undefined;
    let language: string | undefined;
    for (let i = 0; i < args.length; i += 1) {
      const token = args[i]!;
      if (token === "--limit") {
        const next = args[++i];
        if (!next) {
          throw new Error("参数 --limit 缺少正整数取值");
        }
        limit = parsePositiveIntOption(next, "--limit");
        continue;
      }
      if (token.startsWith("--limit=")) {
        limit = parsePositiveIntOption(
          token.slice("--limit=".length),
          "--limit",
        );
        continue;
      }
      if (token === "--lang") {
        const next = args[++i];
        if (!next || !next.trim()) {
          throw new Error("参数 --lang 缺少语言代码");
        }
        language = next.trim();
        continue;
      }
      if (token.startsWith("--lang=")) {
        const value = token.slice("--lang=".length).trim();
        if (!value) {
          throw new Error("参数 --lang 缺少语言代码");
        }
        language = value;
        continue;
      }
      if (token.startsWith("-")) {
        throw new Error(`未知参数：${token}\n用法：/browse search <关键词> [--limit <正整数>] [--lang <代码>]`);
      }
      queryParts.push(token);
    }

    const query = queryParts.join(" ").trim();
    if (!query) {
      throw new Error("用法：/browse search <关键词> [--limit <正整数>] [--lang <代码>]");
    }
    const result = await service.search(query, {
      ...(limit === undefined ? {} : { limit }),
      ...(language === undefined ? {} : { language }),
      initiator: "user",
      channel,
    });
    const lines = [
      `搜索源：${result.provider} | 关键词：${result.query} | 命中 ${result.items.length} 条`,
      ...result.items.map(
        (item) =>
          `${item.rank}. ${item.title}\n   ${item.url}${item.snippet ? `\n   ${item.snippet}` : ""}`,
      ),
    ];
    write(`${lines.join("\n")}\n`);
    return;
  }

  throw new Error("用法：/browse [status|inspect|read|links|feed|search]");
}

/**
 * 处理 /desktop：只读强绑定桌面感知命令（严格禁止外部联系人会话调用）。
 */
async function handleDesktopCommand(
  line: string,
  runtime: MessageHandlerRuntime,
  write: (text: string) => void,
  options: HandleMessageOptions,
): Promise<void> {
  // 私号与外部联系人硬隔离：复用权威关系角色判定，放行绑定主人动态 personId，硬拒绝外部联系人
  const isExternalBySession =
    options.sessionId !== undefined &&
    options.sessionId.startsWith("person-chat:");
  const isExternalByRole =
    runtime.relationshipService !== undefined
      ? await isExternalContactPerson(runtime, options.personId)
      : options.personId !== undefined && options.personId !== "owner";
  if (isExternalBySession || isExternalByRole) {
    write("权限拒绝：外部联系人会话不允许访问宿主机桌面感知能力。\n");
    return;
  }

  const service = runtime.desktopObserverService;
  if (!service) {
    throw new Error("当前环境未接入只读桌面感知服务。");
  }

  const rest = line.slice("/desktop".length).trim();
  const tokens = rest ? rest.split(/\s+/u).filter(Boolean) : [];
  const sub = tokens[0] ?? "status";
  const args = tokens.slice(1);

  if (sub === "status") {
    const snap = await service.getSnapshot();
    const lines = [
      `桌面感知状态：${snap.paused ? "已急停" : "就绪"} | 轮询：${snap.settings.pollingEnabled ? (snap.pollingActive ? "运行中" : "已启用未启动") : "关闭"}（${snap.settings.pollIntervalMs}ms）`,
      `视觉外发：${snap.settings.visionOutboundEnabled ? "开启" : "关闭"} | OCR 粗筛：${snap.settings.ocrPreScreenEnabled ? "开启" : "关闭"}（${snap.settings.ocrLanguage}, ${snap.settings.ocrScaleFactor}x） | visionMaxTokens：${snap.settings.visionMaxTokens}`,
      `注入对话：${snap.settings.injectToPrompt ? "开启" : "关闭"} | 变化轻通知：${snap.settings.notifyOnChange ? "开启" : "关闭"}（冷却 ${snap.settings.notifyCooldownMs}ms，已投递 ${snap.counters.notificationsDelivered}）`,
      `已绑定窗口：${snap.bindings.length} 个 | 累计：截图 ${snap.counters.captures} / 无变化跳过 ${snap.counters.unchangedSkipped} / OCR 跳过 ${snap.counters.ocrSkipped} / 视觉调用 ${snap.counters.visionCalls} / 截断 ${snap.counters.visionTruncated}`,
    ];
    for (const b of snap.bindings) {
      lines.push(
        `  - ${b.id} | ${b.label} | ${b.processNameSnapshot} ${b.target.hwnd} pid=${b.target.pid} | 状态=${b.health} | 启用=${b.enabled ? "是" : "否"} | 隐私=${b.privacy}`,
      );
    }
    write(`${lines.join("\n")}\n`);
    return;
  }

  if (sub === "windows") {
    const processName = args[0]?.trim() || undefined;
    const res = await service.listWindows(
      processName ? { processName } : undefined,
    );
    if (res.windows.length === 0) {
      write("未匹配到可见顶层窗口。\n");
      return;
    }
    const lines = [
      `顶层窗口（共 ${res.total} 个，仅只读元信息，不截图）：`,
      ...res.windows.map(
        (w) =>
          `  - ${w.hwnd} | pid=${w.pid} | start=${w.processStartTime} | ${w.processName} | ${w.state} | ${w.bounds.width}x${w.bounds.height} | ${w.title || "(无标题)"}`,
      ),
    ];
    write(`${lines.join("\n")}\n`);
    return;
  }

  if (sub === "bind") {
    const label = args[0];
    if (!label || label.startsWith("--")) {
      throw new Error(
        "用法：/desktop bind <标签> --hwnd <hex> --pid <int> --start <filetime> [--crop <x,y,w,h>] [--mode <chat|general>] [--local-only] --confirm",
      );
    }
    let hwnd: string | undefined;
    let pid: number | undefined;
    let processStartTime: string | undefined;
    let cropRaw: string | undefined;
    let readingMode: "chat_transcript" | "general_screen" = "chat_transcript";
    let privacy: "private" | "local_only" = "private";
    let confirm = false;

    for (let i = 1; i < args.length; i += 1) {
      const token = args[i];
      if (token === "--hwnd") {
        hwnd = args[++i];
      } else if (token === "--pid") {
        pid = Number.parseInt(args[++i] ?? "", 10);
      } else if (token === "--start") {
        processStartTime = args[++i];
      } else if (token === "--crop") {
        cropRaw = args[++i];
      } else if (token === "--mode") {
        const modeVal = args[++i];
        if (modeVal === "general" || modeVal === "general_screen") {
          readingMode = "general_screen";
        } else if (modeVal === "chat" || modeVal === "chat_transcript") {
          readingMode = "chat_transcript";
        } else {
          throw new Error(
            `无效的 --mode 参数：${modeVal ?? "(空)"}（可选：chat|chat_transcript|general|general_screen）`,
          );
        }
      } else if (token === "--local-only") {
        privacy = "local_only";
      } else if (token === "--confirm") {
        confirm = true;
      } else {
        throw new Error(`未知参数：${token}`);
      }
    }

    if (!hwnd || !Number.isInteger(pid) || !pid || pid <= 0 || !processStartTime) {
      throw new Error(
        "必须完整提供 --hwnd、--pid 与 --start 三元组以防止多实例串号。",
      );
    }
    let crop:
      | {
          readonly unit: "normalized";
          readonly x: number;
          readonly y: number;
          readonly width: number;
          readonly height: number;
        }
      | undefined;
    if (cropRaw) {
      const parts = cropRaw.split(",").map((s) => Number(s.trim()));
      if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
        throw new Error("--crop 必须是 4 个逗号分隔归一化数值 x,y,w,h");
      }
      crop = {
        unit: "normalized",
        x: parts[0] as number,
        y: parts[1] as number,
        width: parts[2] as number,
        height: parts[3] as number,
      };
    }

    const created = await service.bindWindow({
      label,
      target: { hwnd, pid, processStartTime },
      ...(crop === undefined ? {} : { crop }),
      readingMode,
      privacy,
      confirm,
    });
    write(
      `已绑定桌面窗口：${created.id}（${created.label} | ${created.processNameSnapshot} ${created.target.hwnd} pid=${created.target.pid}）\n`,
    );
    return;
  }

  if (sub === "unbind") {
    const bindingId = args[0];
    if (!bindingId) {
      throw new Error("用法：/desktop unbind <bindingId>");
    }
    const removed = await service.removeBinding(bindingId);
    write(removed ? `已解绑：${bindingId}\n` : `未找到绑定：${bindingId}\n`);
    return;
  }

  if (sub === "observe") {
    const bindingId = args[0];
    if (!bindingId) {
      throw new Error("用法：/desktop observe <bindingId> [--force-vision]");
    }
    const forceVision = args.includes("--force-vision");
    const rec = await service.observeBinding(bindingId, {
      initiator: "user",
      forceVision,
      channel: options.origin ?? "cli",
    });
    const summaryLine =
      rec.visionAnalysis?.summary ??
      rec.diagnostic ??
      (rec.ocrNormalizedText
        ? `OCR 粗筛：${rec.ocrNormalizedText.slice(0, 120)}`
        : "无变化");
    write(
      `观测结果：${rec.status} | 变化=${rec.changed ? "是" : "否"} | 云端API=${rec.usedCloudApi ? "是" : "否"}\n${summaryLine}\n`,
    );
    return;
  }

  if (sub === "settings") {
    const patch: {
      visionOutboundEnabled?: boolean;
      ocrPreScreenEnabled?: boolean;
      visionMaxTokens?: number;
      injectToPrompt?: boolean;
      notifyOnChange?: boolean;
      notifyCooldownMs?: number;
      pollingEnabled?: boolean;
      pollIntervalMs?: number;
    } = {};
    for (let i = 0; i < args.length; i += 1) {
      const token = args[i];
      if (token === "--vision-outbound") {
        patch.visionOutboundEnabled = parseStrictToggleArg(
          args[++i],
          "--vision-outbound",
        );
      } else if (token === "--ocr-prescreen") {
        patch.ocrPreScreenEnabled = parseStrictToggleArg(
          args[++i],
          "--ocr-prescreen",
        );
      } else if (token === "--vision-max-tokens") {
        const rawTokens = args[++i];
        if (!rawTokens || !/^\d+$/u.test(rawTokens)) {
          throw new Error(
            `参数 --vision-max-tokens 必须是整数，收到：${rawTokens ?? "(空)"}`,
          );
        }
        patch.visionMaxTokens = Number.parseInt(rawTokens, 10);
      } else if (token === "--inject-prompt") {
        patch.injectToPrompt = parseStrictToggleArg(
          args[++i],
          "--inject-prompt",
        );
      } else if (token === "--notify") {
        patch.notifyOnChange = parseStrictToggleArg(args[++i], "--notify");
      } else if (token === "--notify-cooldown") {
        const rawMs = args[++i];
        if (!rawMs || !/^\d+$/u.test(rawMs)) {
          throw new Error(
            `参数 --notify-cooldown 必须是整数毫秒，收到：${rawMs ?? "(空)"}`,
          );
        }
        patch.notifyCooldownMs = Number.parseInt(rawMs, 10);
      } else if (token === "--polling") {
        patch.pollingEnabled = parseStrictToggleArg(args[++i], "--polling");
      } else if (token === "--poll-interval") {
        const rawMs = args[++i];
        if (!rawMs || !/^\d+$/u.test(rawMs)) {
          throw new Error(
            `参数 --poll-interval 必须是整数毫秒，收到：${rawMs ?? "(空)"}`,
          );
        }
        patch.pollIntervalMs = Number.parseInt(rawMs, 10);
      } else {
        throw new Error(`未知参数：${token}`);
      }
    }
    const next = await service.updateSettings(patch);
    write(
      `已更新桌面感知设置：视觉外发=${next.visionOutboundEnabled ? "开启" : "关闭"} | OCR 粗筛=${next.ocrPreScreenEnabled ? "开启" : "关闭"} | visionMaxTokens=${next.visionMaxTokens} | 注入对话=${next.injectToPrompt ? "开启" : "关闭"} | 变化轻通知=${next.notifyOnChange ? "开启" : "关闭"}（冷却 ${next.notifyCooldownMs}ms） | 轮询=${next.pollingEnabled ? "开启" : "关闭"}（${next.pollIntervalMs}ms）\n`,
    );
    return;
  }

  if (sub === "uia") {
    const bindingId = args[0];
    if (!bindingId) {
      throw new Error("用法：/desktop uia <bindingId> [--depth <int>] [--nodes <int>]");
    }
    let maxDepth: number | undefined;
    let maxNodes: number | undefined;
    for (let i = 1; i < args.length; i += 1) {
      const token = args[i];
      if (token === "--depth") {
        const rawDepth = args[++i];
        if (!rawDepth || !/^\d+$/u.test(rawDepth)) {
          throw new Error(`参数 --depth 必须是非负整数，收到：${rawDepth ?? "(空)"}`);
        }
        maxDepth = Number.parseInt(rawDepth, 10);
      } else if (token === "--nodes") {
        const rawNodes = args[++i];
        if (!rawNodes || !/^\d+$/u.test(rawNodes)) {
          throw new Error(`参数 --nodes 必须是正整数，收到：${rawNodes ?? "(空)"}`);
        }
        maxNodes = Number.parseInt(rawNodes, 10);
      } else {
        throw new Error(`未知参数：${token}`);
      }
    }
    const tree = await service.inspectUiaTree(bindingId, {
      ...(maxDepth === undefined ? {} : { maxDepth }),
      ...(maxNodes === undefined ? {} : { maxNodes }),
    });
    write(
      `UIA 只读树：节点=${tree.nodeCount}${tree.truncated ? "（已截断）" : ""} | 根节点=${tree.root.controlType} "${tree.root.name}"\n`,
    );
    return;
  }

  throw new Error(
    "用法：/desktop [status|windows|bind|unbind|observe|settings|uia]",
  );
}

/**
 * 处理 /qqwin：强绑定普通 QQ 测试小号窗口的受控私聊命令（默认全关、硬拒远程与外部联系人）。
 */
async function handleQqWinCommand(
  line: string,
  runtime: MessageHandlerRuntime,
  write: (text: string) => void,
  options: HandleMessageOptions,
): Promise<void> {
  const isExternalBySession =
    options.sessionId !== undefined &&
    options.sessionId.startsWith("person-chat:");
  const isExternalByRole =
    runtime.relationshipService !== undefined
      ? await isExternalContactPerson(runtime, options.personId)
      : options.personId !== undefined && options.personId !== "owner";
  if (isExternalBySession || isExternalByRole) {
    write("权限拒绝：外部联系人会话不允许访问 QQ 窗口私聊桥接。\n");
    return;
  }
  if (options.origin === "qq") {
    write("安全限制：QQ 窗口私聊配置仅支持在本机 CLI 或主界面执行。\n");
    return;
  }

  const service = runtime.qqWindowBridgeService;
  if (!service) {
    throw new Error("当前环境未接入 QQ 窗口私聊桥接服务。");
  }

  const rest = line.slice("/qqwin".length).trim();
  const tokens = tokenizeGuiCommandArgs(rest);
  const sub = tokens[0] ?? "status";
  const args = tokens.slice(1);

  if (sub === "status") {
    const snap = await service.getSnapshot();
    const lines = [
      `QQ 窗口私聊状态：${snap.paused ? "已急停" : "就绪"} | 总开关：${snap.settings.enabled ? "开启" : "关闭"} | 轮询：${snap.settings.pollingEnabled ? (snap.pollingActive ? "运行中" : "待启动") : "关闭"}（${snap.settings.pollIntervalMs}ms）`,
      `焦点策略：${snap.settings.focusMode === "temporary_activate_restore" ? "临时置前发送后切回原窗口" : "排队等待不抢焦点"} | 速率上限：${snap.settings.maxRepliesPerMinute}/min | 单段上限：${snap.settings.maxReplyChars} 字 / 最多 ${snap.settings.maxSegments} 段`,
      `统计：轮询 ${snap.counters.polls} / 截图 ${snap.counters.captures} / 精读 ${snap.counters.visionCalls} / 入站 ${snap.counters.inboundDetected} / 已发 ${snap.counters.repliesSent} / 排队 ${snap.counters.repliesQueued} / 安全拦截 ${snap.counters.blockedBySafety} / 失配解防 ${snap.counters.mismatchDisarmed} / 熔断 ${snap.counters.circuitOpened}`,
    ];
    if (snap.binding === null) {
      lines.push("当前窗口绑定：还没有（先用 /qqwin windows 枚举候选窗口，再用 /qqwin bind ... --confirm 绑定）。");
    } else {
      const b = snap.binding;
      lines.push(
        `当前窗口绑定：${b.label}（${b.processNameSnapshot} ${b.target.hwnd} pid=${b.target.pid}）| 健康=${b.health} | 启用=${b.enabled ? "是" : "否"} | 提交键=${b.submitKey} | 白名单=[${b.allowedPeerTitles.join(", ")}]`,
      );
      lines.push(
        `基线已播种：${snap.state.baselineSeeded ? "是" : "否"} | 去重指纹数：${snap.state.seenFingerprints.length} | 待发队列：${snap.pendingReply ? `1 条（等待发送给「${snap.pendingReply.peerTitle}」，已尝试 ${snap.pendingReply.attempts} 次）` : "空"}`,
      );
    }
    write(`${lines.join("\n")}\n`);
    return;
  }

  if (sub === "windows") {
    const res = await service.listCandidateWindows();
    if (res.windows.length === 0) {
      write("没有检测到 QQ 窗口。\n");
      return;
    }
    const lines = [`检测到 ${res.windows.length} 个 QQ 窗口（仅元信息，未读取聊天内容）：`];
    for (const win of res.windows) {
      lines.push(
        `  - hwnd=${win.hwnd} pid=${win.pid} start=${win.processStartTime} state=${win.state} fg=${win.isForeground ? "yes" : "no"} size=${win.clientBounds.width}x${win.clientBounds.height} title="${win.title}"`,
      );
    }
    write(`${lines.join("\n")}\n`);
    return;
  }

  if (sub === "bind") {
    let hwnd: string | undefined;
    let pid: number | undefined;
    let processStartTime: string | undefined;
    let label: string | undefined;
    let submitKey: "enter" | "ctrl+enter" | undefined;
    let confirm = false;
    const peers: string[] = [];

    for (let i = 0; i < args.length; i += 1) {
      const tok = args[i]!;
      if (tok === "--confirm") {
        confirm = true;
      } else if (tok === "--hwnd") {
        hwnd = args[++i];
      } else if (tok === "--pid") {
        pid = Number.parseInt(args[++i] ?? "", 10);
      } else if (tok === "--start") {
        processStartTime = args[++i];
      } else if (tok === "--peer") {
        const val = args[++i];
        if (val) peers.push(val);
      } else if (tok === "--label") {
        label = args[++i];
      } else if (tok === "--submit") {
        const val = args[++i];
        if (val !== "enter" && val !== "ctrl+enter") {
          throw new Error("--submit 仅支持 enter 或 ctrl+enter");
        }
        submitKey = val;
      } else {
        throw new Error(`未知参数：${tok}`);
      }
    }

    if (!hwnd || !Number.isInteger(pid) || !processStartTime || peers.length === 0) {
      throw new Error(
        "用法：/qqwin bind --hwnd <hwnd> --pid <pid> --start <processStartTime> --peer <主人会话标题> [--peer ...] [--label <标签>] [--submit enter|ctrl+enter] --confirm",
      );
    }
    const bound = await service.bindWindow({
      ...(label === undefined ? {} : { label }),
      target: { hwnd, pid: pid!, processStartTime },
      allowedPeerTitles: peers,
      ...(submitKey === undefined ? {} : { submitKey }),
      confirm,
    });
    write(
      `已绑定 QQ 窗口：${bound.label}（${bound.target.hwnd} pid=${bound.target.pid}），主人白名单=[${bound.allowedPeerTitles.join(", ")}]。总开关仍保持关闭，确认无误后执行 /qqwin enable。\n`,
    );
    return;
  }

  if (sub === "unbind") {
    const confirm = args.includes("--confirm");
    await service.unbindWindow({ confirm });
    write("已解绑 QQ 窗口并清空待发队列与缓存帧。\n");
    return;
  }

  if (sub === "enable") {
    const next = await service.updateSettings({ enabled: true });
    write(
      `已开启 QQ 窗口私聊总开关（焦点策略：${next.focusMode === "temporary_activate_restore" ? "临时置前发送后切回" : "排队等待不抢焦点"}）。\n`,
    );
    return;
  }

  if (sub === "disable") {
    await service.updateSettings({ enabled: false, pollingEnabled: false });
    write("已关闭 QQ 窗口私聊总开关与后台轮询，并清空待发队列。\n");
    return;
  }

  if (sub === "settings") {
    const patch: Record<string, unknown> = {};
    let confirm = false;
    for (let i = 0; i < args.length; i += 1) {
      const tok = args[i]!;
      if (tok === "--confirm") {
        confirm = true;
      } else if (tok === "--polling") {
        const val = args[++i];
        if (val !== "on" && val !== "off") {
          throw new Error("--polling 仅支持 on 或 off");
        }
        patch["pollingEnabled"] = val === "on";
      } else if (tok === "--poll-interval") {
        patch["pollIntervalMs"] = Number.parseInt(args[++i] ?? "", 10);
      } else if (tok === "--focus") {
        const val = args[++i];
        if (val === "queue" || val === "queue_wait") {
          patch["focusMode"] = "queue_wait";
        } else if (
          val === "activate-restore" ||
          val === "temporary_activate_restore"
        ) {
          patch["focusMode"] = "temporary_activate_restore";
        } else {
          throw new Error("--focus 仅支持 queue 或 activate-restore");
        }
      } else if (tok === "--max-per-min") {
        patch["maxRepliesPerMinute"] = Number.parseInt(args[++i] ?? "", 10);
      } else if (tok === "--max-chars") {
        patch["maxReplyChars"] = Number.parseInt(args[++i] ?? "", 10);
      } else if (tok === "--max-segments") {
        patch["maxSegments"] = Number.parseInt(args[++i] ?? "", 10);
      } else if (tok === "--ocr") {
        const val = args[++i];
        if (val !== "on" && val !== "off") {
          throw new Error("--ocr 仅支持 on 或 off");
        }
        patch["ocrPreScreenEnabled"] = val === "on";
      } else if (tok === "--submit") {
        const val = args[++i];
        if (val !== "enter" && val !== "ctrl+enter") {
          throw new Error("--submit 仅支持 enter 或 ctrl+enter");
        }
        await service.updateBinding({ submitKey: val });
      } else {
        throw new Error(`未知参数：${tok}`);
      }
    }
    const next = await service.updateSettings(patch, { confirm });
    write(
      `已更新 QQ 窗口私聊设置：总开关=${next.enabled ? "开启" : "关闭"}，轮询=${next.pollingEnabled ? "开启" : "关闭"}（${next.pollIntervalMs}ms），焦点策略=${next.focusMode === "temporary_activate_restore" ? "临时置前发送后切回" : "排队等待不抢焦点"}，速率上限=${next.maxRepliesPerMinute}/min。\n`,
    );
    return;
  }

  if (sub === "poll") {
    const forceVision = args.includes("--force-vision");
    const rec = await service.pollOnce({ forceVision });
    write(
      `QQ 窗口单轮结果：${rec.status}${rec.peerTitle ? ` | 对象=${rec.peerTitle}` : ""}${rec.errorCode ? ` | 错误=${rec.errorCode}` : ""}${rec.diagnostic ? ` | 说明=${rec.diagnostic}` : ""}${rec.outboundPreview ? ` | 回复=${rec.outboundPreview}` : ""}\n`,
    );
    return;
  }

  if (sub === "history") {
    const limit = Math.max(1, Number.parseInt(args[0] ?? "15", 10) || 15);
    const items = await service.listExchanges(limit);
    if (items.length === 0) {
      write("还没有 QQ 窗口收发记录。\n");
      return;
    }
    for (const item of items) {
      write(
        `${item.createdAt.slice(0, 19)} | ${item.status}${item.peerTitle ? ` | ${item.peerTitle}` : ""}${item.outboundPreview ? ` | 回复：${item.outboundPreview}` : item.diagnostic ? ` | ${item.diagnostic}` : ""}\n`,
      );
    }
    return;
  }

  if (sub === "send") {
    let peerTitle: string | undefined;
    let text: string | undefined;
    let confirm = false;
    for (let i = 0; i < args.length; i += 1) {
      const tok = args[i]!;
      if (tok === "--confirm") {
        confirm = true;
      } else if (tok === "--peer") {
        peerTitle = args[++i];
      } else if (tok === "--text") {
        text = args[++i];
      } else {
        throw new Error(`未知参数：${tok}`);
      }
    }
    if (!peerTitle || !text) {
      throw new Error(
        "用法：/qqwin send --peer <主人会话标题> --text <消息正文> --confirm",
      );
    }
    const rec = await service.sendMessage({
      peerTitle,
      text,
      confirm,
      origin: options.origin === "web" ? "web" : "cli",
    });
    write(
      `QQ 窗口主动发送结果：${rec.status}${rec.peerTitle ? ` | 对象=${rec.peerTitle}` : ""}${rec.errorCode ? ` | 错误=${rec.errorCode}` : ""}${rec.diagnostic ? ` | 说明=${rec.diagnostic}` : ""}${rec.outboundPreview ? ` | 内容=${rec.outboundPreview}` : ""}\n`,
    );
    return;
  }

  if (sub === "audit") {
    const limit = Math.max(1, Number.parseInt(args[0] ?? "20", 10) || 20);
    const items = await service.listAudits(limit);
    if (items.length === 0) {
      write("还没有 QQ 窗口审计记录。\n");
      return;
    }
    for (const item of items) {
      write(`${item.createdAt.slice(0, 19)} | ${item.kind} | ${item.summary}\n`);
    }
    return;
  }

  throw new Error(
    "用法：/qqwin [status|windows|bind|unbind|enable|disable|settings|poll|send|history|audit]",
  );
}

/**
 * 处理 /gui：受控强绑定桌面 GUI 写操作命令（默认关闭、硬拒外部联系人会话）。
 */
async function handleGuiCommand(
  line: string,
  runtime: MessageHandlerRuntime,
  write: (text: string) => void,
  options: HandleMessageOptions,
): Promise<void> {
  // 私号与外部联系人硬隔离：复用权威关系角色判定，硬拒绝一切外部联系人会话
  const isExternalBySession =
    options.sessionId !== undefined &&
    options.sessionId.startsWith("person-chat:");
  const isExternalByRole =
    runtime.relationshipService !== undefined
      ? await isExternalContactPerson(runtime, options.personId)
      : options.personId !== undefined && options.personId !== "owner";
  if (isExternalBySession || isExternalByRole) {
    write("权限拒绝：外部联系人会话不允许访问宿主机受控 GUI 操作能力。\n");
    return;
  }

  // 桌面写操作只允许本机 CLI 或主界面发起，禁止通过远程 QQ 通道触发
  if (options.origin === "qq") {
    write("安全限制：受控 GUI 操作仅支持在本机 CLI 或主界面执行，请勿通过 QQ 远程触发。\n");
    return;
  }

  const service = runtime.desktopOperatorService;
  if (!service) {
    throw new Error("当前环境未接入受控 GUI 操作服务。");
  }

  const rest = line.slice("/gui".length).trim();
  const tokens = tokenizeGuiCommandArgs(rest);
  const sub = tokens[0] ?? "status";
  const args = tokens.slice(1);

  if (sub === "status") {
    const snap = await service.getSnapshot();
    const lines = [
      `受控 GUI 状态：${snap.paused ? "已急停" : "就绪"} | 全局开关：${snap.settings.enabled ? "开启" : "关闭"} | 对话提案：${snap.settings.allowChatProposals ? "开启" : "关闭"} | 速率上限：${snap.settings.maxActionsPerMinute}/min | 熔断阈值：${snap.settings.maxConsecutiveFailures} 次 | 文本上限：${snap.settings.maxTextLength} 字`,
      `帧指纹记录：${snap.settings.captureFrameFingerprints ? "开启" : "关闭"} | 审批超时：${snap.settings.approvalTimeoutMs}ms`,
      `操作许可：${snap.grants.length} 个 | 累计：预检 ${snap.counters.preflights} / 完成 ${snap.counters.completed} / 拦截 ${snap.counters.blocked} / 失败 ${snap.counters.failed} / 审批拒绝 ${snap.counters.approvalDenied} / 限流 ${snap.counters.rateLimited} / 失配解防 ${snap.counters.mismatchDisarmed} / 熔断 ${snap.counters.circuitOpened} | 对话提案：入队 ${snap.counters.chatProposalsQueued} / 拦截 ${snap.counters.chatProposalsBlocked}`,
    ];
    for (const g of snap.grants) {
      lines.push(
        `  - ${g.id} | ${g.label} | ${g.processNameSnapshot} ${g.target.hwnd} pid=${g.target.pid} | 状态=${g.health} | 启用=${g.enabled ? "是" : "否"} | 置前=${g.allowActivate ? "允许" : "禁止"} | 动作=${g.allowedActions.join(",")} | 区域=${g.allowedRegions.length}`,
      );
    }
    write(`${lines.join("\n")}\n`);
    return;
  }

  if (sub === "enable" || sub === "disable") {
    const next = await service.updateSettings({ enabled: sub === "enable" });
    write(
      `已${next.enabled ? "开启" : "关闭"}受控 GUI 操作全局开关（enabled=${next.enabled}）。\n`,
    );
    return;
  }

  if (sub === "settings") {
    const patch: {
      enabled?: boolean;
      allowChatProposals?: boolean;
      maxActionsPerMinute?: number;
      maxConsecutiveFailures?: number;
      maxTextLength?: number;
      captureFrameFingerprints?: boolean;
      approvalTimeoutMs?: number;
    } = {};
    for (let i = 0; i < args.length; i += 1) {
      const token = args[i];
      if (token === "--enabled") {
        patch.enabled = parseStrictToggleArg(args[++i], "--enabled");
      } else if (token === "--chat-proposals") {
        patch.allowChatProposals = parseStrictToggleArg(
          args[++i],
          "--chat-proposals",
        );
      } else if (token === "--max-per-min") {
        patch.maxActionsPerMinute = parseStrictPosIntArg(args[++i], "--max-per-min");
      } else if (token === "--max-failures") {
        patch.maxConsecutiveFailures = parseStrictPosIntArg(args[++i], "--max-failures");
      } else if (token === "--max-text") {
        patch.maxTextLength = parseStrictPosIntArg(args[++i], "--max-text");
      } else if (token === "--fingerprints") {
        patch.captureFrameFingerprints = parseStrictToggleArg(args[++i], "--fingerprints");
      } else if (token === "--approval-timeout") {
        patch.approvalTimeoutMs = parseStrictPosIntArg(args[++i], "--approval-timeout");
      } else {
        throw new Error(`未知参数：${token}`);
      }
    }
    const next = await service.updateSettings(patch);
    write(
      `已更新受控 GUI 设置：enabled=${next.enabled} | allowChatProposals=${next.allowChatProposals} | maxPerMin=${next.maxActionsPerMinute} | maxFailures=${next.maxConsecutiveFailures} | maxText=${next.maxTextLength} | fingerprints=${next.captureFrameFingerprints} | approvalTimeout=${next.approvalTimeoutMs}ms\n`,
    );
    return;
  }

  if (sub === "grant") {
    const action = args[0] ?? "list";
    const gArgs = args.slice(1);
    if (action === "list") {
      const grants = await service.listGrants();
      if (grants.length === 0) {
        write("当前没有已登记的 GUI 操作许可。\n");
        return;
      }
      const lines = grants.map(
        (g) =>
          `  - ${g.id} | ${g.label} | ${g.target.hwnd} pid=${g.target.pid} start=${g.target.processStartTime} | 状态=${g.health} | 启用=${g.enabled ? "是" : "否"} | allowActivate=${g.allowActivate} | 动作=${g.allowedActions.join(",")}`,
      );
      write(`${lines.join("\n")}\n`);
      return;
    }

    if (action === "add") {
      const label = gArgs[0];
      if (!label || label.startsWith("--")) {
        throw new Error(
          "用法：/gui grant add <标签> --hwnd <hex> --pid <int> --start <filetime> --actions <a,b> --region-norm <x,y,w,h> [--space <client|window>] [--allow-activate] [--observer <bindingId>] --confirm",
        );
      }
      let hwnd: string | undefined;
      let pid: number | undefined;
      let processStartTime: string | undefined;
      let actionsRaw: string | undefined;
      let regionNormRaw: string | undefined;
      let regionPxRaw: string | undefined;
      let coordinateSpace: "client" | "window" = "client";
      let allowActivate = false;
      let observerBindingId: string | undefined;
      let confirm = false;
      const regions: (
        | { unit: "normalized"; x: number; y: number; width: number; height: number }
        | { unit: "pixels"; x: number; y: number; width: number; height: number }
      )[] = [];

      for (let i = 1; i < gArgs.length; i += 1) {
        const token = gArgs[i];
        if (token === "--hwnd") hwnd = gArgs[++i];
        else if (token === "--pid") pid = parseStrictPosIntArg(gArgs[++i], "--pid");
        else if (token === "--start") processStartTime = gArgs[++i];
        else if (token === "--actions") actionsRaw = gArgs[++i];
        else if (token === "--region-norm") {
          regionNormRaw = gArgs[++i];
          if (!regionNormRaw) throw new Error("--region-norm 缺少 x,y,w,h");
          const parts = parseExactNumericCsv(regionNormRaw, 4, "--region-norm");
          regions.push({
            unit: "normalized",
            x: parts[0]!,
            y: parts[1]!,
            width: parts[2]!,
            height: parts[3]!,
          });
        } else if (token === "--region-px") {
          regionPxRaw = gArgs[++i];
          if (!regionPxRaw) throw new Error("--region-px 缺少 x,y,w,h");
          const parts = parseExactNumericCsv(regionPxRaw, 4, "--region-px");
          regions.push({
            unit: "pixels",
            x: parts[0]!,
            y: parts[1]!,
            width: parts[2]!,
            height: parts[3]!,
          });
        } else if (token === "--space") {
          const sp = gArgs[++i];
          if (sp !== "client" && sp !== "window") {
            throw new Error(`无效的 --space 参数：${sp ?? "(空)"}`);
          }
          coordinateSpace = sp;
        } else if (token === "--allow-activate") {
          allowActivate = true;
        } else if (token === "--observer") {
          observerBindingId = gArgs[++i];
        } else if (token === "--confirm") {
          confirm = true;
        } else {
          throw new Error(`未知参数：${token}`);
        }
      }

      if (!hwnd || !Number.isInteger(pid) || !pid || pid <= 0 || !processStartTime) {
        throw new Error("必须完整提供 --hwnd、--pid 与 --start 三元组。");
      }
      if (!actionsRaw) {
        throw new Error("必须通过 --actions 指定允许的动作列表。");
      }
      const allowedActions = actionsRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean) as Parameters<typeof service.addGrant>[0]["allowedActions"];
      const created = await service.addGrant({
        label,
        target: { hwnd, pid, processStartTime },
        allowedActions,
        allowedRegions: regions,
        coordinateSpace,
        allowActivate,
        ...(observerBindingId ? { observerBindingId } : {}),
        confirm,
      });
      write(
        `已新增 GUI 操作许可：${created.id}（${created.label} | ${created.processNameSnapshot} ${created.target.hwnd} pid=${created.target.pid} | allowActivate=${created.allowActivate}）\n`,
      );
      return;
    }

    if (action === "update") {
      const grantId = gArgs[0];
      if (!grantId) {
        throw new Error(
          "用法：/gui grant update <grantId> [--label <名称>] [--enabled on|off] [--allow-activate on|off] [--actions <a,b>] [--region-norm <x,y,w,h>|--region-px <x,y,w,h>] [--space <client|window>] [--confirm]",
        );
      }
      const patch: {
        label?: string;
        enabled?: boolean;
        allowActivate?: boolean;
        coordinateSpace?: "client" | "window";
        allowedActions?: Parameters<typeof service.addGrant>[0]["allowedActions"];
        allowedRegions?: (
          | { unit: "normalized"; x: number; y: number; width: number; height: number }
          | { unit: "pixels"; x: number; y: number; width: number; height: number }
        )[];
      } = {};
      const nextRegions: (
        | { unit: "normalized"; x: number; y: number; width: number; height: number }
        | { unit: "pixels"; x: number; y: number; width: number; height: number }
      )[] = [];
      let confirm = false;
      for (let i = 1; i < gArgs.length; i += 1) {
        const token = gArgs[i];
        if (token === "--label") {
          const val = gArgs[++i];
          if (!val || !val.trim()) {
            throw new Error("参数 --label 需要非空名称");
          }
          patch.label = val;
        } else if (token === "--enabled") {
          patch.enabled = parseStrictToggleArg(gArgs[++i], "--enabled");
        } else if (token === "--allow-activate") {
          patch.allowActivate = parseStrictToggleArg(gArgs[++i], "--allow-activate");
        } else if (token === "--actions") {
          const rawActions = gArgs[++i];
          if (!rawActions) throw new Error("--actions 缺少动作列表");
          patch.allowedActions = rawActions
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean) as Parameters<typeof service.addGrant>[0]["allowedActions"];
        } else if (token === "--region-norm") {
          const raw = gArgs[++i];
          if (!raw) throw new Error("--region-norm 缺少 x,y,w,h");
          const parts = parseExactNumericCsv(raw, 4, "--region-norm");
          nextRegions.push({
            unit: "normalized",
            x: parts[0]!,
            y: parts[1]!,
            width: parts[2]!,
            height: parts[3]!,
          });
        } else if (token === "--region-px") {
          const raw = gArgs[++i];
          if (!raw) throw new Error("--region-px 缺少 x,y,w,h");
          const parts = parseExactNumericCsv(raw, 4, "--region-px");
          nextRegions.push({
            unit: "pixels",
            x: parts[0]!,
            y: parts[1]!,
            width: parts[2]!,
            height: parts[3]!,
          });
        } else if (token === "--space") {
          const sp = gArgs[++i];
          if (sp !== "client" && sp !== "window") {
            throw new Error(`无效的 --space 参数：${sp ?? "(空)"}`);
          }
          patch.coordinateSpace = sp;
        } else if (token === "--confirm") {
          confirm = true;
        } else {
          throw new Error(`未知参数：${token}`);
        }
      }
      if (nextRegions.length > 0) {
        patch.allowedRegions = nextRegions;
      }
      const next = await service.updateGrant(grantId, patch, { confirm });
      write(
        `已更新 GUI 操作许可：${next.id}（enabled=${next.enabled}, health=${next.health}, allowActivate=${next.allowActivate}）\n`,
      );
      return;
    }

    if (action === "remove") {
      const grantId = gArgs[0];
      if (!grantId) {
        throw new Error("用法：/gui grant remove <grantId>");
      }
      const removed = await service.removeGrant(grantId);
      write(removed ? `已移除操作许可：${grantId}\n` : `未找到操作许可：${grantId}\n`);
      return;
    }

    throw new Error("用法：/gui grant [list|add|update|remove]");
  }

  if (sub === "preflight") {
    const grantId = args[0];
    if (!grantId) {
      throw new Error(
        "用法：/gui preflight <grantId> [--point-norm x,y | --point-px x,y] [--space client|window]",
      );
    }
    let point:
      | { readonly unit: "normalized"; readonly x: number; readonly y: number }
      | { readonly unit: "pixels"; readonly x: number; readonly y: number }
      | undefined;
    let coordinateSpace: "client" | "window" | undefined;
    for (let i = 1; i < args.length; i += 1) {
      const token = args[i];
      if (token === "--point-norm") {
        if (point !== undefined) throw new Error("不能重复指定坐标点参数");
        const raw = args[++i];
        if (!raw) throw new Error("--point-norm 缺少 x,y");
        const [x, y] = parseExactNumericCsv(raw, 2, "--point-norm");
        point = { unit: "normalized", x: x!, y: y! };
      } else if (token === "--point-px") {
        if (point !== undefined) throw new Error("不能重复指定坐标点参数");
        const raw = args[++i];
        if (!raw) throw new Error("--point-px 缺少 x,y");
        const [x, y] = parseExactNumericCsv(raw, 2, "--point-px");
        point = { unit: "pixels", x: x!, y: y! };
      } else if (token === "--space") {
        const sp = args[++i];
        if (sp !== "client" && sp !== "window") {
          throw new Error(`无效的 --space 参数：${sp ?? "(空)"}`);
        }
        coordinateSpace = sp;
      } else {
        throw new Error(`未知参数：${token}`);
      }
    }
    const res = await service.preflightGrant(grantId, {
      ...(point === undefined ? {} : { point }),
      ...(coordinateSpace === undefined ? {} : { coordinateSpace }),
    });
    write(
      `预检结果：operable=${res.operable} | 前景=${res.isForeground}${res.inAllowedRegion === undefined ? "" : ` | 区域内=${res.inAllowedRegion}`}${res.occluded === undefined ? "" : ` | 遮挡=${res.occluded}`}${res.blockers.length > 0 ? ` | 阻塞=${res.blockers.join(",")}` : ""}\n`,
    );
    return;
  }

  if (sub === "click" || sub === "scroll" || sub === "type" || sub === "key") {
    const grantId = args[0];
    if (!grantId) {
      throw new Error(`用法：/gui ${sub} <grantId> ...`);
    }
    const restArgs = args.slice(1);
    const origin = options.origin === "web" ? "web" : "cli";

    let confirm = false;
    let action: Parameters<typeof service.executeAction>[0]["action"];
    if (sub === "click") {
      let point:
        | { readonly unit: "normalized"; readonly x: number; readonly y: number }
        | { readonly unit: "pixels"; readonly x: number; readonly y: number }
        | undefined;
      let button: "left" | "right" | undefined;
      let clickCount: 1 | 2 | undefined;
      let submit = false;
      let coordinateSpace: "client" | "window" | undefined;
      let intentSummary: string | undefined;
      for (let i = 0; i < restArgs.length; i += 1) {
        const token = restArgs[i];
        if (token === "--point-norm") {
          if (point !== undefined) throw new Error("不能重复指定坐标点参数");
          const raw = restArgs[++i];
          if (!raw) throw new Error("--point-norm 缺少 x,y");
          const [x, y] = parseExactNumericCsv(raw, 2, "--point-norm");
          point = { unit: "normalized", x: x!, y: y! };
        } else if (token === "--point-px") {
          if (point !== undefined) throw new Error("不能重复指定坐标点参数");
          const raw = restArgs[++i];
          if (!raw) throw new Error("--point-px 缺少 x,y");
          const [x, y] = parseExactNumericCsv(raw, 2, "--point-px");
          point = { unit: "pixels", x: x!, y: y! };
        } else if (token === "--button") {
          const b = restArgs[++i];
          if (b !== "left" && b !== "right") {
            throw new Error(`无效的 --button 参数：${b ?? "(空)"}（仅支持 left|right）`);
          }
          button = b;
        } else if (token === "--double") {
          clickCount = 2;
        } else if (token === "--submit") {
          submit = true;
        } else if (token === "--confirm") {
          confirm = true;
        } else if (token === "--space") {
          const sp = restArgs[++i];
          if (sp !== "client" && sp !== "window") {
            throw new Error(`无效的 --space 参数：${sp ?? "(空)"}`);
          }
          coordinateSpace = sp;
        } else if (token === "--intent") {
          const val = restArgs[++i];
          if (!val) throw new Error("--intent 缺少说明文本");
          intentSummary = val;
        } else {
          throw new Error(`未知参数：${token}`);
        }
      }
      if (!point) {
        throw new Error(
          "用法：/gui click <grantId> --point-norm x,y | --point-px x,y [--button left|right] [--double] [--submit] [--space client|window] [--intent <说明>] [--confirm]",
        );
      }
      action = {
        kind: submit ? "submit_click" : "click",
        point,
        ...(button === undefined ? {} : { button }),
        ...(clickCount === undefined ? {} : { clickCount }),
        ...(coordinateSpace === undefined ? {} : { coordinateSpace }),
        ...(intentSummary === undefined ? {} : { intentSummary }),
      };
    } else if (sub === "scroll") {
      let point:
        | { readonly unit: "normalized"; readonly x: number; readonly y: number }
        | { readonly unit: "pixels"; readonly x: number; readonly y: number }
        | undefined;
      let deltaY: number | undefined;
      let deltaX: number | undefined;
      let coordinateSpace: "client" | "window" | undefined;
      let intentSummary: string | undefined;
      for (let i = 0; i < restArgs.length; i += 1) {
        const token = restArgs[i];
        if (token === "--point-norm") {
          if (point !== undefined) throw new Error("不能重复指定坐标点参数");
          const raw = restArgs[++i];
          if (!raw) throw new Error("--point-norm 缺少 x,y");
          const [x, y] = parseExactNumericCsv(raw, 2, "--point-norm");
          point = { unit: "normalized", x: x!, y: y! };
        } else if (token === "--point-px") {
          if (point !== undefined) throw new Error("不能重复指定坐标点参数");
          const raw = restArgs[++i];
          if (!raw) throw new Error("--point-px 缺少 x,y");
          const [x, y] = parseExactNumericCsv(raw, 2, "--point-px");
          point = { unit: "pixels", x: x!, y: y! };
        } else if (token === "--delta-y") {
          const raw = restArgs[++i];
          if (raw === undefined || !/^-?\d+$/u.test(raw)) {
            throw new Error(`--delta-y 必须是整数，收到：${raw ?? "(空)"}`);
          }
          deltaY = Number.parseInt(raw, 10);
        } else if (token === "--delta-x") {
          const raw = restArgs[++i];
          if (raw === undefined || !/^-?\d+$/u.test(raw)) {
            throw new Error(`--delta-x 必须是整数，收到：${raw ?? "(空)"}`);
          }
          deltaX = Number.parseInt(raw, 10);
        } else if (token === "--space") {
          const sp = restArgs[++i];
          if (sp !== "client" && sp !== "window") {
            throw new Error(`无效的 --space 参数：${sp ?? "(空)"}`);
          }
          coordinateSpace = sp;
        } else if (token === "--intent") {
          const val = restArgs[++i];
          if (!val) throw new Error("--intent 缺少说明文本");
          intentSummary = val;
        } else if (token === "--confirm") {
          confirm = true;
        } else {
          throw new Error(`未知参数：${token}`);
        }
      }
      if (!point || deltaY === undefined) {
        throw new Error(
          "用法：/gui scroll <grantId> --point-norm x,y | --point-px x,y --delta-y <int> [--delta-x <int>] [--space client|window] [--intent <说明>] [--confirm]",
        );
      }
      action = {
        kind: "scroll",
        point,
        deltaY,
        ...(deltaX === undefined ? {} : { deltaX }),
        ...(coordinateSpace === undefined ? {} : { coordinateSpace }),
        ...(intentSummary === undefined ? {} : { intentSummary }),
      };
    } else if (sub === "type") {
      let text: string | undefined;
      let intentSummary: string | undefined;
      if (restArgs[0]?.startsWith("--")) {
        for (let i = 0; i < restArgs.length; i += 1) {
          const token = restArgs[i];
          if (token === "--text") {
            const val = restArgs[++i];
            if (val === undefined || val.length === 0) {
              throw new Error("--text 缺少非空文本");
            }
            text = val;
          } else if (token === "--intent") {
            const val = restArgs[++i];
            if (!val) throw new Error("--intent 缺少说明文本");
            intentSummary = val;
          } else if (token === "--confirm") {
            confirm = true;
          } else {
            throw new Error(`未知参数：${token}`);
          }
        }
      } else {
        text = restArgs.join(" ");
      }
      if (!text) {
        throw new Error(
          "用法：/gui type <grantId> (--text <文本> [--intent <说明>] | <文本>)",
        );
      }
      action = {
        kind: "type_text",
        text,
        ...(intentSummary === undefined ? {} : { intentSummary }),
      };
    } else {
      let key: string | undefined;
      let submit = false;
      let intentSummary: string | undefined;
      for (let i = 0; i < restArgs.length; i += 1) {
        const token = restArgs[i];
        if (token === "--submit") {
          submit = true;
        } else if (token === "--confirm") {
          confirm = true;
        } else if (token === "--intent") {
          const val = restArgs[++i];
          if (!val) throw new Error("--intent 缺少说明文本");
          intentSummary = val;
        } else if (token?.startsWith("--")) {
          throw new Error(`未知参数：${token}`);
        } else if (key === undefined) {
          key = token;
        } else {
          throw new Error(`多余的位置参数：${token}`);
        }
      }
      if (!key) {
        throw new Error("用法：/gui key <grantId> <key> [--submit] [--intent <说明>]");
      }
      action = {
        kind: submit ? "submit_key" : "hotkey",
        key,
        ...(intentSummary === undefined ? {} : { intentSummary }),
      };
    }

    const receipt = await service.executeAction({
      grantId,
      action,
      confirm,
      origin,
      onApprovalRequested: (req) => {
        write(
          `[待审批] id=${req.id} | ${req.title}\n请在主界面审批收件箱或控制接口答复（超时 ${req.expiresAt}）。\n`,
        );
      },
    });
    write(
      `GUI 回执：${receipt.id} | 状态=${receipt.status} | 级别=${receipt.tier} | ${receipt.summary}${receipt.errorCode ? ` (${receipt.errorCode})` : ""}\n`,
    );
    return;
  }

  if (sub === "receipts") {
    const grantId = args[0]?.trim() || undefined;
    const list = await service.listReceipts({
      ...(grantId ? { grantId } : {}),
      limit: 20,
    });
    if (list.length === 0) {
      write("还没有 GUI 操作回执。\n");
      return;
    }
    write(
      `${list
        .map(
          (r) =>
            `  - ${r.id} | ${r.executedAt} | ${r.tier} | ${r.status} | ${r.grantLabel} | ${r.summary}`,
        )
        .join("\n")}\n`,
    );
    return;
  }

  if (sub === "audit") {
    const limit = args[0] ? parseStrictPosIntArg(args[0], "limit") : 20;
    const list = await service.listAudits(limit);
    if (list.length === 0) {
      write("还没有 GUI 审计记录。\n");
      return;
    }
    write(
      `${list
        .map((a) => `  - ${a.createdAt} | ${a.kind} | ${a.summary}`)
        .join("\n")}\n`,
    );
    return;
  }

  throw new Error(
    "用法：/gui [status|enable|disable|settings|grant|preflight|click|scroll|type|key|receipts|audit]",
  );
}

function tokenizeGuiCommandArgs(input: string): string[] {
  const result: string[] = [];
  let current = "";
  let quote: "\"" | "'" | null = null;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "\"" || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (current.length > 0) {
        result.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (quote !== null) {
    throw new Error("命令参数存在未闭合的引号");
  }
  if (current.length > 0) {
    result.push(current);
  }
  return result;
}

function parseExactNumericCsv(
  raw: string,
  expected: number,
  flag: string,
): number[] {
  const parts = raw.split(",");
  if (parts.length !== expected) {
    throw new Error(`${flag} 需要 ${expected} 个逗号分隔数值`);
  }
  return parts.map((segment) => {
    const trimmed = segment.trim();
    if (!trimmed) {
      throw new Error(`${flag} 包含空数值段`);
    }
    const num = Number(trimmed);
    if (!Number.isFinite(num)) {
      throw new Error(`${flag} 包含非有限数值：${trimmed}`);
    }
    return num;
  });
}

function parseStrictPosIntArg(raw: string | undefined, flag: string): number {
  if (!raw || !/^[1-9]\d*$/u.test(raw)) {
    throw new Error(`参数 ${flag} 必须是正整数，收到：${raw ?? "(空)"}`);
  }
  return Number.parseInt(raw, 10);
}

/** 按需对命中的桌面绑定窗口执行只读观察并格式化为安全的 liveObservations 文本。 */
async function collectDesktopLiveObservations(
  service: NonNullable<RuntimeComponents["desktopObserverService"]>,
  bindings: readonly DesktopBinding[],
  channel: MessageOrigin,
): Promise<readonly string[]> {
  const lines: string[] = [];
  for (const binding of bindings) {
    const safeLabel = sanitizeUntrustedDesktopText(binding.label, 48);
    if (binding.privacy === "local_only") {
      try {
        const rec = await service.observeBinding(binding.id, {
          initiator: "user",
          channel,
        });
        lines.push(
          `桌面绑定「${safeLabel}」只读状态：${rec.status}；该绑定设为仅本地保留（local_only），正文已隔离不外发给模型。`,
        );
      } catch (error) {
        if (error instanceof ExecutionPausedError) {
          lines.push(`桌面绑定「${safeLabel}」未能观测：当前处于急停暂停状态。`);
        } else {
          lines.push(
            `桌面绑定「${safeLabel}」观测失败：${sanitizeUntrustedDesktopText(getErrorMessage(error), 120)}`,
          );
        }
      }
      continue;
    }

    try {
      const rec = await service.observeBinding(binding.id, {
        initiator: "user",
        channel,
      });
      if (rec.status === "observed" && rec.visionAnalysis) {
        // 摘要与消息正文会由 RuntimeService -> desktopObservation 统一包围栏渲染，此处仅附回执防同轮重复。
        lines.push(
          `桌面绑定「${safeLabel}」已在本轮实时刷新视觉精读（最新摘要与消息已同步至下方桌面感知上下文）。`,
        );
      } else if (rec.status === "unchanged" || rec.status === "ocr_unchanged") {
        lines.push(
          `桌面绑定「${safeLabel}」本轮观测结果：${rec.status}（与上一帧无实质变化，未新增调用视觉精读）。`,
        );
      } else if (rec.ocrNormalizedText?.trim()) {
        lines.push(
          `桌面绑定「${safeLabel}」已在本轮实时刷新（状态：${rec.status}，最新本地 OCR 粗筛预览已同步至下方桌面感知上下文）。`,
        );
      } else {
        lines.push(
          `桌面绑定「${safeLabel}」本轮状态：${rec.status}${rec.diagnostic ? `（${sanitizeUntrustedDesktopText(rec.diagnostic, 160)}）` : ""}。`,
        );
      }
    } catch (error) {
      if (error instanceof ExecutionPausedError) {
        lines.push(`桌面绑定「${safeLabel}」未能观测：当前处于急停暂停状态。`);
      } else {
        lines.push(
          `桌面绑定「${safeLabel}」观测失败：${sanitizeUntrustedDesktopText(getErrorMessage(error), 120)}`,
        );
      }
    }
  }
  return lines;
}

/** 严格解析 CLI 布尔开关参数（on|off|true|false），拒绝静默兜底。 */
function parseStrictToggleArg(
  raw: string | undefined,
  flagName: string,
): boolean {
  if (raw === "on" || raw === "true") return true;
  if (raw === "off" || raw === "false") return false;
  throw new Error(
    `参数 ${flagName} 必须是 on|off|true|false，收到：${raw ?? "(空)"}`,
  );
}

/** 将毫秒时长格式化为紧凑中文。 */
function formatIndividualDuration(ms: number): string {
  const safeMs = Math.max(0, Math.floor(ms));
  const totalSeconds = Math.floor(safeMs / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds} 秒`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} 天`);
  if (hours > 0) parts.push(`${hours} 小时`);
  if (minutes > 0 && days === 0) parts.push(`${minutes} 分钟`);
  return parts.join(" ") || "0 分钟";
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

  if (rest === "world") {
    if (!runtime.environmentService) {
      write("当前环境未启用环境感知服务。\n");
      return;
    }
    const snap = await runtime.environmentService.observe({ forceRefresh: true });
    const lines = [
      `环境感知（${snap.timezone} · ${snap.dayPart}）`,
      `采集状态：${snap.collector.available ? (snap.collector.running ? (snap.collector.paused ? "已暂停" : "运行中") : "未运行") : "不可用"}（今日 ${snap.collector.todayTotal} 条）`,
      `【用户本机活动（归属用户，绝不记入自身经历）】状态：${snap.ownerActivity.presence}，主类别：${snap.ownerActivity.primaryCategory}${snap.ownerActivity.mediaActive ? "，含音视频活动" : ""}`,
      snap.ownerActivity.digest ? `  摘要：${snap.ownerActivity.digest}` : "  摘要：当前没有可靠活动观测（保持未知）。",
      `【Kotana 自身活动（归属自己）】注意力：${snap.selfActivity.attentionFocus}，最近完成 ${snap.selfActivity.recentCompletedCount} 项`,
      `主客体隔离统计：拦截污染 ${snap.isolationStats.preventedSelfContaminations} 次，因专注暂缓轻分享 ${snap.isolationStats.deferredSharesDueToFocus} 次`,
    ];
    write(`${lines.join("\n")}\n`);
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
    if (rest === "on") {
      await runtime.relationshipService
        ?.grantOwnerConsentIfDenied("cli")
        .catch(() => undefined);
    }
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

/**
 * 尝试把输入当顺手动作直接执行；返回是否已处理。
 *
 * 顺手动作不是任务：不回调派活记录、不输出工单号、不写派活记忆。
 */
async function runQuickAction(
  runtime: MessageHandlerRuntime,
  text: string,
  write: (text: string) => void,
): Promise<boolean> {
  const outcome = await runtime.dispatchService.runQuickAction?.(text);

  if (outcome === undefined || outcome === null) {
    return false;
  }

  if (outcome.host !== undefined) {
    write(formatHostActionResult(outcome.host));
  } else {
    write(`没有做成：${outcome.error ?? "原因不明"}\n`);
  }

  return true;
}

/**
 * 按两级风险策略处理命中的风险决策：
 * 1. `hard_block`（系统文件/系统核心配置）：直接硬拒绝，绝不发起审批；
 * 2. 急停状态下：直接中止；
 * 3. 外部联系人、远程 QQ/system 来源或含不可信围栏文本：绝不允许发起或批准审批，写 `denied_untrusted` 审计；
 * 4. 其余 `require_approval`：经本机 `ApprovalService` 发起审批卡片（支持 CLI 终端与主界面双向竞态收敛）。
 */
async function resolveRiskDecision(
  runtime: MessageHandlerRuntime,
  options: Pick<
    HandleMessageOptions,
    | "sessionId"
    | "origin"
    | "personId"
    | "write"
    | "promptTerminalApproval"
    | "riskApprovalTimeoutMs"
  >,
  text: string,
  decision: BlockedActionDecision,
  source: BlockedActionSource,
): Promise<
  | {
      readonly allowed: true;
      readonly approvedCategory: BlockedActionCategory;
      readonly approvalId: string;
    }
  | { readonly allowed: false }
> {
  const { write } = options;

  if (decision.action === "hard_block") {
    write(`${formatBlockedActionNotice(decision)}\n`);
    return { allowed: false };
  }

  if (runtime.executionControlService?.isPaused() === true) {
    write(`${formatRiskApprovalRejectedNotice(decision, "paused")}\n`);
    return { allowed: false };
  }

  const isExternalSession =
    options.sessionId !== undefined &&
    isExternalContactSessionId(options.sessionId);
  const isExternalPerson = await isExternalContactPerson(
    runtime,
    options.personId,
  );
  const hasUntrustedFence = UNTRUSTED_CONTENT_FENCE_PATTERN.test(text);
  const isRemoteOrigin =
    options.origin !== undefined &&
    options.origin !== "cli" &&
    options.origin !== "web";

  if (
    isExternalSession ||
    isExternalPerson ||
    hasUntrustedFence ||
    isRemoteOrigin
  ) {
    await runtime.dispatchService
      .recordRiskApprovalOutcome?.({
        text,
        decision,
        source,
        channel: options.origin ?? "unknown",
        outcome: "denied_untrusted",
      })
      .catch(() => undefined);
    write(`${formatRiskApprovalRejectedNotice(decision, "untrusted")}\n`);
    return { allowed: false };
  }

  const approvalService = runtime.approvalService;
  if (approvalService === undefined) {
    write(`${formatRiskApprovalRejectedNotice(decision, "unavailable")}\n`);
    return { allowed: false };
  }

  const approvalOrigin = options.origin === "web" ? "web" : "cli";
  const timeoutMs =
    options.riskApprovalTimeoutMs ?? DEFAULT_RISK_APPROVAL_TIMEOUT_MS;
  const preview = buildRiskApprovalPreview(decision, text);

  let registeredRequest: ApprovalRequest | undefined;
  const pending = await approvalService.request(
    {
      origin: approvalOrigin,
      title: `高风险操作审批：${decision.title}`,
      detail: preview.detail,
      taskText: text,
      toolName: `risk.${decision.category}`,
      argsPreview: preview.content ?? decision.title,
      preview,
      timeoutMs,
    },
    (request) => {
      registeredRequest = request;
      write(
        `\n[待审批] id=${request.id} · ${decision.title}\n` +
          `原因：${decision.reason}\n` +
          `请在主界面审批收件箱或本终端确认后再继续（超时自动中止）。\n`,
      );
    },
  );

  // 挂接急停：等待审批期间触发急停立即收敛为 expired。
  const stopAbortController = new AbortController();
  const detachRun = runtime.executionControlService?.registerRun?.(
    stopAbortController,
  );
  const onStopAbort = (): void => {
    void approvalService
      .expireRequest(pending.id, "shutdown")
      .catch(() => undefined);
  };
  stopAbortController.signal.addEventListener("abort", onStopAbort, {
    once: true,
  });

  // 交互式 CLI 并发询问终端 y/N；主界面若先答复，signal 会中止终端提问。
  const terminalAbortController = new AbortController();
  const requestForTerminal =
    registeredRequest ??
    approvalService.list().find((item) => item.id === pending.id);
  if (
    options.promptTerminalApproval !== undefined &&
    requestForTerminal !== undefined
  ) {
    void options
      .promptTerminalApproval(
        requestForTerminal,
        terminalAbortController.signal,
      )
      .then(async (approved) => {
        if (terminalAbortController.signal.aborted) return;
        await approvalService
          .respond(pending.id, approved, { origin: "cli" })
          .catch(() => undefined);
      })
      .catch(() => undefined);
  }

  let outcome;
  try {
    outcome = await pending.result;
  } finally {
    terminalAbortController.abort();
    stopAbortController.signal.removeEventListener("abort", onStopAbort);
    detachRun?.();
  }

  if (runtime.executionControlService?.isPaused() === true) {
    await runtime.dispatchService
      .recordRiskApprovalOutcome?.({
        text,
        decision,
        source,
        channel: options.origin ?? "unknown",
        outcome: "expired",
        approvalId: pending.id,
      })
      .catch(() => undefined);
    write(`${formatRiskApprovalRejectedNotice(decision, "paused")}\n`);
    return { allowed: false };
  }

  await runtime.dispatchService
    .recordRiskApprovalOutcome?.({
      text,
      decision,
      source,
      channel: options.origin ?? "unknown",
      outcome: outcome.status,
      approvalId: pending.id,
    })
    .catch(() => undefined);

  if (!outcome.approved) {
    const rejectReason =
      outcome.status === "expired" ? "expired" : "rejected";
    write(`${formatRiskApprovalRejectedNotice(decision, rejectReason)}\n`);
    return { allowed: false };
  }

  write(`已收到你的审批，继续处理：${decision.title}。\n`);
  return {
    allowed: true,
    approvedCategory: decision.category,
    approvalId: pending.id,
  };
}

/** 执行一条派活，并输出规划结果；/task 与自动分流共用。 */
async function runDispatch(
  runtime: MessageHandlerRuntime,
  text: string,
  sessionId: string | undefined,
  write: (text: string) => void,
  onDispatch?: (outcome: DispatchRunOutcome) => void,
  onError?: (error: ActionableError) => void,
  origin?: MessageOrigin,
  riskAlreadyAssessed = false,
  initialApprovedCategories: readonly BlockedActionCategory[] = [],
  approvalOptions?: Pick<
    HandleMessageOptions,
    "personId" | "promptTerminalApproval" | "riskApprovalTimeoutMs"
  >,
): Promise<string | undefined> {
  const approvedRiskCategories = [...initialApprovedCategories];
  let assessed = riskAlreadyAssessed;

  if (!assessed) {
    const assessment = await runtime.dispatchService.assessRisk?.(text, origin);
    if (assessment !== undefined) {
      assessed = true;
      const approvalTarget: Pick<
        HandleMessageOptions,
        | "sessionId"
        | "origin"
        | "personId"
        | "write"
        | "promptTerminalApproval"
        | "riskApprovalTimeoutMs"
      > = {
        sessionId,
        ...(origin === undefined ? {} : { origin }),
        ...(approvalOptions?.personId === undefined
          ? {}
          : { personId: approvalOptions.personId }),
        write,
        ...(approvalOptions?.promptTerminalApproval === undefined
          ? {}
          : {
              promptTerminalApproval: approvalOptions.promptTerminalApproval,
            }),
        ...(approvalOptions?.riskApprovalTimeoutMs === undefined
          ? {}
          : {
              riskApprovalTimeoutMs: approvalOptions.riskApprovalTimeoutMs,
            }),
      };

      if (
        assessment.decision !== null &&
        (assessment.decision.action === "hard_block" ||
          !approvedRiskCategories.includes(assessment.decision.category))
      ) {
        const verdict = await resolveRiskDecision(
          runtime,
          approvalTarget,
          text,
          assessment.decision,
          assessment.source === "model" ? "model" : "rule",
        );
        if (!verdict.allowed) {
          return sessionId;
        }
        if (!approvedRiskCategories.includes(verdict.approvedCategory)) {
          approvedRiskCategories.push(verdict.approvedCategory);
        }
      }

      for (let i = 0; i < APPROVAL_REQUIRED_CATEGORIES.length; i += 1) {
        const nextDecision = assessUnapprovedRiskAction(
          text,
          approvedRiskCategories,
        );
        if (nextDecision === null) {
          break;
        }
        const nextVerdict = await resolveRiskDecision(
          runtime,
          approvalTarget,
          text,
          nextDecision,
          "rule",
        );
        if (!nextVerdict.allowed) {
          return sessionId;
        }
        if (!approvedRiskCategories.includes(nextVerdict.approvedCategory)) {
          approvedRiskCategories.push(nextVerdict.approvedCategory);
        }
      }
    }
  }

  const outcome = await runtime.dispatchService.run(text, {
    notify: write,
    ...(origin === undefined ? {} : { channel: origin }),
    ...(assessed ? { riskAlreadyAssessed: true } : {}),
    ...(approvedRiskCategories.length === 0
      ? {}
      : { approvedRiskCategories }),
    onAgentSelected: (preparation) => {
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
  sessionId?: string,
  approvalOptions?: Pick<
    HandleMessageOptions,
    "personId" | "promptTerminalApproval" | "riskApprovalTimeoutMs"
  >,
): Promise<void> {
  if (text === "") {
    write("用法：/task --background <任务>\n");
    return;
  }

  const assessment = await runtime.dispatchService.assessRisk?.(text, origin);
  const approvedRiskCategories: BlockedActionCategory[] = [];
  const approvalTarget: Pick<
    HandleMessageOptions,
    | "sessionId"
    | "origin"
    | "personId"
    | "write"
    | "promptTerminalApproval"
    | "riskApprovalTimeoutMs"
  > = {
    sessionId,
    ...(origin === undefined ? {} : { origin }),
    ...(approvalOptions?.personId === undefined
      ? {}
      : { personId: approvalOptions.personId }),
    write,
    ...(approvalOptions?.promptTerminalApproval === undefined
      ? {}
      : {
          promptTerminalApproval: approvalOptions.promptTerminalApproval,
        }),
    ...(approvalOptions?.riskApprovalTimeoutMs === undefined
      ? {}
      : { riskApprovalTimeoutMs: approvalOptions.riskApprovalTimeoutMs }),
  };

  if (assessment !== undefined && assessment.decision !== null) {
    const verdict = await resolveRiskDecision(
      runtime,
      approvalTarget,
      text,
      assessment.decision,
      assessment.source === "model" ? "model" : "rule",
    );
    if (!verdict.allowed) {
      return;
    }
    approvedRiskCategories.push(verdict.approvedCategory);

    for (let i = 0; i < APPROVAL_REQUIRED_CATEGORIES.length; i += 1) {
      const nextDecision = assessUnapprovedRiskAction(
        text,
        approvedRiskCategories,
      );
      if (nextDecision === null) {
        break;
      }
      const nextVerdict = await resolveRiskDecision(
        runtime,
        approvalTarget,
        text,
        nextDecision,
        "rule",
      );
      if (!nextVerdict.allowed) {
        return;
      }
      if (!approvedRiskCategories.includes(nextVerdict.approvedCategory)) {
        approvedRiskCategories.push(nextVerdict.approvedCategory);
      }
    }
  }

  const handle = await runtime.dispatchService.start(text, {
    ...(origin === undefined ? {} : { channel: origin }),
    ...(assessment !== undefined ? { riskAlreadyAssessed: true } : {}),
    ...(approvedRiskCategories.length === 0
      ? {}
      : { approvedRiskCategories }),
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

  return "主界面请在 Kotana CLI 里用 /web 管理。\n";
}

/** 渠道消息处理函数；额外提供本轮派活结果，供主界面展示。 */
export interface ChannelMessageHandler {
  (text: string, context?: ChannelMessageContext): Promise<string>;
  /** 读取并清空最近一次处理产生的派活结果；普通聊天返回 null。 */
  takeLastDispatch(): DispatchRunOutcome | null;
  /** 读取并清空最近一次处理产生的可操作错误；没有错误返回 null。 */
  takeLastError(): ActionableError | null;
}

/**
 * 创建渠道（QQ / 主界面）专用的消息处理。
 *
 * 每条消息先读取共享的活动会话，处理完把结果会话写回指针；
 * 因此任一入口切换会话后，其他入口下一条消息都会进入同一会话。
 * 输出先写缓冲，处理完一次性返回，由渠道路由统一分片发送。
 * 渠道提供审批能力时，桌面写操作与该渠道的对话能力一致；主界面没有
 * 「下一条消息」式的交互，因此由统一审批服务登记 pending，等 Web 收件箱答复。
 */
/** 流式文本推送事件。 */
export interface ChatStreamEvent {
  readonly phase: "delta" | "end";
  readonly sessionId: string;
  readonly delta?: string;
}

/** 渠道消息处理可选参数。 */
export interface ChannelMessageHandlerOptions {
  readonly approvals?: ApprovalService;
  readonly onStream?: (event: ChatStreamEvent) => void;
}

export function createChannelMessageHandler(
  runtime: MessageHandlerRuntime,
  origin: MessageOrigin,
  options: ChannelMessageHandlerOptions = {},
): ChannelMessageHandler {
  let lastDispatch: DispatchRunOutcome | null = null;
  let lastError: ActionableError | null = null;

  const handler = (async (
    text: string,
    _context: ChannelMessageContext = {},
  ): Promise<string> => {
    // 渠道活跃记录只用于主动问候优先回到用户刚用过的入口；失败不阻断聊天。
    if (origin === "qq" || origin === "web") {
      await runtime.proactiveService
        ?.recordActivity(origin)
        .catch(() => undefined);
    }

    let ownerPersonId: string | undefined;
    // QQ 入站发送者识别、停聊/恢复意图响应与外部联系人隔离对话。
    const sender = _context.sender;
    if (
      origin === "qq" &&
      sender !== undefined &&
      runtime.relationshipService !== undefined
    ) {
      const evidenceId = `qq:${sender.externalId}:${Date.now()}`;
      const isOwner = await isOwnerQqSender(runtime, sender.externalId);
      const resolved = await runtime.relationshipService
        .resolveInboundSender({
          channel: "qq",
          externalId: sender.externalId,
          ...(sender.displayName === undefined
            ? {}
            : { displayName: sender.displayName }),
          isOwner,
        })
        .catch(() => null);

      if (resolved !== null) {
        const guard = await runtime.relationshipService
          .handleInboundTextGuard(resolved.person.id, text, evidenceId)
          .catch(() => ({ intercepted: false as const }));
        if (guard.intercepted) {
          return guard.reply;
        }

        if (resolved.person.role === "contact") {
          const trimmed = text.trim();
          if (trimmed.startsWith("/")) {
            return "我是本地运行的 AI，外部私聊目前只支持日常交流，不支持执行系统命令。";
          }
          const contactSessionId = `person-chat:${resolved.person.id}`;
          let contactSession = await runtime.sessionService
            .get(contactSessionId)
            .catch(() => null);
          if (!contactSession) {
            contactSession = await runtime.sessionService.create({
              id: contactSessionId,
              title: `社交：${resolved.person.displayName}`,
              kind: "companion",
            });
          }
          const runResult = await runtime.runtimeService.run({
            sessionId: contactSession.id,
            content: trimmed,
            origin: "qq",
            personId: resolved.person.id,
          });
          const guardedOutbound = await runtime.relationshipService.guardOutboundText(
            resolved.person.id,
            runResult.response.content,
          );
          return guardedOutbound.text.trim();
        }
        ownerPersonId = resolved.person.id;
      }
    }

    const active = await runtime.sessionService.getActive();
    const chunks: string[] = [];
    lastDispatch = null;
    lastError = null;
    let streamed = false;
    try {
      const effectiveRuntime =
        runtime.approvalService === undefined && options.approvals !== undefined
          ? { ...runtime, approvalService: options.approvals }
          : runtime;
      const nextSessionId = await handleMessage({
        line: text,
        runtime: effectiveRuntime,
        sessionId: active.id,
        origin,
        ...(ownerPersonId === undefined ? {} : { personId: ownerPersonId }),
        write: (chunk) => chunks.push(chunk),
        ...(options.onStream === undefined
          ? {}
          : {
              onTextDelta: (delta: string) => {
                streamed = true;
                options.onStream?.({
                  phase: "delta",
                  sessionId: active.id,
                  delta,
                });
              },
            }),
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
    } finally {
      if (streamed) {
        options.onStream?.({ phase: "end", sessionId: active.id });
      }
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

/** 本轮写入长期记忆的轻提示；主界面据此告诉用户「Kotana 记住了什么」。 */
export interface WebChatMemoryHint {
  readonly id: string;
  readonly type: "fact" | "preference" | "instruction" | "event" | "note";
  readonly content: string;
}

/** 主界面一轮对话的完整结果。 */
export interface WebChatTurnResult {
  readonly text: string;
  readonly dispatch: DispatchRecord | null;
  readonly error: ActionableError | null;
  readonly memoryWritten: readonly WebChatMemoryHint[];
}

/**
 * 创建主界面专用的对话处理。
 *
 * 复用与 CLI / QQ 完全相同的消息处理，只在外面补两件主界面需要的事实：
 * 本轮派活记录，以及本轮真正写入（新增或覆盖）的长期记忆。
 * 记忆写入由共享链路完成，这里只做前后快照比较，不另写一套抽取逻辑。
 */
export function createWebChatHandler(
  runtime: MessageHandlerRuntime,
  options: ChannelMessageHandlerOptions = {},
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

/** 判断 QQ 入站发送者是否属于绑定人（未登记外部联系人前默认按绑定人处理以保持旧行为兼容）。 */
async function isOwnerQqSender(
  runtime: MessageHandlerRuntime,
  externalId: string,
): Promise<boolean> {
  const profiles = await runtime.relationshipService?.listProfiles().catch(() => []);
  if (!profiles || profiles.length === 0) {
    return true;
  }
  const exact = profiles.find((person) =>
    person.identities.some(
      (id) => id.channel === "qq" && id.externalId === externalId,
    ),
  );
  if (exact) {
    return exact.role === "owner";
  }
  const owner = profiles.find((person) => person.role === "owner");
  if (!owner) {
    return true;
  }
  const ownerHasQq = owner.identities.some((id) => id.channel === "qq");
  return !ownerHasQq;
}

/** 只返回本轮新增或覆盖、且来源是主界面的记忆，避免把并发写入算进来。 */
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
