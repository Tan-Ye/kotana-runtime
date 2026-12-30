import { useCallback, useEffect, useState } from "react";
import {
  FolderPlus,
  Image as ImageIcon,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  Volume2,
} from "lucide-react";
import { EmptyState, PanelHead, StatusChip } from "@/components/desk-ui";
import { formatShortDateTime } from "@/lib/format";
import {
  BODY_CAPABILITY_LABELS,
  BODY_RECEIPT_STATUS_LABELS,
  MEDIA_MODE_LABELS,
} from "@/lib/observer-helpers";
import type {
  AddBodyRootInputView,
  BodyActionReceiptView,
  BodyAuthorizedRootView,
  BodyCapabilityKeyView,
  BodyGrantPermissionView,
  InspectMediaInputView,
  MediaObservationRecordView,
  MultimodalBodySettingsView,
  MultimodalBodySnapshotView,
  UpdateMultimodalBodySettingsInputView,
} from "@/lib/types";

/** 多模态与受控空间页签所需操作面。 */
export interface ObserverMultimodalActions {
  readonly getMultimodal: () => Promise<MultimodalBodySnapshotView>;
  readonly updateMultimodalSettings: (
    patch: UpdateMultimodalBodySettingsInputView,
  ) => Promise<MultimodalBodySettingsView>;
  readonly inspectImage: (
    input: InspectMediaInputView,
  ) => Promise<MediaObservationRecordView>;
  readonly inspectAudio: (
    input: InspectMediaInputView,
  ) => Promise<MediaObservationRecordView>;
  readonly addBodyRoot: (
    input: AddBodyRootInputView,
  ) => Promise<BodyAuthorizedRootView>;
  readonly removeBodyRoot: (
    rootId: string,
  ) => Promise<{ readonly removed: boolean }>;
  readonly executeBodyAction: (
    action: Readonly<Record<string, unknown>>,
    confirm: boolean,
  ) => Promise<BodyActionReceiptView>;
}

const CAPABILITY_ORDER: readonly BodyCapabilityKeyView[] = [
  "workspace_read",
  "workspace_write",
  "host_open_url",
  "host_launch_app",
  "speech_tts",
];

