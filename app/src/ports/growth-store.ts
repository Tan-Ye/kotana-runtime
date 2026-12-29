/**
 * Stage 5.1 成长与反思数据持久化端口（`<dataDir>/growth/`）。
 */
import type {
  GrowthAuditRecord,
  InterestItem,
  LongTermGoal,
  PersonalWork,
  ReflectionPeriod,
  ReflectionReport,
  VerifiedSkill,
} from "../domain/growth.js";

/** 查询反思报告筛选参数。 */
export interface ReflectionListOptions {
  readonly period?: ReflectionPeriod;
  readonly limit?: number;
}

/** 查询成长审计筛选参数。 */
export interface GrowthAuditListOptions {
  readonly limit?: number;
  readonly since?: string;
}

/** 成长与反思统一存储端口。 */
export interface GrowthStore {
  loadInterests(): Promise<readonly InterestItem[]>;
  saveInterests(items: readonly InterestItem[]): Promise<void>;

  loadGoals(): Promise<readonly LongTermGoal[]>;
  saveGoals(goals: readonly LongTermGoal[]): Promise<void>;

  loadWorks(): Promise<readonly PersonalWork[]>;
  saveWorks(works: readonly PersonalWork[]): Promise<void>;

  loadSkills(): Promise<readonly VerifiedSkill[]>;
  saveSkills(skills: readonly VerifiedSkill[]): Promise<void>;

  loadSyncedActivityIds(): Promise<readonly string[]>;
  saveSyncedActivityIds(ids: readonly string[]): Promise<void>;

  appendReflection(report: ReflectionReport): Promise<void>;
  listReflections(
    options?: ReflectionListOptions,
  ): Promise<readonly ReflectionReport[]>;

  appendAudit(record: GrowthAuditRecord): Promise<void>;
  listAudits(
    options?: GrowthAuditListOptions,
  ): Promise<readonly GrowthAuditRecord[]>;
}
