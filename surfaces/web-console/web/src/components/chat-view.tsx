import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowUp,
  Brain,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileText,
  Folder,
  Leaf,
  Moon,
  PanelRight,
  Sun,
} from "lucide-react";
import type {
  ActionPreview,
  ApprovalRequest,
  ApprovalRespondResult,
  CapabilitiesView,
  CapabilityExecutorView,
  CapabilityScenarioView,
  DispatchRecord,
  ErrorAction,
  ErrorView,
  ExecutionControlView,
  InsightReport,
  Memory,
  Message,
  Persona,
  ProviderConfigView,
  Session,
} from "@/lib/types";
import type { SendMessageResult } from "@/lib/store";
import {
  firstSuccessScenarios,
  scenarioRunText,
} from "@/lib/first-success";
import { formatDuration, formatTime } from "@/lib/format";
import {
  EXECUTOR_STATUS_META,
  MEMORY_TYPE_LABELS,
  STEP_KIND_BADGES,
  approvalOriginLabel,
  buildChatTimeline,
  createDispatchChatEvent,
  createErrorChatEvent,
  createMemoryChatEvent,
  createOutputChatEvent,
  createUserChatEvent,
  messageOriginLabel,
  syncDispatchEvents,
  type ChatTimelineEvent,
  type DispatchChatEvent,
  type MemoryChatEvent,
  type SystemChatEvent,
} from "@/lib/chat-timeline";
import {
  CONSOLE_THEMES,
  type ConsoleTheme,
  type UiPreferencesSnapshot,
  type UiPreferencesStore,
} from "@/lib/ui-preferences";
import { UI_FEATURE_FLAGS, type NavTarget } from "@/lib/views";
import { ActionableErrorCard } from "./actionable-error-card";
import { ButlerAvatar } from "./butler-avatar";
import { StatusBadge } from "./desk-ui";

/**
 * chat 一级主页面。
 *
 * 与 CLI / QQ 共用同一条全局活动会话与消息处理链路；
 * 对话流内精确区分用户跨端消息、管家回复（含主动关心）、派活工单卡、
 * 记忆写入轻提示、命令输出与可操作错误卡，并在输入舱上方内联展示桌面写操作审批。
 */
