import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MemoryType } from "persistent-memory";
import type { RuntimeFacade } from "../application/runtime-facade.js";
import type { DispatchRecord } from "../ports/dispatch-record-store.js";
import type { WatchRuleInput } from "watch-dispatch";
import type { ActionableError } from "../domain/actionable-error.js";
import { isOnboardingStepKey, isStepStatus } from "../domain/onboarding.js";
import type { ControlAuditQuery } from "../control-plane/audit.js";
import type {
  SoftwareScanOptions,
  SoftwareScanResult,
} from "../adapters/software/software-scanner.js";
import type { RuntimeComponents } from "./create-runtime.js";
import type { PetRuntime } from "./pet-runtime.js";
import { PetSettingsStore } from "../adapters/pet/pet-settings-store.js";
import type { PetSettingsPatch } from "../adapters/pet/kotana-pet-process.js";
import { isHomeSubdirectory } from "../domain/life.js";
import type { PersonalWorkStatus, ReflectionPeriod } from "../domain/growth.js";
import type { ControlledBodyAction } from "../domain/multimodal.js";
import type {
  DesktopBindingCoordinateSpace,
  DesktopBindingCropRect,
  DesktopBindingPrivacy,
  DesktopReadingMode,
  UpdateDesktopObserverSettingsInput,
} from "../domain/desktop-observer.js";
import type {
  GuiAction,
  GuiActionKind,
  GuiActionReceiptStatus,
  GuiCoordinateSpace,
  GuiPoint,
  GuiRegionRect,
  GuiSubmitKeyName,
  UpdateDesktopOperatorSettingsInput,
} from "../domain/desktop-operator.js";
import type {
  QqWindowFocusMode,
  UpdateQqWindowBridgeSettingsInput,
} from "../domain/qq-window-bridge.js";
import type {
  UpdateWebExplorerConfigInput,
  WebExplorerSearchDepth,
  WebExplorerSearchSelection,
} from "../ports/web-explorer.js";

/** 处理一条主界面请求；source 由传输层给出，用于来源限流与审计。 */
export type WebConsoleRequestHandler = (
  method: string,
  payload: unknown,
  source?: string,
) => Promise<unknown>;

/** 主界面接口。 */
export interface WebConsoleService {
  /** 分发一条请求；白名单外的方法直接抛错。 */
  readonly handle: WebConsoleRequestHandler;
}

/** 本轮写入长期记忆的轻提示；只包含本轮新写入或覆盖的记忆。 */
export interface WebConsoleMemoryHint {
  readonly id: string;
  readonly type: MemoryType;
  readonly content: string;
}

/** 一次主界面对话发送的结果。 */
export interface WebConsoleChatResult {
  /** 本轮处理输出，可能包含聊天回复或执行日志。 */
  readonly text: string;
  /**
   * 本轮产生的派活记录；普通聊天或桌面任务为 null。
   *
   * 主界面据此在对话流里渲染任务状态卡片，而不是把日志堆到输入框上方。
   */
  readonly dispatch?: DispatchRecord | null;
  /** 本轮出现的可操作错误；主界面据此渲染错误卡片。 */
  readonly error?: ActionableError | null;
  /** 本轮实际写入的记忆；主界面展示「Kotana 记住了什么」。 */
  readonly memoryWritten?: readonly WebConsoleMemoryHint[];
}

/** 主界面接口的附加能力。 */
export interface WebConsoleServiceOptions {
  /**
   * 发送一条消息；由调用方注入 CLI / QQ 共用的消息处理入口。
   *
   * 未提供时拒绝 chat.send，避免主界面悄悄走另一条聊天链路。
   */
  readonly handleMessage?: (
    text: string,
  ) => Promise<WebConsoleChatResult | string>;
  /** 可选注入当前桌宠运行时，供主界面读写形象与偏好设置。 */
  readonly getPetRuntime?: () => PetRuntime | undefined;
}

