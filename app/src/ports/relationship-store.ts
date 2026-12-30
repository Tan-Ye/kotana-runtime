import type {
  PersonProfile,
  RelationshipAuditRecord,
  SocialInteractionRecord,
  SocialSettings,
} from "../domain/relationship.js";

/** 查询互动记录时的过滤选项。 */
export interface SocialInteractionListOptions {
  readonly personId?: string;
  readonly limit?: number;
}

/** 查询审计记录时的过滤选项。 */
export interface RelationshipAuditListOptions {
  readonly personId?: string;
  readonly since?: string;
  readonly limit?: number;
}

/**
 * 多维人际关系与授权社交持久化端口。
 *
 * 实现只负责原子读写 `<dataDir>/relations/` 下的事实文件，
 * 损坏文件必须明确报错，绝不静默吞错。
 */
export interface RelationshipStore {
  loadProfiles(): Promise<readonly PersonProfile[]>;
  saveProfiles(profiles: readonly PersonProfile[]): Promise<void>;

  loadSettings(): Promise<SocialSettings | null>;
  saveSettings(settings: SocialSettings): Promise<void>;

  appendInteraction(record: SocialInteractionRecord): Promise<void>;
  listInteractions(
    options?: SocialInteractionListOptions,
  ): Promise<readonly SocialInteractionRecord[]>;

  appendAudit(record: RelationshipAuditRecord): Promise<void>;
  listAudits(
    options?: RelationshipAuditListOptions,
  ): Promise<readonly RelationshipAuditRecord[]>;
}
