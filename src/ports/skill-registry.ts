import type { Skill, SkillTool } from "../domain/skill.js";

/** 已注册工具及其所属技能。 */
export interface RegisteredSkillTool {
  /** 所属技能名称。 */
  readonly skillName: string;
  /** 工具描述。 */
  readonly tool: SkillTool;
}

/**
 * 技能注册端口。
 * 当前只负责进程内的技能和工具发现，不负责动态加载或工具执行。
 */
export interface SkillRegistry {
  /** 注册技能；技能名或工具名冲突时应拒绝注册。 */
  register(skill: Skill): void;

  /** 注销技能；返回是否实际注销了技能。 */
  unregister(skillName: string): boolean;

  /** 按名称读取技能；不存在时返回 null。 */
  get(skillName: string): Skill | null;

  /** 返回全部已注册技能。 */
  list(): readonly Skill[];

  /** 按工具名称查找工具及其所属技能。 */
  findTool(toolName: string): RegisteredSkillTool | null;
}
