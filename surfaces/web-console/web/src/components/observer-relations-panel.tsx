import { useCallback, useEffect, useState } from "react";
import { Plus, Save, Send, ShieldAlert, UserPlus } from "lucide-react";
import { EmptyState, PanelHead, StatusChip } from "@/components/desk-ui";
import { formatShortDateTime } from "@/lib/format";
import {
  PERSON_ROLE_LABELS,
  PROACTIVE_CONSENT_LABELS,
  RELATIONSHIP_METRIC_LABELS,
  RELATIONSHIP_METRIC_ORDER,
  formatDndWindow,
} from "@/lib/observer-helpers";
import type {
  CreatePersonInputView,
  CreatePersonResultView,
  ExternalChannel,
  PersonDetailSnapshotView,
  PersonProfileView,
  ProactiveConsentStatus,
  ProactiveOutreachPreviewView,
  ProactiveOutreachSendResultView,
  RelationshipAuditRecordView,
  SocialSettingsView,
  UpdatePersonInputView,
  UpdateSocialSettingsInputView,
} from "@/lib/types";

/** 人际与社交页签所需的操作面。 */
export interface ObserverRelationsActions {
  readonly listRelations: () => Promise<readonly PersonProfileView[]>;
  readonly getRelationDetail: (
    personId: string,
    interactionLimit?: number,
  ) => Promise<PersonDetailSnapshotView>;
  readonly getRelationsSettings: () => Promise<SocialSettingsView>;
  readonly updateRelationsSettings: (
    patch: UpdateSocialSettingsInputView,
  ) => Promise<SocialSettingsView>;
  readonly listRelationsAudits: (options?: {
    readonly personId?: string;
    readonly limit?: number;
  }) => Promise<readonly RelationshipAuditRecordView[]>;
  readonly createRelationPerson: (
    input: CreatePersonInputView,
  ) => Promise<CreatePersonResultView>;
  readonly updateRelationPerson: (
    input: UpdatePersonInputView,
  ) => Promise<PersonProfileView>;
  readonly setRelationConsent: (
    personId: string,
    consent: ProactiveConsentStatus,
    note?: string,
  ) => Promise<PersonProfileView>;
  readonly setRelationStopChat: (
    personId: string,
    active: boolean,
    options?: { readonly durationMs?: number | null; readonly reason?: string },
  ) => Promise<PersonProfileView>;
  readonly bindRelationIdentity: (
    personId: string,
    channel: ExternalChannel,
    externalId: string,
  ) => Promise<PersonProfileView>;
  readonly previewRelationOutreach: (
    personId: string,
    text: string,
  ) => Promise<ProactiveOutreachPreviewView>;
  readonly sendRelationOutreach: (
    personId: string,
    text: string,
  ) => Promise<ProactiveOutreachSendResultView>;
}

