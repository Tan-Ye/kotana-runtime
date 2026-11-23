import type { Skill } from "../domain/skill.js";

/**
 * 技能持久化端口。
 *
 * 技能是用户可编辑的本地数据：文件是事实来源，进程内的注册表只是缓存。
 * 启动读取刻意设计成同步的——技能目录很小，装配阶段需要拿到确定结果；
 * 运行期写入则走异步，避免阻塞交互。
 */
export interface SkillStore {
  /** 读取全部技能；目录不存在时返回空数组。 */
  loadAll(): readonly Skill[];

  /** 保存技能；同名技能会被覆盖。 */
  save(skill: Skill): Promise<void>;

  /** 删除技能；返回是否实际删除。 */
  remove(name: string): Promise<boolean>;
}
