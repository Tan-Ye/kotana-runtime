import { afterEach, describe, expect, it } from "vitest";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import {
  BackupError,
  BackupService,
  computeArchiveChecksum,
  type BackupArchive,
} from "../../src/index.js";
import { FileArchiveStore } from "../../src/adapters/file-archive-store.js";
import { FileDataDirectory } from "../../src/adapters/file-data-directory.js";

const NOW = "2026-12-09T10:00:00.000Z";
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeDataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "data-backup-"));
  tempDirs.push(dir);
  return dir;
}

function makeService(dataDir: string): BackupService {
  return new BackupService({
    dataDir,
    archiveStore: new FileArchiveStore(),
    dataDirectory: new FileDataDirectory({ dataDir }),
    appVersion: "0.1.0-test",
    now: () => NOW,
  });
}

async function put(dataDir: string, relative: string, content: string): Promise<void> {
  const absolute = join(dataDir, relative);
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, content, "utf8");
}

async function get(dataDir: string, relative: string): Promise<string> {
  return readFile(join(dataDir, relative), "utf8");
}

async function readArchive(archivePath: string): Promise<BackupArchive> {
  return JSON.parse(await readFile(archivePath, "utf8")) as BackupArchive;
}

async function writeArchive(
  archivePath: string,
  archive: BackupArchive,
): Promise<void> {
  await writeFile(archivePath, `${JSON.stringify(archive, null, 2)}\n`, "utf8");
}

/** 递归列出数据目录里的相对路径，用于断言恢复失败没有写文件。 */
async function listTree(root: string): Promise<string[]> {
  const result: string[] = [];

  async function walk(dir: string): Promise<void> {
    const children = await readdir(dir, { withFileTypes: true });

    for (const child of children) {
      const absolute = join(dir, child.name);
      result.push(relative(root, absolute).split("\\").join("/"));
      if (child.isDirectory()) {
        await walk(absolute);
      }
    }
  }

  await walk(root);
  return result.sort();
}

describe("BackupService 备份", () => {
  it("把会话、记忆与设置导出成单个归档，并记录清单与校验和", async () => {
    const dataDir = await makeDataDir();
    await put(dataDir, "sessions/s1.json", '{"schemaVersion":1,"id":"s1"}\n');
    await put(dataDir, "memories/m1.json", '{"schemaVersion":1,"id":"m1"}\n');
    await put(dataDir, "config.json", '{"provider":"fake"}\n');
    const service = makeService(dataDir);

    const result = await service.createBackup();
    const archive = await readArchive(result.archivePath);

    expect(result.fileCount).toBe(3);
    expect(result.totalBytes).toBeGreaterThan(0);
    expect(archive.format).toBe("kotana-backup");
    expect(archive.schemaVersion).toBe(1);
    expect(archive.dataSchemaVersion).toBe(1);
    expect(archive.createdAt).toBe(NOW);
    expect(archive.files.map((file) => file.path)).toEqual([
      "config.json",
      "memories/m1.json",
      "sessions/s1.json",
    ]);
    expect(archive.checksum).toBe(computeArchiveChecksum(archive.files));
    expect(archive.skipped.length).toBeGreaterThan(0);
  });

  it("排除凭据路径与内容命中凭据的文件，并记录原因", async () => {
    const dataDir = await makeDataDir();
    await put(dataDir, "sessions/s1.json", '{"id":"s1"}\n');
    await put(dataDir, "agents/credentials.json", '{"appSecret":"hidden"}\n');
    await put(dataDir, "memories/leak.json", '{"apiKey":"sk-live-secret"}\n');
    const service = makeService(dataDir);

    const result = await service.createBackup();
    const archive = await readArchive(result.archivePath);

    expect(result.fileCount).toBe(1);
    expect(archive.files.map((file) => file.path)).toEqual(["sessions/s1.json"]);
    expect(archive.excluded.map((item) => item.path)).toEqual(
      expect.arrayContaining(["agents/credentials.json", "memories/leak.json"]),
    );
    expect(
      archive.excluded.every((item) => item.reason.length > 0),
    ).toBe(true);
    expect(JSON.stringify(archive)).not.toContain("hidden");
    expect(JSON.stringify(archive)).not.toContain("sk-live-secret");
  });
});

