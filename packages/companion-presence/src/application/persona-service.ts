import {
  DEFAULT_PERSONA,
  updatePersona,
  type Persona,
  type UpdatePersonaInput,
} from "../domain/persona.js";
import type { PersonaStore } from "../ports/persona-store.js";

/** 人格应用服务依赖。 */
export interface PersonaServiceOptions {
  /** 人格持久化端口。 */
  readonly store: PersonaStore;
  /** 当前时间函数。 */
  readonly now?: () => string;
}

/**
 * 人格应用服务。
 *
 * 人格进系统提示之前必须经过这里，保证手机上改过的语气和边界在下一轮
 * 对话就生效，而不是继续使用硬编码的默认人格。
 */
export class PersonaService {
  private readonly options: PersonaServiceOptions;

  /** 创建人格服务。 */
  constructor(options: PersonaServiceOptions) {
    this.options = options;
  }

  /** 读取当前人格；未保存过时得到默认人格。 */
  async get(): Promise<Persona> {
    return this.options.store.load();
  }

  /** 合并并保存人格设置，返回落盘后的完整人格。 */
  async update(input: UpdatePersonaInput): Promise<Persona> {
    const current = await this.options.store.load();
    const persona = updatePersona(current, {
      ...input,
      updatedAt: input.updatedAt ?? this.now(),
    });

    await this.options.store.save(persona);
    return persona;
  }

  /** 恢复默认人格。 */
  async reset(): Promise<Persona> {
    const persona = updatePersona(DEFAULT_PERSONA, {
      updatedAt: this.now(),
    });

    await this.options.store.save(persona);
    return persona;
  }

  /** 获取当前时间。 */
  private now(): string {
    return (this.options.now ?? (() => new Date().toISOString()))();
  }
}
