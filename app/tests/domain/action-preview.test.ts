import { describe, expect, it } from "vitest";
import {
  buildDesktopActionPreview,
  buildHostActionPreview,
  isActionPreview,
} from "../../src/domain/action-preview.js";

describe("执行前动作预览", () => {
  it("输入文本时展示目标应用、窗口与完整内容", () => {
    const preview = buildDesktopActionPreview("desktop_set_value", {
      app: "记事本",
      window_id: "win-1",
      ref_id: "edit-3",
      value: "给张三的会议纪要",
    });

    expect(preview.kind).toBe("desktop");
    expect(preview.target).toBe("记事本");
    expect(preview.window).toBe("win-1");
    expect(preview.element).toBe("edit-3");
    expect(preview.content).toBe("给张三的会议纪要");
    expect(preview.summary).toContain("给张三的会议纪要");
    expect(preview.detail).toContain("目标应用：记事本");
    expect(preview.detail).toContain("内容：给张三的会议纪要");
    expect(isActionPreview(preview)).toBe(true);
  });

  it("点击展示目标元素，按键展示组合键", () => {
    const click = buildDesktopActionPreview("desktop_click", {
      app: "微信",
      ref_id: "send-button",
    });
    const press = buildDesktopActionPreview("desktop_press", {
      app: "微信",
      combo: "CTRL+ENTER",
    });

    expect(click.summary).toContain("send-button");
    expect(click.target).toBe("微信");
    expect(press.content).toBe("CTRL+ENTER");
    expect(press.summary).toContain("CTRL+ENTER");
  });

  it("发送消息时保留消息正文与对象", () => {
    const preview = buildDesktopActionPreview("desktop_set_value", {
      app: "微信",
      window_id: "chat-张三",
      value: "今晚七点见",
      recipient: "张三",
    });

    expect(preview.content).toBe("今晚七点见");
    expect(preview.recipient).toBe("张三");
    expect(preview.detail).toContain("对象：张三");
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
