/**
 * 多维人际关系与授权社交应用服务（RelationshipState 的唯一权威写入者）。
 *
 * 职责：
 * 1. 维护独立人物档案（主键为稳定 personId，严禁仅凭昵称合并）；
 * 2. 维护 8 维有界关系指标、共同话题、共同经历与互动边界；
 * 3. 管理主动联系许可、停聊尊重（即时识别并全链路暂停主动推送）、免打扰与日频次上限；
 * 4. 对外发送前强制执行伦理守则（禁冒充人类、禁情感操纵、按周期披露 AI 身份）；
 * 5. 为 PromptAssembler、RuntimeService（隔离记忆/会话）、ProactiveService 与 LifeEngine 提供统一门禁；
 * 6. 维护 QQ 允许多白名单列表，变更时通知宿主同步至 `qq-channel`。
 */
import type { Memory } from "persistent-memory";
import { readExperienceMetadata } from "../domain/experience.js";
import { createDomainId } from "../domain/identity.js";
import {
  RELATIONSHIP_SCHEMA_VERSION,
  RelationshipDomainError,
  bindIdentityToPerson,
  createDefaultSocialSettings,
  createPersonProfile,
  detectStopChatIntent,
  evolveRelationshipMetrics,
  evaluateProactiveSocialGate,
  findPersonByIdentity,
  formatLocalDayKey,
  hasDuplicateNickname,
  isStopChatActive,
  normalizeDndWindow,
  normalizeFrequencyLimit,
  recordOutreachStat,
  summarizeRelationshipMetrics,
  validateOutboundSocialText,
  type ConsentSource,
  type DndWindow,
  type ExternalChannel,
  type ExternalIdentity,
  type FrequencyLimit,
  type PersonProfile,
  type PersonRole,
  type ProactiveConsentStatus,
  type ProactiveSocialGateResult,
  type RelationshipAuditKind,
  type RelationshipAuditRecord,
  type RelationshipMetricKey,
  type SocialInteractionRecord,
  type SocialSettings,
} from "../domain/relationship.js";
import type { ExecutionControl } from "../ports/execution-control.js";
import type {
  RelationshipAuditListOptions,
  RelationshipStore,
} from "../ports/relationship-store.js";
import type { ExperienceService } from "./experience-service.js";
import type { IndividualService } from "./individual-service.js";
import type { RelationshipPromptContext } from "./prompt-assembler.js";

/** 渠道发送回调（由宿主在 QQ/其它渠道就绪后动态注册）。 */
export type RelationshipChannelSender = (input: {
  readonly channel: ExternalChannel;
  readonly externalId: string;
  readonly text: string;
}) => Promise<void>;

/** RelationshipService 构造选项（构造阶段零 I/O，保持 createRuntime 同步）。 */
export interface RelationshipServiceOptions {
  readonly store: RelationshipStore;
  readonly executionControl?: Pick<ExecutionControl, "isPaused">;
  readonly experienceService?: Pick<ExperienceService, "recordExperience">;
  readonly individualReader?: Pick<IndividualService, "getSnapshot">;
  readonly onAllowedQqOpenidsChange?: (
    openids: readonly string[],
  ) => void | Promise<void>;
  readonly now?: () => string;
  readonly onError?: (error: unknown) => void;
}

/** 新增人物档案输入。 */
export interface CreatePersonInput {
  readonly displayName: string;
  readonly role?: PersonRole;
  readonly note?: string;
  readonly qqOpenid?: string;
  readonly knownNicknames?: readonly string[];
  readonly sharedTopics?: readonly string[];
  readonly boundaries?: readonly string[];
  readonly proactiveConsent?: ProactiveConsentStatus;
  readonly consentSource?: ConsentSource;
  readonly consentNote?: string;
  readonly dnd?: DndWindow;
  readonly frequencyLimit?: FrequencyLimit;
}

/** 更新人物档案输入。 */
export interface UpdatePersonInput {
  readonly displayName?: string;
  readonly note?: string;
  readonly knownNicknames?: readonly string[];
  readonly sharedTopics?: readonly string[];
  readonly boundaries?: readonly string[];
  readonly dnd?: DndWindow;
  readonly frequencyLimit?: FrequencyLimit;
}

/** 更新全局社交设置输入。 */
export interface UpdateSocialSettingsInput {
  readonly enabled?: boolean;
  readonly allowExternalQqContacts?: boolean;
  readonly defaultDnd?: DndWindow;
  readonly globalMaxProactivePerDay?: number;
  readonly defaultPersonMaxProactivePerDay?: number;
  readonly defaultCooldownMs?: number;
  readonly aiDisclosureIntervalDays?: number;
}

/** 主动联系预览结果。 */
export interface ProactiveOutreachPreviewResult {
  readonly allowed: boolean;
  readonly reasonCode?: string;
  readonly reason?: string;
  readonly requireAiDisclosure: boolean;
  readonly finalText?: string;
  readonly disclosedAi: boolean;
  readonly targetChannel?: ExternalChannel;
  readonly targetExternalId?: string;
}

/** 主动联系实际发送结果。 */
export interface ProactiveOutreachSendResult {
  readonly sent: boolean;
  readonly blockedReason?: string;
  readonly reasonCode?: string;
  readonly text?: string;
  readonly channel?: ExternalChannel;
  readonly targetId?: string;
  readonly disclosedAi: boolean;
}

/** 人物详情快照（含近期互动记录）。 */
export interface PersonDetailSnapshot {
  readonly person: PersonProfile;
  readonly interactions: readonly SocialInteractionRecord[];
  readonly possibleDuplicateNickname: boolean;
}

/** 入站停聊/恢复指令拦截结果。 */
export type InboundGuardResult =
  | { readonly intercepted: false }
  | {
      readonly intercepted: true;
      readonly action: "stop" | "resume";
      readonly reply: string;
    };

