import { describe, expect, it } from "vitest";

import { hasTauriIpc, MISSING_TAURI_IPC_HINT } from "../web/src/lib/ipc.js";

describe("hasTauriIpc", () => {
  it("普通浏览器里没有注入，返回 false", () => {
    expect(hasTauriIpc({})).toBe(false);
    expect(hasTauriIpc({ __TAURI_INTERNALS__: {} })).toBe(false);
  });

  it("非函数 invoke 视为未注入，返回 false", () => {
    expect(hasTauriIpc({ __TAURI_INTERNALS__: { invoke: "nope" } })).toBe(false);
  });

  it("Tauri WebView 注入的函数 invoke 返回 true", () => {
    expect(hasTauriIpc({ __TAURI_INTERNALS__: { invoke: () => undefined } })).toBe(true);
  });

  it("默认作用域是当前全局环境，Node 下返回 false", () => {
    expect(hasTauriIpc()).toBe(false);
  });

  it("提示文案指向 pnpm tauri:dev", () => {
    expect(MISSING_TAURI_IPC_HINT).toContain("pnpm tauri:dev");
  });
});