/** 创建主界面接口层；软件扫描结果只在本次 Kotana 进程内缓存。 */
export function createWebConsoleService(
  runtime: RuntimeComponents,
  options: WebConsoleServiceOptions = {},
): WebConsoleService {
  let softwareSnapshot: SoftwareScanResult | null = null;

  const dispatch = async (
    method: string,
    payload: unknown,
  ): Promise<unknown> => {
    switch (method) {
      case "chat.send": {
        if (options.handleMessage === undefined) {
          throw new Error("主界面未接入消息处理");
        }

        const result = await options.handleMessage(
          readString(payload, "text"),
        );

        if (typeof result === "string") {
          return { text: result, dispatch: null, error: null, memoryWritten: [] };
        }

        return {
          text: result.text,
          dispatch: result.dispatch ?? null,
          error: result.error ?? null,
          memoryWritten: result.memoryWritten ?? [],
        };
      }
      case "metadata.get":
        return {
          provider: runtime.facade.getProviderConfig(),
          activeSessionId: await runtime.sessionService.activeSessionId(),
          embedding: {
            enabled: runtime.embeddingConfig !== undefined,
            model: runtime.embeddingConfig?.model ?? null,
            error: runtime.embeddingConfigError ?? null,
          },
        };
      case "expression.status":
        return runtime.expressionRouter.getStatus();
      case "web.status":
        return runtime.webExplorerService.getStatus();
      case "web.config.get":
        return runtime.webExplorerService.getConfig();
      case "web.config.update":
        return runtime.webExplorerService.updateConfig(
          readWebExplorerConfigPatch(payload),
        );
      case "web.inspect":
        return runtime.webExplorerService.inspectUrl(
          readString(payload, "url"),
          { initiator: "user", channel: "web" },
        );
      case "web.read": {
        const url = readString(payload, "url");
        const maxChars = readOptionalPositiveInteger(payload, "maxChars");
        const skipCache = readOptionalBooleanField(payload, "skipCache");
        return runtime.webExplorerService.readPage(url, {
          ...(maxChars === undefined ? {} : { maxChars }),
          ...(skipCache === undefined ? {} : { skipCache }),
          initiator: "user",
          channel: "web",
        });
      }
      case "web.links": {
        const url = readString(payload, "url");
        const sameOriginOnly = readOptionalBooleanField(
          payload,
          "sameOriginOnly",
        );
        return runtime.webExplorerService.extractLinks(url, {
          ...(sameOriginOnly === undefined ? {} : { sameOriginOnly }),
          initiator: "user",
          channel: "web",
        });
      }
      case "web.feed": {
        const url = readString(payload, "url");
        const limit = readOptionalPositiveInteger(payload, "limit");
        return runtime.webExplorerService.readFeed(url, {
          ...(limit === undefined ? {} : { limit }),
          initiator: "user",
          channel: "web",
        });
      }
      case "web.search": {
        const query = readString(payload, "query");
        const limit = readOptionalPositiveInteger(payload, "limit");
        const language = readOptionalString(payload, "language");
        return runtime.webExplorerService.search(query, {
          ...(limit === undefined ? {} : { limit }),
          ...(language === undefined ? {} : { language }),
          initiator: "user",
          channel: "web",
        });
      }
      case "session.get":
        return runtime.facade.getSession(readString(payload, "sessionId"));
      case "session.activate":
        return runtime.sessionService.activate(readString(payload, "sessionId"));
      case "session.list":
        return runtime.facade.listSessions();
      case "memory.get":
        return runtime.facade.getMemory(readString(payload, "memoryId"));
      case "memory.list":
        return runtime.facade.listMemories(
          (payload ?? undefined) as Parameters<RuntimeFacade["listMemories"]>[0],
        );
      case "memory.search": {
        const object = readObject(payload);
        return runtime.facade.searchMemories(
          readString(object, "query"),
          object.options as Parameters<RuntimeFacade["searchMemories"]>[1],
        );
      }
      case "memory.update": {
        const object = readObject(payload);
        const id = readString(object, "id");
        const input: Record<string, unknown> = {};

        if (typeof object.content === "string") input.content = object.content;
        if (typeof object.type === "string") {
          if (!["fact", "preference", "instruction", "event", "note"].includes(object.type)) {
            throw new Error("type 必须是 fact、preference、instruction、event 或 note");
          }
          input.type = object.type;
        }
        if (Array.isArray(object.tags)) {
          input.tags = object.tags
            .filter((tag: unknown): tag is string => typeof tag === "string")
            .map((tag) => tag.trim())
            .filter(Boolean);
        }

        return runtime.memoryService.update(
          id,
          input as Parameters<RuntimeFacade["updateMemory"]>[1],
        );
      }
      case "memory.archive":
        return runtime.memoryService.archive(readString(payload, "id"));
      case "memory.delete": {
        const id = readString(payload, "id");
        const deleted = await runtime.memoryService.delete(id);
        await runtime.experienceService?.purgeEmbeddingCache([id]);
        return deleted;
      }
      case "memory.deleteConfirmed": {
        const object = readObject(payload);
        return runtime.experienceService.deleteWithConfirmation({
          memoryId: readString(object, "id"),
          confirm: object.confirm === true,
        });
      }
      case "memory.conflicts.list":
        return runtime.experienceService.listConflicts();
      case "memory.demote": {
        const object = readObject(payload);
        const weightMultiplier = readOptionalNumber(object, "weightMultiplier");
        const reason = readOptionalString(object, "reason");
        return runtime.experienceService.demoteMemory({
          memoryId: readString(object, "id"),
          ...(weightMultiplier === undefined ? {} : { weightMultiplier }),
          ...(reason === undefined ? {} : { reason }),
        });
      }
      case "memory.summarizeArchive": {
        const object = readObject(payload);
        const rawIds = object.memoryIds;
        if (!Array.isArray(rawIds) || !rawIds.every((item) => typeof item === "string")) {
          throw new Error("memoryIds 必须是字符串数组");
        }
        const summaryContent = readOptionalString(object, "summaryContent");
        const reason = readOptionalString(object, "reason");
        return runtime.experienceService.archiveWithSummary({
          memoryIds: rawIds,
          ...(summaryContent === undefined ? {} : { summaryContent }),
          ...(reason === undefined ? {} : { reason }),
        });
      }
      case "memory.resolveConflict": {
        const object = readObject(payload);
        const rawLosers = object.loserIds;
        if (!Array.isArray(rawLosers) || !rawLosers.every((item) => typeof item === "string")) {
          throw new Error("loserIds 必须是字符串数组");
        }
        const reason = readOptionalString(object, "reason");
        return runtime.experienceService.resolveConflict({
          winnerId: readString(object, "winnerId"),
          loserIds: rawLosers,
          ...(reason === undefined ? {} : { reason }),
        });
      }
      case "memory.privacy.set": {
        const object = readObject(payload);
        const privacy = object.privacy;
        if (privacy !== "public" && privacy !== "private" && privacy !== "local_only") {
          throw new Error("privacy 必须是 public、private 或 local_only");
        }
        return runtime.experienceService.setPrivacy(readString(object, "id"), privacy);
      }
      case "memory.export":
        return runtime.memoryService.exportAll();
      case "persona.get":
        return runtime.personaService.get();
      case "persona.update": {
        const object = readObject(payload);
        return runtime.personaService.update({
          ...(typeof object.name === "string" ? { name: object.name } : {}),
          ...(typeof object.summary === "string" ? { summary: object.summary } : {}),
          ...(typeof object.description === "string"
            ? { description: object.description }
            : {}),
        });
      }
      case "persona.reset":
        return runtime.personaService.reset();
      case "individual.get":
        return runtime.individualService.getSnapshot();
      case "life.get":
        return runtime.lifeEngine.getSnapshot();
      case "life.activities.list": {
        const limit = readOptionalNumber(payload, "limit");
        const since = readOptionalString(payload, "since");
        return runtime.lifeEngine.listActivities({
          ...(limit === undefined ? {} : { limit }),
          ...(since === undefined ? {} : { since }),
        });
      }
      case "life.goals.list":
        return runtime.lifeEngine.listGoals();
      case "life.home.list": {
        const subdir = readOptionalString(payload, "subdir");
        if (subdir !== undefined && !isHomeSubdirectory(subdir)) {
          throw new Error("subdir 必须是合法的个人空间子目录名称");
        }
        return runtime.lifeEngine.listHomeSpace(subdir);
      }
      case "life.home.read": {
        const object = readObject(payload);
        const relativePath = readString(object, "relativePath");
        const maxChars = readOptionalNumber(object, "maxChars");
        return runtime.lifeEngine.readHomeFile(
          relativePath,
          maxChars === undefined ? undefined : maxChars,
        );
      }
      case "life.settings.update": {
        const object = readObject(payload);
        return runtime.lifeEngine.updateSettings({
          ...(typeof object.enabled === "boolean"
            ? { enabled: object.enabled }
            : {}),
          ...(typeof object.autonomousApiEnabled === "boolean"
            ? { autonomousApiEnabled: object.autonomousApiEnabled }
            : {}),
          ...(typeof object.shareEnabled === "boolean"
            ? { shareEnabled: object.shareEnabled }
            : {}),
          ...(typeof object.tickIntervalMs === "number"
            ? { tickIntervalMs: object.tickIntervalMs }
            : {}),
          ...(typeof object.decisionIntervalMs === "number"
            ? { decisionIntervalMs: object.decisionIntervalMs }
            : {}),
          ...(typeof object.shareCooldownMs === "number"
            ? { shareCooldownMs: object.shareCooldownMs }
            : {}),
          ...(typeof object.maxSharesPerDay === "number"
            ? { maxSharesPerDay: object.maxSharesPerDay }
            : {}),
          ...(typeof object.dndStartHour === "number"
            ? { dndStartHour: object.dndStartHour }
            : {}),
          ...(typeof object.dndEndHour === "number"
            ? { dndEndHour: object.dndEndHour }
            : {}),
          ...(typeof object.webExploreEnabled === "boolean"
            ? { webExploreEnabled: object.webExploreEnabled }
            : {}),
          ...(object.webFeedUrls !== undefined
            ? { webFeedUrls: readStringArrayField(object.webFeedUrls, "webFeedUrls") }
            : {}),
          ...(object.webBookmarkUrls !== undefined
            ? {
                webBookmarkUrls: readStringArrayField(
                  object.webBookmarkUrls,
                  "webBookmarkUrls",
                ),
              }
            : {}),
          ...(typeof object.webTopicExploreEnabled === "boolean"
            ? { webTopicExploreEnabled: object.webTopicExploreEnabled }
            : {}),
          ...(typeof object.maxTopicExplorationsPerDay === "number"
            ? { maxTopicExplorationsPerDay: object.maxTopicExplorationsPerDay }
            : {}),
        });
      }
      case "life.tick": {
        const allowActivity =
          payload && typeof payload === "object" && "allowActivity" in payload
            ? (payload as Record<string, unknown>).allowActivity !== false
            : true;
        return runtime.lifeEngine.tick({ allowActivity });
      }
      case "life.books.list":
        return runtime.lifeEngine.listBookshelf();
      case "life.books.import": {
        const object = readObject(payload);
        const sourcePath = readOptionalString(object, "sourcePath");
        const fileName = readOptionalString(object, "fileName");
        const contentBase64 = readOptionalString(object, "contentBase64");
        return runtime.lifeEngine.importBook({
          ...(sourcePath === undefined ? {} : { sourcePath }),
          ...(fileName === undefined ? {} : { fileName }),
          ...(contentBase64 === undefined ? {} : { contentBase64 }),
        });
      }
      case "life.books.update": {
        const object = readObject(payload);
        const relativePath = readString(object, "relativePath");
        return runtime.lifeEngine.updateBookState({
          relativePath,
          ...(typeof object.priority === "boolean"
            ? { priority: object.priority }
            : {}),
          ...(typeof object.paused === "boolean" ? { paused: object.paused } : {}),
          ...(typeof object.resetProgress === "boolean"
            ? { resetProgress: object.resetProgress }
            : {}),
        });
      }
      case "life.books.readNow": {
        const relativePath = readOptionalString(payload, "relativePath");
        return runtime.lifeEngine.readBookNow(
          relativePath === undefined ? {} : { relativePath },
        );
      }
      case "life.explore.run": {
        const topic = readOptionalString(payload, "topic");
        const question = readOptionalString(payload, "question");
        const goalId = readOptionalString(payload, "goalId");
        const seedUrl = readOptionalString(payload, "seedUrl");
        return runtime.lifeEngine.exploreTopicNow({
          ...(topic === undefined ? {} : { topic }),
          ...(question === undefined ? {} : { question }),
          ...(goalId === undefined ? {} : { goalId }),
          ...(seedUrl === undefined ? {} : { seedUrl }),
        });
      }
      case "life.sources.list": {
        const statusRaw = readOptionalString(payload, "status");
        const status =
          statusRaw === "pending" ||
          statusRaw === "approved" ||
          statusRaw === "dismissed"
            ? statusRaw
            : undefined;
        return runtime.lifeEngine.listSourceRecommendations(
          status === undefined ? {} : { status },
        );
      }
      case "life.sources.decide": {
        const object = readObject(payload);
        const id = readString(object, "id");
        const decisionRaw = readString(object, "decision");
        if (decisionRaw !== "approve" && decisionRaw !== "dismiss") {
          throw new Error('decision 必须是 "approve" 或 "dismiss"');
        }
        const kindRaw = readOptionalString(object, "kind");
        if (kindRaw !== undefined && kindRaw !== "feed" && kindRaw !== "bookmark") {
          throw new Error('kind 必须是 "feed" 或 "bookmark"');
        }
        const note = readOptionalString(object, "note");
        return runtime.lifeEngine.decideSourceRecommendation({
          id,
          decision: decisionRaw,
          ...(kindRaw === undefined ? {} : { kind: kindRaw }),
          ...(note === undefined ? {} : { note }),
        });
      }
      case "growth.get":
        return runtime.growthService.getSummary();
      case "growth.interests.list":
        return runtime.growthService.listInterests();
      case "growth.goals.list":
        return runtime.growthService.listGoals();
      case "growth.works.list":
        return runtime.growthService.listWorks();
      case "growth.skills.list":
        return runtime.growthService.listSkills();
      case "growth.reflections.list": {
        const periodRaw = readOptionalString(payload, "period");
        const period =
          periodRaw === "daily" || periodRaw === "weekly" || periodRaw === "monthly"
            ? (periodRaw as ReflectionPeriod)
            : undefined;
        const limit = readOptionalNumber(payload, "limit");
        return runtime.growthService.listReflections({
          ...(period === undefined ? {} : { period }),
          ...(limit === undefined ? {} : { limit }),
        });
      }
      case "growth.audit.list": {
        const limit = readOptionalNumber(payload, "limit");
        const since = readOptionalString(payload, "since");
        return runtime.growthService.listAudits({
          ...(limit === undefined ? {} : { limit }),
          ...(since === undefined ? {} : { since }),
        });
      }
      case "growth.sync":
        return runtime.growthService.syncFromLifeActivities();
      case "growth.reflection.run": {
        const object = readObject(payload);
        const period = object.period;
        if (period !== "daily" && period !== "weekly" && period !== "monthly") {
          throw new Error("period 必须是 daily、weekly 或 monthly");
        }
        return runtime.growthService.runReflection(period, {
          force: object.force === true,
        });
      }
      case "growth.goal.create": {
        const object = readObject(payload);
        const planSteps = Array.isArray(object.planSteps)
          ? object.planSteps.filter((s): s is string => typeof s === "string")
          : undefined;
        const sourceEvidenceIds = Array.isArray(object.sourceEvidenceIds)
          ? object.sourceEvidenceIds.filter(
              (s): s is string => typeof s === "string",
            )
          : undefined;
        return runtime.growthService.createGoal({
          title: readString(object, "title"),
          why: readString(object, "why"),
          ...(planSteps === undefined ? {} : { planSteps }),
          ...(sourceEvidenceIds === undefined ? {} : { sourceEvidenceIds }),
        });
      }
      case "growth.work.advance": {
        const object = readObject(payload);
        const motivation = readOptionalString(object, "motivation");
        const content = readOptionalString(object, "content");
        const revisionSummary = readOptionalString(object, "revisionSummary");
        const relatedGoalId = readOptionalString(object, "relatedGoalId");
        const statusRaw = readOptionalString(object, "status");
        const status =
          statusRaw === "draft" ||
          statusRaw === "in_progress" ||
          statusRaw === "completed" ||
          statusRaw === "archived"
            ? (statusRaw as PersonalWorkStatus)
            : undefined;
        return runtime.growthService.createOrAdvanceWork({
          title: readString(object, "title"),
          ...(motivation === undefined ? {} : { motivation }),
          ...(content === undefined ? {} : { content }),
          ...(revisionSummary === undefined ? {} : { revisionSummary }),
          ...(relatedGoalId === undefined ? {} : { relatedGoalId }),
          ...(status === undefined ? {} : { status }),
        });
      }
      case "individual.audit.list": {
        const limit = readOptionalNumber(payload, "limit");
        const since = readOptionalString(payload, "since");
        return runtime.individualService.listPersonalityAudits({
          ...(limit === undefined ? {} : { limit }),
          ...(since === undefined ? {} : { since }),
        });
      }
      case "individual.name.set": {
        const object = readObject(payload);
        const rawName = object.name;
        if (rawName !== null && typeof rawName !== "string") {
          throw new Error("name 必须是字符串或 null");
        }
        return runtime.individualService.setName(
          rawName,
          typeof object.reason === "string" ? object.reason : "主界面命名",
        );
      }
      case "individual.style.update": {
        const object = readObject(payload);
        return runtime.individualService.updateExpressionStyle({
          ...(object.sentenceLength === "concise" ||
          object.sentenceLength === "balanced" ||
          object.sentenceLength === "elaborate"
            ? { sentenceLength: object.sentenceLength }
            : {}),
          ...(typeof object.humorFrequency === "number"
            ? { humorFrequency: object.humorFrequency }
            : {}),
          ...(typeof object.emojiFrequency === "number"
            ? { emojiFrequency: object.emojiFrequency }
            : {}),
          ...(typeof object.formality === "number"
            ? { formality: object.formality }
            : {}),
          ...(typeof object.directness === "number"
            ? { directness: object.directness }
            : {}),
          ...(typeof object.preferredAddressing === "string"
            ? { preferredAddressing: object.preferredAddressing }
            : {}),
          ...(Array.isArray(object.habitualPhrases)
            ? {
                habitualPhrases: object.habitualPhrases.filter(
                  (item): item is string => typeof item === "string",
                ),
              }
            : {}),
          ...(Array.isArray(object.avoidedPhrases)
            ? {
                avoidedPhrases: object.avoidedPhrases.filter(
                  (item): item is string => typeof item === "string",
                ),
              }
            : {}),
        });
      }
      case "individual.template.apply": {
        const object = readObject(payload);
        if (
          object.template !== "fresh_birth" &&
          object.template !== "legacy_dafeiyu"
        ) {
          throw new Error("template 必须是 fresh_birth 或 legacy_dafeiyu");
        }
        return runtime.individualService.applyTemplate(object.template);
      }
      case "individual.personality.evolve": {
        const object = readObject(payload);
        const rawDeltas = readObject(object.deltas);
        const evidenceIds = Array.isArray(object.evidenceIds)
          ? object.evidenceIds.filter(
              (item): item is string => typeof item === "string",
            )
          : [];
        return runtime.individualService.evolvePersonality({
          actor: "authorized_admin_adjustment",
          reason: typeof object.reason === "string" ? object.reason : "",
          evidenceIds,
          deltas: rawDeltas as Record<string, number>,
        });
      }
      case "individual.personality.rollback": {
        const object = readObject(payload);
        return runtime.individualService.rollbackPersonality({
          targetChangeId: readString(object, "targetChangeId"),
          reason:
            typeof object.reason === "string"
              ? object.reason
              : "主界面确认回滚人格变更",
        });
      }
      case "proactive.get":
        return runtime.proactiveService.status();
      case "proactive.update": {
        const object = readObject(payload);
        if (object.enabled === true) {
          await runtime.relationshipService
            ?.grantOwnerConsentIfDenied("console")
            .catch(() => undefined);
        }
        return runtime.proactiveService.configure({
          ...(typeof object.enabled === "boolean" ? { enabled: object.enabled } : {}),
          ...(typeof object.intervalMinutes === "number"
            ? { intervalMinutes: object.intervalMinutes }
            : {}),
        });
      }
      case "relations.list":
        return runtime.relationshipService.listProfiles();
      case "relations.get": {
        const object = readObject(payload);
        const detail = await runtime.relationshipService.getPersonDetail(
          readString(object, "personId"),
          {
            ...(typeof object.interactionLimit === "number"
              ? { interactionLimit: object.interactionLimit }
              : {}),
          },
        );
        if (!detail) {
          throw new Error("找不到指定人物档案");
        }
        return detail;
      }
      case "relations.settings.get":
        return runtime.relationshipService.getSettings();
      case "relations.settings.update": {
        const object = readObject(payload);
        return runtime.relationshipService.updateSettings({
          ...(typeof object.enabled === "boolean"
            ? { enabled: object.enabled }
            : {}),
          ...(typeof object.allowExternalQqContacts === "boolean"
            ? { allowExternalQqContacts: object.allowExternalQqContacts }
            : {}),
          ...(isPlainObject(object.defaultDnd)
            ? {
                defaultDnd: {
                  enabled: Boolean(object.defaultDnd.enabled),
                  startHour: Number(object.defaultDnd.startHour),
                  endHour: Number(object.defaultDnd.endHour),
                },
              }
            : {}),
          ...(typeof object.globalMaxProactivePerDay === "number"
            ? { globalMaxProactivePerDay: object.globalMaxProactivePerDay }
            : {}),
          ...(typeof object.defaultPersonMaxProactivePerDay === "number"
            ? {
                defaultPersonMaxProactivePerDay:
                  object.defaultPersonMaxProactivePerDay,
              }
            : {}),
          ...(typeof object.defaultCooldownMs === "number"
            ? { defaultCooldownMs: object.defaultCooldownMs }
            : {}),
          ...(typeof object.aiDisclosureIntervalDays === "number"
            ? { aiDisclosureIntervalDays: object.aiDisclosureIntervalDays }
            : {}),
        });
      }
      case "relations.audit.list": {
        const object = readObject(payload);
        return runtime.relationshipService.listAudits({
          ...(typeof object.personId === "string" && object.personId.trim()
            ? { personId: object.personId.trim() }
            : {}),
          ...(typeof object.since === "string" && object.since.trim()
            ? { since: object.since.trim() }
            : {}),
          ...(typeof object.limit === "number" ? { limit: object.limit } : {}),
        });
      }
      case "relations.person.create": {
        const object = readObject(payload);
        const role =
          object.role === "owner" || object.role === "contact"
            ? object.role
            : "contact";
        const consent =
          object.proactiveConsent === "granted" ||
          object.proactiveConsent === "revoked" ||
          object.proactiveConsent === "denied"
            ? object.proactiveConsent
            : "denied";
        return runtime.relationshipService.createPerson({
          displayName: readString(object, "displayName"),
          role,
          ...(typeof object.note === "string" ? { note: object.note } : {}),
          ...(typeof object.qqOpenid === "string" && object.qqOpenid.trim()
            ? { qqOpenid: object.qqOpenid.trim() }
            : {}),
          ...(Array.isArray(object.sharedTopics)
            ? {
                sharedTopics: object.sharedTopics.filter(
                  (item): item is string => typeof item === "string",
                ),
              }
            : {}),
          ...(Array.isArray(object.boundaries)
            ? {
                boundaries: object.boundaries.filter(
                  (item): item is string => typeof item === "string",
                ),
              }
            : {}),
          proactiveConsent: consent,
          consentSource: "console",
        });
      }
      case "relations.person.update": {
        const object = readObject(payload);
        return runtime.relationshipService.updatePerson(
          readString(object, "personId"),
          {
            ...(typeof object.displayName === "string"
              ? { displayName: object.displayName }
              : {}),
            ...(typeof object.note === "string" ? { note: object.note } : {}),
            ...(Array.isArray(object.sharedTopics)
              ? {
                  sharedTopics: object.sharedTopics.filter(
                    (item): item is string => typeof item === "string",
                  ),
                }
              : {}),
            ...(Array.isArray(object.boundaries)
              ? {
                  boundaries: object.boundaries.filter(
                    (item): item is string => typeof item === "string",
                  ),
                }
              : {}),
            ...(isPlainObject(object.dnd)
              ? {
                  dnd: {
                    enabled: Boolean(object.dnd.enabled),
                    startHour: Number(object.dnd.startHour),
                    endHour: Number(object.dnd.endHour),
                  },
                }
              : {}),
            ...(isPlainObject(object.frequencyLimit)
              ? {
                  frequencyLimit: {
                    maxProactivePerDay: Number(
                      object.frequencyLimit.maxProactivePerDay,
                    ),
                    minCooldownMs: Number(object.frequencyLimit.minCooldownMs),
                  },
                }
              : {}),
          },
        );
      }
      case "relations.consent.set": {
        const object = readObject(payload);
        const consent = readString(object, "consent");
        if (consent !== "denied" && consent !== "granted" && consent !== "revoked") {
          throw new Error("consent 必须是 denied、granted 或 revoked");
        }
        return runtime.relationshipService.setConsent(
          readString(object, "personId"),
          consent,
          {
            source: "console",
            ...(typeof object.note === "string" ? { note: object.note } : {}),
          },
        );
      }
      case "relations.stopChat.set": {
        const object = readObject(payload);
        return runtime.relationshipService.setStopChat(
          readString(object, "personId"),
          readBoolean(object.active, "active"),
          {
            ...(typeof object.durationMs === "number"
              ? { durationMs: object.durationMs }
              : object.durationMs === null
                ? { durationMs: null }
                : {}),
            ...(typeof object.reason === "string" ? { reason: object.reason } : {}),
          },
        );
      }
      case "relations.identity.bind": {
        const object = readObject(payload);
        const channel = readString(object, "channel");
        if (
          channel !== "qq" &&
          channel !== "cli" &&
          channel !== "web" &&
          channel !== "local"
        ) {
          throw new Error("channel 必须是 qq、cli、web 或 local");
        }
        return runtime.relationshipService.bindIdentity(
          readString(object, "personId"),
          {
            channel,
            externalId: readString(object, "externalId"),
            verified: typeof object.verified === "boolean" ? object.verified : true,
          },
        );
      }
      case "relations.outreach.preview": {
        const object = readObject(payload);
        return runtime.relationshipService.previewProactiveOutreach(
          readString(object, "personId"),
          readString(object, "text"),
          {
            ...(typeof object.manual === "boolean"
              ? { manual: object.manual }
              : {}),
          },
        );
      }
      case "relations.outreach.send": {
        const object = readObject(payload);
        const channel =
          object.channel === "qq" ||
          object.channel === "cli" ||
          object.channel === "web" ||
          object.channel === "local"
            ? object.channel
            : undefined;
        return runtime.relationshipService.sendProactiveOutreach({
          personId: readString(object, "personId"),
          text: readString(object, "text"),
          ...(channel ? { channel } : {}),
          ...(typeof object.manual === "boolean"
            ? { manual: object.manual }
            : {}),
        });
      }
      case "environment.get":
        return runtime.environmentService.observe();
      case "environment.refresh":
        return runtime.environmentService.observe({ forceRefresh: true });
      case "environment.settings.get":
        return runtime.environmentService.getSettings();
      case "environment.settings.update": {
        const object = readObject(payload);
        return runtime.environmentService.updateSettings({
          ...(typeof object.enabled === "boolean"
            ? { enabled: object.enabled }
            : {}),
          ...(typeof object.injectToPrompt === "boolean"
            ? { injectToPrompt: object.injectToPrompt }
            : {}),
          ...(typeof object.suppressLightShareWhenOwnerFocused === "boolean"
            ? {
                suppressLightShareWhenOwnerFocused:
                  object.suppressLightShareWhenOwnerFocused,
              }
            : {}),
          ...(typeof object.focusThresholdMs === "number"
            ? { focusThresholdMs: object.focusThresholdMs }
            : {}),
        });
      }
      case "environment.audit.list": {
        const object = readObject(payload);
        return runtime.environmentService.listAudits({
          ...(typeof object.limit === "number" ? { limit: object.limit } : {}),
          ...(typeof object.since === "string" && object.since.trim()
            ? { since: object.since.trim() }
            : {}),
        });
      }
      case "multimodal.get":
        return runtime.multimodalService.getSnapshot();
      case "multimodal.observations.list": {
        const object = isPlainObject(payload) ? payload : {};
        const kind = object["kind"];
        if (kind !== undefined && kind !== "image" && kind !== "audio") {
          throw new Error("kind 必须是 image 或 audio");
        }
        return runtime.multimodalService.listObservations({
          ...(kind === undefined ? {} : { kind }),
          ...(typeof object["limit"] === "number"
            ? { limit: object["limit"] }
            : {}),
        });
      }
      case "multimodal.receipts.list": {
        const limit = readOptionalNumber(payload, "limit");
        return runtime.multimodalService.listReceipts(limit);
      }
      case "multimodal.audit.list": {
        const limit = readOptionalNumber(payload, "limit");
        return runtime.multimodalService.listAudits(limit);
      }
      case "multimodal.settings.update": {
        const object = readObject(payload);
        const capRaw = isPlainObject(object["capabilities"])
          ? object["capabilities"]
          : undefined;
        const capabilities: Record<string, boolean> = {};
        if (capRaw) {
          for (const key of [
            "workspace_read",
            "workspace_write",
            "host_open_url",
            "host_launch_app",
            "speech_tts",
          ] as const) {
            if (typeof capRaw[key] === "boolean") {
              capabilities[key] = capRaw[key];
            }
          }
        }
        return runtime.multimodalService.updateSettings({
          ...(typeof object.bodyEnabled === "boolean"
            ? { bodyEnabled: object.bodyEnabled }
            : {}),
          ...(typeof object.visionOutboundEnabled === "boolean"
            ? { visionOutboundEnabled: object.visionOutboundEnabled }
            : {}),
          ...(typeof object.audioOutboundEnabled === "boolean"
            ? { audioOutboundEnabled: object.audioOutboundEnabled }
            : {}),
          ...(typeof object.ttsEnabled === "boolean"
            ? { ttsEnabled: object.ttsEnabled }
            : {}),
          ...(typeof object.maxImageBytes === "number"
            ? { maxImageBytes: object.maxImageBytes }
            : {}),
          ...(typeof object.maxAudioBytes === "number"
            ? { maxAudioBytes: object.maxAudioBytes }
            : {}),
          ...(Object.keys(capabilities).length > 0 ? { capabilities } : {}),
        });
      }
      case "multimodal.image.inspect": {
        const object = readObject(payload);
        const source = object.source === "workspace" ? "workspace" : "home";
        const mode =
          object.mode === "vision_describe" ||
          object.mode === "vision_ocr" ||
          object.mode === "metadata_only"
            ? object.mode
            : "metadata_only";
        const privacy =
          object.privacy === "local_only" ? "local_only" : "private";
        return runtime.multimodalService.inspectImage({
          source,
          relativePath: readString(payload, "relativePath"),
          ...(typeof object.rootId === "string" && object.rootId.trim()
            ? { rootId: object.rootId.trim() }
            : {}),
          mode,
          privacy,
          ...(typeof object.prompt === "string" && object.prompt.trim()
            ? { prompt: object.prompt.trim() }
            : {}),
          channel: "web",
        });
      }
      case "multimodal.audio.inspect": {
        const object = readObject(payload);
        const source = object.source === "workspace" ? "workspace" : "home";
        const mode =
          object.mode === "audio_transcribe" || object.mode === "metadata_only"
            ? object.mode
            : "metadata_only";
        const privacy =
          object.privacy === "local_only" ? "local_only" : "private";
        return runtime.multimodalService.inspectAudio({
          source,
          relativePath: readString(payload, "relativePath"),
          ...(typeof object.rootId === "string" && object.rootId.trim()
            ? { rootId: object.rootId.trim() }
            : {}),
          mode,
          privacy,
          channel: "web",
        });
      }
      case "body.root.add": {
        const object = readObject(payload);
        return runtime.multimodalService.addAuthorizedRoot({
          path: readString(payload, "path"),
          label: readString(payload, "label"),
          permission:
            object.permission === "read_write" ? "read_write" : "read",
          confirm: object.confirm === true,
        });
      }
      case "body.root.remove":
        return {
          removed: await runtime.multimodalService.removeAuthorizedRoot(
            readString(payload, "rootId"),
          ),
        };
      case "body.action.execute": {
        const object = readObject(payload);
        const action = parseControlledBodyAction(object.action);
        return runtime.multimodalService.executeBodyAction({
          action,
          confirm: object.confirm === true,
          ...(typeof object.recordExperience === "boolean"
            ? { recordExperience: object.recordExperience }
            : {}),
        });
      }
      case "desktop.get":
        return runtime.desktopObserverService.getSnapshot();
      case "desktop.windows.list": {
        const object = readObject(payload);
        const pid = readOptionalPositiveInteger(payload, "pid");
        return runtime.desktopObserverService.listWindows({
          ...(typeof object.processName === "string" && object.processName.trim()
            ? { processName: object.processName.trim() }
            : {}),
          ...(typeof object.titleContains === "string" && object.titleContains
            ? { titleContains: object.titleContains }
            : {}),
          ...(pid === undefined ? {} : { pid }),
          ...(typeof object.includeMinimized === "boolean"
            ? { includeMinimized: object.includeMinimized }
            : {}),
          ...(typeof object.includeHidden === "boolean"
            ? { includeHidden: object.includeHidden }
            : {}),
          ...(typeof object.includeCloaked === "boolean"
            ? { includeCloaked: object.includeCloaked }
            : {}),
        });
      }
      case "desktop.observations.list": {
        const object = readObject(payload);
        const limit = readOptionalPositiveInteger(payload, "limit");
        return runtime.desktopObserverService.listObservations({
          ...(typeof object.bindingId === "string" && object.bindingId.trim()
            ? { bindingId: object.bindingId.trim() }
            : {}),
          ...(limit === undefined ? {} : { limit }),
        });
      }
      case "desktop.audit.list": {
        const limit = readOptionalPositiveInteger(payload, "limit");
        return runtime.desktopObserverService.listAudits(limit ?? 50);
      }
      case "desktop.settings.update": {
        const object = readObject(payload);
        const patch: UpdateDesktopObserverSettingsInput = {
          ...(typeof object.visionOutboundEnabled === "boolean"
            ? { visionOutboundEnabled: object.visionOutboundEnabled }
            : {}),
          ...(typeof object.ocrPreScreenEnabled === "boolean"
            ? { ocrPreScreenEnabled: object.ocrPreScreenEnabled }
            : {}),
          ...(typeof object.ocrLanguage === "string"
            ? { ocrLanguage: object.ocrLanguage }
            : {}),
          ...(typeof object.ocrScaleFactor === "number"
            ? { ocrScaleFactor: object.ocrScaleFactor }
            : {}),
          ...(typeof object.visionMaxTokens === "number"
            ? { visionMaxTokens: object.visionMaxTokens }
            : {}),
          ...(typeof object.pollingEnabled === "boolean"
            ? { pollingEnabled: object.pollingEnabled }
            : {}),
          ...(typeof object.pollIntervalMs === "number"
            ? { pollIntervalMs: object.pollIntervalMs }
            : {}),
          ...(typeof object.diffPixelDeltaThreshold === "number"
            ? { diffPixelDeltaThreshold: object.diffPixelDeltaThreshold }
            : {}),
          ...(typeof object.diffMinChangedPixelRatio === "number"
            ? { diffMinChangedPixelRatio: object.diffMinChangedPixelRatio }
            : {}),
          ...(typeof object.diffMinDHashDistance === "number"
            ? { diffMinDHashDistance: object.diffMinDHashDistance }
            : {}),
          ...(typeof object.injectToPrompt === "boolean"
            ? { injectToPrompt: object.injectToPrompt }
            : {}),
          ...(typeof object.notifyOnChange === "boolean"
            ? { notifyOnChange: object.notifyOnChange }
            : {}),
          ...(typeof object.notifyCooldownMs === "number"
            ? { notifyCooldownMs: object.notifyCooldownMs }
            : {}),
        };
        return runtime.desktopObserverService.updateSettings(patch);
      }
      case "desktop.binding.add": {
        const object = readObject(payload);
        const targetRaw = readObject(object.target);
        const hwnd = readString(targetRaw, "hwnd");
        const pid = readOptionalPositiveInteger(targetRaw, "pid");
        const processStartTime = readString(targetRaw, "processStartTime");
        if (pid === undefined) {
          throw new Error("desktop.binding.add 的 target.pid 必须是正整数");
        }
        const crop = parseDesktopCropRect(object.crop);
        const coordinateSpace: DesktopBindingCoordinateSpace =
          object.coordinateSpace === "client" ? "client" : "window";
        const readingMode: DesktopReadingMode =
          object.readingMode === "general_screen"
            ? "general_screen"
            : "chat_transcript";
        const privacy: DesktopBindingPrivacy =
          object.privacy === "local_only" ? "local_only" : "private";
        return runtime.desktopObserverService.bindWindow({
          label: readString(payload, "label"),
          target: { hwnd, pid, processStartTime },
          ...(crop === undefined ? {} : { crop }),
          coordinateSpace,
          readingMode,
          privacy,
          ...(typeof object.visionEnabled === "boolean"
            ? { visionEnabled: object.visionEnabled }
            : {}),
          ...(typeof object.requireOcrTextChange === "boolean"
            ? { requireOcrTextChange: object.requireOcrTextChange }
            : {}),
          ...(typeof object.enabled === "boolean"
            ? { enabled: object.enabled }
            : {}),
          confirm: object.confirm === true,
        });
      }
      case "desktop.binding.update": {
        const object = readObject(payload);
        const bindingId = readString(payload, "bindingId");
        const crop =
          object.crop === null
            ? null
            : parseDesktopCropRect(object.crop);
        return runtime.desktopObserverService.updateBinding(bindingId, {
          ...(typeof object.label === "string" ? { label: object.label } : {}),
          ...(crop === undefined ? {} : { crop }),
          ...(object.coordinateSpace === "window" ||
          object.coordinateSpace === "client"
            ? { coordinateSpace: object.coordinateSpace }
            : {}),
          ...(object.readingMode === "chat_transcript" ||
          object.readingMode === "general_screen"
            ? { readingMode: object.readingMode }
            : {}),
          ...(object.privacy === "private" || object.privacy === "local_only"
            ? { privacy: object.privacy }
            : {}),
          ...(typeof object.visionEnabled === "boolean"
            ? { visionEnabled: object.visionEnabled }
            : {}),
          ...(typeof object.requireOcrTextChange === "boolean"
            ? { requireOcrTextChange: object.requireOcrTextChange }
            : {}),
          ...(typeof object.enabled === "boolean"
            ? { enabled: object.enabled }
            : {}),
        });
      }
      case "desktop.binding.remove":
        return {
          removed: await runtime.desktopObserverService.removeBinding(
            readString(payload, "bindingId"),
          ),
        };
      case "desktop.observe": {
        const object = readObject(payload);
        return runtime.desktopObserverService.observeBinding(
          readString(payload, "bindingId"),
          {
            initiator: "user",
            channel: "web",
            ...(typeof object.forceVision === "boolean"
              ? { forceVision: object.forceVision }
              : {}),
            ...(typeof object.customPrompt === "string" &&
            object.customPrompt.trim()
              ? { customPrompt: object.customPrompt.trim() }
              : {}),
          },
        );
      }
      case "desktop.uia.inspect": {
        const object = readObject(payload);
        const maxDepth = readOptionalNonNegativeInteger(payload, "maxDepth");
        const maxNodes = readOptionalPositiveInteger(payload, "maxNodes");
        return runtime.desktopObserverService.inspectUiaTree(
          readString(payload, "bindingId"),
          {
            ...(maxDepth === undefined ? {} : { maxDepth }),
            ...(maxNodes === undefined ? {} : { maxNodes }),
            ...(typeof object.includeOffscreen === "boolean"
              ? { includeOffscreen: object.includeOffscreen }
              : {}),
          },
        );
      }
      case "gui.get":
        return runtime.desktopOperatorService.getSnapshot();
      case "gui.settings.update": {
        const object = readObject(payload);
        const enabled = readOptionalBooleanField(object, "enabled");
        const allowChatProposals = readOptionalBooleanField(
          object,
          "allowChatProposals",
        );
        const maxActionsPerMinute = readOptionalNumberStrict(
          object,
          "maxActionsPerMinute",
        );
        const maxConsecutiveFailures = readOptionalNumberStrict(
          object,
          "maxConsecutiveFailures",
        );
        const maxTextLength = readOptionalNumberStrict(object, "maxTextLength");
        const captureFrameFingerprints = readOptionalBooleanField(
          object,
          "captureFrameFingerprints",
        );
        const approvalTimeoutMs = readOptionalNumberStrict(
          object,
          "approvalTimeoutMs",
        );
        const patch: UpdateDesktopOperatorSettingsInput = {
          ...(enabled === undefined ? {} : { enabled }),
          ...(allowChatProposals === undefined ? {} : { allowChatProposals }),
          ...(maxActionsPerMinute === undefined ? {} : { maxActionsPerMinute }),
          ...(maxConsecutiveFailures === undefined
            ? {}
            : { maxConsecutiveFailures }),
          ...(maxTextLength === undefined ? {} : { maxTextLength }),
          ...(captureFrameFingerprints === undefined
            ? {}
            : { captureFrameFingerprints }),
          ...(approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs }),
        };
        return runtime.desktopOperatorService.updateSettings(patch);
      }
      case "gui.grant.add": {
        const object = readObject(payload);
        const targetRaw = readObject(object.target);
        const hwnd = readString(targetRaw, "hwnd");
        const pid = readOptionalPositiveInteger(targetRaw, "pid");
        const processStartTime = readString(targetRaw, "processStartTime");
        if (pid === undefined) {
          throw new Error("gui.grant.add 的 target.pid 必须是正整数");
        }
        const allowedActions = parseGuiActionKinds(object.allowedActions);
        const allowedRegions = parseGuiRegions(object.allowedRegions);
        const coordinateSpace =
          parseOptionalGuiCoordinateSpace(object.coordinateSpace) ?? "client";
        const allowActivate = readOptionalBooleanField(object, "allowActivate");
        const enabled = readOptionalBooleanField(object, "enabled");
        let observerBindingId: string | undefined;
        if (object.observerBindingId !== undefined) {
          if (typeof object.observerBindingId !== "string") {
            throw new Error("observerBindingId 必须是字符串");
          }
          const trimmed = object.observerBindingId.trim();
          observerBindingId = trimmed || undefined;
        }
        return runtime.desktopOperatorService.addGrant({
          label: readString(payload, "label"),
          target: { hwnd, pid, processStartTime },
          allowedActions,
          allowedRegions,
          coordinateSpace,
          ...(allowActivate === undefined ? {} : { allowActivate }),
          ...(observerBindingId === undefined ? {} : { observerBindingId }),
          ...(enabled === undefined ? {} : { enabled }),
          confirm: object.confirm === true,
        });
      }
      case "gui.grant.update": {
        const object = readObject(payload);
        const grantId = readString(payload, "grantId");
        if (object.label !== undefined && typeof object.label !== "string") {
          throw new Error("label 必须是字符串");
        }
        const coordinateSpace = parseOptionalGuiCoordinateSpace(
          object.coordinateSpace,
        );
        const allowActivate = readOptionalBooleanField(object, "allowActivate");
        const enabled = readOptionalBooleanField(object, "enabled");
        let observerBindingId: string | null | undefined;
        if (object.observerBindingId === null) {
          observerBindingId = null;
        } else if (object.observerBindingId !== undefined) {
          if (typeof object.observerBindingId !== "string") {
            throw new Error("observerBindingId 必须是字符串或 null");
          }
          observerBindingId = object.observerBindingId;
        }
        return runtime.desktopOperatorService.updateGrant(
          grantId,
          {
            ...(object.label === undefined ? {} : { label: object.label }),
            ...(object.allowedActions === undefined
              ? {}
              : { allowedActions: parseGuiActionKinds(object.allowedActions) }),
            ...(object.allowedRegions === undefined
              ? {}
              : { allowedRegions: parseGuiRegions(object.allowedRegions) }),
            ...(coordinateSpace === undefined ? {} : { coordinateSpace }),
            ...(allowActivate === undefined ? {} : { allowActivate }),
            ...(observerBindingId === undefined ? {} : { observerBindingId }),
            ...(enabled === undefined ? {} : { enabled }),
          },
          { confirm: object.confirm === true },
        );
      }
      case "gui.grant.remove":
        return {
          removed: await runtime.desktopOperatorService.removeGrant(
            readString(payload, "grantId"),
          ),
        };
      case "gui.preflight": {
        const object = readObject(payload);
        const coordinateSpace = parseOptionalGuiCoordinateSpace(
          object.coordinateSpace,
        );
        const point =
          object.point === undefined ? undefined : parseGuiPoint(object.point);
        return runtime.desktopOperatorService.preflightGrant(
          readString(payload, "grantId"),
          {
            ...(coordinateSpace === undefined ? {} : { coordinateSpace }),
            ...(point === undefined ? {} : { point }),
          },
        );
      }
      case "gui.action.execute": {
        const object = readObject(payload);
        const action = parseGuiAction(object.action);
        const confirm = readOptionalBooleanField(object, "confirm");
        return runtime.desktopOperatorService.executeAction({
          grantId: readString(payload, "grantId"),
          action,
          confirm: confirm === true,
          origin: "web",
        });
      }
      case "gui.receipts.list": {
        const object = readObject(payload);
        const limit = readOptionalPositiveInteger(payload, "limit");
        let grantId: string | undefined;
        if (object.grantId !== undefined) {
          if (typeof object.grantId !== "string") {
            throw new Error("grantId 必须是字符串");
          }
          grantId = object.grantId.trim() || undefined;
        }
        let status: GuiActionReceiptStatus | undefined;
        if (object.status !== undefined) {
          if (typeof object.status !== "string" || !isGuiReceiptStatus(object.status)) {
            throw new Error(`不支持的 GUI 回执状态：${String(object.status)}`);
          }
          status = object.status;
        }
        return runtime.desktopOperatorService.listReceipts({
          ...(grantId === undefined ? {} : { grantId }),
          ...(status === undefined ? {} : { status }),
          ...(limit === undefined ? {} : { limit }),
        });
      }
      case "gui.audit.list": {
        const limit = readOptionalPositiveInteger(payload, "limit");
        return runtime.desktopOperatorService.listAudits(limit ?? 50);
      }
      case "qqwin.get":
        return runtime.qqWindowBridgeService.getSnapshot();
      case "qqwin.windows.list":
        return runtime.qqWindowBridgeService.listCandidateWindows();
      case "qqwin.settings.update": {
        const object = readObject(payload);
        const enabled = readOptionalBooleanField(object, "enabled");
        const pollingEnabled = readOptionalBooleanField(object, "pollingEnabled");
        const pollIntervalMs = readOptionalNumberStrict(object, "pollIntervalMs");
        let focusMode: QqWindowFocusMode | undefined;
        if (object.focusMode !== undefined) {
          if (
            object.focusMode !== "queue_wait" &&
            object.focusMode !== "temporary_activate_restore"
          ) {
            throw new Error(
              "focusMode 必须是 queue_wait 或 temporary_activate_restore",
            );
          }
          focusMode = object.focusMode;
        }
        const ocrPreScreenEnabled = readOptionalBooleanField(
          object,
          "ocrPreScreenEnabled",
        );
        let ocrLanguage: string | undefined;
        if (object.ocrLanguage !== undefined) {
          if (typeof object.ocrLanguage !== "string") {
            throw new Error("ocrLanguage 必须是字符串");
          }
          ocrLanguage = object.ocrLanguage;
        }
        const ocrScaleFactor = readOptionalNumberStrict(object, "ocrScaleFactor");
        const visionMaxTokens = readOptionalNumberStrict(object, "visionMaxTokens");
        const maxRepliesPerMinute = readOptionalNumberStrict(
          object,
          "maxRepliesPerMinute",
        );
        const maxConsecutiveFailures = readOptionalNumberStrict(
          object,
          "maxConsecutiveFailures",
        );
        const maxReplyChars = readOptionalNumberStrict(object, "maxReplyChars");
        const maxSegments = readOptionalNumberStrict(object, "maxSegments");
        const queueTtlMs = readOptionalNumberStrict(object, "queueTtlMs");
        const patch: UpdateQqWindowBridgeSettingsInput = {
          ...(enabled === undefined ? {} : { enabled }),
          ...(pollingEnabled === undefined ? {} : { pollingEnabled }),
          ...(pollIntervalMs === undefined ? {} : { pollIntervalMs }),
          ...(focusMode === undefined ? {} : { focusMode }),
          ...(ocrPreScreenEnabled === undefined ? {} : { ocrPreScreenEnabled }),
          ...(ocrLanguage === undefined ? {} : { ocrLanguage }),
          ...(ocrScaleFactor === undefined ? {} : { ocrScaleFactor }),
          ...(visionMaxTokens === undefined ? {} : { visionMaxTokens }),
          ...(maxRepliesPerMinute === undefined ? {} : { maxRepliesPerMinute }),
          ...(maxConsecutiveFailures === undefined
            ? {}
            : { maxConsecutiveFailures }),
          ...(maxReplyChars === undefined ? {} : { maxReplyChars }),
          ...(maxSegments === undefined ? {} : { maxSegments }),
          ...(queueTtlMs === undefined ? {} : { queueTtlMs }),
        };
        return runtime.qqWindowBridgeService.updateSettings(patch, {
          confirm: object.confirm === true,
        });
      }
      case "qqwin.binding.set": {
        const object = readObject(payload);
        const targetRaw = readObject(object.target);
        const hwnd = readString(targetRaw, "hwnd");
        const pid = readOptionalPositiveInteger(targetRaw, "pid");
        const processStartTime = readString(targetRaw, "processStartTime");
        if (pid === undefined) {
          throw new Error("qqwin.binding.set 的 target.pid 必须是正整数");
        }
        const allowedPeerTitles = parseNonEmptyStringArray(
          object.allowedPeerTitles,
          "allowedPeerTitles",
        );
        let label: string | undefined;
        if (object.label !== undefined) {
          if (typeof object.label !== "string") {
            throw new Error("label 必须是字符串");
          }
          label = object.label;
        }
        const coordinateSpace = parseOptionalGuiCoordinateSpace(
          object.coordinateSpace,
        );
        const chatCrop = parseDesktopCropRect(object.chatCrop);
        const inputRegion =
          object.inputRegion === undefined
            ? undefined
            : parseDesktopCropRect(object.inputRegion);
        const inputPoint =
          object.inputPoint === undefined
            ? undefined
            : parseGuiPoint(object.inputPoint);
        const submitKey = parseOptionalGuiSubmitKey(object.submitKey);
        const enabled = readOptionalBooleanField(object, "enabled");
        return runtime.qqWindowBridgeService.bindWindow({
          ...(label === undefined ? {} : { label }),
          target: { hwnd, pid, processStartTime },
          allowedPeerTitles,
          ...(coordinateSpace === undefined ? {} : { coordinateSpace }),
          ...(chatCrop === undefined ? {} : { chatCrop }),
          ...(inputRegion === undefined ? {} : { inputRegion }),
          ...(inputPoint === undefined ? {} : { inputPoint }),
          ...(submitKey === undefined ? {} : { submitKey }),
          ...(enabled === undefined ? {} : { enabled }),
          confirm: object.confirm === true,
        });
      }
      case "qqwin.binding.update": {
        const object = readObject(payload);
        let label: string | undefined;
        if (object.label !== undefined) {
          if (typeof object.label !== "string") {
            throw new Error("label 必须是字符串");
          }
          label = object.label;
        }
        const allowedPeerTitles =
          object.allowedPeerTitles === undefined
            ? undefined
            : parseNonEmptyStringArray(
                object.allowedPeerTitles,
                "allowedPeerTitles",
              );
        const coordinateSpace = parseOptionalGuiCoordinateSpace(
          object.coordinateSpace,
        );
        const chatCrop =
          object.chatCrop === undefined
            ? undefined
            : parseDesktopCropRect(object.chatCrop);
        const inputRegion =
          object.inputRegion === undefined
            ? undefined
            : parseDesktopCropRect(object.inputRegion);
        const inputPoint =
          object.inputPoint === undefined
            ? undefined
            : parseGuiPoint(object.inputPoint);
        const submitKey = parseOptionalGuiSubmitKey(object.submitKey);
        const enabled = readOptionalBooleanField(object, "enabled");
        return runtime.qqWindowBridgeService.updateBinding(
          {
            ...(label === undefined ? {} : { label }),
            ...(allowedPeerTitles === undefined ? {} : { allowedPeerTitles }),
            ...(coordinateSpace === undefined ? {} : { coordinateSpace }),
            ...(chatCrop === undefined ? {} : { chatCrop }),
            ...(inputRegion === undefined ? {} : { inputRegion }),
            ...(inputPoint === undefined ? {} : { inputPoint }),
            ...(submitKey === undefined ? {} : { submitKey }),
            ...(enabled === undefined ? {} : { enabled }),
          },
          { confirm: object.confirm === true },
        );
      }
      case "qqwin.binding.clear": {
        const object = readObject(payload);
        await runtime.qqWindowBridgeService.unbindWindow({
          confirm: object.confirm === true,
        });
        return { cleared: true };
      }
      case "qqwin.poll": {
        const object =
          payload === null || payload === undefined ? {} : readObject(payload);
        const forceVision = readOptionalBooleanField(object, "forceVision");
        return runtime.qqWindowBridgeService.pollOnce(
          forceVision === undefined ? undefined : { forceVision },
        );
      }
      case "qqwin.send": {
        const object = readObject(payload);
        const peerTitle = readString(object, "peerTitle");
        const text = readString(object, "text");
        if (object.confirm !== true) {
          throw new Error("通过 QQ 测试小号窗口主动发送消息必须携带 confirm=true 确认");
        }
        return runtime.qqWindowBridgeService.sendMessage({
          peerTitle,
          text,
          confirm: true,
          origin: "web",
        });
      }
      case "qqwin.exchanges.list": {
        const limit = readOptionalPositiveInteger(payload, "limit");
        return runtime.qqWindowBridgeService.listExchanges(limit ?? 30);
      }
      case "qqwin.audit.list": {
        const limit = readOptionalPositiveInteger(payload, "limit");
        return runtime.qqWindowBridgeService.listAudits(limit ?? 40);
      }
      case "proactive.trigger":
        return { text: await runtime.proactiveService.triggerNow() };
      case "pet.get": {
        const pet = options.getPetRuntime?.();
        const settings = pet
          ? await pet.getSettings()
          : await new PetSettingsStore(runtime.config.dataDir).load();
        const petStatus = pet?.getStatus();
        return {
          running: pet?.running ?? false,
          skinId: pet?.skinId ?? settings.skinId,
          hasSkins: petStatus?.hasSkins ?? true,
          ...(petStatus?.degraded === undefined ? {} : { degraded: petStatus.degraded }),
          ...(petStatus?.lastError === undefined ? {} : { lastError: petStatus.lastError }),
          ...(petStatus?.hint === undefined ? {} : { skinsHint: petStatus.hint }),
          settings,
          skins: pet?.skins ?? [],
        };
      }
      case "pet.update": {
        const object = readObject(payload);
        const patch: PetSettingsPatch = {
          ...(typeof object.skinId === "string" ? { skinId: object.skinId } : {}),
          ...(object.skinMode === "manual" || object.skinMode === "follow-provider"
            ? { skinMode: object.skinMode }
            : {}),
          ...(object.layerMode === "topmost" ||
          object.layerMode === "normal" ||
          object.layerMode === "bottom"
            ? { layerMode: object.layerMode }
            : {}),
          ...(typeof object.scale === "number" ? { scale: object.scale } : {}),
          ...(typeof object.locked === "boolean" ? { locked: object.locked } : {}),
          ...(typeof object.confineToScreen === "boolean"
            ? { confineToScreen: object.confineToScreen }
            : {}),
          ...(typeof object.casualEnabled === "boolean"
            ? { casualEnabled: object.casualEnabled }
            : {}),
          ...(typeof object.walkEnabled === "boolean"
            ? { walkEnabled: object.walkEnabled }
            : {}),
          ...(typeof object.sleepAfterMinutes === "number"
            ? { sleepAfterMinutes: object.sleepAfterMinutes }
            : {}),
          ...(typeof object.muted === "boolean" ? { muted: object.muted } : {}),
          ...(typeof object.volume === "number" ? { volume: object.volume } : {}),
        };
        const pet = options.getPetRuntime?.();
        const next = pet
          ? await pet.updateSettings(patch)
          : await new PetSettingsStore(runtime.config.dataDir).update(patch);
        const petStatus = pet?.getStatus();
        return {
          running: pet?.running ?? false,
          skinId: pet?.skinId ?? next.skinId,
          hasSkins: petStatus?.hasSkins ?? true,
          ...(petStatus?.degraded === undefined ? {} : { degraded: petStatus.degraded }),
          ...(petStatus?.lastError === undefined ? {} : { lastError: petStatus.lastError }),
          ...(petStatus?.hint === undefined ? {} : { skinsHint: petStatus.hint }),
          settings: next,
          skins: pet?.skins ?? [],
        };
      }
      case "pet.skins.refresh": {
        const pet = options.getPetRuntime?.();
        pet?.refreshSkins();
        return { ok: true, skins: pet?.skins ?? [] };
      }
      case "pet.action.play": {
        const object = readObject(payload);
        const actionId = readString(object, "actionId");
        const pet = options.getPetRuntime?.();
        if (!pet?.running) {
          throw new Error("桌宠未运行，无法播放动作");
        }
        pet.playAction(actionId, {
          ...(typeof object.loop === "boolean" ? { loop: object.loop } : {}),
        });
        return { ok: true };
      }
      case "activity.digest":
        return { digest: (await runtime.activityContext.getDigest()) ?? null };
      case "activity.remember":
        await runtime.activityContext.syncDailyMemory();
        return { ok: true };
      case "state.get":
        return runtime.facade.getState();
      case "task.get":
        return runtime.facade.getTask(readString(payload, "taskId"));
      case "task.list":
        return runtime.facade.listTasks();
      case "steward.history":
        return readStewardRecords(
          runtime.config.dataDir,
          readOptionalNumber(payload, "limit") ?? 30,
        );
      case "dispatch.list":
        return runtime.dispatchService.list(
          readOptionalNumber(payload, "limit") ?? 30,
        );
      case "dispatch.get":
        return runtime.dispatchService.status(readString(payload, "id"));
      case "dispatch.cancel":
        return runtime.dispatchService.cancel(readString(payload, "id"));
      case "dispatch.retry": {
        const result = await runtime.dispatchService.retry(
          readString(payload, "id"),
        );
        return runtime.dispatchService.status(result.id);
      }
      case "watch.get":
        return runtime.watchService.status();
      case "watch.update": {
        const object = readObject(payload);
        const current = await runtime.watchService.status();

        // 默认关闭；从关闭切到开启必须带显式确认，避免误触自动派活。
        if (
          object["enabled"] === true &&
          current.settings.enabled !== true &&
          object["confirmEnable"] !== true
        ) {
          throw new Error("开启自动派活前需要先确认。");
        }

        const updated = await runtime.watchService.configure({
          ...(typeof object["enabled"] === "boolean"
            ? { enabled: object["enabled"] }
            : {}),
          ...(object["rules"] === undefined
            ? {}
            : { rules: readWatchRules(object["rules"]) }),
        });
        runtime.notifyWatchChange();
        return updated;
      }
      case "watch.records":
        return runtime.watchService.listRecords(
          readOptionalNumber(payload, "limit") ?? 50,
        );
      case "control.get":
        return runtime.executionControlService.status();
      case "control.pause": {
        const status = await runtime.executionControlService.pause(
          readOptionalString(payload, "reason") ?? "主界面急停",
        );
        await runtime.individualService.onRuntimePause().catch(() => undefined);
        return status;
      }
      case "control.resume": {
        const status = await runtime.executionControlService.resume();
        await runtime.individualService.onRuntimeResume().catch(() => undefined);
        return status;
      }
      case "insight.daily": {
        const raw = readOptionalString(payload, "date");
        const dateMs = raw === undefined ? Date.now() : parseLocalDate(raw);
        return runtime.insightSource.daily(dateMs);
      }
      case "insight.range": {
        const object = readObject(payload);
        const from = Date.parse(readRequiredString(object.from, "from"));
        const to = Date.parse(readRequiredString(object.to, "to"));
        if (Number.isNaN(from) || Number.isNaN(to)) {
          throw new Error("时间区间格式无法识别");
        }
        return runtime.insightSource.range(from, to);
      }
      case "logs.query":
        return runtime.facade.queryLogs(
          (payload ?? undefined) as Parameters<RuntimeFacade["queryLogs"]>[0],
        );
      case "approval.list":
        return runtime.approvalService.list();
      case "approval.respond": {
        const object = readObject(payload);
        const id = readString(object, "id");
        const approved = readBoolean(object.approved, "approved");
        return runtime.approvalService.respond(id, approved, {
          origin: "web",
        });
      }
      case "collector.status":
        return runtime.activityCollector.status();
      case "capabilities.get":
        return runtime.capabilitiesService.get();
      case "onboarding.get":
        return runtime.onboardingService.getStatus();
      case "onboarding.start":
        return runtime.onboardingService.start();
      case "onboarding.mark": {
        const object = readObject(payload);
        const step = object["step"];
        const status = object["status"];

        if (!isOnboardingStepKey(step)) {
          throw new Error("引导步骤标识无效。");
        }

        if (!isStepStatus(status)) {
          throw new Error("status 必须是 pending、done 或 skipped");
        }

        return runtime.onboardingService.markStep(step, status);
      }
      case "onboarding.dismiss":
        return runtime.onboardingService.dismiss();
      case "onboarding.reset":
        return runtime.onboardingService.reset();
      case "usage.summary":
        return runtime.usageService.summary();
      case "usage.export": {
        const days = readOptionalNumber(payload, "days");
        return runtime.usageService.export(
          days === undefined ? {} : { days },
        );
      }
      case "usage.pricing.get":
        return runtime.usageService.getPricing();
      case "usage.pricing.update": {
        const currency = readOptionalString(payload, "currency");
        return runtime.usageService.updatePricing({
          ...(currency === undefined ? {} : { currency }),
          models: readPricingModels(payload),
        });
      }
      case "budget.status":
        return runtime.cognitionGateway.getStatus();
      case "budget.config.get":
        return runtime.cognitionGateway.getBudgetConfig();
      case "budget.config.update":
        return runtime.cognitionGateway.updateBudgetConfig(
          readBudgetConfigPatch(payload),
        );
      case "cognition.routing.get":
        return runtime.cognitionGateway.getModelRouting();
      case "cognition.routing.update": {
        const object = readObject(payload);
        const rawRoles = readObject(object["roles"]);
        return runtime.cognitionGateway.updateModelRouting(rawRoles);
      }
      case "backup.create": {
        const outputPath = readOptionalString(payload, "outputPath");
        const passphrase = readOptionalSecret(payload, "passphrase");
        return runtime.dataManagementService.createBackup({
          ...(outputPath === undefined ? {} : { outputPath }),
          ...(passphrase === undefined ? {} : { passphrase }),
        });
      }
      case "backup.inspect": {
        const passphrase = readOptionalSecret(payload, "passphrase");
        return runtime.dataManagementService.inspectBackup({
          archivePath: readString(payload, "archivePath"),
          ...(passphrase === undefined ? {} : { passphrase }),
        });
      }
      case "backup.restore": {
        const object = readObject(payload);
        const strategy = object["strategy"];
        const passphrase = readOptionalSecret(object, "passphrase");

        if (
          strategy !== undefined &&
          strategy !== "merge" &&
          strategy !== "overwrite"
        ) {
          throw new Error("strategy 必须是 merge 或 overwrite");
        }

        return runtime.dataManagementService.restoreBackup({
          archivePath: readString(object, "archivePath"),
          ...(strategy === undefined ? {} : { strategy }),
          ...(passphrase === undefined ? {} : { passphrase }),
        });
      }
      case "data.clear.preview":
        return runtime.dataManagementService.previewClear();
      case "data.clear": {
        const result = await runtime.dataManagementService.clearLocalData({
          confirmation: readString(payload, "confirmation"),
        });
        void runtime.storageHealthService.inspect().catch(() => undefined);
        return result;
      }
      case "storage.health.get":
        return runtime.storageHealthService.inspect();
      case "storage.logs.clear": {
        const object = readObject(payload);
        const ids = object["ids"];
        if (!Array.isArray(ids) || !ids.every((item) => typeof item === "string")) {
          throw new Error("ids 必须是非空字符串数组");
        }
        return runtime.storageHealthService.clearLogs(ids);
      }
      case "software.list":
        return softwareSnapshot;
      case "software.scan": {
        const result = await runtime.softwareScanner.scan(
          readSoftwareOptions(payload),
        );
        softwareSnapshot = result;
        return result;
      }
      case "audit.query":
        return runtime.controlPlane.queryAudit(readAuditQuery(payload));
      case "audit.export":
        return runtime.controlPlane.exportAudit(readAuditQuery(payload));
      case "doctor.selfcheck.get":
        return runtime.selfCheckService.readLast();
      case "doctor.selfcheck.run":
        return runtime.selfCheckService.run();
      case "doctor.diagnostics.preview": {
        const days = readOptionalNumber(payload, "days");
        return runtime.diagnosticsService.preview(
          days === undefined ? {} : { days },
        );
      }
      case "doctor.diagnostics.export": {
        const days = readOptionalNumber(payload, "days");
        return runtime.diagnosticsService.export(
          days === undefined ? {} : { days },
        );
      }
      default:
        throw new Error(`桌面端不支持请求：${method}`);
    }
  };

  const handle: WebConsoleRequestHandler = async (
    method,
    payload,
    source = "web-console",
  ) => {
    const policy = runtime.controlPlane.policyFor(method);

    if (policy === undefined) {
      throw new Error(`主界面不支持请求：${method}`);
    }

    return runtime.controlPlane.execute(
      { method, payload, source, policy },
      () => dispatch(method, payload),
    );
  };

  return { handle };
}