describe("BackupService 恢复", () => {
  it("往返恢复后文件内容一致", async () => {
    const dataDir = await makeDataDir();
    const sessions = '{"schemaVersion":1,"messages":[{"content":"你好"}]}\n';
    const memory = '{"schemaVersion":1,"content":"用户喜欢本地优先"}\n';
    await put(dataDir, "sessions/s1.json", sessions);
    await put(dataDir, "memories/m1.json", memory);
    const service = makeService(dataDir);

    const backup = await service.createBackup();
    await rm(join(dataDir, "sessions"), { recursive: true, force: true });
    await rm(join(dataDir, "memories"), { recursive: true, force: true });

    const restored = await service.restoreBackup({
      archivePath: backup.archivePath,
    });

    expect(restored.strategy).toBe("overwrite");
    expect(restored.restored).toEqual(["memories/m1.json", "sessions/s1.json"]);
    expect(await get(dataDir, "sessions/s1.json")).toBe(sessions);
    expect(await get(dataDir, "memories/m1.json")).toBe(memory);
  });

  it("缺少文件内容时拒绝恢复", async () => {
    const dataDir = await makeDataDir();
    await put(dataDir, "sessions/s1.json", '{"id":"s1"}\n');
    const service = makeService(dataDir);
    const backup = await service.createBackup();
    const archive = await readArchive(backup.archivePath);
    const entries = [...archive.entries];
    entries.pop();
    await writeArchive(backup.archivePath, { ...archive, entries });

    await expect(
      service.restoreBackup({ archivePath: backup.archivePath }),
    ).rejects.toMatchObject({ code: "missing-content" });
  });

  it("内容被篡改导致校验和失败时拒绝恢复，且不覆盖本地文件", async () => {
    const dataDir = await makeDataDir();
    await put(dataDir, "sessions/s1.json", '{"id":"s1"}\n');
    const service = makeService(dataDir);
    const backup = await service.createBackup();
    const archive = await readArchive(backup.archivePath);
    const entry = archive.entries[0];
    if (entry === undefined) throw new Error("缺少测试数据");
    const entries = archive.entries.map((item, index) =>
      index === 0
        ? {
            ...item,
            // 保持与原内容相同字节数（12 字节），确保真正走到 SHA-256 校验分支。
            content: Buffer.from('{"id":"s2"}\n').toString("base64"),
          }
        : item,
    );
    await writeArchive(backup.archivePath, { ...archive, entries });
    await put(dataDir, "sessions/s1.json", '{"id":"local"}\n');

    await expect(
      service.restoreBackup({ archivePath: backup.archivePath }),
    ).rejects.toBeInstanceOf(BackupError);
    await expect(
      service.restoreBackup({ archivePath: backup.archivePath }),
    ).rejects.toMatchObject({ code: "checksum-mismatch" });
    expect(await get(dataDir, "sessions/s1.json")).toBe('{"id":"local"}\n');
  });

  it("归档包含越界路径时拒绝恢复", async () => {
    const dataDir = await makeDataDir();
    await put(dataDir, "sessions/s1.json", '{"id":"s1"}\n');
    const service = makeService(dataDir);
    const backup = await service.createBackup();
    const archive = await readArchive(backup.archivePath);
    const files = archive.files.map((file) => ({
      ...file,
      path: "../escape.json",
    }));
    const entries = archive.entries.map((entry) => ({
      ...entry,
      path: "../escape.json",
    }));
    await writeArchive(backup.archivePath, {
      ...archive,
      files,
      entries,
      checksum: computeArchiveChecksum(files),
    });

    await expect(
      service.restoreBackup({ archivePath: backup.archivePath }),
    ).rejects.toMatchObject({ code: "invalid-path" });
  });

  it("版本不兼容时拒绝并在检查结果中说明原因", async () => {
    const dataDir = await makeDataDir();
    await put(dataDir, "sessions/s1.json", '{"id":"s1"}\n');
    const service = makeService(dataDir);
    const backup = await service.createBackup();
    const archive = await readArchive(backup.archivePath);
    await writeArchive(backup.archivePath, {
      ...archive,
      dataSchemaVersion: 99,
    });

    const inspection = await service.inspectBackup({
      archivePath: backup.archivePath,
    });

    expect(inspection.compatible).toBe(false);
    if (inspection.compatible) throw new Error("应当不兼容");
    expect(inspection.reason).toContain("数据版本");
    await expect(
      service.restoreBackup({ archivePath: backup.archivePath, strategy: "overwrite" }),
    ).rejects.toMatchObject({ code: "unsupported-version" });
  });

  it("恢复前自动备份现有数据", async () => {
    const dataDir = await makeDataDir();
    await put(dataDir, "memories/old.json", '{"content":"旧数据"}\n');
    const service = makeService(dataDir);
    const backup = await service.createBackup();
    await put(dataDir, "memories/new.json", '{"content":"恢复前的新数据"}\n');

    const restored = await service.restoreBackup({
      archivePath: backup.archivePath,
      strategy: "overwrite",
    });

    expect(restored.autoBackupPath).not.toBeNull();
    const auto = await readArchive(restored.autoBackupPath!);
    expect(auto.files.map((file) => file.path)).toContain("memories/new.json");
  });

  it("合并模式只追加 JSONL 新记录，保留其它本地文件", async () => {
    const dataDir = await makeDataDir();
    await put(
      dataDir,
      "steward/dispatch-events.jsonl",
      '{"id":"a"}\n{"id":"b"}\n',
    );
    await put(dataDir, "memories/m1.json", '{"content":"归档版本"}\n');
    const service = makeService(dataDir);
    const backup = await service.createBackup();

    await put(
      dataDir,
      "steward/dispatch-events.jsonl",
      '{"id":"a"}\n{"id":"local"}\n',
    );
    await put(dataDir, "memories/m1.json", '{"content":"本地版本"}\n');

    const restored = await service.restoreBackup({
      archivePath: backup.archivePath,
      strategy: "merge",
    });

    expect(restored.merged).toContain("steward/dispatch-events.jsonl");
    expect(restored.skipped.map((item) => item.path)).toContain(
      "memories/m1.json",
    );
    const jsonl = await get(dataDir, "steward/dispatch-events.jsonl");
    expect(jsonl.trim().split("\n")).toEqual([
      '{"id":"a"}',
      '{"id":"local"}',
      '{"id":"b"}',
    ]);
    expect(await get(dataDir, "memories/m1.json")).toBe('{"content":"本地版本"}\n');
  });

  it("冲突且未选择策略时拒绝，覆盖模式按归档写入", async () => {
    const dataDir = await makeDataDir();
    await put(dataDir, "sessions/s1.json", '{"id":"archive"}\n');
    const service = makeService(dataDir);
    const backup = await service.createBackup();
    await put(dataDir, "sessions/s1.json", '{"id":"local"}\n');

    const inspection = await service.inspectBackup({
      archivePath: backup.archivePath,
    });
    expect(inspection.compatible).toBe(true);
    if (!inspection.compatible) throw new Error("应当可恢复");
    expect(inspection.conflicts.map((item) => item.path)).toContain(
      "sessions/s1.json",
    );

    await expect(
      service.restoreBackup({ archivePath: backup.archivePath }),
    ).rejects.toMatchObject({ code: "conflict" });

    const overwritten = await service.restoreBackup({
      archivePath: backup.archivePath,
      strategy: "overwrite",
    });
    expect(overwritten.restored).toContain("sessions/s1.json");
    expect(await get(dataDir, "sessions/s1.json")).toBe('{"id":"archive"}\n');
  });
});

