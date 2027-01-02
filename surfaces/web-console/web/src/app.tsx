import { useEffect, useMemo, useRef, useState } from "react";
import { AgentsView } from "@/components/agents-view";
import { ApprovalInbox } from "@/components/approval-inbox";
import { AvatarManagerModal, ButlerAvatar } from "@/components/butler-avatar";
import { ChatView } from "@/components/chat-view";
import { CollectorView } from "@/components/collector-view";
import { DataView } from "@/components/data-view";
import { SectionTabs } from "@/components/desk-ui";
import { DoctorFailureView, DoctorView } from "@/components/doctor-panel";
import { LifeDailyView } from "@/components/life-daily-view";
import { LogsView } from "@/components/logs-view";
import { MemoryView } from "@/components/memory-view";
import { ObserverView } from "@/components/observer-view";
import { OnboardingView } from "@/components/onboarding-view";
import { OrdersView } from "@/components/orders-view";
import { OverviewView } from "@/components/overview-view";
import { Rail, type RailCounts } from "@/components/rail";
import { SettingsView } from "@/components/settings-view";
import { SoftwareView } from "@/components/software-view";
import { UsageView } from "@/components/usage-view";
import { WatchView } from "@/components/watch-view";
import { runErrorAction } from "@/lib/actions";
import { createLauncherTransport } from "@/lib/launcher-transport";
import {
  buildOrders,
  mergeDispatchOrder,
  summarizeDay,
} from "@/lib/orders";
import { useKotanaSnapshot } from "@/lib/store";
import { useStore } from "@/lib/store-context";
import type { ErrorAction, Persona } from "@/lib/types";
import {
  getUiPreferencesStore,
  useUiPreferences,
  type ConsoleLayer,
} from "@/lib/ui-preferences";
import {
  SUB_TABS,
  defaultTab,
  defaultViewForLayer,
  isViewEnabled,
  sanitizeNavTarget,
  targetForErrorView,
  visibleSystemTabs,
  type AutomationTab,
  type LifeDailyTab,
  type MemoryTab,
  type NavTarget,
  type ObserverTab,
  type RuntimeTab,
  type SystemTab,
  type ViewName,
  type ViewTab,
} from "@/lib/views";

