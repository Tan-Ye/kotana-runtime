import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createAndWritePortableManifest,
  PortableManifestError,
  readAndValidatePortableManifest,
  validatePortableManifest,
} from "../scripts/portable-manifest.mjs";

async function withRoot(callback) {
  const root = await mkdtemp(join(tmpdir(), "kotana-portable-manifest-"));
  try {
    await callback(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function assertCode(error, code) {
  assert.ok(error instanceof PortableManifestError);
  assert.equal(error.code, code);
}

async function makePackage(root) {
  await mkdir(join(root, "app", "dist"), { recursive: true });
  await mkdir(join(root, "data"), { recursive: true });
  await writeFile(join(root, "app", "package.json"), '{"version":"0.1.0"}\n');
  await writeFile(
    join(root, "app", "dist", "entry.js"),
    "console.log('kotana');\n",
  );
  await writeFile(join(root, "kotana-launcher.exe"), "launcher-binary");
  await writeFile(join(root, "data", "mutable.log"), "this must not be hashed");
}

test("生成并校验正常便携包清单，且排除 data/ 与清单自身", async () => {
  await withRoot(async (root) => {
    await makePackage(root);
    const { manifest, path } = createAndWritePortableManifest(root, {
      version: "0.1.0",
      createdAt: "2026-12-06T00:00:00.000Z",
    });

    assert.equal(path, join(root, "portable-manifest.json"));
    assert.deepEqual(
      manifest.files.map((file) => file.path),
      ["app/dist/entry.js", "app/package.json", "kotana-launcher.exe"],
    );
    assert.equal(
      readAndValidatePortableManifest(root, { version: "0.1.0" }).version,
      "0.1.0",
    );
  });
});

test("文件内容篡改和大小篡改都被拒绝", async () => {
  await withRoot(async (root) => {
    await makePackage(root);
    const { manifest } = createAndWritePortableManifest(root, {
      version: "0.1.0",
    });

    await writeFile(join(root, "kotana-launcher.exe"), "tampered");
    assert.throws(
      () => validatePortableManifest(root, manifest, { version: "0.1.0" }),
      (error) => {
        assertCode(error, "FILE_SIZE_MISMATCH");
        return true;
      },
    );

    await writeFile(join(root, "kotana-launcher.exe"), "launcher-binarx");
    assert.throws(
      () => validatePortableManifest(root, manifest, { version: "0.1.0" }),
      (error) => {
        assertCode(error, "FILE_HASH_MISMATCH");
        return true;
      },
    );
  });
});

test("缺失文件、损坏 JSON、未知 schema 和版本不一致都有稳定错误码", async () => {
  await withRoot(async (root) => {
    await makePackage(root);
    const { manifest, path } = createAndWritePortableManifest(root, {
      version: "0.1.0",
    });
    await rm(join(root, "kotana-launcher.exe"));
    assert.throws(
      () => validatePortableManifest(root, manifest, { version: "0.1.0" }),
      (error) => {
        assertCode(error, "FILE_MISSING");
        return true;
      },
    );

    await writeFile(path, "{not-json", "utf8");
    assert.throws(
      () => readAndValidatePortableManifest(root),
      (error) => {
        assertCode(error, "MANIFEST_INVALID_JSON");
        return true;
      },
    );

    const future = { ...manifest, schemaVersion: 2 };
    assert.throws(
      () => validatePortableManifest(root, future),
      (error) => {
        assertCode(error, "UNSUPPORTED_SCHEMA");
        return true;
      },
    );

    assert.throws(
      () => validatePortableManifest(root, manifest, { version: "0.2.0" }),
      (error) => {
        assertCode(error, "VERSION_MISMATCH");
        return true;
      },
    );
  });
});

test("拒绝绝对路径、路径逃逸、反斜杠和重复路径", async () => {
  await withRoot(async (root) => {
    await makePackage(root);
    const { manifest } = createAndWritePortableManifest(root, {
      version: "0.1.0",
    });
    const variants = [
      ["../outside.txt", "INVALID_PATH"],
      ["/absolute.txt", "INVALID_PATH"],
      ["app\\dist\\entry.js", "INVALID_PATH"],
      ["app/dist/entry.js", "DUPLICATE_FILE"],
    ];

    for (const [path, expectedCode] of variants) {
      const candidate = {
        ...manifest,
        files:
          expectedCode === "DUPLICATE_FILE"
            ? [...manifest.files, { ...manifest.files[0] }]
            : [{ ...manifest.files[0], path }],
      };
      assert.throws(
        () => validatePortableManifest(root, candidate),
        (error) => {
          assertCode(error, expectedCode);
          return true;
        },
      );
    }
  });
});

test("清单写入使用固定 schema 和原子替换后的可读 JSON", async () => {
  await withRoot(async (root) => {
    await makePackage(root);
    createAndWritePortableManifest(root, { version: "0.1.0" });
    const text = await readFile(join(root, "portable-manifest.json"), "utf8");
    const parsed = JSON.parse(text);
    assert.equal(parsed.schemaVersion, 1);
    assert.equal(parsed.product, "kotana");
    assert.equal(parsed.platform, "win32-x64");
    assert.match(text, /\n$/u);
  });
});

test("固定目录新增文件但未重新生成清单时被拒绝", async () => {
  await withRoot(async (root) => {
    await makePackage(root);
    const { manifest } = createAndWritePortableManifest(root, {
      version: "0.1.0",
    });
    await writeFile(join(root, "unexpected.dll"), "not-listed");
    assert.throws(
      () => validatePortableManifest(root, manifest, { version: "0.1.0" }),
      (error) => {
        assertCode(error, "UNLISTED_FILE");
        return true;
      },
    );
  });
});

test("清单缺失有稳定错误码", async () => {
  await withRoot(async (root) => {
    await makePackage(root);
    assert.throws(
      () => readAndValidatePortableManifest(root),
      (error) => {
        assertCode(error, "MANIFEST_NOT_FOUND");
        return true;
      },
    );
  });
});

test("豁免白名单内的运行时 debug.log 不进入清单且追加后校验仍通过", async () => {
  await withRoot(async (root) => {
    await makePackage(root);
    await mkdir(join(root, "web-console"), { recursive: true });
    await writeFile(join(root, "debug.log"), "old log\n", "utf8");
    await writeFile(join(root, "web-console", "debug.log"), "webview log\n", "utf8");

    const { manifest } = createAndWritePortableManifest(root, {
      version: "0.1.0",
    });
    assert.ok(!manifest.files.some((file) => file.path === "debug.log"));
    assert.ok(!manifest.files.some((file) => file.path === "web-console/debug.log"));

    // 运行期追加 debug.log 与新增 pet/debug.log 均不阻断校验。
    await writeFile(join(root, "debug.log"), "old log\nnew appended line\n", "utf8");
    await mkdir(join(root, "pet"), { recursive: true });
    await writeFile(join(root, "pet", "debug.log"), "pet log\n", "utf8");
    assert.equal(
      readAndValidatePortableManifest(root, { version: "0.1.0" }).version,
      "0.1.0",
    );

    // 清单显式列入 debug.log 应报 INVALID_PATH。
    const badManifest = {
      ...manifest,
      files: [
        ...manifest.files,
        { path: "debug.log", size: 8, sha256: "0".repeat(64) },
      ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    };
    assert.throws(
      () => validatePortableManifest(root, badManifest, { version: "0.1.0" }),
      (error) => {
        assertCode(error, "INVALID_PATH");
        return true;
      },
    );

    // 非白名单新增文件仍被严格拒绝。
    await writeFile(join(root, "unexpected.dll"), "not-listed", "utf8");
    assert.throws(
      () => readAndValidatePortableManifest(root, { version: "0.1.0" }),
      (error) => {
        assertCode(error, "UNLISTED_FILE");
        return true;
      },
    );
  });
});