export function ChatView({
  sessions,
  activeSessionId,
  provider = null,
  providerReady = false,
  persona = null,
  memories = [],
  insight = null,
  dispatches = [],
  dispatchDetails = {},
  approvals = [],
  onRespondApproval,
  executionControl,
  onResumeExecution,
  capabilities = null,
  capabilitiesLoading = false,
  streamingReply = null,
  prefs,
  prefsStore,
  onOpenAvatarModal,
  onSend,
  onActivate,
  onOpenOrder,
  onOpenNav,
  onOpenView,
  onErrorAction,
  onCancelDispatch,
  onRetryDispatch,
}: {
  sessions: readonly Session[];
  activeSessionId: string | null;
  provider?: ProviderConfigView | null;
  providerReady?: boolean;
  persona?: Persona | null;
  memories?: readonly Memory[];
  insight?: InsightReport | null;
  dispatches?: readonly DispatchRecord[];
  dispatchDetails?: Readonly<Record<string, DispatchRecord | null>>;
  approvals?: readonly ApprovalRequest[];
  onRespondApproval?: (
    id: string,
    approved: boolean,
  ) => Promise<ApprovalRespondResult>;
  executionControl?: ExecutionControlView;
  onResumeExecution?: () => void;
  capabilities?: CapabilitiesView | null;
  capabilitiesLoading?: boolean;
  streamingReply?: {
    readonly sessionId: string | null;
    readonly text: string;
  } | null;
  prefs: UiPreferencesSnapshot;
  prefsStore: UiPreferencesStore;
  onOpenAvatarModal: () => void;
  onSend: (text: string) => Promise<SendMessageResult>;
  onActivate: (sessionId: string) => Promise<Session>;
  onOpenOrder: (id: string) => void;
  onOpenNav?: (target: NavTarget, agentId?: string) => void;
  onOpenView?: (view: ErrorView, agentId?: string) => void;
  onErrorAction?: (action: ErrorAction) => void;
  onCancelDispatch?: (id: string) => void | Promise<void>;
  onRetryDispatch?: (id: string) => void | Promise<void>;
}) {
  const session = useMemo(
    () => pickSession(sessions, activeSessionId),
    [sessions, activeSessionId],
  );
  const messages = useMemo(() => conversationMessages(session), [session]);
  const scenarios = useMemo(
    () => firstSuccessScenarios(capabilities, providerReady === true),
    [capabilities, providerReady],
  );
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [pendingUser, setPendingUser] = useState<{
    readonly text: string;
    readonly createdAt: string;
    readonly prevUserCount: number;
  } | null>(null);
  const [events, setEvents] = useState<readonly ChatTimelineEvent[]>([]);

  // 切换会话时清空旧会话的局部事件卡片与待确认用户消息，防止跨会话串线。
  useEffect(() => {
    setEvents([]);
    setPendingUser(null);
  }, [session?.id]);

  // 将本轮派活事件与快照里的实时派活状态合并，取消/完成/步骤增长自动同步到卡片。
  const liveEvents = useMemo(
    () => syncDispatchEvents(events, dispatches, dispatchDetails),
    [events, dispatches, dispatchDetails],
  );
  const timeline = useMemo(
    () => buildChatTimeline(messages, liveEvents),
    [messages, liveEvents],
  );
  const currentUserCount = messages.filter((item) => item.role === "user").length;
  const showPendingUser =
    pendingUser !== null && currentUserCount <= pendingUser.prevUserCount;
  const activeStreamingText =
    streamingReply !== null &&
    streamingReply.text.length > 0 &&
    (streamingReply.sessionId === null || streamingReply.sessionId === session?.id)
      ? streamingReply.text
      : null;

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [
    session?.id,
    timeline.length,
    sending,
    pendingUser?.text,
    activeStreamingText?.length,
  ]);

  const approvalPending = approvals.length > 0;
  const paused = executionControl?.paused === true;
  const personaName = persona?.name?.trim() || "Kotana";
  const canSend =
    draft.trim() !== "" &&
    !sending &&
    !paused &&
    (session === null || session.status === "active");

  async function switchSession(sessionId: string): Promise<void> {
    if (!sessionId || sessionId === session?.id || switching) return;
    setSwitching(true);
    try {
      await onActivate(sessionId);
    } catch (switchError) {
      setEvents((previous) => [
        ...previous,
        createErrorChatEvent(describeError(switchError)),
      ]);
    } finally {
      setSwitching(false);
    }
  }

  function useExample(text: string): void {
    setDraft(text);
    textareaRef.current?.focus();
  }

  async function runScenario(scenario: CapabilityScenarioView): Promise<void> {
    await execute(scenarioRunText(scenario));
  }

  async function send(): Promise<void> {
    await execute(draft.trim());
  }

  async function execute(rawText: string): Promise<void> {
    const text = rawText.trim();
    if (!text || sending || paused) return;

    const sentAtIso = new Date().toISOString();
    const prevUserCount = messages.filter((item) => item.role === "user").length;
    setSending(true);
    setDraft("");
    setPendingUser({ text, createdAt: sentAtIso, prevUserCount });

    try {
      const result = await onSend(text);
      const dispatch = result.dispatch;
      const memoriesWritten = result.memoryWritten ?? [];
      const nextSession = pickSession(result.sessions, result.activeSessionId);
      const nextMessages = conversationMessages(nextSession);
      const nextUserCount = nextMessages.filter((item) => item.role === "user").length;
      const persistedUser =
        nextSession?.id === session?.id
          ? nextUserCount > prevUserCount
          : nextMessages.some(
              (item) => item.role === "user" && item.content.trim() === text,
            );
      const nextEvents: ChatTimelineEvent[] = [];

      // 若本次请求未落盘为会话消息（例如风控拦截、命令输出或派活），保留用户原话防止吞消息。
      if (!persistedUser) {
        nextEvents.push(createUserChatEvent(text, sentAtIso));
      }

      if (result.error && dispatch === null) {
        nextEvents.push(
          createErrorChatEvent(
            result.error ?? "这一轮没有完成。",
            result.error ?? null,
          ),
        );
      }

      if (dispatch !== null) {
        nextEvents.push(
          createDispatchChatEvent(dispatch, text, result.reply, memoriesWritten),
        );
      } else {
        if (!isReflected(result) && !result.error && result.reply.trim() !== "") {
          nextEvents.push(createOutputChatEvent(result.reply));
        }

        if (memoriesWritten.length > 0) {
          nextEvents.push(createMemoryChatEvent(memoriesWritten));
        }
      }

      if (nextEvents.length > 0) {
        setEvents((previous) => [...previous, ...nextEvents]);
      }
    } catch (sendError) {
      setEvents((previous) => [
        ...previous,
        createUserChatEvent(text, sentAtIso),
        createErrorChatEvent(describeError(sendError)),
      ]);
    } finally {
      setPendingUser(null);
      setSending(false);
    }
  }

  const isCompanionSession =
    session === null ||
    session.kind === "companion" ||
    session.id === "kotana-companion";
  const headerTitle =
    session?.title?.trim() ||
    (isCompanionSession ? "长期主对话" : session?.id ?? "chat");

  return (
    <section className="relative flex h-full min-h-0 flex-col overflow-hidden">
      {/* 顶栏：当前会话说明 + 窄屏会话下拉 + 正式主题切换胶囊 + 管家侧栏开关 */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-desk-line bg-desk-surface px-5 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-[14px] font-semibold text-desk-ink">
                {headerTitle}
              </h1>
              <span className="rounded-full bg-desk-teal-soft px-2 py-0.5 text-[11px] font-medium text-desk-teal">
                {isCompanionSession ? "QQ / CLI 实时共享" : describeSession(session)}
              </span>
              {!providerReady ? (
                <button
                  type="button"
                  onClick={() => onOpenView?.("settings")}
                  className="rounded-full bg-desk-amber-soft px-2 py-0.5 text-[11px] font-medium text-desk-amber transition hover:opacity-85"
                >
                  模型未配置 · 去设置
                </button>
              ) : null}
            </div>
            {UI_FEATURE_FLAGS.showChatSubtitle ? (
              <p className="mt-0.5 hidden truncate text-[12px] text-desk-muted sm:block">
                直接聊天、派代码给 dsh、派文档给豆包，或让 {personaName} 顺手打开软件与网页
              </p>
            ) : null}
          </div>

          {sessions.length > 1 ? (
            <select
              aria-label="切换会话"
              value={session?.id ?? ""}
              onChange={(event) => void switchSession(event.target.value)}
              disabled={switching}
              className="max-w-[180px] rounded-xl border border-desk-line bg-desk-surface-2 px-2.5 py-1 text-[12px] text-desk-ink outline-none lg:hidden"
            >
              {sessions.map((item) => (
                <option key={item.id} value={item.id}>
                  {sessionOptionLabel(item)}
                </option>
              ))}
            </select>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <ThemeSwitcher
            value={prefs.theme}
            onChange={(next) => prefsStore.setTheme(next)}
          />

          {UI_FEATURE_FLAGS.showChatInspector ? (
            <button
              type="button"
              onClick={() => prefsStore.setInspectorOpen(!prefs.inspectorOpen)}
              aria-pressed={prefs.inspectorOpen}
              title="展开或收起右侧状态侧栏"
              className={
                prefs.inspectorOpen
                  ? "hidden items-center gap-1.5 rounded-xl border border-desk-teal/30 bg-desk-teal-soft px-3 py-1.5 text-[12px] font-semibold text-desk-teal transition xl:inline-flex"
                  : "hidden items-center gap-1.5 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-1.5 text-[12px] font-medium text-desk-ink-2 transition hover:text-desk-ink xl:inline-flex"
              }
            >
              <PanelRight className="size-3.5" aria-hidden="true" />
              <span>状态侧栏</span>
            </button>
          ) : null}
        </div>
      </header>

      {/* 全局急停提示条 */}
      {paused ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-desk-red/25 bg-desk-red-soft px-5 py-2 text-[12px] text-desk-red">
          <span>
            <strong className="font-semibold">全局已急停</strong> · 正在跑和排队的活均已停下，CLI / QQ / 主界面暂停接新活。
          </span>
          {onResumeExecution ? (
            <button
              type="button"
              onClick={onResumeExecution}
              className="rounded-lg bg-desk-red px-2.5 py-1 text-[11.5px] font-semibold text-white transition hover:opacity-90"
            >
              恢复接活
            </button>
          ) : null}
        </div>
      ) : null}

      {/* 主体：中间对话流 + 右侧可折叠管家侧栏 */}
      <div className="flex min-h-0 flex-1">
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div
            ref={scrollRef}
            className="min-h-0 flex-1 overflow-y-auto px-4 pb-52 pt-6 sm:px-8"
          >
            <div className="mx-auto flex min-h-full w-full max-w-[820px] flex-col">
              {timeline.length === 0 && !showPendingUser && activeStreamingText === null ? (
                <WelcomePanel
                  personaName={personaName}
                  prefs={prefs}
                  onOpenAvatarModal={onOpenAvatarModal}
                  hasSession={session !== null}
                  scenarios={scenarios}
                  providerReady={providerReady === true}
                  loading={capabilitiesLoading}
                  onUse={useExample}
                  onRun={runScenario}
                  onOpenView={onOpenView}
                />
              ) : (
                <div className="flex flex-col gap-6">
                  {timeline.map((item) => {
                    switch (item.kind) {
                      case "user-message":
                        return (
                          <UserBubble
                            key={item.key}
                            message={item.message}
                          />
                        );
                      case "assistant-message":
                        return (
                          <AssistantBubble
                            key={item.key}
                            message={item.message}
                            personaName={personaName}
                            prefs={prefs}
                            onOpenAvatarModal={onOpenAvatarModal}
                          />
                        );
                      case "dispatch-card":
                        return (
                          <DispatchTimelineCard
                            key={item.key}
                            event={item.event}
                            onOpenOrder={onOpenOrder}
                            onErrorAction={onErrorAction}
                            onCancel={onCancelDispatch}
                            onRetry={onRetryDispatch}
                          />
                        );
                      case "memory-card":
                        return (
                          <MemoryTimelineCard
                            key={item.key}
                            event={item.event}
                            onOpenMemory={
                              onOpenNav
                                ? () => onOpenNav({ view: "memory", tab: "memories" })
                                : undefined
                            }
                          />
                        );
                      case "system-card":
                        return (
                          <SystemTimelineCard
                            key={item.key}
                            event={item.event}
                            onErrorAction={onErrorAction}
                          />
                        );
                    }
                  })}
                </div>
              )}

              {showPendingUser && pendingUser !== null ? (
                <div className="mt-6">
                  <UserBubble
                    message={{
                      id: "pending-user",
                      role: "user",
                      content: pendingUser.text,
                      createdAt: pendingUser.createdAt,
                      metadata: { origin: "web" },
                    }}
                  />
                </div>
              ) : null}

              {activeStreamingText !== null ? (
                <div className="mt-6">
                  <AssistantBubble
                    message={{
                      id: "streaming-reply",
                      role: "assistant",
                      content: activeStreamingText,
                      createdAt: new Date().toISOString(),
                    }}
                    personaName={personaName}
                    prefs={prefs}
                    onOpenAvatarModal={onOpenAvatarModal}
                  />
                </div>
              ) : null}
            </div>
          </div>

          {/* 底部悬浮输入舱（含内联桌面写操作待审批条） */}
          <div
            className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center px-4 pb-3.5 pt-10"
            style={{ background: "var(--k-dock-fade)" }}
          >
            <div className="pointer-events-auto w-full max-w-[820px]">
              {approvals.length > 0 && onRespondApproval ? (
                <InlineApprovalDock
                  approvals={approvals}
                  onRespond={onRespondApproval}
                />
              ) : null}

              <div
                className="rounded-2xl border border-desk-line-2 bg-desk-surface p-3 transition focus-within:ring-2"
                style={{
                  boxShadow: "var(--k-shadow-dock)",
                  ["--tw-ring-color" as string]: "var(--k-brand-ring)",
                }}
              >
                {UI_FEATURE_FLAGS.showChatCompactExamples ? (
                  <CompactExamples scenarios={scenarios} onUse={useExample} />
                ) : null}

                <textarea
                  ref={textareaRef}
                  aria-label="chat 输入"
                  rows={2}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      void send();
                    }
                  }}
                  disabled={sending || paused || session?.status === "closed"}
                  placeholder={
                    paused
                      ? "当前已急停，恢复后可继续发送…"
                      : session?.status === "closed"
                        ? "该会话已关闭，请在左侧切换到活动会话…"
                        : sending
                          ? approvalPending
                            ? "等你在上方审批条确认后继续执行…"
                            : `正在由 ${personaName} 处理…`
                          : `和${personaName}聊点什么，或直接交代任务（Enter 发送，Shift+Enter 换行）`
                  }
                  className="min-h-[48px] w-full resize-none border-0 bg-transparent px-1 py-0.5 text-[13.5px] leading-6 text-desk-ink outline-none placeholder:text-desk-muted disabled:cursor-not-allowed"
                />

                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2 text-[11.5px] text-desk-muted">
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-desk-surface-2 px-2.5 py-1 font-mono text-desk-ink-2">
                      <i
                        aria-hidden="true"
                        className="size-1.5 rounded-full"
                        style={{
                          background: providerReady
                            ? "var(--k-ok)"
                            : "var(--k-warn)",
                        }}
                      />
                      {provider
                        ? provider.model ?? provider.provider
                        : "未连接模型"}
                    </span>
                    {UI_FEATURE_FLAGS.showChatCompactExamples ? (
                      <span className="hidden truncate sm:inline">
                        自动分流闲聊 · 本机轻动作 · 派活给执行者
                      </span>
                    ) : null}
                  </div>

                  <button
                    type="button"
                    onClick={() => void send()}
                    disabled={!canSend}
                    aria-label={sending ? "发送中" : "发送消息"}
                    className={
                      canSend
                        ? "inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 py-1.5 text-[12px] font-semibold text-white transition hover:opacity-90"
                        : "inline-flex shrink-0 cursor-not-allowed items-center gap-1.5 rounded-xl bg-desk-surface-2 px-3.5 py-1.5 text-[12px] font-medium text-desk-muted"
                    }
                  >
                    <span>{sending ? "处理中" : "发送"}</span>
                    <ArrowUp className="size-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        {UI_FEATURE_FLAGS.showChatInspector && prefs.inspectorOpen ? (
          <ButlerInspector
            persona={persona}
            personaName={personaName}
            prefs={prefs}
            onOpenAvatarModal={onOpenAvatarModal}
            capabilities={capabilities}
            memories={memories}
            insight={insight}
            onOpenNav={onOpenNav}
          />
        ) : null}
      </div>
    </section>
  );
}

