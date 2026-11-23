import type { Persona } from "../domain/persona.js";

/**
 * 人格设置的存储端口。
 *
 * 读取刻意保持同步：系统提示是每轮对话都要装配的，
 * 启动时读一次放进内存即可，不需要每轮做 IO。
 */
export interface PersonaStore {
  /** 读取当前人格；文件不存在时返回默认人格。 */
  load(): Persona;
  /** 覆盖保存整个人格设置。 */
  save(persona: Persona): Promise<void>;
}