/** 读取审计查询参数；时间与条数由控制面再校验。 */
function readAuditQuery(payload: unknown): ControlAuditQuery {
  const from = readOptionalString(payload, "from");
  const to = readOptionalString(payload, "to");
  const limit = readOptionalNumber(payload, "limit");
  return {
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    ...(limit === undefined ? {} : { limit }),
  };
}

/** 读取月度预算配置更新参数；具体范围校验由 BudgetService 负责。 */
function readBudgetConfigPatch(value: unknown): Record<string, unknown> {
  const object = readObject(value);
  const patch: Record<string, unknown> = {};
  if (typeof object["monthlyLimit"] === "number") {
    patch["monthlyLimit"] = object["monthlyLimit"];
  }
  if (typeof object["currency"] === "string") {
    patch["currency"] = object["currency"];
  }
  if (
    typeof object["allocations"] === "object" &&
    object["allocations"] !== null &&
    !Array.isArray(object["allocations"])
  ) {
    patch["allocations"] = object["allocations"];
  }
  if (
    typeof object["fallbackPricing"] === "object" &&
    object["fallbackPricing"] !== null &&
    !Array.isArray(object["fallbackPricing"])
  ) {
    patch["fallbackPricing"] = object["fallbackPricing"];
  }
  if (
    typeof object["thresholds"] === "object" &&
    object["thresholds"] !== null &&
    !Array.isArray(object["thresholds"])
  ) {
    patch["thresholds"] = object["thresholds"];
  }
  return patch;
}

