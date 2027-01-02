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

  it("支持 /life explore sources 只读查询，并硬拒绝 origin=qq 执行 approve/dismiss", async () => {
    const listSourceRecommendations = vi.fn(async () => [
      {
        schemaVersion: 1,
        id: "src-12345678-abcd",
        kind: "bookmark",
        url: "https://example.org/lunar",
        title: "朔望月科普",
        reason: "内容清晰",
        topic: "历法",
        sourceActivityId: "life-1",
        evidenceIds: ["life:activity:life-1"],
        status: "pending",
        createdAt: "2027-01-02T00:00:00.000Z",
        updatedAt: "2027-01-02T00:00:00.000Z",
      },
    ]);
    const decideSourceRecommendation = vi.fn();
    const runtime = {
      executionControlService: { isPaused: () => false },
      lifeEngine: {
        getSnapshot: vi.fn(async () => ({
          settings: {
            webTopicExploreEnabled: true,
            maxTopicExplorationsPerDay: 3,
          },
        })),
        listSourceRecommendations,
        decideSourceRecommendation,
      },
    } as unknown as MessageHandlerRuntime;

    const outList: string[] = [];
    await handleMessage({
      line: "/life explore sources",
      runtime,
      sessionId: "s1",
      origin: "qq",
      write: (text) => outList.push(text),
    });
    expect(outList.join("")).toContain("朔望月科普");
    expect(outList.join("")).toContain("src-1234");

    const outApprove: string[] = [];
    await handleMessage({
      line: "/life explore approve src-1234",
      runtime,
      sessionId: "s1",
      origin: "qq",
      write: (text) => outApprove.push(text),
    });
    expect(outApprove.join("")).toContain("远程渠道不允许修改探索设置或触发自主探索");

    const outDismiss: string[] = [];
    await handleMessage({
      line: "/life explore dismiss src-1234",
      runtime,
      sessionId: "s1",
      origin: "qq",
      write: (text) => outDismiss.push(text),
    });
    expect(outDismiss.join("")).toContain("远程渠道不允许修改探索设置或触发自主探索");
    expect(decideSourceRecommendation).not.toHaveBeenCalled();

    // 本机渠道拼写错误标志应报用法错误而非静默忽略
    const outBadFlag: string[] = [];
    await handleMessage({
      line: "/life explore approve src-1234 --fed",
      runtime,
      sessionId: "s1",
      origin: "cli",
      write: (text) => outBadFlag.push(text),
    });
    expect(outBadFlag.join("")).toContain("用法：/life explore approve");
    expect(decideSourceRecommendation).not.toHaveBeenCalled();
  });
});
