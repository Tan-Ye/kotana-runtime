import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stageDesktopObserverTool } from "../scripts/desktop-observer-pack.mjs";
import {
  createAndWritePortableManifest,
  readAndValidatePortableManifest,
} from "../scripts/portable-manifest.mjs";

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), "kotana-desktop-pack-test-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("stageDesktopObserverTool 正确暂存源码与原生 exe 并通过 portable-manifest 校验", () => {
  withTemp((root) => {
    const toolDir = join(root, "tool");
    const outDir = join(root, "out");
    const helperExe = join(root, "bin", "desktop-observer-helper.exe");
    mkdirSync(join(toolDir, "src", "backend"), { recursive: true });
    mkdirSync(join(root, "bin"), { recursive: true });
    mkdirSync(join(outDir, "app"), { recursive: true });
    writeFileSync(
      join(outDir, "app", "package.json"),
      JSON.stringify({ name: "kotana-runtime", version: "0.1.0" }),
    );
    writeFileSync(join(toolDir, "package.json"), JSON.stringify({ name: "desktop-observer" }));
    writeFileSync(join(toolDir, "src", "index.ts"), "export const x = 1;\n");
    writeFileSync(join(toolDir, "src", "backend", "types.ts"), "export {};\n");
    writeFileSync(helperExe, "fake-pe-binary");

    const staged = stageDesktopObserverTool({ toolDir, helperExe, outDir });
    assert.equal(staged.fileCount, 4);
    assert.equal(staged.helperBytes, "fake-pe-binary".length);
    assert.ok(existsSync(join(outDir, "tools", "desktop-observer", "package.json")));
    assert.ok(existsSync(join(outDir, "tools", "desktop-observer", "src", "index.ts")));
    assert.equal(
      readFileSync(
        join(outDir, "tools", "desktop-observer", "desktop-observer-helper.exe"),
        "utf8",
      ),
      "fake-pe-binary",
    );

    createAndWritePortableManifest(outDir, { version: "0.1.0" });
    const validated = readAndValidatePortableManifest(outDir, { version: "0.1.0" });
    const files = validated.manifest?.files ?? validated.files;
    assert.ok(
      files.some(
        (entry) => entry.path === "tools/desktop-observer/desktop-observer-helper.exe",
      ),
    );
  });
});

test("stageDesktopObserverTool 缺少原生辅助程序或入口时明确报错", () => {
  withTemp((root) => {
    const toolDir = join(root, "tool");
    const outDir = join(root, "out");
    mkdirSync(join(toolDir, "src"), { recursive: true });
    writeFileSync(join(toolDir, "package.json"), "{}");
    writeFileSync(join(toolDir, "src", "index.ts"), "export {};\n");

    assert.throws(
      () =>
        stageDesktopObserverTool({
          toolDir,
          helperExe: join(root, "missing.exe"),
          outDir,
        }),
      /缺少原生辅助程序/,
    );

    assert.throws(
      () =>
        stageDesktopObserverTool({
          toolDir: join(root, "missing-tool"),
          helperExe: join(root, "missing.exe"),
          outDir,
        }),
      /缺少 package.json/,
    );
  });
});
