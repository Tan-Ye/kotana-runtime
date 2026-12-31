import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Edit3,
  Monitor,
  Play,
  RefreshCw,
  Save,
  ScanSearch,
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
  GUI_ACTION_KIND_LABELS,
  GUI_ACTION_KIND_ORDER,
  GUI_ALLOWED_HOTKEYS_T2,
  GUI_APPROVAL_TIMEOUT_MAX_MS,
  GUI_APPROVAL_TIMEOUT_MIN_MS,
  GUI_GRANT_HEALTH_LABELS,
  GUI_MAX_ACTIONS_PER_MINUTE_MAX,
  GUI_MAX_ACTIONS_PER_MINUTE_MIN,
  GUI_MAX_CONSECUTIVE_FAILURES_MAX,
  GUI_MAX_CONSECUTIVE_FAILURES_MIN,
  GUI_MAX_TEXT_LENGTH_MAX,
  GUI_MAX_TEXT_LENGTH_MIN,
  GUI_RECEIPT_STATUS_LABELS,
  GUI_SUBMIT_KEYS_T3,
  formatGuiRegionsText,
  parseGuiPointInput,
  parseGuiRegionsInput,
  parseStrictIntegerInput,
  validateGuiSettingsPatch,
} from "@/lib/observer-helpers";
import type {
  AddGuiGrantInputView,
  DesktopListWindowsFilterView,
  DesktopListWindowsResultView,
  DesktopOperatorPreflightResultView,
  DesktopOperatorSettingsView,
  DesktopOperatorSnapshotView,
  DesktopWindowInfoView,
  GuiActionKindView,
  GuiActionReceiptStatusView,
  GuiActionReceiptView,
  GuiActionView,
  GuiAuditRecordView,
  GuiCoordinateSpaceView,
  GuiGrantHealthView,
  GuiMouseButtonView,
  GuiWriteGrantView,
  PreflightGuiGrantOptionsView,
  UpdateDesktopOperatorSettingsInputView,
  UpdateGuiGrantPatchView,
} from "@/lib/types";

/** 受控操作页签依赖的操作面（全部经 Tauri 白名单转发）。 */
export interface ObserverGuiActions {
  readonly listDesktopWindows: (
    filter?: DesktopListWindowsFilterView,
  ) => Promise<DesktopListWindowsResultView>;
  readonly getGui: () => Promise<DesktopOperatorSnapshotView>;
  readonly updateGuiSettings: (
    patch: UpdateDesktopOperatorSettingsInputView,
  ) => Promise<DesktopOperatorSettingsView>;
  readonly addGuiGrant: (
    input: AddGuiGrantInputView,
  ) => Promise<GuiWriteGrantView>;
  readonly updateGuiGrant: (
    grantId: string,
    patch: UpdateGuiGrantPatchView,
    confirm?: boolean,
  ) => Promise<GuiWriteGrantView>;
  readonly removeGuiGrant: (
    grantId: string,
  ) => Promise<{ readonly removed: boolean }>;
  readonly preflightGuiGrant: (
    grantId: string,
    options?: PreflightGuiGrantOptionsView,
  ) => Promise<DesktopOperatorPreflightResultView>;
  readonly executeGuiAction: (
    grantId: string,
    action: GuiActionView,
    confirm?: boolean,
  ) => Promise<GuiActionReceiptView>;
  readonly listGuiReceipts: (options?: {
    readonly grantId?: string;
    readonly status?: GuiActionReceiptStatusView;
    readonly limit?: number;
  }) => Promise<readonly GuiActionReceiptView[]>;
  readonly listGuiAudits: (
    limit?: number,
  ) => Promise<readonly GuiAuditRecordView[]>;
  readonly refreshApprovals: () => Promise<unknown>;
}

const DEFAULT_GRANT_ACTIONS: readonly GuiActionKindView[] = [
  "click",
  "type_text",
  "hotkey",
];

/**
 * 开发者观测层第 10 页签：受控桌面操作许可、预检、试操作与回执审计面板。
 *
 * 硬边界：
 * - 与只读桌面感知权限完全解耦；
 * - 默认总开关关闭、默认零许可、默认严格要求目标窗口在前台；
 * - 新增许可强制点选三元组并二次确认，T2/T3 试操作联动右上角审批收件箱且不锁死主交互。
 */
