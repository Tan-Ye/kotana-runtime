import {
  createSkill,
  type CreateSkillInput,
  type Skill,
} from "../domain/skill.js";
import type { SkillStore } from "../ports/skill-store.js";
import type { SkillRegistry } from "../ports/skill-registry.js";

/** 技能应用服务的依赖。 */
export interface SkillServiceOptions {
  /** 技能持久化实现。 */
  readonly store: SkillStore;
  /** 进程内技能注册表，供工具发现和提示装配使用。 */
  readonly registry: SkillRegistry;
}

/**
 * 技能应用服务：把本地技能文件同步进注册表，并负责增删。
 *
 * 这里刻意不做「技能执行」——文件技能只有元数据和指令正文，
 * 可执行工具仍由代码注册，避免变成任意代码入口。
 */
export class SkillService {
  constructor(private readonly options: SkillServiceOptions) {}

  /**
   * 启动时把已保存的技能装进注册表。
   *
   * 读取是同步的：技能目录很小，装配阶段需要一个确定的注册表快照。
   */
  initialize(): readonly Skill[] {
    const skills = this.options.store.loadAll();

    for (const skill of skills) {
      this.options.registry.register(skill);
    }

    return skills;
  }

  /** 列出当前生效的技能。 */
  list(): readonly Skill[] {
    return this.options.registry.list();
  }

  /** 新增技能；名称重复时拒绝。 */
  async create(input: CreateSkillInput): Promise<Skill> {
    const skill = createSkill(input);

    if (this.options.registry.get(skill.name)) {
      throw new Error(`技能已存在：${skill.name}`);
    }

    await this.options.store.save(skill);
    this.options.registry.register(skill);

    return skill;
  }

  /** 删除技能；返回是否实际删除。 */
  async remove(name: string): Promise<boolean> {
    const skillName = name.trim();

    if (!skillName) {
      throw new Error("技能名称不能为空");
    }

    if (!this.options.registry.get(skillName)) {
      return false;
    }

    const removed = await this.options.store.remove(skillName);

    if (removed) {
      this.options.registry.unregister(skillName);
    }

    return removed;
  }
}
