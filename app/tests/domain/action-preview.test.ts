import { describe, expect, it } from "vitest";
import {
  buildHostActionPreview,
  isActionPreview,
} from "../../src/domain/action-preview.js";

describe("执行前动作预览", () => {
  it("保留对历史 desktop 预览记录的反序列化兼容", () => {
    const legacy = {
      kind: "desktop",
      action: "desktop_set_value",
      target: "记事本",
      window: "win-1",
      element: "edit-3",
      content: "给张三的会议纪要",
      summary: "在 edit-3 输入「给张三的会议纪要」（记事本 / win-1）",
      detail: "动作：desktop_set_value\n目标应用：记事本\n内容：给张三的会议纪要",
    };

    expect(isActionPreview(legacy)).toBe(true);
  });

  it("宿主机打开地址展示 URL 与浏览器", () => {
    const preview = buildHostActionPreview({
      action: "browser.open",
      target: "chrome",
      url: "https://example.com/docs",
    });

    expect(preview.kind).toBe("host");
    expect(preview.target).toBe("chrome");
    expect(preview.address).toBe("https://example.com/docs");
    expect(preview.summary).toContain("https://example.com/docs");
    expect(preview.detail).toContain("地址：https://example.com/docs");
  });

  it("启动软件展示程序与路径", () => {
    const preview = buildHostActionPreview({
      action: "app.launch",
      target: "notepad",
      path: "C:\\Windows\\notepad.exe",
    });

    expect(preview.target).toBe("notepad");
    expect(preview.address).toBe("C:\\Windows\\notepad.exe");
    expect(preview.summary).toContain("notepad");
  });
});
