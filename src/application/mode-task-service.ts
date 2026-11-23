import { createModeState, switchMode, type Mode } from "../domain/mode.js";
import {
  createRuntimeState,
  type RuntimeState,
} from "../domain/runtime-state.js";
import type { CreateTaskInput, Task, TaskStatus } from "../domain/task.js";
import { attachCheckpoint, createTask, transitionTask } from "../domain/task.js";
import type { RuntimeStateStore } from "../ports/runtime-state-store.js";

/** ModeTaskService 的依赖项。 */
export interface ModeTaskServiceOptions {
  /** 运行状态快照存储。 */
  readonly stateStore: RuntimeStateStore;
  /** 当前时间函数，测试时可以注入固定时间。 */
  readonly now?: () => string;
}

/** 只读运行状态的最小应用层接口，供 RuntimeService 读取上下文。 */
export interface RuntimeStateReader {
  /** 返回当前运行状态快照。 */
  getState(): Promise<RuntimeState>;
}
/** 创建任务时由应用服务接收的输入。 */
export type CreateTaskCommand = CreateTaskInput;

/**
 * Mode 和 Task 应用服务。
 *
 * 该服务只负责读取状态、执行领域规则并持久化快照；
 * 它不负责 Provider 调用，也不决定模型如何理解当前模式。
 */
export class ModeTaskService implements RuntimeStateReader {
  /** 应用服务依赖。 */
  private readonly options: ModeTaskServiceOptions;

  /** 创建 Mode / Task 应用服务。 */
  constructor(options: ModeTaskServiceOptions) {
    this.options = options;
  }

  /** 读取当前状态；首次使用时初始化并持久化默认状态。 */
  async getState(): Promise<RuntimeState> {
    const existing = await this.options.stateStore.get();

    if (existing) {
      return existing;
    }

    const initialState = createRuntimeState({
      mode: createModeState({ changedAt: this.now() }),
      updatedAt: this.now(),
    });
    await this.options.stateStore.save(initialState);
    return initialState;
  }

  /** 切换当前运行模式，并保存新的状态快照。 */
  async switchMode(mode: Mode): Promise<RuntimeState> {
    const state = await this.getState();
    const nextMode = switchMode(state.mode, mode, this.now());

    if (nextMode === state.mode) {
      return state;
    }

    const nextState = createRuntimeState({
      mode: nextMode,
      tasks: state.tasks,
      updatedAt: this.now(),
    });
    await this.options.stateStore.save(nextState);
    return nextState;
  }

  /** 创建 pending 任务并保存状态快照。 */
  async createTask(input: CreateTaskCommand): Promise<Task> {
    const state = await this.getState();
    const task = createTask({
      ...input,
      createdAt: input.createdAt ?? this.now(),
    });

    if (state.tasks.some((item) => item.id === task.id)) {
      throw new Error(`任务已存在：${task.id}`);
    }

    await this.saveTasks(state, [...state.tasks, task]);
    return task;
  }

  /** 读取指定任务；不存在时抛出明确错误。 */
  async getTask(taskId: string): Promise<Task> {
    const state = await this.getState();
    return this.findTask(state, taskId);
  }

  /** 将 pending 或 paused 任务启动/恢复为 running。 */
  async startTask(taskId: string): Promise<Task> {
    return this.transitionTask(taskId, "running");
  }

  /** 暂停 running 任务，可顺带记录「做到哪了」。 */
  async pauseTask(taskId: string, checkpoint?: string): Promise<Task> {
    return this.transitionTask(taskId, "paused", checkpoint);
  }

  /** 将 paused 任务恢复为 running。 */
  async resumeTask(taskId: string): Promise<Task> {
    const task = await this.getTask(taskId);

    if (task.status !== "paused") {
      throw new Error(`只有 paused 任务可以恢复：${task.id}`);
    }

    return this.transitionTask(taskId, "running");
  }

  /** 按领域规则切换任务状态并保存状态快照。 */
  private async transitionTask(
    taskId: string,
    targetStatus: TaskStatus,
    checkpoint?: string,
  ): Promise<Task> {
    const state = await this.getState();
    const task = this.findTask(state, taskId);
    const checkpointText = checkpoint?.trim();
    let nextTask = transitionTask(task, targetStatus, this.now());

    if (checkpointText) {
      // 允许任务状态本来就等于目标状态时只补记检查点。
      nextTask = attachCheckpoint(nextTask, checkpointText, this.now());
    }

    if (nextTask === task) {
      return task;
    }

    const nextTasks = state.tasks.map((item) =>
      item.id === task.id ? nextTask : item,
    );
    await this.saveTasks(state, nextTasks);
    return nextTask;
  }

  /** 保存替换任务列表后的运行状态。 */
  private async saveTasks(
    state: RuntimeState,
    tasks: readonly Task[],
  ): Promise<RuntimeState> {
    const nextState = createRuntimeState({
      mode: state.mode,
      tasks,
      updatedAt: this.now(),
    });
    await this.options.stateStore.save(nextState);
    return nextState;
  }

  /** 按 ID 查找任务。 */
  private findTask(state: RuntimeState, taskId: string): Task {
    const normalizedId = taskId.trim();

    if (!normalizedId) {
      throw new Error("任务 ID 不能为空");
    }

    const task = state.tasks.find((item) => item.id === normalizedId);

    if (!task) {
      throw new Error(`任务不存在：${normalizedId}`);
    }

    return task;
  }

  /** 获取当前时间。 */
  private now(): string {
    return (this.options.now ?? (() => new Date().toISOString()))();
  }
}



