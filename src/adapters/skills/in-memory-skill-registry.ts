import type { Skill, SkillTool } from "../../domain/skill.js";
import { validateToolSchema } from "../../domain/tool-schema.js";
import { isToolPermission } from "../../domain/tool-permission.js";
import type {
  RegisteredSkillTool,
  SkillRegistry,
} from "../../ports/skill-registry.js";

/**
 * 进程内技能注册表。
 * 第一阶段只支持显式注册，不从目录自动加载第三方代码。
 */
export class InMemorySkillRegistry implements SkillRegistry {
  /** 按技能名称保存技能。 */
  private readonly skills = new Map<string, Skill>();

  /** 按工具名称保存工具归属关系。 */
  private readonly tools = new Map<string, RegisteredSkillTool>();

  /** 注册一个技能及其工具。 */
  register(skill: Skill): void {
    const skillName = skill.name.trim();

    if (!skillName) {
      throw new Error("技能名称不能为空");
    }

    if (!skill.version.trim()) {
      throw new Error(`技能版本不能为空：${skillName}`);
    }

    if (this.skills.has(skillName)) {
      throw new Error(`技能已注册：${skillName}`);
    }

    const normalizedSkill: Skill = {
      ...skill,
      name: skillName,
      version: skill.version.trim(),
      ...(skill.description?.trim()
        ? { description: skill.description.trim() }
        : {}),
      tools: skill.tools.map((tool) => ({
        ...tool,
        name: tool.name.trim(),
        ...(tool.description?.trim()
          ? { description: tool.description.trim() }
          : {}),
        ...(tool.permissions === undefined
          ? {}
          : { permissions: [...new Set(tool.permissions)] }),
      })),
    };

    this.validateTools(normalizedSkill.tools);

    for (const tool of normalizedSkill.tools) {
      this.tools.set(tool.name, {
        skillName,
        tool,
      });
    }

    this.skills.set(skillName, normalizedSkill);
  }

  /** 注销技能及其全部工具。 */
  unregister(skillName: string): boolean {
    const normalizedName = skillName.trim();
    const skill = this.skills.get(normalizedName);

    if (!skill) {
      return false;
    }

    for (const tool of skill.tools) {
      this.tools.delete(tool.name);
    }

    this.skills.delete(normalizedName);
    return true;
  }

  /** 按名称读取技能。 */
  get(skillName: string): Skill | null {
    return this.skills.get(skillName.trim()) ?? null;
  }

  /** 返回技能快照，避免调用方修改注册表内部 Map。 */
  list(): readonly Skill[] {
    return [...this.skills.values()];
  }

  /** 按名称查找工具。 */
  findTool(toolName: string): RegisteredSkillTool | null {
    return this.tools.get(toolName.trim()) ?? null;
  }

  /** 校验当前技能的工具以及全局工具名冲突。 */
  private validateTools(tools: readonly SkillTool[]): void {
    const namesInSkill = new Set<string>();

    for (const tool of tools) {
      const toolName = tool.name.trim();

      if (!toolName) {
        throw new Error("工具名称不能为空");
      }

      const schemaError = validateToolSchema(tool.inputSchema);

      if (schemaError) {
        throw new Error(`工具参数 Schema 无效：${toolName}：${schemaError}`);
      }
      if (
        tool.timeoutMs !== undefined &&
        (!Number.isInteger(tool.timeoutMs) || tool.timeoutMs <= 0)
      ) {
        throw new Error(`工具超时时间必须是正整数毫秒：${toolName}`);
      }

      for (const permission of tool.permissions ?? []) {
        if (!isToolPermission(permission)) {
          throw new Error(`工具权限无效：${toolName}：${String(permission)}`);
        }
      }

      if (namesInSkill.has(toolName)) {
        throw new Error(`技能内工具名称重复：${toolName}`);
      }

      if (this.tools.has(toolName)) {
        throw new Error(`工具已注册：${toolName}`);
      }

      namesInSkill.add(toolName);
    }
  }
}


