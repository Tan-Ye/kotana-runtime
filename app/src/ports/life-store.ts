/**
 * Life Engine 状态、目标、阅读进度、检查点与活动日志持久化端口。
 */
import type { BookReadingDossier } from "../domain/book-reading.js";
import type { SourceRecommendation } from "../domain/source-recommendation.js";
import type {
  LifeActivityRecord,
  LifeCheckpoint,
  LifeGoal,
  LifeSettings,
  LifeState,
  ReadingProgressEntry,
} from "../domain/life.js";

/** 查询自主活动记录的筛选参数。 */
export interface LifeActivityListOptions {
  readonly limit?: number;
  readonly since?: string;
}

/** Life Engine 统一持久化端口（全部写入 `<dataDir>/life/`）。 */
export interface LifeStore {
  loadState(): Promise<LifeState | null>;
  saveState(state: LifeState): Promise<void>;

  loadSettings(): Promise<LifeSettings | null>;
  saveSettings(settings: LifeSettings): Promise<void>;

  loadGoals(): Promise<readonly LifeGoal[]>;
  saveGoals(goals: readonly LifeGoal[]): Promise<void>;

  loadReadingProgress(): Promise<readonly ReadingProgressEntry[]>;
  saveReadingProgress(entries: readonly ReadingProgressEntry[]): Promise<void>;

  loadBookDossiers?(): Promise<readonly BookReadingDossier[]>;
  saveBookDossiers?(dossiers: readonly BookReadingDossier[]): Promise<void>;

  loadSourceRecommendations?(): Promise<readonly SourceRecommendation[]>;
  saveSourceRecommendations?(
    items: readonly SourceRecommendation[],
  ): Promise<void>;

  loadCheckpoint(): Promise<LifeCheckpoint | null>;
  saveCheckpoint(checkpoint: LifeCheckpoint): Promise<void>;
  clearCheckpoint(): Promise<void>;

  appendActivity(record: LifeActivityRecord): Promise<void>;
  listActivities(
    options?: LifeActivityListOptions,
  ): Promise<readonly LifeActivityRecord[]>;
}