describe("BackupService 加密归档", () => {
  const PASSPHRASE = "correct horse battery staple";

  async function makeEncryptedBackup(): Promise<{
    dataDir: string;
    archiveDir: string;
    archivePath: string;
    service: BackupService;
  }> {
    const dataDir = await makeDataDir();
    const archiveDir = await makeDataDir();
    await put(dataDir, "sessions/s1.json", '{"id":"s1"}\n');
    await put(dataDir, "memories/m1.json", '{"content":"本地优先"}\n');
    const service = makeService(dataDir);
    const backup = await service.createBackup({
      outputPath: join(archiveDir, "encrypted.json"),
      passphrase: PASSPHRASE,
    });
    return {
      dataDir,
      archiveDir,
      archivePath: backup.archivePath,
      service,
    };
  }

  it("正确口令往返恢复，归档头标明算法与参数且不含口令", async () => {
    const { dataDir, archivePath, service } = await makeEncryptedBackup();
    const raw = await readFile(archivePath, "utf8");
    const stored = JSON.parse(raw) as Record<string, any>;

    expect(stored["encrypted"]).toBe(true);
    expect(stored["schemaVersion"]).toBe(2);
    expect(stored["encryption"]).toMatchObject({
      algorithm: "aes-256-gcm",
      kdf: "scrypt",
      kdfParams: {
        N: expect.any(Number),
        r: expect.any(Number),
        p: expect.any(Number),
        keyLength: 32,
      },
      salt: expect.any(String),
      iv: expect.any(String),
      authTag: expect.any(String),
    });
    expect(stored["encryption"].salt).not.toBe("");
    expect(stored["ciphertext"]).toEqual(expect.any(String));
    expect(raw).not.toContain(PASSPHRASE);
    expect(raw).not.toContain("本地优先");

    const inspection = await service.inspectBackup({
      archivePath,
      passphrase: PASSPHRASE,
    });

    expect(inspection.compatible).toBe(true);
    if (!inspection.compatible) throw new Error("应当可恢复");
    expect(inspection.encrypted).toBe(true);
    expect(inspection.manifest.encrypted).toBe(true);

    await rm(join(dataDir, "sessions"), { recursive: true, force: true });
    await rm(join(dataDir, "memories"), { recursive: true, force: true });

    const restored = await service.restoreBackup({
      archivePath,
      passphrase: PASSPHRASE,
    });

    expect(restored.encrypted).toBe(true);
    expect(await get(dataDir, "sessions/s1.json")).toBe('{"id":"s1"}\n');
    expect(await get(dataDir, "memories/m1.json")).toBe(
      '{"content":"本地优先"}\n',
    );
  });

  it("缺少口令时明确提示，且不写任何本地文件", async () => {
    const { dataDir, archivePath, service } = await makeEncryptedBackup();
    await rm(join(dataDir, "sessions"), { recursive: true, force: true });
    await rm(join(dataDir, "memories"), { recursive: true, force: true });
    const before = await listTree(dataDir);

    const inspection = await service.inspectBackup({ archivePath });

    expect(inspection.compatible).toBe(false);
    if (inspection.compatible) throw new Error("应当不可检查");
    expect(inspection.encrypted).toBe(true);
    expect(inspection.passwordRequired).toBe(true);

    await expect(
      service.restoreBackup({ archivePath }),
    ).rejects.toMatchObject({ code: "password-required" });

    expect(await listTree(dataDir)).toEqual(before);
  });

  it("口令错误时拒绝，且不写任何本地文件", async () => {
    const { dataDir, archivePath, service } = await makeEncryptedBackup();
    await rm(join(dataDir, "sessions"), { recursive: true, force: true });
    await rm(join(dataDir, "memories"), { recursive: true, force: true });
    const before = await listTree(dataDir);

    await expect(
      service.restoreBackup({ archivePath, passphrase: "wrong-passphrase" }),
    ).rejects.toMatchObject({ code: "decryption-failed" });

    expect(await listTree(dataDir)).toEqual(before);
  });

  it("密文被篡改时认证失败并拒绝恢复", async () => {
    const { dataDir, archivePath, service } = await makeEncryptedBackup();
    const stored = JSON.parse(await readFile(archivePath, "utf8")) as Record<
      string,
      any
    >;
    const ciphertext = Buffer.from(stored["ciphertext"], "base64");
    ciphertext[0] = ciphertext[0]! ^ 0xff;
    stored["ciphertext"] = ciphertext.toString("base64");
    await writeFile(archivePath, `${JSON.stringify(stored, null, 2)}\n`, "utf8");
    await rm(join(dataDir, "sessions"), { recursive: true, force: true });
    const before = await listTree(dataDir);

    await expect(
      service.restoreBackup({ archivePath, passphrase: PASSPHRASE }),
    ).rejects.toMatchObject({ code: "decryption-failed" });

    expect(await listTree(dataDir)).toEqual(before);
  });

  it("归档头被篡改时认证失败并拒绝恢复", async () => {
    const { dataDir, archivePath, service } = await makeEncryptedBackup();
    const stored = JSON.parse(await readFile(archivePath, "utf8")) as Record<
      string,
      any
    >;
    stored["encryption"]["salt"] = Buffer.alloc(16, 7).toString("base64");
    await writeFile(archivePath, `${JSON.stringify(stored, null, 2)}\n`, "utf8");
    await rm(join(dataDir, "sessions"), { recursive: true, force: true });
    const before = await listTree(dataDir);

    await expect(
      service.restoreBackup({ archivePath, passphrase: PASSPHRASE }),
    ).rejects.toMatchObject({ code: "decryption-failed" });

    expect(await listTree(dataDir)).toEqual(before);
  });

  it("兼容没有 encrypted 字段的旧版明文归档，并提示未加密", async () => {
    const dataDir = await makeDataDir();
    await put(dataDir, "sessions/s1.json", '{"id":"s1"}\n');
    const service = makeService(dataDir);
    const backup = await service.createBackup();
    const legacy = JSON.parse(await readFile(backup.archivePath, "utf8")) as Record<
      string,
      any
    >;
    delete legacy["encrypted"];
    await writeFile(
      backup.archivePath,
      `${JSON.stringify(legacy, null, 2)}\n`,
      "utf8",
    );

    const inspection = await service.inspectBackup({
      archivePath: backup.archivePath,
    });

    expect(inspection.compatible).toBe(true);
    if (!inspection.compatible) throw new Error("应当可恢复");
    expect(inspection.encrypted).toBe(false);
    expect(inspection.manifest.encrypted).toBe(false);

    await rm(join(dataDir, "sessions"), { recursive: true, force: true });
    const restored = await service.restoreBackup({
      archivePath: backup.archivePath,
    });

    expect(restored.encrypted).toBe(false);
    expect(await get(dataDir, "sessions/s1.json")).toBe('{"id":"s1"}\n');
  });

  it("口令不会出现在归档、检查结果或错误文案中", async () => {
    const secret = "unique-secret-passphrase-9f3a";
    const dataDir = await makeDataDir();
    const archiveDir = await makeDataDir();
    await put(dataDir, "sessions/s1.json", '{"id":"s1"}\n');
    const service = makeService(dataDir);
    const backup = await service.createBackup({
      outputPath: join(archiveDir, "secret.json"),
      passphrase: secret,
    });

    expect(await readFile(backup.archivePath, "utf8")).not.toContain(secret);

    const inspection = await service.inspectBackup({
      archivePath: backup.archivePath,
      passphrase: secret,
    });
    expect(JSON.stringify(inspection)).not.toContain(secret);

    const error = await service
      .restoreBackup({ archivePath: backup.archivePath, passphrase: "not-the-secret" })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BackupError);
    expect(String((error as Error).message)).not.toContain("not-the-secret");
    expect(String((error as Error).message)).not.toContain(secret);
  });
});

