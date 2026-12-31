import { useCallback, useEffect, useState } from "react";
import {
  Eye,
  Monitor,
  Play,
  RefreshCw,
  Save,
  ScanSearch,
  ShieldAlert,
  Sparkles,
  Trash2,
  TreePine,
} from "lucide-react";
import {
  EmptyState,
  NoticeBanner,
  PanelHead,
  StatusChip,
} from "@/components/desk-ui";
import { formatShortDateTime } from "@/lib/format";
import {
  DESKTOP_BINDING_HEALTH_LABELS,
  DESKTOP_NOTIFY_COOLDOWN_MAX_MS,
  DESKTOP_NOTIFY_COOLDOWN_MIN_MS,
  DESKTOP_OBSERVATION_STATUS_LABELS,
  DESKTOP_POLL_INTERVAL_MAX_MS,
  DESKTOP_POLL_INTERVAL_MIN_MS,
  DESKTOP_PRIVACY_LABELS,
  DESKTOP_READING_MODE_LABELS,
  DESKTOP_VISION_MAX_TOKENS_MAX,
  DESKTOP_VISION_MAX_TOKENS_MIN,
  parseNormalizedCropInput,
  validateDesktopSettingsPatch,
} from "@/lib/observer-helpers";
import type {
  BindDesktopWindowInputView,
  DesktopAuditRecordView,
  DesktopBindingHealth,
  DesktopBindingPrivacy,
  DesktopBindingView,
  DesktopListWindowsFilterView,
  DesktopListWindowsResultView,
  DesktopObservationRecordView,
  DesktopObserveInputView,
  DesktopObserverSettingsView,
  DesktopObserverSnapshotView,
  DesktopReadingMode,
  DesktopUiaNodeView,
  DesktopUiaTreeResultView,
  DesktopWindowInfoView,
  UpdateDesktopBindingPatchView,
  UpdateDesktopObserverSettingsInputView,
} from "@/lib/types";

/** 桌面感知页签依赖的控制面操作面（全部经 Tauri 白名单转发）。 */
export interface ObserverDesktopActions {
  readonly getDesktop: () => Promise<DesktopObserverSnapshotView>;
  readonly listDesktopWindows: (
    filter?: DesktopListWindowsFilterView,
  ) => Promise<DesktopListWindowsResultView>;
  readonly listDesktopObservations: (options?: {
    readonly bindingId?: string;
    readonly limit?: number;
  }) => Promise<readonly DesktopObservationRecordView[]>;
  readonly listDesktopAudits: (
    limit?: number,
  ) => Promise<readonly DesktopAuditRecordView[]>;
  readonly updateDesktopSettings: (
    patch: UpdateDesktopObserverSettingsInputView,
  ) => Promise<DesktopObserverSettingsView>;
  readonly addDesktopBinding: (
    input: BindDesktopWindowInputView,
  ) => Promise<DesktopBindingView>;
  readonly updateDesktopBinding: (
    bindingId: string,
    patch: UpdateDesktopBindingPatchView,
  ) => Promise<DesktopBindingView>;
  readonly removeDesktopBinding: (
    bindingId: string,
  ) => Promise<{ readonly removed: boolean }>;
  readonly observeDesktopBinding: (
    bindingId: string,
    options?: DesktopObserveInputView,
  ) => Promise<DesktopObservationRecordView>;
  readonly inspectDesktopUia: (
    bindingId: string,
    options?: {
      readonly maxDepth?: number;
      readonly maxNodes?: number;
      readonly includeOffscreen?: boolean;
    },
  ) => Promise<DesktopUiaTreeResultView>;
}

/**
 * 开发者观测层第 9 页签：只读桌面感知观测与强绑定控制台。
 *
 * 硬边界：
 * - 严禁按进程名/标题盲抓：必须先只读扫描候选窗口再点选三元组 + 二次确认绑定；
 * - 默认关闭云端视觉外发与后台轮询，visionMaxTokens 默认 4096；
 * - 仅只读观测，不提供任何鼠标/键盘/写屏控制。
 */
