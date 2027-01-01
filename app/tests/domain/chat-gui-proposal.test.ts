import { describe, expect, it } from "vitest";
import {
  CHAT_GUI_ALLOWED_HOTKEYS,
  filterChatProposableGrants,
  formatChatGuiProposalFallbackReply,
  formatChatGuiProposalToolMessage,
  isChatGuiProposalIntent,
  isPointWithinNormalizedGrantRegions,
  parseChatGuiProposalToolArgs,
} from "../../src/domain/chat-gui-proposal.js";
import {
  createDefaultDesktopOperatorSettings,
  normalizeDesktopOperatorSettings,
  type GuiWriteGrant,
} from "../../src/domain/desktop-operator.js";

function makeGrant(overrides?: Partial<GuiWriteGrant>): GuiWriteGrant {
  return {
    id: "gui-test-01",
    label: "QQ测试小号",
    target: {
      hwnd: "0x1001",
      pid: 4000,
      processStartTime: "134000000000000001",
    },
    allowedActions: ["click", "scroll", "type_text", "hotkey"],
    allowedRegions: [
      { unit: "normalized", x: 0.3, y: 0.7, width: 0.65, height: 0.2 },
    ],
    coordinateSpace: "client",
    allowActivate: false,
    enabled: true,
    health: "active",
    consecutiveFailures: 0,
    windowTitleSnapshot: "ds测试窗口",
    processNameSnapshot: "QQ.exe",
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("Module 5 domain: chat-gui-proposal", () => {
  it("keeps allowChatProposals false by default and backward-compatible on old settings", () => {
    const defaults = createDefaultDesktopOperatorSettings("2027-01-01T00:00:00.000Z");
    expect(defaults.allowChatProposals).toBe(false);

    const migrated = normalizeDesktopOperatorSettings(
      { schemaVersion: 1, enabled: true },
      "2027-01-01T00:00:00.000Z",
    );
    expect(migrated.enabled).toBe(true);
    expect(migrated.allowChatProposals).toBe(false);
  });

  it("excludes submit keys from CHAT_GUI_ALLOWED_HOTKEYS", () => {
    expect(CHAT_GUI_ALLOWED_HOTKEYS).toContain("ctrl+a");
    expect(CHAT_GUI_ALLOWED_HOTKEYS).toContain("backspace");
    expect(CHAT_GUI_ALLOWED_HOTKEYS).not.toContain("enter");
    expect(CHAT_GUI_ALLOWED_HOTKEYS).not.toContain("ctrl+enter");
  });

  it("filters only active enabled grants with proposable allowedActions (including T3)", () => {
    const grants = [
      makeGrant({ id: "active-ok" }),
      makeGrant({ id: "disabled", enabled: false }),
      makeGrant({ id: "mismatch", health: "binding_mismatch" }),
      makeGrant({ id: "circuit", health: "circuit_open" }),
      makeGrant({ id: "t3-only", allowedActions: ["submit_key", "submit_click"] }),
    ];
    expect(filterChatProposableGrants(grants).map((g) => g.id)).toEqual([
      "active-ok",
      "t3-only",
    ]);
  });

  it("detects explicit GUI proposal intents (including submit/enter) and rejects hard-block/read-only/question/dev inputs", () => {
    const grants = [makeGrant()];

    // 正例
    expect(isChatGuiProposalIntent("帮我在 QQ测试小号 里点击输入框 (0.5, 0.8)", grants)).toBe(true);
    expect(isChatGuiProposalIntent("请在 QQ 输入文本 你好世界", grants)).toBe(true);
    expect(isChatGuiProposalIntent("把当前窗口往下滚动一下", grants)).toBe(true);
    expect(isChatGuiProposalIntent("在输入框里按下 ctrl+a 全选", grants)).toBe(true);
    expect(isChatGuiProposalIntent("在 QQ测试小号 里按回车提交", grants)).toBe(true);

    // 反例：只读查看、疑问/能力探讨、代码任务、命令、底层死线、纯发消息指令（无 GUI 动作线索）
    expect(isChatGuiProposalIntent("帮我看看 QQ测试小号 窗口里说了什么", grants)).toBe(false);
    expect(isChatGuiProposalIntent("你能帮我点击窗口吗？", grants)).toBe(false);
    expect(isChatGuiProposalIntent("修复点击按钮报错的单元测试代码", grants)).toBe(false);
    expect(isChatGuiProposalIntent("/gui status", grants)).toBe(false);
    expect(isChatGuiProposalIntent("帮我给张三发一条 QQ 消息", grants)).toBe(false);
    expect(isChatGuiProposalIntent("在窗口里点击修改系统注册表", grants)).toBe(false);
    expect(isChatGuiProposalIntent("帮我在 QQ测试小号 里冒充我点击输入框", grants)).toBe(false);
    expect(isChatGuiProposalIntent("今天天气怎么样", grants)).toBe(false);
    expect(isChatGuiProposalIntent("帮我在输入框输入文字", [])).toBe(false);
  });

  it("parses valid T1/T2/T3 tool arguments while forbidding hotkey masquerading as submit_key", () => {
    expect(
      parseChatGuiProposalToolArgs({
        grantId: "gui-test-01",
        actionKind: "click",
        point: { unit: "normalized", x: 0.5, y: 0.8 },
        intentSummary: "点击输入区域",
      }),
    ).toEqual({
      ok: true,
      grantId: "gui-test-01",
      action: {
        kind: "click",
        point: { unit: "normalized", x: 0.5, y: 0.8 },
        intentSummary: "点击输入区域",
      },
    });

    expect(
      parseChatGuiProposalToolArgs({
        grantId: "gui-test-01",
        actionKind: "type_text",
        text: "测试文字",
        intentSummary: "填写草稿",
      }),
    ).toMatchObject({ ok: true, action: { kind: "type_text", text: "测试文字" } });

    expect(
      parseChatGuiProposalToolArgs({
        grantId: "gui-test-01",
        actionKind: "hotkey",
        key: "ctrl+a",
        intentSummary: "全选输入框内容",
      }),
    ).toMatchObject({ ok: true, action: { kind: "hotkey", key: "ctrl+a" } });

    // T3 显式 submit_key / submit_click 放行解析（强制审批仍由服务层保障）
    expect(
      parseChatGuiProposalToolArgs({
        grantId: "gui-test-01",
        actionKind: "submit_key",
        key: "enter",
        intentSummary: "提交",
      }),
    ).toEqual({
      ok: true,
      grantId: "gui-test-01",
      action: {
        kind: "submit_key",
        key: "enter",
        intentSummary: "提交",
      },
    });

    expect(
      parseChatGuiProposalToolArgs({
        grantId: "gui-test-01",
        actionKind: "submit_click",
        point: { unit: "normalized", x: 0.9, y: 0.8 },
        intentSummary: "点击发送",
      }),
    ).toEqual({
      ok: true,
      grantId: "gui-test-01",
      action: {
        kind: "submit_click",
        point: { unit: "normalized", x: 0.9, y: 0.8 },
        intentSummary: "点击发送",
      },
    });

    // hotkey 伪装提交键仍硬拒
    expect(
      parseChatGuiProposalToolArgs({
        grantId: "gui-test-01",
        actionKind: "hotkey",
        key: "enter",
        intentSummary: "回车",
      }),
    ).toMatchObject({ ok: false, code: "CHAT_PROPOSAL_T3_SUBMIT_KEY_REQUIRED" });

    expect(
      parseChatGuiProposalToolArgs({
        grantId: "gui-test-01",
        actionKind: "hotkey",
        key: "ctrl+enter",
        intentSummary: "组合回车",
      }),
    ).toMatchObject({ ok: false, code: "CHAT_PROPOSAL_T3_SUBMIT_KEY_REQUIRED" });

    // scroll 合法与非法
    expect(
      parseChatGuiProposalToolArgs({
        grantId: "gui-test-01",
        actionKind: "scroll",
        point: { unit: "normalized", x: 0.5, y: 0.8 },
        deltaY: -120,
        intentSummary: "向下滚动",
      }),
    ).toMatchObject({
      ok: true,
      action: { kind: "scroll", deltaY: -120, deltaX: 0 },
    });
    expect(
      parseChatGuiProposalToolArgs({
        grantId: "gui-test-01",
        actionKind: "scroll",
        point: { unit: "normalized", x: 0.5, y: 0.8 },
        deltaY: 0,
        deltaX: 0,
        intentSummary: "零滚动",
      }),
    ).toMatchObject({ ok: false, code: "INVALID_ARGS" });

    // click 越界点位、非法 button/clickCount 与缺 intentSummary
    expect(
      parseChatGuiProposalToolArgs({
        grantId: "gui-test-01",
        actionKind: "click",
        point: { unit: "normalized", x: 1.2, y: 0.8 },
        intentSummary: "越界点击",
      }),
    ).toMatchObject({ ok: false, code: "INVALID_ARGS" });
    expect(
      parseChatGuiProposalToolArgs({
        grantId: "gui-test-01",
        actionKind: "click",
        point: { unit: "normalized", x: 0.5, y: 0.8 },
        button: "middle",
        intentSummary: "中键点击",
      }),
    ).toMatchObject({ ok: false, code: "INVALID_ARGS" });
    expect(
      parseChatGuiProposalToolArgs({
        grantId: "gui-test-01",
        actionKind: "click",
        point: { unit: "normalized", x: 0.5, y: 0.8 },
        clickCount: 3,
        intentSummary: "三连击",
      }),
    ).toMatchObject({ ok: false, code: "INVALID_ARGS" });
    expect(
      parseChatGuiProposalToolArgs({
        grantId: "gui-test-01",
        actionKind: "click",
        point: { unit: "normalized", x: 0.5, y: 0.8 },
      }),
    ).toMatchObject({ ok: false, code: "INVALID_ARGS" });
  });

  it("checks normalized region bounds upfront when all grant regions are normalized", () => {
    const regions = [
      { unit: "normalized" as const, x: 0.3, y: 0.7, width: 0.65, height: 0.2 },
    ];
    expect(
      isPointWithinNormalizedGrantRegions(
        { unit: "normalized", x: 0.5, y: 0.8 },
        regions,
      ),
    ).toBe(true);
    expect(
      isPointWithinNormalizedGrantRegions(
        { unit: "normalized", x: 0.05, y: 0.1 },
        regions,
      ),
    ).toBe(false);
    // 混合像素区域交由底层 helper 结合实时窗口尺寸判断
    expect(
      isPointWithinNormalizedGrantRegions(
        { unit: "normalized", x: 0.05, y: 0.1 },
        [{ unit: "pixels", x: 10, y: 10, width: 100, height: 100 }],
      ),
    ).toBe(true);
  });

  it("formats honest fallback reply and sanitized tool message", () => {
    const queued = {
      status: "queued" as const,
      toolCallId: "tc-1",
      approvalId: "approval-abc",
      grantId: "gui-test-01",
      grantLabel: "QQ测试小号",
      tier: "T1" as const,
      actionKind: "click" as const,
      summary: "T1 点击「QQ测试小号」norm(0.500, 0.800)",
      expiresAt: "2027-01-01T00:02:00.000Z",
    };
    const reply = formatChatGuiProposalFallbackReply([queued]);
    expect(reply).toContain("还没有执行");
    expect(reply).toContain("approval-abc");
    const json = JSON.parse(formatChatGuiProposalToolMessage(queued)) as Record<string, unknown>;
    expect(json["status"]).toBe("queued_for_approval");
    expect(json["executed"]).toBe(false);

    const blockedReply = formatChatGuiProposalFallbackReply([
      {
        status: "blocked",
        toolCallId: "tc-2",
        code: "CHAT_PROPOSAL_T3_FORBIDDEN",
        reason: "禁止提案提交动作。",
      },
    ]);
    expect(blockedReply).toContain("没有进入审批");
    expect(blockedReply).toContain("禁止提案提交动作。");
  });
});