describe("BackupService 清除", () => {
  it("预览列出会删除的内容，清除必须二次确认", async () => {
    const dataDir = await makeDataDir();
    await put(dataDir, "sessions/s1.json", '{"id":"s1"}\n');
    await put(dataDir, "logs/run-events.jsonl", '{"event":"x"}\n');
    await put(dataDir, "channels/qq/credentials.json", '{"appSecret":"x"}\n');
    await put(dataDir, "collector/data.db", "collector");
    const service = makeService(dataDir);

    const preview = await service.previewClear();
    const sessions = preview.entries.find((entry) => entry.id === "sessions");
    expect(sessions?.exists).toBe(true);
    expect(sessions?.fileCount).toBe(1);
    expect(preview.kept.map((entry) => entry.id)).toContain("collector");

    await expect(
      service.clearLocalData({ confirmation: "yes" }),
    ).rejects.toMatchObject({ code: "confirmation-required" });
    expect(await get(dataDir, "sessions/s1.json")).toBe('{"id":"s1"}\n');

    const result = await service.clearLocalData({ confirmation: "DELETE" });

    expect(result.deleted.map((entry) => entry.id)).toEqual(
      expect.arrayContaining(["sessions", "logs", "qq-credentials"]),
    );
    await expect(get(dataDir, "sessions/s1.json")).rejects.toThrow();
    await expect(get(dataDir, "logs/run-events.jsonl")).rejects.toThrow();
    await expect(
      get(dataDir, "channels/qq/credentials.json"),
    ).rejects.toThrow();
    expect(await get(dataDir, "collector/data.db")).toBe("collector");
  });
});
