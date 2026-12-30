import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Check, Loader2, QrCode, RefreshCw } from "lucide-react";
import {
  createLauncherTransport,
  type AgentsStatusView,
  type LauncherStatus,
  type QqBindStatus,
} from "@/lib/launcher-transport";
import {
  EMPTY_FORM,
  SettingsFormCard,
  type SettingsForm,
} from "@/components/settings-view";
import { ActionableErrorCard } from "@/components/actionable-error-card";
import { NoticeBanner } from "@/components/desk-ui";
import { ExecutionProgress, OutcomeDetails } from "@/components/first-success";
import { WhaleAvatar } from "@/components/whale-avatar";
import {
  dispatchDurationMs,
  firstSuccessScenarios,
  scenarioForText,
} from "@/lib/first-success";
import type { SendMessageResult } from "@/lib/store";
import type {
  ActionableError,
  CapabilitiesView,
  CapabilityScenarioView,
  ErrorAction,
  OnboardingStatusView,
  OnboardingStepKey,
  OnboardingStepStatus,
  ProviderConfigView,
} from "@/lib/types";

/** 步骤在界面上的说明。 */
const STEP_META: readonly {
  readonly key: OnboardingStepKey;
  readonly title: string;
  readonly summary: string;
  readonly optional: boolean;
}[] = [
  {
    key: "provider",
    title: "连接模型服务",
    summary: "填写模型服务和 API Key，保存后会自动重启 Kotana 主程序并回到这里。",
    optional: false,
  },
  {
    key: "agent",
    title: "安装执行者",
    summary: "dsh 做代码、豆包做文档；不装也能先聊天。",
    optional: true,
  },
  {
    key: "qq",
    title: "绑定 QQ",
    summary: "扫码后，你可通过 QQ 私聊与 Kotana 对话，也可登记允许交流的联系人；可以稍后再绑。",
    optional: true,
  },
  {
    key: "firstChat",
    title: "试第一句",
    summary: "发一句话，成功就说明整条链路已经通了。",
    optional: false,
  },
];

/**
 * 首次使用引导。
 *
 * 只负责把「连接模型服务 → 安装执行者 → 绑 QQ → 试第一句」串成一条路径：
 * - 每一步状态来自真实检测，不因为点过按钮就显示完成；
 * - 执行者步骤跳转执行者页，复用已有的安装与二次确认；
 * - 可随时跳过或稍后再说，跳过后仍能从设置 / 执行者页重新进入。
 */
