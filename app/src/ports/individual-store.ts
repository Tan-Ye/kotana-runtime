import type {
  IndividualState,
  PersonalityAuditRecord,
} from "../domain/individual.js";

/** 个体状态持久化端口。 */
export interface IndividualStateStore {
  /** 读取当前个体状态；尚未诞生时返回 null。 */
  load(): Promise<IndividualState | null>;

  /** 原子保存完整个体状态快照。 */
  save(state: IndividualState): Promise<void>;
}

/** 审计查询过滤参数。 */
export interface PersonalityAuditListOptions {
  /** 仅返回指定 ISO 时间（含）之后的记录。 */
  readonly since?: string;
  /** 最大返回条数（从最新倒序或按时间截断后保留最近条数）。 */
  readonly limit?: number;
}

/** 后天人格变更与回滚审计持久化端口（只增不减）。 */
export interface PersonalityAuditStore {
  /** 追加一条审计记录。 */
  append(record: PersonalityAuditRecord): Promise<void>;

  /** 读取审计记录列表（按时间正序返回）。 */
  list(
    options?: PersonalityAuditListOptions,
  ): Promise<readonly PersonalityAuditRecord[]>;

  /** 按 changeId 查找单条审计记录；不存在返回 null。 */
  getById(changeId: string): Promise<PersonalityAuditRecord | null>;
}