/** 读取单价配置里的模型映射，数值由 usage-metering 再做一次校验。 */
function readPricingModels(
  value: unknown,
): Record<string, { inputPerMillionTokens: number; outputPerMillionTokens: number }> {
  const models = readObject(value)["models"];

  if (typeof models !== "object" || models === null || Array.isArray(models)) {
    throw new Error("models 必须是对象");
  }

  return models as Record<
    string,
    { inputPerMillionTokens: number; outputPerMillionTokens: number }
  >;
}

/** 读取自动派单规则列表；字段由领域层再校验一次。 */
function readWatchRules(value: unknown): readonly WatchRuleInput[] {
  if (!Array.isArray(value)) {
    throw new Error("rules 必须是数组");
  }

  return value.map((item): WatchRuleInput => {
    const rule = readObject(item);
    const name = readString(rule, "name");
    const directory = readString(rule, "directory");
    const promptTemplate = readString(rule, "promptTemplate");
    const id = readOptionalString(rule, "id");
    const pattern = readOptionalString(rule, "pattern");

    return {
      ...(id === undefined ? {} : { id }),
      name,
      directory,
      ...(pattern === undefined ? {} : { pattern }),
      promptTemplate,
      ...(typeof rule["enabled"] === "boolean"
        ? { enabled: rule["enabled"] }
        : {}),
    };
  });
}

