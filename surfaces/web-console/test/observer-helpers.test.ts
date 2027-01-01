import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BODY_CAPABILITY_LABELS,
  BODY_RECEIPT_STATUS_LABELS,
  DAY_PART_LABELS,
  DESKTOP_BINDING_HEALTH_LABELS,
  DESKTOP_OBSERVATION_STATUS_LABELS,
  DESKTOP_PRIVACY_LABELS,
  DESKTOP_READING_MODE_LABELS,
  GUI_ACTION_KIND_LABELS,
  GUI_GRANT_HEALTH_LABELS,
  GUI_RECEIPT_STATUS_LABELS,
  MAX_WEB_BOOKMARK_URLS,
  MAX_WEB_FEED_URLS,
  MEDIA_MODE_LABELS,
  PERSON_ROLE_LABELS,
  PROACTIVE_CONSENT_LABELS,
  RELATIONSHIP_METRIC_ORDER,
  USER_ACTIVITY_CATEGORY_LABELS,
  USER_PRESENCE_LABELS,
  WEB_ENV_OVERRIDE_LABELS,
  WEB_SEARCH_DEPTH_LABELS,
  WEB_SEARCH_PROVIDER_LABELS,
  WEB_WATERLINE_LABELS,
  buildPersonalityComparison,
  filterExperienceMemories,
  formatDndWindow,
  formatGuiRegionsText,
  formatLifeDuration,
  groupHomeFilesBySubdir,
  parseGuiPointInput,
  parseGuiRegionsInput,
  parseNormalizedCropInput,
  parseQqWinPeerTitles,
  parseStrictIntegerInput,
  resolveMemoryExperience,
  validateDesktopSettingsPatch,
  validateGuiSettingsPatch,
  validateWebExploreUrl,
  validateWebSearchEndpoint,
} from "../web/src/lib/observer-helpers.ts";
import type {
  HomeFileEntryView,
  Memory,
  PersonalityTraits,
} from "../web/src/lib/types.ts";

const makeTraits = (base: number): PersonalityTraits => ({
  openness: base,
  conscientiousness: base,
  extraversion: base,
  agreeableness: base,
  emotionalStability: base,
  curiosity: base,
  independence: base,
  creativity: base,
  empathy: base,
  patience: base,
  confidence: base,
  humor: base,
  caution: base,
  reflectiveness: base,
});

