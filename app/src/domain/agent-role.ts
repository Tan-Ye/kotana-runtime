/** 一个 agent 工具的工作岗位。 */
export interface AgentRoleAssignment {
  /** 岗位名称，例如「执行工程师」。 */
  readonly title: string;
  /** 最近一次设置时间。 */
  readonly updatedAt: string;
}
