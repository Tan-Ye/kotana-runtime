import { describe, expect, it } from "vitest";
import { parseKotanaCommand } from "../src/cli/entry.js";

describe("Kotana 顶层 CLI 命令", () => {
  it("接受 cli 子命令并保留参数", () => {
    expect(parseKotanaCommand(["cli", "--env-file", ".env.local"])).toEqual({
      command: "cli",
      args: ["--env-file", ".env.local"],
    });
  });

  it("接受 run 子命令并保留参数", () => {
    expect(parseKotanaCommand(["run", "--env-file", ".env.local"])).toEqual({
      command: "run",
      args: ["--env-file", ".env.local"],
    });
  });

  it("拒绝未知子命令", () => {
    expect(() => parseKotanaCommand(["server"])).toThrow("未知 kotana 子命令：server");
  });
});
