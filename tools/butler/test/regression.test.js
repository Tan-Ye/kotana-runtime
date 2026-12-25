import assert from "node:assert/strict";
import test from "node:test";
import { parseDateArg, parseTimeArg } from "../src/util/time.js";
import { formatRange } from "../src/report/text.js";

test("parseDateArg 与 parseTimeArg 拒绝溢出日期与非法时间", () => {
  assert.throws(() => parseDateArg("2026-02-31"), /无效日期/u);
  assert.throws(() => parseDateArg("2026-13-01"), /无效日期/u);
  assert.throws(() => parseTimeArg("25:99:99"), /无效时间/u);
  assert.throws(() => parseTimeArg("2026-02-30 10:00"), /无效日期/u);
});

test("formatRange 在 showAll=true 时即使相邻段合并也不误报隐藏短段", () => {
  const base = new Date(2026, 11, 8, 10, 0, 0).getTime();
  const output = formatRange(
    {
      from: base,
      to: base + 120_000,
      spanMs: 120_000,
      activeMs: 120_000,
      idleMs: 0,
      unrecordedMs: 0,
      switches: 1,
      clickCount: 0,
      appList: [{ name: "VS Code", ms: 120_000 }],
      searches: [],
      domains: [],
      gaps: [],
      segments: [
        { from: base, to: base + 60_000, app: "Code.exe", title: "a.ts", url: null },
        { from: base + 60_000, to: base + 120_000, app: "Code.exe", title: "b.ts", url: null },
      ],
    },
    { showAll: true },
  );

  assert.doesNotMatch(output, /另有 .* 段短于 30 秒未显示/u);
});