export function GuiOperatorTab({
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
  readonly actions: ObserverGuiActions;
}) {
  const [snapshot, setSnapshot] = useState<DesktopOperatorSnapshotView | null>(
    null,
  );
  const [loading, setLoading] = useState(true);

  // 全局设置草稿
  const [enabled, setEnabled] = useState(false);
  const [allowChatProposals, setAllowChatProposals] = useState(false);
  const [captureFrameFingerprints, setCaptureFrameFingerprints] =
    useState(true);
  const [maxActionsPerMinute, setMaxActionsPerMinute] = useState("12");
  const [maxConsecutiveFailures, setMaxConsecutiveFailures] = useState("3");
  const [maxTextLength, setMaxTextLength] = useState("500");
  const [approvalTimeoutMs, setApprovalTimeoutMs] = useState("120000");
  const [settingsDirty, setSettingsDirty] = useState(false);
  const settingsInitializedRef = useRef(false);
  const receiptQuerySeqRef = useRef(0);
  const approvalRefreshTimerRef = useRef<number | null>(null);

  // 只读扫描候选窗口
  const [scanProcessName, setScanProcessName] = useState("");
  const [scanTitleContains, setScanTitleContains] = useState("");
  const [candidates, setCandidates] = useState<readonly DesktopWindowInfoView[]>(
    [],
  );
  const [scannedOnce, setScannedOnce] = useState(false);

  // 新增操作许可表单
  const [selectedWindow, setSelectedWindow] =
    useState<DesktopWindowInfoView | null>(null);
  const [grantLabel, setGrantLabel] = useState("");
  const [grantCoordinateSpace, setGrantCoordinateSpace] =
    useState<GuiCoordinateSpaceView>("client");
  const [grantActions, setGrantActions] = useState<readonly GuiActionKindView[]>(
    DEFAULT_GRANT_ACTIONS,
  );
  const [grantRegionUnit, setGrantRegionUnit] = useState<
    "normalized" | "pixels"
  >("normalized");
  const [grantRegionsRaw, setGrantRegionsRaw] = useState(
    "0.33,0.75,0.65,0.22",
  );
  const [grantObserverBindingId, setGrantObserverBindingId] = useState("");
  const [grantAllowActivate, setGrantAllowActivate] = useState(false);
  const [grantConfirmed, setGrantConfirmed] = useState(false);

  // 许可列表内联状态：预检结果 / 编辑表单 / 解除熔断与移除确认
  const [preflightPointRaw, setPreflightPointRaw] = useState<
    Readonly<Record<string, string>>
  >({});
  const [preflightResults, setPreflightResults] = useState<
    Readonly<Record<string, DesktopOperatorPreflightResultView>>
  >({});
  const [editingGrantId, setEditingGrantId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState("");
  const [editCoordinateSpace, setEditCoordinateSpace] =
    useState<GuiCoordinateSpaceView>("client");
  const [editActions, setEditActions] = useState<readonly GuiActionKindView[]>(
    [],
  );
  const [editRegionUnit, setEditRegionUnit] = useState<"normalized" | "pixels">(
    "normalized",
  );
  const [editRegionsRaw, setEditRegionsRaw] = useState("");
  const [editObserverBindingId, setEditObserverBindingId] = useState("");
  const [editAllowActivate, setEditAllowActivate] = useState(false);
  const [editAllowActivateConfirm, setEditAllowActivateConfirm] =
    useState(false);
  const [resetCircuitConfirmId, setResetCircuitConfirmId] = useState<
    string | null
  >(null);
  const [removeConfirmId, setRemoveConfirmId] = useState<string | null>(null);

  // T1 / T2 / T3 受控试操作表单（审批等待期间不锁死主交互）
  const [actionGrantId, setActionGrantId] = useState("");
  const [actionKind, setActionKind] = useState<GuiActionKindView>("click");
  const [actionPointUnit, setActionPointUnit] = useState<
    "normalized" | "pixels"
  >("normalized");
  const [actionPointRaw, setActionPointRaw] = useState("0.60,0.85");
  const [actionButton, setActionButton] = useState<GuiMouseButtonView>("left");
  const [actionClickCount, setActionClickCount] = useState<1 | 2>(1);
  const [actionDeltaY, setActionDeltaY] = useState("-120");
  const [actionDeltaX, setActionDeltaX] = useState("0");
  const [actionText, setActionText] = useState("");
  const [actionHotkeyMode, setActionHotkeyMode] = useState<
    "preset" | "custom"
  >("preset");
  const [actionHotkeyPreset, setActionHotkeyPreset] =
    useState<string>("ctrl+a");
  const [actionHotkeyCustom, setActionHotkeyCustom] = useState("");
  const [actionSubmitKey, setActionSubmitKey] = useState<string>("enter");
  const [actionIntentSummary, setActionIntentSummary] = useState("");
  const [actionT1Confirmed, setActionT1Confirmed] = useState(false);
  const [actionPendingText, setActionPendingText] = useState<string | null>(
    null,
  );
  const [actionRunning, setActionRunning] = useState(false);
  const [latestReceipt, setLatestReceipt] =
    useState<GuiActionReceiptView | null>(null);

  // 回执与审计筛选
  const [receiptFilterGrantId, setReceiptFilterGrantId] = useState("");
  const [receiptFilterStatus, setReceiptFilterStatus] = useState("");
  const [filteredReceipts, setFilteredReceipts] = useState<
    readonly GuiActionReceiptView[] | null
  >(null);
  const [audits, setAudits] = useState<readonly GuiAuditRecordView[]>([]);

  const applySettings = useCallback((settings: DesktopOperatorSettingsView) => {
    setEnabled(settings.enabled);
    setAllowChatProposals(settings.allowChatProposals);
    setCaptureFrameFingerprints(settings.captureFrameFingerprints);
    setMaxActionsPerMinute(String(settings.maxActionsPerMinute));
    setMaxConsecutiveFailures(String(settings.maxConsecutiveFailures));
    setMaxTextLength(String(settings.maxTextLength));
    setApprovalTimeoutMs(String(settings.approvalTimeoutMs));
    setSettingsDirty(false);
    settingsInitializedRef.current = true;
  }, []);

  const loadSnapshot = useCallback(
    async (options?: { readonly forceSettings?: boolean }) => {
      setLoading(true);
      try {
        const [next, nextAudits] = await Promise.all([
          actions.getGui(),
          actions.listGuiAudits(50),
        ]);
        setSnapshot(next);
        setAudits(nextAudits);
        if (options?.forceSettings || !settingsInitializedRef.current) {
          applySettings(next.settings);
        }
        setActionGrantId((prev) => {
          if (prev && next.grants.some((g) => g.id === prev)) return prev;
          return next.grants[0]?.id ?? "";
        });
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setLoading(false);
      }
    },
    [actions, applySettings, setError],
  );

  useEffect(() => {
    void loadSnapshot({ forceSettings: true });
    return () => {
      if (approvalRefreshTimerRef.current !== null) {
        window.clearTimeout(approvalRefreshTimerRef.current);
        approvalRefreshTimerRef.current = null;
      }
    };
  }, [loadSnapshot]);

  const queryReceipts = useCallback(
    async (grantId: string, status: string) => {
      const seq = (receiptQuerySeqRef.current += 1);
      if (!grantId && !status) {
        setFilteredReceipts(null);
        return;
      }
      try {
        const list = await actions.listGuiReceipts({
          ...(grantId ? { grantId } : {}),
          ...(status
            ? { status: status as GuiActionReceiptStatusView }
            : {}),
          limit: 50,
        });
        if (receiptQuerySeqRef.current === seq) {
          setFilteredReceipts([...list].reverse());
        }
      } catch (cause) {
        if (receiptQuerySeqRef.current === seq) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      }
    },
    [actions, setError],
  );

  useEffect(() => {
    void queryReceipts(receiptFilterGrantId, receiptFilterStatus);
  }, [queryReceipts, receiptFilterGrantId, receiptFilterStatus]);

  async function saveSettings(): Promise<void> {
    const patch: UpdateDesktopOperatorSettingsInputView = {
      enabled,
      allowChatProposals,
      captureFrameFingerprints,
      maxActionsPerMinute: parseStrictIntegerInput(maxActionsPerMinute),
      maxConsecutiveFailures: parseStrictIntegerInput(maxConsecutiveFailures),
      maxTextLength: parseStrictIntegerInput(maxTextLength),
      approvalTimeoutMs: parseStrictIntegerInput(approvalTimeoutMs),
    };
    const verdict = validateGuiSettingsPatch(patch);
    if (!verdict.ok) {
      setError(verdict.error);
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await actions.updateGuiSettings(patch);
      applySettings(saved);
      await loadSnapshot({ forceSettings: true });
      setNotice("受控操作设置已保存。");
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
      setNotice(`只读扫描完成：发现 ${result.total} 个可见顶层窗口（零截图）。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  function pickCandidate(win: DesktopWindowInfoView): void {
    setSelectedWindow(win);
    setGrantConfirmed(false);
    if (!grantLabel.trim()) {
      const fallback =
        win.title.trim() || win.processName.replace(/\.exe$/iu, "");
      setGrantLabel(fallback.slice(0, 24));
    }
  }

  function toggleActionInList(
    current: readonly GuiActionKindView[],
    kind: GuiActionKindView,
  ): readonly GuiActionKindView[] {
    return current.includes(kind)
      ? current.filter((item) => item !== kind)
      : [...current, kind];
  }

  async function submitGrant(): Promise<void> {
    if (!selectedWindow) {
      setError("请先扫描并点选一个候选窗口以获取强绑定三元组。");
      return;
    }
    const label = grantLabel.trim();
    if (!label) {
      setError("请输入操作许可标签。");
      return;
    }
    if (grantActions.length === 0) {
      setError("至少需要勾选一种允许动作。");
      return;
    }
    const regionsCheck = parseGuiRegionsInput(grantRegionsRaw, grantRegionUnit);
    if (!regionsCheck.ok) {
      setError(regionsCheck.error);
      return;
    }
    if (!grantConfirmed) {
      setError("新增操作许可前必须勾选二次确认，核对目标并非私人账号窗口。");
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await actions.addGuiGrant({
        label,
        target: {
          hwnd: selectedWindow.hwnd,
          pid: selectedWindow.pid,
          processStartTime: selectedWindow.processStartTime,
        },
        allowedActions: grantActions,
        allowedRegions: regionsCheck.regions,
        coordinateSpace: grantCoordinateSpace,
        allowActivate: grantAllowActivate,
        ...(grantObserverBindingId.trim()
          ? { observerBindingId: grantObserverBindingId.trim() }
          : {}),
        confirm: true,
      });
      setGrantConfirmed(false);
      setGrantLabel("");
      setGrantObserverBindingId("");
      setGrantAllowActivate(false);
      setSelectedWindow(null);
      await loadSnapshot();
      setNotice(`已添加操作许可：${created.label}（${created.target.hwnd}）。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  function startEditGrant(grant: GuiWriteGrantView): void {
    setEditingGrantId(grant.id);
    setEditLabel(grant.label);
    setEditCoordinateSpace(grant.coordinateSpace);
    setEditActions([...grant.allowedActions]);
    const unit = grant.allowedRegions[0]?.unit ?? "normalized";
    setEditRegionUnit(unit);
    setEditRegionsRaw(formatGuiRegionsText(grant.allowedRegions));
    setEditObserverBindingId(grant.observerBindingId ?? "");
    setEditAllowActivate(grant.allowActivate);
    setEditAllowActivateConfirm(false);
  }

  async function saveEditGrant(grant: GuiWriteGrantView): Promise<void> {
    const label = editLabel.trim();
    if (!label) {
      setError("操作许可标签不能为空。");
      return;
    }
    if (editActions.length === 0) {
      setError("至少需要保留一种允许动作。");
      return;
    }
    const regionsCheck = parseGuiRegionsInput(editRegionsRaw, editRegionUnit);
    if (!regionsCheck.ok) {
      setError(regionsCheck.error);
      return;
    }
    const enablingActivate = editAllowActivate && !grant.allowActivate;
    if (enablingActivate && !editAllowActivateConfirm) {
      setError("开启「允许置前激活」必须显式勾选二次确认。");
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.updateGuiGrant(
        grant.id,
        {
          label,
          coordinateSpace: editCoordinateSpace,
          allowedActions: editActions,
          allowedRegions: regionsCheck.regions,
          allowActivate: editAllowActivate,
          observerBindingId: editObserverBindingId.trim() || null,
        },
        enablingActivate ? true : undefined,
      );
      setEditingGrantId(null);
      await loadSnapshot();
      setNotice(`已更新操作许可：${label}。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function toggleGrantEnabled(
    grant: GuiWriteGrantView,
    confirmResetCircuit = false,
  ): Promise<void> {
    if (!grant.enabled && grant.health === "binding_mismatch") {
      setError("身份失配的操作许可禁止原地启用，请移除后重新扫描创建。");
      return;
    }
    const resettingCircuit = !grant.enabled && grant.health === "circuit_open";
    if (resettingCircuit && !confirmResetCircuit) {
      setResetCircuitConfirmId(grant.id);
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.updateGuiGrant(
        grant.id,
        { enabled: !grant.enabled },
        resettingCircuit ? true : undefined,
      );
      setResetCircuitConfirmId(null);
      await loadSnapshot();
      setNotice(
        grant.enabled
          ? `已停用操作许可：${grant.label}。`
          : resettingCircuit
            ? `已解除熔断并重新启用：${grant.label}。`
            : `已启用操作许可：${grant.label}。`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function confirmRemoveGrant(grant: GuiWriteGrantView): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.removeGuiGrant(grant.id);
      setRemoveConfirmId(null);
      if (editingGrantId === grant.id) setEditingGrantId(null);
      await loadSnapshot();
      setNotice(`已移除操作许可：${grant.label}。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function runPreflight(grant: GuiWriteGrantView): Promise<void> {
    const rawPoint = (preflightPointRaw[grant.id] ?? "").trim();
    const unit = grant.allowedRegions[0]?.unit ?? "normalized";
    let pointOption: PreflightGuiGrantOptionsView["point"] | undefined;
    if (rawPoint) {
      const parsed = parseGuiPointInput(rawPoint, unit);
      if (!parsed.ok) {
        setError(`预检坐标无效：${parsed.error}`);
        return;
      }
      pointOption = parsed.point;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await actions.preflightGuiGrant(grant.id, {
        coordinateSpace: grant.coordinateSpace,
        ...(pointOption === undefined ? {} : { point: pointOption }),
      });
      setPreflightResults((prev) => ({ ...prev, [grant.id]: res }));
      await loadSnapshot();
      setNotice(
        `T0 预检完成：${grant.label}（${res.operable ? "可操作" : "存在阻塞项"}，前台：${res.isForeground ? "是" : "否"}）。`,
      );
    } catch (cause) {
      await loadSnapshot();
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function runTrialAction(): Promise<void> {
    if (!actionGrantId) {
      setError("请先选择一个操作许可。");
      return;
    }
    const intentTrimmed = actionIntentSummary.trim();
    let action: GuiActionView;

    if (actionKind === "click" || actionKind === "submit_click") {
      const parsed = parseGuiPointInput(actionPointRaw, actionPointUnit);
      if (!parsed.ok) {
        setError(parsed.error);
        return;
      }
      action = {
        kind: actionKind,
        point: parsed.point,
        button: actionButton,
        clickCount: actionClickCount,
        ...(intentTrimmed ? { intentSummary: intentTrimmed } : {}),
      };
    } else if (actionKind === "scroll") {
      const parsed = parseGuiPointInput(actionPointRaw, actionPointUnit);
      if (!parsed.ok) {
        setError(parsed.error);
        return;
      }
      const deltaY = parseStrictIntegerInput(actionDeltaY);
      const deltaX = parseStrictIntegerInput(actionDeltaX);
      if (!Number.isInteger(deltaY) || !Number.isInteger(deltaX)) {
        setError("滚动量 deltaY / deltaX 必须是整数。");
        return;
      }
      if (deltaY === 0 && deltaX === 0) {
        setError("滚动量 deltaY 与 deltaX 不能同时为 0。");
        return;
      }
      action = {
        kind: "scroll",
        point: parsed.point,
        deltaY,
        deltaX,
        ...(intentTrimmed ? { intentSummary: intentTrimmed } : {}),
      };
    } else if (actionKind === "type_text") {
      if (!actionText) {
        setError("请输入要键入的文本。");
        return;
      }
      action = {
        kind: "type_text",
        text: actionText,
        ...(intentTrimmed ? { intentSummary: intentTrimmed } : {}),
      };
    } else if (actionKind === "hotkey") {
      const key =
        actionHotkeyMode === "custom"
          ? actionHotkeyCustom.trim()
          : actionHotkeyPreset;
      if (!key) {
        setError("请输入或选择一个按键名称。");
        return;
      }
      action = {
        kind: "hotkey",
        key,
        ...(intentTrimmed ? { intentSummary: intentTrimmed } : {}),
      };
    } else {
      action = {
        kind: "submit_key",
        key: actionSubmitKey,
        ...(intentTrimmed ? { intentSummary: intentTrimmed } : {}),
      };
    }

    const isT1 = actionKind === "click" || actionKind === "scroll";
    const isApprovalTier = !isT1;
    if (isT1 && !actionT1Confirmed) {
      setError("T1 点击/滚动试操作需要勾选显式确认后才能执行。");
      return;
    }

    setError(null);
    setNotice(null);
    setActionRunning(true);
    if (isApprovalTier) {
      setActionPendingText(
        "已发起审批请求，请查看右上角「等待审批」卡片核对预览并批准或拒绝。",
      );
      if (approvalRefreshTimerRef.current !== null) {
        window.clearTimeout(approvalRefreshTimerRef.current);
      }
      approvalRefreshTimerRef.current = window.setTimeout(() => {
        approvalRefreshTimerRef.current = null;
        void actions.refreshApprovals().catch(() => undefined);
      }, 250);
    }

    try {
      const receipt = await actions.executeGuiAction(
        actionGrantId,
        action,
        isT1 ? actionT1Confirmed : undefined,
      );
      setLatestReceipt(receipt);
      setActionT1Confirmed(false);
      await loadSnapshot();
      await queryReceipts(receiptFilterGrantId, receiptFilterStatus);
      await actions.refreshApprovals().catch(() => undefined);
      setNotice(
        `试操作结束：${GUI_RECEIPT_STATUS_LABELS[receipt.status]}（${receipt.tier} · ${receipt.durationMs}ms）。`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (approvalRefreshTimerRef.current !== null) {
        window.clearTimeout(approvalRefreshTimerRef.current);
        approvalRefreshTimerRef.current = null;
      }
      setActionRunning(false);
      setActionPendingText(null);
    }
  }

  if (loading && !snapshot) {
    return (
      <EmptyState
        title="正在读取受控操作状态…"
        hint="读取操作许可、阈值设置与近期回执流水。"
      />
    );
  }

  const counters = snapshot?.counters;
  const displayedReceipts =
    filteredReceipts ?? [...(snapshot?.recentReceipts ?? [])].reverse();
  const isActionT1 = actionKind === "click" || actionKind === "scroll";
  const isActionT3 =
    actionKind === "submit_key" || actionKind === "submit_click";

  return (
    <div className="space-y-4">
      <NoticeBanner tone="warn">
        安全硬边界：本页与只读「桌面感知」权限完全解耦，默认总开关关闭、默认零操作许可、默认严格要求目标窗口已在前台。
        日常对话不会自主发起点击或发送。所有 T2 / T3 动作须经右上角审批收件箱人工批准，T3 审批通过后还会再次复验窗口三元组、前景与遮挡。
      </NoticeBanner>

      {/* 顶部 4 张状态计数卡片 */}
      <div className="grid gap-3 md:grid-cols-4">
        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <p className="text-[11px] font-medium text-desk-muted">运行状态</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <StatusChip tone={snapshot?.paused ? "bad" : "ok"}>
              {snapshot?.paused ? "已急停" : "就绪"}
            </StatusChip>
            <StatusChip tone={snapshot?.settings.enabled ? "warn" : "neutral"}>
              {snapshot?.settings.enabled ? "总开关已开启" : "总开关已关闭"}
            </StatusChip>
          </div>
          <p className="mt-2 text-[11px] text-desk-muted">
            已登记 {snapshot?.grants.length ?? 0} 个操作许可
          </p>
        </div>

        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <p className="text-[11px] font-medium text-desk-muted">预检与完成</p>
          <p className="mt-1 font-mono text-[18px] font-semibold text-desk-ink">
            {counters?.completed ?? 0}
          </p>
          <p className="mt-1 text-[11px] text-desk-muted">
            T0 预检 {counters?.preflights ?? 0} · 执行失败{" "}
            {counters?.failed ?? 0}
          </p>
        </div>

        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <p className="text-[11px] font-medium text-desk-muted">拦截与限流</p>
          <p className="mt-1 font-mono text-[18px] font-semibold text-desk-ink">
            {counters?.blocked ?? 0}
          </p>
          <p className="mt-1 text-[11px] text-desk-muted">
            审批未过 {counters?.approvalDenied ?? 0} · 速率拦截{" "}
            {counters?.rateLimited ?? 0}
          </p>
        </div>

        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <p className="text-[11px] font-medium text-desk-muted">
            熔断与失配解防
          </p>
          <p className="mt-1 font-mono text-[18px] font-semibold text-desk-ink">
            {(counters?.circuitOpened ?? 0) + (counters?.mismatchDisarmed ?? 0)}
          </p>
          <p className="mt-1 text-[11px] text-desk-muted">
            自动熔断 {counters?.circuitOpened ?? 0} · 失配禁用{" "}
            {counters?.mismatchDisarmed ?? 0} · 对话提案{" "}
            {counters?.chatProposalsQueued ?? 0}/拦截{" "}
            {counters?.chatProposalsBlocked ?? 0}
          </p>
        </div>
      </div>

      {/* 全局门禁与阈值配置 */}
      <div
        className="rounded-2xl border border-desk-line bg-desk-surface p-4"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="全局门禁与限流熔断设置"
          hint={
            settingsDirty
              ? "有未保存修改；点刷新会恢复为已保存值"
              : "默认关闭总开关；修改后立即落盘并生效"
          }
          right={
            <button
              type="button"
              disabled={busy}
              onClick={() => void loadSnapshot({ forceSettings: true })}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 text-[11.5px] text-desk-ink-2 hover:text-desk-ink disabled:opacity-50"
            >
              <RefreshCw className="h-3 w-3" />
              刷新
            </button>
          }
        />

        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <label className="flex items-center gap-2 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[12px] text-desk-ink">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => {
                setEnabled(e.target.checked);
                setSettingsDirty(true);
              }}
            />
            开启受控桌面操作总开关（关闭时拦截所有 T1–T3 写操作）
          </label>
          <label className="flex items-center gap-2 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[12px] text-desk-ink">
            <input
              type="checkbox"
              checked={captureFrameFingerprints}
              onChange={(e) => {
                setCaptureFrameFingerprints(e.target.checked);
                setSettingsDirty(true);
              }}
            />
            记录操作前后帧指纹（仅哈希摘要，不长期保存原图）
          </label>
          <label className="flex items-start gap-2 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[12px] text-desk-ink md:col-span-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={allowChatProposals}
              onChange={(e) => {
                setAllowChatProposals(e.target.checked);
                setSettingsDirty(true);
              }}
            />
            <span>
              允许日常对话提出 T1/T2 操作提案（默认关闭）
              <span className="mt-0.5 block text-[11px] text-desk-muted">
                仅限已许可活跃窗口的点击、滚动、输入文本与编辑导航键；禁止对话提案提交或发送（T3），单轮最多 1 条，每次均需在对话上方审批条或右上角审批收件箱手动批准，绝不自动执行。
              </span>
            </span>
          </label>
        </div>

        <div className="mt-3 grid gap-3 md:grid-cols-4">
          <label className="block space-y-1">
            <span className="text-[11px] text-desk-muted">
              每分钟上限（{GUI_MAX_ACTIONS_PER_MINUTE_MIN}..
              {GUI_MAX_ACTIONS_PER_MINUTE_MAX}）
            </span>
            <input
              type="number"
              min={GUI_MAX_ACTIONS_PER_MINUTE_MIN}
              max={GUI_MAX_ACTIONS_PER_MINUTE_MAX}
              value={maxActionsPerMinute}
              onChange={(e) => {
                setMaxActionsPerMinute(e.target.value);
                setSettingsDirty(true);
              }}
              className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-desk-muted">
              连续失败熔断（{GUI_MAX_CONSECUTIVE_FAILURES_MIN}..
              {GUI_MAX_CONSECUTIVE_FAILURES_MAX}）
            </span>
            <input
              type="number"
              min={GUI_MAX_CONSECUTIVE_FAILURES_MIN}
              max={GUI_MAX_CONSECUTIVE_FAILURES_MAX}
              value={maxConsecutiveFailures}
              onChange={(e) => {
                setMaxConsecutiveFailures(e.target.value);
                setSettingsDirty(true);
              }}
              className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-desk-muted">
              单次文字长度上限（{GUI_MAX_TEXT_LENGTH_MIN}..
              {GUI_MAX_TEXT_LENGTH_MAX}）
            </span>
            <input
              type="number"
              min={GUI_MAX_TEXT_LENGTH_MIN}
              max={GUI_MAX_TEXT_LENGTH_MAX}
              value={maxTextLength}
              onChange={(e) => {
                setMaxTextLength(e.target.value);
                setSettingsDirty(true);
              }}
              className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-desk-muted">
              审批超时 ms（{GUI_APPROVAL_TIMEOUT_MIN_MS}..
              {GUI_APPROVAL_TIMEOUT_MAX_MS}）
            </span>
            <input
              type="number"
              min={GUI_APPROVAL_TIMEOUT_MIN_MS}
              max={GUI_APPROVAL_TIMEOUT_MAX_MS}
              step={5000}
              value={approvalTimeoutMs}
              onChange={(e) => {
                setApprovalTimeoutMs(e.target.value);
                setSettingsDirty(true);
              }}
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

      {/* 新增窗口操作许可 */}
      <div
        className="rounded-2xl border border-desk-line bg-desk-surface p-4"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="扫描窗口并新增操作许可"
          hint="只读枚举顶层窗口元信息（零截图），点选目标三元组并勾选二次确认后落盘"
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
                没有找到匹配的可见顶层窗口。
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
          <div className="mt-4 space-y-3 rounded-xl border border-desk-teal/40 bg-desk-surface-2 p-3.5">
            <p className="font-mono text-[11px] text-desk-ink-2">
              已选三元组：{selectedWindow.hwnd} / pid={selectedWindow.pid} /
              start={selectedWindow.processStartTime}
            </p>
            <div className="grid gap-3 md:grid-cols-3">
              <label className="block space-y-1">
                <span className="text-[11px] text-desk-muted">许可标签</span>
                <input
                  value={grantLabel}
                  onChange={(e) => setGrantLabel(e.target.value)}
                  placeholder="例如：测试小号输入区"
                  className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] text-desk-muted">坐标空间</span>
                <select
                  value={grantCoordinateSpace}
                  onChange={(e) =>
                    setGrantCoordinateSpace(
                      e.target.value as GuiCoordinateSpaceView,
                    )
                  }
                  className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface px-2 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                >
                  <option value="client">客户区（client，默认）</option>
                  <option value="window">整窗口（window）</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] text-desk-muted">
                  关联只读感知 ID（可选，仅对比帧指纹）
                </span>
                <input
                  value={grantObserverBindingId}
                  onChange={(e) => setGrantObserverBindingId(e.target.value)}
                  placeholder="例如 bind-01"
                  className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface px-2.5 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                />
              </label>
            </div>

            <div className="space-y-1.5">
              <span className="text-[11px] text-desk-muted">
                允许动作（至少勾选一项）
              </span>
              <div className="flex flex-wrap gap-2">
                {GUI_ACTION_KIND_ORDER.map((kind) => (
                  <label
                    key={kind}
                    className="flex items-center gap-1.5 rounded-lg border border-desk-line bg-desk-surface px-2.5 py-1 text-[11.5px] text-desk-ink"
                  >
                    <input
                      type="checkbox"
                      checked={grantActions.includes(kind)}
                      onChange={() =>
                        setGrantActions((prev) =>
                          toggleActionInList(prev, kind),
                        )
                      }
                    />
                    {GUI_ACTION_KIND_LABELS[kind]}
                  </label>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-desk-muted">
                  允许操作区域（必填，每行一个 x,y,width,height）
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <select
                    value={grantRegionUnit}
                    onChange={(e) =>
                      setGrantRegionUnit(
                        e.target.value as "normalized" | "pixels",
                      )
                    }
                    className="h-7 rounded-lg border border-desk-line bg-desk-surface px-2 text-[11px] text-desk-ink outline-none focus:border-desk-teal"
                  >
                    <option value="normalized">归一化（0..1）</option>
                    <option value="pixels">像素（整数）</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      setGrantRegionUnit("normalized");
                      setGrantRegionsRaw("0.33,0.75,0.65,0.22");
                    }}
                    className="h-7 rounded-lg border border-desk-line bg-desk-surface px-2 text-[11px] text-desk-ink-2 hover:text-desk-ink"
                  >
                    右下输入区预设
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setGrantRegionUnit("normalized");
                      setGrantRegionsRaw("0.33,0,0.67,1");
                    }}
                    className="h-7 rounded-lg border border-desk-line bg-desk-surface px-2 text-[11px] text-desk-ink-2 hover:text-desk-ink"
                  >
                    右 2/3 聊天区预设
                  </button>
                </div>
              </div>
              <textarea
                rows={2}
                value={grantRegionsRaw}
                onChange={(e) => setGrantRegionsRaw(e.target.value)}
                className="w-full rounded-lg border border-desk-line bg-desk-surface px-2.5 py-1.5 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                placeholder="0.33,0.75,0.65,0.22"
              />
            </div>

            <div className="rounded-lg border border-desk-amber/35 bg-desk-amber-soft px-3 py-2 text-[11.5px] text-desk-ink">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={grantAllowActivate}
                  onChange={(e) => setGrantAllowActivate(e.target.checked)}
                />
                <span>
                  允许主动置前激活窗口（默认关闭；仅置前非最小化窗口，绝不还原最小化窗口）
                </span>
              </label>
              {grantAllowActivate ? (
                <p className="mt-1 text-[11px] text-desk-red">
                  风险提示：开启后执行前会尝试把该窗口切到前台，可能打断你当前操作。
                </p>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <label className="flex items-center gap-2 text-[12px] text-desk-ink">
                <input
                  type="checkbox"
                  checked={grantConfirmed}
                  onChange={(e) => setGrantConfirmed(e.target.checked)}
                />
                我确认该句柄与进程创建时间对应测试窗口，而非私人账号窗口
              </label>
              <button
                type="button"
                disabled={busy || !grantConfirmed}
                onClick={() => void submitGrant()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-desk-teal px-3 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-40"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                确认添加操作许可
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* 已登记操作许可列表 */}
      <div
        className="rounded-2xl border border-desk-line bg-desk-surface p-4"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="已登记操作许可"
          hint="身份失配会自动禁用且禁止原地恢复；连续失败达到阈值会自动熔断"
        />
        {!snapshot || snapshot.grants.length === 0 ? (
          <div className="mt-3">
            <EmptyState
              title="还没有登记操作许可"
              hint="默认零许可。请先在上方扫描窗口并显式确认后添加。"
            />
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            {snapshot.grants.map((grant) => {
              const preflight = preflightResults[grant.id];
              const isEditing = editingGrantId === grant.id;
              return (
                <div
                  key={grant.id}
                  className="rounded-xl border border-desk-line bg-desk-surface-2 p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13px] font-semibold text-desk-ink">
                          {grant.label}
                        </span>
                        <StatusChip tone={grantHealthTone(grant.health)}>
                          {GUI_GRANT_HEALTH_LABELS[grant.health]}
                        </StatusChip>
                        <StatusChip
                          tone={grant.allowActivate ? "warn" : "neutral"}
                        >
                          {grant.allowActivate ? "允许置前" : "严格前台"}
                        </StatusChip>
                        <StatusChip tone={grant.enabled ? "live" : "neutral"}>
                          {grant.enabled ? "已启用" : "已停用"}
                        </StatusChip>
                      </div>
                      <p className="truncate font-mono text-[10.5px] text-desk-muted">
                        {grant.id} · {grant.processNameSnapshot} ·{" "}
                        {grant.target.hwnd} · pid={grant.target.pid} · start=
                        {grant.target.processStartTime} · 空间{" "}
                        {grant.coordinateSpace} · 连续失败{" "}
                        {grant.consecutiveFailures}
                      </p>
                      <p className="text-[11px] text-desk-ink-2">
                        允许动作：
                        {grant.allowedActions
                          .map((k) => GUI_ACTION_KIND_LABELS[k])
                          .join("、")}
                      </p>
                      <p className="font-mono text-[10.5px] text-desk-muted">
                        允许区域：
                        {grant.allowedRegions
                          .map(
                            (r) =>
                              `${r.unit}(${r.x},${r.y},${r.width},${r.height})`,
                          )
                          .join(" ; ")}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <input
                        placeholder={
                          (grant.allowedRegions[0]?.unit ?? "normalized") ===
                          "pixels"
                            ? "像素 x,y"
                            : "归一 x,y"
                        }
                        value={preflightPointRaw[grant.id] ?? ""}
                        onChange={(e) =>
                          setPreflightPointRaw((prev) => ({
                            ...prev,
                            [grant.id]: e.target.value,
                          }))
                        }
                        className="h-7 w-24 rounded-lg border border-desk-line bg-desk-surface px-2 font-mono text-[11px] text-desk-ink outline-none focus:border-desk-teal"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void runPreflight(grant)}
                        className="inline-flex h-7 items-center gap-1 rounded-lg bg-desk-teal px-2.5 text-[11.5px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                      >
                        <Play className="h-3 w-3" />
                        T0 预检
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          isEditing
                            ? setEditingGrantId(null)
                            : startEditGrant(grant)
                        }
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-desk-line bg-desk-surface px-2 text-[11.5px] text-desk-ink-2 hover:text-desk-ink disabled:opacity-50"
                      >
                        <Edit3 className="h-3 w-3" />
                        {isEditing ? "取消" : "编辑"}
                      </button>
                      <button
                        type="button"
                        disabled={
                          busy ||
                          (!grant.enabled &&
                            grant.health === "binding_mismatch")
                        }
                        onClick={() => void toggleGrantEnabled(grant)}
                        className="h-7 rounded-lg border border-desk-line bg-desk-surface px-2 text-[11.5px] text-desk-ink-2 hover:text-desk-ink disabled:opacity-50"
                      >
                        {grant.enabled
                          ? "停用"
                          : grant.health === "circuit_open"
                            ? "解除熔断并启用"
                            : "启用"}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setRemoveConfirmId(grant.id)}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-desk-line bg-desk-surface px-2 text-[11.5px] text-desk-red hover:bg-desk-red-soft disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" />
                        移除
                      </button>
                    </div>
                  </div>

                  {grant.health === "binding_mismatch" ? (
                    <p className="mt-2 flex items-center gap-1.5 text-[11.5px] text-desk-red">
                      <ShieldAlert className="h-3.5 w-3.5" />
                      窗口三元组失配，已自动禁用防串号。禁止原地启用，请移除后重新扫描确认。
                    </p>
                  ) : null}

                  {grant.lastFailureReason ? (
                    <p className="mt-1.5 text-[11px] text-desk-muted">
                      最近异常：{grant.lastFailureReason}
                    </p>
                  ) : null}

                  {resetCircuitConfirmId === grant.id ? (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-desk-amber/40 bg-desk-amber-soft px-3 py-2 text-[11.5px] text-desk-ink">
                      <span>
                        该许可已因连续失败自动熔断，确认已排查原因并解除熔断？
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setResetCircuitConfirmId(null)}
                          className="h-7 rounded-lg border border-desk-line bg-desk-surface px-2 text-[11px] text-desk-ink-2"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void toggleGrantEnabled(grant, true)}
                          className="h-7 rounded-lg bg-desk-teal px-2.5 text-[11px] font-medium text-white disabled:opacity-50"
                        >
                          确认解除熔断并启用
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {removeConfirmId === grant.id ? (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-desk-red/35 bg-desk-red-soft px-3 py-2 text-[11.5px] text-desk-ink">
                      <span>确认移除操作许可「{grant.label}」？移除后需重新扫描确认。</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setRemoveConfirmId(null)}
                          className="h-7 rounded-lg border border-desk-line bg-desk-surface px-2 text-[11px] text-desk-ink-2"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void confirmRemoveGrant(grant)}
                          className="h-7 rounded-lg border border-desk-red/40 bg-desk-surface px-2.5 text-[11px] font-semibold text-desk-red disabled:opacity-50"
                        >
                          确认移除
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {isEditing ? (
                    <div className="mt-3 space-y-2.5 rounded-lg border border-desk-teal/40 bg-desk-surface p-3">
                      <div className="grid gap-2.5 md:grid-cols-3">
                        <label className="block space-y-1">
                          <span className="text-[11px] text-desk-muted">
                            许可标签
                          </span>
                          <input
                            value={editLabel}
                            onChange={(e) => setEditLabel(e.target.value)}
                            className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                          />
                        </label>
                        <label className="block space-y-1">
                          <span className="text-[11px] text-desk-muted">
                            坐标空间
                          </span>
                          <select
                            value={editCoordinateSpace}
                            onChange={(e) =>
                              setEditCoordinateSpace(
                                e.target.value as GuiCoordinateSpaceView,
                              )
                            }
                            className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                          >
                            <option value="client">客户区（client）</option>
                            <option value="window">整窗口（window）</option>
                          </select>
                        </label>
                        <label className="block space-y-1">
                          <span className="text-[11px] text-desk-muted">
                            关联只读感知 ID（留空则清除）
                          </span>
                          <input
                            value={editObserverBindingId}
                            onChange={(e) =>
                              setEditObserverBindingId(e.target.value)
                            }
                            className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                          />
                        </label>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {GUI_ACTION_KIND_ORDER.map((kind) => (
                          <label
                            key={kind}
                            className="flex items-center gap-1.5 rounded-lg border border-desk-line bg-desk-surface-2 px-2 py-1 text-[11px] text-desk-ink"
                          >
                            <input
                              type="checkbox"
                              checked={editActions.includes(kind)}
                              onChange={() =>
                                setEditActions((prev) =>
                                  toggleActionInList(prev, kind),
                                )
                              }
                            />
                            {GUI_ACTION_KIND_LABELS[kind]}
                          </label>
                        ))}
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-desk-muted">
                            允许区域（每行 x,y,width,height，支持 norm: / px: 前缀混合单位）
                          </span>
                          <select
                            value={editRegionUnit}
                            onChange={(e) =>
                              setEditRegionUnit(
                                e.target.value as "normalized" | "pixels",
                              )
                            }
                            className="h-7 rounded-lg border border-desk-line bg-desk-surface-2 px-2 text-[11px] text-desk-ink"
                          >
                            <option value="normalized">归一化（0..1）</option>
                            <option value="pixels">像素（整数）</option>
                          </select>
                        </div>
                        <textarea
                          rows={2}
                          value={editRegionsRaw}
                          onChange={(e) => setEditRegionsRaw(e.target.value)}
                          className="w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 py-1.5 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                        />
                      </div>

                      <div className="space-y-1.5 text-[11.5px] text-desk-ink">
                        <label className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={editAllowActivate}
                            onChange={(e) => {
                              setEditAllowActivate(e.target.checked);
                              setEditAllowActivateConfirm(false);
                            }}
                          />
                          允许主动置前激活窗口（绝不还原最小化窗口）
                        </label>
                        {editAllowActivate && !grant.allowActivate ? (
                          <label className="flex items-center gap-2 text-desk-red">
                            <input
                              type="checkbox"
                              checked={editAllowActivateConfirm}
                              onChange={(e) =>
                                setEditAllowActivateConfirm(e.target.checked)
                              }
                            />
                            我确认允许操作前主动将该窗口置前
                          </label>
                        ) : null}
                      </div>

                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingGrantId(null)}
                          className="h-7 rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 text-[11.5px] text-desk-ink-2"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void saveEditGrant(grant)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg bg-desk-teal px-3 text-[11.5px] font-medium text-white disabled:opacity-50"
                        >
                          <Save className="h-3 w-3" />
                          保存修改
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {preflight ? (
                    <div className="mt-2.5 rounded-lg border border-desk-line bg-desk-surface p-2.5 text-[11.5px]">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusChip tone={preflight.operable ? "ok" : "warn"}>
                          {preflight.operable ? "预检通过" : "存在阻塞"}
                        </StatusChip>
                        <span className="text-desk-ink-2">
                          前台：{preflight.isForeground ? "是" : "否"}
                        </span>
                        {preflight.inAllowedRegion !== undefined ? (
                          <span className="text-desk-ink-2">
                            在允许区域内：
                            {preflight.inAllowedRegion ? "是" : "否"}
                          </span>
                        ) : null}
                        {preflight.occluded !== undefined ? (
                          <span className="text-desk-ink-2">
                            被遮挡：{preflight.occluded ? "是" : "否"}
                          </span>
                        ) : null}
                        <span className="font-mono text-[10.5px] text-desk-muted">
                          {formatShortDateTime(preflight.checkedAt)}
                        </span>
                      </div>
                      {preflight.resolvedPoint ? (
                        <p className="mt-1 font-mono text-[10.5px] text-desk-muted">
                          解析点位：局部({preflight.resolvedPoint.localX},{" "}
                          {preflight.resolvedPoint.localY}) / 屏幕(
                          {preflight.resolvedPoint.screenX},{" "}
                          {preflight.resolvedPoint.screenY})
                        </p>
                      ) : null}
                      {preflight.blockers.length > 0 ? (
                        <p className="mt-1 text-desk-amber">
                          阻塞项：{preflight.blockers.join("、")}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* T1 / T2 / T3 受控试操作区 */}
      <div
        className="rounded-2xl border border-desk-line bg-desk-surface p-4"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="T1 / T2 / T3 受控试操作"
          hint="T1 需显式勾选确认；T2 / T3 自动发起审批，请查看右上角「等待审批」卡片"
        />
        {!snapshot || snapshot.grants.length === 0 ? (
          <p className="mt-3 text-[12px] text-desk-muted">
            还没有可用操作许可。请先登记至少一个窗口许可后再试操作。
          </p>
        ) : (
          <div className="mt-3 space-y-3">
            <div className="grid gap-3 md:grid-cols-3">
              <label className="block space-y-1">
                <span className="text-[11px] text-desk-muted">目标许可</span>
                <select
                  value={actionGrantId}
                  onChange={(e) => setActionGrantId(e.target.value)}
                  className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                >
                  {snapshot.grants.map((grant) => (
                    <option key={grant.id} value={grant.id}>
                      {grant.label}（{grant.target.hwnd}）
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] text-desk-muted">动作类型</span>
                <select
                  value={actionKind}
                  onChange={(e) => {
                    setActionKind(e.target.value as GuiActionKindView);
                    setActionT1Confirmed(false);
                  }}
                  className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                >
                  {GUI_ACTION_KIND_ORDER.map((kind) => (
                    <option key={kind} value={kind}>
                      {GUI_ACTION_KIND_LABELS[kind]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] text-desk-muted">
                  意图说明（可选，会经风控检查）
                </span>
                <input
                  value={actionIntentSummary}
                  onChange={(e) => setActionIntentSummary(e.target.value)}
                  placeholder="例如：聚焦输入框"
                  className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <StatusChip
                tone={isActionT3 ? "bad" : isActionT1 ? "warn" : "live"}
              >
                {isActionT3
                  ? "T3 高风险 · 强制审批与二次复验"
                  : isActionT1
                    ? "T1 · 区域限制与二次确认"
                    : "T2 · 审批收件箱确认"}
              </StatusChip>
              {isActionT3 ? (
                <span className="text-[11.5px] text-desk-red">
                  提交动作永不可豁免审批，且审批通过后会在锁内重新校验三元组、前景与遮挡。
                </span>
              ) : null}
            </div>

            {actionKind === "click" ||
            actionKind === "submit_click" ||
            actionKind === "scroll" ? (
              <div className="grid gap-3 md:grid-cols-4">
                <label className="block space-y-1">
                  <span className="text-[11px] text-desk-muted">坐标单位</span>
                  <select
                    value={actionPointUnit}
                    onChange={(e) =>
                      setActionPointUnit(
                        e.target.value as "normalized" | "pixels",
                      )
                    }
                    className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 text-[12px] text-desk-ink"
                  >
                    <option value="normalized">归一化（0..1）</option>
                    <option value="pixels">像素（整数）</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-desk-muted">点位 x,y</span>
                  <input
                    value={actionPointRaw}
                    onChange={(e) => setActionPointRaw(e.target.value)}
                    className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[12px] text-desk-ink"
                  />
                </label>
                {actionKind === "scroll" ? (
                  <>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-desk-muted">
                        deltaY（负向下滚动）
                      </span>
                      <input
                        type="number"
                        value={actionDeltaY}
                        onChange={(e) => setActionDeltaY(e.target.value)}
                        className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[12px] text-desk-ink"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-desk-muted">
                        deltaX
                      </span>
                      <input
                        type="number"
                        value={actionDeltaX}
                        onChange={(e) => setActionDeltaX(e.target.value)}
                        className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[12px] text-desk-ink"
                      />
                    </label>
                  </>
                ) : (
                  <>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-desk-muted">按键</span>
                      <select
                        value={actionButton}
                        onChange={(e) =>
                          setActionButton(
                            e.target.value as GuiMouseButtonView,
                          )
                        }
                        className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 text-[12px] text-desk-ink"
                      >
                        <option value="left">左键（left）</option>
                        <option value="right">右键（right）</option>
                      </select>
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-desk-muted">次数</span>
                      <select
                        value={actionClickCount}
                        onChange={(e) =>
                          setActionClickCount(
                            Number(e.target.value) === 2 ? 2 : 1,
                          )
                        }
                        className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 text-[12px] text-desk-ink"
                      >
                        <option value={1}>单击</option>
                        <option value={2}>双击</option>
                      </select>
                    </label>
                  </>
                )}
              </div>
            ) : actionKind === "type_text" ? (
              <label className="block space-y-1">
                <span className="text-[11px] text-desk-muted">
                  待输入文字（硬拒换行、控制符与明文凭据；仅使用 Unicode 注入，零剪贴板读写）
                </span>
                <input
                  value={actionText}
                  onChange={(e) => setActionText(e.target.value)}
                  placeholder="输入测试文本"
                  className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                />
              </label>
            ) : actionKind === "hotkey" ? (
              <div className="grid gap-3 md:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-desk-muted">按键来源</span>
                  <select
                    value={actionHotkeyMode}
                    onChange={(e) =>
                      setActionHotkeyMode(
                        e.target.value === "custom" ? "custom" : "preset",
                      )
                    }
                    className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 text-[12px] text-desk-ink"
                  >
                    <option value="preset">T2 白名单按键</option>
                    <option value="custom">自定义输入（用于验证 T4 拦截）</option>
                  </select>
                </label>
                {actionHotkeyMode === "preset" ? (
                  <label className="block space-y-1">
                    <span className="text-[11px] text-desk-muted">
                      允许按键（不含提交键）
                    </span>
                    <select
                      value={actionHotkeyPreset}
                      onChange={(e) => setActionHotkeyPreset(e.target.value)}
                      className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 font-mono text-[12px] text-desk-ink"
                    >
                      {GUI_ALLOWED_HOTKEYS_T2.map((key) => (
                        <option key={key} value={key}>
                          {key}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label className="block space-y-1">
                    <span className="text-[11px] text-desk-muted">
                      自定义按键（危险热键将被 T4 永久阻断）
                    </span>
                    <input
                      value={actionHotkeyCustom}
                      onChange={(e) => setActionHotkeyCustom(e.target.value)}
                      placeholder="例如 alt+f4"
                      className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[12px] text-desk-ink"
                    />
                  </label>
                )}
              </div>
            ) : (
              <label className="block max-w-xs space-y-1">
                <span className="text-[11px] text-desk-muted">
                  T3 提交键（必须人工审批）
                </span>
                <select
                  value={actionSubmitKey}
                  onChange={(e) => setActionSubmitKey(e.target.value)}
                  className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 font-mono text-[12px] text-desk-ink"
                >
                  {GUI_SUBMIT_KEYS_T3.map((key) => (
                    <option key={key} value={key}>
                      {key}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {actionPendingText ? (
              <NoticeBanner tone="warn">{actionPendingText}</NoticeBanner>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {isActionT1 ? (
                <label className="flex items-center gap-2 text-[12px] text-desk-ink">
                  <input
                    type="checkbox"
                    checked={actionT1Confirmed}
                    onChange={(e) => setActionT1Confirmed(e.target.checked)}
                  />
                  我确认向选中的许可窗口执行此次 T1 试操作
                </label>
              ) : (
                <span className="text-[11.5px] text-desk-muted">
                  点击发起后可在右上角审批收件箱批准或拒绝（等待期间仍可切换其他操作）。
                </span>
              )}
              <button
                type="button"
                disabled={
                  actionRunning || (isActionT1 && !actionT1Confirmed)
                }
                onClick={() => void runTrialAction()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-desk-teal px-3 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-45"
              >
                <Play className="h-3.5 w-3.5" />
                {actionRunning
                  ? isActionT1
                    ? "执行中…"
                    : "等待审批中…"
                  : isActionT1
                    ? "确认执行 T1 试操作"
                    : "发起审批并执行"}
              </button>
            </div>

            {latestReceipt ? (
              <div className="rounded-xl border border-desk-line bg-desk-surface-2 p-3 text-[12px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-desk-ink">
                      最近试操作回执
                    </span>
                    <StatusChip tone={receiptStatusTone(latestReceipt.status)}>
                      {GUI_RECEIPT_STATUS_LABELS[latestReceipt.status]}
                    </StatusChip>
                    <StatusChip tone="neutral">{latestReceipt.tier}</StatusChip>
                  </div>
                  <span className="font-mono text-[10.5px] text-desk-muted">
                    {latestReceipt.durationMs}ms ·{" "}
                    {formatShortDateTime(latestReceipt.executedAt)}
                  </span>
                </div>
                <p className="mt-1 text-desk-ink-2">{latestReceipt.summary}</p>
                {latestReceipt.errorMessage ? (
                  <p className="mt-1 text-[11.5px] text-desk-red">
                    原因：{latestReceipt.errorMessage}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* 不可变回执与审计流水 */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead
            title="不可变回执流水"
            hint="按许可与状态筛选，记录审批单号、错误码与前后帧变化"
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <select
              value={receiptFilterGrantId}
              onChange={(e) => setReceiptFilterGrantId(e.target.value)}
              className="h-7 rounded-lg border border-desk-line bg-desk-surface-2 px-2 text-[11.5px] text-desk-ink"
            >
              <option value="">全部许可</option>
              {(snapshot?.grants ?? []).map((grant) => (
                <option key={grant.id} value={grant.id}>
                  {grant.label}
                </option>
              ))}
            </select>
            <select
              value={receiptFilterStatus}
              onChange={(e) => setReceiptFilterStatus(e.target.value)}
              className="h-7 rounded-lg border border-desk-line bg-desk-surface-2 px-2 text-[11.5px] text-desk-ink"
            >
              <option value="">全部状态</option>
              {(
                Object.keys(
                  GUI_RECEIPT_STATUS_LABELS,
                ) as GuiActionReceiptStatusView[]
              ).map((status) => (
                <option key={status} value={status}>
                  {GUI_RECEIPT_STATUS_LABELS[status]}
                </option>
              ))}
            </select>
          </div>
          {displayedReceipts.length === 0 ? (
            <p className="mt-3 text-[12px] text-desk-muted">
              还没有匹配的回执记录。
            </p>
          ) : (
            <div className="mt-3 space-y-2">
              {displayedReceipts.map((rec) => (
                <div
                  key={rec.id}
                  className="rounded-xl border border-desk-line bg-desk-surface-2 p-2.5 text-[11.5px]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-desk-ink">
                        {rec.grantLabel}
                      </span>
                      <StatusChip tone={receiptStatusTone(rec.status)}>
                        {GUI_RECEIPT_STATUS_LABELS[rec.status]}
                      </StatusChip>
                      <StatusChip tone="neutral">{rec.tier}</StatusChip>
                    </div>
                    <span className="font-mono text-[10.5px] text-desk-muted">
                      {rec.durationMs}ms ·{" "}
                      {formatShortDateTime(rec.executedAt)}
                    </span>
                  </div>
                  <p className="mt-1 text-desk-ink-2">{rec.summary}</p>
                  <p className="mt-0.5 font-mono text-[10.5px] text-desk-muted">
                    策略 {rec.focusPolicy}
                    {rec.approvalId ? ` · 审批 ${rec.approvalId}` : ""}
                    {rec.errorCode ? ` · ${rec.errorCode}` : ""}
                    {rec.frameChanged !== undefined
                      ? ` · 帧变化:${rec.frameChanged ? "是" : "否"}`
                      : ""}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>

        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead
            title="不可变审计流水"
            hint="设置变更、许可生命周期、预检、阻断与执行结果"
          />
          {audits.length === 0 ? (
            <p className="mt-3 text-[12px] text-desk-muted">
              还没有审计记录。
            </p>
          ) : (
            <div className="mt-3 space-y-1.5">
              {[...audits].reverse().map((audit) => (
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

function grantHealthTone(
  health: GuiGrantHealthView,
): "ok" | "bad" | "warn" | "neutral" {
  switch (health) {
    case "active":
      return "ok";
    case "binding_mismatch":
    case "circuit_open":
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

function receiptStatusTone(
  status: GuiActionReceiptStatusView,
): "ok" | "warn" | "bad" | "neutral" {
  switch (status) {
    case "completed":
      return "ok";
    case "blocked_t4":
    case "blocked_credential":
    case "binding_mismatch":
    case "failed":
    case "blocked_reverify_failed":
      return "bad";
    case "blocked_paused":
    case "blocked_disabled":
    case "blocked_grant_disabled":
    case "blocked_action_not_allowed":
    case "blocked_confirm_required":
    case "blocked_rate_limited":
    case "approval_rejected":
    case "approval_expired":
      return "warn";
    default:
      return "neutral";
  }
}
