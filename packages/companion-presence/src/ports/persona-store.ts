import type { Persona } from "../domain/persona.js";

/** 人格设置持久化端口。 */
export interface PersonaStore {
  /** 读取人格；没有保存过时返回默认人格。 */
  load(): Promise<Persona>;

  /** 保存完整人格设置。 */
  save(persona: Persona): Promise<void>;
}
