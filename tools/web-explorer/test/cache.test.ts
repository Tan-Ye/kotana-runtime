import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { FileCache } from "../src/cache/file-cache.ts";
import { isWebExplorerError } from "../src/errors.ts";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("FileCache", () => {
  it("构造期应拒绝相对路径/空路径/非法 TTL 且不创建任何目录", () => {
    assert.throws(
      () => new FileCache({ cacheDir: "./relative-cache" }),
      (err: unknown) => isWebExplorerError(err) && err.code === "INVALID_CONFIG",
    );
    assert.throws(
      () => new FileCache({ cacheDir: "   " }),
      (err: unknown) => isWebExplorerError(err) && err.code === "INVALID_CONFIG",
    );
    assert.throws(
      () => new FileCache({ cacheDir: path.join(os.tmpdir(), "never-created"), ttlMs: 0 }),
      (err: unknown) => isWebExplorerError(err) && err.code === "INVALID_CONFIG",
    );
    assert.equal(existsSync("./relative-cache"), false);
  });

  it("支持含空格与中文的绝对路径、原子写入、TTL 过期清理与 delete/clear", async () => {
    const base = await makeTempDir("web-explorer-cache-");
    const cacheDir = path.join(base, "缓存 目录 with spaces");
    let clock = 10_000;
    const cache = new FileCache({ cacheDir, ttlMs: 1_000, now: () => clock });

    // 构造后未写入前不应创建目录。
    assert.equal(existsSync(cacheDir), false);
    assert.equal(await cache.get("k1"), null);

    await cache.set("k1", { title: "你好世界", count: 42 });
    await cache.set("k2", { title: "第二条" });

    const filesAfterWrite = await readdir(cacheDir);
    assert.equal(filesAfterWrite.length, 2);
    assert.ok(filesAfterWrite.every((f) => f.endsWith(".json")));
    assert.ok(filesAfterWrite.every((f) => !f.endsWith(".tmp")));

    assert.deepEqual(await cache.get("k1"), { title: "你好世界", count: 42 });

    // 推进虚拟时钟超过 TTL 后应视为未命中并自动清理过期文件。
    clock = 11_001;
    assert.equal(await cache.get("k1"), null);
    const filesAfterExpiry = await readdir(cacheDir);
    assert.equal(filesAfterExpiry.length, 1);

    await cache.delete("k2");
    assert.deepEqual(await readdir(cacheDir), []);

    await cache.set("k3", "v3");
    await cache.clear();
    assert.deepEqual(await readdir(cacheDir), []);
  });

  it("损坏的缓存文件应自动清理并返回 null", async () => {
    const cacheDir = await makeTempDir("web-explorer-corrupt-");
    const cache = new FileCache({ cacheDir, ttlMs: 60_000 });
    await cache.set("broken", { ok: true });

    const files = await readdir(cacheDir);
    const firstFile = files[0];
    assert.ok(firstFile);
    await writeFile(path.join(cacheDir, firstFile), "{not valid json", "utf8");

    assert.equal(await cache.get("broken"), null);
    assert.deepEqual(await readdir(cacheDir), []);
  });
});