test("resolveMemoryExperience 对旧记忆标 unknown / unverified，不归入 self", () => {
  const legacy: Memory = {
    id: "m-legacy",
    type: "note",
    content: "旧记忆",
    status: "active",
    source: "cli",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
  const resolved = resolveMemoryExperience(legacy);
  assert.equal(resolved.isLegacy, true);
  assert.equal(resolved.subjectType, "unknown");
  assert.equal(resolved.verification, "unverified");
  assert.equal(resolved.privacy, "private");
});

test("filterExperienceMemories 支持主体、来源、隐私、核实与关键词联合筛选", () => {
  const memories: Memory[] = [
    {
      id: "m1",
      type: "event",
      content: "自己读完了第一章",
      status: "active",
      source: "system",
      metadata: {
        kotana: {
          schemaVersion: 1,
          subjectId: "self-1",
          subjectType: "self",
          source: "reading",
          confidence: 0.9,
          importance: 0.7,
          occurredAt: "2026-12-20T00:00:00.000Z",
          evidenceIds: ["act-1"],
          privacy: "public",
          verification: "confirmed",
        },
      },
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
    },
    {
      id: "m2",
      type: "instruction",
      content: "本机密钥位置备忘",
      status: "active",
      source: "cli",
      metadata: {
        kotana: {
          schemaVersion: 1,
          subjectId: "owner",
          subjectType: "owner",
          source: "conversation",
          confidence: 0.95,
          importance: 0.8,
          occurredAt: "2026-12-21T00:00:00.000Z",
          evidenceIds: ["msg-1"],
          privacy: "local_only",
          verification: "confirmed",
        },
      },
      createdAt: "2026-12-21T00:00:00.000Z",
      updatedAt: "2026-12-21T00:00:00.000Z",
    },
  ];

  assert.deepEqual(
    filterExperienceMemories(memories, { subjectType: "self" }).map((m) => m.id),
    ["m1"],
  );
  assert.deepEqual(
    filterExperienceMemories(memories, { privacy: "local_only" }).map((m) => m.id),
    ["m2"],
  );
  assert.deepEqual(
    filterExperienceMemories(memories, {
      source: "reading",
      verification: "confirmed",
      query: "第一章",
    }).map((m) => m.id),
    ["m1"],
  );
});

test("buildPersonalityComparison 计算 14 维差值并标记接近 ±0.25 边界项", () => {
  const baseline = makeTraits(0.5);
  const current: PersonalityTraits = {
    ...baseline,
    curiosity: 0.72,
    caution: 0.48,
  };
  const rows = buildPersonalityComparison(baseline, current);
  assert.equal(rows.length, 14);
  const curiosity = rows.find((r) => r.key === "curiosity");
  assert.equal(curiosity?.delta, 0.22);
  assert.equal(curiosity?.nearLimit, true);
  const caution = rows.find((r) => r.key === "caution");
  assert.equal(caution?.delta, -0.02);
  assert.equal(caution?.nearLimit, false);
});

test("formatLifeDuration 与 groupHomeFilesBySubdir 正确格式化与统计", () => {
  assert.equal(formatLifeDuration(0), "0 分钟");
  assert.equal(formatLifeDuration(30_000), "不足 1 分钟");
  assert.equal(formatLifeDuration(45 * 60_000), "45 分钟");
  assert.equal(formatLifeDuration((3 * 24 + 4) * 3_600_000), "3 天 4 小时");

  const files: HomeFileEntryView[] = [
    {
      relativePath: "Diary/a.md",
      subdir: "Diary",
      name: "a.md",
      size: 100,
      modifiedAt: "2026-12-29T00:00:00.000Z",
    },
    {
      relativePath: "Notes/b.md",
      subdir: "Notes",
      name: "b.md",
      size: 200,
      modifiedAt: "2026-12-29T00:00:00.000Z",
    },
    {
      relativePath: "Notes/c.md",
      subdir: "Notes",
      name: "c.md",
      size: 300,
      modifiedAt: "2026-12-29T00:00:00.000Z",
    },
  ];
  const stats = groupHomeFilesBySubdir(files);
  assert.equal(stats.total, 3);
  assert.equal(stats.counts.Diary, 1);
  assert.equal(stats.counts.Notes, 2);
  assert.equal(stats.counts.Books, 0);
});

test("Stage 5.3 关系标签与免打扰时段格式化", () => {
  assert.equal(RELATIONSHIP_METRIC_ORDER.length, 8);
  assert.equal(PROACTIVE_CONSENT_LABELS.granted, "已同意");
  assert.equal(PROACTIVE_CONSENT_LABELS.denied, "未开启");
  assert.equal(PROACTIVE_CONSENT_LABELS.revoked, "已撤回");
  assert.equal(PERSON_ROLE_LABELS.owner, "绑定人");
  assert.equal(PERSON_ROLE_LABELS.contact, "外部联系人");
  assert.equal(
    formatDndWindow({ enabled: false, startHour: 23, endHour: 8 }),
    "已关闭",
  );
  assert.equal(
    formatDndWindow({ enabled: true, startHour: 23, endHour: 8 }),
    "23:00–08:00",
  );
});

test("Stage 5.4 环境感知标签映射完整", () => {
  assert.equal(USER_PRESENCE_LABELS.focused, "专注中");
  assert.equal(USER_PRESENCE_LABELS.unknown, "未知");
  assert.equal(USER_ACTIVITY_CATEGORY_LABELS.media_audio, "音乐音频");
  assert.equal(USER_ACTIVITY_CATEGORY_LABELS.media_video, "视频观影");
  assert.equal(DAY_PART_LABELS.late_night, "深夜");
});

test("Stage 5.5 多模态与受控空间标签映射完整", () => {
  assert.equal(BODY_CAPABILITY_LABELS.workspace_read, "读取开放目录");
  assert.equal(BODY_CAPABILITY_LABELS.workspace_write, "新建目录笔记");
  assert.equal(BODY_CAPABILITY_LABELS.host_launch_app, "启动已登记软件");
  assert.equal(MEDIA_MODE_LABELS.vision_ocr, "图片文字提取");
  assert.equal(BODY_RECEIPT_STATUS_LABELS.completed, "已完成");
  assert.equal(BODY_RECEIPT_STATUS_LABELS.blocked, "已拦截");
  assert.equal(BODY_RECEIPT_STATUS_LABELS.failed, "失败");
});

test("模块 5 网络探索标签映射与 URL 校验", () => {
  assert.equal(MAX_WEB_FEED_URLS, 20);
  assert.equal(MAX_WEB_BOOKMARK_URLS, 30);
  assert.equal(WEB_WATERLINE_LABELS.normal, "充足");
  assert.equal(WEB_WATERLINE_LABELS.chat_only, "仅保留对话");
  assert.equal(WEB_SEARCH_PROVIDER_LABELS.searxng, "SearXNG（自托管）");
  assert.deepEqual(validateWebExploreUrl("https://example.com/feed.xml"), {
    ok: true,
    url: "https://example.com/feed.xml",
  });
  assert.equal(validateWebExploreUrl("").ok, false);
  assert.equal(validateWebExploreUrl("ftp://example.com/a").ok, false);
  assert.equal(validateWebExploreUrl("https://user:pass@example.com").ok, false);
  assert.equal(validateWebExploreUrl("not-a-url").ok, false);

  assert.equal(WEB_SEARCH_DEPTH_LABELS.advanced, "深度检索");
  assert.equal(WEB_ENV_OVERRIDE_LABELS.allowProxyFakeIp, "代理 Fake-IP 放行");
  assert.deepEqual(validateWebSearchEndpoint("", "none"), {
    ok: true,
    endpoint: null,
  });
  assert.equal(validateWebSearchEndpoint("", "searxng").ok, false);
  assert.deepEqual(
    validateWebSearchEndpoint("http://127.0.0.1:8080", "searxng"),
    { ok: true, endpoint: "http://127.0.0.1:8080" },
  );
  assert.deepEqual(validateWebSearchEndpoint("", "brave"), {
    ok: true,
    endpoint: null,
  });
  assert.equal(
    validateWebSearchEndpoint("https://user:pw@example.com", "tavily").ok,
    false,
  );
  assert.equal(
    validateWebSearchEndpoint("file:///etc/passwd", "searxng").ok,
    false,
  );
});

test("parseNormalizedCropInput 与 validateDesktopSettingsPatch 正确校验桌面感知参数", () => {
  assert.equal(DESKTOP_BINDING_HEALTH_LABELS.binding_mismatch, "身份失配（已禁用）");
  assert.equal(DESKTOP_OBSERVATION_STATUS_LABELS.vision_truncated, "思考截断（正文为空）");
  assert.equal(DESKTOP_READING_MODE_LABELS.chat_transcript, "聊天记录提取");
  assert.equal(DESKTOP_PRIVACY_LABELS.local_only, "仅本地保留（严禁外发）");

  assert.deepEqual(parseNormalizedCropInput("   "), {
    ok: true,
    crop: undefined,
  });
  assert.deepEqual(parseNormalizedCropInput("0.33, 0, 0.67, 1"), {
    ok: true,
    crop: { unit: "normalized", x: 0.33, y: 0, width: 0.67, height: 1 },
  });
  assert.equal(parseNormalizedCropInput("0.5,0,0.6,1").ok, false);
  assert.equal(parseNormalizedCropInput("0,0,0,1").ok, false);
  assert.equal(parseNormalizedCropInput("0.1,0.2,0.3").ok, false);

  assert.deepEqual(
    validateDesktopSettingsPatch({
      ocrLanguage: "zh-Hans-CN",
      ocrScaleFactor: 2,
      visionMaxTokens: 4096,
      pollIntervalMs: 10_000,
    }),
    { ok: true },
  );
  assert.equal(validateDesktopSettingsPatch({ ocrLanguage: "  " }).ok, false);
  assert.equal(validateDesktopSettingsPatch({ ocrScaleFactor: 5 }).ok, false);
  assert.equal(validateDesktopSettingsPatch({ visionMaxTokens: 1024 }).ok, false);
  assert.equal(validateDesktopSettingsPatch({ pollIntervalMs: 500 }).ok, false);
});

test("validateGuiSettingsPatch、parseGuiRegionsInput 与 parseGuiPointInput 校验受控操作参数", () => {
  assert.equal(GUI_ACTION_KIND_LABELS.submit_key, "提交按键（T3）");
  assert.equal(GUI_GRANT_HEALTH_LABELS.circuit_open, "连续失败（已熔断）");
  assert.equal(GUI_RECEIPT_STATUS_LABELS.blocked_t4, "高危操作拦截（T4）");

  assert.deepEqual(
    validateGuiSettingsPatch({
      maxActionsPerMinute: 12,
      maxConsecutiveFailures: 3,
      maxTextLength: 500,
      approvalTimeoutMs: 120_000,
    }),
    { ok: true },
  );
  assert.equal(validateGuiSettingsPatch({ maxActionsPerMinute: 0 }).ok, false);
  assert.equal(validateGuiSettingsPatch({ maxConsecutiveFailures: 11 }).ok, false);
  assert.equal(validateGuiSettingsPatch({ maxTextLength: 2001 }).ok, false);
  assert.equal(validateGuiSettingsPatch({ approvalTimeoutMs: 1000 }).ok, false);

  assert.deepEqual(
    parseGuiRegionsInput("0.33,0.75,0.65,0.22\n0,0,0.5,0.5", "normalized"),
    {
      ok: true,
      regions: [
        { unit: "normalized", x: 0.33, y: 0.75, width: 0.65, height: 0.22 },
        { unit: "normalized", x: 0, y: 0, width: 0.5, height: 0.5 },
      ],
    },
  );
  assert.equal(parseGuiRegionsInput("   ", "normalized").ok, false);
  assert.equal(parseGuiRegionsInput("0.6,0,0.5,1", "normalized").ok, false);
  assert.equal(parseGuiRegionsInput("10,10.5,100,100", "pixels").ok, false);

  assert.deepEqual(parseGuiPointInput("0.5, 0.8", "normalized"), {
    ok: true,
    point: { unit: "normalized", x: 0.5, y: 0.8 },
  });
  assert.equal(parseGuiPointInput("1.2,0.5", "normalized").ok, false);
  assert.equal(parseGuiPointInput("10,20", "pixels").ok, true);
  assert.equal(parseGuiPointInput("-1,20", "pixels").ok, false);

  // 严格整数解析：拒绝小数、尾随字符与空串
  assert.equal(parseStrictIntegerInput("12"), 12);
  assert.equal(parseStrictIntegerInput(" -120 "), -120);
  assert.equal(Number.isNaN(parseStrictIntegerInput("")), true);
  assert.equal(Number.isNaN(parseStrictIntegerInput("12.5")), true);
  assert.equal(Number.isNaN(parseStrictIntegerInput("100ms")), true);

  // 混合单位区域解析与格式化往返
  const mixed = [
    { unit: "normalized" as const, x: 0.33, y: 0.75, width: 0.65, height: 0.22 },
    { unit: "pixels" as const, x: 100, y: 200, width: 300, height: 150 },
  ];
  const formattedMixed = formatGuiRegionsText(mixed);
  assert.equal(
    formattedMixed,
    "norm:0.33,0.75,0.65,0.22\npx:100,200,300,150",
  );
  assert.deepEqual(parseGuiRegionsInput(formattedMixed, "normalized"), {
    ok: true,
    regions: mixed,
  });
});

test("parseQqWinPeerTitles 仅按换行切分并完整保留昵称内英文/中文逗号", () => {
  assert.deepEqual(
    parseQqWinPeerTitles("  夜,太朦胧  \r\n测试，昵称\n\n夜,太朦胧\n   "),
    ["夜,太朦胧", "测试，昵称"],
  );
  assert.deepEqual(parseQqWinPeerTitles("   \n  "), []);
});
