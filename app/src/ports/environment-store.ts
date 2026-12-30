import type {
  EnvironmentSettings,
  SubjectIsolationAuditRecord,
} from "../domain/environment.js";

/** 查询主客体隔离审计记录的选项。 */
export interface EnvironmentAuditListOptions {
  readonly limit?: number;
  readonly since?: string;
}

/**
 * 环境感知与主客体隔离持久化端口。
 *
 * 落盘目录：`<dataDir>/environment/`；损坏文件必须明确报错，绝不静默吞错。
 */
export interface EnvironmentStore {
  loadSettings(): Promise<EnvironmentSettings | null>;
  saveSettings(settings: EnvironmentSettings): Promise<void>;

  appendAudit(record: SubjectIsolationAuditRecord): Promise<void>;
  listAudits(
    options?: EnvironmentAuditListOptions,
  ): Promise<readonly SubjectIsolationAuditRecord[]>;
}