/** 读取软件扫描参数；缺省时只返回可调用软件。 */
function readSoftwareOptions(value: unknown): SoftwareScanOptions {
  if (value === null || value === undefined) {
    return {};
  }

  const object = readObject(value);
  const drives = Array.isArray(object.drives)
    ? object.drives.filter((item): item is string => typeof item === "string")
    : [];

  return {
    ...(drives.length > 0 ? { drives } : {}),
    ...(object.includeUncallable === true ? { includeUncallable: true } : {}),
    ...(object.includeAll === true ? { includeAll: true } : {}),
  };
}

/** 派发记录落盘路径：`<dataDir>/steward/dispatches.jsonl`（由 CLI 写入，主界面只读）。 */
function stewardRecordPath(dataDir: string): string {
  return join(dataDir, "steward", "dispatches.jsonl");
}

/** 读取最近的派发记录，最新在前。 */
function readStewardRecords(
  dataDir: string,
  limit: number,
): readonly unknown[] {
  try {
    const content = readFileSync(stewardRecordPath(dataDir), "utf8");
    const lines = content.split(/\r?\n/u).filter((line) => line.trim() !== "");
    const slice = lines.slice(Math.max(0, lines.length - limit));
    const records: unknown[] = [];
    for (const line of slice) {
      try {
        records.push(JSON.parse(line));
      } catch {
        // 坏行跳过。
      }
    }
    return records.reverse();
  } catch {
    return [];
  }
}

