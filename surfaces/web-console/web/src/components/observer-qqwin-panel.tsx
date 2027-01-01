import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Play,
  RefreshCw,
  Save,
  ScanSearch,
  Send,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import {
  EmptyState,
  NoticeBanner,
  PanelHead,
  StatusChip,
} from "@/components/desk-ui";
import { formatShortDateTime } from "@/lib/format";
import {
  parseQqWinPeerTitles,
  parseStrictIntegerInput,
} from "@/lib/observer-helpers";
import type {
  BindQqWindowViewInput,
  DesktopListWindowsResultView,
  DesktopWindowInfoView,
  QqWindowBindingView,
  QqWindowBridgeSettingsView,
  QqWindowBridgeSnapshotView,
  QqWindowExchangeRecordView,
  QqWindowExchangeStatusView,
  QqWindowFocusModeView,
  QqWindowHealthView,
  SendQqWindowMessageViewInput,
  UpdateQqWindowBindingViewPatch,
  UpdateQqWindowBridgeSettingsViewInput,
} from "@/lib/types";

/** QQ 窗口私聊页签依赖的操作面（全部经 Tauri 白名单转发）。 */
export interface ObserverQqWinActions {
  readonly getQqWin: () => Promise<QqWindowBridgeSnapshotView>;
  readonly listQqWinWindows: () => Promise<DesktopListWindowsResultView>;
  readonly updateQqWinSettings: (
    patch: UpdateQqWindowBridgeSettingsViewInput,
  ) => Promise<QqWindowBridgeSettingsView>;
  readonly setQqWinBinding: (
    input: BindQqWindowViewInput,
  ) => Promise<QqWindowBindingView>;
  readonly updateQqWinBinding: (
    patch: UpdateQqWindowBindingViewPatch,
    confirm?: boolean,
  ) => Promise<QqWindowBindingView>;
  readonly clearQqWinBinding: (
    confirm: true,
  ) => Promise<{ readonly cleared: boolean }>;
  readonly pollQqWin: (
    forceVision?: boolean,
  ) => Promise<QqWindowExchangeRecordView>;
  readonly sendQqWinMessage: (
    input: SendQqWindowMessageViewInput,
  ) => Promise<QqWindowExchangeRecordView>;
}

const HEALTH_LABELS: Readonly<Record<QqWindowHealthView, string>> = {
  active: "正常",
  binding_mismatch: "三元组失配（永久禁用）",
  circuit_open: "连续失败（已熔断）",
  window_not_found: "窗口未找到",
  minimized: "窗口已最小化",
  hidden: "窗口已隐藏",
  cloaked: "窗口被遮罩",
};

const EXCHANGE_STATUS_LABELS: Readonly<
  Record<QqWindowExchangeStatusView, string>
> = {
  replied: "已自动回复",
  proactive_sent: "主动发送成功",
  queued_waiting_focus: "排队等待焦点",
  queue_expired: "队列已过期/放弃",
  ignored_disabled: "已关闭跳过",
  ignored_no_binding: "未绑定窗口",
  ignored_unchanged: "画面无变化",
  ignored_blank: "空白帧跳过",
  ignored_ocr_unchanged: "文字无变化",
  ignored_window_unavailable: "窗口暂不可见",
  ignored_baseline: "首帧基线播种",
  ignored_peer_not_whitelisted: "标题未命中白名单",
  ignored_last_is_self: "最新为自己发出",
  ignored_no_left_message: "无对方气泡",
  ignored_low_confidence: "置信度偏低",
  ignored_echo: "防回声忽略",
  ignored_duplicate: "重复消息忽略",
  blocked_paused: "急停拦截",
  blocked_budget: "预算拦截",
  blocked_rate_limited: "速率限制",
  blocked_outbound_safety: "出站安全拦截",
  blocked_circuit_open: "熔断拦截",
  binding_mismatch: "失配解防",
  failed: "执行失败",
};

function healthTone(
  health: QqWindowHealthView,
): "ok" | "warn" | "bad" | "neutral" {
  if (health === "active") return "ok";
  if (health === "binding_mismatch" || health === "circuit_open") return "bad";
  return "warn";
}

