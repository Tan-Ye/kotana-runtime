import type { AgentRoleAssignment } from "../domain/agent-role.js";

/** Agent 岗位存储端口。 */
export interface AgentRoleStore {
  /** 读取全部岗位；键是 agent id。 */
  list(): Promise<Readonly<Record<string, AgentRoleAssignment>>>;
  /** 设置岗位并返回保存结果。 */
  set(agentId: string, title: string): Promise<AgentRoleAssignment>;
  /** 清除岗位；返回是否真的删除。 */
  clear(agentId: string): Promise<boolean>;
}
