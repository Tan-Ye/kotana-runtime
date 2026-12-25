import assert from "node:assert/strict";
import { test } from "node:test";
import { hasTauriIpc, MISSING_TAURI_IPC_HINT } from "../web/src/lib/ipc.ts";

test("普通浏览器没有 Tauri IPC", () => {
  assert.equal(hasTauriIpc({}), false);
});

test("注入 __TAURI_INTERNALS__.invoke 后识别为 Tauri", () => {
  assert.equal(
    hasTauriIpc({ __TAURI_INTERNALS__: { invoke: () => undefined } }),
    true,
  );
});

test("提示文案指向值班台启动命令", () => {
  assert.match(MISSING_TAURI_IPC_HINT, /console:dev/);
});