/** 开发者观测层第 7 页签：多模态感知与受控电脑空间。 */
export function MultimodalTab({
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
  readonly actions: ObserverMultimodalActions;
}) {
  const [snapshot, setSnapshot] = useState<MultimodalBodySnapshotView | null>(
    null,
  );
  const [bodyEnabled, setBodyEnabled] = useState(false);
  const [visionOutbound, setVisionOutbound] = useState(true);
  const [audioOutbound, setAudioOutbound] = useState(false);
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const [caps, setCaps] = useState<Record<BodyCapabilityKeyView, boolean>>({
    workspace_read: false,
    workspace_write: false,
    host_open_url: false,
    host_launch_app: false,
    speech_tts: false,
  });

  const [rootPath, setRootPath] = useState("");
  const [rootLabel, setRootLabel] = useState("");
  const [rootPermission, setRootPermission] =
    useState<BodyGrantPermissionView>("read");
  const [speakText, setSpeakText] = useState("");

  const applySnapshot = useCallback((next: MultimodalBodySnapshotView) => {
    setSnapshot(next);
    setBodyEnabled(next.settings.bodyEnabled);
    setVisionOutbound(next.settings.visionOutboundEnabled);
    setAudioOutbound(next.settings.audioOutboundEnabled);
    setTtsEnabled(next.settings.ttsEnabled);
    setCaps({ ...next.settings.capabilities });
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const next = await actions.getMultimodal();
      applySnapshot(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [actions, applySnapshot, setError]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveSettings = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.updateMultimodalSettings({
        bodyEnabled,
        visionOutboundEnabled: visionOutbound,
        audioOutboundEnabled: audioOutbound,
        ttsEnabled,
        capabilities: caps,
      });
      await loadAll();
      setNotice("多模态与受控空间设置已保存。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleAddRoot = async () => {
    if (!rootPath.trim() || !rootLabel.trim()) {
      setError("请填写目录名称与绝对路径。");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.addBodyRoot({
        path: rootPath.trim(),
        label: rootLabel.trim(),
        permission: rootPermission,
        confirm: true,
      });
      setRootPath("");
      setRootLabel("");
      await loadAll();
      setNotice("已登记受控开放目录。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveRoot = async (rootId: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.removeBodyRoot(rootId);
      await loadAll();
      setNotice("已移除开放目录。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleSpeakTest = async () => {
    if (!speakText.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const receipt = await actions.executeBodyAction(
        { kind: "speech.speak", text: speakText.trim() },
        false,
      );
      await loadAll();
      setNotice(receipt.summary);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-desk-line bg-desk-card p-4">
        <PanelHead
          title="多模态感知与受控电脑空间"
          hint="默认关闭全部写入与外部操作；仅本地图片与音频绝不外发。"
          right={
            <div className="flex items-center gap-2">
              <StatusChip tone={snapshot?.paused ? "warn" : "ok"}>
                {snapshot?.paused ? "急停暂停中" : "运行正常"}
              </StatusChip>
              <button
                type="button"
                disabled={busy}
                onClick={() => void loadAll()}
                className="inline-flex items-center gap-1 rounded-lg border border-desk-line bg-desk-soft px-2.5 py-1 text-xs text-desk-ink hover:bg-desk-card"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                刷新
              </button>
            </div>
          }
        />

        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <div className="rounded-lg border border-desk-line bg-desk-soft/40 p-3 space-y-2">
            <div className="text-xs font-medium text-desk-ink">
              总开关与隐私边界
            </div>
            <label className="flex items-center gap-2 text-xs text-desk-sub">
              <input
                type="checkbox"
                checked={bodyEnabled}
                onChange={(e) => setBodyEnabled(e.target.checked)}
              />
              开启受控电脑空间操作
            </label>
            <label className="flex items-center gap-2 text-xs text-desk-sub">
              <input
                type="checkbox"
                checked={visionOutbound}
                onChange={(e) => setVisionOutbound(e.target.checked)}
              />
              允许非仅本地图片发往视觉模型分析
            </label>
            <label className="flex items-center gap-2 text-xs text-desk-sub">
              <input
                type="checkbox"
                checked={audioOutbound}
                onChange={(e) => setAudioOutbound(e.target.checked)}
              />
              允许非仅本地音频发往语音转写
            </label>
            <label className="flex items-center gap-2 text-xs text-desk-sub">
              <input
                type="checkbox"
                checked={ttsEnabled}
                onChange={(e) => setTtsEnabled(e.target.checked)}
              />
              允许本地语音朗读（当前引擎：
              {snapshot?.ttsAvailable ? "可用" : "不可用"}；语音转写：
              {snapshot?.sttAvailable ? "可用" : "未接入"}）
            </label>
          </div>

          <div className="rounded-lg border border-desk-line bg-desk-soft/40 p-3 space-y-2">
            <div className="text-xs font-medium text-desk-ink">
              细粒度能力许可
            </div>
            {CAPABILITY_ORDER.map((key) => (
              <label
                key={key}
                className="flex items-center gap-2 text-xs text-desk-sub"
              >
                <input
                  type="checkbox"
                  checked={caps[key]}
                  onChange={(e) =>
                    setCaps((prev) => ({ ...prev, [key]: e.target.checked }))
                  }
                />
                {BODY_CAPABILITY_LABELS[key] ?? key}
              </label>
            ))}
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSaveSettings()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-desk-accent/40 bg-desk-accent/15 px-3 py-1.5 text-xs font-medium text-desk-accent hover:bg-desk-accent/25"
          >
            <Save className="h-3.5 w-3.5" />
            保存设置
          </button>
          <div className="ml-auto flex items-center gap-2">
            <input
              value={speakText}
              onChange={(e) => setSpeakText(e.target.value)}
              placeholder="输入测试朗读短句"
              className="w-48 rounded-lg border border-desk-line bg-desk-soft px-2.5 py-1 text-xs text-desk-ink"
            />
            <button
              type="button"
              disabled={busy || !speakText.trim()}
              onClick={() => void handleSpeakTest()}
              className="inline-flex items-center gap-1 rounded-lg border border-desk-line bg-desk-soft px-2.5 py-1 text-xs text-desk-ink hover:bg-desk-card disabled:opacity-50"
            >
              <Volume2 className="h-3.5 w-3.5" />
              朗读测试
            </button>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-desk-line bg-desk-card p-4">
        <PanelHead
          title="受控开放目录"
          hint="硬拒绝系统目录、盘符根目录与凭据目录；写文件仅支持 .md / .txt 且不覆盖旧文件。"
        />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            value={rootLabel}
            onChange={(e) => setRootLabel(e.target.value)}
            placeholder="目录名称（如 学习笔记）"
            className="w-44 rounded-lg border border-desk-line bg-desk-soft px-2.5 py-1.5 text-xs text-desk-ink"
          />
          <input
            value={rootPath}
            onChange={(e) => setRootPath(e.target.value)}
            placeholder="绝对路径（如 D:\Notes）"
            className="min-w-[220px] flex-1 rounded-lg border border-desk-line bg-desk-soft px-2.5 py-1.5 text-xs text-desk-ink"
          />
          <select
            value={rootPermission}
            onChange={(e) =>
              setRootPermission(
                e.target.value === "read_write" ? "read_write" : "read",
              )
            }
            className="rounded-lg border border-desk-line bg-desk-soft px-2 py-1.5 text-xs text-desk-ink"
          >
            <option value="read">只读</option>
            <option value="read_write">读写（仅新建笔记）</option>
          </select>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleAddRoot()}
            className="inline-flex items-center gap-1 rounded-lg border border-desk-accent/40 bg-desk-accent/15 px-3 py-1.5 text-xs font-medium text-desk-accent"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            确认登记
          </button>
        </div>

        <div className="mt-3 space-y-2">
          {!snapshot || snapshot.settings.authorizedRoots.length === 0 ? (
            <EmptyState
              title="还没有登记受控开放目录"
              hint="未开放任何本机目录时，Kotana 只能访问自己的个人空间。"
            />
          ) : (
            snapshot.settings.authorizedRoots.map((root) => (
              <div
                key={root.id}
                className="flex items-center justify-between rounded-lg border border-desk-line bg-desk-soft/40 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 font-medium text-desk-ink">
                    <span>{root.label}</span>
                    <StatusChip
                      tone={root.permission === "read_write" ? "warn" : "neutral"}
                    >
                      {root.permission === "read_write" ? "读写" : "只读"}
                    </StatusChip>
                  </div>
                  <div className="truncate text-desk-sub">{root.path}</div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRemoveRoot(root.id)}
                  className="inline-flex items-center gap-1 rounded-md border border-desk-line px-2 py-1 text-desk-sub hover:text-desk-ink"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  移除
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-desk-line bg-desk-card p-4">
          <PanelHead title="最近多模态观察" />
          <div className="mt-2 space-y-2">
            {!snapshot || snapshot.recentObservations.length === 0 ? (
              <EmptyState title="还没有多模态观察记录" hint="可从 Pictures 或 Music 目录发起本地解析。" />
            ) : (
              snapshot.recentObservations
                .slice()
                .reverse()
                .map((item) => (
                  <div
                    key={item.id}
                    className="rounded-lg border border-desk-line bg-desk-soft/40 p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 font-medium text-desk-ink">
                        <ImageIcon className="h-3.5 w-3.5" />
                        {item.fileName}
                      </span>
                      <StatusChip tone={item.usedCloudApi ? "live" : "ok"}>
                        {item.usedCloudApi ? "视觉分析" : "仅本地"}
                      </StatusChip>
                    </div>
                    <div className="mt-1 text-desk-sub">
                      {MEDIA_MODE_LABELS[item.mode] ?? item.mode} ·{" "}
                      {formatShortDateTime(item.createdAt)}
                    </div>
                    <div className="mt-1 text-desk-ink/90">{item.summary}</div>
                  </div>
                ))
            )}
          </div>
        </div>

        <div className="rounded-xl border border-desk-line bg-desk-card p-4">
          <PanelHead title="受控操作回执" />
          <div className="mt-2 space-y-2">
            {!snapshot || snapshot.recentReceipts.length === 0 ? (
              <EmptyState title="还没有受控操作回执" hint="所有读写、打开链接与朗读都会记录回执。" />
            ) : (
              snapshot.recentReceipts
                .slice()
                .reverse()
                .map((rcp) => (
                  <div
                    key={rcp.id}
                    className="rounded-lg border border-desk-line bg-desk-soft/40 p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 font-medium text-desk-ink">
                        <ShieldCheck className="h-3.5 w-3.5" />
                        {rcp.actionKind}
                      </span>
                      <StatusChip
                        tone={
                          rcp.status === "completed"
                            ? "ok"
                            : rcp.status === "blocked"
                              ? "warn"
                              : "bad"
                        }
                      >
                        {BODY_RECEIPT_STATUS_LABELS[rcp.status]}
                      </StatusChip>
                    </div>
                    <div className="mt-1 text-desk-sub">
                      {rcp.targetSummary} · {formatShortDateTime(rcp.at)}
                    </div>
                    <div className="mt-1 text-desk-ink/90">{rcp.summary}</div>
                  </div>
                ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
