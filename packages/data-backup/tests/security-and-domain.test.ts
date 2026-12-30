import { mkdtemp, readdir, rm, symlink, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import * as rootApi from "../src/index.js";
import * as adaptersApi from "../src/adapters.js";
import {
  ARCHIVE_SCHEMA_VERSION,
  BACKUP_FORMAT,
  BackupError,
  BackupService,
  KOTANA_DATA_SCHEMA_VERSION,
  assertArchiveIntegrity,
  assertRelativeArchivePath,
  computeArchiveChecksum,
  decryptArchive,
  encryptArchive,
  isAllowedBackupPath,
  sha256Hex,
  type BackupArchive,
} from "../src/index.js";
import { FileArchiveStore, FileDataDirectory } from "../src/adapters.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(prefix = "data-backup-sec-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function buildArchive(
  files: readonly { readonly path: string; readonly text: string }[],
): BackupArchive {
  const archiveFiles = files.map((item) => {
    const buf = Buffer.from(item.text, "utf8");
    return { path: item.path, size: buf.byteLength, sha256: sha256Hex(buf) };
  });
  const entries = files.map((item) => ({
    path: item.path,
    encoding: "base64" as const,
    content: Buffer.from(item.text, "utf8").toString("base64"),
  }));
  return {
    format: BACKUP_FORMAT,
    schemaVersion: ARCHIVE_SCHEMA_VERSION,
    encrypted: false,
    dataSchemaVersion: KOTANA_DATA_SCHEMA_VERSION,
    appVersion: "0.1.0",
    createdAt: "2026-12-25T10:00:00.000Z",
    files: archiveFiles,
    entries,
    excluded: [],
    skipped: [],
    checksum: computeArchiveChecksum(archiveFiles),
  };
}

describe("data-backup 安全与领域边界", () => {
  it("公开入口不泄露文件系统适配器", () => {
    expect("FileArchiveStore" in rootApi).toBe(false);
    expect("FileDataDirectory" in rootApi).toBe(false);
    expect(adaptersApi.FileArchiveStore).toBeDefined();
    expect(adaptersApi.FileDataDirectory).toBeDefined();
  });

  it("FileDataDirectory 与 BackupService 构造拒绝空路径或相对路径", () => {
    expect(() => new FileDataDirectory({ dataDir: "" })).toThrow(BackupError);
    expect(() => new FileDataDirectory({ dataDir: "./relative" })).toThrow(
      BackupError,
    );
    expect(
      () =>
        new BackupService({
          dataDir: "relative-dir",
          archiveStore: new FileArchiveStore(),
          dataDirectory: new FileDataDirectory({ dataDir: tmpdir() }),
        }),
    ).toThrow(BackupError);
  });

  it("恢复完整性校验拒绝写入受限目录（launcher / QQ 凭据 / backups）", () => {
    expect(isAllowedBackupPath("sessions/s1.json")).toBe(true);
    expect(isAllowedBackupPath("watch.json")).toBe(true);
    expect(isAllowedBackupPath("watch/records.jsonl")).toBe(true);
    expect(isAllowedBackupPath("launcher/control.json")).toBe(false);
    expect(isAllowedBackupPath("channels/qq/credentials.json")).toBe(false);
    expect(isAllowedBackupPath("sessions/credentials.json")).toBe(false);
    expect(isAllowedBackupPath("backups/evil.json")).toBe(false);

    for (const forbidden of [
      "launcher/control.json",
      "channels/qq/credentials.json",
      "backups/evil.json",
    ]) {
      const malicious = buildArchive([{ path: forbidden, text: "{}" }]);
      expect(() => assertArchiveIntegrity(malicious)).toThrow(BackupError);
      try {
        assertArchiveIntegrity(malicious);
      } catch (error) {
        expect((error as BackupError).code).toBe("invalid-path");
      }
    }
  });

  it("control-audit 属于可清除范围但不进入迁移归档", () => {
    expect(rootApi.CLEAR_ENTRIES.some((entry) => entry.id === "control-audit")).toBe(
      true,
    );
    expect(rootApi.BACKUP_ENTRIES.some((entry) => entry.id === "control-audit")).toBe(
      false,
    );
    expect(isAllowedBackupPath("control/audit.jsonl")).toBe(false);
  });

  it("individual 目录同时纳入备份、恢复与清除白名单", () => {
    expect(rootApi.BACKUP_ENTRIES.some((entry) => entry.id === "individual")).toBe(
      true,
    );
    expect(rootApi.CLEAR_ENTRIES.some((entry) => entry.id === "individual")).toBe(
      true,
    );
    expect(isAllowedBackupPath("individual/state.json")).toBe(true);
    expect(isAllowedBackupPath("individual/personality-audit.jsonl")).toBe(true);
  });

  it("life 与 home 目录同时纳入备份、恢复与清除白名单", () => {
    expect(rootApi.BACKUP_ENTRIES.some((entry) => entry.id === "life")).toBe(true);
    expect(rootApi.CLEAR_ENTRIES.some((entry) => entry.id === "life")).toBe(true);
    expect(isAllowedBackupPath("life/state.json")).toBe(true);
    expect(isAllowedBackupPath("life/activity-log.jsonl")).toBe(true);

    expect(rootApi.BACKUP_ENTRIES.some((entry) => entry.id === "home")).toBe(true);
    expect(rootApi.CLEAR_ENTRIES.some((entry) => entry.id === "home")).toBe(true);
    expect(isAllowedBackupPath("home/Diary/2026-12-29.md")).toBe(true);
    expect(isAllowedBackupPath("home/Books/sample.md")).toBe(true);
  });

  it("growth 目录同时纳入备份、恢复与清除白名单", () => {
    expect(rootApi.BACKUP_ENTRIES.some((entry) => entry.id === "growth")).toBe(true);
    expect(rootApi.CLEAR_ENTRIES.some((entry) => entry.id === "growth")).toBe(true);
    expect(isAllowedBackupPath("growth/interests.json")).toBe(true);
    expect(isAllowedBackupPath("growth/reflections.jsonl")).toBe(true);
  });

  it("relations 目录同时纳入备份、恢复与清除白名单", () => {
    expect(rootApi.BACKUP_ENTRIES.some((entry) => entry.id === "relations")).toBe(true);
    expect(rootApi.CLEAR_ENTRIES.some((entry) => entry.id === "relations")).toBe(true);
    expect(isAllowedBackupPath("relations/profiles.json")).toBe(true);
    expect(isAllowedBackupPath("relations/audit.jsonl")).toBe(true);
  });

  it("environment 目录同时纳入备份、恢复与清除白名单", () => {
    expect(rootApi.BACKUP_ENTRIES.some((entry) => entry.id === "environment")).toBe(true);
    expect(rootApi.CLEAR_ENTRIES.some((entry) => entry.id === "environment")).toBe(true);
    expect(isAllowedBackupPath("environment/settings.json")).toBe(true);
    expect(isAllowedBackupPath("environment/audit.jsonl")).toBe(true);
  });

  it("budget 目录同时纳入备份、恢复与清除白名单", () => {
    expect(rootApi.BACKUP_ENTRIES.some((entry) => entry.id === "budget")).toBe(
      true,
    );
    expect(rootApi.CLEAR_ENTRIES.some((entry) => entry.id === "budget")).toBe(
      true,
    );
    expect(isAllowedBackupPath("budget/config.json")).toBe(true);
    expect(isAllowedBackupPath("budget/ledger-2026-12.jsonl")).toBe(true);
  });

  it("拒绝非法相对路径及 Windows 大小写冲突路径", () => {
    for (const bad of [
      "",
      "   ",
      "a/./b",
      "a//b",
      "sessions/",
      "sessions/s1.json\0.txt",
      "C:foo.json",
    ]) {
      expect(() => assertRelativeArchivePath(bad)).toThrow(BackupError);
    }

    const colliding = buildArchive([
      { path: "sessions/S1.json", text: "a" },
      { path: "sessions/s1.json", text: "b" },
    ]);
    expect(() => assertArchiveIntegrity(colliding)).toThrow(BackupError);
  });

  it("拒绝超高 scrypt 联合内存参数与错误加密归档版本", () => {
    const archive = buildArchive([{ path: "sessions/s1.json", text: "{}" }]);
    const encrypted = encryptArchive(archive, "secret-pass");

    const dosArchive = {
      ...encrypted,
      encryption: {
        ...encrypted.encryption,
        kdfParams: { N: 2 ** 20, r: 32, p: 16, keyLength: 32 },
      },
    };
    expect(() => decryptArchive(dosArchive, "secret-pass")).toThrow(BackupError);
    try {
      decryptArchive(dosArchive, "secret-pass");
    } catch (error) {
      expect((error as BackupError).code).toBe("invalid-format");
    }

    const futureVersion = {
      ...encrypted,
      schemaVersion: 99 as unknown as typeof encrypted.schemaVersion,
    };
    try {
      decryptArchive(futureVersion, "secret-pass");
      throw new Error("应当抛错");
    } catch (error) {
      expect(error).toBeInstanceOf(BackupError);
      expect((error as BackupError).code).toBe("unsupported-version");
    }
  });

  it("空数据目录恢复时不落盘空的 pre-restore 自动备份文件", async () => {
    const sourceDir = await makeTempDir("data-backup-src-");
    const targetDir = await makeTempDir("data-backup-dst-");
    await mkdir(join(sourceDir, "sessions"), { recursive: true });
    await writeFile(join(sourceDir, "sessions/s1.json"), '{"id":"s1"}\n', "utf8");

    const sourceService = new BackupService({
      dataDir: sourceDir,
      archiveStore: new FileArchiveStore(),
      dataDirectory: new FileDataDirectory({ dataDir: sourceDir }),
      now: () => "2026-12-25T10:00:00.000Z",
    });
    const backup = await sourceService.createBackup();

    const targetService = new BackupService({
      dataDir: targetDir,
      archiveStore: new FileArchiveStore(),
      dataDirectory: new FileDataDirectory({ dataDir: targetDir }),
      now: () => "2026-12-25T10:01:00.000Z",
    });
    const restored = await targetService.restoreBackup({
      archivePath: backup.archivePath,
    });

    expect(restored.autoBackupPath).toBeNull();
    const topEntries = await readdir(targetDir);
    expect(topEntries).not.toContain("backups");
  });

  it("FileDataDirectory 拒绝通过符号链接/Junction 越界读写", async () => {
    const dataDir = await makeTempDir("data-backup-data-");
    const outsideDir = await makeTempDir("data-backup-out-");
    await writeFile(join(outsideDir, "secret.txt"), "outside-secret", "utf8");
    await mkdir(join(dataDir, "sessions"), { recursive: true });

    const linkPath = join(dataDir, "sessions", "escape-dir");
    try {
      await symlink(
        outsideDir,
        linkPath,
        process.platform === "win32" ? "junction" : "dir",
      );
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        (error as NodeJS.ErrnoException).code === "EPERM"
      ) {
        // 受限沙盒禁止创建符号链接/Junction 时跳过本环境用例。
        return;
      }
      throw error;
    }

    const directory = new FileDataDirectory({ dataDir });
    await expect(
      directory.readFile("sessions/escape-dir/secret.txt"),
    ).rejects.toMatchObject({ code: "invalid-path" });
    await expect(
      directory.writeFile("sessions/escape-dir/pwn.txt", Buffer.from("x")),
    ).rejects.toMatchObject({ code: "invalid-path" });
  });
});