/** 从对象中读取必填字符串字段。 */
function readString(value: unknown, field: string): string {
  const object = readObject(value);
  const result = object[field];
  if (typeof result !== "string" || !result.trim()) {
    throw new Error(`${field} 必须是非空字符串`);
  }
  return result;
}

/** 从对象中读取必填布尔字段。 */
function readBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`${field} 必须是布尔值`);
  }
  return value;
}

/** 从对象中读取可选字符串字段；payload 为空时返回 undefined。 */
function readOptionalString(
  value: unknown,
  field: string,
): string | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const object = readObject(value);
  const result = object[field];
  return typeof result === "string" && result.trim() ? result : undefined;
}

/**
 * 读取可选口令字段。
 *
 * 口令不做 trim，避免改变用户输入；空字符串按未提供处理。
 * 该字段在控制面审计里会被整体脱敏。
 */
function readOptionalSecret(
  value: unknown,
  field: string,
): string | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const object = readObject(value);
  const result = object[field];
  return typeof result === "string" && result.length > 0 ? result : undefined;
}

/** 读取已经取出的字符串值。 */
function readRequiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${field} 必须是非空字符串`);
  }
  return value;
}

/** 读取可选数字字段；payload 为空时返回 undefined。 */
function readOptionalNumber(
  value: unknown,
  field: string,
): number | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const item = readObject(value)[field];
  return typeof item === "number" && Number.isFinite(item) ? item : undefined;
}

/** 把 `YYYY-MM-DD` 或 ISO 时间解析成本地时间戳。 */
function parseLocalDate(text: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(text.trim());
  if (match) {
    const [, year, month, day] = match;
    return new Date(Number(year), Number(month) - 1, Number(day)).getTime();
  }
  const parsed = Date.parse(text);
  if (Number.isNaN(parsed)) {
    throw new Error(`日期格式无法识别：${text}`);
  }
  return parsed;
}

/** 将未知输入限制为普通对象。 */
function readObject(value: unknown): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("请求 payload 必须是对象");
  }
  return value as Record<string, any>;
}

/** 判断未知值是否为普通对象。 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 校验并解析桌面感知裁剪矩形。 */
function parseDesktopCropRect(
  raw: unknown,
): DesktopBindingCropRect | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  const obj = readObject(raw);
  const unit = obj.unit;
  const x = obj.x;
  const y = obj.y;
  const width = obj.width;
  const height = obj.height;
  if (
    (unit !== "normalized" && unit !== "pixels") ||
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number"
  ) {
    throw new Error(
      "crop 必须包含合法的 unit (normalized|pixels) 与 x/y/width/height 数值",
    );
  }
  return { unit, x, y, width, height };
}

/** 读取可选非负整数字段（未传返回 undefined，类型非法或负数抛错）。 */
function readOptionalNonNegativeInteger(
  payload: unknown,
  field: string,
): number | undefined {
  if (!isPlainObject(payload) || payload[field] === undefined) {
    return undefined;
  }
  const value = payload[field];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`${field} 必须是非负整数`);
  }
  return value;
}

/** 读取可选正整数字段（未传返回 undefined，类型非法抛错）。 */
function readOptionalPositiveInteger(
  payload: unknown,
  field: string,
): number | undefined {
  if (!isPlainObject(payload) || payload[field] === undefined) {
    return undefined;
  }
  const value = payload[field];
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${field} 必须是正整数`);
  }
  return value;
}

