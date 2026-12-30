import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { TaskAnalyzer } from "../src/index.js";

const execFileAsync = promisify(execFile);
const mainEntry = fileURLToPath(new URL("../src/main.js", import.meta.url));

test("英文关键词按词边界匹配，避免 javascript 误判 java、build 误判 ui，空白填充不抬高复杂度", () => {
  const analyzer = new TaskAnalyzer();
  const jsTask = analyzer.analyze("build javascript script");
  assert.ok(!jsTask.keywords.includes("java"));
  assert.ok(!jsTask.keywords.includes("ui"));
  assert.ok(!jsTask.skills.includes("UI"));

  const padded = analyzer.analyze(`${" ".repeat(220)}查一下天气${" ".repeat(220)}`);
  assert.equal(padded.complexity, "low");

  assert.throws(
    () => analyzer.analyze("   "),
    (err) => err?.code === "EMPTY_TASK_TEXT",
  );
});

test("CLI 支持 --text=value、--help，并拒绝 --text --json 误解析与未知参数", async () => {
  const { stdout } = await execFileAsync(process.execPath, [
    mainEntry,
    "analyze",
    "--json",
    "--text=修复登录页表单校验",
  ]);
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.taskType.id, "coding");

  await assert.rejects(
    execFileAsync(process.execPath, [mainEntry, "analyze", "--text", "--json"]),
    (err) => err.code === 2,
  );
  await assert.rejects(
    execFileAsync(process.execPath, [mainEntry, "analyze", "--unknown"]),
    (err) => err.code === 2,
  );
});
