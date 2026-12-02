import { describe, expect, it } from "vitest";
import {
  SoftwareScanner,
  parseSoftwareScanResult,
} from "../../../src/adapters/software/software-scanner.js";

function payload() {
  return {
    schemaVersion: 1,
    scannedAt: "2026-12-01T02:00:00.000Z",
    platform: "win32",
    items: [
      {
        id: "git",
        name: "Git",
        kind: "cli",
        available: true,
        callable: true,
        command: "git",
        path: "C:/Program Files/Git/cmd/git.exe",
        version: "2.45.1",
        capabilities: ["版本控制", "查看差异"],
        methods: ["git status", "git diff"],
        alternatives: ["安装 Git for Windows"],
        connection: { status: "ok" },
      },
      {
        id: "office-word",
        name: "Microsoft Word",
        kind: "app",
        available: true,
        callable: true,
        path: "C:/Program Files/Microsoft Office/root/Office16/WINWORD.EXE",
        callableVia: "PowerShell COM",
        capabilities: ["生成 docx"],
        methods: ["New-Object -ComObject Word.Application"],
        alternatives: ["用 Pandoc"],
        connection: {
          status: "skipped",
          reason: "仅 GUI，需要通过 PowerShell COM 调用",
        },
      },
      {
        id: "pandoc",
        name: "Pandoc",
        kind: "cli",
        available: false,
        callable: false,
        capabilities: ["文档转换"],
        methods: ["pandoc a.md -o a.docx"],
        alternatives: ["用 Office COM"],
        connection: { status: "skipped", reason: "未安装" },
      },
    ],
  };
}

describe("SoftwareScanner", () => {
  it("解析 CLI、COM 应用与未安装条目", async () => {
    const scanner = new SoftwareScanner({ run: async () => JSON.stringify(payload()) });

    const result = await scanner.scan();

    expect(result.items).toHaveLength(3);
    expect(result.items[0]).toMatchObject({
      id: "git",
      kind: "cli",
      available: true,
      callable: true,
      version: "2.45.1",
      capabilities: ["版本控制", "查看差异"],
      methods: ["git status", "git diff"],
      alternatives: ["安装 Git for Windows"],
      connection: { status: "ok" },
    });
    expect(result.items[1]).toMatchObject({
      id: "office-word",
      kind: "app",
      callable: true,
      callableVia: "PowerShell COM",
    });
    expect(result.items[2]).toMatchObject({
      id: "pandoc",
      available: false,
      callable: false,
      alternatives: ["用 Office COM"],
    });
  });

  it("解析连接失败的报错与可能原因", () => {
    const result = parseSoftwareScanResult(
      JSON.stringify({
        schemaVersion: 1,
        scannedAt: "2026-12-01T02:00:00.000Z",
        platform: "win32",
        items: [
          {
            id: "docker",
            name: "Docker",
            kind: "cli",
            available: true,
            callable: true,
            capabilities: ["容器"],
            methods: ["docker ps"],
            alternatives: ["用本机进程"],
            connection: {
              status: "failed",
              error: "connect ECONNREFUSED",
              hints: ["需要确认 Docker Desktop 已启动"],
            },
          },
        ],
      }),
    );

    expect(result.items[0]?.connection).toEqual({
      status: "failed",
      error: "connect ECONNREFUSED",
      hints: ["需要确认 Docker Desktop 已启动"],
    });
  });

  it("把追加扫描盘传给工具入口", async () => {
    let received: readonly string[] = [];
    const scanner = new SoftwareScanner({
      run: async (args) => {
        received = args;
        return JSON.stringify(payload());
      },
    });

    await scanner.scan({ drives: ["C:", "D:"] });

    const index = received.indexOf("--drives");
    expect(index).toBeGreaterThan(-1);
    expect(received[index + 1]).toBe("C:,D:");
  });

  it("把全量或不可调用开关传给工具入口", async () => {
    const calls: string[][] = [];
    const scanner = new SoftwareScanner({
      run: async (args) => {
        calls.push([...args]);
        return JSON.stringify(payload());
      },
    });

    await scanner.scan({ includeUncallable: true });
    await scanner.scan({ includeAll: true });

    expect(calls[0]).toContain("--include-uncallable");
    expect(calls[0]).not.toContain("--all");
    expect(calls[1]).toContain("--all");
    expect(calls[1]).not.toContain("--include-uncallable");
  });

  it("解析全量模式下未收录调用方式的程序", () => {
    const result = parseSoftwareScanResult(
      JSON.stringify({
        schemaVersion: 1,
        scannedAt: "2026-12-01T02:00:00.000Z",
        platform: "win32",
        items: [
          {
            id: "installed:1",
            name: "Foo App",
            kind: "program",
            available: true,
            callable: false,
            version: "1.2.3",
            publisher: "Foo Inc.",
            path: "D:\\Foo",
            capabilities: [],
            tasks: [],
            methods: [],
            alternatives: ["未收录调用方式"],
            connection: { status: "skipped", reason: "未收录调用方式" },
          },
        ],
      }),
    );

    expect(result.items[0]).toMatchObject({
      kind: "program",
      available: true,
      callable: false,
      version: "1.2.3",
      publisher: "Foo Inc.",
      path: "D:\\Foo",
    });
  });

  it("输出不是 JSON 时明确报错", async () => {
    const scanner = new SoftwareScanner({ run: async () => "not json" });

    await expect(scanner.scan()).rejects.toThrow("不是有效 JSON");
  });

  it("schemaVersion 不匹配时明确报错", async () => {
    const scanner = new SoftwareScanner({
      run: async () => JSON.stringify({ ...payload(), schemaVersion: 2 }),
    });

    await expect(scanner.scan()).rejects.toThrow("schemaVersion=1");
  });

  it("条目缺字段时明确报错", () => {
    expect(() =>
      parseSoftwareScanResult(
        JSON.stringify({
          schemaVersion: 1,
          scannedAt: "2026-12-01T02:00:00.000Z",
          platform: "win32",
          items: [{ id: "broken", name: "Broken" }],
        }),
      ),
    ).toThrow("id/name/kind/available/callable");
  });
});