/* ---------- 顶栏主题切换器 ---------- */

function ThemeSwitcher({
  value,
  onChange,
}: {
  value: ConsoleTheme;
  onChange: (theme: ConsoleTheme) => void;
}) {
  return (
    <div
      role="group"
      aria-label="界面主题切换"
      className="flex items-center gap-0.5 rounded-xl border border-desk-line bg-desk-surface-2 p-1 text-[12px]"
    >
      {CONSOLE_THEMES.map((item) => {
        const active = item.value === value;
        const Icon =
          item.value === "porcelain"
            ? Sun
            : item.value === "abyss"
              ? Moon
              : Leaf;

        return (
          <button
            key={item.value}
            type="button"
            aria-pressed={active}
            title={item.title}
            onClick={() => onChange(item.value)}
            className={
              active
                ? "flex items-center gap-1 rounded-lg bg-desk-surface px-2.5 py-1 font-semibold text-desk-teal shadow-[var(--k-shadow-sm)]"
                : "flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium text-desk-muted transition hover:text-desk-ink"
            }
          >
            <Icon className="size-3.5" aria-hidden="true" />
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ---------- 对话消息与卡片组件 ---------- */

function UserBubble({ message }: { message: Message }) {
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2 text-[11.5px] text-desk-muted">
        <span>{messageOriginLabel(message.metadata)}</span>
        <span className="font-mono">{formatTime(message.createdAt)}</span>
      </div>
      <div
        className="max-w-[78%] whitespace-pre-wrap rounded-2xl rounded-tr-sm px-4 py-2.5 text-[14px] leading-7 shadow-sm"
        style={{
          background: "var(--k-user-bubble)",
          color: "var(--k-user-ink)",
        }}
      >
        {message.content}
      </div>
    </div>
  );
}

function AssistantBubble({
  message,
  personaName,
  prefs,
  onOpenAvatarModal,
}: {
  message: Message;
  personaName: string;
  prefs: Pick<UiPreferencesSnapshot, "activeAvatarId" | "savedAvatars">;
  onOpenAvatarModal: () => void;
}) {
  const isProactive = message.metadata?.["proactive"] === true;

  return (
    <article className="flex items-start gap-3.5">
      <ButlerAvatar
        prefs={prefs}
        alt={personaName}
        className="mt-0.5 size-10 rounded-2xl shadow-[var(--k-shadow-sm)]"
        onClick={onOpenAvatarModal}
      />
      <div className="min-w-0 flex-1">
        <div className="mb-1.5 flex flex-wrap items-center gap-2 text-[12px]">
          <b className="font-bold text-desk-ink">{personaName}</b>
          {isProactive ? (
            <span className="rounded-md bg-desk-teal-soft px-2 py-0.5 text-[11px] font-medium text-desk-teal">
              ✦ 主动关心
            </span>
          ) : null}
          <span className="font-mono text-[11.5px] text-desk-muted">
            {formatTime(message.createdAt)}
          </span>
        </div>
        <div
          className="rounded-2xl rounded-tl-sm border border-desk-line px-4 py-3 text-[14px] text-desk-ink"
          style={{
            background: "var(--k-bot-bubble)",
            boxShadow: "var(--k-shadow-sm)",
          }}
        >
          <Markdown source={message.content} />
        </div>
      </div>
    </article>
  );
}

function DispatchTimelineCard({
  event,
  onOpenOrder,
  onErrorAction,
  onCancel,
  onRetry,
}: {
  event: DispatchChatEvent;
  onOpenOrder: (id: string) => void;
  onErrorAction?: (action: ErrorAction) => void;
  onCancel?: (id: string) => void | Promise<void>;
  onRetry?: (id: string) => void | Promise<void>;
}) {
  const canCancel =
    event.status !== "completed" &&
    event.status !== "failed" &&
    event.status !== "timed-out" &&
    event.status !== "cancelled";
  const canRetry =
    event.status === "failed" ||
    event.status === "timed-out" ||
    event.status === "cancelled";

  const executorText = event.agentName || event.agentId || "Kotana 自己做";
  const routeBadge = event.capabilityLabel
    ? `${event.capabilityLabel} → ${executorText}`
    : executorText;

  return (
    <div className="pl-0 sm:pl-[54px]">
      <div
        className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface text-[12.5px]"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-desk-line bg-desk-surface-2 px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-desk-ink">{event.title}</span>
            <span className="rounded-md border border-desk-line bg-desk-surface px-2 py-0.5 text-[11.5px] font-medium text-desk-ink-2">
              {routeBadge}
            </span>
            {event.fallbackReason ? (
              <span
                title={event.fallbackReason}
                className="rounded-md bg-desk-amber-soft px-2 py-0.5 text-[11px] text-desk-amber"
              >
                备选接手
              </span>
            ) : null}
            <span className="font-mono text-[11px] text-desk-muted">
              {event.dispatchId}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {event.durationMs !== undefined ? (
              <span className="font-mono text-[11px] text-desk-muted">
                {formatDuration(event.durationMs)}
              </span>
            ) : null}
            <StatusBadge tone={event.tone} label={event.statusLabel} />
          </div>
        </div>

        <div className="space-y-3 p-4">
          {event.body ? (
            <p className="max-h-72 overflow-y-auto whitespace-pre-wrap text-[13px] leading-6 text-desk-ink">
              {event.body}
            </p>
          ) : null}

          {event.steps.length > 0 ? (
            <ol className="space-y-1.5 pl-0.5">
              {event.steps.slice(-6).map((step, index) => {
                const kindBadge = STEP_KIND_BADGES[step.kind];
                return (
                  <li
                    key={`${step.at}-${index}`}
                    className="flex items-baseline gap-2 text-[12px]"
                  >
                    <span className="shrink-0 font-mono text-[11px] text-desk-muted">
                      {formatTime(step.at)}
                    </span>
                    {kindBadge ? (
                      <span className="shrink-0 rounded bg-desk-surface-2 px-1.5 py-px text-[10.5px] text-desk-muted">
                        {kindBadge}
                      </span>
                    ) : null}
                    <span className="truncate text-desk-ink-2">{step.title}</span>
                  </li>
                );
              })}
            </ol>
          ) : null}

          {event.artifacts.length > 0 || event.memories.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {event.artifacts.map((artifact) => (
                <span
                  key={`${artifact.kind}-${artifact.path}`}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 py-1 text-[11.5px] text-desk-ink-2"
                >
                  {artifact.kind === "directory" ? (
                    <Folder className="size-3.5 shrink-0 text-desk-muted" />
                  ) : (
                    <FileText className="size-3.5 shrink-0 text-desk-muted" />
                  )}
                  <span className="truncate font-medium">{artifact.label}</span>
                  <span className="truncate font-mono text-[11px] text-desk-muted">
                    {artifact.path}
                  </span>
                </span>
              ))}

              {event.memories.map((memory) => (
                <span
                  key={memory.id}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-lg bg-desk-teal-soft px-2.5 py-1 text-[11.5px] font-medium text-desk-teal"
                >
                  <Brain className="size-3.5 shrink-0" />
                  <span className="shrink-0 opacity-80">
                    [{MEMORY_TYPE_LABELS[memory.type]}]
                  </span>
                  <span className="truncate">{memory.content.trim()}</span>
                </span>
              ))}
            </div>
          ) : null}

          {event.error ? (
            <ActionableErrorCard
              error={event.error}
              onAction={(action) => onErrorAction?.(action)}
            />
          ) : null}

          <div className="flex flex-wrap items-center gap-3 border-t border-desk-line pt-2.5 text-[11.5px]">
            <button
              type="button"
              onClick={() => onOpenOrder(event.dispatchId)}
              className="font-medium text-desk-teal transition hover:underline"
            >
              在工单中查看 →
            </button>
            {canCancel ? (
              <button
                type="button"
                onClick={() => void onCancel?.(event.dispatchId)}
                className="font-medium text-desk-red transition hover:underline"
              >
                取消派活
              </button>
            ) : null}
            {canRetry ? (
              <button
                type="button"
                onClick={() => void onRetry?.(event.dispatchId)}
                className="font-medium text-desk-ink-2 transition hover:text-desk-teal hover:underline"
              >
                重试此单
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function MemoryTimelineCard({
  event,
  onOpenMemory,
}: {
  event: MemoryChatEvent;
  onOpenMemory?: () => void;
}) {
  return (
    <div className="pl-0 sm:pl-[54px]">
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-desk-teal/25 bg-desk-teal-soft/45 px-3.5 py-2.5 text-[12px]">
        <span className="inline-flex items-center gap-1.5 font-semibold text-desk-teal">
          <Brain className="size-3.5" aria-hidden="true" />
          Kotana 记住了
        </span>
        <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
          {event.memories.map((item) => (
            <span
              key={item.id}
              className="rounded-lg bg-desk-surface px-2 py-0.5 text-[11.5px] text-desk-ink-2"
            >
              <strong className="mr-1 font-medium text-desk-teal">
                {MEMORY_TYPE_LABELS[item.type]}
              </strong>
              {item.content.trim()}
            </span>
          ))}
        </div>
        {onOpenMemory ? (
          <button
            type="button"
            onClick={onOpenMemory}
            className="text-[11.5px] font-medium text-desk-teal hover:underline"
          >
            管理记忆
          </button>
        ) : null}
      </div>
    </div>
  );
}

function SystemTimelineCard({
  event,
  onErrorAction,
}: {
  event: SystemChatEvent;
  onErrorAction?: (action: ErrorAction) => void;
}) {
  const isError = event.tone === "failed";

  return (
    <div className="pl-0 sm:pl-[54px]">
      <div
        className={
          isError
            ? "rounded-2xl border border-desk-red/30 bg-desk-red-soft/45 px-4 py-3 text-[12.5px]"
            : "rounded-2xl border border-desk-line bg-desk-surface-2 px-4 py-3 text-[12.5px]"
        }
      >
        <div className="flex items-center justify-between gap-2">
          <span
            className={
              isError
                ? "font-semibold text-desk-red"
                : "font-semibold text-desk-ink"
            }
          >
            {event.title}
          </span>
          <span className="font-mono text-[11px] text-desk-muted">
            {formatTime(event.createdAt)}
          </span>
        </div>
        {event.body ? (
          <p className="mt-1.5 whitespace-pre-wrap leading-6 text-desk-ink-2">
            {event.body}
          </p>
        ) : null}
        {event.error ? (
          <div className="mt-2">
            <ActionableErrorCard
              error={event.error}
              onAction={(action) => onErrorAction?.(action)}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

/* ---------- 紧贴输入舱上方的内联审批条 ---------- */

function InlineApprovalDock({
  approvals,
  onRespond,
}: {
  approvals: readonly ApprovalRequest[];
  onRespond: (
    id: string,
    approved: boolean,
  ) => Promise<ApprovalRespondResult>;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 3_000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const current = approvals[0]!;
  const remaining = Math.max(
    0,
    Math.round((Date.parse(current.expiresAt) - now) / 1000),
  );
  const busy = busyId === current.id;

  async function handleRespond(id: string, approved: boolean): Promise<void> {
    setBusyId(id);
    try {
      const result = await onRespond(id, approved);
      if (!result.ok) {
        setNotice(
          result.reason === "already-handled"
            ? "这条审批已在其他入口处理。"
            : result.reason === "forbidden"
              ? "当前入口无权处理该审批，请换 CLI 或 QQ 答复。"
              : "审批已过期失效，请重新发起。",
        );
      }
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "提交审批失败，请再点一次。",
      );
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div
      aria-label="待审批操作"
      className="mb-2.5 rounded-2xl border px-4 py-2.5 text-[12px] shadow-md"
      style={{
        background: "var(--k-warn-soft)",
        borderColor: "var(--k-warn-border)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className="flex h-7 min-w-10 shrink-0 items-center justify-center rounded-lg border bg-desk-surface px-1.5 font-mono text-[11.5px] font-bold"
            style={{
              color: remaining <= 10 ? "var(--k-bad)" : "var(--k-warn)",
              borderColor: "var(--k-warn-border)",
            }}
          >
            {remaining > 0 ? `${remaining}s` : "过期"}
          </span>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-desk-amber">
                待审批{approvals.length > 1 ? ` (1/${approvals.length})` : ""} · 来源 {approvalOriginLabel(current.origin)}
              </span>
              <span className="truncate font-medium text-desk-ink">
                {current.title}
              </span>
            </div>
            <p className="mt-0.5 truncate text-[11.5px] text-desk-ink-2">
              {current.preview?.summary ?? current.argsPreview ?? current.detail}
            </p>
          </div>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          {current.preview || current.argsPreview ? (
            <button
              type="button"
              onClick={() => setShowPreview((prev) => !prev)}
              className="inline-flex items-center gap-0.5 text-[11.5px] text-desk-ink-2 hover:text-desk-ink"
            >
              <span>详情</span>
              {showPreview ? (
                <ChevronUp className="size-3.5" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
            </button>
          ) : null}
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleRespond(current.id, false)}
            className="rounded-xl border border-desk-line bg-desk-surface px-3 py-1.5 text-[12px] font-medium text-desk-ink-2 transition hover:border-desk-red hover:text-desk-red disabled:opacity-50"
          >
            拒绝
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleRespond(current.id, true)}
            className="rounded-xl bg-desk-teal px-3.5 py-1.5 text-[12px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
          >
            批准并执行
          </button>
        </div>
      </div>

      {showPreview ? (
        <ApprovalPreviewDetail
          approval={current}
          preview={current.preview}
        />
      ) : null}

      {notice ? (
        <p className="mt-1.5 text-[11.5px] text-desk-red">{notice}</p>
      ) : null}
    </div>
  );
}

function ApprovalPreviewDetail({
  approval,
  preview,
}: {
  approval: ApprovalRequest;
  preview: ActionPreview | undefined;
}) {
  return (
    <div className="mt-2 space-y-1 rounded-xl border border-desk-line bg-desk-surface p-2.5 text-[11.5px] text-desk-ink-2">
      {approval.taskText ? (
        <p>
          <span className="text-desk-muted">关联任务：</span>
          {approval.taskText}
        </p>
      ) : null}
      {preview ? (
        <>
          <PreviewField
            label="动作类型"
            value={`${preview.kind === "desktop" ? "桌面操作" : "本机动作"} · ${preview.action}`}
          />
          <PreviewField label="目标应用" value={preview.target} />
          <PreviewField label="目标窗口" value={preview.window} />
          <PreviewField label="目标元素" value={preview.element} />
          <PreviewField label="输入或点击" value={preview.content} />
          <PreviewField label="打开地址" value={preview.address} />
          <PreviewField label="消息对象" value={preview.recipient} />
        </>
      ) : null}
      {approval.argsPreview ? (
        <pre className="max-h-24 overflow-y-auto whitespace-pre-wrap break-all rounded-lg bg-desk-surface-2 px-2 py-1.5 font-mono text-[11px]">
          {approval.argsPreview}
        </pre>
      ) : null}
    </div>
  );
}

function PreviewField({
  label,
  value,
}: {
  label: string;
  value: string | undefined;
}) {
  if (!value) return null;
  return (
    <p className="break-all">
      <span className="text-desk-muted">{label}：</span>
      <span>{value}</span>
    </p>
  );
}

/* ---------- 右侧可折叠管家侧栏 ---------- */

function ButlerInspector({
  persona,
  personaName,
  prefs,
  onOpenAvatarModal,
  capabilities,
  memories,
  insight,
  onOpenNav,
}: {
  persona: Persona | null;
  personaName: string;
  prefs: Pick<UiPreferencesSnapshot, "activeAvatarId" | "savedAvatars">;
  onOpenAvatarModal: () => void;
  capabilities: CapabilitiesView | null;
  memories: readonly Memory[];
  insight: InsightReport | null;
  onOpenNav?: (target: NavTarget, agentId?: string) => void;
}) {
  const activeMemories = useMemo(
    () => memories.filter((item) => item.status === "active").slice(0, 3),
    [memories],
  );
  const analysis = insight?.analysis ?? null;
  const topApp = useMemo(() => {
    if (!analysis || analysis.apps.length === 0) return null;
    return [...analysis.apps].sort((a, b) => b.ms - a.ms)[0] ?? null;
  }, [analysis]);

  return (
    <aside
      aria-label="状态侧栏"
      className="hidden w-[276px] shrink-0 flex-col justify-between overflow-y-auto border-l border-desk-line bg-desk-surface-2 p-4 xl:flex"
    >
      <div className="space-y-4">
        <div className="flex flex-col items-center rounded-2xl border border-desk-line bg-desk-surface p-4 text-center shadow-[var(--k-shadow-sm)]">
          <ButlerAvatar
            prefs={prefs}
            hd
            alt={personaName}
            className="kn-bob size-20 rounded-2xl ring-2 ring-desk-teal-soft"
            onClick={onOpenAvatarModal}
            editableHint
          />
          <div className="mt-2.5 flex items-center gap-1.5">
            <span className="text-[14px] font-bold text-desk-ink">{personaName}</span>
            <span className="rounded-md bg-desk-teal-soft px-1.5 py-0.5 text-[11px] font-medium text-desk-teal">
              独立个体
            </span>
          </div>
          <p className="mt-1 line-clamp-3 text-[12px] leading-relaxed text-desk-muted">
            {persona?.summary?.trim() ||
              "本地运行的独立数字个体；日常可自然交流与自主生活，需要时也可协助处理轻动作或派活给执行者。"}
          </p>
          <div className="mt-2.5 flex items-center gap-2">
            <button
              type="button"
              onClick={onOpenAvatarModal}
              className="inline-flex items-center gap-1 rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 py-1 text-[11.5px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal"
            >
              <Camera className="size-3" />
              头像管理
            </button>
            {onOpenNav ? (
              <button
                type="button"
                onClick={() => onOpenNav({ view: "memory", tab: "companion" })}
                className="rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 py-1 text-[11.5px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal"
              >
                编辑人格
              </button>
            ) : null}
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between px-1">
            <span className="text-[12px] font-semibold text-desk-ink-2">
              本机执行者
            </span>
            {onOpenNav ? (
              <button
                type="button"
                onClick={() => onOpenNav({ view: "automation", tab: "agents" })}
                className="text-[11px] font-medium text-desk-teal hover:underline"
              >
                管理 →
              </button>
            ) : null}
          </div>

          <div className="mt-2 space-y-1.5 text-[12px]">
            <div className="flex items-center justify-between rounded-xl border border-desk-line bg-desk-surface px-3 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <i
                  className="size-2 shrink-0 rounded-full"
                  style={{ background: "var(--k-ok)" }}
                />
                <span className="truncate font-medium text-desk-ink">
                  {capabilities?.self.name ?? "Kotana 本机动作"}
                </span>
              </div>
              <span
                className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium"
                style={{ background: "var(--k-ok-soft)", color: "var(--k-ok)" }}
              >
                内置就绪
              </span>
            </div>

            {capabilities === null ? (
              <p className="rounded-xl border border-desk-line bg-desk-surface px-3 py-2.5 text-[11.5px] text-desk-muted">
                正在检测本机执行者与可调用器物…
              </p>
            ) : (
              capabilities.executors.map((executor) => (
                <ExecutorRow
                  key={executor.id}
                  executor={executor}
                  onClick={
                    onOpenNav
                      ? () =>
                          onOpenNav(
                            { view: "automation", tab: "agents" },
                            executor.id,
                          )
                      : undefined
                  }
                />
              ))
            )}
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between px-1">
            <span className="text-[12px] font-semibold text-desk-ink-2">
              生效记忆与背景
            </span>
            {onOpenNav ? (
              <button
                type="button"
                onClick={() => onOpenNav({ view: "memory", tab: "memories" })}
                className="text-[11px] font-medium text-desk-teal hover:underline"
              >
                全部 {memories.filter((m) => m.status === "active").length} 条 →
              </button>
            ) : null}
          </div>

          <div className="mt-2 space-y-1.5 text-[12px]">
            {analysis && analysis.activeMs > 0 ? (
              <div className="rounded-xl border border-desk-line bg-desk-surface p-2.5 leading-relaxed text-desk-ink-2">
                <span className="font-semibold text-desk-teal">今日节律 · </span>
                活跃 {formatDuration(analysis.activeMs)}
                {topApp ? `，主力 ${topApp.name}（${formatDuration(topApp.ms)}）` : ""}
              </div>
            ) : null}

            {activeMemories.length === 0 ? (
              <p className="rounded-xl border border-desk-line bg-desk-surface px-3 py-2.5 text-[11.5px] text-desk-muted">
                还没有生效的长期记忆；聊天或派活产生的偏好与结论会自动沉淀在这里。
              </p>
            ) : (
              activeMemories.map((memory) => (
                <div
                  key={memory.id}
                  className="rounded-xl border border-desk-line bg-desk-surface p-2.5 leading-relaxed text-desk-ink-2"
                >
                  <span className="font-semibold text-desk-teal">
                    {MEMORY_TYPE_LABELS[memory.type]} ·{" "}
                  </span>
                  <span className="line-clamp-2">{memory.content}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <p className="mt-4 border-t border-desk-line pt-3 text-center text-[11px] leading-relaxed text-desk-muted">
        高危动作（删除 / 支付 / 代替你向他人发消息）由领域规则直接阻断
      </p>
    </aside>
  );
}

function ExecutorRow({
  executor,
  onClick,
}: {
  executor: CapabilityExecutorView;
  onClick?: () => void;
}) {
  const meta = EXECUTOR_STATUS_META[executor.status];
  const capLabel = executor.capabilities[0]?.label ?? executor.statusLabel;

  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center justify-between gap-2 rounded-xl border border-desk-line bg-desk-surface px-3 py-2 text-left transition hover:border-desk-teal/40"
    >
      <div className="flex min-w-0 items-center gap-2">
        <i
          className="size-2 shrink-0 rounded-full"
          style={{ background: meta.dotColor }}
        />
        <span className="truncate font-medium text-desk-ink">
          {executor.name}
        </span>
      </div>
      <span
        className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium"
        style={{ background: meta.badgeBg, color: meta.badgeFg }}
      >
        {executor.status === "available" ? capLabel : executor.statusLabel}
      </span>
    </button>
  );
}

/* ---------- 新会话欢迎页 ---------- */

function WelcomePanel({
  personaName,
  prefs,
  onOpenAvatarModal,
  hasSession,
  scenarios,
  providerReady,
  loading,
  onUse,
  onRun,
  onOpenView,
}: {
  personaName: string;
  prefs: Pick<UiPreferencesSnapshot, "activeAvatarId" | "savedAvatars">;
  onOpenAvatarModal: () => void;
  hasSession: boolean;
  scenarios: readonly CapabilityScenarioView[];
  providerReady: boolean;
  loading: boolean;
  onUse: (text: string) => void;
  onRun: (scenario: CapabilityScenarioView) => void | Promise<void>;
  onOpenView?: (view: ErrorView, agentId?: string) => void;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center py-12 text-center">
      <ButlerAvatar
        prefs={prefs}
        hd
        alt={personaName}
        className="kn-bob size-24 rounded-3xl ring-4 ring-desk-teal-soft shadow-[var(--k-shadow-dock)]"
        onClick={onOpenAvatarModal}
        editableHint
      />
      <h2 className="mt-4 text-[18px] font-bold tracking-tight text-desk-ink">
        {hasSession
          ? `你好，这里是 ${personaName}`
          : "还没有活动会话，发第一条消息即可开启"}
      </h2>
      <p className="mt-1.5 max-w-[440px] text-[12.5px] leading-6 text-desk-muted">
        这里与你的 QQ 私聊、终端 CLI 共用同一份长期对话与记忆。日常可以直接交流、查看生活与成长轨迹，需要推进具体任务时也可交给本机轻动作或执行者。
      </p>

      {!providerReady ? (
        <div className="mt-5 rounded-2xl border border-desk-amber/30 bg-desk-amber-soft px-4 py-3 text-[12.5px] text-desk-amber">
          模型服务还没配置 API Key，现在发消息会失败。
          <button
            type="button"
            onClick={() => onOpenView?.("settings")}
            className="ml-2 font-semibold underline"
          >
            去设置中心配置 →
          </button>
        </div>
      ) : !UI_FEATURE_FLAGS.showChatWelcomeScenarios ? (
        <div className="mt-5 flex max-w-[540px] flex-wrap items-center justify-center gap-2">
          {(scenarios.length > 0
            ? scenarios.slice(0, 3).map((item) => ({
                key: item.id,
                label: item.title,
                prompt: item.prompt,
              }))
            : [
                {
                  key: "intro",
                  label: "介绍一下你自己",
                  prompt: "介绍一下你能帮我做什么",
                },
                {
                  key: "calc",
                  label: "打开计算器",
                  prompt: "帮我打开计算器",
                },
              ]
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => onUse(item.prompt)}
              className="rounded-full border border-desk-line bg-desk-surface px-3.5 py-1.5 text-[12px] text-desk-ink-2 transition hover:border-desk-teal/40 hover:bg-desk-teal-soft hover:text-desk-teal"
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : scenarios.length === 0 ? (
        <p className="mt-4 text-[12px] text-desk-muted">
          {loading
            ? "正在检测本机可用能力与执行者…"
            : "可以直接在下方输入框发一句话开始聊天。"}
        </p>
      ) : (
        <div className="mt-6 grid w-full max-w-[680px] grid-cols-1 gap-3 text-left sm:grid-cols-2">
          {scenarios.slice(0, 4).map((scenario) => (
            <div
              key={scenario.id}
              className="flex flex-col justify-between rounded-2xl border border-desk-line bg-desk-surface p-4 shadow-[var(--k-shadow-sm)] transition hover:border-desk-teal/40"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded-lg bg-desk-teal-soft px-2 py-0.5 text-[11px] font-semibold text-desk-teal">
                    {scenario.capabilityLabel} · {executorLabel(scenario)}
                  </span>
                  <span className="font-mono text-[11px] text-desk-muted">
                    {scenario.etaLabel}
                  </span>
                </div>
                <p className="mt-2 text-[13.5px] font-semibold text-desk-ink">
                  {scenario.title}
                </p>
                <p className="mt-1 line-clamp-2 text-[12px] leading-5 text-desk-muted">
                  “{scenario.prompt}”
                </p>
              </div>

              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void onRun(scenario)}
                  className="rounded-xl bg-desk-teal px-3 py-1.5 text-[11.5px] font-semibold text-white transition hover:opacity-90"
                >
                  直接执行
                </button>
                <button
                  type="button"
                  onClick={() => onUse(scenario.prompt)}
                  className="rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-1.5 text-[11.5px] font-medium text-desk-ink-2 transition hover:text-desk-ink"
                >
                  填入输入框
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function CompactExamples({
  scenarios,
  onUse,
}: {
  scenarios: readonly CapabilityScenarioView[];
  onUse: (text: string) => void;
}) {
  if (scenarios.length === 0) return null;

  return (
    <div className="mb-2 flex flex-wrap items-center gap-1.5 border-b border-desk-line pb-2">
      <span className="mr-0.5 text-[11.5px] font-medium text-desk-muted">
        能力直达：
      </span>
      {scenarios.slice(0, 4).map((scenario) => (
        <button
          key={scenario.id}
          type="button"
          title={`${scenario.prompt}（${executorLabel(scenario)} · ${scenario.etaLabel}）`}
          onClick={() => onUse(scenario.prompt)}
          className="rounded-lg bg-desk-surface-2 px-2.5 py-1 text-[11.5px] text-desk-ink-2 transition hover:bg-desk-teal-soft hover:text-desk-teal"
        >
          {scenario.title}
        </button>
      ))}
    </div>
  );
}

/* ---------- 会话辅助函数 ---------- */

function pickSession(
  sessions: readonly Session[],
  activeSessionId: string | null,
): Session | null {
  if (activeSessionId) {
    const active = sessions.find((item) => item.id === activeSessionId);
    if (active) return active;
  }

  const companion = sessions.find(
    (item) => item.kind === "companion" || item.id === "kotana-companion",
  );
  if (companion) return companion;

  return (
    [...sessions].sort((left, right) =>
      right.updatedAt.localeCompare(left.updatedAt),
    )[0] ?? null
  );
}

function sessionOptionLabel(session: Session): string {
  const title = session.title?.trim() || session.id;
  const kind = session.kind === "companion" ? "长期聊天" : "普通";
  return `${title} · ${kind} · ${session.messages.length} 条`;
}

function describeSession(session: Session | null): string {
  if (!session) return "尚未建立会话";
  return `${session.status === "active" ? "使用中" : "已关闭"} · ${formatTime(session.updatedAt)}`;
}

function conversationMessages(session: Session | null): readonly Message[] {
  if (!session) return [];
  return session.messages
    .filter((message) => message.role === "user" || message.role === "assistant")
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

function isReflected(result: SendMessageResult): boolean {
  const messages = conversationMessages(
    pickSession(result.sessions, result.activeSessionId),
  );
  const last = messages[messages.length - 1];
  if (!last || last.role !== "assistant") return false;
  const content = last.content.trim();
  return content !== "" && result.reply.includes(content);
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "消息没发出去，稍后再试。";
}

function executorLabel(scenario: CapabilityScenarioView): string {
  return scenario.executorId === "kotana"
    ? "Kotana 自己做"
    : scenario.executorName;
}

/* ---------- 轻量 Markdown 渲染 ---------- */

interface ParagraphBlock {
  readonly kind: "paragraph";
  readonly text: string;
}

interface ListBlock {
  readonly kind: "list";
  readonly ordered: boolean;
  readonly items: readonly string[];
}

interface CodeBlockData {
  readonly kind: "code";
  readonly code: string;
  readonly lang: string | null;
}

type Block = ParagraphBlock | ListBlock | CodeBlockData;

function parseBlocks(source: string): readonly Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;

  const flushParagraph = () => {
    if (paragraph.length > 0) {
      blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list) {
      blocks.push({ kind: "list", ordered: list.ordered, items: list.items });
      list = null;
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const fence = line.match(/^```(.*)$/u);

    if (fence) {
      flushParagraph();
      flushList();
      const lang = fence[1]?.trim() || null;
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !/^```\s*$/u.test(lines[index]!)) {
        code.push(lines[index]!);
        index += 1;
      }
      blocks.push({ kind: "code", code: code.join("\n"), lang });
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }

    const bullet = line.match(/^\s*[-*]\s+(.*)$/u);
    const numbered = line.match(/^\s*\d+\.\s+(.*)$/u);

    if (bullet || numbered) {
      const ordered = numbered !== null;
      const content = (bullet ?? numbered)?.[1]?.trim() ?? "";
      if (!list || list.ordered !== ordered) {
        flushParagraph();
        flushList();
        list = { ordered, items: [] };
      }
      list.items.push(content);
      continue;
    }

    flushList();
    paragraph.push(line);
  }

  flushParagraph();
  flushList();
  return blocks;
}

function renderInline(text: string): readonly ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/gu;
  let last = 0;
  let key = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];

    if (token.startsWith("**")) {
      nodes.push(
        <strong key={key} className="font-semibold">
          {token.slice(2, -2)}
        </strong>,
      );
    } else {
      nodes.push(
        <code
          key={key}
          className="rounded-md border border-desk-line bg-desk-surface-2 px-1.5 py-0.5 font-mono text-[12.5px] text-desk-teal"
        >
          {token.slice(1, -1)}
        </code>,
      );
    }

    key += 1;
    last = match.index + token.length;
  }

  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function Markdown({ source }: { source: string }) {
  const blocks = useMemo(() => parseBlocks(source), [source]);

  return (
    <div className="space-y-2.5 leading-7">
      {blocks.map((block, index) => {
        if (block.kind === "code") {
          return <CodeSnippet key={index} code={block.code} lang={block.lang} />;
        }

        if (block.kind === "list") {
          const ListTag = block.ordered ? "ol" : "ul";
          return (
            <ListTag
              key={index}
              className={
                block.ordered
                  ? "list-decimal space-y-1 pl-5"
                  : "list-disc space-y-1 pl-5"
              }
            >
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>{renderInline(item)}</li>
              ))}
            </ListTag>
          );
        }

        return (
          <p key={index} className="whitespace-pre-wrap">
            {renderInline(block.text)}
          </p>
        );
      })}
    </div>
  );
}

function CodeSnippet({ code, lang }: { code: string; lang: string | null }) {
  const [copied, setCopied] = useState(false);

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_500);
    } catch {
      // 剪贴板不可用时保持按钮原状。
    }
  }

  return (
    <div
      className="my-2 overflow-hidden rounded-xl font-mono text-[12.5px]"
      style={{
        background: "var(--k-code-bg)",
        color: "var(--k-code-ink)",
      }}
    >
      <div
        className="flex items-center justify-between gap-2 px-3.5 py-1.5 text-[11px] opacity-80"
        style={{ borderBottom: "1px solid rgba(255, 255, 255, 0.09)" }}
      >
        <span>{lang ?? "code"}</span>
        <button
          type="button"
          onClick={() => void copy()}
          className="flex items-center gap-1 rounded px-2 py-0.5 transition hover:bg-white/10"
        >
          {copied ? (
            <Check className="size-3" aria-hidden="true" />
          ) : (
            <Copy className="size-3" aria-hidden="true" />
          )}
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre className="overflow-x-auto px-3.5 py-2.5 leading-6">
        <code>{code}</code>
      </pre>
    </div>
  );
}
