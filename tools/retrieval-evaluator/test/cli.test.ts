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

test("CLI validate / run / compare 返回 schemaVersion: 1 并支持 strategyRuns", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kotana-retrieval-eval-"));
  try {
    const datasetPath = join(dir, "dataset.json");
    const outBefore = join(dir, "before.json");
    const outAfter = join(dir, "after.json");

    await writeFile(
      datasetPath,
      JSON.stringify({
        name: "cli-demo",
        documents: [
          { id: "m1", text: "每周五要把这周的开发进展整理成周报发给团队" },
          { id: "m2", text: "服务器日志每天凌晨轮转" },
        ],
        queries: [{ id: "q1", query: "开发日志汇总", expectedIds: ["m1"] }],
        strategyRuns: {
          "semantic-sim": {
            q1: [
              { id: "m1", score: 0.92 },
              { id: "m2", score: 0.21 },
            ],
          },
        },
      }),
      "utf8",
    );

    const validated = JSON.parse(
      (await execFileAsync(process.execPath, [mainEntry, "validate", "--dataset", datasetPath, "--json"])).stdout,
    );
    assert.equal(validated.schemaVersion, 1);
    assert.deepEqual(validated.strategyRunNames, ["semantic-sim"]);

    const runBefore = JSON.parse(
      (
        await execFileAsync(process.execPath, [
          mainEntry,
          "run",
          "--dataset",
          datasetPath,
          "--k",
          "1,2",
          "--label",
          "before",
          "--out",
          outBefore,
          "--json",
        ])
      ).stdout,
    );
    assert.equal(runBefore.schemaVersion, 1);
    assert.equal(runBefore.strategies.length, 2);
    const saved = JSON.parse(await readFile(outBefore, "utf8"));
    assert.equal(saved.label, "before");

    await writeFile(outAfter, JSON.stringify({ ...saved, label: "after" }), "utf8");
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
    assert.equal(diff.rows.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI 拒绝相对路径与未知子命令（退出码 2）", async () => {
  await assert.rejects(
    execFileAsync(process.execPath, [mainEntry, "run", "--dataset", "./rel.json"]),
    (err: { code?: number; stderr?: string }) =>
      err.code === 2 && String(err.stderr).includes("PATH_NOT_ABSOLUTE"),
  );
  await assert.rejects(
    execFileAsync(process.execPath, [mainEntry, "nope"]),
    (err: { code?: number; stderr?: string }) =>
      err.code === 2 && String(err.stderr).includes("INVALID_ARGUMENT"),
  );
});
