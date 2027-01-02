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
});
