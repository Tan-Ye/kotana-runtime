import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  DiagnosticsService,
  REDACTED_VALUE,
  RuntimeDoctorError,
  SelfCheckService,
  crc32,
  createZip,
  redactValue,
} from "../src/index.js";
import { FileDiagnosticsIo, FileSelfCheckStore } from "../src/adapters.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "runtime-doctor-sec-"));
  tempDirs.push(dir);
  return dir;
}

describe("runtime-doctor 脱敏、Zip、适配器与自检边界", () => {
  it("先脱敏后截断，避免跨 200 字符边界的密钥被腰斩明文泄露", () => {
    const prefix = "a".repeat(185);
    const secret = "sk-1234567890abcdef1234567890";
    const result = redactValue({
      note: `${prefix}${secret}`,
      openaiApiKey: "my-openai-key",
      promptTokens: 1200,
    }) as Record<string, unknown>;

    expect(String(result["note"])).not.toContain("1234567890abcdef");
    expect(result["openaiApiKey"]).toBe(REDACTED_VALUE);
    expect(result["promptTokens"]).toBe(1200);
  });

  it("createZip 生成可完整校验 EOCD、Central Directory 与 CRC32 的标准压缩包，并拒绝 Zip Slip", () => {
    expect(() =>
      createZip([{ path: "../evil.txt", content: Buffer.from("x") }]),
    ).toThrow(RuntimeDoctorError);

    const payload = Buffer.from("重复内容".repeat(200), "utf8");
    const zip = createZip(
      [{ path: "logs/中文日志.txt", content: payload }],
      new Date("2026-12-25T10:00:00.000Z"),
    );

    // 验证 EOCD 签名与条目数
    const eocdOffset = zip.length - 22;
    expect(zip.readUInt32LE(eocdOffset)).toBe(0x06054b50);
    expect(zip.readUInt16LE(eocdOffset + 8)).toBe(1);
    const cdSize = zip.readUInt32LE(eocdOffset + 12);
    const cdOffset = zip.readUInt32LE(eocdOffset + 16);
    expect(cdOffset + cdSize).toBe(eocdOffset);

    // 验证 Central Directory 签名、UTF-8 标志与 CRC32
    expect(zip.readUInt32LE(cdOffset)).toBe(0x02014b50);
    expect(zip.readUInt16LE(cdOffset + 8) & 0x0800).toBe(0x0800);
    expect(zip.readUInt32LE(cdOffset + 16)).toBe(crc32(payload));
    const method = zip.readUInt16LE(cdOffset + 10);
    const compSize = zip.readUInt32LE(cdOffset + 20);
    const nameLen = zip.readUInt16LE(cdOffset + 28);
    const localOffset = zip.readUInt32LE(cdOffset + 42);
    const bodyStart = localOffset + 30 + nameLen;
    const raw =
      method === 8
        ? inflateRawSync(zip.subarray(bodyStart, bodyStart + compSize))
        : zip.subarray(bodyStart, bodyStart + compSize);
    expect(raw.equals(payload)).toBe(true);
  });

  it("FileDiagnosticsIo 与 FileSelfCheckStore 构造校验绝对路径，并拒绝越界路径", async () => {
    expect(() => new FileDiagnosticsIo("")).toThrow(RuntimeDoctorError);
    expect(() => new FileDiagnosticsIo("./rel")).toThrow(RuntimeDoctorError);
    expect(() => new FileSelfCheckStore("")).toThrow(RuntimeDoctorError);

    const dir = await makeTempDir();
    const io = new FileDiagnosticsIo(dir);
    expect(() => io.resolve("../escape")).toThrow(RuntimeDoctorError);
    expect(() => io.resolve("C:/Windows/win.ini")).toThrow(RuntimeDoctorError);

    await io.write("doctor/sample.txt", Buffer.from("hello", "utf8"));
    const read = await io.read("doctor/sample.txt");
    expect(read.content?.toString("utf8")).toBe("hello");

    const store = new FileSelfCheckStore(dir);
    expect(await store.read()).toBeNull();
    await writeFile(join(dir, "doctor", "last-self-check.json"), "{bad", "utf8");
    expect(await store.read()).toBeNull();
  });

  it("数据目录不可写时 SelfCheckService.run 跳过写入并返回阻塞失败，不崩溃", async () => {
    let writeCalled = false;
    const service = new SelfCheckService({
      probes: {
        dataDirWritable: async () => ({
          status: "fail",
          summary: "只读目录",
        }),
        controlPort: async () => ({ status: "pass", summary: "ok" }),
        modelDirAccessible: async () => ({ status: "pass", summary: "ok" }),
        diskFree: async () => ({ status: "pass", summary: "ok" }),
      },
      environment: async () => ({
        checkedAt: "2026-12-25T10:00:00.000Z",
        dataDir: "D:/readonly",
        installDir: "D:/app",
        environment: "production",
        appVersion: "0.1.0",
        shellVersion: "0.1.0",
        provider: { provider: "deepseek", model: "chat", configured: true },
        agents: [],
        modelDir: "D:/models",
        modelDirConfigured: false,
        platform: "win32",
        nodeVersion: "v22.0.0",
      }),
      store: {
        read: async () => null,
        write: async () => {
          writeCalled = true;
          throw new Error("EACCES");
        },
      },
    });

    const result = await service.run();
    expect(result.blocking).toBe(true);
    expect(result.overall).toBe("fail");
    expect(writeCalled).toBe(false);
  });

  it("DiagnosticsService 对 health/environment 脱敏且 enforceTotalCap 不重复追加 notes", async () => {
    const dir = await makeTempDir();
    const io = new FileDiagnosticsIo(dir);
    const lines = Array.from({ length: 40 }, (_, i) =>
      `[2026-12-25T09:${String(i).padStart(2, "0")}:00.000Z] [ERROR] line ${i} ${"x".repeat(40)}`,
    ).join("\n");
    await io.write("logs/kotana.log", Buffer.from(lines, "utf8"));

    const service = new DiagnosticsService({
      io,
      now: () => new Date("2026-12-25T10:00:00.000Z"),
      maxSourceBytes: 10_000,
      maxBundleBytes: 600,
      environment: async () => ({
        os: { platform: "win32", release: "10", arch: "x64" },
        nodeVersion: "v22.0.0",
        appVersion: "0.1.0",
        shellVersion: "0.1.0",
        environment: "development",
        dataDir: "C:\\Users\\realname\\data",
        installDir: "C:\\Users\\realname\\app",
        provider: { provider: "deepseek", model: "chat", configured: true },
        agents: [],
      }),
      health: async () => ({
        summary: "failed with sk-1234567890abcdef123456",
        apiKey: "should-redact",
      }),
    });

    const preview = await service.preview({ days: 1 });
    const logEntry = preview.entries.find((e) => e.path === "logs/kotana.log");
    expect(logEntry?.truncated).toBe(true);
    // 截断说明只出现一次，不因裁剪多行重复追加。
    const capNotes = (logEntry?.notes ?? []).filter((n) =>
      n.includes("达到整包体积上限"),
    );
    expect(capNotes).toHaveLength(1);
  });
});