/** 读取可选布尔字段（未传返回 undefined，类型非法抛错）。 */
function readOptionalBooleanField(
  payload: unknown,
  field: string,
): boolean | undefined {
  if (!isPlainObject(payload) || payload[field] === undefined) {
    return undefined;
  }
  const value = payload[field];
  if (typeof value !== "boolean") {
    throw new Error(`${field} 必须是布尔值`);
  }
  return value;
}

/** 校验并读取字符串数组字段。 */
function readStringArrayField(
  value: unknown,
  field: string,
): readonly string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error(`${field} 必须是字符串数组`);
  }
  return value;
}

/** 严格按白名单解析并校验受控电脑空间动作（拒绝未知 kind 与畸形字段）。 */
function parseControlledBodyAction(raw: unknown): ControlledBodyAction {
  if (!isPlainObject(raw) || typeof raw["kind"] !== "string") {
    throw new Error("action.kind 必须是非空字符串");
  }
  const kind = raw["kind"];
  switch (kind) {
    case "workspace.list":
      return {
        kind,
        rootId: readRequiredString(raw["rootId"], "action.rootId"),
        ...(typeof raw["subpath"] === "string" && raw["subpath"].trim()
          ? { subpath: raw["subpath"] }
          : {}),
      };
    case "workspace.read_text":
      return {
        kind,
        rootId: readRequiredString(raw["rootId"], "action.rootId"),
        relativePath: readRequiredString(
          raw["relativePath"],
          "action.relativePath",
        ),
        ...(typeof raw["maxChars"] === "number" && Number.isFinite(raw["maxChars"])
          ? { maxChars: raw["maxChars"] }
          : {}),
      };
    case "workspace.write_note":
      if (typeof raw["content"] !== "string") {
        throw new Error("action.content 必须是字符串");
      }
      return {
        kind,
        rootId: readRequiredString(raw["rootId"], "action.rootId"),
        fileName: readRequiredString(raw["fileName"], "action.fileName"),
        content: raw["content"],
      };
    case "host.open_url": {
      const target = raw["target"];
      if (
        target !== undefined &&
        target !== "chrome" &&
        target !== "edge" &&
        target !== "default"
      ) {
        throw new Error("action.target 必须是 chrome、edge 或 default");
      }
      return {
        kind,
        url: readRequiredString(raw["url"], "action.url"),
        ...(target === undefined ? {} : { target }),
      };
    }
    case "host.launch_app":
      return {
        kind,
        target: readRequiredString(raw["target"], "action.target"),
      };
    case "speech.speak":
      return {
        kind,
        text: readRequiredString(raw["text"], "action.text"),
      };
    default:
      throw new Error(`不支持的受控空间动作类型：${kind}`);
  }
}