export function DesktopObserverTab({
  busy,
  setBusy,
  setError,
  setNotice,
  actions,
}: {
  readonly busy: boolean;
  readonly setBusy: (v: boolean) => void;
  readonly setError: (v: string | null) => void;
  readonly setNotice: (v: string | null) => void;
  readonly actions: ObserverDesktopActions;
}) {
  const [snapshot, setSnapshot] = useState<DesktopObserverSnapshotView | null>(
    null,
  );
  const [loading, setLoading] = useState(true);

  // 设置草稿
  const [visionOutboundEnabled, setVisionOutboundEnabled] = useState(false);
  const [ocrPreScreenEnabled, setOcrPreScreenEnabled] = useState(true);
  const [ocrLanguage, setOcrLanguage] = useState("zh-Hans-CN");
  const [ocrScaleFactor, setOcrScaleFactor] = useState("2");
  const [visionMaxTokens, setVisionMaxTokens] = useState("4096");
  const [pollingEnabled, setPollingEnabled] = useState(false);
  const [pollIntervalMs, setPollIntervalMs] = useState("10000");
  const [injectToPrompt, setInjectToPrompt] = useState(true);
  const [notifyOnChange, setNotifyOnChange] = useState(false);
  const [notifyCooldownMs, setNotifyCooldownMs] = useState("300000");

  // 只读候选窗口扫描
  const [scanProcessName, setScanProcessName] = useState("");
  const [scanTitleContains, setScanTitleContains] = useState("");
  const [candidates, setCandidates] = useState<readonly DesktopWindowInfoView[]>(
    [],
  );
  const [scannedOnce, setScannedOnce] = useState(false);

  // 强绑定表单
  const [selectedWindow, setSelectedWindow] =
    useState<DesktopWindowInfoView | null>(null);
  const [bindLabel, setBindLabel] = useState("");
  const [bindCropRaw, setBindCropRaw] = useState("");
  const [bindReadingMode, setBindReadingMode] =
    useState<DesktopReadingMode>("chat_transcript");
  const [bindPrivacy, setBindPrivacy] =
    useState<DesktopBindingPrivacy>("private");
  const [bindRequireOcrChange, setBindRequireOcrChange] = useState(false);
  const [bindConfirmed, setBindConfirmed] = useState(false);

  // 内联 UIA 只读树结果
  const [uiaResult, setUiaResult] = useState<{
    readonly bindingId: string;
    readonly tree: DesktopUiaTreeResultView;
  } | null>(null);

  const applySettings = useCallback((settings: DesktopObserverSettingsView) => {
    setVisionOutboundEnabled(settings.visionOutboundEnabled);
    setOcrPreScreenEnabled(settings.ocrPreScreenEnabled);
    setOcrLanguage(settings.ocrLanguage);
    setOcrScaleFactor(String(settings.ocrScaleFactor));
    setVisionMaxTokens(String(settings.visionMaxTokens));
    setPollingEnabled(settings.pollingEnabled);
    setPollIntervalMs(String(settings.pollIntervalMs));
    setInjectToPrompt(settings.injectToPrompt);
    setNotifyOnChange(settings.notifyOnChange);
    setNotifyCooldownMs(String(settings.notifyCooldownMs));
  }, []);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    try {
      const next = await actions.getDesktop();
      setSnapshot(next);
      applySettings(next.settings);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [actions, applySettings, setError]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  async function saveSettings(): Promise<void> {
    const patch: UpdateDesktopObserverSettingsInputView = {
      visionOutboundEnabled,
      ocrPreScreenEnabled,
      ocrLanguage: ocrLanguage.trim(),
      ocrScaleFactor: Number(ocrScaleFactor),
      visionMaxTokens: Number.parseInt(visionMaxTokens, 10),
      pollingEnabled,
      pollIntervalMs: Number.parseInt(pollIntervalMs, 10),
      injectToPrompt,
      notifyOnChange,
      notifyCooldownMs: Number.parseInt(notifyCooldownMs, 10),
    };
    const verdict = validateDesktopSettingsPatch(patch);
    if (!verdict.ok) {
      setError(verdict.error);
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await actions.updateDesktopSettings(patch);
      applySettings(saved);
      await loadSnapshot();
      setNotice("桌面感知设置已保存。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function scanWindows(): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await actions.listDesktopWindows({
        ...(scanProcessName.trim()
          ? { processName: scanProcessName.trim() }
          : {}),
        ...(scanTitleContains.trim()
          ? { titleContains: scanTitleContains.trim() }
          : {}),
        includeMinimized: true,
      });
      setCandidates(result.windows);
      setScannedOnce(true);
      setNotice(`只读扫描完成：发现 ${result.total} 个可见顶层窗口（未截图）。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  function pickCandidate(win: DesktopWindowInfoView): void {
    setSelectedWindow(win);
    setBindConfirmed(false);
    if (!bindLabel.trim()) {
      const fallback = win.title.trim() || win.processName.replace(/\.exe$/iu, "");
      setBindLabel(fallback.slice(0, 24));
    }
  }

  async function submitBinding(): Promise<void> {
    if (!selectedWindow) {
      setError("请先扫描并点选一个候选窗口以获取强绑定三元组。");
      return;
    }
    const label = bindLabel.trim();
    if (!label) {
      setError("请输入绑定标签。");
      return;
    }
    if (!bindConfirmed) {
      setError("新增桌面窗口绑定前必须勾选二次确认，确认该句柄不是私人账号窗口。");
      return;
    }
    const cropCheck = parseNormalizedCropInput(bindCropRaw);
    if (!cropCheck.ok) {
      setError(cropCheck.error);
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await actions.addDesktopBinding({
        label,
        target: {
          hwnd: selectedWindow.hwnd,
          pid: selectedWindow.pid,
          processStartTime: selectedWindow.processStartTime,
        },
        ...(cropCheck.crop === undefined ? {} : { crop: cropCheck.crop }),
        coordinateSpace: "window",
        readingMode: bindReadingMode,
        privacy: bindPrivacy,
        requireOcrTextChange: bindRequireOcrChange,
        confirm: true,
      });
      setBindConfirmed(false);
      setBindLabel("");
      setSelectedWindow(null);
      await loadSnapshot();
      setNotice(`已强绑定窗口：${created.label}（${created.target.hwnd}）。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function toggleBinding(
    binding: DesktopBindingView,
    patch: UpdateDesktopBindingPatchView,
    noticeText: string,
  ): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.updateDesktopBinding(binding.id, patch);
      await loadSnapshot();
      setNotice(noticeText);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function runObserve(
    binding: DesktopBindingView,
    forceVision: boolean,
  ): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const rec = await actions.observeDesktopBinding(binding.id, {
        forceVision,
      });
      await loadSnapshot();
      setNotice(
        `观测完成：${DESKTOP_OBSERVATION_STATUS_LABELS[rec.status]}（云端 API：${rec.usedCloudApi ? "是" : "否"}）。`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function runUia(binding: DesktopBindingView): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const tree = await actions.inspectDesktopUia(binding.id, {
        maxDepth: 4,
        maxNodes: 200,
      });
      setUiaResult({ bindingId: binding.id, tree });
      await loadSnapshot();
      setNotice(`只读 UIA 探测完成：共 ${tree.nodeCount} 个节点。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function removeBinding(binding: DesktopBindingView): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.removeDesktopBinding(binding.id);
      if (uiaResult?.bindingId === binding.id) setUiaResult(null);
      await loadSnapshot();
      setNotice(`已解绑并清理缓存帧：${binding.label}。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  if (loading && !snapshot) {
    return (
      <EmptyState
        title="正在读取桌面感知状态…"
        hint="读取强绑定窗口清单、运行计数与设置。"
      />
    );
  }

  const counters = snapshot?.counters;

  return (
    <div className="space-y-4">
      <NoticeBanner tone="warn">
        多实例安全隔离：本页严禁按进程名/标题自动盲抓窗口，仅支持只读枚举元信息后点选{" "}
        <span className="font-mono">hwnd + pid + processStartTime</span>{" "}
        三元组并二次确认绑定。遇到身份失配会自动禁用该绑定防串号，且绝不自动还原最小化窗口或抢焦点。
      </NoticeBanner>

      {/* 顶部状态卡片 */}
      <div className="grid gap-3 md:grid-cols-4">
        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <p className="text-[11px] font-medium text-desk-muted">运行状态</p>
          <div className="mt-2 flex items-center gap-2">
            <StatusChip tone={snapshot?.paused ? "bad" : "ok"}>
              {snapshot?.paused ? "已急停" : "就绪"}
            </StatusChip>
            <StatusChip tone={snapshot?.pollingActive ? "live" : "neutral"}>
              {snapshot?.pollingActive ? "轮询中" : "手动"}
            </StatusChip>
          </div>
          <p className="mt-2 text-[11px] text-desk-muted">
            已绑定 {snapshot?.bindings.length ?? 0} 个窗口
          </p>
        </div>

        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <p className="text-[11px] font-medium text-desk-muted">本地筛查计数</p>
          <p className="mt-1 font-mono text-[18px] font-semibold text-desk-ink">
            {counters?.captures ?? 0}
          </p>
          <p className="mt-1 text-[11px] text-desk-muted">
            无变化跳过 {counters?.unchangedSkipped ?? 0} · OCR 跳过{" "}
            {counters?.ocrSkipped ?? 0} · 空白 {counters?.blankSkipped ?? 0}
          </p>
        </div>

        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <p className="text-[11px] font-medium text-desk-muted">视觉精读计数</p>
          <p className="mt-1 font-mono text-[18px] font-semibold text-desk-ink">
            {counters?.visionCalls ?? 0}
          </p>
          <p className="mt-1 text-[11px] text-desk-muted">
            思考截断 {counters?.visionTruncated ?? 0} · 轻通知{" "}
            {counters?.notificationsDelivered ?? 0} · maxTokens{" "}
            {snapshot?.settings.visionMaxTokens ?? 4096}
          </p>
        </div>

        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <p className="text-[11px] font-medium text-desk-muted">安全拦截计数</p>
          <p className="mt-1 font-mono text-[18px] font-semibold text-desk-ink">
            {(counters?.blockedByPause ?? 0) +
              (counters?.blockedByBudget ?? 0) +
              (counters?.blockedByPrivacy ?? 0)}
          </p>
          <p className="mt-1 text-[11px] text-desk-muted">
            急停 {counters?.blockedByPause ?? 0} · 预算{" "}
            {counters?.blockedByBudget ?? 0} · 隐私{" "}
            {counters?.blockedByPrivacy ?? 0} · 失配解防{" "}
            {counters?.mismatchDisarmed ?? 0}
          </p>
        </div>
      </div>

      {/* 门禁与视觉精读参数设置 */}
      <div
        className="rounded-2xl border border-desk-line bg-desk-surface p-4"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="门禁与视觉精读设置"
          hint="默认关闭云端外发与自动轮询；visionMaxTokens 默认 4096 以避免推理模型思考耗尽"
          right={
            <button
              type="button"
              disabled={busy}
              onClick={() => void loadSnapshot()}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 text-[11.5px] text-desk-ink-2 hover:text-desk-ink disabled:opacity-50"
            >
              <RefreshCw className="h-3 w-3" />
              刷新
            </button>
          }
        />
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          <label className="flex items-center gap-2 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[12px] text-desk-ink">
            <input
              type="checkbox"
              checked={visionOutboundEnabled}
              onChange={(e) => setVisionOutboundEnabled(e.target.checked)}
            />
            允许云端 vision 精读外发
          </label>
          <label className="flex items-center gap-2 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[12px] text-desk-ink">
            <input
              type="checkbox"
              checked={ocrPreScreenEnabled}
              onChange={(e) => setOcrPreScreenEnabled(e.target.checked)}
            />
            启用本地 WinRT OCR 粗筛
          </label>
          <label className="flex items-center gap-2 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[12px] text-desk-ink">
            <input
              type="checkbox"
              checked={pollingEnabled}
              onChange={(e) => setPollingEnabled(e.target.checked)}
            />
            启用后台自动轮询（受急停控制）
          </label>
          <label className="flex items-center gap-2 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[12px] text-desk-ink">
            <input
              type="checkbox"
              checked={injectToPrompt}
              onChange={(e) => setInjectToPrompt(e.target.checked)}
            />
            注入主会话上下文
          </label>
          <label className="flex items-center gap-2 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[12px] text-desk-ink">
            <input
              type="checkbox"
              checked={notifyOnChange}
              onChange={(e) => setNotifyOnChange(e.target.checked)}
            />
            变化主动轻通知（经门禁）
          </label>
        </div>

        <div className="mt-3 grid gap-3 md:grid-cols-5">
          <label className="block space-y-1">
            <span className="text-[11px] text-desk-muted">OCR 语言标签</span>
            <input
              value={ocrLanguage}
              onChange={(e) => setOcrLanguage(e.target.value)}
              className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-desk-muted">OCR 放大倍率（1..4）</span>
            <input
              type="number"
              min={1}
              max={4}
              step={0.5}
              value={ocrScaleFactor}
              onChange={(e) => setOcrScaleFactor(e.target.value)}
              className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-desk-muted">
              visionMaxTokens（{DESKTOP_VISION_MAX_TOKENS_MIN}..
              {DESKTOP_VISION_MAX_TOKENS_MAX}）
            </span>
            <input
              type="number"
              min={DESKTOP_VISION_MAX_TOKENS_MIN}
              max={DESKTOP_VISION_MAX_TOKENS_MAX}
              step={256}
              value={visionMaxTokens}
              onChange={(e) => setVisionMaxTokens(e.target.value)}
              className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-desk-muted">
              轮询间隔 ms（{DESKTOP_POLL_INTERVAL_MIN_MS}..
              {DESKTOP_POLL_INTERVAL_MAX_MS}）
            </span>
            <input
              type="number"
              min={DESKTOP_POLL_INTERVAL_MIN_MS}
              max={DESKTOP_POLL_INTERVAL_MAX_MS}
              step={1000}
              value={pollIntervalMs}
              onChange={(e) => setPollIntervalMs(e.target.value)}
              className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-desk-muted">
              通知冷却 ms（{DESKTOP_NOTIFY_COOLDOWN_MIN_MS}..
              {DESKTOP_NOTIFY_COOLDOWN_MAX_MS}）
            </span>
            <input
              type="number"
              min={DESKTOP_NOTIFY_COOLDOWN_MIN_MS}
              max={DESKTOP_NOTIFY_COOLDOWN_MAX_MS}
              step={1000}
              value={notifyCooldownMs}
              onChange={(e) => setNotifyCooldownMs(e.target.value)}
              className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
            />
          </label>
        </div>

        <div className="mt-3 flex justify-end">
          <button
            type="button"
            disabled={busy}
            onClick={() => void saveSettings()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-desk-teal px-3 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            保存设置
          </button>
        </div>
      </div>

      {/* 只读候选窗口扫描与强绑定 */}
      <div
        className="rounded-2xl border border-desk-line bg-desk-surface p-4"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="扫描候选窗口并创建强绑定"
          hint="仅枚举可见顶层窗口元信息（零截图），点选目标并勾选二次确认后落盘绑定"
        />

        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="block min-w-[160px] flex-1 space-y-1">
            <span className="text-[11px] text-desk-muted">进程名过滤（可选）</span>
            <input
              placeholder="例如 QQ 或 Notepad"
              value={scanProcessName}
              onChange={(e) => setScanProcessName(e.target.value)}
              className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
            />
          </label>
          <label className="block min-w-[180px] flex-1 space-y-1">
            <span className="text-[11px] text-desk-muted">标题包含（可选）</span>
            <input
              placeholder="关键词"
              value={scanTitleContains}
              onChange={(e) => setScanTitleContains(e.target.value)}
              className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
            />
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() => void scanWindows()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-desk-line bg-desk-surface-2 px-3 text-[12px] font-medium text-desk-ink hover:border-desk-teal disabled:opacity-50"
          >
            <ScanSearch className="h-3.5 w-3.5" />
            扫描可见顶层窗口
          </button>
        </div>

        {scannedOnce ? (
          <div className="mt-3 space-y-1.5">
            {candidates.length === 0 ? (
              <p className="rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[12px] text-desk-muted">
                未匹配到可见顶层窗口（托盘隐藏窗口不会出现在列表中）。
              </p>
            ) : (
              candidates.map((win) => {
                const picked =
                  selectedWindow?.hwnd === win.hwnd &&
                  selectedWindow?.pid === win.pid &&
                  selectedWindow?.processStartTime === win.processStartTime;
                return (
                  <button
                    key={`${win.hwnd}-${win.pid}-${win.processStartTime}`}
                    type="button"
                    onClick={() => pickCandidate(win)}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left text-[12px] transition ${
                      picked
                        ? "border-desk-teal bg-desk-surface-2"
                        : "border-desk-line bg-desk-surface hover:bg-desk-surface-2"
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-desk-ink">
                        <Monitor className="mr-1.5 inline h-3.5 w-3.5 text-desk-muted" />
                        {win.processName} · {win.title || "(无标题)"}
                      </p>
                      <p className="mt-0.5 truncate font-mono text-[10.5px] text-desk-muted">
                        {win.hwnd} · pid={win.pid} · start={win.processStartTime}{" "}
                        · {win.bounds.width}×{win.bounds.height}
                      </p>
                    </div>
                    <StatusChip tone={win.isMinimized ? "warn" : "ok"}>
                      {win.isMinimized ? "已最小化" : win.state}
                    </StatusChip>
                  </button>
                );
              })
            )}
          </div>
        ) : null}

        {selectedWindow ? (
          <div className="mt-4 rounded-xl border border-desk-teal/40 bg-desk-surface-2 p-3.5 space-y-3">
            <p className="font-mono text-[11px] text-desk-ink-2">
              已选三元组：{selectedWindow.hwnd} / pid={selectedWindow.pid} /
              start={selectedWindow.processStartTime}
            </p>
            <div className="grid gap-3 md:grid-cols-3">
              <label className="block space-y-1">
                <span className="text-[11px] text-desk-muted">绑定标签</span>
                <input
                  value={bindLabel}
                  onChange={(e) => setBindLabel(e.target.value)}
                  placeholder="例如：Kotana专用测试小号"
                  className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] text-desk-muted">读取模式</span>
                <select
                  value={bindReadingMode}
                  onChange={(e) =>
                    setBindReadingMode(e.target.value as DesktopReadingMode)
                  }
                  className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface px-2 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                >
                  {(
                    Object.keys(
                      DESKTOP_READING_MODE_LABELS,
                    ) as DesktopReadingMode[]
                  ).map((mode) => (
                    <option key={mode} value={mode}>
                      {DESKTOP_READING_MODE_LABELS[mode]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] text-desk-muted">隐私级别</span>
                <select
                  value={bindPrivacy}
                  onChange={(e) =>
                    setBindPrivacy(e.target.value as DesktopBindingPrivacy)
                  }
                  className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface px-2 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                >
                  {(
                    Object.keys(
                      DESKTOP_PRIVACY_LABELS,
                    ) as DesktopBindingPrivacy[]
                  ).map((p) => (
                    <option key={p} value={p}>
                      {DESKTOP_PRIVACY_LABELS[p]}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-end gap-2">
              <label className="block min-w-[220px] flex-1 space-y-1">
                <span className="text-[11px] text-desk-muted">
                  可选归一化裁剪框（x,y,width,height，留空为全窗口）
                </span>
                <input
                  value={bindCropRaw}
                  onChange={(e) => setBindCropRaw(e.target.value)}
                  placeholder="例如 0.33,0,0.67,1"
                  className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface px-2.5 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                />
              </label>
              <button
                type="button"
                onClick={() => setBindCropRaw("0.33,0,0.67,1")}
                className="h-8 rounded-lg border border-desk-line bg-desk-surface px-2.5 text-[11.5px] text-desk-ink-2 hover:text-desk-ink"
              >
                右 2/3 聊天区预设
              </button>
              <label className="flex h-8 items-center gap-1.5 rounded-lg border border-desk-line bg-desk-surface px-2.5 text-[11.5px] text-desk-ink-2">
                <input
                  type="checkbox"
                  checked={bindRequireOcrChange}
                  onChange={(e) => setBindRequireOcrChange(e.target.checked)}
                />
                OCR 文本变化才精读
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <label className="flex items-center gap-2 text-[12px] text-desk-ink">
                <input
                  type="checkbox"
                  checked={bindConfirmed}
                  onChange={(e) => setBindConfirmed(e.target.checked)}
                />
                我确认该句柄与进程创建时间对应目标测试窗口，而非私人账号
              </label>
              <button
                type="button"
                disabled={busy || !bindConfirmed}
                onClick={() => void submitBinding()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-desk-teal px-3 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-40"
              >
                <Eye className="h-3.5 w-3.5" />
                确认强绑定
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* 已绑定窗口列表 */}
      <div
        className="rounded-2xl border border-desk-line bg-desk-surface p-4"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="已绑定窗口"
          hint="遇到 WINDOW_BINDING_MISMATCH 将自动禁用并标记红灯防串号"
        />
        {!snapshot || snapshot.bindings.length === 0 ? (
          <div className="mt-3">
            <EmptyState
              title="还没有绑定窗口"
              hint="默认零绑定。请先在上方扫描可见顶层窗口并显式确认绑定。"
            />
          </div>
        ) : (
          <div className="mt-3 space-y-2.5">
            {snapshot.bindings.map((binding) => (
              <div
                key={binding.id}
                className="rounded-xl border border-desk-line bg-desk-surface-2 p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold text-desk-ink">
                        {binding.label}
                      </span>
                      <StatusChip tone={healthTone(binding.health)}>
                        {DESKTOP_BINDING_HEALTH_LABELS[binding.health]}
                      </StatusChip>
                      <StatusChip
                        tone={binding.privacy === "local_only" ? "warn" : "neutral"}
                      >
                        {binding.privacy === "local_only" ? "仅本地" : "私有"}
                      </StatusChip>
                      <StatusChip tone={binding.enabled ? "live" : "neutral"}>
                        {binding.enabled ? "已启用" : "已停用"}
                      </StatusChip>
                    </div>
                    <p className="mt-1 truncate font-mono text-[10.5px] text-desk-muted">
                      {binding.id} · {binding.processNameSnapshot} ·{" "}
                      {binding.target.hwnd} · pid={binding.target.pid} · start=
                      {binding.target.processStartTime}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy || binding.health === "binding_mismatch"}
                      onClick={() => void runObserve(binding, false)}
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-desk-teal px-2.5 text-[11.5px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                    >
                      <Play className="h-3 w-3" />
                      观测
                    </button>
                    <button
                      type="button"
                      disabled={busy || binding.health === "binding_mismatch"}
                      onClick={() => void runObserve(binding, true)}
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-desk-line bg-desk-surface px-2.5 text-[11.5px] text-desk-ink-2 hover:text-desk-ink disabled:opacity-50"
                    >
                      <Sparkles className="h-3 w-3" />
                      强制精读
                    </button>
                    <button
                      type="button"
                      disabled={busy || binding.health === "binding_mismatch"}
                      onClick={() => void runUia(binding)}
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-desk-line bg-desk-surface px-2.5 text-[11.5px] text-desk-ink-2 hover:text-desk-ink disabled:opacity-50"
                    >
                      <TreePine className="h-3 w-3" />
                      UIA
                    </button>
                    <button
                      type="button"
                      disabled={busy || (!binding.enabled && binding.health === "binding_mismatch")}
                      onClick={() =>
                        void toggleBinding(
                          binding,
                          { enabled: !binding.enabled },
                          binding.enabled ? "已停用绑定。" : "已启用绑定。",
                        )
                      }
                      className="h-7 rounded-lg border border-desk-line bg-desk-surface px-2 text-[11.5px] text-desk-ink-2 hover:text-desk-ink disabled:opacity-50"
                    >
                      {binding.enabled ? "停用" : "启用"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void removeBinding(binding)}
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-desk-line bg-desk-surface px-2 text-[11.5px] text-desk-red hover:bg-desk-red-soft disabled:opacity-50"
                    >
                      <Trash2 className="h-3 w-3" />
                      解绑
                    </button>
                  </div>
                </div>
                {binding.health === "binding_mismatch" ? (
                  <p className="mt-2 flex items-center gap-1.5 text-[11.5px] text-desk-red">
                    <ShieldAlert className="h-3.5 w-3.5" />
                    检测到句柄或进程创建时间不一致，已自动禁用以防止多实例串号，请解绑后重新扫描确认。
                  </p>
                ) : null}
                {uiaResult?.bindingId === binding.id ? (
                  <div className="mt-2 rounded-lg border border-desk-line bg-desk-surface p-2.5">
                    <p className="mb-1 text-[11px] text-desk-muted">
                      只读 UIA 树（共 {uiaResult.tree.nodeCount} 节点
                      {uiaResult.tree.truncated ? "，已截断" : ""}）
                    </p>
                    <div className="max-h-56 overflow-auto font-mono text-[11px] text-desk-ink-2">
                      <UiaNodeLine node={uiaResult.tree.root} depth={0} />
                    </div>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 最近观测记录与审计流水 */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead
            title="最近观测记录"
            hint="展示帧变化、OCR 粗筛与结构化视觉提取摘要"
          />
          {!snapshot || snapshot.recentObservations.length === 0 ? (
            <p className="mt-3 text-[12px] text-desk-muted">还没有观测记录。</p>
          ) : (
            <div className="mt-3 space-y-2.5">
              {[...snapshot.recentObservations].reverse().map((rec) => (
                <div
                  key={rec.id}
                  className="rounded-xl border border-desk-line bg-desk-surface-2 p-3 text-[12px]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-desk-ink">
                        {rec.bindingLabel}
                      </span>
                      <StatusChip tone={observationTone(rec.status)}>
                        {DESKTOP_OBSERVATION_STATUS_LABELS[rec.status]}
                      </StatusChip>
                      {rec.usedCloudApi ? (
                        <StatusChip tone="live">云端 API</StatusChip>
                      ) : null}
                    </div>
                    <span className="text-[10.5px] text-desk-muted">
                      {formatShortDateTime(rec.capturedAt)}
                    </span>
                  </div>
                  {rec.visionAnalysis ? (
                    <div className="mt-2 space-y-1">
                      <p className="text-desk-ink-2">
                        {rec.visionAnalysis.activePeer
                          ? `[${rec.visionAnalysis.activePeer}] `
                          : ""}
                        {rec.visionAnalysis.summary}
                      </p>
                      {rec.visionAnalysis.messages.map((msg, idx) => (
                        <p
                          key={`${rec.id}-m-${idx}`}
                          className="rounded-md border border-desk-line bg-desk-surface px-2 py-1 text-[11px] text-desk-ink-2"
                        >
                          <span className="font-mono text-desk-muted">
                            [{msg.side}]
                          </span>{" "}
                          {msg.sender}: {msg.text}
                        </p>
                      ))}
                    </div>
                  ) : rec.diagnostic ? (
                    <p className="mt-1.5 text-[11.5px] text-desk-muted">
                      {rec.diagnostic}
                    </p>
                  ) : null}
                  {rec.ocrNormalizedText ? (
                    <p className="mt-1.5 truncate font-mono text-[10.5px] text-desk-muted">
                      OCR 粗筛：{rec.ocrNormalizedText}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>

        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead title="不可变审计流水" hint="绑定变更、失配解防与外发拦截记录" />
          {!snapshot || snapshot.recentAudits.length === 0 ? (
            <p className="mt-3 text-[12px] text-desk-muted">还没有审计记录。</p>
          ) : (
            <div className="mt-3 space-y-1.5">
              {[...snapshot.recentAudits].reverse().map((audit) => (
                <div
                  key={audit.id}
                  className="rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[11.5px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10.5px] text-desk-teal">
                      {audit.kind}
                    </span>
                    <span className="text-[10.5px] text-desk-muted">
                      {formatShortDateTime(audit.createdAt)}
                    </span>
                  </div>
                  <p className="mt-0.5 text-desk-ink-2">{audit.summary}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function UiaNodeLine({
  node,
  depth,
}: {
  readonly node: DesktopUiaNodeView;
  readonly depth: number;
}) {
  return (
    <div style={{ paddingLeft: `${depth * 14}px` }}>
      <div>
        {node.controlType}
        {node.name ? ` "${node.name}"` : ""}
        {node.className ? ` (${node.className})` : ""}
      </div>
      {node.children.map((child, idx) => (
        <UiaNodeLine key={`${depth}-${idx}`} node={child} depth={depth + 1} />
      ))}
    </div>
  );
}

function healthTone(
  health: DesktopBindingHealth,
): "ok" | "bad" | "warn" | "neutral" {
  switch (health) {
    case "active":
      return "ok";
    case "binding_mismatch":
      return "bad";
    case "minimized":
    case "hidden":
    case "cloaked":
    case "window_not_found":
      return "warn";
    default:
      return "neutral";
  }
}

function observationTone(
  status: DesktopObservationRecordView["status"],
): "ok" | "live" | "warn" | "bad" | "neutral" {
  switch (status) {
    case "observed":
      return "live";
    case "unchanged":
    case "ocr_unchanged":
    case "blank_frame":
      return "neutral";
    case "binding_mismatch":
    case "error":
      return "bad";
    case "vision_truncated":
    case "budget_blocked":
    case "local_only_skipped":
    case "vision_disabled":
    case "window_minimized":
    case "window_hidden":
    case "window_cloaked":
    case "window_not_found":
      return "warn";
    default:
      return "neutral";
  }
}
