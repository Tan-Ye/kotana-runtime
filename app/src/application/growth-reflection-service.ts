/**
 * Stage 5.1 成长与反思应用服务（`Growth & Reflection`）。
 *
 * 职责：
 * 1. 从 Life Engine 已完成的真实活动幂等同步兴趣演化与已验证技能；
 * 2. 管理跨日长期目标与步骤证据链（连续失败 3 次 / 停滞 14 天自动暂停）；
 * 3. 持续推进个人空间 `home/Works/` 中的多版本作品并写证据链；
 * 4. 执行日/周/月周期反思（strict `local_only` 不外发、暂停/超预算自动走本地真实总结）；
 * 5. 月度反思额外生成阶段自传、执行人格一致性检查，并在证据充足时经门禁提交缓变提案。
 */
import type { MemoryService } from "persistent-memory";
import type { CognitionProfile } from "../domain/cognition.js";
import { filterOutboundMemories } from "../domain/experience.js";
import {
  GROWTH_SCHEMA_VERSION,
  GrowthDomainError,
  INTEREST_STAGE_LABELS,
  REFLECTION_PERIOD_LABELS,
  appendWorkRevision,
  applyInterestDecay,
  createLongTermGoal,
  createPersonalWork,
  deriveMonthlyPersonalityProposal,
  evaluateStalledGoals,
  formatReflectionPeriodKey,
  normalizeInterestTopic,
  recordGoalStepOutcome,
  recordInterestEngagement,
  recordVerifiedSkillExecution,
  slugifyWorkTitle,
  summarizePersonalityConsistency,
  type GrowthAuditKind,
  type GrowthAuditRecord,
  type InterestItem,
  type LongTermGoal,
  type PersonalWork,
  type PersonalWorkStatus,
  type ReflectionPeriod,
  type ReflectionReport,
  type VerifiedSkill,
} from "../domain/growth.js";
import { createDomainId } from "../domain/identity.js";
import { LIFE_ACTIVITY_LABELS, type LifeActivityRecord } from "../domain/life.js";
import type { CognitionGateway } from "../ports/cognition-gateway.js";
import type { ExecutionControl } from "../ports/execution-control.js";
import type {
  GrowthAuditListOptions,
  GrowthStore,
  ReflectionListOptions,
} from "../ports/growth-store.js";
import type { HomeSpace } from "../ports/home-space.js";
import type { LifeStore } from "../ports/life-store.js";
import type { ExperienceService } from "./experience-service.js";
import type { IndividualService } from "./individual-service.js";

/** 成长与反思服务构造选项（零 I/O，保持 createRuntime 同步）。 */
export interface GrowthReflectionServiceOptions {
  readonly growthStore: GrowthStore;
  readonly homeSpace: HomeSpace;
  readonly lifeStore: Pick<LifeStore, "listActivities" | "loadGoals" | "loadReadingProgress">;
  readonly cognitionGateway: CognitionGateway;
  readonly experienceService: ExperienceService;
  readonly memoryService: Pick<MemoryService, "list">;
  readonly individualService: Pick<IndividualService, "getSnapshot" | "evolvePersonality">;
  readonly executionControl?: Pick<ExecutionControl, "isPaused">;
  readonly now?: () => string;
  readonly onError?: (error: unknown) => void;
}

/** 成长与反思只读汇总视图。 */
export interface GrowthSummary {
  readonly interestsCount: number;
  readonly activeInterestsCount: number;
  readonly activeGoalsCount: number;
  readonly completedGoalsCount: number;
  readonly worksCount: number;
  readonly verifiedSkillsCount: number;
  readonly reflectionsCount: number;
  readonly lastReflectionAt: string | null;
}

/** 同步生命活动后的统计结果。 */
export interface GrowthSyncResult {
  readonly syncedActivities: number;
  readonly transitionedInterests: number;
  readonly fadedTopics: readonly string[];
  readonly pausedGoalIds: readonly string[];
  readonly updatedSkills: number;
}

