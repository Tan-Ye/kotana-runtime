import assert from "node:assert/strict";
import { cp, existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  createAndWritePortableManifest,
  readAndValidatePortableManifest,
} from "../scripts/portable-manifest.mjs";
import { stageWebExplorerTool } from "../scripts/web-explorer-pack.mjs";

const cpAsync = promisify(cp);
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

async function withTempRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "kotana-web-explorer-pack-"));
  try {
    await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** 递归把生产依赖闭包复制到 deployDir/node_modules（遇版本冲突则就近嵌套，模拟 pnpm hoisted）。 */
async function copyHoistedProdDeps(fromPackageDir, rootNodeModules) {
  const hoistedVersions = new Map();

  async function walk(pkgDir, ownerNodeModules) {
    const pkgJson = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
    const deps = Object.keys(pkgJson.dependencies ?? {});
    const req = createRequire(join(pkgDir, "package.json"));

    for (const depName of deps) {
      let depPkgPath;
      try {
        depPkgPath = req.resolve(`${depName}/package.json`);
      } catch {
        let cursor = pkgDir;
        while (true) {
          const candidate = join(cursor, "node_modules", depName, "package.json");
          if (existsSync(candidate)) {
            depPkgPath = candidate;
            break;
          }
          const parent = dirname(cursor);
          if (parent === cursor) {
            throw new Error(`找不到依赖包 ${depName}（来自 ${pkgDir}）`);
          }
          cursor = parent;
        }
      }

      const realDepDir = realpathSync(dirname(depPkgPath));
      const depVersion = JSON.parse(readFileSync(join(realDepDir, "package.json"), "utf8")).version;
      const existingVersion = hoistedVersions.get(depName);

      if (existingVersion === depVersion) {
        continue;
      }

      const dstDir =
        existingVersion === undefined
          ? join(rootNodeModules, depName)
          : join(ownerNodeModules, depName);

      if (existingVersion === undefined) {
        hoistedVersions.set(depName, depVersion);
      }

      await mkdir(dirname(dstDir), { recursive: true });
      await cpAsync(realDepDir, dstDir, { recursive: true, dereference: true });
      await walk(realDepDir, join(dstDir, "node_modules"));
    }
  }

  await walk(fromPackageDir, rootNodeModules);
}

test("stageWebExplorerTool 缺失关键文件时抛出可读错误", async () => {
  await withTempRoot(async (root) => {
    const deploy = join(root, "deploy");
    const out = join(root, "out");
    await mkdir(deploy, { recursive: true });

    assert.throws(
      () => stageWebExplorerTool({ deployDir: deploy, outDir: out }),
      /package\.json/,
    );

    await writeFile(
      join(deploy, "package.json"),
      '{"name":"web-explorer","type":"module"}\n',
    );
    assert.throws(
      () => stageWebExplorerTool({ deployDir: deploy, outDir: out }),
      /src\/index\.ts/,
    );

    await mkdir(join(deploy, "src"), { recursive: true });
    await writeFile(join(deploy, "src", "index.ts"), "export const ok = true;\n");
    assert.throws(
      () => stageWebExplorerTool({ deployDir: deploy, outDir: out }),
      /node_modules/,
    );
  });
});

test("stageWebExplorerTool 移除 .bin、通过便携包清单校验并支持从独立目录动态加载", async () => {
  await withTempRoot(async (root) => {
    const deploy = join(root, "deploy");
    const out = join(root, "portable");
    await mkdir(join(deploy, "src"), { recursive: true });
    await mkdir(join(deploy, "node_modules", ".bin"), { recursive: true });
    await mkdir(join(out, "app"), { recursive: true });
    await mkdir(join(out, "data"), { recursive: true });

    await writeFile(
      join(out, "app", "package.json"),
      JSON.stringify({ name: "kotana-runtime", version: "0.1.0" }, null, 2),
    );
    await writeFile(
      join(deploy, "node_modules", ".bin", "dummy.cmd"),
      "@echo off\n",
    );

    const srcToolDir = join(repoRoot, "tools", "web-explorer");
    await cpAsync(join(srcToolDir, "package.json"), join(deploy, "package.json"));
    await cpAsync(join(srcToolDir, "src"), join(deploy, "src"), { recursive: true });
    await copyHoistedProdDeps(srcToolDir, join(deploy, "node_modules"));

    const staged = stageWebExplorerTool({ deployDir: deploy, outDir: out });
    assert.equal(staged.targetDir, join(out, "tools", "web-explorer"));
    assert.ok(staged.fileCount > 0);
    assert.equal(existsSync(join(staged.targetDir, "node_modules", ".bin")), false);
    assert.equal(lstatSync(staged.targetDir).isSymbolicLink(), false);

    // 纳入便携包固定清单并回读校验通过。
    const manifestResult = createAndWritePortableManifest(out, { version: "0.1.0" });
    const validated = readAndValidatePortableManifest(out, { version: "0.1.0" });
    assert.ok(
      validated.files.some((file) => file.path === "tools/web-explorer/src/index.ts"),
    );
    assert.equal(existsSync(manifestResult.path), true);

    // 从独立临时目录经 Node 原生 TS 剥离动态导入并实例化。
    const loaded = await import(
      pathToFileURL(join(staged.targetDir, "src", "index.ts")).href
    );
    assert.equal(typeof loaded.WebExplorer, "function");
    const explorer = new loaded.WebExplorer({ cacheEnabled: false });
    assert.equal(typeof explorer.inspectUrl, "function");
    assert.equal(typeof explorer.readPage, "function");
    assert.equal(typeof explorer.search, "function");
  });
});

test("stageWebExplorerTool 在复制阶段直接跳过 .bin 目录内容", async () => {
  await withTempRoot(async (root) => {
    const deploy = join(root, "deploy");
    const out = join(root, "out");
    await mkdir(join(deploy, "src"), { recursive: true });
    await mkdir(join(deploy, "node_modules", ".bin", "nested"), { recursive: true });
    await mkdir(join(deploy, "node_modules", "sample-pkg"), { recursive: true });
    await writeFile(join(deploy, "package.json"), '{"name":"web-explorer","type":"module"}\n');
    await writeFile(join(deploy, "src", "index.ts"), "export const ok = true;\n");
    await writeFile(join(deploy, "node_modules", ".bin", "nested", "shim.cmd"), "@echo off\n");
    await writeFile(join(deploy, "node_modules", "sample-pkg", "index.js"), "export default 1;\n");

    const staged = stageWebExplorerTool({ deployDir: deploy, outDir: out });
    assert.equal(existsSync(join(staged.targetDir, "node_modules", ".bin")), false);
    assert.equal(
      existsSync(join(staged.targetDir, "node_modules", "sample-pkg", "index.js")),
      true,
    );
  });
});