/** RelationshipService 应用服务。 */
export class RelationshipService {
  private readonly store: RelationshipStore;
  private readonly executionControl: Pick<ExecutionControl, "isPaused"> | undefined;
  private readonly experienceService: Pick<ExperienceService, "recordExperience"> | undefined;
  private readonly individualReader: Pick<IndividualService, "getSnapshot"> | undefined;
  private readonly channelSenders = new Map<ExternalChannel, RelationshipChannelSender>();
  private allowedQqOpenidsListener:
    | ((openids: readonly string[]) => void | Promise<void>)
    | undefined;
  private readonly now: () => string;
  private readonly onError: (error: unknown) => void;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: RelationshipServiceOptions) {
    this.store = options.store;
    this.executionControl = options.executionControl;
    this.experienceService = options.experienceService;
    this.individualReader = options.individualReader;
    this.allowedQqOpenidsListener = options.onAllowedQqOpenidsChange;
    this.now = options.now ?? (() => new Date().toISOString());
    this.onError = options.onError ?? (() => undefined);
  }

  /** 动态设置 QQ 允许多白名单变更监听（供 CLI / 无头模式在 QQ 初始化后接线）。 */
  setAllowedQqOpenidsListener(
    listener: ((openids: readonly string[]) => void | Promise<void>) | undefined,
  ): void {
    this.allowedQqOpenidsListener = listener;
  }

  /** 注册渠道发送器（如 QQ 连接成功后注入真实 send 方法）。 */
  registerChannelSender(
    channel: ExternalChannel,
    sender: RelationshipChannelSender,
  ): void {
    this.channelSenders.set(channel, sender);
  }

  /** 移除渠道发送器。 */
  unregisterChannelSender(channel: ExternalChannel): void {
    this.channelSenders.delete(channel);
  }

  /** 确保存在唯一绑定人（owner）档案；可选同步绑定 QQ openid。 */
  async ensureOwnerProfile(options: {
    readonly qqOpenid?: string;
    readonly displayName?: string;
  } = {}): Promise<PersonProfile> {
    return this.runSerialized(async () => {
      const nowIso = this.now();
      let profiles = [...(await this.store.loadProfiles())];
      let owner = profiles.find((item) => item.role === "owner");

      if (!owner) {
        owner = createPersonProfile({
          role: "owner",
          displayName: options.displayName?.trim() || "绑定人",
          proactiveConsent: "denied",
          nowIso,
          ...(options.qqOpenid?.trim()
            ? {
                identities: [
                  {
                    channel: "qq",
                    externalId: options.qqOpenid.trim(),
                    boundAt: nowIso,
                    verified: true,
                  },
                ],
              }
            : {}),
        });
        profiles.push(owner);
        await this.store.saveProfiles(profiles);
        await this.appendAuditLocked({
          kind: "person.created",
          personId: owner.id,
          summary: `创建绑定人档案：${owner.displayName}`,
          evidenceIds: [],
          at: nowIso,
        });
        await this.notifyQqAllowlistIfChanged(profiles);
        return owner;
      }

      const openid = options.qqOpenid?.trim();
      if (openid) {
        const existingOwner = findPersonByIdentity(profiles, "qq", openid);
        if (!existingOwner) {
          profiles = [
            ...bindIdentityToPerson(
              profiles,
              owner.id,
              { channel: "qq", externalId: openid, boundAt: nowIso, verified: true },
              nowIso,
            ),
          ];
          await this.store.saveProfiles(profiles);
          await this.appendAuditLocked({
            kind: "identity.bound",
            personId: owner.id,
            summary: `绑定人关联 QQ 身份：${openid}`,
            evidenceIds: [],
            at: nowIso,
          });
          await this.notifyQqAllowlistIfChanged(profiles);
          owner = profiles.find((item) => item.id === owner!.id)!;
        }
      }

      return owner;
    });
  }

  /** 列出全部独立人物档案。 */
  async listProfiles(): Promise<readonly PersonProfile[]> {
    return this.store.loadProfiles();
  }

  /** 获取单个人物档案。 */
  async getProfile(personId: string): Promise<PersonProfile | null> {
    const profiles = await this.store.loadProfiles();
    return profiles.find((item) => item.id === personId) ?? null;
  }

  /** 获取人物详情（含近期互动与同名提示）。 */
  async getPersonDetail(
    personId: string,
    options: { readonly interactionLimit?: number } = {},
  ): Promise<PersonDetailSnapshot | null> {
    const profiles = await this.store.loadProfiles();
    const person = profiles.find((item) => item.id === personId);
    if (!person) return null;
    const interactions = await this.store.listInteractions({
      personId,
      limit: options.interactionLimit ?? 30,
    });
    return {
      person,
      interactions,
      possibleDuplicateNickname: hasDuplicateNickname(
        profiles,
        person.displayName,
        person.id,
      ),
    };
  }

  /** 读取全局社交设置（无文件时返回默认设置）。 */
  async getSettings(): Promise<SocialSettings> {
    const saved = await this.store.loadSettings();
    return saved ?? createDefaultSocialSettings(this.now());
  }

  /** 更新全局社交设置。 */
  async updateSettings(
    patch: UpdateSocialSettingsInput,
  ): Promise<SocialSettings> {
    const updated = await this.runSerialized(async () => {
      const nowIso = this.now();
      const current = (await this.store.loadSettings()) ?? createDefaultSocialSettings(nowIso);
      const next: SocialSettings = {
        schemaVersion: RELATIONSHIP_SCHEMA_VERSION,
        enabled: patch.enabled ?? current.enabled,
        allowExternalQqContacts:
          patch.allowExternalQqContacts ?? current.allowExternalQqContacts,
        defaultDnd: patch.defaultDnd
          ? normalizeDndWindow(patch.defaultDnd)
          : current.defaultDnd,
        globalMaxProactivePerDay: validateIntRange(
          patch.globalMaxProactivePerDay ?? current.globalMaxProactivePerDay,
          0,
          100,
          "全局每日主动联系上限",
        ),
        defaultPersonMaxProactivePerDay: validateIntRange(
          patch.defaultPersonMaxProactivePerDay ?? current.defaultPersonMaxProactivePerDay,
          0,
          50,
          "默认单人每日主动联系上限",
        ),
        defaultCooldownMs: validateNonNegativeNumber(
          patch.defaultCooldownMs ?? current.defaultCooldownMs,
          "默认冷却时间",
        ),
        aiDisclosureIntervalDays: validateNonNegativeNumber(
          patch.aiDisclosureIntervalDays ?? current.aiDisclosureIntervalDays,
          "AI 身份披露周期（天）",
        ),
        updatedAt: nowIso,
      };
      await this.store.saveSettings(next);
      await this.appendAuditLocked({
        kind: "settings.updated",
        summary: "更新全局社交与免打扰设置",
        evidenceIds: [],
        detail: {
          enabled: next.enabled,
          allowExternalQqContacts: next.allowExternalQqContacts,
          globalMaxProactivePerDay: next.globalMaxProactivePerDay,
          defaultDnd: next.defaultDnd,
        },
        at: nowIso,
      });
      return next;
    });

    const profiles = await this.store.loadProfiles();
    await this.notifyQqAllowlistIfChanged(profiles, updated);
    return updated;
  }

  /** 查询审计记录。 */
  async listAudits(
    options: RelationshipAuditListOptions = {},
  ): Promise<readonly RelationshipAuditRecord[]> {
    return this.store.listAudits(options);
  }

  /**
   * 新增独立人物档案（绝不因同名而合并）。
   * 返回 `possibleDuplicateNickname` 用于界面提醒。
   */
  async createPerson(input: CreatePersonInput): Promise<{
    readonly person: PersonProfile;
    readonly possibleDuplicateNickname: boolean;
  }> {
    return this.runSerialized(async () => {
      const nowIso = this.now();
      const profiles = [...(await this.store.loadProfiles())];
      const settings = (await this.store.loadSettings()) ?? createDefaultSocialSettings(nowIso);
      const duplicate = hasDuplicateNickname(profiles, input.displayName);

      const qqOpenid = input.qqOpenid?.trim();
      if (qqOpenid) {
        const occupied = findPersonByIdentity(profiles, "qq", qqOpenid);
        if (occupied) {
          throw new RelationshipDomainError(
            "IDENTITY_CONFLICT",
            `QQ 身份 ${qqOpenid} 已绑定给 ${occupied.displayName}（${occupied.id}），拒绝重复绑定`,
          );
        }
      }

      const person = createPersonProfile({
        displayName: input.displayName,
        role: input.role ?? "contact",
        ...(input.note === undefined ? {} : { note: input.note }),
        ...(input.knownNicknames === undefined ? {} : { knownNicknames: input.knownNicknames }),
        ...(input.sharedTopics === undefined ? {} : { sharedTopics: input.sharedTopics }),
        ...(input.boundaries === undefined ? {} : { boundaries: input.boundaries }),
        proactiveConsent: input.proactiveConsent ?? "denied",
        ...(input.consentSource === undefined ? {} : { consentSource: input.consentSource }),
        ...(input.consentNote === undefined ? {} : { consentNote: input.consentNote }),
        dnd: input.dnd ?? settings.defaultDnd,
        frequencyLimit: input.frequencyLimit ?? {
          maxProactivePerDay: settings.defaultPersonMaxProactivePerDay,
          minCooldownMs: settings.defaultCooldownMs,
        },
        identities: qqOpenid
          ? [{ channel: "qq", externalId: qqOpenid, boundAt: nowIso, verified: true }]
          : [],
        nowIso,
      });

      profiles.push(person);
      await this.store.saveProfiles(profiles);
      await this.appendAuditLocked({
        kind: "person.created",
        personId: person.id,
        summary: `新增独立人物档案：${person.displayName}${duplicate ? "（注意：存在同名档案，已按独立 ID 隔离）" : ""}`,
        evidenceIds: [],
        detail: {
          role: person.role,
          possibleDuplicateNickname: duplicate,
          ...(qqOpenid ? { qqOpenid } : {}),
        },
        at: nowIso,
      });
      await this.notifyQqAllowlistIfChanged(profiles, settings);
      return { person, possibleDuplicateNickname: duplicate };
    });
  }

  /** 更新人物档案信息、边界与个人免打扰/频次。 */
  async updatePerson(
    personId: string,
    patch: UpdatePersonInput,
  ): Promise<PersonProfile> {
    return this.runSerialized(async () => {
      const nowIso = this.now();
      const profiles = [...(await this.store.loadProfiles())];
      const index = profiles.findIndex((item) => item.id === personId);
      if (index < 0) {
        throw new RelationshipDomainError("NOT_FOUND", `找不到人物档案：${personId}`);
      }

      const current = profiles[index]!;
      const displayName =
        patch.displayName !== undefined ? patch.displayName.trim() : current.displayName;
      if (!displayName) {
        throw new RelationshipDomainError("INVALID_INPUT", "人物显示名称不能为空");
      }

      const next: PersonProfile = {
        ...current,
        displayName,
        ...(patch.note !== undefined ? { note: patch.note.trim() } : {}),
        ...(patch.knownNicknames !== undefined
          ? { knownNicknames: dedupeStrings([displayName, ...patch.knownNicknames]) }
          : {}),
        ...(patch.sharedTopics !== undefined
          ? { sharedTopics: dedupeStrings(patch.sharedTopics) }
          : {}),
        ...(patch.boundaries !== undefined
          ? { boundaries: dedupeStrings(patch.boundaries) }
          : {}),
        ...(patch.dnd !== undefined ? { dnd: normalizeDndWindow(patch.dnd) } : {}),
        ...(patch.frequencyLimit !== undefined
          ? { frequencyLimit: normalizeFrequencyLimit(patch.frequencyLimit) }
          : {}),
        updatedAt: nowIso,
      };
      profiles[index] = next;
      await this.store.saveProfiles(profiles);
      await this.appendAuditLocked({
        kind: "person.updated",
        personId: next.id,
        summary: `更新人物档案：${next.displayName}`,
        evidenceIds: [],
        at: nowIso,
      });
      return next;
    });
  }

  /** 显式将外部渠道身份绑定到指定人物（拒绝抢占他人身份）。 */
  async bindIdentity(
    personId: string,
    identity: {
      readonly channel: ExternalChannel;
      readonly externalId: string;
      readonly verified?: boolean;
    },
  ): Promise<PersonProfile> {
    return this.runSerialized(async () => {
      const nowIso = this.now();
      const profiles = [...(await this.store.loadProfiles())];
      const normalized: ExternalIdentity = {
        channel: identity.channel,
        externalId: identity.externalId.trim(),
        boundAt: nowIso,
        verified: identity.verified ?? true,
      };
      const updated = bindIdentityToPerson(profiles, personId, normalized, nowIso);
      await this.store.saveProfiles([...updated]);
      const person = updated.find((item) => item.id === personId)!;
      await this.appendAuditLocked({
        kind: "identity.bound",
        personId: person.id,
        summary: `绑定外部身份 ${normalized.channel}:${normalized.externalId} 到 ${person.displayName}`,
        evidenceIds: [],
        at: nowIso,
      });
      await this.notifyQqAllowlistIfChanged(updated);
      return person;
    });
  }

  /** 更新主动联系许可状态。 */
  async setConsent(
    personId: string,
    consent: ProactiveConsentStatus,
    options: { readonly source?: ConsentSource; readonly note?: string } = {},
  ): Promise<PersonProfile> {
    return this.runSerialized(async () => {
      const nowIso = this.now();
      const profiles = [...(await this.store.loadProfiles())];
      const index = profiles.findIndex((item) => item.id === personId);
      if (index < 0) {
        throw new RelationshipDomainError("NOT_FOUND", `找不到人物档案：${personId}`);
      }
      const current = profiles[index]!;
      const next: PersonProfile = {
        ...current,
        proactiveConsent: consent,
        consentUpdatedAt: nowIso,
        ...(options.source === undefined ? {} : { consentSource: options.source }),
        ...(options.note === undefined ? {} : { consentNote: options.note.trim() }),
        updatedAt: nowIso,
      };
      profiles[index] = next;
      await this.store.saveProfiles(profiles);
      await this.appendAuditLocked({
        kind: "consent.updated",
        personId: next.id,
        summary: `${next.displayName} 主动联系许可变更：${current.proactiveConsent} → ${consent}`,
        evidenceIds: [],
        detail: {
          from: current.proactiveConsent,
          to: consent,
          ...(options.source ? { source: options.source } : {}),
        },
        at: nowIso,
      });
      return next;
    });
  }

  /** 显式设置或解除停聊状态。 */
  async setStopChat(
    personId: string,
    active: boolean,
    options: {
      readonly durationMs?: number | null;
      readonly reason?: string;
      readonly triggerText?: string;
    } = {},
  ): Promise<PersonProfile> {
    return this.runSerialized(async () => {
      return this.setStopChatLocked(personId, active, options);
    });
  }

  /** 返回当前允许接入 QQ 的 openid 列表。 */
  async listAllowedQqOpenids(): Promise<readonly string[]> {
    const [profiles, settings] = await Promise.all([
      this.store.loadProfiles(),
      this.getSettings(),
    ]);
    return computeAllowedQqOpenids(profiles, settings);
  }

  /**
   * 严格按 (channel, externalId) 解析入站发送者；绝不按昵称合并。
   * 未找到时按独立人物创建并返回同名提示。
   */
  async resolveInboundSender(input: {
    readonly channel: ExternalChannel;
    readonly externalId: string;
    readonly displayName?: string;
    readonly isOwner?: boolean;
  }): Promise<{
    readonly person: PersonProfile;
    readonly created: boolean;
    readonly possibleDuplicateNickname: boolean;
  }> {
    return this.runSerialized(async () => {
      const nowIso = this.now();
      const externalId = input.externalId.trim();
      let profiles = [...(await this.store.loadProfiles())];

      const exact = findPersonByIdentity(profiles, input.channel, externalId);
      if (exact) {
        return {
          person: exact,
          created: false,
          possibleDuplicateNickname: hasDuplicateNickname(
            profiles,
            exact.displayName,
            exact.id,
          ),
        };
      }

      if (input.isOwner) {
        let owner = profiles.find((item) => item.role === "owner");
        if (!owner) {
          owner = createPersonProfile({
            role: "owner",
            displayName: input.displayName?.trim() || "绑定人",
            identities: [
              { channel: input.channel, externalId, boundAt: nowIso, verified: true },
            ],
            proactiveConsent: "denied",
            nowIso,
          });
          profiles.push(owner);
          await this.store.saveProfiles(profiles);
          await this.appendAuditLocked({
            kind: "person.created",
            personId: owner.id,
            summary: `创建绑定人档案：${owner.displayName}`,
            evidenceIds: [],
            at: nowIso,
          });
          return { person: owner, created: true, possibleDuplicateNickname: false };
        }

        profiles = [
          ...bindIdentityToPerson(
            profiles,
            owner.id,
            { channel: input.channel, externalId, boundAt: nowIso, verified: true },
            nowIso,
          ),
        ];
        await this.store.saveProfiles(profiles);
        await this.appendAuditLocked({
          kind: "identity.bound",
          personId: owner.id,
          summary: `绑定人关联身份 ${input.channel}:${externalId}`,
          evidenceIds: [],
          at: nowIso,
        });
        return {
          person: profiles.find((item) => item.id === owner!.id)!,
          created: false,
          possibleDuplicateNickname: false,
        };
      }

      const settings = (await this.store.loadSettings()) ?? createDefaultSocialSettings(nowIso);
      const displayName = input.displayName?.trim() || `联系人 ${externalId.slice(0, 6)}`;
      const duplicate = hasDuplicateNickname(profiles, displayName);
      const created = createPersonProfile({
        role: "contact",
        displayName,
        identities: [
          { channel: input.channel, externalId, boundAt: nowIso, verified: true },
        ],
        proactiveConsent: "denied",
        dnd: settings.defaultDnd,
        frequencyLimit: {
          maxProactivePerDay: settings.defaultPersonMaxProactivePerDay,
          minCooldownMs: settings.defaultCooldownMs,
        },
        nowIso,
      });
      profiles.push(created);
      await this.store.saveProfiles(profiles);
      await this.appendAuditLocked({
        kind: "person.created",
        personId: created.id,
        summary: `新增外部联系人：${created.displayName}${duplicate ? "（检测到同名，已新建独立档案）" : ""}`,
        evidenceIds: [],
        detail: {
          channel: input.channel,
          externalId,
          possibleDuplicateNickname: duplicate,
        },
        at: nowIso,
      });
      return {
        person: created,
        created: true,
        possibleDuplicateNickname: duplicate,
      };
    });
  }

  /**
   * 检查入站文本是否包含停聊或恢复联系请求。
   * 命中停聊后立即落盘并暂停一切主动推送，返回礼貌简洁确认文案。
   */
  async handleInboundTextGuard(
    personId: string,
    text: string,
    evidenceId: string,
  ): Promise<InboundGuardResult> {
    const intent = detectStopChatIntent(text);
    if (intent.kind === "none") {
      return { intercepted: false };
    }

    if (intent.kind === "stop") {
      await this.runSerialized(async () => {
        await this.setStopChatLocked(personId, true, {
          durationMs: intent.durationMs ?? null,
          reason: intent.reason ?? "对方请求停止主动联系",
          triggerText: text.trim().slice(0, 120),
          evidenceIds: [evidenceId],
        });
      });
      return {
        intercepted: true,
        action: "stop",
        reply:
          "好的，我记下了，之后不会再主动打扰你。如果以后想继续聊天，随时告诉我恢复就行。",
      };
    }

    await this.runSerialized(async () => {
      await this.setStopChatLocked(personId, false, {
        reason: intent.reason ?? "对方请求恢复联系",
        triggerText: text.trim().slice(0, 120),
        evidenceIds: [evidenceId],
      });
    });
    return {
      intercepted: true,
      action: "resume",
      reply: "好的，已经帮你解除静音状态。",
    };
  }

  /** 记录一轮真实对话互动并小步有界演化多维关系指标。 */
  async recordConversationTurn(input: {
    readonly personId: string;
    readonly channel: ExternalChannel;
    readonly userText: string;
    readonly assistantText: string;
    readonly evidenceId: string;
    readonly sessionId?: string;
    readonly disclosedAi?: boolean;
  }): Promise<void> {
    await this.runSerialized(async () => {
      const nowIso = this.now();
      const profiles = [...(await this.store.loadProfiles())];
      const index = profiles.findIndex((item) => item.id === input.personId);
      if (index < 0) return;

      const current = profiles[index]!;
      const isShort = input.userText.trim().length < 4;
      const deltas: Partial<Record<RelationshipMetricKey, number>> = {
        familiarity: isShort ? 0.005 : 0.015,
        comfort: 0.01,
        trust: isShort ? 0 : 0.005,
        respect: 0.005,
      };
      const nextMetrics = evolveRelationshipMetrics(current.metrics, deltas, nowIso);
      const disclosed =
        input.disclosedAi === true ||
        /(?:ai|人工智能|数字个体|本地运行)/iu.test(input.assistantText);
      const statsAfterIn = recordOutreachStat(current.outreachStats, nowIso, "inbound");
      const statsAfterOut = recordOutreachStat(statsAfterIn, nowIso, "outbound");

      const next: PersonProfile = {
        ...current,
        metrics: nextMetrics,
        aiIdentityDisclosed: current.aiIdentityDisclosed || disclosed,
        ...(disclosed ? { lastDisclosedAt: nowIso } : {}),
        outreachStats: statsAfterOut,
        sharedExperienceIds: dedupeStrings([
          ...current.sharedExperienceIds,
          input.evidenceId,
        ]).slice(-100),
        updatedAt: nowIso,
      };
      profiles[index] = next;
      await this.store.saveProfiles(profiles);

      await this.store.appendInteraction({
        schemaVersion: RELATIONSHIP_SCHEMA_VERSION,
        id: `int-${createDomainId()}`,
        personId: next.id,
        channel: input.channel,
        direction: "inbound",
        summary: `对话互动（入站 ${input.userText.trim().length} 字 / 回复 ${input.assistantText.trim().length} 字）`,
        evidenceId: input.evidenceId,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        at: nowIso,
      });

      await this.appendAuditLocked({
        kind: "metrics.evolved",
        personId: next.id,
        summary: `${next.displayName} 关系指标因真实对话小步更新`,
        evidenceIds: [input.evidenceId],
        detail: { deltas },
        at: nowIso,
      });

      if (this.experienceService && next.role === "contact") {
        await this.experienceService
          .recordExperience({
            type: "event",
            content: `与 ${next.displayName} 在 ${input.channel} 进行了一次对话互动`,
            subjectType: "person",
            subjectId: next.id,
            source: "conversation",
            verification: "confirmed",
            confidence: 0.85,
            importance: 0.45,
            privacy: "private",
            evidenceIds: [input.evidenceId],
            occurredAt: nowIso,
          })
          .catch((error: unknown) => this.onError(error));
      }
    });
  }

  /** 预览向指定人物发起一次主动联系（完整门禁 + 伦理校验，不实际发送）。 */
  async previewProactiveOutreach(
    personId: string,
    text: string,
    options: { readonly nowIso?: string; readonly manual?: boolean } = {},
  ): Promise<ProactiveOutreachPreviewResult> {
    const nowIso = options.nowIso ?? this.now();
    const [profiles, settings] = await Promise.all([
      this.store.loadProfiles(),
      this.getSettings(),
    ]);
    const person = profiles.find((item) => item.id === personId);
    if (!person) {
      throw new RelationshipDomainError("NOT_FOUND", `找不到人物档案：${personId}`);
    }

    const globalSentToday = countGlobalSentToday(profiles, nowIso);
    const gate = evaluateProactiveSocialGate({
      person,
      settings,
      globalSentToday,
      paused: this.executionControl?.isPaused() ?? false,
      nowIso,
      ...(options.manual === undefined ? {} : { manual: options.manual }),
    });

    if (!gate.allowed) {
      return {
        allowed: false,
        ...(gate.reasonCode ? { reasonCode: gate.reasonCode } : {}),
        ...(gate.reason ? { reason: gate.reason } : {}),
        requireAiDisclosure: gate.requireAiDisclosure,
        disclosedAi: false,
      };
    }

    const individualName = await this.readIndividualName();
    const checked = validateOutboundSocialText(text, {
      requireAiDisclosure: gate.requireAiDisclosure,
      individualName,
      isExternalContact: person.role === "contact",
    });

    if (!checked.ok) {
      return {
        allowed: false,
        reasonCode: checked.code,
        reason: checked.reason,
        requireAiDisclosure: gate.requireAiDisclosure,
        disclosedAi: false,
      };
    }

    const target = pickTargetIdentity(person);
    return {
      allowed: true,
      requireAiDisclosure: gate.requireAiDisclosure,
      finalText: checked.text,
      disclosedAi: checked.disclosedAi,
      ...(target ? { targetChannel: target.channel, targetExternalId: target.externalId } : {}),
    };
  }

  /** 经完整门禁与伦理守则校验后，向指定人物发起一次主动联系。 */
  async sendProactiveOutreach(input: {
    readonly personId: string;
    readonly text: string;
    readonly channel?: ExternalChannel;
    readonly manual?: boolean;
  }): Promise<ProactiveOutreachSendResult> {
    const trimmed = input.text.trim();
    if (!trimmed) {
      throw new RelationshipDomainError("INVALID_INPUT", "主动联系内容不能为空");
    }

    const prepared = await this.runSerialized(async () => {
      const nowIso = this.now();
      const profiles = [...(await this.store.loadProfiles())];
      const settings = (await this.store.loadSettings()) ?? createDefaultSocialSettings(nowIso);
      const person = profiles.find((item) => item.id === input.personId);
      if (!person) {
        throw new RelationshipDomainError("NOT_FOUND", `找不到人物档案：${input.personId}`);
      }

      const globalSentToday = countGlobalSentToday(profiles, nowIso);
      const gate = evaluateProactiveSocialGate({
        person,
        settings,
        globalSentToday,
        paused: this.executionControl?.isPaused() ?? false,
        nowIso,
        ...(input.manual === undefined ? {} : { manual: input.manual }),
      });

      if (!gate.allowed) {
        await this.appendAuditLocked({
          kind: "outreach.blocked",
          personId: person.id,
          summary: `主动联系被门禁拦截（${person.displayName}）：${gate.reason ?? gate.reasonCode}`,
          evidenceIds: [],
          detail: { reasonCode: gate.reasonCode ?? "BLOCKED" },
          at: nowIso,
        });
        return {
          ok: false as const,
          reasonCode: gate.reasonCode ?? "BLOCKED",
          blockedReason: gate.reason ?? "不满足主动联系条件",
        };
      }

      const individualName = await this.readIndividualName();
      const checked = validateOutboundSocialText(trimmed, {
        requireAiDisclosure: gate.requireAiDisclosure,
        individualName,
        isExternalContact: person.role === "contact",
      });

      if (!checked.ok) {
        await this.appendAuditLocked({
          kind: "ethics.blocked",
          personId: person.id,
          summary: `主动联系被伦理守则拦截（${person.displayName}）：${checked.reason}`,
          evidenceIds: [],
          detail: { code: checked.code },
          at: nowIso,
        });
        return {
          ok: false as const,
          reasonCode: checked.code,
          blockedReason: checked.reason,
        };
      }

      const target = pickTargetIdentity(person, input.channel);
      if (!target) {
        await this.appendAuditLocked({
          kind: "outreach.blocked",
          personId: person.id,
          summary: `主动联系失败（${person.displayName}）：没有可用的绑定渠道身份`,
          evidenceIds: [],
          at: nowIso,
        });
        return {
          ok: false as const,
          reasonCode: "NO_IDENTITY",
          blockedReason: "该人物还没有绑定可联系的渠道身份",
        };
      }

      const sender = this.channelSenders.get(target.channel);
      if (!sender) {
        return {
          ok: false as const,
          reasonCode: "CHANNEL_UNAVAILABLE",
          blockedReason: `渠道 ${target.channel} 当前未连接或不可用`,
        };
      }

      return {
        ok: true as const,
        person,
        target,
        sender,
        text: checked.text,
        disclosedAi: checked.disclosedAi,
        nowIso,
      };
    });

    if (!prepared.ok) {
      return {
        sent: false,
        reasonCode: prepared.reasonCode,
        blockedReason: prepared.blockedReason,
        disclosedAi: false,
      };
    }

    await prepared.sender({
      channel: prepared.target.channel,
      externalId: prepared.target.externalId,
      text: prepared.text,
    });

    await this.runSerialized(async () => {
      const profiles = [...(await this.store.loadProfiles())];
      const index = profiles.findIndex((item) => item.id === prepared.person.id);
      const evidenceId = `outreach-${createDomainId()}`;
      if (index >= 0) {
        const latest = profiles[index]!;
        profiles[index] = {
          ...latest,
          aiIdentityDisclosed: latest.aiIdentityDisclosed || prepared.disclosedAi,
          ...(prepared.disclosedAi ? { lastDisclosedAt: prepared.nowIso } : {}),
          outreachStats: recordOutreachStat(
            latest.outreachStats,
            prepared.nowIso,
            "proactive",
          ),
          updatedAt: prepared.nowIso,
        };
        await this.store.saveProfiles(profiles);
      }
      await this.store.appendInteraction({
        schemaVersion: RELATIONSHIP_SCHEMA_VERSION,
        id: evidenceId,
        personId: prepared.person.id,
        channel: prepared.target.channel,
        direction: "proactive",
        summary: `主动联系：${prepared.text.slice(0, 60)}`,
        evidenceId,
        at: prepared.nowIso,
      });
      await this.appendAuditLocked({
        kind: "outreach.allowed",
        personId: prepared.person.id,
        summary: `已向 ${prepared.person.displayName} 发起主动联系（${prepared.target.channel}）`,
        evidenceIds: [evidenceId],
        detail: { disclosedAi: prepared.disclosedAi },
        at: prepared.nowIso,
      });
    });

    return {
      sent: true,
      text: prepared.text,
      channel: prepared.target.channel,
      targetId: prepared.target.externalId,
      disclosedAi: prepared.disclosedAi,
    };
  }

  /**
   * 供 ProactiveService / LifeEngine 使用的绑定人环境式主动发送门禁。
   *
   * 严格拦截：系统急停、停聊状态、明确撤回许可、全局/个人免打扰时段与每日上限；
   * 尚未手工开启 owner 许可的旧环境/测试保持兼容不误杀。
   */
  async evaluateOwnerAmbientOutreachGate(options: {
    readonly nowIso?: string;
    readonly manual?: boolean;
  } = {}): Promise<ProactiveSocialGateResult> {
    const nowIso = options.nowIso ?? this.now();
    const profiles = await this.store.loadProfiles();
    const owner = profiles.find((item) => item.role === "owner");
    if (!owner) {
      if (this.executionControl?.isPaused()) {
        return {
          allowed: false,
          reasonCode: "SYSTEM_PAUSED",
          reason: "系统当前处于急停暂停状态",
          requireAiDisclosure: false,
        };
      }
      return { allowed: true, requireAiDisclosure: false };
    }

    const settings = (await this.store.loadSettings()) ?? createDefaultSocialSettings(nowIso);
    const globalSentToday = countGlobalSentToday(profiles, nowIso);
    return evaluateProactiveSocialGate({
      person: owner,
      settings,
      globalSentToday,
      paused: this.executionControl?.isPaused() ?? false,
      nowIso,
      ...(options.manual === undefined ? {} : { manual: options.manual }),
      ambientOwnerMode: true,
    });
  }

  /** 记录绑定人收到了一次自动主动关心/轻分享（统一计入每日上限）。 */
  async recordOwnerProactiveSent(options: {
    readonly channel?: ExternalChannel;
    readonly nowIso?: string;
    readonly summary?: string;
  } = {}): Promise<void> {
    await this.runSerialized(async () => {
      const nowIso = options.nowIso ?? this.now();
      const profiles = [...(await this.store.loadProfiles())];
      const index = profiles.findIndex((item) => item.role === "owner");
      if (index < 0) return;

      const owner = profiles[index]!;
      profiles[index] = {
        ...owner,
        outreachStats: recordOutreachStat(owner.outreachStats, nowIso, "proactive"),
        updatedAt: nowIso,
      };
      await this.store.saveProfiles(profiles);

      const evidenceId = `ambient-${createDomainId()}`;
      await this.store.appendInteraction({
        schemaVersion: RELATIONSHIP_SCHEMA_VERSION,
        id: evidenceId,
        personId: owner.id,
        channel: options.channel ?? "local",
        direction: "proactive",
        summary: options.summary ?? "自动主动关心/轻分享",
        evidenceId,
        at: nowIso,
      });
    });
  }

  /** 同步确保绑定人已记为 granted（供 /proactive on 与主界面开启主动关心时调用）。 */
  async grantOwnerConsentIfDenied(source: ConsentSource = "explicit_user"): Promise<void> {
    const owner = await this.ensureOwnerProfile();
    if (owner.proactiveConsent === "denied") {
      await this.setConsent(owner.id, "granted", {
        source,
        note: "开启主动关心时自动记录绑定人许可",
      });
    }
  }

  /** 生成只读记忆过滤函数：外部联系人绝不读取 owner 私有记忆或 local_only。 */
  async getMemoryFilter(
    personId: string,
  ): Promise<((memory: Memory) => boolean) | undefined> {
    const person = await this.getProfile(personId);
    if (!person || person.role === "owner") {
      return undefined;
    }

    return (memory: Memory): boolean => {
      const meta = readExperienceMetadata(memory);
      if (meta.privacy === "local_only") {
        return true; // excludeMemory 返回 true 表示剔除
      }
      if (meta.subjectType === "self" && meta.privacy === "public") {
        return false;
      }
      if (meta.subjectType === "person" && meta.subjectId === person.id) {
        return false;
      }
      return true;
    };
  }

  /** 生成只读关系提示上下文，供 PromptAssembler 注入。 */
  async buildPromptContext(
    personId: string,
  ): Promise<RelationshipPromptContext | undefined> {
    const [person, settings] = await Promise.all([
      this.getProfile(personId),
      this.getSettings(),
    ]);
    if (!person) return undefined;
    const nowIso = this.now();
    return {
      personId: person.id,
      displayName: person.displayName,
      role: person.role,
      metricsSummary: summarizeRelationshipMetrics(person.metrics),
      sharedTopics: person.sharedTopics,
      boundaries: person.boundaries,
      aiIdentityDisclosed: person.aiIdentityDisclosed,
      stopChatActive: isStopChatActive(person.stopChat, nowIso),
      requireAiDisclosure:
        person.role === "contact" &&
        (!person.aiIdentityDisclosed ||
          (person.lastDisclosedAt !== undefined &&
            Date.parse(nowIso) - Date.parse(person.lastDisclosedAt) >=
              settings.aiDisclosureIntervalDays * 86_400_000)),
    };
  }

  /** 校验外部联系人出站文本（兜底防冒充人类与情感操纵）。 */
  async guardOutboundText(
    personId: string,
    text: string,
  ): Promise<{ readonly text: string; readonly disclosedAi: boolean; readonly blocked: boolean }> {
    const [person, settings] = await Promise.all([
      this.getProfile(personId),
      this.getSettings(),
    ]);
    if (!person) {
      return { text, disclosedAi: false, blocked: false };
    }
    const nowIso = this.now();
    const requireAiDisclosure =
      person.role === "contact" &&
      (!person.aiIdentityDisclosed ||
        (person.lastDisclosedAt !== undefined &&
          Date.parse(nowIso) - Date.parse(person.lastDisclosedAt) >=
            settings.aiDisclosureIntervalDays * 86_400_000));
    const individualName = await this.readIndividualName();
    const checked = validateOutboundSocialText(text, {
      requireAiDisclosure,
      individualName,
      isExternalContact: person.role === "contact",
    });
    if (!checked.ok) {
      await this.runSerialized(async () => {
        await this.appendAuditLocked({
          kind: "ethics.blocked",
          personId: person.id,
          summary: `回复文本被伦理守则拦截：${checked.reason}`,
          evidenceIds: [],
          detail: { code: checked.code },
          at: nowIso,
        });
      });
      return {
        text: "我是本地运行的 AI，刚才那句话不合适，我就不发出来了。换个话题聊聊吧。",
        disclosedAi: true,
        blocked: true,
      };
    }
    return {
      text: checked.text,
      disclosedAi: checked.disclosedAi,
      blocked: false,
    };
  }

  private async setStopChatLocked(
    personId: string,
    active: boolean,
    options: {
      readonly durationMs?: number | null;
      readonly reason?: string;
      readonly triggerText?: string;
      readonly evidenceIds?: readonly string[];
    },
  ): Promise<PersonProfile> {
    const nowIso = this.now();
    const profiles = [...(await this.store.loadProfiles())];
    const index = profiles.findIndex((item) => item.id === personId);
    if (index < 0) {
      throw new RelationshipDomainError("NOT_FOUND", `找不到人物档案：${personId}`);
    }
    const current = profiles[index]!;
    const until =
      active && options.durationMs !== undefined && options.durationMs !== null
        ? new Date(Date.parse(nowIso) + options.durationMs).toISOString()
        : null;

    const next: PersonProfile = {
      ...current,
      stopChat: active
        ? {
            active: true,
            requestedAt: nowIso,
            until,
            ...(options.reason ? { reason: options.reason } : {}),
            ...(options.triggerText ? { triggerText: options.triggerText } : {}),
          }
        : {
            active: false,
            ...(options.reason ? { reason: options.reason } : {}),
          },
      updatedAt: nowIso,
    };
    profiles[index] = next;
    await this.store.saveProfiles(profiles);
    await this.appendAuditLocked({
      kind: "stop_chat.updated",
      personId: next.id,
      summary: active
        ? `${next.displayName} 已启用停聊${until ? `（至 ${until}）` : "（持续生效）"}`
        : `${next.displayName} 已解除停聊`,
      evidenceIds: options.evidenceIds ?? [],
      detail: { active, until },
      at: nowIso,
    });
    return next;
  }

  private async appendAuditLocked(input: {
    readonly kind: RelationshipAuditKind;
    readonly personId?: string;
    readonly summary: string;
    readonly evidenceIds: readonly string[];
    readonly detail?: Readonly<Record<string, unknown>>;
    readonly at: string;
  }): Promise<void> {
    await this.store.appendAudit({
      schemaVersion: RELATIONSHIP_SCHEMA_VERSION,
      id: `rel-audit-${createDomainId()}`,
      at: input.at,
      kind: input.kind,
      ...(input.personId ? { personId: input.personId } : {}),
      summary: input.summary,
      evidenceIds: [...input.evidenceIds],
      ...(input.detail ? { detail: input.detail } : {}),
    });
  }

  private async notifyQqAllowlistIfChanged(
    profiles: readonly PersonProfile[],
    settingsOverride?: SocialSettings,
  ): Promise<void> {
    if (!this.allowedQqOpenidsListener) return;
    const settings = settingsOverride ?? (await this.getSettings());
    const openids = computeAllowedQqOpenids(profiles, settings);
    await Promise.resolve(this.allowedQqOpenidsListener(openids)).catch((error) =>
      this.onError(error),
    );
  }

  private async readIndividualName(): Promise<string | null> {
    if (!this.individualReader) return null;
    try {
      const snapshot = await this.individualReader.getSnapshot();
      return snapshot.state.identity.name;
    } catch {
      return null;
    }
  }

  private runSerialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

