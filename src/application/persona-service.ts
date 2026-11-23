import {
  updatePersona as applyPersonaUpdate,
  type Persona,
  type UpdatePersonaInput,
} from "../domain/persona.js";
import type { PersonaStore } from "../ports/persona-store.js";

/** 人格应用服务的依赖。 */
export interface PersonaServiceOptions {
  /** 人格持久化实现。 */
  readonly store: PersonaStore;
}

/**
 * 人格设置应用服务。
 *
 * 内存里保留一份当前人格供系统提示装配使用；每次修改先落盘再改内存，
 * 保证「刚刚保存的人格」和「文件里的人格」不会分叉。
 */
export class PersonaService {
  /** 当前生效的人格。 */
  private persona: Persona;

  /** 创建人格服务；启动时读一次文件。 */
  constructor(private readonly options: PersonaServiceOptions) {
    this.persona = options.store.load();
  }

  /** 读取当前人格。 */
  current(): Persona {
    return this.persona;
  }

  /** 保存修改后的人格并返回新值。 */
  async update(input: UpdatePersonaInput): Promise<Persona> {
    const next = applyPersonaUpdate(this.persona, input);
    await this.options.store.save(next);
    this.persona = next;
    return next;
  }
}
