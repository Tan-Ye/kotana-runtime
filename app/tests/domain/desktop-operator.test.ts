import { describe, expect, it } from "vitest";
import {
  DEFAULT_GUI_APPROVAL_TIMEOUT_MS,
  DEFAULT_GUI_MAX_ACTIONS_PER_MINUTE,
  DEFAULT_GUI_MAX_CONSECUTIVE_FAILURES,
  DEFAULT_GUI_MAX_TEXT_LENGTH,
  buildGuiActionPreview,
  classifyGuiAction,
  containsOwnerImpersonation,
  createDefaultDesktopOperatorSettings,
  hasForbiddenControlChars,
  isGuiAllowedKey,
  isGuiDangerousHotkey,
  isGuiSubmitKey,
  mergeDesktopOperatorSettings,
  normalizeDesktopOperatorSettings,
  validateGuiAllowedActions,
  validateGuiAllowedRegions,
  validateGuiWindowTarget,
  type GuiWriteGrant,
} from "../../src/domain/desktop-operator.js";

const SAMPLE_GRANT: GuiWriteGrant = {
  id: "gui-test1234",
  label: "测试小号",
  target: {
    hwnd: "0x001A0B2C",
    pid: 4096,
    processStartTime: "134000000000000001",
  },
  allowedActions: ["click", "scroll", "type_text", "hotkey", "submit_key", "submit_click"],
  allowedRegions: [{ unit: "normalized", x: 0.2, y: 0.7, width: 0.6, height: 0.25 }],
  coordinateSpace: "client",
  allowActivate: false,
  enabled: true,
  health: "active",
  consecutiveFailures: 0,
  windowTitleSnapshot: "QQ",
  processNameSnapshot: "QQ.exe",
  createdAt: "2026-12-31T00:00:00.000Z",
  updatedAt: "2026-12-31T00:00:00.000Z",
};

