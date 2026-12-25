import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { lstatSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createAndWritePortableManifest,
  readAndValidatePortableManifest,
} from "../scripts/portable-manifest.mjs";
import {
  PortableInstallError,
  installPortablePackage,
} from "../scripts/install-portable.mjs";

async function withRoot(callback) {
  const root = await mkdtemp(join(tmpdir(), "kotana-portable-install-"));
  try {
    await callback(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function makePackage(root, label = "source") {
  const source = join(root, label);
  await mkdir(join(source, "app", "dist"), { recursive: true });
  await mkdir(join(source, "data"), { recursive: true });
  await writeFile(join(source, "app", "package.json"), '{"version":"0.1.0"}\n');
  await writeFile(
    join(source, "app", "dist", "entry.js"),
    "console.log('kotana');\n",
  );
  await writeFile(join(source, "kotana-launcher.exe"), "launcher-binary");
  createAndWritePortableManifest(source, {
    version: "0.1.0",
    createdAt: "2026-12-07T00:00:00.000Z",
  });
  return source;
}

function assertInstallCode(error, code) {
  assert.ok(error instanceof PortableInstallError);
  assert.equal(error.code, code);
}

function stagingEntries(root, target) {
  const prefix = `${target}.kotana-installing-`;
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => join(root, entry.name).startsWith(prefix))
    .map((entry) => join(root, entry.name));
}

function createJunction(link, target) {
  assert.equal(process.platform, "win32");
  execFileSync("cmd.exe", ["/c", "mklink", "/J", link, target], {
    stdio: "pipe",
  });
}

function assertPathDoesNotExist(path) {
  assert.throws(
    () => lstatSync(path),
    (error) => error?.code === "ENOENT",
  );
}

test("安装有效便携包到新目录，并在落地前后校验 manifest", async () => {
  await withRoot(async (root) => {
    const source = await makePackage(root);
    const target = join(root, "installed");

    const result = installPortablePackage({ source, target });

    assert.equal(result.version, "0.1.0");
    assert.equal(result.dataMigrated, false);
    assert.equal(
      await readFile(join(target, "app", "dist", "entry.js"), "utf8"),
      "console.log('kotana');\n",
    );
    assert.equal(
      await readFile(join(target, "portable-manifest.json"), "utf8"),
      await readFile(join(source, "portable-manifest.json"), "utf8"),
    );
    assert.equal(
      readAndValidatePortableManifest(target, { version: "0.1.0" }).version,
      "0.1.0",
    );
    assert.equal(stagingEntries(root, target).length, 0);
  });
});

test("可选迁移旧安装 data，源目录和旧数据保持不变", async () => {
  await withRoot(async (root) => {
    const source = await makePackage(root);
    const oldInstall = await makePackage(root, "old-install");
    await writeFile(
      join(oldInstall, "data", "settings.json"),
      '{"keep":true}\n',
    );
    await mkdir(join(oldInstall, "data", "nested"), { recursive: true });
    await writeFile(
      join(oldInstall, "data", "nested", "memory.json"),
      "memory\n",
    );
    const target = join(root, "installed");

    const result = installPortablePackage({
      source,
      target,
      dataFrom: oldInstall,
    });

    assert.equal(result.dataMigrated, true);
    assert.equal(
      await readFile(join(target, "data", "settings.json"), "utf8"),
      '{"keep":true}\n',
    );
    assert.equal(
      await readFile(join(target, "data", "nested", "memory.json"), "utf8"),
      "memory\n",
    );
    assert.equal(
      await readFile(join(oldInstall, "data", "settings.json"), "utf8"),
      '{"keep":true}\n',
    );
    assert.equal(
      readAndValidatePortableManifest(target, { version: "0.1.0" }).version,
      "0.1.0",
    );
  });
});

test("已有目标目录、路径重叠和无效 source 都被拒绝，且不覆盖目标", async () => {
  await withRoot(async (root) => {
    const source = await makePackage(root);
    const existingTarget = join(root, "existing");
    await mkdir(existingTarget, { recursive: true });
    await writeFile(join(existingTarget, "keep.txt"), "keep\n");

    assert.throws(
      () => installPortablePackage({ source, target: existingTarget }),
      (error) => {
        assertInstallCode(error, "TARGET_EXISTS");
        return true;
      },
    );
    assert.equal(
      await readFile(join(existingTarget, "keep.txt"), "utf8"),
      "keep\n",
    );

    const existingFile = join(root, "existing-file");
    await writeFile(existingFile, "do not replace\n");
    assert.throws(
      () => installPortablePackage({ source, target: existingFile }),
      (error) => {
        assertInstallCode(error, "TARGET_EXISTS");
        return true;
      },
    );
    assert.equal(await readFile(existingFile, "utf8"), "do not replace\n");

    assert.throws(
      () => installPortablePackage({ source, target: join(source, "nested") }),
      (error) => {
        assertInstallCode(error, "PATH_OVERLAP");
        return true;
      },
    );

    const oldInstall = await makePackage(root, "old-install");
    assert.throws(
      () =>
        installPortablePackage({
          source,
          target: join(root, "installed"),
          dataFrom: join(source, "data"),
        }),
      (error) => {
        assertInstallCode(error, "PATH_OVERLAP");
        return true;
      },
    );
    assert.throws(
      () =>
        installPortablePackage({
          source,
          target: join(root, "installed-2"),
          dataFrom: join(root, "installed-2", "old"),
        }),
      (error) => {
        assertInstallCode(error, "PATH_OVERLAP");
        return true;
      },
    );
    assert.ok(oldInstall);

    const broken = join(root, "broken");
    await mkdir(broken, { recursive: true });
    assert.throws(
      () =>
        installPortablePackage({
          source: broken,
          target: join(root, "broken-install"),
        }),
      (error) => {
        assertInstallCode(error, "SOURCE_MANIFEST_INVALID");
        return true;
      },
    );
  });
});

test("staging 创建失败不会删除已有 staging 目录或目标", async () => {
  await withRoot(async (root) => {
    const source = await makePackage(root);
    const target = join(root, "installed");
    const existingStaging = join(root, "staging-already-exists");
    await mkdir(existingStaging, { recursive: true });
    await writeFile(join(existingStaging, "keep.txt"), "keep\n");

    assert.throws(
      () =>
        installPortablePackage(
          { source, target },
          { createStagingPath: () => existingStaging },
        ),
      (error) => {
        assertInstallCode(error, "STAGING_CREATE_FAILED");
        return true;
      },
    );
    assert.equal(
      await readFile(join(existingStaging, "keep.txt"), "utf8"),
      "keep\n",
    );
    assertPathDoesNotExist(target);
  });
});

test("复制、迁移、二次校验和 rename 失败都会清理本次 staging", async () => {
  await withRoot(async (root) => {
    const source = await makePackage(root);
    const oldInstall = await makePackage(root, "old-install");
    await writeFile(join(oldInstall, "data", "settings.json"), "old\n");
    const cases = [
      [
        "copy",
        {
          beforeCopy: () => {
            throw new Error("copy boom");
          },
        },
        "COPY_FAILED",
      ],
      [
        "migration",
        {
          beforeDataMigration: () => {
            throw new Error("migration boom");
          },
        },
        "DATA_SOURCE_ACCESS_FAILED",
      ],
      [
        "verify",
        {
          createStagingPath: (target) => {
            const staging = `${target}.fixed-staging`;
            return staging;
          },
          beforeStagingVerify: () => {
            // 由下面的闭包在每个 case 中替换为当前 staging 路径。
          },
        },
        "STAGING_VERIFY_FAILED",
      ],
      [
        "rename",
        {
          rename: () => {
            throw new Error("rename boom");
          },
        },
        "TARGET_COMMIT_FAILED",
      ],
    ];

    for (const [label, hooks, expectedCode] of cases) {
      const target = join(root, `installed-${label}`);
      let staging;
      if (label === "verify") {
        hooks.createStagingPath = (candidate) => {
          staging = `${candidate}.fixed-staging`;
          return staging;
        };
        hooks.beforeStagingVerify = () => {
          writeFileSync(join(staging, "app", "dist", "entry.js"), "tampered\n");
        };
      }
      const input =
        label === "migration"
          ? { source, target, dataFrom: oldInstall }
          : { source, target };

      assert.throws(
        () => installPortablePackage(input, hooks),
        (error) => {
          assertInstallCode(error, expectedCode);
          return true;
        },
      );
      assert.equal(stagingEntries(root, target).length, 0);
      if (staging) assertPathDoesNotExist(staging);
      assertPathDoesNotExist(target);
    }

    assert.equal(
      await readFile(join(source, "app", "dist", "entry.js"), "utf8"),
      "console.log('kotana');\n",
    );
    assert.equal(
      await readFile(join(oldInstall, "data", "settings.json"), "utf8"),
      "old\n",
    );
  });
});

test(
  "Windows junction 逃逸和循环都被拒绝，不会递归或修改旧数据",
  { skip: process.platform !== "win32" },
  async () => {
    await withRoot(async (root) => {
      const source = await makePackage(root);
      const oldInstall = await makePackage(root, "old-install");
      const outside = join(root, "outside");
      await mkdir(outside, { recursive: true });
      await writeFile(join(outside, "secret.txt"), "secret\n");

      const escapeLink = join(oldInstall, "data", "escape");
      createJunction(escapeLink, outside);
      const escapeTarget = join(root, "escape-install");
      assert.throws(
        () =>
          installPortablePackage({
            source,
            target: escapeTarget,
            dataFrom: oldInstall,
          }),
        (error) => {
          assertInstallCode(error, "DATA_SOURCE_LINK_NOT_ALLOWED");
          return true;
        },
      );
      assertPathDoesNotExist(escapeTarget);
      assert.equal(
        await readFile(join(outside, "secret.txt"), "utf8"),
        "secret\n",
      );
      assert.equal(lstatSync(escapeLink).isSymbolicLink(), true);

      await rm(escapeLink, { recursive: true, force: true });
      const cycleLink = join(oldInstall, "data", "cycle");
      createJunction(cycleLink, join(oldInstall, "data"));
      const cycleTarget = join(root, "cycle-install");
      assert.throws(
        () =>
          installPortablePackage({
            source,
            target: cycleTarget,
            dataFrom: oldInstall,
          }),
        (error) => {
          assertInstallCode(error, "DATA_SOURCE_LINK_NOT_ALLOWED");
          return true;
        },
      );
      assertPathDoesNotExist(cycleTarget);
      assert.equal(lstatSync(cycleLink).isSymbolicLink(), true);
    });
  },
);

test(
  "目标是 dangling junction 时也视为已存在，不会被覆盖",
  { skip: process.platform !== "win32" },
  async () => {
    await withRoot(async (root) => {
      const source = await makePackage(root);
      const missing = join(root, "missing-target");
      const target = join(root, "target-junction");
      createJunction(target, missing);

      assert.throws(
        () => installPortablePackage({ source, target }),
        (error) => {
          assertInstallCode(error, "TARGET_EXISTS");
          return true;
        },
      );
      assert.equal(lstatSync(target).isSymbolicLink(), true);
      assertPathDoesNotExist(join(root, "missing-target"));
    });
  },
);
