import { describe, expect, it, vi } from "vitest";
import {
  handleMessage,
  type MessageHandlerRuntime,
} from "../../src/cli/message-handler.js";

describe("CLI /life books 权限边界", () => {
  it("硬拒绝远程 origin=qq 调用 /life books import 读取本机文件", async () => {
    const importBook = vi.fn();
    const listBookshelf = vi.fn(async () => ({
      booksDir: "D:/home/Books",
      books: [],
    }));
    const outputs: string[] = [];

    const runtime = {
      executionControlService: { isPaused: () => false },
      lifeEngine: {
        listBookshelf,
        importBook,
      },
    } as unknown as MessageHandlerRuntime;

    await handleMessage({
      line: "/life books import D:\\Books\\novel.epub",
      runtime,
      sessionId: "s1",
      origin: "qq",
      write: (text) => outputs.push(text),
    });
    expect(outputs.join("")).toContain("远程渠道不允许导入本机文件");
    expect(importBook).not.toHaveBeenCalled();
  });

  it("硬拒绝远程 origin=qq 调用 /life explore now 与 on", async () => {
    const updateSettings = vi.fn();
    const exploreTopicNow = vi.fn();
    const getSnapshot = vi.fn(async () => ({
      settings: {
        webTopicExploreEnabled: false,
        maxTopicExplorationsPerDay: 3,
      },
    }));
    const runtime = {
      executionControlService: { isPaused: () => false },
      lifeEngine: {
        getSnapshot,
        updateSettings,
        exploreTopicNow,
      },
    } as unknown as MessageHandlerRuntime;

    const outNow: string[] = [];
    await handleMessage({
      line: "/life explore now 古代天文历法",
      runtime,
      sessionId: "s1",
      origin: "qq",
      write: (text) => outNow.push(text),
    });
    expect(outNow.join("")).toContain("远程渠道不允许修改探索设置或触发自主探索");
    expect(exploreTopicNow).not.toHaveBeenCalled();

    const outOn: string[] = [];
    await handleMessage({
      line: "/life explore on",
      runtime,
      sessionId: "s1",
      origin: "qq",
      write: (text) => outOn.push(text),
    });
    expect(outOn.join("")).toContain("远程渠道不允许修改探索设置或触发自主探索");
    expect(updateSettings).not.toHaveBeenCalled();
  });
});
