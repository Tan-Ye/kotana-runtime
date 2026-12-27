import type { WebConsoleEventTopic } from "../adapters/web-console/web-console-process.js";
import type { RuntimeComponents } from "./create-runtime.js";

/** 推送事件目标；`WebConsoleProcess` 直接满足该最小接口。 */
export interface WebConsoleEventPublisher {
  publishEvent(topic: WebConsoleEventTopic, payload?: unknown): boolean;
}

/**
 * 将 Runtime 内各领域服务的变化事件桥接到值班台主动推送管道。
 *
 * - 小体量状态（审批、急停、存储健康）直接推送最新快照，减少往返；
 * - 列表类变化（派活、会话、自动派单）做轻量节流合并后推送失效信号。
 *
 * 返回的 `detach` 函数负责取消全部订阅并清理待发射的节流定时器。
 */
export function attachWebConsoleEvents(
  runtime: Pick<
    RuntimeComponents,
    | "approvalService"
    | "executionControlService"
    | "dispatchService"
    | "storageHealthService"
    | "onSessionChange"
    | "onWatchChange"
  >,
  publisher: WebConsoleEventPublisher,
): () => void {
  const unsubscribers: (() => void)[] = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const makeThrottled = (
    delayMs: number,
    flush: () => void,
  ): { trigger: () => void; cancel: () => void } => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cancel = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timers.delete(timer);
        timer = null;
      }
    };
    const trigger = () => {
      if (timer !== null) return;
      timer = setTimeout(() => {
        if (timer !== null) timers.delete(timer);
        timer = null;
        flush();
      }, delayMs);
      timer.unref?.();
      timers.add(timer);
    };
    return { trigger, cancel };
  };

  // 1. 待审批收件箱：数量变化时直推最新列表。
  unsubscribers.push(
    runtime.approvalService.onPendingChange(() => {
      publisher.publishEvent("approvals.changed", {
        items: runtime.approvalService.list(),
      });
    }),
  );

  // 2. 全局急停状态：立即直推最新状态。
  unsubscribers.push(
    runtime.executionControlService.onChange((status) => {
      publisher.publishEvent("execution-control.changed", { status });
    }),
  );

  // 3. 派活记录与中间步骤：按 250ms 合并高频步骤，保留最后一次 dispatchId（单 ID 时携带）。
  let pendingDispatchId: string | undefined;
  let multipleDispatches = false;
  const dispatchThrottled = makeThrottled(250, () => {
    const payload =
      !multipleDispatches && pendingDispatchId !== undefined
        ? { dispatchId: pendingDispatchId }
        : {};
    pendingDispatchId = undefined;
    multipleDispatches = false;
    publisher.publishEvent("dispatches.changed", payload);
  });
  unsubscribers.push(
    runtime.dispatchService.onChange((event) => {
      if (event.dispatchId !== undefined) {
        if (
          pendingDispatchId !== undefined &&
          pendingDispatchId !== event.dispatchId
        ) {
          multipleDispatches = true;
        } else {
          pendingDispatchId = event.dispatchId;
        }
      } else {
        multipleDispatches = true;
      }
      dispatchThrottled.trigger();
    }),
  );
  unsubscribers.push(dispatchThrottled.cancel);

  // 4. 会话与活动会话变更：按 150ms 合并，避免单轮对话多次落盘触发重复刷新。
  let pendingSessionId: string | undefined;
  let pendingActiveSessionId: string | undefined;
  const sessionThrottled = makeThrottled(150, () => {
    const payload = {
      ...(pendingSessionId === undefined ? {} : { sessionId: pendingSessionId }),
      ...(pendingActiveSessionId === undefined
        ? {}
        : { activeSessionId: pendingActiveSessionId }),
    };
    pendingSessionId = undefined;
    pendingActiveSessionId = undefined;
    publisher.publishEvent("sessions.changed", payload);
  });
  unsubscribers.push(
    runtime.onSessionChange((event) => {
      if (event.sessionId !== undefined) {
        pendingSessionId = event.sessionId;
      }
      if (event.activeSessionId !== undefined) {
        pendingActiveSessionId = event.activeSessionId;
      }
      sessionThrottled.trigger();
    }),
  );
  unsubscribers.push(sessionThrottled.cancel);

  // 5. 自动派单设置或触发记录变更：按 200ms 合并。
  const watchThrottled = makeThrottled(200, () => {
    publisher.publishEvent("watch.changed", {});
  });
  unsubscribers.push(
    runtime.onWatchChange(() => {
      watchThrottled.trigger();
    }),
  );
  unsubscribers.push(watchThrottled.cancel);

  // 6. JSONL 事实日志容量健康状态变更：直推最新报告。
  unsubscribers.push(
    runtime.storageHealthService.onChange((report) => {
      publisher.publishEvent("storage.warning", { report });
    }),
  );

  return () => {
    for (const timer of timers) {
      clearTimeout(timer);
    }
    timers.clear();
    for (const unsubscribe of unsubscribers) {
      unsubscribe();
    }
  };
}
