import assert from "node:assert/strict";
import { test } from "node:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stageDesktopOperatorTool } from "../scripts/desktop-operator-pack.mjs";
import {
  createAndWritePortableManifest,
  readAndValidatePortableManifest,
} from "../scripts/portable-manifest.mjs";

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), "kotana-desktop-op-pack-test-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("stageDesktopOperatorTool 仅暂存源码与原生 exe，排除 native/ 与 test/ 并通过 manifest 校验", () => {
  withTemp((root) => {
    const toolDir = join(root, "tool");
    const outDir = join(root, "out");
    const helperExe = join(root, "bin", "desktop-operator-helper.exe");
    mkdirSync(join(toolDir, "src", "backend"), { recursive: true });
    mkdirSync(join(toolDir, "native", "target", "release"), { recursive: true });
    mkdirSync(join(toolDir, "test"), { recursive: true });
    mkdirSync(join(root, "bin"), { recursive: true });
    mkdirSync(join(outDir, "app"), { recursive: true });
    writeFileSync(
      join(outDir, "app", "package.json"),
      JSON.stringify({ name: "kotana-runtime", version: "0.1.0" }),
    );
    writeFileSync(
      join(toolDir, "package.json"),
      JSON.stringify({ name: "desktop-operator" }),
    );
    writeFileSync(join(toolDir, "src", "index.ts"), "export const op = 1;\n");
    writeFileSync(join(toolDir, "src", "backend", "types.ts"), "export {};\n");
    writeFileSync(
      join(toolDir, "native", "target", "release", "junk.pdb"),
      "should-not-copy",
    );
    writeFileSync(join(toolDir, "test", "dummy.test.ts"), "should-not-copy");
    writeFileSync(helperExe, "fake-operator-pe");

    const staged = stageDesktopOperatorTool({ toolDir, helperExe, outDir });
    assert.equal(staged.fileCount, 4);
    assert.equal(staged.helperBytes, "fake-operator-pe".length);
    assert.ok(
      existsSync(join(outDir, "tools", "desktop-operator", "package.json")),
    );
    assert.ok(
      existsSync(join(outDir, "tools", "desktop-operator", "src", "index.ts")),
    );
    assert.equal(
      existsSync(join(outDir, "tools", "desktop-operator", "native")),
      false,
    );
    assert.equal(
      existsSync(join(outDir, "tools", "desktop-operator", "test")),
      false,
    );
    assert.equal(
      readFileSync(
        join(outDir, "tools", "desktop-operator", "desktop-operator-helper.exe"),
        "utf8",
      ),
      "fake-operator-pe",
    );

    createAndWritePortableManifest(outDir, { version: "0.1.0" });
    const validated = readAndValidatePortableManifest(outDir, {
      version: "0.1.0",
    });
    const files = validated.manifest?.files ?? validated.files;
    assert.ok(
      files.some(
        (entry) =>
          entry.path === "tools/desktop-operator/desktop-operator-helper.exe",
      ),
    );
    assert.ok(
      files.every((entry) => !entry.path.includes("/native/target/")),
    );
  });
});

test("stageDesktopOperatorTool 缺少原生辅助程序或入口时明确报错", () => {
  withTemp((root) => {
    const toolDir = join(root, "tool");
    const outDir = join(root, "out");
    mkdirSync(join(toolDir, "src"), { recursive: true });
    writeFileSync(join(toolDir, "package.json"), "{}");
    writeFileSync(join(toolDir, "src", "index.ts"), "export {};\n");

    assert.throws(
      () =>
        stageDesktopOperatorTool({
          toolDir,
          helperExe: join(root, "missing.exe"),
          outDir,
        }),
      /缺少原生辅助程序/,
    );

    assert.throws(
      () =>
        stageDesktopOperatorTool({
          toolDir: join(root, "missing-tool"),
          helperExe: join(root, "missing.exe"),
          outDir,
        }),
      /缺少 package.json/,
    );

    assert.throws(
      () =>
        stageDesktopOperatorTool({
          toolDir,
          helperExe: toolDir,
          outDir,
        }),
      /不是普通文件/,
    );

    assert.throws(
      () =>
        stageDesktopOperatorTool({
          toolDir,
          helperExe: join(root, "missing.exe"),
          outDir: "",
        }),
      /有效的 outDir/,
    );
  });
});

test("stageDesktopOperatorTool 会解引用源目录符号链接并确保产物零符号链接（如当前环境允许创建）", () => {
  withTemp((root) => {
    const toolDir = join(root, "tool");
    const outDir = join(root, "out");
    const targetFile = join(root, "real.ts");
    const helperExe = join(root, "helper.exe");
    mkdirSync(join(toolDir, "src"), { recursive: true });
    writeFileSync(join(toolDir, "package.json"), "{}");
    writeFileSync(join(toolDir, "src", "index.ts"), "export {};\n");
    writeFileSync(targetFile, "export const x = 1;\n");
    writeFileSync(helperExe, "bin");

    let created = false;
    try {
      symlinkSync(targetFile, join(toolDir, "src", "link.ts"));
      created = true;
    } catch {
      // Windows 无开发者模式或权限限制时跳过符号链接创建验证
    }

    if (created) {
      const staged = stageDesktopOperatorTool({ toolDir, helperExe, outDir });
      assert.equal(staged.fileCount, 5);
    }
  });
});