function exchangeTone(
  status: QqWindowExchangeStatusView,
): "ok" | "warn" | "bad" | "neutral" {
  if (status === "replied" || status === "proactive_sent") return "ok";
  if (
    status === "binding_mismatch" ||
    status === "blocked_circuit_open" ||
    status === "blocked_outbound_safety" ||
    status === "failed"
  ) {
    return "bad";
  }
  if (
    status === "queued_waiting_focus" ||
    status === "queue_expired" ||
    status === "blocked_paused" ||
    status === "blocked_budget" ||
    status === "blocked_rate_limited" ||
    status === "ignored_peer_not_whitelisted"
  ) {
    return "warn";
  }
  return "neutral";
}

/** 开发者生命观测中心第 11 页签：普通 QQ 测试小号窗口受控私聊面板。 */
export function QqWinObserverTab({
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
  readonly actions: ObserverQqWinActions;
}) {
  const [snapshot, setSnapshot] = useState<QqWindowBridgeSnapshotView | null>(
    null,
  );
  const [candidates, setCandidates] = useState<readonly DesktopWindowInfoView[]>(
    [],
  );
  const [scanning, setScanning] = useState(false);

  // 设置草稿
  const [enabledDraft, setEnabledDraft] = useState(false);
  const [pollingDraft, setPollingDraft] = useState(false);
  const [pollIntervalDraft, setPollIntervalDraft] = useState("4000");
  const [focusModeDraft, setFocusModeDraft] =
    useState<QqWindowFocusModeView>("queue_wait");
  const [confirmActivateMode, setConfirmActivateMode] = useState(false);
  const [ocrDraft, setOcrDraft] = useState(true);
  const [maxPerMinDraft, setMaxPerMinDraft] = useState("6");
  const [maxCharsDraft, setMaxCharsDraft] = useState("360");
  const [maxSegmentsDraft, setMaxSegmentsDraft] = useState("3");

  // 绑定表单草稿
  const [selectedHwnd, setSelectedHwnd] = useState("");
  const [labelDraft, setLabelDraft] = useState("QQ 测试小号");
  const [peersDraft, setPeersDraft] = useState("");
  const [submitKeyDraft, setSubmitKeyDraft] = useState<"enter" | "ctrl+enter">(
    "enter",
  );
  const [confirmBind, setConfirmBind] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmResetCircuit, setConfirmResetCircuit] = useState(false);
  const [sendPeerDraft, setSendPeerDraft] = useState("");
  const [sendTextDraft, setSendTextDraft] = useState("");
  const [confirmSend, setConfirmSend] = useState(false);

  const syncDrafts = useCallback((snap: QqWindowBridgeSnapshotView) => {
    setEnabledDraft(snap.settings.enabled);
    setPollingDraft(snap.settings.pollingEnabled);
    setPollIntervalDraft(String(snap.settings.pollIntervalMs));
    setFocusModeDraft(snap.settings.focusMode);
    setOcrDraft(snap.settings.ocrPreScreenEnabled);
    setMaxPerMinDraft(String(snap.settings.maxRepliesPerMinute));
    setMaxCharsDraft(String(snap.settings.maxReplyChars));
    setMaxSegmentsDraft(String(snap.settings.maxSegments));
    if (snap.binding !== null) {
      setLabelDraft(snap.binding.label);
      setPeersDraft(snap.binding.allowedPeerTitles.join("\n"));
      setSubmitKeyDraft(snap.binding.submitKey);
      setSendPeerDraft((prev) =>
        prev && snap.binding!.allowedPeerTitles.includes(prev)
          ? prev
          : (snap.binding!.allowedPeerTitles[0] ?? ""),
      );
    }
  }, []);

  const loadSnapshot = useCallback(async () => {
    const snap = await actions.getQqWin();
    setSnapshot(snap);
    syncDrafts(snap);
  }, [actions, syncDrafts]);

  useEffect(() => {
    void loadSnapshot().catch((err: unknown) => {
      setError(err instanceof Error ? err.message : String(err));
    });
  }, [loadSnapshot, setError]);

  const handleSaveSettings = async () => {
    setError(null);
    setNotice(null);
    const interval = parseStrictIntegerInput(pollIntervalDraft);
    const maxPerMin = parseStrictIntegerInput(maxPerMinDraft);
    const maxChars = parseStrictIntegerInput(maxCharsDraft);
    const maxSegments = parseStrictIntegerInput(maxSegmentsDraft);
    if (!Number.isInteger(interval) || interval < 2000 || interval > 300000) {
      setError("轮询间隔必须是 2000 到 300000 之间的整数（毫秒）。");
      return;
    }
    if (!Number.isInteger(maxPerMin) || maxPerMin < 1 || maxPerMin > 30) {
      setError("每分钟回复上限必须是 1 到 30 之间的整数。");
      return;
    }
    if (!Number.isInteger(maxChars) || maxChars < 40 || maxChars > 500) {
      setError("单段字符上限必须是 40 到 500 之间的整数。");
      return;
    }
    if (!Number.isInteger(maxSegments) || maxSegments < 1 || maxSegments > 5) {
      setError("最大分段数必须是 1 到 5 之间的整数。");
      return;
    }
    const switchingToActivate =
      focusModeDraft === "temporary_activate_restore" &&
      snapshot?.settings.focusMode !== "temporary_activate_restore";
    if (switchingToActivate && !confirmActivateMode) {
      setError("开启「临时置前发送后切回原窗口」前请先勾选确认框。");
      return;
    }

    setBusy(true);
    try {
      await actions.updateQqWinSettings({
        enabled: enabledDraft,
        pollingEnabled: pollingDraft,
        pollIntervalMs: interval,
        focusMode: focusModeDraft,
        ocrPreScreenEnabled: ocrDraft,
        maxRepliesPerMinute: maxPerMin,
        maxReplyChars: maxChars,
        maxSegments,
        ...(switchingToActivate ? { confirm: true } : {}),
      });
      setConfirmActivateMode(false);
      await loadSnapshot();
      setNotice("已保存 QQ 窗口私聊设置。");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleScanWindows = async () => {
    setError(null);
    setScanning(true);
    try {
      const res = await actions.listQqWinWindows();
      setCandidates(res.windows);
      if (res.windows.length > 0 && !selectedHwnd) {
        setSelectedHwnd(res.windows[0]!.hwnd);
      }
      setNotice(`已只读扫描到 ${res.windows.length} 个 QQ 候选窗口。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  const handleBindWindow = async () => {
    setError(null);
    setNotice(null);
    const chosen = candidates.find((item) => item.hwnd === selectedHwnd);
    if (!chosen) {
      setError("请先扫描并点选一个测试小号 QQ 窗口。");
      return;
    }
    const allowedPeerTitles = parseQqWinPeerTitles(peersDraft);
    if (allowedPeerTitles.length === 0) {
      setError("请至少填写一个允许自动私聊的主人会话顶部标题。");
      return;
    }
    if (!confirmBind) {
      setError("绑定窗口前请确认已核对 PID 与启动时间，并勾选二次确认。");
      return;
    }

    setBusy(true);
    try {
      await actions.setQqWinBinding({
        label: labelDraft.trim() || "QQ 测试小号",
        target: {
          hwnd: chosen.hwnd,
          pid: chosen.pid,
          processStartTime: chosen.processStartTime,
        },
        allowedPeerTitles,
        submitKey: submitKeyDraft,
        confirm: true,
      });
      setConfirmBind(false);
      await loadSnapshot();
      setNotice(`已绑定窗口 ${chosen.hwnd}（pid=${chosen.pid}）。总开关仍保持独立控制。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePoll = async (forceVision: boolean) => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const rec = await actions.pollQqWin(forceVision);
      await loadSnapshot();
      setNotice(
        `单轮检测完成：${EXCHANGE_STATUS_LABELS[rec.status]}${rec.diagnostic ? `（${rec.diagnostic}）` : ""}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSendMessage = async () => {
    if (!confirmSend) {
      setError("主动发送消息前请先勾选确认框。");
      return;
    }
    const peerTitle = sendPeerDraft.trim();
    const text = sendTextDraft.trim();
    if (!peerTitle) {
      setError("请先选择白名单内的精确会话标题。");
      return;
    }
    if (!text) {
      setError("请输入要发送的消息正文。");
      return;
    }
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const rec = await actions.sendQqWinMessage({
        peerTitle,
        text,
        confirm: true,
      });
      setConfirmSend(false);
      if (rec.status === "proactive_sent" || rec.status === "queued_waiting_focus") {
        setSendTextDraft("");
      }
      await loadSnapshot();
      setNotice(
        `主动发送结果：${EXCHANGE_STATUS_LABELS[rec.status]}${rec.diagnostic ? `（${rec.diagnostic}）` : ""}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleClearBinding = async () => {
    if (!confirmClear) {
      setError("解绑窗口前请先勾选确认框。");
      return;
    }
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await actions.clearQqWinBinding(true);
      setConfirmClear(false);
      await loadSnapshot();
      setNotice("已解绑 QQ 窗口并清空待发队列与缓存帧。");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveBindingConfig = async () => {
    setError(null);
    setNotice(null);
    const allowedPeerTitles = parseQqWinPeerTitles(peersDraft);
    if (allowedPeerTitles.length === 0) {
      setError("请至少填写一个允许自动私聊的主人会话顶部标题。");
      return;
    }
    setBusy(true);
    try {
      await actions.updateQqWinBinding({
        label: labelDraft.trim() || "QQ 测试小号",
        allowedPeerTitles,
        submitKey: submitKeyDraft,
      });
      await loadSnapshot();
      setNotice("已保存当前窗口绑定的标签、白名单与提交按键。");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleBinding = async (enabled: boolean, resetCircuit = false) => {
    if (resetCircuit && !confirmResetCircuit) {
      setError("解除熔断前请先勾选确认框。");
      return;
    }
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await actions.updateQqWinBinding({ enabled }, resetCircuit ? true : undefined);
      setConfirmResetCircuit(false);
      await loadSnapshot();
      setNotice(resetCircuit ? "已解除熔断并重新启用绑定。" : enabled ? "已启用当前窗口绑定。" : "已停用当前窗口绑定。");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const binding = snapshot?.binding ?? null;
  const counters = snapshot?.counters;

  return (
    <div className="space-y-4">
      <NoticeBanner tone="info">
        严格隔离红线：仅强绑定测试小号 QQ 窗口三元组（句柄 + PID + 启动时间），绝不触碰主人私号。
        仅在顶部会话标题精确匹配白名单且最新气泡来自对方（左侧）时自动回复，默认排队等待不抢焦点，且绝不还原最小化窗口。
      </NoticeBanner>

      {/* 顶部 4 张状态计数卡片 */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-2xl border border-desk-line bg-desk-surface p-4">
          <div className="text-[11px] font-medium text-desk-ink-3">运行状态</div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <StatusChip tone={snapshot?.paused ? "bad" : snapshot?.settings.enabled ? "ok" : "neutral"}>
              {snapshot?.paused ? "已急停" : snapshot?.settings.enabled ? "总开关开启" : "总开关关闭"}
            </StatusChip>
            <StatusChip tone={snapshot?.pollingActive ? "ok" : "neutral"} dot={false}>
              {snapshot?.pollingActive ? "轮询中" : "未轮询"}
            </StatusChip>
          </div>
          <div className="mt-2 text-[11px] text-desk-ink-3">
            焦点：{snapshot?.settings.focusMode === "temporary_activate_restore" ? "临时置前并切回" : "排队不抢焦点"}
          </div>
        </div>

        <div className="rounded-2xl border border-desk-line bg-desk-surface p-4">
          <div className="text-[11px] font-medium text-desk-ink-3">检测与回复</div>
          <div className="mt-2 text-[20px] font-semibold text-desk-ink">
            {counters?.repliesSent ?? 0}
            <span className="ml-1.5 text-[12px] font-normal text-desk-ink-3">
              / 主动 {counters?.proactiveSent ?? 0} / 入站 {counters?.inboundDetected ?? 0}
            </span>
          </div>
          <div className="mt-1 text-[11px] text-desk-ink-3">
            轮询 {counters?.polls ?? 0} · 截图 {counters?.captures ?? 0} · 精读 {counters?.visionCalls ?? 0}
          </div>
        </div>

        <div className="rounded-2xl border border-desk-line bg-desk-surface p-4">
          <div className="text-[11px] font-medium text-desk-ink-3">待发队列</div>
          <div className="mt-2 text-[20px] font-semibold text-desk-ink">
            {snapshot?.pendingReply ? "1 条" : "空"}
          </div>
          <div className="mt-1 text-[11px] text-desk-ink-3">
            {snapshot?.pendingReply
              ? `等待发送给「${snapshot.pendingReply.peerTitle}」（已试 ${snapshot.pendingReply.attempts} 次）`
              : `累计排队 ${counters?.repliesQueued ?? 0} 次`}
          </div>
        </div>

        <div className="rounded-2xl border border-desk-line bg-desk-surface p-4">
          <div className="text-[11px] font-medium text-desk-ink-3">安全门禁</div>
          <div className="mt-2 text-[20px] font-semibold text-desk-ink">
            {(counters?.blockedBySafety ?? 0) + (counters?.blockedByPause ?? 0) + (counters?.blockedByBudget ?? 0)}
          </div>
          <div className="mt-1 text-[11px] text-desk-ink-3">
            失配解防 {counters?.mismatchDisarmed ?? 0} · 熔断 {counters?.circuitOpened ?? 0} · 限流 {counters?.blockedByRateLimit ?? 0}
          </div>
        </div>
      </div>

      {/* 全局设置与门禁 */}
      <div className="rounded-2xl border border-desk-line bg-desk-surface p-4">
        <PanelHead
          title="总开关与安全参数"
          right={
            <button
              type="button"
              disabled={busy}
              onClick={() => void loadSnapshot()}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-desk-line-2 px-2.5 text-[11px] text-desk-ink-2 hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
            >
              <RefreshCw className="size-3" aria-hidden="true" />
              刷新
            </button>
          }
        />

        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
          <label className="flex items-center gap-2 text-[12px] text-desk-ink-2">
            <input
              type="checkbox"
              checked={enabledDraft}
              onChange={(e) => setEnabledDraft(e.target.checked)}
            />
            启用 QQ 窗口私聊总开关
          </label>
          <label className="flex items-center gap-2 text-[12px] text-desk-ink-2">
            <input
              type="checkbox"
              checked={pollingDraft}
              onChange={(e) => setPollingDraft(e.target.checked)}
            />
            开启后台自动轮询
          </label>
          <label className="flex items-center gap-2 text-[12px] text-desk-ink-2">
            <input
              type="checkbox"
              checked={ocrDraft}
              onChange={(e) => setOcrDraft(e.target.checked)}
            />
            开启本地文字变化粗筛
          </label>

          <label className="space-y-1 text-[12px] text-desk-ink-2">
            <span>轮询间隔（毫秒，2000–300000）</span>
            <input
              type="number"
              value={pollIntervalDraft}
              onChange={(e) => setPollIntervalDraft(e.target.value)}
              className="w-full rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 py-1.5 text-[12px] text-desk-ink"
            />
          </label>
          <label className="space-y-1 text-[12px] text-desk-ink-2">
            <span>焦点策略</span>
            <select
              value={focusModeDraft}
              onChange={(e) => {
                setFocusModeDraft(e.target.value as QqWindowFocusModeView);
                setConfirmActivateMode(false);
              }}
              className="w-full rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 py-1.5 text-[12px] text-desk-ink"
            >
              <option value="queue_wait">排队等待不抢焦点（推荐默认）</option>
              <option value="temporary_activate_restore">临时置前发送后切回原窗口</option>
            </select>
          </label>
          <label className="space-y-1 text-[12px] text-desk-ink-2">
            <span>每分钟回复上限（1–30）</span>
            <input
              type="number"
              value={maxPerMinDraft}
              onChange={(e) => setMaxPerMinDraft(e.target.value)}
              className="w-full rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 py-1.5 text-[12px] text-desk-ink"
            />
          </label>
          <label className="space-y-1 text-[12px] text-desk-ink-2">
            <span>单段最大字符（40–500）</span>
            <input
              type="number"
              value={maxCharsDraft}
              onChange={(e) => setMaxCharsDraft(e.target.value)}
              className="w-full rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 py-1.5 text-[12px] text-desk-ink"
            />
          </label>
          <label className="space-y-1 text-[12px] text-desk-ink-2">
            <span>单次最大分段（1–5）</span>
            <input
              type="number"
              value={maxSegmentsDraft}
              onChange={(e) => setMaxSegmentsDraft(e.target.value)}
              className="w-full rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 py-1.5 text-[12px] text-desk-ink"
            />
          </label>
        </div>

        {focusModeDraft === "temporary_activate_restore" &&
        snapshot?.settings.focusMode !== "temporary_activate_restore" ? (
          <label className="mt-3 flex items-center gap-2 rounded-xl border border-desk-amber/40 bg-desk-amber-soft px-3 py-2 text-[12px] text-desk-amber">
            <input
              type="checkbox"
              checked={confirmActivateMode}
              onChange={(e) => setConfirmActivateMode(e.target.checked)}
            />
            我已确认允许在发送瞬间临时置前测试小号窗口，并在完成后自动切回原窗口（仍绝不还原最小化窗口）。
          </label>
        ) : null}

        <div className="mt-3 flex justify-end">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSaveSettings()}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-medium text-white transition hover:opacity-90 disabled:opacity-50"
          >
            <Save className="size-3.5" aria-hidden="true" />
            保存设置
          </button>
        </div>
      </div>

      {/* 当前绑定与操作 */}
      <div className="rounded-2xl border border-desk-line bg-desk-surface p-4">
        <PanelHead title="当前窗口绑定" />
        {binding === null ? (
          <div className="mt-3">
            <EmptyState
              title="还没有绑定测试小号 QQ 窗口"
              hint="先在下方只读扫描候选窗口，核对 PID 与启动时间后显式确认绑定。"
            />
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-desk-ink">
                  <span>{binding.label}</span>
                  <StatusChip tone={healthTone(binding.health)}>
                    {HEALTH_LABELS[binding.health]}
                  </StatusChip>
                  <StatusChip tone={binding.enabled ? "ok" : "neutral"} dot={false}>
                    {binding.enabled ? "已启用" : "已停用"}
                  </StatusChip>
                </div>
                <div className="text-[11px] text-desk-ink-3">
                  {binding.processNameSnapshot} · hwnd={binding.target.hwnd} · pid={binding.target.pid} · 启动时间={binding.target.processStartTime}
                </div>
                <div className="text-[11px] text-desk-ink-2">
                  白名单标题：{binding.allowedPeerTitles.join("、")} · 提交键：{binding.submitKey} · 连续失败：{binding.consecutiveFailures}
                </div>
                {binding.lastFailureReason ? (
                  <div className="text-[11px] text-desk-red">
                    最近原因：{binding.lastFailureReason}
                  </div>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handlePoll(false)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] text-desk-ink-2 hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
                >
                  <Play className="size-3.5" aria-hidden="true" />
                  单轮检测
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handlePoll(true)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] text-desk-ink-2 hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
                >
                  <CheckCircle2 className="size-3.5" aria-hidden="true" />
                  强制精读一轮
                </button>
                {binding.health !== "binding_mismatch" && binding.health !== "circuit_open" ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleToggleBinding(!binding.enabled)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 px-3 text-[12px] text-desk-ink-2 hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
                  >
                    {binding.enabled ? "停用" : "启用"}
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveBindingConfig()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-teal/40 bg-desk-teal-soft/40 px-3 text-[12px] text-desk-teal hover:opacity-90 disabled:opacity-50"
                >
                  <Save className="size-3.5" aria-hidden="true" />
                  更新白名单/提交键
                </button>
              </div>
            </div>

            {binding.health === "circuit_open" ? (
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-desk-amber/40 bg-desk-amber-soft px-3 py-2 text-[12px] text-desk-amber">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={confirmResetCircuit}
                    onChange={(e) => setConfirmResetCircuit(e.target.checked)}
                  />
                  已确认窗口正常，允许解除熔断
                </label>
                <button
                  type="button"
                  disabled={busy || !confirmResetCircuit}
                  onClick={() => void handleToggleBinding(true, true)}
                  className="rounded-lg bg-desk-amber px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-50"
                >
                  解除熔断
                </button>
              </div>
            ) : null}

            {binding.health !== "binding_mismatch" && binding.health !== "circuit_open" ? (
              <div className="space-y-2.5 rounded-xl border border-desk-line bg-desk-surface-2/40 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12px] font-medium text-desk-ink">
                    受控主动发送消息
                  </span>
                  <span className="text-[11px] text-desk-ink-3">
                    发送前会视觉核验当前打开会话标题与目标完全一致，防误发群聊
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                  <label className="space-y-1 text-[11px] text-desk-ink-2">
                    <span>目标会话（精确白名单）</span>
                    <select
                      value={sendPeerDraft}
                      onChange={(e) => setSendPeerDraft(e.target.value)}
                      className="w-full rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 py-1.5 text-[12px] text-desk-ink"
                    >
                      {binding.allowedPeerTitles.map((title) => (
                        <option key={title} value={title}>
                          {title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1 text-[11px] text-desk-ink-2 md:col-span-2">
                    <span>
                      待发正文（{sendTextDraft.trim().length} 字，上限 {snapshot?.settings.maxReplyChars ?? 360}×{snapshot?.settings.maxSegments ?? 3}）
                    </span>
                    <input
                      type="text"
                      value={sendTextDraft}
                      onChange={(e) => setSendTextDraft(e.target.value)}
                      placeholder="输入要通过测试小号发送的纯文本消息"
                      className="w-full rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 py-1.5 text-[12px] text-desk-ink"
                    />
                  </label>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-[12px] text-desk-ink-2">
                    <input
                      type="checkbox"
                      checked={confirmSend}
                      onChange={(e) => setConfirmSend(e.target.checked)}
                    />
                    已核对收件人与正文，确认通过测试小号发送
                  </label>
                  <button
                    type="button"
                    disabled={
                      busy ||
                      !confirmSend ||
                      !snapshot?.settings.enabled ||
                      !binding.enabled ||
                      !sendTextDraft.trim() ||
                      !sendPeerDraft.trim()
                    }
                    onClick={() => void handleSendMessage()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-teal px-3 text-[12px] font-medium text-desk-surface disabled:opacity-50"
                  >
                    <Send className="size-3.5" aria-hidden="true" />
                    主动发送
                  </button>
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-desk-line pt-3">
              <label className="flex items-center gap-2 text-[12px] text-desk-red">
                <input
                  type="checkbox"
                  checked={confirmClear}
                  onChange={(e) => setConfirmClear(e.target.checked)}
                />
                确认解绑当前窗口并清空待发队列与缓存帧
              </label>
              <button
                type="button"
                disabled={busy || !confirmClear}
                onClick={() => void handleClearBinding()}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-red/30 bg-desk-red-soft px-3 text-[12px] font-medium text-desk-red disabled:opacity-50"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                解绑窗口
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 只读候选窗口扫描与绑定 */}
      <div className="rounded-2xl border border-desk-line bg-desk-surface p-4">
        <PanelHead
          title="只读扫描 QQ 候选窗口并绑定"
          right={
            <button
              type="button"
              disabled={scanning || busy}
              onClick={() => void handleScanWindows()}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-desk-line-2 px-2.5 text-[11px] text-desk-ink-2 hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
            >
              <ScanSearch className="size-3" aria-hidden="true" />
              {scanning ? "扫描中…" : "扫描 QQ 窗口"}
            </button>
          }
        />

        <div className="mt-3 space-y-2">
          {candidates.length === 0 ? (
            <div className="text-[12px] text-desk-ink-3">
              点击右上角「扫描 QQ 窗口」仅枚举窗口元信息，不读取聊天内容。
            </div>
          ) : (
            <div className="space-y-1.5">
              {candidates.map((win) => (
                <label
                  key={`${win.hwnd}-${win.pid}`}
                  className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[12px] ${
                    selectedHwnd === win.hwnd
                      ? "border-desk-teal bg-desk-teal-soft/40"
                      : "border-desk-line hover:border-desk-line-2"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="qqwin-candidate"
                      checked={selectedHwnd === win.hwnd}
                      onChange={() => setSelectedHwnd(win.hwnd)}
                    />
                    <span className="font-medium text-desk-ink">
                      {win.title || "(无标题)"}
                    </span>
                    <span className="text-[11px] text-desk-ink-3">
                      hwnd={win.hwnd} · pid={win.pid} · {win.clientBounds.width}×{win.clientBounds.height}
                    </span>
                  </div>
                  <StatusChip tone={win.isMinimized ? "warn" : win.isForeground ? "ok" : "neutral"} dot={false}>
                    {win.state}
                  </StatusChip>
                </label>
              ))}
            </div>
          )}
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
          <label className="space-y-1 text-[12px] text-desk-ink-2">
            <span>绑定标签</span>
            <input
              type="text"
              value={labelDraft}
              onChange={(e) => setLabelDraft(e.target.value)}
              className="w-full rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 py-1.5 text-[12px] text-desk-ink"
            />
          </label>
          <label className="space-y-1 text-[12px] text-desk-ink-2">
            <span>提交按键</span>
            <select
              value={submitKeyDraft}
              onChange={(e) =>
                setSubmitKeyDraft(e.target.value as "enter" | "ctrl+enter")
              }
              className="w-full rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 py-1.5 text-[12px] text-desk-ink"
            >
              <option value="enter">enter（回车发送）</option>
              <option value="ctrl+enter">ctrl+enter</option>
            </select>
          </label>
        </div>

        <label className="mt-3 block space-y-1 text-[12px] text-desk-ink-2">
          <span>允许自动私聊的主人会话顶部标题白名单（每行一个精确标题，保留昵称内逗号等标点，严格精确匹配）</span>
          <textarea
            rows={2}
            value={peersDraft}
            onChange={(e) => setPeersDraft(e.target.value)}
            placeholder="例如：夜,太朦胧"
            className="w-full rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 py-1.5 text-[12px] text-desk-ink"
          />
        </label>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-[12px] text-desk-ink-2">
            <input
              type="checkbox"
              checked={confirmBind}
              onChange={(e) => setConfirmBind(e.target.checked)}
            />
            <ShieldAlert className="size-3.5 text-desk-amber" aria-hidden="true" />
            我已核对选中窗口属于测试小号，绝非主人私号。
          </label>
          <button
            type="button"
            disabled={busy || !confirmBind || !selectedHwnd}
            onClick={() => void handleBindWindow()}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-medium text-white disabled:opacity-50"
          >
            确认绑定窗口
          </button>
        </div>
      </div>

      {/* 双栏流水 */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <div className="rounded-2xl border border-desk-line bg-desk-surface p-4">
          <PanelHead title="最近收发与判定流水" />
          <div className="mt-3 space-y-2">
            {!snapshot || snapshot.recentExchanges.length === 0 ? (
              <EmptyState title="还没有收发流水" hint="开启总开关并执行单轮检测后会在此显示。" />
            ) : (
              [...snapshot.recentExchanges].reverse().map((item) => (
                <div
                  key={item.id}
                  className="rounded-xl border border-desk-line p-2.5 text-[12px]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusChip tone={exchangeTone(item.status)} dot={false}>
                        {EXCHANGE_STATUS_LABELS[item.status]}
                      </StatusChip>
                      {item.peerTitle ? (
                        <span className="font-medium text-desk-ink">
                          {item.peerTitle}
                        </span>
                      ) : null}
                      {item.activated ? (
                        <StatusChip tone="warn" dot={false}>
                          置前{item.focusRestored ? "/已切回" : ""}
                        </StatusChip>
                      ) : null}
                    </div>
                    <span className="text-[11px] text-desk-ink-3">
                      {formatShortDateTime(item.createdAt)}
                    </span>
                  </div>
                  {item.inboundPreview ? (
                    <div className="mt-1 text-[11px] text-desk-ink-2">
                      入站：{item.inboundPreview}
                    </div>
                  ) : null}
                  {item.outboundPreview ? (
                    <div className="mt-0.5 text-[11px] text-desk-teal">
                      回复：{item.outboundPreview}
                    </div>
                  ) : null}
                  {item.diagnostic || item.errorCode ? (
                    <div className="mt-0.5 text-[11px] text-desk-ink-3">
                      {item.errorCode ? `[${item.errorCode}] ` : ""}
                      {item.diagnostic ?? ""}
                    </div>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-desk-line bg-desk-surface p-4">
          <PanelHead title="不可变审计流水" />
          <div className="mt-3 space-y-2">
            {!snapshot || snapshot.recentAudits.length === 0 ? (
              <EmptyState title="还没有审计记录" hint="绑定、设置变更与安全拦截事件会在此记录。" />
            ) : (
              [...snapshot.recentAudits].reverse().map((item) => (
                <div
                  key={item.id}
                  className="rounded-xl border border-desk-line p-2.5 text-[12px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] text-desk-ink-2">
                      {item.kind}
                    </span>
                    <span className="text-[11px] text-desk-ink-3">
                      {formatShortDateTime(item.createdAt)}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-desk-ink">
                    {item.summary}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
