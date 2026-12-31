import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkReleasePreflight,
  RELEASE_VERSION_FILES,
} from "../scripts/release-preflight.mjs";

const currentRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

async function withFixtureRepo(callback) {
  const root = await mkdtemp(join(tmpdir(), "kotana-release-preflight-"));
  try {
    await writeValidFixture(root);
    await callback(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function writeText(root, relPath, content) {
  const fullPath = join(root, relPath);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content, "utf8");
}

async function writeValidFixture(root, version = "0.1.0") {
  await writeText(root, "package.json", JSON.stringify({ name: "kotana-workspace", version }, null, 2));
  await writeText(
    root,
    "app/package.json",
    JSON.stringify({ name: "kotana-runtime", version, license: "MIT" }, null, 2),
  );
  await writeText(root, "launcher/package.json", JSON.stringify({ name: "kotana-launcher", version }, null, 2));
  await writeText(
    root,
    "surfaces/web-console/package.json",
    JSON.stringify({ name: "web-console", version }, null, 2),
  );
  await writeText(
    root,
    "surfaces/web-console/src-tauri/tauri.conf.json",
    JSON.stringify({ productName: "Kotana Console", version }, null, 2),
  );
  await writeText(
    root,
    "launcher/Cargo.toml",
    `[package]\nname = "kotana-launcher"\nversion = "${version}"\nlicense = "MIT"\n`,
  );
  await writeText(
    root,
    "surfaces/web-console/src-tauri/Cargo.toml",
    `[package]\nname = "kotana-web-console"\nversion = "${version}"\nlicense = "MIT"\n`,
  );
  await writeText(
    root,
    "surfaces/kotana-pet/Cargo.toml",
    `[package]\nname = "kotana-pet"\nversion = "${version}"\nlicense = "MIT"\n`,
  );
  await writeText(root, "LICENSE", "MIT License\n");
  await writeText(root, "NOTICE.md", "Third-party notices\n");
  await writeText(root, "surfaces/web-console/web/public/personas/CREDITS.md", "Persona credits\n");
  await writeText(root, "tools/host-actions/src/main.ts", "// entry\n");
  await writeText(root, "tools/agent-scanner/src/main.ts", "// entry\n");
  await writeText(root, "tools/software-scanner/src/main.ts", "// entry\n");
  await writeText(root, "tools/butler/src/lib.js", "// lib\n");
  await writeText(root, "tools/task-analyzer/package.json", '{"name":"task-analyzer"}\n');
  await writeText(root, "tools/web-explorer/src/index.ts", "// entry\n");
  await writeText(root, "tools/desktop-observer/src/index.ts", "// entry\n");
  await writeText(root, "tools/desktop-operator/src/index.ts", "// entry\n");
  await writeText(root, "surfaces/qq-channel/package.json", '{"name":"qq-channel"}\n');
}

test("完整一致的最小仓库夹具通过硬校验，并准确报告产物 missing / ready", async () => {
  await withFixtureRepo(async (root) => {
    assert.equal(RELEASE_VERSION_FILES.length, 8);
    const before = checkReleasePreflight(root);
    assert.equal(before.ok, true);
    assert.equal(before.expectedVersion, "0.1.0");
    assert.equal(before.errors.length, 0);
    assert.ok(before.artifacts.every((item) => item.status === "missing"));

    await writeText(root, "app/dist/cli/entry.js", "// built\n");
    await writeText(root, "launcher/target/release/kotana-launcher.exe", "exe");
    await mkdir(join(root, "surfaces/kotana-pet/skins/default"), { recursive: true });

    const after = checkReleasePreflight(root);
    assert.equal(after.ok, true);
    const byName = Object.fromEntries(after.artifacts.map((item) => [item.name, item]));
    assert.equal(byName["app-dist"].status, "ready");
    assert.equal(byName["launcher-exe"].status, "ready");
    assert.equal(byName["kotana-pet-skins"].status, "ready");
    assert.equal(byName["web-console-exe"].status, "missing");
    assert.equal(byName["desktop-observer-helper-exe"].status, "missing");
    assert.equal(byName["desktop-operator-helper-exe"].status, "missing");

    await writeText(
      root,
      "tools/desktop-observer/native/target/release/desktop-observer-helper.exe",
      "exe",
    );
    await writeText(
      root,
      "tools/desktop-operator/native/target/release/desktop-operator-helper.exe",
      "exe",
    );
    const afterHelper = checkReleasePreflight(root);
    const helperEntry = afterHelper.artifacts.find(
      (item) => item.name === "desktop-observer-helper-exe",
    );
    assert.equal(helperEntry?.status, "ready");
    const operatorHelperEntry = afterHelper.artifacts.find(
      (item) => item.name === "desktop-operator-helper-exe",
    );
    assert.equal(operatorHelperEntry?.status, "ready");
  });
});

test("tauri.conf.json 或 kotana-pet/Cargo.toml 版本不一致时校验失败并指明文件", async () => {
  await withFixtureRepo(async (root) => {
    await writeText(
      root,
      "surfaces/web-console/src-tauri/tauri.conf.json",
      JSON.stringify({ productName: "Kotana Console", version: "0.2.0" }, null, 2),
    );
    const report1 = checkReleasePreflight(root);
    assert.equal(report1.ok, false);
    assert.ok(
      report1.errors.some((msg) => msg.includes("surfaces/web-console/src-tauri/tauri.conf.json")),
    );

    await writeText(
      root,
      "surfaces/web-console/src-tauri/tauri.conf.json",
      JSON.stringify({ productName: "Kotana Console", version: "0.1.0" }, null, 2),
    );
    await writeText(
      root,
      "surfaces/kotana-pet/Cargo.toml",
      '[package]\nname = "kotana-pet"\nversion = "9.9.9"\nlicense = "MIT"\n',
    );
    const report2 = checkReleasePreflight(root);
    assert.equal(report2.ok, false);
    assert.ok(
      report2.errors.some((msg) => msg.includes("surfaces/kotana-pet/Cargo.toml")),
    );
  });
});

test("MIT 许可不一致或缺少 NOTICE.md / CREDITS.md 时校验失败", async () => {
  await withFixtureRepo(async (root) => {
    await writeText(
      root,
      "app/package.json",
      JSON.stringify({ name: "kotana-runtime", version: "0.1.0", license: "Apache-2.0" }, null, 2),
    );
    await rm(join(root, "NOTICE.md"));
    await rm(join(root, "surfaces/web-console/web/public/personas/CREDITS.md"));

    const report = checkReleasePreflight(root);
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((msg) => msg.includes("app/package.json") && msg.includes("MIT")));
    assert.ok(report.errors.some((msg) => msg.includes("NOTICE.md")));
    assert.ok(report.errors.some((msg) => msg.includes("CREDITS.md")));
  });
});

test("缺少核心工具入口时校验失败", async () => {
  await withFixtureRepo(async (root) => {
    await rm(join(root, "tools/butler/src/lib.js"));
    await rm(join(root, "tools/web-explorer/src/index.ts"));
    await rm(join(root, "tools/desktop-operator/src/index.ts"));
    const report = checkReleasePreflight(root);
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((msg) => msg.includes("tools/butler/src/lib.js")));
    assert.ok(report.errors.some((msg) => msg.includes("tools/web-explorer/src/index.ts")));
    assert.ok(report.errors.some((msg) => msg.includes("tools/desktop-operator/src/index.ts")));
  });
});

test("真实仓库根目录通过全部硬校验", () => {
  const report = checkReleasePreflight(currentRepoRoot);
  assert.equal(report.ok, true, `预检失败：${report.errors.join("; ")}`);
  assert.equal(report.expectedVersion, "0.1.0");
  assert.equal(report.versions.length, 8);
  assert.ok(report.versions.every((item) => item.ok));
  assert.ok(report.licenses.legalFiles.every((item) => item.ok));
  assert.ok(report.licenses.declarations.every((item) => item.ok));
  assert.ok(report.sourceEntries.every((item) => item.ok));
});