export function OnboardingView({
  onboarding,
  provider,
  capabilities,
  capabilitiesLoading,
  onRefreshOnboarding,
  onDismiss,
  onSkipStep,
  onOpenAgents,
  onOpenChat,
  onSend,
  onRefreshCapabilities,
  onErrorAction,
}: {
  onboarding: OnboardingStatusView | null;
  provider: ProviderConfigView | null;
  capabilities: CapabilitiesView | null;
  capabilitiesLoading: boolean;
  onRefreshOnboarding: () => Promise<unknown>;
  onDismiss: () => Promise<void> | void;
  onSkipStep: (
    step: "agent" | "qq",
    status: "pending" | "skipped",
  ) => Promise<unknown>;
  onOpenAgents: (agentId?: string) => void;
  onOpenChat: () => void;
  onSend: (text: string) => Promise<SendMessageResult>;
  onRefreshCapabilities: () => void | Promise<void>;
  onErrorAction?: (action: ErrorAction) => void;
}) {
  const launcher = useMemo(() => createLauncherTransport(), []);
  const [active, setActive] = useState<OnboardingStepKey | null>(null);
  const [status, setStatus] = useState<LauncherStatus | null>(null);
  const [form, setForm] = useState<SettingsForm>(EMPTY_FORM);
  const [formDirty, setFormDirty] = useState(false);
  const formDirtyRef = useRef(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [qq, setQq] = useState<QqBindStatus>({ state: "idle" });
  const [agents, setAgents] = useState<AgentsStatusView | null>(null);
  const [agentsBusy, setAgentsBusy] = useState(false);
  const agentsRequested = useRef(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendStartedAt, setSendStartedAt] = useState<number | null>(null);
  const [reply, setReply] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<SendMessageResult | null>(null);
  const [sendError, setSendError] = useState<ActionableError | null>(null);

  // 首次读取启动器状态与 QQ 绑定状态；表单跟随已保存设置。
  useEffect(() => {
    let activeFlag = true;

    launcher
      .status()
      .then((next) => {
        if (!activeFlag) return;
        applyStatus(next, { forceForm: true });
      })
      .catch((cause) => {
        if (activeFlag) setError(describeError(cause));
      });

    return () => {
      activeFlag = false;
    };
    // launcher 在组件生命周期内稳定，只需在挂载时读取一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 进入执行者步骤时读取真实扫描结果，与执行者页使用同一份数据。
  useEffect(() => {
    const current = active ?? firstPendingKey(onboarding);
    if (current !== "agent" || agentsRequested.current) return;

    agentsRequested.current = true;
    setAgentsBusy(true);
    launcher
      .agentsStatus()
      .then((next) => setAgents(next))
      .catch((cause) => setError(describeError(cause)))
      .finally(() => setAgentsBusy(false));
    // launcher 稳定，只需在步骤变化时判断一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, onboarding]);

  // QQ 扫码轮询：带防重入锁与卸载守卫。
  useEffect(() => {
    if (qq.state !== "waiting" && qq.state !== "qr") return;

    let activeFlag = true;
    let inFlight = false;

    const timer = window.setInterval(() => {
      if (inFlight) return;
      inFlight = true;

      launcher
        .qqStatus()
        .then((next) => {
          if (!activeFlag) return;
          setQq(next);
          if (next.state === "connected") {
            setNotice("QQ 已绑定。");
            void onRefreshOnboarding();
          }
          if (next.state === "failed") setError(next.error);
        })
        .catch(() => {
          // 单次轮询失败不打断，下一次继续。
        })
        .finally(() => {
          inFlight = false;
        });
    }, 1_500);

    return () => {
      activeFlag = false;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qq.state]);

  function applyStatus(
    next: LauncherStatus,
    options: { readonly forceForm?: boolean } = {},
  ): void {
    setStatus(next);
    if (options.forceForm || !formDirtyRef.current) {
      setForm((current) => ({
        provider: next.settings.provider,
        model: next.settings.model,
        baseUrl: next.settings.baseUrl,
        apiKey: options.forceForm ? "" : current.apiKey,
      }));
      if (options.forceForm) {
        formDirtyRef.current = false;
        setFormDirty(false);
      }
    }
  }

  function updateForm(patch: Partial<SettingsForm>): void {
    formDirtyRef.current = true;
    setFormDirty(true);
    setForm((current) => ({ ...current, ...patch }));
  }

  const effective = useMemo(
    () =>
      resolveSteps(onboarding, {
        // 模型服务只看主程序实际是否拿到 Key：保存后必须重启才算真的可用。
        provider: Boolean(provider?.hasApiKey),
        agent:
          agents?.items.some(
            (card) => !card.builtin && card.status === "available",
          ) ?? false,
        qq: Boolean(status?.runtime.qqBound),
      }),
    [onboarding, status, provider, agents],
  );

  const step = active ?? firstPendingKey(onboarding, effective);
  const stepIndex = STEP_META.findIndex((item) => item.key === step);
  const meta = STEP_META[stepIndex] ?? STEP_META[0];
  const providerDone = effective.provider === "done";
  const providerSaved = Boolean(status?.configured);
  const firstChatDone = effective.firstChat === "done";
  const scenarios = useMemo(
    () => firstSuccessScenarios(capabilities, providerDone),
    [capabilities, providerDone],
  );

  async function saveProvider(): Promise<void> {
    setBusy("保存模型服务");
    setError(null);
    setNotice(null);

    try {
      const next = await launcher.saveSettings({
        provider: form.provider,
        model: form.model.trim(),
        baseUrl: form.baseUrl.trim(),
        apiKey: form.apiKey.trim() || undefined,
      });
      applyStatus(next, { forceForm: true });
      setNotice("已保存，启动器正在重启 Kotana 主程序以应用新配置。");
      void onRefreshOnboarding();
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(null);
    }
  }

  async function restartRuntime(): Promise<void> {
    setBusy("重启 Kotana 主程序");
    setError(null);
    setNotice(null);

    try {
      const next = await launcher.restartRuntime();
      applyStatus(next);
      setNotice("Kotana 主程序已重启，模型服务已生效。");
      await onRefreshOnboarding();
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(null);
    }
  }

  async function bindQq(): Promise<void> {
    setBusy("QQ 扫码绑定");
    setError(null);
    setNotice(null);

    try {
      setQq(await launcher.qqBind());
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(null);
    }
  }

  async function refreshAgents(): Promise<void> {
    setAgentsBusy(true);
    setError(null);

    try {
      setAgents(await launcher.agentsStatus());
      await onRefreshOnboarding();
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setAgentsBusy(false);
    }
  }

  async function sendFirstChat(): Promise<void> {
    const text = draft.trim();
    if (!text || sending) return;

    setSending(true);
    setSendStartedAt(Date.now());
    setSendError(null);
    setReply(null);
    setLastResult(null);

    try {
      const result = await onSend(text);
      if (result.error) {
        setSendError(result.error);
      } else {
        setReply(result.reply.trim() || "已收到回复。");
        setLastResult(result);
        setDraft("");
      }
      await onRefreshOnboarding();
    } catch (cause) {
      setSendError({
        code: "EXECUTION_FAILED",
        title: "发送失败",
        message: describeError(cause),
        retryable: true,
        actions: [],
      });
    } finally {
      setSending(false);
      setSendStartedAt(null);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-auto bg-background text-foreground">
      <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-4 px-6 py-6 max-[760px]:px-3">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <WhaleAvatar className="h-11 w-12" />
            <div>
              <h1 className="text-[20px] font-semibold tracking-[-.02em] text-desk-ink">
                先走一遍，第一句就能用
              </h1>
              <p className="mt-0.5 text-[12px] leading-5 text-desk-muted">
                四步走完从「全新安装」到「发出第一句」。中间任何一步都可以跳过，不会锁住功能。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void onDismiss()}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal"
          >
            稍后再说
          </button>
        </header>

        <StepRail
          effective={effective}
          current={step}
          onSelect={(key) => setActive(key)}
        />

        {error ? <NoticeBanner tone="error">{error}</NoticeBanner> : null}
        {notice ? <NoticeBanner tone="success">{notice}</NoticeBanner> : null}

        <section
          className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <header className="flex flex-wrap items-center gap-2 border-b border-desk-line bg-desk-surface-2 px-4 py-3">
            <h2 className="text-[14px] font-semibold text-desk-ink">
              {stepIndex + 1}. {meta.title}
            </h2>
            {meta.optional ? (
              <span className="rounded-full border border-desk-line bg-desk-surface px-2 py-0.5 text-[10.5px] text-desk-muted">
                可选
              </span>
            ) : null}
            <StepStatusBadge
              status={effective[step]}
              saved={step === "provider" && providerSaved && !providerDone}
            />
            <span className="ml-auto text-[11.5px] text-desk-muted">
              {meta.summary}
            </span>
          </header>

          <div className="px-4 py-4">
            {step === "provider" ? (
              <ProviderStep
                form={form}
                dirty={formDirty}
                providerDone={providerDone}
                providerSaved={providerSaved}
                hasApiKey={Boolean(status?.settings.hasApiKey)}
                provider={provider}
                busy={busy !== null}
                onChange={updateForm}
                onSave={() => void saveProvider()}
                onRestart={() => void restartRuntime()}
                onNext={() => setActive("agent")}
              />
            ) : null}

            {step === "agent" ? (
              <AgentStep
                agents={agents}
                loading={agentsBusy}
                done={effective.agent === "done"}
                skipped={onboarding?.steps.agent === "skipped"}
                onRefresh={() => void refreshAgents()}
                onOpenAgents={onOpenAgents}
                onSkip={() =>
                  void onSkipStep(
                    "agent",
                    onboarding?.steps.agent === "skipped" ? "pending" : "skipped",
                  )
                }
                onNext={() => setActive("qq")}
              />
            ) : null}

            {step === "qq" ? (
              <QqStep
                qq={qq}
                bound={effective.qq === "done"}
                skipped={onboarding?.steps.qq === "skipped"}
                busy={busy !== null}
                onBind={() => void bindQq()}
                onSkip={() =>
                  void onSkipStep(
                    "qq",
                    onboarding?.steps.qq === "skipped" ? "pending" : "skipped",
                  )
                }
                onNext={() => setActive("firstChat")}
              />
            ) : null}

            {step === "firstChat" ? (
              <FirstChatStep
                done={firstChatDone}
                providerDone={providerDone}
                draft={draft}
                sending={sending}
                sendStartedAt={sendStartedAt}
                reply={reply}
                result={lastResult}
                error={sendError}
                scenarios={scenarios}
                capabilitiesLoading={capabilitiesLoading}
                onDraftChange={setDraft}
                onSend={() => void sendFirstChat()}
                onUseExample={(text) => setDraft(text)}
                onRefreshCapabilities={() => void onRefreshCapabilities()}
                onOpenAgents={onOpenAgents}
                onOpenChat={onOpenChat}
                onErrorAction={onErrorAction}
              />
            ) : null}
          </div>
        </section>

        <footer className="flex flex-wrap items-center gap-3 pb-2">
          <p className="text-[11.5px] leading-5 text-desk-muted">
            状态来自真实检测；安装执行者会跳到执行者页，用同一套私有安装与二次确认。
          </p>
          <div className="ml-auto flex items-center gap-2">
            {stepIndex > 0 ? (
              <button
                type="button"
                onClick={() =>
                  setActive(STEP_META[stepIndex - 1]?.key ?? "provider")
                }
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal"
              >
                上一步
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void onDismiss()}
              className="rounded-lg px-2 py-1 text-[12px] text-desk-muted transition-colors hover:text-desk-ink"
            >
              关闭引导
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

/** 顶部步骤条。 */
function StepRail({
  effective,
  current,
  onSelect,
}: {
  effective: Record<OnboardingStepKey, OnboardingStepStatus>;
  current: OnboardingStepKey;
  onSelect: (key: OnboardingStepKey) => void;
}) {
  return (
    <ol className="grid gap-2.5 sm:grid-cols-4">
      {STEP_META.map((item, index) => {
        const active = item.key === current;
        const status = effective[item.key];

        return (
          <li key={item.key}>
            <button
              type="button"
              onClick={() => onSelect(item.key)}
              className={
                active
                  ? "flex w-full items-start gap-2.5 rounded-2xl border border-desk-teal/40 bg-desk-teal-soft px-3.5 py-2.5 text-left"
                  : "flex w-full items-start gap-2.5 rounded-2xl border border-desk-line bg-desk-surface px-3.5 py-2.5 text-left transition-colors hover:bg-desk-surface-2"
              }
              style={{ boxShadow: "var(--k-shadow-sm)" }}
            >
              <span
                className={
                  status === "done"
                    ? "mt-0.5 grid size-5 flex-none place-items-center rounded-full bg-desk-teal text-white"
                    : status === "skipped"
                      ? "mt-0.5 grid size-5 flex-none place-items-center rounded-full border border-desk-line-2 text-[10px] text-desk-muted"
                      : active
                        ? "mt-0.5 grid size-5 flex-none place-items-center rounded-full bg-desk-teal/15 text-[10px] font-semibold text-desk-teal"
                        : "mt-0.5 grid size-5 flex-none place-items-center rounded-full bg-desk-surface-3 text-[10px] font-semibold text-desk-muted"
                }
              >
                {status === "done" ? (
                  <Check className="size-3" aria-hidden="true" />
                ) : status === "skipped" ? (
                  "—"
                ) : (
                  index + 1
                )}
              </span>
              <span className="min-w-0">
                <span className="block text-[12.5px] font-semibold text-desk-ink">
                  {item.title}
                </span>
                <span className="mt-0.5 block text-[11px] leading-4 text-desk-muted">
                  {status === "done"
                    ? "已完成"
                    : status === "skipped"
                      ? "已跳过"
                      : active
                        ? "进行中"
                        : "待完成"}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** 步骤状态徽标。 */
function StepStatusBadge({
  status,
  saved,
}: {
  status: OnboardingStepStatus;
  saved: boolean;
}) {
  if (status === "done") {
    return (
      <span className="rounded-full border border-desk-teal/30 bg-desk-teal-soft px-2 py-0.5 text-[10.5px] font-medium text-desk-teal">
        已完成
      </span>
    );
  }

  if (saved) {
    return (
      <span className="rounded-full border border-desk-amber/30 bg-desk-amber-soft px-2 py-0.5 text-[10.5px] font-medium text-desk-amber">
        待重启生效
      </span>
    );
  }

  return status === "skipped" ? (
    <span className="rounded-full border border-desk-line bg-desk-surface px-2 py-0.5 text-[10.5px] text-desk-muted">
      已跳过
    </span>
  ) : null;
}

/** 模型服务步骤：复用设置中心的表单与保存逻辑。 */
function ProviderStep({
  form,
  dirty,
  providerDone,
  providerSaved,
  hasApiKey,
  provider,
  busy,
  onChange,
  onSave,
  onRestart,
  onNext,
}: {
  form: SettingsForm;
  dirty: boolean;
  providerDone: boolean;
  providerSaved: boolean;
  hasApiKey: boolean;
  provider: ProviderConfigView | null;
  busy: boolean;
  onChange: (patch: Partial<SettingsForm>) => void;
  onSave: () => void;
  onRestart: () => void;
  onNext: () => void;
}) {
  if (providerDone) {
    return (
      <div className="flex flex-col gap-3">
        <p className="rounded-xl border border-desk-teal/30 bg-desk-teal-soft px-3.5 py-2.5 text-[12px] leading-5 text-desk-teal">
          当前 Kotana 主程序已可用：
          <b className="ml-1 font-mono">
            {provider?.provider ?? "未配置"} · {provider?.model ?? "未配置模型"}
          </b>
        </p>
        <div>
          <button
            type="button"
            onClick={onNext}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition-opacity hover:opacity-90"
          >
            下一步
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <SettingsFormCard
        form={form}
        hasApiKey={hasApiKey}
        dirty={dirty}
        busy={busy}
        onChange={onChange}
        onSave={onSave}
      />

      {providerSaved ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-desk-amber/30 bg-desk-amber-soft px-3.5 py-2.5 text-[12px] leading-5 text-desk-amber">
          <span>
            设置已写入。Kotana 主程序运行时会自动重启并回到引导；如果没自动返回，点右边手动重启一次。
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={onRestart}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-amber/40 bg-desk-surface px-3 text-[11.5px] font-semibold text-desk-amber transition-colors hover:bg-desk-amber-soft disabled:opacity-50"
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            重启 Kotana 主程序
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** 执行者步骤：只展示真实扫描结果，安装跳转执行者页复用既有流程。 */
function AgentStep({
  agents,
  loading,
  done,
  skipped,
  onRefresh,
  onOpenAgents,
  onSkip,
  onNext,
}: {
  agents: AgentsStatusView | null;
  loading: boolean;
  done: boolean;
  skipped: boolean;
  onRefresh: () => void;
  onOpenAgents: (agentId?: string) => void;
  onSkip: () => void;
  onNext: () => void;
}) {
  const cards = (agents?.items ?? []).filter((card) => !card.builtin);

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[12px] leading-6 text-desk-muted">
        代码开发交给 <b className="text-desk-ink">dsh</b>，文档处理交给
        <b className="text-desk-ink"> 豆包</b>。这一步不是必须的；不装执行者也能先聊天。
      </p>

      {done ? (
        <p className="rounded-xl border border-desk-teal/30 bg-desk-teal-soft px-3.5 py-2.5 text-[12px] leading-5 text-desk-teal">
          已检测到可用执行者，可以继续下一步。
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
        >
          {loading ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="size-3.5" aria-hidden="true" />
          )}
          重新检测
        </button>
        <button
          type="button"
          onClick={() => onOpenAgents()}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition-opacity hover:opacity-90"
        >
          打开执行者页安装
          <ArrowRight className="size-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onSkip}
          className="rounded-lg px-2 py-1 text-[12px] text-desk-muted transition-colors hover:text-desk-ink"
        >
          {skipped ? "恢复此步" : "跳过此步"}
        </button>
      </div>

      {cards.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {cards.map((card) => (
            <li
              key={card.id}
              className="flex flex-wrap items-center gap-2 rounded-xl border border-desk-line bg-desk-surface-2 px-3.5 py-2.5 text-[12px]"
            >
              <b className="font-semibold text-desk-ink">{card.name}</b>
              <span
                className={
                  card.status === "available"
                    ? "rounded-full border border-desk-teal/30 bg-desk-teal-soft px-2 py-0.5 text-[10.5px] font-medium text-desk-teal"
                    : "rounded-full border border-desk-amber/30 bg-desk-amber-soft px-2 py-0.5 text-[10.5px] font-medium text-desk-amber"
                }
              >
                {agentStatusLabel(card.status)}
              </span>
              <span className="text-desk-muted">{card.capabilities.join("、")}</span>
              {card.status !== "available" ? (
                <button
                  type="button"
                  onClick={() => onOpenAgents(card.id)}
                  className="ml-auto border-b border-desk-line-2 pb-px text-[11px] text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal"
                >
                  去安装 / 登录
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      <div>
        <button
          type="button"
          onClick={onNext}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal"
        >
          下一步
          <ArrowRight className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

/** QQ 步骤：复用启动器的扫码绑定能力。 */
function QqStep({
  qq,
  bound,
  skipped,
  busy,
  onBind,
  onSkip,
  onNext,
}: {
  qq: QqBindStatus;
  bound: boolean;
  skipped: boolean;
  busy: boolean;
  onBind: () => void;
  onSkip: () => void;
  onNext: () => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[12px] leading-6 text-desk-muted">
        扫码绑定后，你可以通过 QQ 私聊与 Kotana 对话，也可在人际关系中登记允许交流的联系人。也可以稍后在设置中心绑定。
      </p>

      {bound ? (
        <p className="rounded-xl border border-desk-teal/30 bg-desk-teal-soft px-3.5 py-2.5 text-[12px] leading-5 text-desk-teal">
          QQ 已绑定。
        </p>
      ) : (
        <div className="flex flex-wrap items-start gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onBind}
              className="inline-flex h-8 w-fit items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
            >
              <QrCode className="size-3.5" aria-hidden="true" />
              开始扫码绑定
            </button>
            <p className="text-[11.5px] leading-5 text-desk-muted">
              {qqStateText(qq)}
            </p>
          </div>
          {qq.state === "qr" ? (
            <div className="size-[168px] shrink-0 rounded-xl border border-desk-line bg-white p-2">
              <img
                src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(qq.qrSvg)}`}
                alt="QQ 绑定二维码"
                className="size-full object-contain"
              />
            </div>
          ) : null}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onNext}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal"
        >
          下一步
          <ArrowRight className="size-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onSkip}
          className="rounded-lg px-2 py-1 text-[12px] text-desk-muted transition-colors hover:text-desk-ink"
        >
          {skipped ? "恢复此步" : "跳过此步"}
        </button>
      </div>
    </div>
  );
}

/** 第一句：直接把真实发送结果、产物、耗时与记忆提示展示出来。 */
function FirstChatStep({
  done,
  providerDone,
  draft,
  sending,
  sendStartedAt,
  reply,
  result,
  error,
  scenarios,
  capabilitiesLoading,
  onDraftChange,
  onSend,
  onUseExample,
  onRefreshCapabilities,
  onOpenAgents,
  onOpenChat,
  onErrorAction,
}: {
  done: boolean;
  providerDone: boolean;
  draft: string;
  sending: boolean;
  sendStartedAt: number | null;
  reply: string | null;
  result: SendMessageResult | null;
  error: ActionableError | null;
  scenarios: readonly CapabilityScenarioView[];
  capabilitiesLoading: boolean;
  onDraftChange: (text: string) => void;
  onSend: () => void;
  onUseExample: (text: string) => void;
  onRefreshCapabilities: () => void;
  onOpenAgents: (agentId?: string) => void;
  onOpenChat: () => void;
  onErrorAction?: (action: ErrorAction) => void;
}) {
  const scenario = scenarioForText(draft, scenarios);
  const dispatch = result?.dispatch ?? null;

  if (done) {
    return (
      <div className="flex flex-col gap-3">
        <p className="rounded-xl border border-desk-teal/30 bg-desk-teal-soft px-3.5 py-2.5 text-[12px] leading-5 text-desk-teal">
          已经成功聊过一句，整条链路是通的。
        </p>
        {reply ? (
          <p className="max-h-52 overflow-y-auto whitespace-pre-wrap rounded-xl border border-desk-line bg-desk-surface-2 px-3.5 py-2.5 text-[12.5px] leading-6 text-desk-ink">
            {reply}
          </p>
        ) : null}
        <OutcomeDetails
          artifacts={dispatch?.artifacts}
          durationMs={dispatch === null ? undefined : dispatchDurationMs(dispatch)}
          memories={result?.memoryWritten}
        />
        <div>
          <button
            type="button"
            onClick={onOpenChat}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition-opacity hover:opacity-90"
          >
            进入对话
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[12px] leading-6 text-desk-muted">
        {providerDone
          ? "发一句真实的话，成功就说明模型服务、会话与回复链路都通了。"
          : "模型服务还没生效；保存后 Kotana 主程序会自动重启，回到这里再发第一句即可。"}
      </p>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] tracking-[.04em] text-desk-muted">示例</span>
        {scenarios.length > 0 ? (
          scenarios.slice(0, 4).map((item) => (
            <button
              key={item.id}
              type="button"
              title={`${item.prompt}（${item.executorName} · ${item.etaLabel}）`}
              onClick={() => onUseExample(item.prompt)}
              className="rounded-full border border-desk-line bg-desk-surface-2 px-3 py-1 text-[11.5px] text-desk-ink-2 transition-colors hover:border-desk-teal/50 hover:text-desk-teal"
            >
              {item.title}
            </button>
          ))
        ) : (
          <button
            type="button"
            onClick={onRefreshCapabilities}
            disabled={capabilitiesLoading}
            className="rounded-full border border-desk-line bg-desk-surface-2 px-3 py-1 text-[11.5px] text-desk-ink-2 transition-colors hover:text-desk-ink disabled:opacity-50"
          >
            {capabilitiesLoading ? "正在检测可用场景…" : "检测当前可用场景"}
          </button>
        )}
      </div>

      <div className="flex items-end gap-2">
        <textarea
          value={draft}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              onSend();
            }
          }}
          disabled={sending}
          placeholder="从上面的场景里选一个，或直接输入"
          className="min-h-[68px] min-w-0 flex-1 resize-none rounded-xl border border-desk-line bg-desk-surface-2 px-3.5 py-2.5 text-[13px] leading-6 text-desk-ink outline-none placeholder:text-desk-muted focus:border-desk-teal focus:bg-desk-surface disabled:cursor-progress"
        />
        <button
          type="button"
          onClick={onSend}
          disabled={sending || draft.trim() === ""}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {sending ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <ArrowRight className="size-3.5" aria-hidden="true" />
          )}
          发送
        </button>
      </div>

      {sending && sendStartedAt !== null ? (
        <ExecutionProgress
          text={draft.trim() || "正在处理"}
          scenario={scenario}
          startedAt={sendStartedAt}
        />
      ) : null}

      {reply ? (
        <p className="max-h-52 overflow-y-auto whitespace-pre-wrap rounded-xl border border-desk-teal/30 bg-desk-teal-soft px-3.5 py-2.5 text-[12.5px] leading-6 text-desk-teal">
          {reply}
        </p>
      ) : null}

      {result ? (
        <OutcomeDetails
          artifacts={dispatch?.artifacts}
          durationMs={dispatch === null ? undefined : dispatchDurationMs(dispatch)}
          memories={result.memoryWritten}
        />
      ) : null}

      {error ? (
        <ActionableErrorCard
          error={error}
          onAction={(action) => {
            if (action.kind === "open-view" && action.view === "agents") {
              onOpenAgents(action.agentId);
              return;
            }
            onErrorAction?.(action);
          }}
        />
      ) : null}

      {done ? null : (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onOpenChat}
            className="text-[12px] text-desk-muted transition-colors hover:text-desk-ink"
          >
            直接进入对话
          </button>
        </div>
      )}
    </div>
  );
}

/** 合并真实检测与已保存的跳过状态。 */
function resolveSteps(
  onboarding: OnboardingStatusView | null,
  detected: {
    provider: boolean;
    agent: boolean;
    qq: boolean;
  },
): Record<OnboardingStepKey, OnboardingStepStatus> {
  const base = onboarding?.steps ?? {
    provider: "pending",
    agent: "pending",
    qq: "pending",
    firstChat: "pending",
  };

  return {
    provider: detected.provider ? "done" : base.provider,
    agent: detected.agent ? "done" : base.agent,
    qq: detected.qq ? "done" : base.qq,
    firstChat: onboarding?.detected.firstChat ? "done" : base.firstChat,
  };
}

/** 第一个既未完成也未跳过的步骤；全部结束时停在第一句。 */
function firstPendingKey(
  onboarding: OnboardingStatusView | null,
  effective?: Record<OnboardingStepKey, OnboardingStepStatus>,
): OnboardingStepKey {
  const steps = effective ?? onboarding?.steps;

  if (!steps) return "provider";

  for (const key of ["provider", "agent", "qq", "firstChat"] as const) {
    if (steps[key] !== "done" && steps[key] !== "skipped") {
      return key;
    }
  }

  return "firstChat";
}

/** 执行者状态文案。 */
function agentStatusLabel(
  status: "missing" | "needs_login" | "available" | "error",
): string {
  switch (status) {
    case "missing":
      return "未安装";
    case "needs_login":
      return "已装未登录";
    case "available":
      return "可用";
    case "error":
      return "异常";
  }
}

/** QQ 阶段的可读说明。 */
function qqStateText(qq: QqBindStatus): string {
  switch (qq.state) {
    case "idle":
      return "尚未开始扫码。";
    case "waiting":
      return "等待 QQ 客户端返回二维码…";
    case "qr":
      return "请使用手机 QQ 扫描右侧二维码。";
    case "connected":
      return "扫码成功，QQ 已绑定。";
    case "failed":
      return `绑定失败：${qq.error}`;
  }
}

/** 把异常转成可以展示的一句话。 */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "发生了未知错误。重试一次；如果还不行，打开运行日志看看原因。";
}