/** 开发者观测层第 5 页签：多维人际关系与主动社交边界。 */
export function RelationsTab({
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
  readonly actions: ObserverRelationsActions;
}) {
  const [profiles, setProfiles] = useState<readonly PersonProfileView[]>([]);
  const [settings, setSettings] = useState<SocialSettingsView | null>(null);
  const [audits, setAudits] = useState<readonly RelationshipAuditRecordView[]>(
    [],
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<PersonDetailSnapshotView | null>(null);

  // 全局设置表单
  const [enabledDraft, setEnabledDraft] = useState(true);
  const [allowExternalDraft, setAllowExternalDraft] = useState(true);
  const [dndEnabledDraft, setDndEnabledDraft] = useState(true);
  const [dndStartDraft, setDndStartDraft] = useState("23");
  const [dndEndDraft, setDndEndDraft] = useState("8");
  const [globalMaxDraft, setGlobalMaxDraft] = useState("5");
  const [personMaxDraft, setPersonMaxDraft] = useState("2");

  // 新增人物表单
  const [newName, setNewName] = useState("");
  const [newQq, setNewQq] = useState("");
  const [newNote, setNewNote] = useState("");

  // 边界与主动联系草稿
  const [boundaryDraft, setBoundaryDraft] = useState("");
  const [outreachText, setOutreachText] = useState("");
  const [preview, setPreview] = useState<ProactiveOutreachPreviewView | null>(
    null,
  );

  const loadAll = useCallback(async () => {
    try {
      const [nextProfiles, nextSettings, nextAudits] = await Promise.all([
        actions.listRelations(),
        actions.getRelationsSettings(),
        actions.listRelationsAudits({ limit: 30 }),
      ]);
      setProfiles(nextProfiles);
      setSettings(nextSettings);
      setAudits([...nextAudits].reverse());
      setEnabledDraft(nextSettings.enabled);
      setAllowExternalDraft(nextSettings.allowExternalQqContacts);
      setDndEnabledDraft(nextSettings.defaultDnd.enabled);
      setDndStartDraft(String(nextSettings.defaultDnd.startHour));
      setDndEndDraft(String(nextSettings.defaultDnd.endHour));
      setGlobalMaxDraft(String(nextSettings.globalMaxProactivePerDay));
      setPersonMaxDraft(String(nextSettings.defaultPersonMaxProactivePerDay));

      const targetId =
        selectedId && nextProfiles.some((p) => p.id === selectedId)
          ? selectedId
          : (nextProfiles[0]?.id ?? null);
      setSelectedId(targetId);
      if (targetId) {
        const nextDetail = await actions.getRelationDetail(targetId, 15);
        setDetail(nextDetail);
      } else {
        setDetail(null);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [actions, selectedId, setError]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function selectPerson(id: string) {
    setSelectedId(id);
    setPreview(null);
    try {
      const nextDetail = await actions.getRelationDetail(id, 15);
      setDetail(nextDetail);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function saveGlobalSettings() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.updateRelationsSettings({
        enabled: enabledDraft,
        allowExternalQqContacts: allowExternalDraft,
        defaultDnd: {
          enabled: dndEnabledDraft,
          startHour: Math.max(0, Math.min(23, Number(dndStartDraft) || 0)),
          endHour: Math.max(0, Math.min(23, Number(dndEndDraft) || 0)),
        },
        globalMaxProactivePerDay: Math.max(0, Number(globalMaxDraft) || 0),
        defaultPersonMaxProactivePerDay: Math.max(
          0,
          Number(personMaxDraft) || 0,
        ),
      });
      setNotice("已保存全局社交与免打扰设置。");
      await loadAll();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function createPerson() {
    if (!newName.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await actions.createRelationPerson({
        displayName: newName.trim(),
        role: "contact",
        ...(newQq.trim() ? { qqOpenid: newQq.trim() } : {}),
        ...(newNote.trim() ? { note: newNote.trim() } : {}),
      });
      setNewName("");
      setNewQq("");
      setNewNote("");
      setSelectedId(res.person.id);
      setNotice(
        res.possibleDuplicateNickname
          ? `已新增独立档案「${res.person.displayName}」（检测到同名，已按独立 ID 严格隔离）。`
          : `已新增独立档案「${res.person.displayName}」。`,
      );
      await loadAll();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function updateConsent(
    personId: string,
    consent: ProactiveConsentStatus,
  ) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.setRelationConsent(personId, consent);
      setNotice(`已更新主动联系许可为：${PROACTIVE_CONSENT_LABELS[consent]}。`);
      setPreview(null);
      await loadAll();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function toggleStopChat(person: PersonProfileView, active: boolean) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.setRelationStopChat(person.id, active, {
        reason: active ? "值班台手动启用停聊" : "值班台手动解除停聊",
      });
      setNotice(
        active
          ? `已为「${person.displayName}」启用停聊保护。`
          : `已解除「${person.displayName}」的停聊状态。`,
      );
      setPreview(null);
      await loadAll();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function addBoundary(person: PersonProfileView) {
    const trimmed = boundaryDraft.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      await actions.updateRelationPerson({
        personId: person.id,
        boundaries: [...person.boundaries, trimmed],
      });
      setBoundaryDraft("");
      setNotice("已记录新的互动边界。");
      await loadAll();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function runPreview(personId: string) {
    if (!outreachText.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const nextPreview = await actions.previewRelationOutreach(
        personId,
        outreachText.trim(),
      );
      setPreview(nextPreview);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function runSend(personId: string) {
    if (!outreachText.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await actions.sendRelationOutreach(
        personId,
        outreachText.trim(),
      );
      if (res.sent) {
        setNotice(`主动联系已发送（${res.channel ?? "local"}）。`);
        setOutreachText("");
        setPreview(null);
      } else {
        setError(res.blockedReason ?? "当前不满足主动联系发送条件。");
      }
      await loadAll();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  const activePerson = detail?.person ?? null;

  return (
    <div className="space-y-4">
      <div
        className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="全局社交与免打扰设置"
          hint={
            settings
              ? `当前免打扰 ${formatDndWindow(settings.defaultDnd)} · 全局上限 ${settings.globalMaxProactivePerDay} 条/天`
              : "读取中"
          }
          right={
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveGlobalSettings()}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-teal/40 bg-desk-teal-soft px-3 text-[12px] font-medium text-desk-teal transition hover:opacity-90 disabled:opacity-50"
            >
              <Save className="size-3.5" aria-hidden="true" />
              保存设置
            </button>
          }
        />
        <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-6">
          <label className="flex items-center gap-2 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[12px] text-desk-ink">
            <input
              type="checkbox"
              checked={enabledDraft}
              onChange={(e) => setEnabledDraft(e.target.checked)}
              className="accent-desk-teal"
            />
            启用主动社交
          </label>
          <label className="flex items-center gap-2 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[12px] text-desk-ink">
            <input
              type="checkbox"
              checked={allowExternalDraft}
              onChange={(e) => setAllowExternalDraft(e.target.checked)}
              className="accent-desk-teal"
            />
            允许外部 QQ
          </label>
          <label className="flex items-center gap-2 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[12px] text-desk-ink">
            <input
              type="checkbox"
              checked={dndEnabledDraft}
              onChange={(e) => setDndEnabledDraft(e.target.checked)}
              className="accent-desk-teal"
            />
            开启免打扰
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-desk-muted">免打扰起/止小时</span>
            <div className="flex items-center gap-1">
              <input
                type="number"
                min={0}
                max={23}
                value={dndStartDraft}
                onChange={(e) => setDndStartDraft(e.target.value)}
                className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 font-mono text-[12px] text-desk-ink"
              />
              <span className="text-[11px] text-desk-muted">至</span>
              <input
                type="number"
                min={0}
                max={23}
                value={dndEndDraft}
                onChange={(e) => setDndEndDraft(e.target.value)}
                className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 font-mono text-[12px] text-desk-ink"
              />
            </div>
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-desk-muted">全局日上限</span>
            <input
              type="number"
              min={0}
              max={100}
              value={globalMaxDraft}
              onChange={(e) => setGlobalMaxDraft(e.target.value)}
              className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 font-mono text-[12px] text-desk-ink"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-desk-muted">单人默认日上限</span>
            <input
              type="number"
              min={0}
              max={50}
              value={personMaxDraft}
              onChange={(e) => setPersonMaxDraft(e.target.value)}
              className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 font-mono text-[12px] text-desk-ink"
            />
          </label>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-12">
        <div
          className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface lg:col-span-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead
            title="独立人物档案"
            hint={`共 ${profiles.length} 人（禁止按昵称合并）`}
          />
          <div className="space-y-2 border-b border-desk-line bg-desk-surface-2 p-3">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="新建联系人名称"
              className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
            />
            <div className="flex gap-2">
              <input
                value={newQq}
                onChange={(e) => setNewQq(e.target.value)}
                placeholder="可选 QQ openid"
                className="h-8 min-w-0 flex-1 rounded-lg border border-desk-line bg-desk-surface px-2.5 font-mono text-[11.5px] text-desk-ink outline-none focus:border-desk-teal"
              />
              <button
                type="button"
                disabled={busy || !newName.trim()}
                onClick={() => void createPerson()}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-desk-teal/40 bg-desk-teal-soft px-2.5 text-[12px] font-medium text-desk-teal disabled:opacity-50"
              >
                <UserPlus className="size-3.5" aria-hidden="true" />
                新增
              </button>
            </div>
            <input
              value={newNote}
              onChange={(e) => setNewNote(e.target.value)}
              placeholder="可选备注说明"
              className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
            />
          </div>

          {profiles.length === 0 ? (
            <EmptyState
              title="还没有人物档案"
              hint="绑定 QQ 或在上方添加联系人后，会按唯一 ID 独立建立档案。"
            />
          ) : (
            <div className="divide-y divide-desk-line">
              {profiles.map((person) => {
                const selected = person.id === selectedId;
                return (
                  <button
                    key={person.id}
                    type="button"
                    onClick={() => void selectPerson(person.id)}
                    className={`w-full px-3.5 py-2.5 text-left transition ${
                      selected
                        ? "bg-desk-teal-soft/50"
                        : "hover:bg-desk-surface-2"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13px] font-medium text-desk-ink">
                        {person.displayName}
                      </span>
                      <StatusChip
                        tone={person.role === "owner" ? "live" : "neutral"}
                        dot={false}
                      >
                        {PERSON_ROLE_LABELS[person.role]}
                      </StatusChip>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-desk-muted">
                      <span>
                        许可：{PROACTIVE_CONSENT_LABELS[person.proactiveConsent]}
                      </span>
                      {person.stopChat.active ? (
                        <span className="text-desk-amber">· 停聊中</span>
                      ) : null}
                      <span>
                        · 熟悉 {person.metrics.familiarity.toFixed(2)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div
          className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface lg:col-span-8"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          {!activePerson ? (
            <EmptyState
              title="请选择一个人物档案"
              hint="选中后可查看 8 维关系指标、许可状态、停聊保护与互动边界。"
            />
          ) : (
            <div className="divide-y divide-desk-line">
              <div className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-[15px] font-semibold text-desk-ink">
                        {activePerson.displayName}
                      </h3>
                      <StatusChip
                        tone={activePerson.role === "owner" ? "live" : "neutral"}
                        dot={false}
                      >
                        {PERSON_ROLE_LABELS[activePerson.role]}
                      </StatusChip>
                      {activePerson.stopChat.active ? (
                        <StatusChip tone="warn" dot={false}>
                          停聊保护中
                        </StatusChip>
                      ) : null}
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-desk-muted">
                      ID：{activePerson.id} · AI 身份：
                      {activePerson.aiIdentityDisclosed ? "已披露" : "待披露"} ·
                      今日主动 {activePerson.outreachStats.sentToday}/
                      {activePerson.frequencyLimit.maxProactivePerDay}
                    </p>
                    {detail?.possibleDuplicateNickname ? (
                      <p className="mt-1 inline-flex items-center gap-1 text-[11.5px] text-desk-amber">
                        <ShieldAlert className="size-3.5" aria-hidden="true" />
                        检测到同名档案，系统已严格按独立 ID 隔离，绝不合并。
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(["granted", "denied", "revoked"] as const).map(
                      (status) => (
                        <button
                          key={status}
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void updateConsent(activePerson.id, status)
                          }
                          className={`h-7 rounded-lg border px-2.5 text-[11.5px] font-medium transition ${
                            activePerson.proactiveConsent === status
                              ? "border-desk-teal bg-desk-teal-soft text-desk-teal"
                              : "border-desk-line bg-desk-surface-2 text-desk-ink-2 hover:border-desk-teal"
                          }`}
                        >
                          {PROACTIVE_CONSENT_LABELS[status]}
                        </button>
                      ),
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void toggleStopChat(
                          activePerson,
                          !activePerson.stopChat.active,
                        )
                      }
                      className="h-7 rounded-lg border border-desk-amber/40 bg-desk-amber-soft px-2.5 text-[11.5px] font-medium text-desk-amber"
                    >
                      {activePerson.stopChat.active ? "解除停聊" : "启用停聊"}
                    </button>
                  </div>
                </div>

                <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
                  {RELATIONSHIP_METRIC_ORDER.map((key) => {
                    const value = activePerson.metrics[key];
                    return (
                      <div key={key} className="space-y-1">
                        <div className="flex items-center justify-between text-[11.5px]">
                          <span className="text-desk-ink-2">
                            {RELATIONSHIP_METRIC_LABELS[key]}
                          </span>
                          <span className="font-mono text-desk-muted">
                            {value.toFixed(2)}
                          </span>
                        </div>
                        <div className="h-2 overflow-hidden rounded-full bg-desk-surface-2">
                          <div
                            className="h-full rounded-full bg-desk-teal"
                            style={{ width: `${Math.round(value * 100)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="p-4">
                <p className="text-[12px] font-medium text-desk-ink">
                  已记录的互动边界与外部身份
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {activePerson.identities.map((id) => (
                    <span
                      key={`${id.channel}:${id.externalId}`}
                      className="rounded-md border border-desk-line bg-desk-surface-2 px-2 py-0.5 font-mono text-[11px] text-desk-ink-2"
                    >
                      {id.channel}:{id.externalId}
                    </span>
                  ))}
                  {activePerson.boundaries.map((b) => (
                    <span
                      key={b}
                      className="rounded-md border border-desk-amber/30 bg-desk-amber-soft px-2 py-0.5 text-[11px] text-desk-amber"
                    >
                      边界：{b}
                    </span>
                  ))}
                </div>
                <div className="mt-2.5 flex gap-2">
                  <input
                    value={boundaryDraft}
                    onChange={(e) => setBoundaryDraft(e.target.value)}
                    placeholder="添加新的互动边界，例如：晚上不讨论工作"
                    className="h-8 flex-1 rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                  />
                  <button
                    type="button"
                    disabled={busy || !boundaryDraft.trim()}
                    onClick={() => void addBoundary(activePerson)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 text-[12px] text-desk-ink-2 disabled:opacity-50"
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    添加边界
                  </button>
                </div>
              </div>

              <div className="p-4">
                <p className="text-[12px] font-medium text-desk-ink">
                  主动联系门禁预览与发送
                </p>
                <div className="mt-2 flex gap-2">
                  <input
                    value={outreachText}
                    onChange={(e) => setOutreachText(e.target.value)}
                    placeholder="输入准备主动发送的消息（将校验同意、停聊、免打扰与伦理守则）"
                    className="h-8 flex-1 rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                  />
                  <button
                    type="button"
                    disabled={busy || !outreachText.trim()}
                    onClick={() => void runPreview(activePerson.id)}
                    className="h-8 rounded-lg border border-desk-line-2 bg-desk-surface px-3 text-[12px] text-desk-ink-2 disabled:opacity-50"
                  >
                    预览校验
                  </button>
                  <button
                    type="button"
                    disabled={busy || !outreachText.trim()}
                    onClick={() => void runSend(activePerson.id)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-desk-teal/40 bg-desk-teal-soft px-3 text-[12px] font-medium text-desk-teal disabled:opacity-50"
                  >
                    <Send className="size-3.5" aria-hidden="true" />
                    发送
                  </button>
                </div>
                {preview ? (
                  <div
                    className={`mt-2.5 rounded-xl border px-3 py-2 text-[12px] ${
                      preview.allowed
                        ? "border-desk-teal/30 bg-desk-teal-soft/40 text-desk-ink"
                        : "border-desk-amber/40 bg-desk-amber-soft/50 text-desk-amber"
                    }`}
                  >
                    {preview.allowed
                      ? `放行预览：${preview.finalText ?? ""}`
                      : `已拦截：${preview.reason ?? preview.reasonCode ?? "不满足发送条件"}`}
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </div>
      </div>

      <div
        className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead title="社交与门禁审计" hint={`最近 ${audits.length} 条`} />
        {audits.length === 0 ? (
          <EmptyState
            title="还没有社交审计记录"
            hint="档案创建、许可变更、停聊触发与主动联系门禁结果都会写入这里。"
          />
        ) : (
          <div className="divide-y divide-desk-line">
            {audits.slice(0, 15).map((item) => (
              <article key={item.id} className="px-4 py-2.5 text-[12px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-desk-ink">
                    {item.summary}
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-desk-muted">
                    {formatShortDateTime(item.at)}
                  </span>
                </div>
                <p className="mt-0.5 font-mono text-[10.5px] text-desk-muted">
                  {item.kind}
                  {item.personId ? ` · ${item.personId}` : ""}
                </p>
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
