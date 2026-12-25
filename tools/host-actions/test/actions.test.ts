import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatActionLabel,
  isImplementedAction,
  parseHostAction,
} from "../src/actions.ts";
import { parseRegDefaultValue } from "../src/targets.ts";

describe("parseHostAction", () => {
  it("接受打开指定浏览器的结构化动作", () => {
    const action = parseHostAction({
      action: "browser.open",
      target: "chrome",
      url: "https://example.com",
    });

    assert.deepEqual(action, {
      action: "browser.open",
      target: "chrome",
      url: "https://example.com",
      risk: "low",
    });
    assert.equal(isImplementedAction(action), true);
    assert.equal(formatActionLabel(action), "browser.open chrome");
  });

  it("接受带显式路径的 app.launch", () => {
    const action = parseHostAction({
      action: "app.launch",
      target: "custom",
      path: "C:\\Tools\\custom.exe",
      args: { url: "https://example.com" },
    });

    assert.equal(action.action, "app.launch");
    assert.equal(action.path, "C:\\Tools\\custom.exe");
  });

  it("拒绝相对路径与未知动作", () => {
    assert.throws(
      () =>
        parseHostAction({
          action: "app.launch",
          target: "custom",
          path: "custom.exe",
        }),
      /绝对路径/,
    );
    assert.throws(
      () => parseHostAction({ action: "shell.run", command: "dir" }),
      /不支持的动作/,
    );
  });

  it("未实现的动作仍可被解析，但执行器会明确拒绝", () => {
    const action = parseHostAction({
      action: "browser.navigate",
      url: "https://example.com",
    });

    assert.equal(isImplementedAction(action), false);
  });
});

describe("parseRegDefaultValue", () => {
  it("从 reg query 输出里取默认路径", () => {
    const output = [
      "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe",
      "    (默认)    REG_SZ    C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "",
    ].join("\r\n");

    assert.equal(
      parseRegDefaultValue(output),
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    );
  });
});
