import { describe, expect, it, vi } from "vitest";
import { attachWebConsoleEvents } from "../src/runtime/web-console-event-hub.js";
import type { WebConsoleEventTopic } from "../src/adapters/web-console/web-console-process.js";
import type { StorageHealthReport } from "../src/domain/storage-health.js";

function createEmitter<T>() {
  const listeners = new Set<(value: T) => void>();
  return {
    subscribe: (listener: (value: T) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit: (value: T) => {
      for (const listener of listeners) listener(value);
    },
  };
}

describe("attachWebConsoleEvents", () => {
  it("将审批、急停、派活、会话、自动派单与容量预警桥接到推送通道", async () => {
    vi.useFakeTimers();
    try {
      const approvalEmitter = createEmitter<number>();
      const controlEmitter = createEmitter<{ paused: boolean }>();
      const dispatchEmitter = createEmitter<{ dispatchId?: string }>();
      const sessionEmitter = createEmitter<{
        sessionId?: string;
        activeSessionId?: string;
      }>();
      const watchEmitter = createEmitter<void>();
      const storageEmitter = createEmitter<StorageHealthReport>();

      const published: { topic: WebConsoleEventTopic; payload: unknown }[] = [];
      const publisher = {
        publishEvent: vi.fn((topic: WebConsoleEventTopic, payload?: unknown) => {
          published.push({ topic, payload });
          return true;
        }),
      };

      const detach = attachWebConsoleEvents(
        {
          approvalService: {
            onPendingChange: approvalEmitter.subscribe,
            list: () => [{ id: "appr-1" }] as never,
          },
          executionControlService: {
            onChange: controlEmitter.subscribe,
          },
          dispatchService: {
            onChange: dispatchEmitter.subscribe,
          },
          storageHealthService: {
            onChange: storageEmitter.subscribe,
          },
          onSessionChange: sessionEmitter.subscribe,
          onWatchChange: watchEmitter.subscribe,
        } as never,
        publisher,
      );

      // 直推事件
      approvalEmitter.emit(1);
      controlEmitter.emit({ paused: true });
      storageEmitter.emit({ schemaVersion: 1, status: "warn" } as StorageHealthReport);

      expect(published.map((item) => item.topic)).toEqual([
        "approvals.changed",
        "execution-control.changed",
        "storage.warning",
      ]);

      // 节流合并事件
      dispatchEmitter.emit({ dispatchId: "d-1" });
      dispatchEmitter.emit({ dispatchId: "d-1" });
      sessionEmitter.emit({ sessionId: "s-1" });
      sessionEmitter.emit({ activeSessionId: "s-2" });
      watchEmitter.emit();
      watchEmitter.emit();

      await vi.advanceTimersByTimeAsync(300);

      expect(published.map((item) => item.topic)).toEqual([
        "approvals.changed",
        "execution-control.changed",
        "storage.warning",
        "sessions.changed",
        "watch.changed",
        "dispatches.changed",
      ]);
      expect(published.find((i) => i.topic === "dispatches.changed")?.payload).toEqual({
        dispatchId: "d-1",
      });
      expect(published.find((i) => i.topic === "sessions.changed")?.payload).toEqual({
        sessionId: "s-1",
        activeSessionId: "s-2",
      });

      // detach 后不再发送
      const countBefore = published.length;
      detach();
      approvalEmitter.emit(0);
      dispatchEmitter.emit({ dispatchId: "d-2" });
      await vi.advanceTimersByTimeAsync(500);
      expect(published).toHaveLength(countBefore);
    } finally {
      vi.useRealTimers();
    }
  });
});
