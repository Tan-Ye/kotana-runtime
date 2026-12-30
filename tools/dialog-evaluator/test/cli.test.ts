import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

const execFileAsync = promisify(execFile);
const mainEntry = fileURLToPath(new URL("../src/main.ts", import.meta.url));

test("CLI validate / run / compare 全链路返回 schemaVersion: 1 并写入显式目录", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kotana-dialog-eval-"));
  try {
    const scenariosPath = join(dir, "scenarios.json");
    const outBefore = join(dir, "before.json");
    const outAfter = join(dir, "after.json");

    await writeFile(
      scenariosPath,
      JSON.stringify([
        {
          id: "s1",
          title: "过敏提示",
          category: "记忆",
          systemPrompt: "用户对花生过敏",
          input: "吃什么",
          promptExpect: ["花生"],
          precomputedAnswer: "避开花生",
          answerExpectAny: ["花生"],
        },
      ]),
      "utf8",
    );

    const validated = JSON.parse(
      (await execFileAsync(process.execPath, [mainEntry, "validate", "--scenarios", scenariosPath, "--json"])).stdout,
    );
    assert.equal(validated.schemaVersion, 1);
    assert.equal(validated.scenarioCount, 1);

    const runBefore = JSON.parse(
      (
        await execFileAsync(process.execPath, [
          mainEntry,
          "run",
          "--scenarios",
          scenariosPath,
          "--label",
          "before",
          "--out",
          outBefore,
          "--json",
        ])
      ).stdout,
    );
    assert.equal(runBefore.schemaVersion, 1);
    assert.equal(runBefore.summary.answerPassed, 1);
    const savedBefore = JSON.parse(await readFile(outBefore, "utf8"));
    assert.equal(savedBefore.label, "before");

    await writeFile(
      outAfter,
      JSON.stringify({
        ...savedBefore,
        label: "after",
        results: [{ ...savedBefore.results[0], answer: "随便吃", answerPassed: false }],
      }),
      "utf8",
    );

    const diff = JSON.parse(
      (
        await execFileAsync(process.execPath, [
          mainEntry,
          "compare",
          "--before",
          outBefore,
          "--after",
          outAfter,
          "--json",
        ])
      ).stdout,
    );
    assert.equal(diff.schemaVersion, 1);
    assert.equal(diff.rows[0].change, "变差");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI 拒绝相对路径与未知子命令（退出码 2）", async () => {
  await assert.rejects(
    execFileAsync(process.execPath, [mainEntry, "validate", "--scenarios", "./rel.json"]),
    (err: { code?: number; stderr?: string }) =>
      err.code === 2 && String(err.stderr).includes("PATH_NOT_ABSOLUTE"),
  );
  await assert.rejects(
    execFileAsync(process.execPath, [mainEntry, "unknown-cmd"]),
    (err: { code?: number; stderr?: string }) =>
      err.code === 2 && String(err.stderr).includes("INVALID_ARGUMENT"),
  );
});