const REFLECTION_PROFILES: Readonly<Record<ReflectionPeriod, CognitionProfile>> = {
  daily: {
    level: "L3",
    role: "chat",
    category: "reflection",
    autonomous: true,
    priority: "background",
    purpose: "reflection.daily",
  },
  weekly: {
    level: "L4",
    role: "reasoning",
    category: "reflection",
    autonomous: true,
    priority: "background",
    purpose: "reflection.weekly",
  },
  monthly: {
    level: "L4",
    role: "reasoning",
    category: "reflection",
    autonomous: true,
    priority: "background",
    purpose: "reflection.monthly",
  },
};

const WORK_DRAFT_PROFILE: CognitionProfile = {
  level: "L3",
  role: "chat",
  category: "learning",
  autonomous: true,
  priority: "background",
  purpose: "learning.work_draft",
};

const PERIOD_WINDOW_MS: Readonly<Record<ReflectionPeriod, number>> = {
  daily: 24 * 3_600_000,
  weekly: 7 * 86_400_000,
  monthly: 30 * 86_400_000,
};

/** 成长与反思应用服务。 */
export class GrowthReflectionService {
  private readonly growthStore: GrowthStore;
  private readonly homeSpace: HomeSpace;
  private readonly lifeStore: GrowthReflectionServiceOptions["lifeStore"];
  private readonly cognitionGateway: CognitionGateway;
  private readonly experienceService: ExperienceService;
  private readonly memoryService: Pick<MemoryService, "list">;
  private readonly individualService: GrowthReflectionServiceOptions["individualService"];
  private readonly executionControl:
    | Pick<ExecutionControl, "isPaused">
    | undefined;
  private readonly now: () => string;
  private readonly onError: (error: unknown) => void;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: GrowthReflectionServiceOptions) {
    this.growthStore = options.growthStore;
    this.homeSpace = options.homeSpace;
    this.lifeStore = options.lifeStore;
    this.cognitionGateway = options.cognitionGateway;
    this.experienceService = options.experienceService;
    this.memoryService = options.memoryService;
    this.individualService = options.individualService;
    this.executionControl = options.executionControl;
    this.now = options.now ?? (() => new Date().toISOString());
    this.onError = options.onError ?? (() => undefined);
  }

  /**
   * 幂等从 Life Engine 真实活动记录同步兴趣演化、实证技能、淡化与停滞目标检查。
   */
  async syncFromLifeActivities(): Promise<GrowthSyncResult> {
    return this.runSerialized(async () => {
      const nowIso = this.now();
      const [activities, syncedIdsList, loadedInterests, loadedGoals, loadedSkills] =
        await Promise.all([
          this.lifeStore.listActivities({ limit: 500 }),
          this.growthStore.loadSyncedActivityIds(),
          this.growthStore.loadInterests(),
          this.growthStore.loadGoals(),
          this.growthStore.loadSkills(),
        ]);

      const syncedSet = new Set(syncedIdsList);
      let interests = [...loadedInterests];
      let skills = [...loadedSkills];
      let syncedActivities = 0;
      let transitionedInterests = 0;
      let updatedSkills = 0;

      for (const activity of activities) {
        if (activity.status !== "completed" || syncedSet.has(activity.id)) {
          continue;
        }
        syncedSet.add(activity.id);
        syncedActivities += 1;

        const evidenceId = `life:activity:${activity.id}`;
        const relatedFile = activity.outputFiles[0];

        // 1. 提炼主题推进兴趣状态机
        const topics = extractTopicsFromActivity(activity);
        for (const topic of topics) {
          const normalized = normalizeInterestTopic(topic);
          const idx = interests.findIndex(
            (item) => item.normalizedTopic === normalized,
          );
          const existing = idx >= 0 ? interests[idx] : undefined;
          const engaged = recordInterestEngagement(existing, {
            topic,
            evidenceId,
            ...(relatedFile === undefined ? {} : { relatedFile }),
            nowIso: activity.endedAt,
          });
          if (idx >= 0) {
            interests[idx] = engaged.item;
          } else {
            interests.push(engaged.item);
          }
          if (engaged.transitioned) {
            transitionedInterests += 1;
            await this.appendAudit("interest.transition", engaged.item.id, {
              summary: `兴趣「${engaged.item.topic}」：${INTEREST_STAGE_LABELS[engaged.previousStage]} → ${INTEREST_STAGE_LABELS[engaged.item.stage]}`,
              evidenceIds: [evidenceId],
              at: nowIso,
            });
          }
        }

        // 2. 登记真实执行验证过的技能
        const skillSpec = mapActivityToSkill(activity);
        if (skillSpec !== null) {
          const skillIdx = skills.findIndex((s) => s.name === skillSpec.name);
          const nextSkill = recordVerifiedSkillExecution(
            skillIdx >= 0 ? skills[skillIdx] : undefined,
            {
              name: skillSpec.name,
              category: skillSpec.category,
              evidenceId,
              nowIso: activity.endedAt,
            },
          );
          if (skillIdx >= 0) {
            if (skills[skillIdx] !== nextSkill) {
              skills[skillIdx] = nextSkill;
              updatedSkills += 1;
            }
          } else {
            skills.push(nextSkill);
            updatedSkills += 1;
            await this.appendAudit("skill.verified", nextSkill.id, {
              summary: `实证登记技能「${nextSkill.name}」（基于真实执行记录）`,
              evidenceIds: [evidenceId],
              at: nowIso,
            });
          }
        }
      }

      // 3. 兴趣淡化检查
      const decayResult = applyInterestDecay(interests, nowIso, 14);
      interests = [...decayResult.items];
      for (const topic of decayResult.fadedTopics) {
        const target = interests.find((i) => i.topic === topic);
        if (target) {
          await this.appendAudit("interest.transition", target.id, {
            summary: `兴趣「${topic}」超过 14 天未接触，转为暂时淡化`,
            evidenceIds: target.evidenceIds.slice(-3),
            at: nowIso,
          });
        }
      }

      // 4. 长期目标停滞检查
      const stallResult = evaluateStalledGoals(loadedGoals, nowIso, 14);
      for (const pausedId of stallResult.pausedIds) {
        await this.appendAudit("goal.updated", pausedId, {
          summary: `长期目标 ${pausedId.slice(0, 12)} 超过 14 天无进展，已自动暂停`,
          evidenceIds: [],
          at: nowIso,
        });
      }

      await Promise.all([
        this.growthStore.saveInterests(interests),
        this.growthStore.saveGoals(stallResult.goals),
        this.growthStore.saveSkills(skills),
        this.growthStore.saveSyncedActivityIds([...syncedSet]),
      ]);

      return {
        syncedActivities,
        transitionedInterests,
        fadedTopics: decayResult.fadedTopics,
        pausedGoalIds: stallResult.pausedIds,
        updatedSkills,
      };
    });
  }

  /** 创建跨日长期目标（不允许申请额外系统权限）。 */
  async createGoal(input: {
    readonly title: string;
    readonly why: string;
    readonly planSteps?: readonly string[];
    readonly sourceEvidenceIds?: readonly string[];
    readonly relatedFiles?: readonly string[];
    readonly requiresExtraPermission?: boolean;
  }): Promise<LongTermGoal> {
    return this.runSerialized(async () => {
      const nowIso = this.now();
      const goals = await this.growthStore.loadGoals();
      const goal = createLongTermGoal({ ...input, nowIso });
      await this.growthStore.saveGoals([...goals, goal]);
      await this.appendAudit("goal.updated", goal.id, {
        summary: `建立长期目标「${goal.title}」`,
        evidenceIds: goal.sourceEvidenceIds,
        at: nowIso,
      });
      return goal;
    });
  }

  /** 推进跨日长期目标的步骤并同步记录真实经历。 */
  async advanceGoalStep(input: {
    readonly goalId: string;
    readonly stepId: string;
    readonly succeeded: boolean;
    readonly summary: string;
    readonly evidenceIds?: readonly string[];
    readonly relatedFile?: string;
  }): Promise<LongTermGoal> {
    return this.runSerialized(async () => {
      const nowIso = this.now();
      const goals = await this.growthStore.loadGoals();
      const idx = goals.findIndex((g) => g.id === input.goalId);
      if (idx < 0) {
        throw new GrowthDomainError("NOT_FOUND", `未找到长期目标：${input.goalId}`);
      }
      const updated = recordGoalStepOutcome(goals[idx]!, {
        stepId: input.stepId,
        succeeded: input.succeeded,
        summary: input.summary,
        ...(input.evidenceIds === undefined ? {} : { evidenceIds: input.evidenceIds }),
        ...(input.relatedFile === undefined ? {} : { relatedFile: input.relatedFile }),
        nowIso,
      });
      const nextList = goals.map((g, i) => (i === idx ? updated : g));
      await this.growthStore.saveGoals(nextList);

      const evidenceIds = input.evidenceIds ?? [];
      if (input.succeeded && evidenceIds.length > 0) {
        const individualId = await this.readIndividualId();
        await this.experienceService.recordExperience({
          type: "event",
          content: `推进长期目标「${updated.title}」：${input.summary}`,
          subjectType: "self",
          subjectId: individualId,
          source: "action_result",
          verification: "confirmed",
          confidence: 0.92,
          importance: updated.status === "completed" ? 0.8 : 0.65,
          occurredAt: nowIso,
          evidenceIds: [`growth:goal:${updated.id}`, ...evidenceIds],
          tags: ["growth", "goal"],
          channelSource: "system",
        });
      }

      await this.appendAudit("goal.updated", updated.id, {
        summary: `目标「${updated.title}」步骤${input.succeeded ? "完成" : "失败"}（当前状态：${updated.status}）`,
        evidenceIds,
        at: nowIso,
      });
      return updated;
    });
  }

  /** 创建或持续迭代 `home/Works/` 中的个人作品。 */
  async createOrAdvanceWork(input: {
    readonly title: string;
    readonly motivation?: string;
    readonly content?: string;
    readonly revisionSummary?: string;
    readonly relatedGoalId?: string;
    readonly status?: PersonalWorkStatus;
  }): Promise<{ readonly work: PersonalWork; readonly skippedReason?: string }> {
    return this.runSerialized(async () => {
      const nowIso = this.now();
      const works = await this.growthStore.loadWorks();
      const slug = slugifyWorkTitle(input.title);
      const existingIdx = works.findIndex(
        (w) => w.slug === slug || w.title === input.title.trim(),
      );
      const existing = existingIdx >= 0 ? works[existingIdx] : undefined;
      const nextVersion = existing ? existing.version + 1 : 1;
      const fileName = `${slug}.md`;

      let sectionBody = input.content?.trim() ?? "";
      if (!sectionBody) {
        if (this.executionControl?.isPaused()) {
          throw new GrowthDomainError("INVALID_INPUT", "当前已暂停运行，无法自动续写作品");
        }
        const access = await this.cognitionGateway.evaluateAccess(WORK_DRAFT_PROFILE);
        if (!access.allowed) {
          if (existing !== undefined) {
            return {
              work: existing,
              skippedReason: access.reason ?? "预算或权限受限，跳过自动续写",
            };
          }
          throw new GrowthDomainError(
            "INVALID_INPUT",
            access.reason ?? "预算受限且未提供作品正文",
          );
        }
        const priorText = existing
          ? await this.homeSpace.readTextFile(existing.filePath, 1000).catch(() => "")
          : "";
        const activeMemories = await this.memoryService.list({ status: "active" });
        const safeContext = filterOutboundMemories(activeMemories)
          .slice(-4)
          .map((m) => `- ${m.content.slice(0, 90)}`)
          .join("\n");

        const resp = await this.cognitionGateway.complete({
          system:
            "你是一个本地运行的独立数字个体，正在个人空间撰写或续写自己的 Markdown 作品。只基于真实材料与自身思考展开，严禁编造外部事实，150~350字。",
          messages: [
            {
              id: `work-${createDomainId().slice(0, 8)}`,
              role: "user",
              content: [
                `作品标题：${input.title}`,
                `创作动机：${input.motivation ?? existing?.motivation ?? "记录与整理自己的思考"}`,
                ...(priorText ? [`已有内容摘录：\n${priorText}`] : []),
                ...(safeContext ? [`可参考的非私密记忆：\n${safeContext}`] : []),
              ].join("\n\n"),
              createdAt: nowIso,
            },
          ],
          maxTokens: 700,
          temperature: 0.55,
          metadata: {
            channel: "system",
            purpose: WORK_DRAFT_PROFILE.purpose,
            cognition: WORK_DRAFT_PROFILE,
          },
        });
        sectionBody = resp.content.trim();
      }

      const summary =
        input.revisionSummary?.trim() ||
        (existing ? `推进第 ${nextVersion} 版内容` : "创建初稿");
      const markdown = existing
        ? [`## v${nextVersion} · ${nowIso.slice(0, 10)}（${summary}）`, "", sectionBody, ""].join("\n")
        : [
            `# ${input.title.trim()}`,
            "",
            `- 创作动机：${input.motivation?.trim() || "记录与整理自己的思考"}`,
            `- 创建时间：${nowIso}`,
            "",
            `## v1 · ${nowIso.slice(0, 10)}（${summary}）`,
            "",
            sectionBody,
            "",
          ].join("\n");

      const written = await this.homeSpace.writeNoteFile({
        subdir: "Works",
        fileName,
        content: markdown,
        append: existing !== undefined,
      });

      const workIdHint = existing?.id ?? "new";
      const evidenceId = `growth:work:${workIdHint}:v${nextVersion}`;
      let savedWork: PersonalWork;
      let nextWorks: PersonalWork[];
      if (existing !== undefined) {
        savedWork = appendWorkRevision(existing, {
          summary,
          bytes: written.bytesWritten,
          evidenceId,
          ...(input.status === undefined ? {} : { status: input.status }),
          nowIso,
        });
        nextWorks = works.map((w, i) => (i === existingIdx ? savedWork : w));
      } else {
        savedWork = createPersonalWork({
          title: input.title,
          motivation: input.motivation ?? "记录与整理自己的思考",
          filePath: written.relativePath,
          bytes: written.bytesWritten,
          revisionSummary: summary,
          evidenceId,
          ...(input.relatedGoalId === undefined
            ? {}
            : { relatedGoalId: input.relatedGoalId }),
          ...(input.status === undefined ? {} : { status: input.status }),
          nowIso,
        });
        nextWorks = [...works, savedWork];
      }

      await this.growthStore.saveWorks(nextWorks);

      const individualId = await this.readIndividualId();
      await this.experienceService.recordExperience({
        type: "event",
        content: `${existing ? "推进" : "开始"}创作作品《${savedWork.title}》（v${savedWork.version}，${savedWork.filePath}）：${summary}`,
        subjectType: "self",
        subjectId: individualId,
        source: "reflection",
        verification: "confirmed",
        confidence: 0.92,
        importance: 0.72,
        occurredAt: nowIso,
        evidenceIds: [evidenceId, `home:${savedWork.filePath}`],
        tags: ["growth", "work"],
        channelSource: "system",
      });

      await this.appendAudit("work.revision", savedWork.id, {
        summary: `作品《${savedWork.title}》更新至 v${savedWork.version}（${savedWork.filePath}）`,
        evidenceIds: [evidenceId, `home:${savedWork.filePath}`],
        at: nowIso,
      });

      return { work: savedWork };
    });
  }

  /** 执行日/周/月周期反思。 */
  async runReflection(
    period: ReflectionPeriod,
    options: { readonly force?: boolean } = {},
  ): Promise<ReflectionReport> {
    await this.syncFromLifeActivities();

    return this.runSerialized(async () => {
      const nowIso = this.now();
      const periodKey = formatReflectionPeriodKey(period, nowIso);
      const existingReflections = await this.growthStore.listReflections({ period });
      const existing = existingReflections.find((r) => r.periodKey === periodKey);
      if (existing !== undefined && options.force !== true) {
        return existing;
      }

      const rangeEndMs = Date.parse(nowIso);
      const rangeStartIso = new Date(
        rangeEndMs - PERIOD_WINDOW_MS[period],
      ).toISOString();

      const [activities, interests, goals, works, memories, individualSnap] =
        await Promise.all([
          this.lifeStore.listActivities({ since: rangeStartIso, limit: 300 }),
          this.growthStore.loadInterests(),
          this.growthStore.loadGoals(),
          this.growthStore.loadWorks(),
          this.memoryService.list({ status: "active" }),
          this.individualService.getSnapshot(),
        ]);

      const completed = activities.filter((a) => a.status === "completed");
      const failed = activities.filter((a) => a.status === "failed");
      const highlights = completed
        .slice(-8)
        .map((a) => `${LIFE_ACTIVITY_LABELS[a.kind]}：${a.summary}`);
      const unfinishedPlans = goals
        .filter((g) => g.status === "active" || g.status === "paused")
        .map((g) => `${g.title}（${g.status === "paused" ? "已暂停" : "进行中"}）`);
      const interestChanges = interests
        .slice()
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        .slice(0, 6)
        .map(
          (i) =>
            `${i.topic}（${INTEREST_STAGE_LABELS[i.stage]}，接触 ${i.engagementCount} 次）`,
        );
      const repeatedFailureNotes = [
        ...failed.slice(-5).map((f) => `${LIFE_ACTIVITY_LABELS[f.kind]}失败：${f.error ?? f.summary}`),
        ...goals
          .filter((g) => g.consecutiveFailures >= 2)
          .map((g) => `目标「${g.title}」连续失败 ${g.consecutiveFailures} 次`),
      ];

      // 严格排除 local_only 记忆，外发次数 = 0。
      const outboundMemories = filterOutboundMemories(memories)
        .slice(-6)
        .map((m) => `- ${m.content.slice(0, 90)}`);

      const profile = REFLECTION_PROFILES[period];
      const paused = this.executionControl?.isPaused() ?? false;
      let usedApi = false;
      let summary = buildDeterministicReflectionSummary({
        period,
        periodKey,
        completedCount: completed.length,
        highlights,
        unfinishedPlans,
        interestChanges,
        repeatedFailureNotes,
      });

      if (!paused) {
        const access = await this.cognitionGateway.evaluateAccess(profile);
        if (access.allowed) {
          try {
            const resp = await this.cognitionGateway.complete({
              system:
                "你是一个本地运行的独立数字个体，正在做周期自我反思。严格基于提供的真实活动、目标与兴趣数据总结，绝不编造任何未发生的事件，120~260字。",
              messages: [
                {
                  id: `reflect-${period}-${periodKey}`,
                  role: "user",
                  content: [
                    `周期：${REFLECTION_PERIOD_LABELS[period]}（${periodKey}）`,
                    `真实完成活动数：${completed.length}`,
                    ...(highlights.length ? ["重点活动：\n" + highlights.map((x) => `- ${x}`).join("\n")] : []),
                    ...(unfinishedPlans.length ? ["未完成/暂停目标：\n" + unfinishedPlans.map((x) => `- ${x}`).join("\n")] : []),
                    ...(interestChanges.length ? ["兴趣变化：\n" + interestChanges.map((x) => `- ${x}`).join("\n")] : []),
                    ...(repeatedFailureNotes.length ? ["重复失败：\n" + repeatedFailureNotes.map((x) => `- ${x}`).join("\n")] : []),
                    ...(outboundMemories.length ? ["非私密参考记忆：\n" + outboundMemories.join("\n")] : []),
                  ].join("\n\n"),
                  createdAt: nowIso,
                },
              ],
              maxTokens: 600,
              temperature: 0.4,
              metadata: {
                channel: "system",
                purpose: profile.purpose,
                cognition: profile,
              },
            });
            if (resp.content.trim()) {
              summary = resp.content.trim();
              usedApi = true;
            }
          } catch (error) {
            // 模型异常时保留纯本地真实数据总结，不中断反思闭环。
            this.onError(error);
          }
        }
      }

      let personalityCheckSummary: string | undefined;
      let personalityChangeId: string | undefined;
      let outputFile: string | undefined;
      const evidenceIds = [
        ...completed.slice(-10).map((a) => `life:activity:${a.id}`),
        ...goals.slice(0, 5).map((g) => `growth:goal:${g.id}`),
      ];

      if (period === "monthly") {
        personalityCheckSummary = summarizePersonalityConsistency(
          individualSnap.state.personality.baseline,
          individualSnap.state.personality.current,
        );

        const completedGoalsCount = goals.filter((g) => g.status === "completed").length;
        const proposal = deriveMonthlyPersonalityProposal({
          activities: completed,
          works,
          completedGoalsCount,
          periodKey,
        });
        if (proposal !== null) {
          try {
            const evolved = await this.individualService.evolvePersonality({
              actor: "experience_reflection",
              reason: proposal.reason,
              evidenceIds: proposal.evidenceIds,
              deltas: proposal.deltas,
            });
            personalityChangeId = evolved.audit.changeId;
            await this.appendAudit("personality.proposal", evolved.audit.changeId, {
              summary: `月度反思触发后天人格缓变：${proposal.reason}`,
              evidenceIds: proposal.evidenceIds,
              at: nowIso,
            });
          } catch (error) {
            // 若命中 7 天窗口或基线偏离门禁，仅记诊断不阻断月度报告。
            this.onError(error);
          }
        }

        const autoBioMarkdown = [
          `# 阶段自传：${periodKey}`,
          "",
          `- 生成时间：${nowIso}`,
          `- 统计窗口：${rangeStartIso} 至 ${nowIso}`,
          `- 真实完成活动：${completed.length} 条`,
          "",
          "## 本月回顾",
          summary,
          "",
          ...(highlights.length
            ? ["## 真实经历亮点", ...highlights.map((h) => `- ${h}`), ""]
            : []),
          ...(interestChanges.length
            ? ["## 兴趣演化", ...interestChanges.map((i) => `- ${i}`), ""]
            : []),
          "## 人格一致性检查",
          personalityCheckSummary,
          ...(personalityChangeId
            ? [`- 关联人格微调审计：${personalityChangeId}`]
            : []),
          "",
        ].join("\n");

        const written = await this.homeSpace.writeNoteFile({
          subdir: "Works",
          fileName: `autobiography-${periodKey}.md`,
          content: autoBioMarkdown,
          append: false,
        });
        outputFile = written.relativePath;
        evidenceIds.push(`home:${written.relativePath}`);
      }

      const reportId = `ref-${createDomainId()}`;
      const experience = await this.experienceService.recordExperience({
        type: "note",
        content: `完成 ${periodKey} ${REFLECTION_PERIOD_LABELS[period]}：${summary.slice(0, 180)}`,
        subjectType: "self",
        subjectId: individualSnap.state.identity.individualId,
        source: "reflection",
        verification: "confirmed",
        confidence: 0.9,
        importance: period === "monthly" ? 0.85 : period === "weekly" ? 0.72 : 0.6,
        occurredAt: nowIso,
        evidenceIds: [`growth:reflection:${reportId}`, ...evidenceIds.slice(0, 8)],
        tags: ["growth", "reflection", period],
        channelSource: "system",
      });

      const report: ReflectionReport = {
        schemaVersion: GROWTH_SCHEMA_VERSION,
        id: reportId,
        period,
        periodKey,
        generatedAt: nowIso,
        rangeStart: rangeStartIso,
        rangeEnd: nowIso,
        usedApi,
        cognitionLevel: usedApi ? (period === "daily" ? "L3" : "L4") : "L1",
        summary,
        highlights,
        unfinishedPlans,
        interestChanges,
        repeatedFailureNotes,
        ...(personalityCheckSummary === undefined
          ? {}
          : { personalityCheckSummary }),
        ...(personalityChangeId === undefined ? {} : { personalityChangeId }),
        ...(outputFile === undefined ? {} : { outputFile }),
        evidenceIds: [...new Set(evidenceIds)],
        memoryIds: [experience.writeResult.memory.id],
      };

      await this.growthStore.appendReflection(report);
      await this.appendAudit("reflection.completed", report.id, {
        summary: `完成 ${periodKey} ${REFLECTION_PERIOD_LABELS[period]}${usedApi ? "" : "（纯本地汇总）"}`,
        evidenceIds: report.evidenceIds.slice(0, 5),
        at: nowIso,
      });

      return report;
    });
  }

  /** 读取成长与反思只读汇总。 */
  async getSummary(): Promise<GrowthSummary> {
    const [interests, goals, works, skills, reflections] = await Promise.all([
      this.growthStore.loadInterests(),
      this.growthStore.loadGoals(),
      this.growthStore.loadWorks(),
      this.growthStore.loadSkills(),
      this.growthStore.listReflections(),
    ]);
    return {
      interestsCount: interests.length,
      activeInterestsCount: interests.filter((i) => i.stage !== "faded").length,
      activeGoalsCount: goals.filter((g) => g.status === "active").length,
      completedGoalsCount: goals.filter((g) => g.status === "completed").length,
      worksCount: works.length,
      verifiedSkillsCount: skills.length,
      reflectionsCount: reflections.length,
      lastReflectionAt: reflections.at(-1)?.generatedAt ?? null,
    };
  }

  listInterests(): Promise<readonly InterestItem[]> {
    return this.growthStore.loadInterests();
  }

  listGoals(): Promise<readonly LongTermGoal[]> {
    return this.growthStore.loadGoals();
  }

  listWorks(): Promise<readonly PersonalWork[]> {
    return this.growthStore.loadWorks();
  }

  listSkills(): Promise<readonly VerifiedSkill[]> {
    return this.growthStore.loadSkills();
  }

  listReflections(options?: ReflectionListOptions): Promise<readonly ReflectionReport[]> {
    return this.growthStore.listReflections(options);
  }

  listAudits(options?: GrowthAuditListOptions): Promise<readonly GrowthAuditRecord[]> {
    return this.growthStore.listAudits(options);
  }

  private async readIndividualId(): Promise<string> {
    return (await this.individualService.getSnapshot()).state.identity
      .individualId;
  }

  private async appendAudit(
    kind: GrowthAuditKind,
    targetId: string,
    input: {
      readonly summary: string;
      readonly evidenceIds: readonly string[];
      readonly at: string;
    },
  ): Promise<void> {
    await this.growthStore.appendAudit({
      schemaVersion: GROWTH_SCHEMA_VERSION,
      id: `gaud-${createDomainId()}`,
      at: input.at,
      kind,
      targetId,
      summary: input.summary,
      evidenceIds: [...new Set(input.evidenceIds)],
    });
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

function extractTopicsFromActivity(activity: LifeActivityRecord): readonly string[] {
  const topics: string[] = [];
  const bookMatch = /《([^》]+)》/u.exec(activity.summary);
  if (bookMatch?.[1]?.trim()) {
    topics.push(bookMatch[1].trim());
  }
  switch (activity.kind) {
    case "read_book":
      topics.push("阅读");
      break;
    case "read_web":
      topics.push("网页阅读");
      break;
    case "explore_topic":
      topics.push("自主主题探索");
      break;
    case "write_note":
      topics.push("思考写作");
      break;
    case "write_diary":
      topics.push("自我记录");
      break;
    case "organize_memory":
      topics.push("记忆整理");
      break;
    case "rest":
      break;
  }
  return [...new Set(topics)];
}

function mapActivityToSkill(
  activity: LifeActivityRecord,
): { readonly name: string; readonly category: string } | null {
  switch (activity.kind) {
    case "read_book":
      return { name: "本地阅读与摘录", category: "reading" };
    case "read_web":
      return { name: "网页与订阅阅读", category: "reading" };
    case "explore_topic":
      return { name: "自主主题信息探索", category: "research" };
    case "write_note":
      return { name: "本地笔记与思考写作", category: "writing" };
    case "write_diary":
      return { name: "个人日记记录", category: "writing" };
    case "organize_memory":
      return { name: "长期记忆整理", category: "memory" };
    case "rest":
      return null;
  }
}

function buildDeterministicReflectionSummary(input: {
  readonly period: ReflectionPeriod;
  readonly periodKey: string;
  readonly completedCount: number;
  readonly highlights: readonly string[];
  readonly unfinishedPlans: readonly string[];
  readonly interestChanges: readonly string[];
  readonly repeatedFailureNotes: readonly string[];
}): string {
  const parts = [
    `${input.periodKey} ${REFLECTION_PERIOD_LABELS[input.period]}（纯本地汇总）：统计区间内共真实完成 ${input.completedCount} 项自主活动。`,
  ];
  if (input.highlights.length > 0) {
    parts.push(`重点包括：${input.highlights.slice(0, 3).join("；")}。`);
  }
  if (input.unfinishedPlans.length > 0) {
    parts.push(`待继续或已暂停目标：${input.unfinishedPlans.slice(0, 3).join("、")}。`);
  }
  if (input.interestChanges.length > 0) {
    parts.push(`近期关注主题：${input.interestChanges.slice(0, 3).join("、")}。`);
  }
  if (input.repeatedFailureNotes.length > 0) {
    parts.push(`需留意的失败记录：${input.repeatedFailureNotes.slice(0, 2).join("；")}。`);
  }
  return parts.join("");
}
