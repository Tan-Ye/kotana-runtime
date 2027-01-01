import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { filterSoftwareItems } from "../web/src/lib/software.ts";
import {
  filterRunLogs,
  mergeSettingsFormOnRefresh,
  parseProactiveIntervalMinutes,
  shouldRenderApprovalInbox,
} from "../web/src/lib/view-helpers.ts";
import type { RunLogEvent, SoftwareScanItem } from "../web/src/lib/types.ts";

const componentsDir = fileURLToPath(
  new URL("../web/src/components", import.meta.url),
);

test("主动关心间隔校验拦截 0、NaN、负数、小数与越界值", () => {
  assert.equal(parseProactiveIntervalMinutes(""), null);
  assert.equal(parseProactiveIntervalMinutes("0"), null);
  assert.equal(parseProactiveIntervalMinutes("-10"), null);
  assert.equal(parseProactiveIntervalMinutes("4"), null);
  assert.equal(parseProactiveIntervalMinutes("1441"), null);
  assert.equal(parseProactiveIntervalMinutes("NaN"), null);
  assert.equal(parseProactiveIntervalMinutes("12.5"), null);
  assert.equal(parseProactiveIntervalMinutes("60min"), null);

  assert.equal(parseProactiveIntervalMinutes("5"), 5);
  assert.equal(parseProactiveIntervalMinutes(" 120 "), 120);
  assert.equal(parseProactiveIntervalMinutes("1440"), 1440);
});

test("软件列表关键词过滤覆盖名称、能力、调用方式与发布者", () => {
  const items: SoftwareScanItem[] = [
    {
      id: "git",
      name: "Git",
      kind: "cli",
      available: true,
      callable: true,
      publisher: "Git Project",
      capabilities: ["版本控制", "分支管理"],
      methods: ["git status"],
      alternatives: [],
    },
    {
      id: "word",
      name: "Microsoft Word",
      kind: "app",
      available: true,
      callable: false,
      publisher: "Microsoft",
      capabilities: ["文字排版"],
      methods: [],
      alternatives: ["豆包文档处理"],
    },
  ];

  assert.equal(filterSoftwareItems(items, "").length, 2);
  assert.deepEqual(
    filterSoftwareItems(items, "版本控制").map((item) => item.id),
    ["git"],
  );
  assert.deepEqual(
    filterSoftwareItems(items, "豆包").map((item) => item.id),
    ["word"],
  );
  assert.equal(filterSoftwareItems(items, "不存在的软件").length, 0);
});

test("运行日志按级别与关键词联合筛选", () => {
  const logs: RunLogEvent[] = [
    {
      eventId: "e1",
      runId: "run-1",
      level: "info",
      eventType: "chat.reply",
      occurredAt: "2026-12-25T10:00:00.000Z",
      payload: { summary: "正常回复" },
    },
    {
      eventId: "e2",
      runId: "run-2",
      level: "warn",
      eventType: "memory.embedding.fallback",
      occurredAt: "2026-12-25T10:01:00.000Z",
      payload: { reason: "missing key" },
    },
    {
      eventId: "e3",
      runId: "run-3",
      level: "error",
      eventType: "dispatch.failed",
      occurredAt: "2026-12-25T10:02:00.000Z",
      payload: { message: "timeout" },
    },
  ];

  assert.deepEqual(
    filterRunLogs(logs, "warn").map((item) => item.eventId),
    ["e2"],
  );
  assert.deepEqual(
    filterRunLogs(logs, "error", "timeout").map((item) => item.eventId),
    ["e3"],
  );
  assert.deepEqual(
    filterRunLogs(logs, "all", "run-2").map((item) => item.eventId),
    ["e2"],
  );
});

test("设置中心状态刷新不覆盖未保存的表单编辑", () => {
  const edited = {
    provider: "openai",
    model: "gpt-4o",
    baseUrl: "https://example.com/v1",
    apiKey: "sk-draft",
  };
  const server = {
    provider: "deepseek",
    model: "deepseek-chat",
    baseUrl: "https://api.deepseek.com",
  };

  // 有未保存修改时，普通状态刷新必须保留用户输入。
  assert.deepEqual(
    mergeSettingsFormOnRefresh(edited, server, { dirty: true }),
    edited,
  );

  // 没有未保存修改时，同步服务端配置并保留尚未提交的 apiKey。
  assert.deepEqual(
    mergeSettingsFormOnRefresh(edited, server, { dirty: false }),
    {
      provider: "deepseek",
      model: "deepseek-chat",
      baseUrl: "https://api.deepseek.com",
      apiKey: "sk-draft",
    },
  );

  // 保存成功或首次加载（forceForm）时，以服务端为准并清空 apiKey 输入框。
  assert.deepEqual(
    mergeSettingsFormOnRefresh(edited, server, { dirty: true, forceForm: true }),
    {
      provider: "deepseek",
      model: "deepseek-chat",
      baseUrl: "https://api.deepseek.com",
      apiKey: "",
    },
  );
});