/** 主界面外壳：一体式管家侧栏 + 悬浮圆角主画布（默认聚焦 chat 主界面）。 */
export function App({
  standalonePreview = false,
  onExitStandalone,
}: {
  /** 是否处于浏览器离线界面检视模式；开启时显示显式标识条，避免与真实连接混淆。 */
  standalonePreview?: boolean;
  onExitStandalone?: () => void;
} = {}) {
  const store = useStore();
  const snapshot = useKotanaSnapshot(store);
  const prefsStore = useMemo(() => getUiPreferencesStore(), []);
  const prefs = useUiPreferences(prefsStore);
  const launcher = useMemo(() => createLauncherTransport(), []);
  const [view, setView] = useState<ViewName>(() =>
    defaultViewForLayer(prefs.layer),
  );
  const [tab, setTab] = useState<ViewTab | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [agentFocusId, setAgentFocusId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [controlBusy, setControlBusy] = useState(false);
  const [switchingSession, setSwitchingSession] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [doctorDismissed, setDoctorDismissed] = useState(false);
  const [avatarModalOpen, setAvatarModalOpen] = useState(false);
  const [persona, setPersona] = useState<Persona | null>(null);
  const onboardingChecked = useRef(false);

  // 同步当前主题到根节点，使弹窗、滚动条与所有子视图共享同一套主题色阶。
  useEffect(() => {
    document.documentElement.dataset.theme = prefs.theme;
  }, [prefs.theme]);

  /** 统一跳转：按指定或当前视角层收敛目标，避免落到已关闭入口。 */
  function navigate(target: NavTarget, targetLayer: ConsoleLayer = prefs.layer): void {
    if (targetLayer !== prefs.layer) {
      prefsStore.setLayer(targetLayer);
    }
    const safe = sanitizeNavTarget(target, targetLayer);
    setView(safe.view);
    setTab(safe.tab ?? defaultTab(safe.view, targetLayer) ?? null);
  }

  /** 切换日常交流层 / 开发者观测层。 */
  function changeLayer(next: ConsoleLayer): void {
    if (next === prefs.layer) return;
    prefsStore.setLayer(next);
    const nextView = isViewEnabled(view, next) && view !== "system" && view !== "chat" && view !== "orders" && view !== "memory"
      ? view
      : defaultViewForLayer(next);
    setView(nextView);
    setTab(defaultTab(nextView, next) ?? null);
  }

  /** 侧栏切换一级页，页签回到默认值。 */
  function changeView(next: ViewName): void {
    navigate({ view: next });
  }

  useEffect(() => {
    void store.init();
  }, [store]);

  // 订阅主程序主动推送事件（替代多路 1s/3s 轮询），并在窗口回到前台或极端长时间静默时兜底校对。
  useEffect(() => {
    const detach = store.startEventSubscription();
    let lastReconcileAt = 0;

    const reconcileIfDue = (minGapMs: number, requireIdlePush = false): void => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastReconcileAt < minGapMs) return;
      if (requireIdlePush && now - store.getLastPushEventAtMs() < 30_000) return;
      lastReconcileAt = now;
      void store.reconcileLiveState();
    };

    const handleFocus = (): void => reconcileIfDue(5_000);
    const handleVisibility = (): void => {
      if (document.visibilityState === "visible") {
        reconcileIfDue(5_000);
      }
    };

    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);

    // 极端情况下若长期未收到推送帧，每 60 秒做一次轻量一致性保底。
    const fallbackTimer = window.setInterval(() => {
      reconcileIfDue(30_000, true);
    }, 60_000);

    return () => {
      detach();
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.clearInterval(fallbackTimer);
    };
  }, [store]);

  // 读取当前持久化人格（名称与简介展示在侧栏与 chat 管家侧栏中）。
  useEffect(() => {
    if (!snapshot.ready) return;
    let active = true;
    store
      .getPersona()
      .then((loaded) => {
        if (active) setPersona(loaded);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [snapshot.ready, store]);

  // 主动问候与会话消息变更由 `sessions.changed` 推送事件驱动；此处不再常驻轮询。

  // 首启判断：未配置模型服务或引导已开始但没走完时进入首次使用引导。
  useEffect(() => {
    if (!snapshot.ready || onboardingChecked.current) return;
    onboardingChecked.current = true;

    let active = true;

    Promise.all([launcher.status(), store.refreshOnboarding()])
      .then(([status, onboarding]) => {
        if (!active || !onboarding) return;

        const providerConfigured =
          status.configured || Boolean(snapshot.provider?.hasApiKey);

        if (onboarding.completed) return;

        if (onboarding.dismissed) {
          if (!providerConfigured) {
            navigate({ view: "system", tab: "settings" });
          }
          return;
        }

        if (!onboarding.started && providerConfigured) return;

        setShowOnboarding(true);
        void store.startOnboarding();
      })
      .catch(() => {
        // 启动器未运行时保持普通视图，设置页会给出可读错误。
      });

    return () => {
      active = false;
    };
  }, [snapshot.ready, snapshot.provider, launcher, store]);

  const orders = useMemo(
    () => buildOrders(snapshot.tasks, snapshot.steward, snapshot.dispatches),
    [snapshot.tasks, snapshot.steward, snapshot.dispatches],
  );
  const stats = useMemo(() => summarizeDay(orders), [orders]);
  // 以下两个 useMemo 必须放在任何 early return 之前，保持每次渲染 Hook 数量与顺序恒定。
  const lifeDailyActions = useMemo(
    () => ({
      getIndividual: () => store.getIndividual(),
      getLife: () => store.getLife(),
      listActivities: (options?: { readonly limit?: number }) =>
        store.listLifeActivities(options),
      listGoals: () => store.listLifeGoals(),
      listHomeSpace: (subdir?: Parameters<typeof store.listHomeSpace>[0]) =>
        store.listHomeSpace(subdir),
      readHomeFile: (relativePath: string, maxChars?: number) =>
        store.readHomeFile(relativePath, maxChars),
      listBookshelf: () => store.listBookshelf(),
      importBook: (input: Parameters<typeof store.importBook>[0]) =>
        store.importBook(input),
      updateBookState: (input: Parameters<typeof store.updateBookState>[0]) =>
        store.updateBookState(input),
      readBookNow: (relativePath?: string) => store.readBookNow(relativePath),
      exploreTopicNow: (input?: Parameters<typeof store.exploreTopicNow>[0]) =>
        store.exploreTopicNow(input),
      listSourceRecommendations: (
        status?: Parameters<typeof store.listSourceRecommendations>[0],
      ) => store.listSourceRecommendations(status),
      decideSourceRecommendation: (
        input: Parameters<typeof store.decideSourceRecommendation>[0],
      ) => store.decideSourceRecommendation(input),
      listWorks: () => store.listGrowthWorks(),
      listInterests: () => store.listGrowthInterests(),
    }),
    [store],
  );

  const observerActions = useMemo(
    () => ({
      getLife: () => store.getLife(),
      updateLifeSettings: (patch: Parameters<typeof store.updateLifeSettings>[0]) =>
        store.updateLifeSettings(patch),
      tickLife: (allowActivity?: boolean) => store.tickLife(allowActivity),
      exploreTopicNow: (input?: Parameters<typeof store.exploreTopicNow>[0]) =>
        store.exploreTopicNow(input),
      listSourceRecommendations: (
        status?: Parameters<typeof store.listSourceRecommendations>[0],
      ) => store.listSourceRecommendations(status),
      decideSourceRecommendation: (
        input: Parameters<typeof store.decideSourceRecommendation>[0],
      ) => store.decideSourceRecommendation(input),
      readHomeFile: (relativePath: string, maxChars?: number) =>
        store.readHomeFile(relativePath, maxChars),
      getIndividual: () => store.getIndividual(),
      listIndividualAudits: (options?: { readonly limit?: number }) =>
        store.listIndividualAudits(options),
      setIndividualName: async (name: string | null, reason?: string) => {
        const next = await store.setIndividualName(name, reason);
        const loaded = await store.getPersona().catch(() => null);
        if (loaded) setPersona(loaded);
        return next;
      },
      updateIndividualStyle: (
        input: Parameters<typeof store.updateIndividualStyle>[0],
      ) => store.updateIndividualStyle(input),
      applyIndividualTemplate: async (
        template: Parameters<typeof store.applyIndividualTemplate>[0],
      ) => {
        const next = await store.applyIndividualTemplate(template);
        const loaded = await store.getPersona().catch(() => null);
        if (loaded) setPersona(loaded);
        return next;
      },
      rollbackPersonality: (targetChangeId: string, reason?: string) =>
        store.rollbackPersonality(targetChangeId, reason),
      listMemoryConflicts: () => store.listMemoryConflicts(),
      refreshMemories: () => store.refreshMemories(),
      demoteMemory: (
        id: string,
        options?: { readonly weightMultiplier?: number; readonly reason?: string },
      ) => store.demoteMemory(id, options),
      summarizeArchiveMemories: (
        memoryIds: readonly string[],
        options?: { readonly summaryContent?: string; readonly reason?: string },
      ) => store.summarizeArchiveMemories(memoryIds, options),
      resolveMemoryConflict: (
        winnerId: string,
        loserIds: readonly string[],
        reason?: string,
      ) => store.resolveMemoryConflict(winnerId, loserIds, reason),
      setMemoryPrivacy: (
        id: string,
        privacy: Parameters<typeof store.setMemoryPrivacy>[1],
      ) => store.setMemoryPrivacy(id, privacy),
      deleteMemoryConfirmed: (id: string) => store.deleteMemoryConfirmed(id),
      getGrowthSummary: () => store.getGrowthSummary(),
      listGrowthInterests: () => store.listGrowthInterests(),
      listGrowthGoals: () => store.listGrowthGoals(),
      listGrowthWorks: () => store.listGrowthWorks(),
      listGrowthSkills: () => store.listGrowthSkills(),
      listGrowthReflections: (
        options?: Parameters<typeof store.listGrowthReflections>[0],
      ) => store.listGrowthReflections(options),
      listGrowthAudits: (options?: { readonly limit?: number }) =>
        store.listGrowthAudits(options),
      syncGrowth: () => store.syncGrowth(),
      runGrowthReflection: (
        period: Parameters<typeof store.runGrowthReflection>[0],
        options?: Parameters<typeof store.runGrowthReflection>[1],
      ) => store.runGrowthReflection(period, options),
      createGrowthGoal: (
        input: Parameters<typeof store.createGrowthGoal>[0],
      ) => store.createGrowthGoal(input),
      advanceGrowthWork: (
        input: Parameters<typeof store.advanceGrowthWork>[0],
      ) => store.advanceGrowthWork(input),
      listRelations: () => store.listRelations(),
      getRelationDetail: (personId: string, interactionLimit?: number) =>
        store.getRelationDetail(personId, interactionLimit),
      getRelationsSettings: () => store.getRelationsSettings(),
      updateRelationsSettings: (
        patch: Parameters<typeof store.updateRelationsSettings>[0],
      ) => store.updateRelationsSettings(patch),
      listRelationsAudits: (options?: {
        readonly personId?: string;
        readonly limit?: number;
      }) => store.listRelationsAudits(options),
      createRelationPerson: (
        input: Parameters<typeof store.createRelationPerson>[0],
      ) => store.createRelationPerson(input),
      updateRelationPerson: (
        input: Parameters<typeof store.updateRelationPerson>[0],
      ) => store.updateRelationPerson(input),
      setRelationConsent: (
        personId: string,
        consent: Parameters<typeof store.setRelationConsent>[1],
        note?: string,
      ) => store.setRelationConsent(personId, consent, note),
      setRelationStopChat: (
        personId: string,
        active: boolean,
        options?: { readonly durationMs?: number | null; readonly reason?: string },
      ) => store.setRelationStopChat(personId, active, options),
      bindRelationIdentity: (
        personId: string,
        channel: Parameters<typeof store.bindRelationIdentity>[1],
        externalId: string,
      ) => store.bindRelationIdentity(personId, channel, externalId),
      previewRelationOutreach: (personId: string, text: string) =>
        store.previewRelationOutreach(personId, text),
      sendRelationOutreach: (personId: string, text: string) =>
        store.sendRelationOutreach(personId, text),
      getEnvironment: () => store.getEnvironment(),
      refreshEnvironment: () => store.refreshEnvironment(),
      updateEnvironmentSettings: (
        patch: Parameters<typeof store.updateEnvironmentSettings>[0],
      ) => store.updateEnvironmentSettings(patch),
      listEnvironmentAudits: (options?: {
        readonly limit?: number;
        readonly since?: string;
      }) => store.listEnvironmentAudits(options),
      getMultimodal: () => store.getMultimodal(),
      updateMultimodalSettings: (
        patch: Parameters<typeof store.updateMultimodalSettings>[0],
      ) => store.updateMultimodalSettings(patch),
      inspectImage: (input: Parameters<typeof store.inspectImage>[0]) =>
        store.inspectImage(input),
      inspectAudio: (input: Parameters<typeof store.inspectAudio>[0]) =>
        store.inspectAudio(input),
      addBodyRoot: (input: Parameters<typeof store.addBodyRoot>[0]) =>
        store.addBodyRoot(input),
      removeBodyRoot: (rootId: string) => store.removeBodyRoot(rootId),
      executeBodyAction: (
        action: Readonly<Record<string, unknown>>,
        confirm: boolean,
      ) => store.executeBodyAction(action, confirm),
      getWebStatus: () => store.getWebStatus(),
      getWebConfig: () => store.getWebConfig(),
      updateWebConfig: (
        patch: Parameters<typeof store.updateWebConfig>[0],
      ) => store.updateWebConfig(patch),
      getDesktop: () => store.getDesktop(),
      listDesktopWindows: (
        filter?: Parameters<typeof store.listDesktopWindows>[0],
      ) => store.listDesktopWindows(filter),
      listDesktopObservations: (
        options?: Parameters<typeof store.listDesktopObservations>[0],
      ) => store.listDesktopObservations(options),
      listDesktopAudits: (limit?: number) => store.listDesktopAudits(limit),
      updateDesktopSettings: (
        patch: Parameters<typeof store.updateDesktopSettings>[0],
      ) => store.updateDesktopSettings(patch),
      addDesktopBinding: (
        input: Parameters<typeof store.addDesktopBinding>[0],
      ) => store.addDesktopBinding(input),
      updateDesktopBinding: (
        bindingId: string,
        patch: Parameters<typeof store.updateDesktopBinding>[1],
      ) => store.updateDesktopBinding(bindingId, patch),
      removeDesktopBinding: (bindingId: string) =>
        store.removeDesktopBinding(bindingId),
      observeDesktopBinding: (
        bindingId: string,
        options?: Parameters<typeof store.observeDesktopBinding>[1],
      ) => store.observeDesktopBinding(bindingId, options),
      inspectDesktopUia: (
        bindingId: string,
        options?: Parameters<typeof store.inspectDesktopUia>[1],
      ) => store.inspectDesktopUia(bindingId, options),
      getGui: () => store.getGui(),
      updateGuiSettings: (
        patch: Parameters<typeof store.updateGuiSettings>[0],
      ) => store.updateGuiSettings(patch),
      addGuiGrant: (input: Parameters<typeof store.addGuiGrant>[0]) =>
        store.addGuiGrant(input),
      updateGuiGrant: (
        grantId: string,
        patch: Parameters<typeof store.updateGuiGrant>[1],
        confirm?: boolean,
      ) => store.updateGuiGrant(grantId, patch, confirm),
      removeGuiGrant: (grantId: string) => store.removeGuiGrant(grantId),
      preflightGuiGrant: (
        grantId: string,
        options?: Parameters<typeof store.preflightGuiGrant>[1],
      ) => store.preflightGuiGrant(grantId, options),
      executeGuiAction: (
        grantId: string,
        action: Parameters<typeof store.executeGuiAction>[1],
        confirm?: boolean,
      ) => store.executeGuiAction(grantId, action, confirm),
      listGuiReceipts: (
        options?: Parameters<typeof store.listGuiReceipts>[0],
      ) => store.listGuiReceipts(options),
      listGuiAudits: (limit?: number) => store.listGuiAudits(limit),
      getQqWin: () => store.getQqWin(),
      listQqWinWindows: () => store.listQqWinWindows(),
      updateQqWinSettings: (
        patch: Parameters<typeof store.updateQqWinSettings>[0],
      ) => store.updateQqWinSettings(patch),
      setQqWinBinding: (input: Parameters<typeof store.setQqWinBinding>[0]) =>
        store.setQqWinBinding(input),
      updateQqWinBinding: (
        patch: Parameters<typeof store.updateQqWinBinding>[0],
        confirm?: boolean,
      ) => store.updateQqWinBinding(patch, confirm),
      clearQqWinBinding: (confirm: true) => store.clearQqWinBinding(confirm),
      pollQqWin: (forceVision?: boolean) => store.pollQqWin(forceVision),
      sendQqWinMessage: (
        input: Parameters<typeof store.sendQqWinMessage>[0],
      ) => store.sendQqWinMessage(input),
      refreshApprovals: () => store.refreshApprovals(),
    }),
    [store],
  );
  const selectedBase =
    orders.find((order) => order.id === selectedId) ?? orders[0] ?? null;
  const selectedDispatchId = selectedBase?.dispatchId ?? null;
  const selectedDetail =
    selectedDispatchId === null
      ? null
      : snapshot.dispatchDetails[selectedDispatchId] ?? null;
  const selectedDetailError =
    selectedDispatchId === null
      ? null
      : snapshot.dispatchDetailErrors[selectedDispatchId] ?? null;
  const selected =
    selectedBase !== null && selectedDetail !== null
      ? mergeDispatchOrder(selectedBase, selectedDetail)
      : selectedBase;

  useEffect(() => {
    if (orders.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }

    if (selectedId !== null && orders.some((order) => order.id === selectedId)) {
      return;
    }

    if (selectedId !== orders[0]!.id) {
      setSelectedId(orders[0]!.id);
    }
  }, [orders, selectedId]);

  useEffect(() => {
    if (selectedDispatchId === null) return;
    void store.refreshDispatchDetail(selectedDispatchId).catch(() => undefined);
  }, [selectedDispatchId, snapshot.dispatches, store]);

  // 派活状态、审批队列与全局急停均由主程序推送事件驱动；首屏由 init() 拉取，重连与切回前台时兜底校对。

  useEffect(() => {
    if (notice === null) return;

    const timer = window.setTimeout(() => setNotice(null), 2_500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // chat 默认作为首屏，按需扫描本机能力分工与执行者状态。
  useEffect(() => {
    if (!snapshot.ready) return;
    if (!showOnboarding && view !== "chat" && view !== "automation") return;
    if (snapshot.capabilities !== null) return;
    void store.refreshCapabilities();
  }, [snapshot.ready, snapshot.capabilities, showOnboarding, view, store]);

  // 审批收件箱与急停状态已由推送事件实时同步。

  if (!snapshot.ready) {
    return <BootScreen error={snapshot.error} prefs={prefs} />;
  }

  const doctorActions = {
    onRun: () => store.runDoctorSelfCheck(),
    onPreview: (days: number) => store.previewDiagnostics(days),
    onExport: (days: number) => store.exportDiagnostics(days),
  };

  if (snapshot.doctor?.overall === "fail" && !doctorDismissed) {
    return (
      <DoctorFailureView
        doctor={snapshot.doctor}
        actions={doctorActions}
        onEnter={() => setDoctorDismissed(true)}
      />
    );
  }

  function handleErrorAction(action: ErrorAction): void {
    void runErrorAction(action, {
      openView: (target, agentId, orderId) => {
        navigate(targetForErrorView(target));
        if (target === "agents") setAgentFocusId(agentId ?? null);
        if (orderId !== undefined) setSelectedId(orderId);
      },
      retry: async (dispatchId) => {
        const record = await store.retryDispatch(dispatchId);
        if (record !== null) {
          setSelectedId(record.id);
          navigate({ view: "orders" });
          setNotice(`已创建重试工单：${record.id}`);
        } else {
          setNotice("重试没建成新工单，可以再试一次。");
        }
      },
      cancel: async (dispatchId) => {
        const result = await store.cancelDispatch(dispatchId);
        setNotice(
          result.canceled
            ? "取消请求已提交，正在等执行者停下。"
            : result.reason ?? "取消没生效，可以稍后再试。",
        );
      },
      notify: (message) => setNotice(message),
    }).catch((error) => {
      setNotice(
        error instanceof Error
          ? `操作没成功：${error.message}`
          : "操作没成功，稍后再试。",
      );
    });
  }

  async function handleEmergencyStop(): Promise<void> {
    if (controlBusy) return;
    setControlBusy(true);

    try {
      const control = await store.pauseExecution("主界面急停");
      setNotice(
        `已急停：停下 ${control.stopped ?? 0} 个任务，也不再接新活。恢复要手动点。`,
      );
    } catch (error) {
      setNotice(
        error instanceof Error
          ? `急停没成功：${error.message}`
          : "急停没成功，稍后再试。",
      );
    } finally {
      setControlBusy(false);
    }
  }

  async function handleResume(): Promise<void> {
    if (controlBusy) return;
    setControlBusy(true);

    try {
      await store.resumeExecution();
      setNotice("已恢复，可以继续接活。");
    } catch (error) {
      setNotice(
        error instanceof Error
          ? `恢复没成功：${error.message}`
          : "恢复没成功，稍后再试。",
      );
    } finally {
      setControlBusy(false);
    }
  }

  async function handleSelectSession(sessionId: string): Promise<void> {
    if (!sessionId || switchingSession) return;
    setSwitchingSession(true);
    try {
      await store.activateSession(sessionId);
    } catch (error) {
      setNotice(
        error instanceof Error
          ? `切换会话失败：${error.message}`
          : "切换会话失败，稍后再试。",
      );
    } finally {
      setSwitchingSession(false);
    }
  }

  async function openOnboarding(): Promise<void> {
    try {
      await store.resetOnboarding();
    } catch {
      await store.refreshOnboarding();
    }
    setShowOnboarding(true);
    if (snapshot.capabilities === null) void store.refreshCapabilities();
  }

  async function dismissOnboarding(): Promise<void> {
    try {
      await store.dismissOnboarding();
    } catch {
      // 写失败时保持引导可重试，不阻断其它操作。
    }
    setShowOnboarding(false);
    const providerReady =
      snapshot.onboarding?.detected.provider ||
      Boolean(snapshot.provider?.hasApiKey);
    navigate(
      providerReady ? { view: "chat" } : { view: "system", tab: "settings" },
    );
  }

  async function skipOnboardingStep(
    step: "agent",
    status: "pending" | "skipped",
  ): Promise<void> {
    try {
      await store.markOnboardingStep(step, status);
    } catch {
      setNotice("引导进度没保存上，稍后再试。");
    }
  }

  function enterChat(): void {
    setShowOnboarding(false);
    navigate({ view: "chat" });
    if (snapshot.capabilities === null) void store.refreshCapabilities();
  }

  function openAgentsFromOnboarding(agentId?: string): void {
    setShowOnboarding(false);
    navigate({ view: "automation", tab: "agents" });
    setAgentFocusId(agentId ?? null);
  }

  function handleOnboardingErrorAction(action: ErrorAction): void {
    if (action.kind === "open-view") {
      setShowOnboarding(false);
      if (action.view === "agents") setAgentFocusId(action.agentId ?? null);
    }
    handleErrorAction(action);
  }

  if (showOnboarding) {
    return (
      <div
        data-theme={prefs.theme}
        className="flex h-full min-h-0 flex-col bg-background text-foreground"
      >
        <OnboardingView
          onboarding={snapshot.onboarding}
          provider={snapshot.provider}
          capabilities={snapshot.capabilities}
          capabilitiesLoading={snapshot.capabilitiesLoading}
          onRefreshOnboarding={() => store.refreshOnboarding()}
          onDismiss={dismissOnboarding}
          onSkipStep={skipOnboardingStep}
          onOpenAgents={openAgentsFromOnboarding}
          onOpenChat={enterChat}
          onSend={(text) => store.sendMessage(text)}
          onRefreshCapabilities={() => store.refreshCapabilities()}
          onErrorAction={handleOnboardingErrorAction}
        />
      </div>
    );
  }

  const counts: RailCounts = {
    overview: null,
    orders: orders.length,
    chat: null,
    life: null,
    observer: null,
    automation: null,
    memory: snapshot.memories.length,
    runtime: snapshot.collector?.todayTotal ?? null,
    system: null,
  };

  const layer = prefs.layer;
  const isDeveloperLayer = layer === "developer";
  const lifeTab: LifeDailyTab =
    tab === "books" || tab === "explore" || tab === "home" || tab === "works"
      ? tab
      : "overview";
  const observerTab: ObserverTab =
    tab === "individual" ||
    tab === "experience" ||
    tab === "growth" ||
    tab === "relations" ||
    tab === "environment" ||
    tab === "multimodal" ||
    tab === "web" ||
    tab === "desktop" ||
    tab === "gui" ||
    tab === "qqwin"
      ? tab
      : "vitals";
  const automationTab: AutomationTab = tab === "agents" ? "agents" : "watch";
  const memoryTab: MemoryTab = tab === "companion" ? "companion" : "memories";
  const runtimeTab: RuntimeTab =
    tab === "software" || tab === "logs" ? tab : "collector";
  const systemTabs = visibleSystemTabs(layer);
  const systemTab: SystemTab =
    tab === "usage" && isDeveloperLayer
      ? "usage"
      : tab === "data" && isDeveloperLayer
        ? "data"
        : tab === "doctor" && isDeveloperLayer
          ? "doctor"
          : "settings";

  const personaName = persona?.name?.trim() || "Kotana";

  return (
    <div
      data-theme={prefs.theme}
      className="flex h-full min-h-0 flex-col text-foreground lg:flex-row lg:gap-2 lg:p-2.5"
      style={{ background: "var(--k-frame-bg)" }}
    >
      <Rail
        layer={layer}
        onChangeLayer={changeLayer}
        view={view}
        counts={counts}
        approvals={snapshot.approvals.length}
        provider={snapshot.provider}
        personaName={personaName}
        prefs={prefs}
        onOpenAvatarModal={() => setAvatarModalOpen(true)}
        sessions={snapshot.sessions}
        activeSessionId={snapshot.activeSessionId}
        switchingSession={switchingSession}
        onSelectSession={(sessionId) => void handleSelectSession(sessionId)}
        capabilities={snapshot.capabilities}
        refreshing={snapshot.refreshing || snapshot.softwareScanning}
        onRefresh={() => void store.refreshAll()}
        executionControl={snapshot.executionControl}
        onEmergencyStop={() => void handleEmergencyStop()}
        onResume={() => void handleResume()}
        controlBusy={controlBusy}
        onChange={changeView}
      />

      {/* 右侧悬浮圆角主画布 */}
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border border-desk-line bg-background lg:rounded-2xl"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        {standalonePreview ? (
          <div className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-desk-teal/25 bg-desk-teal-soft px-5 py-1.5 text-[11.5px] text-desk-teal">
            <span>
              <strong className="font-semibold">离线界面检视模式</strong> · 当前使用内置模拟数据（未连接 Kotana 主程序），主题与头像记录保存在本机浏览器。
            </span>
            {onExitStandalone ? (
              <button
                type="button"
                onClick={onExitStandalone}
                className="rounded-lg border border-desk-teal/35 bg-desk-surface px-2.5 py-0.5 text-[11px] font-semibold text-desk-teal transition hover:opacity-85"
              >
                退出检视
              </button>
            ) : null}
          </div>
        ) : null}

        {/* 非 chat 页仍保留全局急停条与右上角审批收件箱，避免切走后漏掉审批 */}
        {view !== "chat" && snapshot.executionControl.paused ? (
          <div className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1 border-b border-desk-red/30 bg-desk-red-soft px-5 py-1.5 text-[11.5px] text-desk-red">
            <span className="font-semibold">已急停</span>
            <span>正在跑和排队的活都停了，暂时不接新活。</span>
            {snapshot.executionControl.pausedAt ? (
              <span className="font-mono text-[10.5px] opacity-80">
                {snapshot.executionControl.pausedAt}
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => void handleResume()}
              disabled={controlBusy}
              className="rounded-full border border-desk-red/40 px-2 py-0.5 text-[10.5px] font-semibold transition-opacity hover:opacity-80 disabled:opacity-50"
            >
              恢复
            </button>
          </div>
        ) : null}

        {view !== "chat" ? (
          <ApprovalInbox
            approvals={snapshot.approvals}
            onRespond={(id, approved) => store.respondApproval(id, approved)}
          />
        ) : null}

        {isDeveloperLayer &&
        snapshot.storageHealth?.status === "warn" ? (
          <div className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-desk-amber/35 bg-desk-amber-soft px-5 py-1.5 text-[11.5px] text-desk-amber">
            <span>
              <strong className="font-semibold">容量提醒</strong> ·{" "}
              {snapshot.storageHealth.summary}
            </span>
            <button
              type="button"
              onClick={() => navigate({ view: "system", tab: "data" })}
              className="rounded-lg border border-desk-amber/40 bg-desk-surface px-2.5 py-0.5 text-[11px] font-semibold text-desk-amber transition hover:opacity-85"
            >
              前往清理
            </button>
          </div>
        ) : null}

        {snapshot.error || snapshot.warnings.length > 0 || prefs.storageError ? (
          <div className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1 border-b border-desk-line bg-desk-amber-soft px-5 py-1.5 text-[11.5px] text-desk-amber">
            <span className="font-semibold">状态提示</span>
            {snapshot.error ? (
              <span className="text-desk-red">{snapshot.error}</span>
            ) : null}
            {prefs.storageError ? (
              <button
                type="button"
                onClick={() => setAvatarModalOpen(true)}
                className="underline"
              >
                {prefs.storageError}
              </button>
            ) : null}
            {snapshot.warnings.slice(0, 3).map((warning) => (
              <span key={warning}>{warning}</span>
            ))}
            {snapshot.warnings.length > 3 ? (
              <span>另有 {snapshot.warnings.length - 3} 条</span>
            ) : null}
          </div>
        ) : null}

        <main
          className={
            view === "chat"
              ? "relative min-h-0 min-w-0 flex-1 overflow-hidden"
              : "min-h-0 min-w-0 flex-1 overflow-auto px-5 py-4 max-[760px]:px-3 max-[760px]:py-3"
          }
        >
          {isDeveloperLayer && view === "overview" ? (
            <OverviewView
              orders={orders}
              stats={stats}
              selectedId={selected?.id ?? null}
              onSelect={setSelectedId}
              logs={snapshot.logs}
              insight={snapshot.insight}
              collector={snapshot.collector}
              software={snapshot.software}
              softwareScanning={snapshot.softwareScanning}
              approvals={snapshot.approvals.length}
              providerReady={Boolean(snapshot.provider?.hasApiKey)}
              onScanSoftware={() => void store.scanSoftware()}
              onOpenView={navigate}
            />
          ) : null}

          {view === "orders" ? (
            <OrdersView
              orders={orders}
              stats={stats}
              approvals={snapshot.approvals.length}
              selectedId={selected?.id ?? null}
              onSelect={setSelectedId}
              selectedDetail={selectedDetail}
              selectedDetailError={selectedDetailError}
              detailLoading={
                selectedDispatchId !== null &&
                !(selectedDispatchId in snapshot.dispatchDetails)
              }
              onCancel={async (dispatchId) => {
                const result = await store.cancelDispatch(dispatchId);
                setNotice(
                  result.canceled
                    ? "取消请求已提交，正在等执行者停下。"
                    : result.reason ?? "取消没生效，可以稍后再试。",
                );
              }}
              onRetry={async (dispatchId) => {
                const record = await store.retryDispatch(dispatchId);
                if (record !== null) {
                  setSelectedId(record.id);
                }
                setNotice(
                  record === null
                    ? "重试没建成新工单，可以再试一次。"
                    : `已创建重试工单：${record.id}`,
                );
              }}
              onErrorAction={handleErrorAction}
            />
          ) : null}

          {view === "chat" ? (
            <ChatView
              sessions={snapshot.sessions}
              activeSessionId={snapshot.activeSessionId}
              provider={snapshot.provider}
              providerReady={Boolean(snapshot.provider?.hasApiKey)}
              persona={persona}
              memories={snapshot.memories}
              insight={snapshot.insight}
              dispatches={snapshot.dispatches}
              dispatchDetails={snapshot.dispatchDetails}
              approvals={snapshot.approvals}
              onRespondApproval={(id, approved) =>
                store.respondApproval(id, approved)
              }
              executionControl={snapshot.executionControl}
              onResumeExecution={() => void handleResume()}
              capabilities={snapshot.capabilities}
              capabilitiesLoading={snapshot.capabilitiesLoading}
              streamingReply={snapshot.streamingReply}
              prefs={prefs}
              prefsStore={prefsStore}
              onOpenAvatarModal={() => setAvatarModalOpen(true)}
              onOpenNav={(target, agentId) => {
                navigate(target);
                if (agentId !== undefined) setAgentFocusId(agentId);
              }}
              onOpenView={(target, agentId) => {
                navigate(targetForErrorView(target));
                if (target === "agents") setAgentFocusId(agentId ?? null);
              }}
              onActivate={(sessionId) => store.activateSession(sessionId)}
              onSend={(text) => store.sendMessage(text)}
              onOpenOrder={(id) => {
                setSelectedId(id);
                navigate({ view: "orders" });
              }}
              onErrorAction={handleErrorAction}
              onCancelDispatch={(id) => {
                void store.cancelDispatch(id);
              }}
              onRetryDispatch={async (id) => {
                await store.retryDispatch(id);
              }}
            />
          ) : null}

          {view === "life" ? (
            <section className="flex h-full min-h-0 flex-col">
              <SectionTabs
                label="生活与近况分区"
                items={SUB_TABS.life ?? []}
                value={lifeTab}
                onChange={setTab}
              />
              <LifeDailyView
                tab={lifeTab}
                onChangeTab={(next) => setTab(next)}
                actions={lifeDailyActions}
              />
            </section>
          ) : null}

          {view === "observer" ? (
            <section className="flex h-full min-h-0 flex-col">
              <SectionTabs
                label="生命观测分区"
                items={SUB_TABS.observer ?? []}
                value={observerTab}
                onChange={setTab}
              />
              <ObserverView
                tab={observerTab}
                memories={snapshot.memories}
                executionControl={snapshot.executionControl}
                controlBusy={controlBusy}
                onEmergencyStop={() => void handleEmergencyStop()}
                onResume={() => void handleResume()}
                actions={observerActions}
              />
            </section>
          ) : null}

          {isDeveloperLayer && view === "automation" ? (
            <section className="flex min-h-full flex-col">
              <SectionTabs
                label="自动化分区"
                items={SUB_TABS.automation ?? []}
                value={automationTab}
                onChange={setTab}
              />
              {automationTab === "watch" ? (
                <WatchView store={store} />
              ) : (
                <AgentsView
                  capabilities={snapshot.capabilities}
                  capabilitiesLoading={snapshot.capabilitiesLoading}
                  focusAgentId={agentFocusId}
                  onRefreshCapabilities={() => store.refreshCapabilities()}
                  onOpenSoftware={() =>
                    navigate({ view: "runtime", tab: "software" })
                  }
                  onOpenOnboarding={() => void openOnboarding()}
                />
              )}
            </section>
          ) : null}

          {view === "memory" ? (
            <section className="flex h-full min-h-0 flex-col">
              <SectionTabs
                label="记忆与人格分区"
                items={SUB_TABS.memory ?? []}
                value={memoryTab}
                onChange={setTab}
              />
              <MemoryView
                tab={memoryTab}
                memories={snapshot.memories}
                actions={{
                  search: (query) => store.searchMemories(query),
                  update: (id, input) => store.updateMemory(id, input),
                  archive: (id) => store.archiveMemory(id),
                  remove: (id) => store.deleteMemory(id),
                  exportAll: () => store.exportMemories(),
                }}
                companion={{
                  getPersona: async () => {
                    const loaded = await store.getPersona();
                    setPersona(loaded);
                    return loaded;
                  },
                  updatePersona: async (input) => {
                    const updated = await store.updatePersona(input);
                    setPersona(updated);
                    return updated;
                  },
                  resetPersona: async () => {
                    const reset = await store.resetPersona();
                    setPersona(reset);
                    return reset;
                  },
                  getProactive: () => store.getProactive(),
                  updateProactive: (input) => store.updateProactive(input),
                  triggerProactive: () => store.triggerProactive(),
                }}
                onOpenExperienceObserver={() =>
                  navigate({ view: "observer", tab: "experience" }, "developer")
                }
              />
            </section>
          ) : null}

          {isDeveloperLayer && view === "runtime" ? (
            <section className="flex min-h-full flex-col">
              <SectionTabs
                label="运行分区"
                items={SUB_TABS.runtime ?? []}
                value={runtimeTab}
                onChange={setTab}
              />
              {runtimeTab === "collector" ? (
                <CollectorView
                  insight={snapshot.insight}
                  collector={snapshot.collector}
                />
              ) : runtimeTab === "software" ? (
                <SoftwareView
                  software={snapshot.software}
                  scanning={snapshot.softwareScanning}
                  onScan={() => void store.scanSoftware()}
                />
              ) : (
                <LogsView logs={snapshot.logs} />
              )}
            </section>
          ) : null}

          {view === "system" ? (
            <section className="flex min-h-full flex-col">
              {systemTabs.length > 1 ? (
                <SectionTabs
                  label="系统分区"
                  items={systemTabs}
                  value={systemTab}
                  onChange={setTab}
                />
              ) : null}
              {systemTab === "settings" ? (
                <SettingsView
                  onOpenAgents={
                    isDeveloperLayer
                      ? () => navigate({ view: "automation", tab: "agents" })
                      : undefined
                  }
                  onOpenOnboarding={() => void openOnboarding()}
                  onOpenDoctor={
                    isDeveloperLayer ? () => setTab("doctor") : undefined
                  }
                  getWebConfig={() => store.getWebConfig()}
                  updateWebConfig={(patch) => store.updateWebConfig(patch)}
                />
              ) : systemTab === "usage" && isDeveloperLayer ? (
                <UsageView
                  usage={snapshot.usage}
                  budgetStatus={snapshot.budgetStatus}
                  onRefresh={() => store.refreshUsage()}
                  onExport={(days) => store.exportUsage(days)}
                  getPricing={() => store.getUsagePricing()}
                  updatePricing={(input) => store.updateUsagePricing(input)}
                  getBudgetConfig={() => store.getBudgetConfig()}
                  updateBudgetConfig={(input) => store.updateBudgetConfig(input)}
                  getCognitionRouting={() => store.getCognitionRouting()}
                  updateCognitionRouting={(roles) =>
                    store.updateCognitionRouting(roles)
                  }
                />
              ) : systemTab === "data" && isDeveloperLayer ? (
                <DataView
                  createBackup={(outputPath, passphrase) =>
                    store.createBackup(outputPath, passphrase)
                  }
                  inspectBackup={(archivePath, passphrase) =>
                    store.inspectBackup(archivePath, passphrase)
                  }
                  restoreBackup={(archivePath, strategy, passphrase) =>
                    store.restoreBackup(archivePath, strategy, passphrase)
                  }
                  previewClear={() => store.previewClear()}
                  clearLocalData={(confirmation) =>
                    store.clearLocalData(confirmation)
                  }
                  storageHealth={snapshot.storageHealth}
                  onRefreshStorageHealth={() => store.refreshStorageHealth()}
                  onClearFactLogs={(ids) => store.clearFactLogs(ids)}
                />
              ) : isDeveloperLayer ? (
                <DoctorView doctor={snapshot.doctor} actions={doctorActions} />
              ) : null}
            </section>
          ) : null}
        </main>
      </div>

      {notice ? (
        <div className="pointer-events-none fixed bottom-5 right-5 z-50 rounded-xl border border-desk-line bg-desk-surface px-3.5 py-2 text-[12px] text-desk-ink shadow-lg">
          {notice}
        </div>
      ) : null}

      <AvatarManagerModal
        open={avatarModalOpen}
        prefs={prefs}
        prefsStore={prefsStore}
        onClose={() => setAvatarModalOpen(false)}
      />
    </div>
  );
}

/** 首轮连接 Kotana 主程序时的等待页。 */
function BootScreen({
  error,
  prefs,
}: {
  error: string | null;
  prefs: {
    readonly theme: string;
    readonly activeAvatarId: string;
    readonly savedAvatars: readonly {
      readonly id: string;
      readonly name: string;
      readonly dataUrl: string;
      readonly createdAt: string;
    }[];
  };
}) {
  return (
    <main
      data-theme={prefs.theme}
      className="flex h-full items-center justify-center bg-background px-6 text-foreground"
    >
      <section className="flex max-w-md flex-col items-center gap-3 text-center">
        <ButlerAvatar
          prefs={prefs}
          hd
          className="kn-bob size-20 rounded-3xl shadow-md"
        />
        <h1 className="text-[18px] font-semibold tracking-[-.01em]">
          {error ? "Kotana 主程序连接失败" : "正在连接 Kotana 主程序…"}
        </h1>
        <p
          className={
            error
              ? "text-[12px] leading-6 text-desk-red"
              : "text-[12px] leading-6 text-desk-muted"
          }
        >
          {error ?? "正在读取会话、任务、记忆与能力清单。"}
        </p>
        {error ? (
          <p className="max-w-md text-[11.5px] leading-6 text-desk-muted">
            先确认 Kotana 主程序在运行。刚启动就失败的话，看数据目录下
            <span className="mx-1 font-mono text-[10.5px] text-desk-ink-2">
              logs/kotana.log
            </span>
            里的启动自检报告；数据目录写不进去时，把
            <span className="mx-1 font-mono text-[10.5px] text-desk-ink-2">
              KOTANA_DATA_DIR
            </span>
            指到一个可写目录。改好后重启 Kotana 主程序。
          </p>
        ) : null}
      </section>
    </main>
  );
}
