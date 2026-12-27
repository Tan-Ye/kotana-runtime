/**
 * 全局执行控制应用服务。
 *
 * 负责把领域里的「暂停/恢复」规则落到本地文件，并在急停时统一中止：
 * 1. 先持久化暂停状态，保证重启后仍然暂停接受新任务；
 * 2. 中止已登记的运行（例如不经过派活链路的桌面任务）；
 * 3. 调用派活服务登记的停止逻辑，把运行中与排队中的任务落到明确终态。
 *
 * 恢复只清空暂停状态，历史任务的终态保持不变。
 */
import {
  createExecutionControlState,
  pauseExecution,
  resumeExecution,
  type ExecutionControlState,
} from "../domain/execution-control.js";
import type { ExecutionControl } from "../ports/execution-control.js";
import type { ExecutionControlStore } from "../ports/execution-control-store.js";

/** 执行控制服务依赖。 */
export interface ExecutionControlServiceOptions {
  readonly store: ExecutionControlStore;
  readonly now?: () => string;
  /** 持久化失败等不可忽略错误的观测出口。 */
  readonly onError?: (error: unknown) => void;
}

/** 当前执行控制状态；与三个入口共享同一份事实。 */
export interface ExecutionControlStatus {
  readonly paused: boolean;
  readonly pausedAt?: string;
  readonly reason?: string;
}

/** 急停结果：状态 + 本次停止的任务数。 */
export interface ExecutionPauseResult extends ExecutionControlStatus {
  readonly stopped: number;
}

/** 全局执行控制服务。 */
export class ExecutionControlService implements ExecutionControl {
  private readonly store: ExecutionControlStore;
  private readonly now: () => string;
  private readonly onError: (error: unknown) => void;
  private state: ExecutionControlState;
  private readonly stopHandlers = new Set<
    (reason: string) => Promise<number>
  >();
  private readonly activeRuns = new Set<AbortController>();
  private readonly changeListeners = new Set<
    (status: ExecutionControlStatus) => void
  >();

  constructor(options: ExecutionControlServiceOptions) {
    this.store = options.store;
    this.now = options.now ?? (() => new Date().toISOString());
    this.onError = options.onError ?? (() => undefined);
    this.state = options.store.load() ?? createExecutionControlState();
  }

  /** 当前是否暂停接受新任务。 */
  isPaused(): boolean {
    return this.state.paused;
  }

  /** 读取状态快照。 */
  status(): ExecutionControlStatus {
    return toStatus(this.state);
  }

  /** 订阅急停/恢复状态变化；返回取消订阅函数。 */
  onChange(listener: (status: ExecutionControlStatus) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  /** 注册急停时执行的停止逻辑；多个服务可分别登记。 */
  registerStopHandler(handler: (reason: string) => Promise<number>): void {
    this.stopHandlers.add(handler);
  }

  /** 登记可被急停中止的运行；返回注销函数。 */
  registerRun(controller: AbortController): () => void {
    this.activeRuns.add(controller);
    return () => {
      this.activeRuns.delete(controller);
    };
  }

  /**
   * 急停：暂停接受新任务，并停止运行中与排队中的任务。
   *
   * 已经暂停时再次调用是幂等的；仍会中止残留的运行，但不会重复计停止数。
   */
  async pause(reason = "用户急停"): Promise<ExecutionPauseResult> {
    const wasPaused = this.state.paused;
    this.state = pauseExecution(this.state, this.now(), reason);

    try {
      await this.store.save(this.state);
    } catch (error) {
      // 状态已写入内存：即使磁盘失败也要继续中止任务，避免急停失效。
      this.onError(error);
    }

    let stopped = this.abortActiveRuns();

    if (!wasPaused) {
      for (const handler of this.stopHandlers) {
        try {
          stopped += await handler(reason);
        } catch (error) {
          this.onError(error);
        }
      }
    }

    this.emitChange();
    return { ...toStatus(this.state), stopped };
  }

  /** 显式恢复：允许重新接受新任务。 */
  async resume(): Promise<ExecutionControlStatus> {
    this.state = resumeExecution(this.state, this.now());

    try {
      await this.store.save(this.state);
    } catch (error) {
      this.onError(error);
    }

    this.emitChange();
    return toStatus(this.state);
  }

  /** 安全通知外部订阅者当前状态。 */
  private emitChange(): void {
    const status = toStatus(this.state);
    for (const listener of this.changeListeners) {
      try {
        listener(status);
      } catch (error) {
        this.onError(error);
      }
    }
  }

  /** 中止所有登记的运动控制器，返回数量。 */
  private abortActiveRuns(): number {
    let count = 0;

    for (const controller of [...this.activeRuns]) {
      if (!controller.signal.aborted) {
        controller.abort("用户急停");
        count += 1;
      }
    }

    return count;
  }
}

/** 只暴露展示需要的字段。 */
function toStatus(state: ExecutionControlState): ExecutionControlStatus {
  return {
    paused: state.paused,
    ...(state.pausedAt === undefined ? {} : { pausedAt: state.pausedAt }),
    ...(state.reason === undefined ? {} : { reason: state.reason }),
  };
}