test("审批收件箱在最后一条审批清空后仍保留提示反馈", () => {
  assert.equal(shouldRenderApprovalInbox(0, null), false);
  assert.equal(shouldRenderApprovalInbox(0, "已批准并开始执行。"), true);
  assert.equal(shouldRenderApprovalInbox(2, null), true);
});

test("已完成 v2 改造的页面不再包含破坏夜班深色主题的硬编码样式", () => {
  const refactoredComponents = [
    "activity.tsx",
    "agents-view.tsx",
    "approval-inbox.tsx",
    "collector-view.tsx",
    "data-view.tsx",
    "desk-ui.tsx",
    "doctor-panel.tsx",
    "life-daily-view.tsx",
    "logs-view.tsx",
    "memory-view.tsx",
    "observer-view.tsx",
    "observer-web-panel.tsx",
    "observer-desktop-panel.tsx",
    "observer-gui-panel.tsx",
    "observer-qqwin-panel.tsx",
    "web-explorer-config-card.tsx",
    "onboarding-view.tsx",
    "orders-view.tsx",
    "page-header.tsx",
    "settings-view.tsx",
    "software-view.tsx",
    "usage-view.tsx",
    "watch-view.tsx",
  ];
  const forbiddenPatterns: readonly { readonly name: string; readonly re: RegExp }[] = [
    { name: "#6b7280", re: /#6b7280/iu },
    { name: "#f7f9fe", re: /#f7f9fe/iu },
    { name: "#7a4a0c", re: /#7a4a0c/iu },
    { name: "#2f4dc4", re: /#2f4dc4/iu },
    { name: "#a52a2a", re: /#a52a2a/iu },
    { name: "bg-desk-ink text-white", re: /bg-desk-ink\b[^\n"]*text-white/u },
  ];

  const violations: string[] = [];
  for (const file of refactoredComponents) {
    const content = fs.readFileSync(path.join(componentsDir, file), "utf8");
    for (const rule of forbiddenPatterns) {
      if (rule.re.test(content)) {
        violations.push(`${file} 命中禁用硬编码样式 ${rule.name}`);
      }
    }
  }

  assert.deepEqual(violations, []);
});

test("app.tsx 遵守 Hooks 调用顺序且观测页签路由覆盖 multimodal", () => {
  const appPath = path.join(componentsDir, "..", "app.tsx");
  const content = fs.readFileSync(appPath, "utf8");
  const firstEarlyReturn = content.indexOf("if (!snapshot.ready) {");
  assert.ok(firstEarlyReturn > 0, "未找到首帧 early return");

  const lifeActionsIndex = content.indexOf("const lifeDailyActions = useMemo(");
  const observerActionsIndex = content.indexOf("const observerActions = useMemo(");
  assert.ok(lifeActionsIndex > 0 && lifeActionsIndex < firstEarlyReturn, "lifeDailyActions useMemo 必须在 early return 之前");
  assert.ok(observerActionsIndex > 0 && observerActionsIndex < firstEarlyReturn, "observerActions useMemo 必须在 early return 之前");

  const observerTabMatch = content.match(/const observerTab: ObserverTab =[\s\S]*?: "vitals";/u);
  assert.ok(observerTabMatch, "未找到 observerTab 计算分支");
  for (const expectedTab of [
    "individual",
    "experience",
    "growth",
    "relations",
    "environment",
    "multimodal",
    "web",
    "desktop",
    "gui",
    "qqwin",
  ]) {
    assert.ok(
      observerTabMatch[0].includes(`tab === "${expectedTab}"`),
      `observerTab 缺少页签分支：${expectedTab}`,
    );
  }
});

import { validateDesktopSettingsPatch } from "../web/src/lib/observer-helpers.ts";

test("validateDesktopSettingsPatch 校验 notifyCooldownMs 范围", () => {
  assert.equal(
    validateDesktopSettingsPatch({ notifyCooldownMs: 30_000 }).ok,
    true,
  );
  assert.equal(
    validateDesktopSettingsPatch({ notifyCooldownMs: 86_400_000 }).ok,
    true,
  );
  assert.equal(
    validateDesktopSettingsPatch({ notifyCooldownMs: 10_000 }).ok,
    false,
  );
  assert.equal(
    validateDesktopSettingsPatch({ notifyCooldownMs: 90_000_000 }).ok,
    false,
  );
});