/** 严格按白名单校验网络探索宿主配置更新请求，硬拒绝任何密钥字段。 */
function readWebExplorerConfigPatch(
  payload: unknown,
): UpdateWebExplorerConfigInput {
  const object = readObject(payload);
  if (
    Object.hasOwn(object, "apiKey") ||
    Object.hasOwn(object, "searchApiKey") ||
    (isPlainObject(object["search"]) &&
      Object.hasOwn(object["search"], "apiKey"))
  ) {
    throw new Error(
      "禁止通过主界面写入搜索密钥，请改用环境变量 KOTANA_WEB_EXPLORER_SEARCH_API_KEY。",
    );
  }

  let allowProxyFakeIp: boolean | undefined;
  if (object["allowProxyFakeIp"] !== undefined) {
    if (typeof object["allowProxyFakeIp"] !== "boolean") {
      throw new Error("allowProxyFakeIp 必须是布尔值");
    }
    allowProxyFakeIp = object["allowProxyFakeIp"];
  }

  let cacheEnabled: boolean | undefined;
  if (object["cacheEnabled"] !== undefined) {
    if (typeof object["cacheEnabled"] !== "boolean") {
      throw new Error("cacheEnabled 必须是布尔值");
    }
    cacheEnabled = object["cacheEnabled"];
  }

  let searchProvider: WebExplorerSearchSelection | null | undefined;
  if (object["searchProvider"] !== undefined) {
    const raw = object["searchProvider"];
    if (raw === null) {
      searchProvider = null;
    } else if (
      raw === "none" ||
      raw === "searxng" ||
      raw === "brave" ||
      raw === "tavily"
    ) {
      searchProvider = raw;
    } else {
      throw new Error(
        "搜索源必须是 none、searxng、brave、tavily 或 null。",
      );
    }
  }

  let searchEndpoint: string | null | undefined;
  if (object["searchEndpoint"] !== undefined) {
    const raw = object["searchEndpoint"];
    if (raw === null) {
      searchEndpoint = null;
    } else if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed !== "") {
        let parsed: URL;
        try {
          parsed = new URL(trimmed);
        } catch {
          throw new Error("搜索服务地址必须是有效的 http:// 或 https:// 地址。");
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          throw new Error("搜索服务地址仅支持 http:// 或 https:// 协议。");
        }
        if (parsed.username !== "" || parsed.password !== "") {
          throw new Error("搜索服务地址不允许包含账号或密码凭据。");
        }
      }
      searchEndpoint = trimmed === "" ? null : trimmed;
    } else {
      throw new Error("搜索服务地址必须是字符串或 null。");
    }
  }

  let searchDepth: WebExplorerSearchDepth | null | undefined;
  if (object["searchDepth"] !== undefined) {
    const raw = object["searchDepth"];
    if (raw === null) {
      searchDepth = null;
    } else if (raw === "basic" || raw === "advanced") {
      searchDepth = raw;
    } else {
      throw new Error("搜索深度必须是 basic、advanced 或 null。");
    }
  }

  return {
    ...(allowProxyFakeIp === undefined ? {} : { allowProxyFakeIp }),
    ...(cacheEnabled === undefined ? {} : { cacheEnabled }),
    ...(searchProvider === undefined ? {} : { searchProvider }),
    ...(searchEndpoint === undefined ? {} : { searchEndpoint }),
    ...(searchDepth === undefined ? {} : { searchDepth }),
  };
}

/** 校验并解析受控 GUI 动作类型数组。 */
function parseGuiActionKinds(raw: unknown): readonly GuiActionKind[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("allowedActions 必须是非空字符串数组");
  }
  return raw.map((item) => {
    if (
      item !== "click" &&
      item !== "scroll" &&
      item !== "type_text" &&
      item !== "hotkey" &&
      item !== "submit_key" &&
      item !== "submit_click"
    ) {
      throw new Error(`不支持的 GUI 动作类型：${String(item)}`);
    }
    return item;
  });
}

/** 校验并解析受控 GUI 点坐标。 */
function parseGuiPoint(raw: unknown): GuiPoint {
  const obj = readObject(raw);
  const unit = obj.unit;
  const x = obj.x;
  const y = obj.y;
  if (
    (unit !== "normalized" && unit !== "pixels") ||
    typeof x !== "number" ||
    typeof y !== "number"
  ) {
    throw new Error("point 必须包含合法的 unit (normalized|pixels) 与 x/y 数值");
  }
  return { unit, x, y };
}

/** 校验并解析受控 GUI 允许区域数组。 */
function parseGuiRegions(raw: unknown): readonly GuiRegionRect[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("allowedRegions 必须是非空区域数组");
  }
  return raw.map((item) => {
    const obj = readObject(item);
    const unit = obj.unit;
    const x = obj.x;
    const y = obj.y;
    const width = obj.width;
    const height = obj.height;
    if (
      (unit !== "normalized" && unit !== "pixels") ||
      typeof x !== "number" ||
      typeof y !== "number" ||
      typeof width !== "number" ||
      typeof height !== "number"
    ) {
      throw new Error(
        "allowedRegions 每项必须包含合法的 unit (normalized|pixels) 与 x/y/width/height 数值",
      );
    }
    return { unit, x, y, width, height };
  });
}

function parseOptionalGuiSubmitKey(
  raw: unknown,
): GuiSubmitKeyName | undefined {
  if (raw === undefined) return undefined;
  if (raw === "enter" || raw === "ctrl+enter") {
    return raw;
  }
  throw new Error(`submitKey 必须是 enter 或 ctrl+enter：${String(raw)}`);
}

function parseNonEmptyStringArray(
  raw: unknown,
  field: string,
): readonly string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`${field} 必须是非空字符串数组`);
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || item.trim().length === 0) {
      throw new Error(`${field} 每项必须是非空字符串`);
    }
    out.push(item.trim());
  }
  return out;
}

const VALID_GUI_RECEIPT_STATUSES: ReadonlySet<string> = new Set<GuiActionReceiptStatus>([
  "completed",
  "blocked_paused",
  "blocked_disabled",
  "blocked_grant_disabled",
  "blocked_action_not_allowed",
  "blocked_confirm_required",
  "blocked_t4",
  "blocked_credential",
  "blocked_rate_limited",
  "approval_rejected",
  "approval_expired",
  "blocked_reverify_failed",
  "binding_mismatch",
  "failed",
]);

function isGuiReceiptStatus(value: string): value is GuiActionReceiptStatus {
  return VALID_GUI_RECEIPT_STATUSES.has(value);
}

function readOptionalNumberStrict(
  payload: Record<string, unknown>,
  field: string,
): number | undefined {
  if (payload[field] === undefined) {
    return undefined;
  }
  const value = payload[field];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${field} 必须是有限数字`);
  }
  return value;
}

function parseOptionalGuiCoordinateSpace(
  raw: unknown,
): GuiCoordinateSpace | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === "client" || raw === "window") {
    return raw;
  }
  throw new Error(`coordinateSpace 必须是 client 或 window，收到：${String(raw)}`);
}

/** 严格按白名单解析受控 GUI 动作（任何非法可选字段直接抛错，严禁静默降级）。 */
function parseGuiAction(raw: unknown): GuiAction {
  const obj = readObject(raw);
  const kind = obj.kind;
  let intentSummary: string | undefined;
  if (obj.intentSummary !== undefined) {
    if (typeof obj.intentSummary !== "string") {
      throw new Error("intentSummary 必须是字符串");
    }
    intentSummary = obj.intentSummary.trim() || undefined;
  }
  const coordinateSpace = parseOptionalGuiCoordinateSpace(obj.coordinateSpace);

  switch (kind) {
    case "click":
    case "submit_click": {
      const point = parseGuiPoint(obj.point);
      let button: "left" | "right" | undefined;
      if (obj.button !== undefined) {
        if (obj.button !== "left" && obj.button !== "right") {
          throw new Error(`${kind}.button 仅支持 left 或 right，收到：${String(obj.button)}`);
        }
        button = obj.button;
      }
      let clickCount: 1 | 2 | undefined;
      if (obj.clickCount !== undefined) {
        if (obj.clickCount !== 1 && obj.clickCount !== 2) {
          throw new Error(`${kind}.clickCount 仅支持 1 或 2，收到：${String(obj.clickCount)}`);
        }
        clickCount = obj.clickCount;
      }
      return {
        kind,
        point,
        ...(button === undefined ? {} : { button }),
        ...(clickCount === undefined ? {} : { clickCount }),
        ...(coordinateSpace === undefined ? {} : { coordinateSpace }),
        ...(intentSummary === undefined ? {} : { intentSummary }),
      };
    }
    case "scroll": {
      const point = parseGuiPoint(obj.point);
      if (typeof obj.deltaY !== "number" || !Number.isInteger(obj.deltaY)) {
        throw new Error("scroll.deltaY 必须是整数");
      }
      if (
        obj.deltaX !== undefined &&
        (typeof obj.deltaX !== "number" || !Number.isInteger(obj.deltaX))
      ) {
        throw new Error("scroll.deltaX 必须是整数");
      }
      return {
        kind,
        point,
        deltaY: obj.deltaY,
        ...(obj.deltaX === undefined ? {} : { deltaX: obj.deltaX }),
        ...(coordinateSpace === undefined ? {} : { coordinateSpace }),
        ...(intentSummary === undefined ? {} : { intentSummary }),
      };
    }
    case "type_text": {
      if (typeof obj.text !== "string") {
        throw new Error("type_text.text 必须是字符串");
      }
      return {
        kind,
        text: obj.text,
        ...(intentSummary === undefined ? {} : { intentSummary }),
      };
    }
    case "hotkey":
    case "submit_key": {
      if (typeof obj.key !== "string" || !obj.key.trim()) {
        throw new Error(`${kind}.key 必须是非空字符串`);
      }
      return {
        kind,
        key: obj.key,
        ...(intentSummary === undefined ? {} : { intentSummary }),
      };
    }
    default:
      throw new Error(`不支持的 GUI 动作类型：${String(kind)}`);
  }
}
