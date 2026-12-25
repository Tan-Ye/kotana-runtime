import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { CallbackProactiveChannel } from "../../../src/adapters/delivery/callback-channel.js";
import { PetBubbleChannel } from "../../../src/adapters/delivery/pet-bubble-channel.js";
import { SystemNotificationChannel } from "../../../src/adapters/delivery/system-notification-channel.js";
import { WebInboxChannel } from "../../../src/adapters/delivery/web-inbox-channel.js";

describe("CallbackProactiveChannel", () => {
  it("默认始终可用并转发文本到回调", async () => {
    const received: string[] = [];
    const channel = new CallbackProactiveChannel({
      id: "qq",
      send: async (text) => {
        received.push(text);
      },
    });

    await expect(channel.isAvailable()).resolves.toBe(true);
    await channel.send("记得休息");
    expect(received).toEqual(["记得休息"]);
  });
});

describe("WebInboxChannel", () => {
  it("按注入时钟发布站内消息并遵守可用性判断", async () => {
    const messages: Array<{ readonly text: string; readonly createdAt: string }> =
      [];
    const channel = new WebInboxChannel({
      isAvailable: () => false,
      now: () => "2026-12-25T10:00:00.000Z",
      publish: async (message) => {
        messages.push(message);
      },
    });

    expect(channel.id).toBe("web");
    await expect(channel.isAvailable()).resolves.toBe(false);
    await channel.send("你好");
    expect(messages).toEqual([
      { text: "你好", createdAt: "2026-12-25T10:00:00.000Z" },
    ]);
  });
});

describe("PetBubbleChannel", () => {
  it("构造时校验 lockTtlMs 与 timeoutMs，且拒绝越界端口", () => {
    expect(
      () =>
        new PetBubbleChannel({
          getPort: () => 7340,
          lockTtlMs: 0,
        }),
    ).toThrow("lockTtlMs 必须是正数");

    expect(
      () =>
        new PetBubbleChannel({
          getPort: () => 7340,
          timeoutMs: -1,
        }),
    ).toThrow("timeoutMs 必须是正数");

    expect(new PetBubbleChannel({ getPort: () => 0 }).isAvailable()).toBe(false);
    expect(new PetBubbleChannel({ getPort: () => 70_000 }).isAvailable()).toBe(
      false,
    );
    expect(new PetBubbleChannel({ getPort: () => 7340 }).isAvailable()).toBe(
      true,
    );
  });

  it("按 lock → broadcast → lock/release 投递，广播失败也保证释放锁", async () => {
    const calls: string[] = [];
    const fakeFetch = vi.fn(async (url: string | URL) => {
      const target = String(url);
      calls.push(target);

      if (target.includes("/lock?")) {
        return new Response(JSON.stringify({ ok: true, lockId: "lock-1" }), {
          status: 200,
        });
      }

      if (target.includes("/broadcast?")) {
        return new Response(
          JSON.stringify({ ok: false, reason: "桌宠正在播放动画" }),
          { status: 200 },
        );
      }

      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const channel = new PetBubbleChannel({
      getPort: () => 7340,
      petId: "main",
      fetch: fakeFetch,
    });

    await expect(channel.send("喝口水")).rejects.toThrow("桌宠正在播放动画");
    expect(calls.map((url) => new URL(url).pathname)).toEqual([
      "/dsh-pet-7340/lock",
      "/dsh-pet-7340/broadcast",
      "/dsh-pet-7340/lock/release",
    ]);
  });
});

describe("SystemNotificationChannel", () => {
  it("非 Windows 平台不可用且发送直接报错", async () => {
    const channel = new SystemNotificationChannel({ platform: "linux" });

    expect(channel.isAvailable()).toBe(false);
    await expect(channel.send("提醒")).rejects.toThrow("当前平台不支持系统通知");
  });

  it("Windows 平台转义单引号并压平换行后调用 PowerShell", async () => {
    let capturedArgs: readonly string[] = [];
    let unrefCalled = false;

    const spawnImpl = vi.fn((_command: string, args: readonly string[]) => {
      capturedArgs = args;
      const emitter = new EventEmitter() as ChildProcess;
      emitter.unref = () => {
        unrefCalled = true;
        return emitter;
      };
      queueMicrotask(() => emitter.emit("spawn"));
      return emitter;
    }) as unknown as typeof import("node:child_process").spawn;

    const channel = new SystemNotificationChannel({
      title: "Kotana's\n提醒",
      platform: "win32",
      spawnImpl,
    });

    await channel.send("第一行\r\n第二行 '测试'");

    expect(unrefCalled).toBe(true);
    const encodedIndex = capturedArgs.indexOf("-EncodedCommand");
    expect(encodedIndex).toBeGreaterThan(-1);
    const decoded = Buffer.from(
      capturedArgs[encodedIndex + 1] ?? "",
      "base64",
    ).toString("utf16le");
    expect(decoded).toContain("'Kotana''s 提醒'");
    expect(decoded).toContain("'第一行 第二行 ''测试'''");
  });
});
