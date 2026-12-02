import { describe, expect, it } from "vitest";
import {
  KOTANA_MENU_OWNER,
  PetMenuClient,
} from "../src/runtime/pet-menu-client.js";

/** 一次 fetch 调用的记录。 */
interface FetchCall {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

/** 返回 JSON 响应。 */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** 挂起到调用方取消，模拟长轮询没有新事件。 */
function hangUntilAbort(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener(
      "abort",
      () => reject(new DOMException("aborted", "AbortError")),
      { once: true },
    );
  });
}

/** 判断请求是不是菜单注册。 */
function isRegister(call: FetchCall): boolean {
  return call.url.endsWith("/menu/item") && call.init?.method === "POST";
}

/** 读取请求头；没有该头时返回 undefined。 */
function headerValue(
  call: FetchCall | undefined,
  name: string,
): string | undefined {
  if (call?.init?.headers === undefined) return undefined;
  return new Headers(call.init.headers).get(name) ?? undefined;
}

describe("PetMenuClient", () => {
  it("注册桌面一级菜单项并派发点击", async () => {
    const calls: FetchCall[] = [];
    let eventsCalls = 0;

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });

      if (isRegister({ url, init })) {
        return jsonResponse({ ok: true });
      }
      if (url.includes("/menu/events")) {
        eventsCalls += 1;
        return eventsCalls === 1
          ? jsonResponse({ ok: true, events: { 打开值班台: "main" } })
          : hangUntilAbort(init?.signal);
      }
      return jsonResponse({ ok: true });
    }) as typeof fetch;

    const client = new PetMenuClient({
      port: 7340,
      fetch: fetchImpl,
      log: () => undefined,
    });
    await client.setLabels(["打开值班台"]);

    const clicked = new Promise<string>((resolve) => {
      client.start((label) => resolve(label));
    });

    await expect(clicked).resolves.toBe("打开值班台");

    const register = calls.find(isRegister);
    expect(register).toBeDefined();
    expect(JSON.parse(String(register?.init?.body))).toEqual({
      owner: KOTANA_MENU_OWNER,
      labels: ["打开值班台"],
      target: "desktop",
    });

    await client.stop();
    expect(
      calls.some(
        (call) =>
          call.url.includes("/menu/item?owner=") && call.init?.method === "DELETE",
      ),
    ).toBe(true);
  });

  it("文案变化会覆盖注册，桌宠重启后重新注册", async () => {
    const calls: FetchCall[] = [];
    let eventsCalls = 0;
    let registers = 0;
    let resolveReRegister: () => void = () => undefined;
    const reRegistered = new Promise<void>((resolve) => {
      resolveReRegister = resolve;
    });

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });

      if (isRegister({ url, init })) {
        registers += 1;
        if (registers === 2) resolveReRegister();
        return jsonResponse({ ok: true });
      }
      if (url.includes("/menu/events")) {
        eventsCalls += 1;
        // 第一次：桌宠重启后注册表丢了；之后挂起，等待测试结束。
        return eventsCalls === 1
          ? jsonResponse({ ok: false, reason: "unknown-owner", message: "重新注册" })
          : hangUntilAbort(init?.signal);
      }
      return jsonResponse({ ok: true });
    }) as typeof fetch;

    const client = new PetMenuClient({
      port: 7340,
      fetch: fetchImpl,
      log: () => undefined,
    });
    await client.setLabels(["打开值班台"]);
    client.start(() => undefined);

    await reRegistered;
    expect(registers).toBeGreaterThanOrEqual(2);

    await client.setLabels(["关闭值班台"]);
    const latest = calls.filter(isRegister).at(-1);
    expect(JSON.parse(String(latest?.init?.body))).toEqual({
      owner: KOTANA_MENU_OWNER,
      labels: ["关闭值班台"],
      target: "desktop",
    });

    await client.stop();
  });

  it("注册、轮询和注销都带桌宠能力令牌", async () => {
    const calls: FetchCall[] = [];
    let eventsCalls = 0;
    let resolveEvents: () => void = () => undefined;
    const eventsSeen = new Promise<void>((resolve) => {
      resolveEvents = resolve;
    });

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });

      if (isRegister({ url, init })) {
        return jsonResponse({ ok: true });
      }
      if (url.includes("/menu/events")) {
        eventsCalls += 1;
        resolveEvents();
        return eventsCalls === 1
          ? jsonResponse({ ok: true, events: {} })
          : hangUntilAbort(init?.signal);
      }
      return jsonResponse({ ok: true });
    }) as typeof fetch;

    const client = new PetMenuClient({
      port: 7340,
      token: "test-token",
      fetch: fetchImpl,
      log: () => undefined,
    });
    await client.setLabels(["打开值班台"]);
    client.start(() => undefined);

    await eventsSeen;

    expect(headerValue(calls.find(isRegister), "x-dsh-pet-token")).toBe(
      "test-token",
    );
    expect(
      headerValue(
        calls.find((call) => call.url.includes("/menu/events")),
        "x-dsh-pet-token",
      ),
    ).toBe("test-token");

    await client.stop();
    expect(
      headerValue(
        calls.find(
          (call) =>
            call.url.includes("/menu/item?owner=") &&
            call.init?.method === "DELETE",
        ),
        "x-dsh-pet-token",
      ),
    ).toBe("test-token");
  });
});