function computeAllowedQqOpenids(
  profiles: readonly PersonProfile[],
  settings: SocialSettings,
): readonly string[] {
  const result = new Set<string>();
  for (const profile of profiles) {
    if (!settings.allowExternalQqContacts && profile.role !== "owner") {
      continue;
    }
    for (const identity of profile.identities) {
      if (identity.channel === "qq" && identity.externalId.trim()) {
        result.add(identity.externalId.trim());
      }
    }
  }
  return [...result];
}

function countGlobalSentToday(
  profiles: readonly PersonProfile[],
  nowIso: string,
): number {
  const todayKey = formatLocalDayKey(nowIso);
  let total = 0;
  for (const profile of profiles) {
    if (profile.outreachStats.dayKey === todayKey) {
      total += profile.outreachStats.sentToday;
    }
  }
  return total;
}

function pickTargetIdentity(
  person: PersonProfile,
  preferredChannel?: ExternalChannel,
): ExternalIdentity | undefined {
  if (preferredChannel) {
    return person.identities.find((item) => item.channel === preferredChannel);
  }
  return (
    person.identities.find((item) => item.channel === "qq") ??
    person.identities[0]
  );
}

function dedupeStrings(items: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function validateIntRange(
  value: number,
  min: number,
  max: number,
  label: string,
): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RelationshipDomainError("INVALID_INPUT", `${label} 必须是 ${min} 到 ${max} 的整数`);
  }
  return value;
}

function validateNonNegativeNumber(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RelationshipDomainError("INVALID_INPUT", `${label} 必须是非负数字`);
  }
  return value;
}