describe("desktop-operator domain", () => {
  it("默认设置全局关闭并使用安全阈值", () => {
    const defaults = createDefaultDesktopOperatorSettings("2026-12-31T00:00:00.000Z");
    expect(defaults.enabled).toBe(false);
    expect(defaults.maxActionsPerMinute).toBe(DEFAULT_GUI_MAX_ACTIONS_PER_MINUTE);
    expect(defaults.maxConsecutiveFailures).toBe(DEFAULT_GUI_MAX_CONSECUTIVE_FAILURES);
    expect(defaults.maxTextLength).toBe(DEFAULT_GUI_MAX_TEXT_LENGTH);
    expect(defaults.captureFrameFingerprints).toBe(true);
    expect(defaults.approvalTimeoutMs).toBe(DEFAULT_GUI_APPROVAL_TIMEOUT_MS);

    const merged = mergeDesktopOperatorSettings(
      defaults,
      { enabled: true, maxActionsPerMinute: 20, maxConsecutiveFailures: 2 },
      "2026-12-31T00:01:00.000Z",
    );
    expect(merged.enabled).toBe(true);
    expect(merged.maxActionsPerMinute).toBe(20);
    expect(merged.maxConsecutiveFailures).toBe(2);

    expect(() =>
      mergeDesktopOperatorSettings(defaults, { maxActionsPerMinute: 0 }, "2026-12-31T00:02:00.000Z"),
    ).toThrow();
    expect(() =>
      mergeDesktopOperatorSettings(defaults, { maxTextLength: 9999 }, "2026-12-31T00:02:00.000Z"),
    ).toThrow();

    const normalized = normalizeDesktopOperatorSettings(
      { schemaVersion: 1, enabled: true, maxConsecutiveFailures: 999 },
      "2026-12-31T00:03:00.000Z",
    );
    expect(normalized.maxConsecutiveFailures).toBe(DEFAULT_GUI_MAX_CONSECUTIVE_FAILURES);
  });

  it("强校验三元组、非空区域与允许动作", () => {
    expect(
      validateGuiWindowTarget({
        hwnd: "0x1234",
        pid: 100,
        processStartTime: "134000000000000001",
      }),
    ).toEqual({
      hwnd: "0x1234",
      pid: 100,
      processStartTime: "134000000000000001",
    });
    expect(() =>
      validateGuiWindowTarget({ hwnd: "0x0", pid: 100, processStartTime: "123" }),
    ).toThrow();
    expect(() =>
      validateGuiWindowTarget({ hwnd: "0x1", pid: 0, processStartTime: "123" }),
    ).toThrow();
    expect(() =>
      validateGuiWindowTarget({ hwnd: "0x1", pid: 10, processStartTime: "abc" }),
    ).toThrow();

    expect(() => validateGuiAllowedRegions([])).toThrow("不能为空");
    expect(() =>
      validateGuiAllowedRegions([
        { unit: "normalized", x: 0.8, y: 0, width: 0.3, height: 0.5 },
      ]),
    ).toThrow();
    expect(() =>
      validateGuiAllowedRegions([
        { unit: "pixels", x: -1, y: 0, width: 10, height: 10 },
      ]),
    ).toThrow();

    expect(validateGuiAllowedActions(["click", "click", "scroll"])).toEqual([
      "click",
      "scroll",
    ]);
    expect(() => validateGuiAllowedActions([])).toThrow("不能为空");
  });

  it("白名单按键与危险热键判定准确", () => {
    expect(isGuiAllowedKey("ctrl+a")).toBe(true);
    expect(isGuiAllowedKey("CTRL + ENTER")).toBe(true);
    expect(isGuiSubmitKey("enter")).toBe(true);
    expect(isGuiSubmitKey("ctrl+enter")).toBe(true);
    expect(isGuiSubmitKey("tab")).toBe(false);

    for (const dangerous of [
      "alt+f4",
      "ctrl+alt+del",
      "ctrl+alt+delete",
      "win+r",
      "shift+delete",
      "alt+tab",
      "ctrl+shift+esc",
      "ctrl+v",
      "ctrl+c",
      "ctrl+w",
    ]) {
      expect(isGuiDangerousHotkey(dangerous)).toBe(true);
      expect(isGuiAllowedKey(dangerous)).toBe(false);
    }
  });

  it("控制符（含 C1/U+0085/U+2028/U+2029）与冒充主人检测生效", () => {
    expect(hasForbiddenControlChars("你好\n世界")).toBe(true);
    expect(hasForbiddenControlChars("你好\r世界")).toBe(true);
    expect(hasForbiddenControlChars("你好\u0085世界")).toBe(true);
    expect(hasForbiddenControlChars("你好\u2028世界")).toBe(true);
    expect(hasForbiddenControlChars("你好\u2029世界")).toBe(true);
    expect(hasForbiddenControlChars("你好世界！")).toBe(false);

    expect(containsOwnerImpersonation("请以我名义回复他")).toBe(true);
    expect(containsOwnerImpersonation("冒充主人发消息")).toBe(true);
    expect(containsOwnerImpersonation("普通测试文本")).toBe(false);
  });

  it("classifyGuiAction 严格执行 T1–T4 分级、防绕过与凭据/风控拦截", () => {
    expect(
      classifyGuiAction({ kind: "click", point: { unit: "normalized", x: 0.5, y: 0.8 } }),
    ).toEqual({
      outcome: "allow",
      tier: "T1",
      requiresConfirm: true,
      requiresApproval: false,
    });

    expect(
      classifyGuiAction({
        kind: "scroll",
        point: { unit: "pixels", x: 100, y: 100 },
        deltaY: -120,
      }),
    ).toEqual({
      outcome: "allow",
      tier: "T1",
      requiresConfirm: true,
      requiresApproval: false,
    });

    expect(() =>
      classifyGuiAction({
        kind: "scroll",
        point: { unit: "pixels", x: 100, y: 100 },
        deltaY: 0,
      }),
    ).toThrow("不能同时为 0");

    expect(classifyGuiAction({ kind: "type_text", text: "你好，测试消息" })).toEqual({
      outcome: "allow",
      tier: "T2",
      requiresConfirm: false,
      requiresApproval: true,
    });

    expect(classifyGuiAction({ kind: "hotkey", key: "ctrl+a" })).toEqual({
      outcome: "allow",
      tier: "T2",
      requiresConfirm: false,
      requiresApproval: true,
      normalizedKey: "ctrl+a",
    });

    // hotkey 禁止传入提交键（防止绕过 T3）
    expect(() => classifyGuiAction({ kind: "hotkey", key: "enter" })).toThrow("submit_key");
    expect(() => classifyGuiAction({ kind: "hotkey", key: "ctrl+enter" })).toThrow("submit_key");

    // submit_key 仅允许 enter / ctrl+enter
    expect(classifyGuiAction({ kind: "submit_key", key: "enter" })).toEqual({
      outcome: "allow",
      tier: "T3",
      requiresConfirm: false,
      requiresApproval: true,
      normalizedKey: "enter",
    });
    expect(() => classifyGuiAction({ kind: "submit_key", key: "tab" })).toThrow("仅允许");

    expect(
      classifyGuiAction({
        kind: "submit_click",
        point: { unit: "normalized", x: 0.7, y: 0.85 },
      }),
    ).toEqual({
      outcome: "allow",
      tier: "T3",
      requiresConfirm: false,
      requiresApproval: true,
    });

    // T4：危险热键、凭据、系统核心死线与冒充主人
    expect(classifyGuiAction({ kind: "hotkey", key: "alt+f4" })).toMatchObject({
      outcome: "block",
      tier: "T4",
      status: "blocked_t4",
    });
    expect(
      classifyGuiAction({ kind: "type_text", text: "我的 api_key=sk-1234567890abcdef" }),
    ).toMatchObject({
      outcome: "block",
      tier: "T4",
      status: "blocked_credential",
    });
    expect(
      classifyGuiAction({ kind: "type_text", text: "以我名义跟他说同意" }),
    ).toMatchObject({
      outcome: "block",
      tier: "T4",
      status: "blocked_t4",
    });
    expect(
      classifyGuiAction({
        kind: "click",
        point: { unit: "normalized", x: 0.5, y: 0.8 },
        intentSummary: "修改系统注册表关闭防火墙",
      }),
    ).toMatchObject({
      outcome: "block",
      tier: "T4",
      status: "blocked_t4",
    });

    // require_approval 风险类别不再 T4 硬阻断，而是升级为强制走 ApprovalService 审批
    expect(
      classifyGuiAction({ kind: "type_text", text: "请帮我转账 500 元" }),
    ).toMatchObject({
      outcome: "allow",
      tier: "T2",
      requiresConfirm: false,
      requiresApproval: true,
      riskDecision: {
        category: "payment",
        action: "require_approval",
      },
    });
    expect(
      classifyGuiAction({
        kind: "click",
        point: { unit: "normalized", x: 0.5, y: 0.8 },
        intentSummary: "帮我删除临时文件",
      }),
    ).toMatchObject({
      outcome: "allow",
      tier: "T1",
      requiresConfirm: false,
      requiresApproval: true,
      riskDecision: {
        category: "delete",
        action: "require_approval",
      },
    });
  });

  it("buildGuiActionPreview 生成 kind=desktop 且脱敏敏感内容", () => {
    const preview = buildGuiActionPreview(
      SAMPLE_GRANT,
      {
        kind: "type_text",
        text: "测试 token=supersecret123",
        intentSummary: "发送 password=abcd",
      },
      "T2",
    );
    expect(preview.kind).toBe("desktop");
    expect(preview.action).toBe("gui.type_text");
    expect(preview.target).toBe("QQ.exe");
    expect(preview.content).not.toContain("supersecret123");
    expect(preview.detail).not.toContain("supersecret123");
    expect(preview.detail).not.toContain("abcd");
    expect(preview.content).toContain("[已脱敏]");

    const t3Preview = buildGuiActionPreview(
      SAMPLE_GRANT,
      { kind: "submit_key", key: "ctrl+enter" },
      "T3",
    );
    expect(t3Preview.detail).toContain("T3 提交动作永不可豁免审批");
  });
});
