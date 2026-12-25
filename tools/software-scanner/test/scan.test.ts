import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { SOFTWARE_CATALOG } from "../src/catalog.ts";
import {
  buildWindowsPathCandidates,
  formatScanReport,
  normalizeScanDrives,
  scan,
} from "../src/scan.ts";

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kotana-software-scan-"));
  tempDirs.push(dir);
  return dir;
}

/** Windows 文件系统大小写不敏感，路径比较忽略大小写。 */
function assertSamePath(actual: unknown, expected: string): void {
  assert.equal(typeof actual, "string");
  const normalize = (value: string): string =>
    process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
  assert.equal(normalize(actual as string), normalize(expected));
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("扫描盘", () => {
  it("默认使用系统盘，显式盘符会去重并规范成大写", () => {
    assert.deepEqual(
      normalizeScanDrives(undefined, { SystemDrive: "C:" }, "win32"),
      ["C:"],
    );
    assert.deepEqual(
      normalizeScanDrives(["d:\\", "C:", "D:"], { SystemDrive: "C:" }, "win32"),
      ["C:", "D:"],
    );
    assert.deepEqual(
      normalizeScanDrives(["C", "d"], { SystemDrive: "C:" }, "win32"),
      ["C:", "D:"],
    );
  });

  it("非法盘符明确报错", () => {
    assert.throws(
      () => normalizeScanDrives(["D:\\Games"], {}, "win32"),
      /扫描盘必须是盘符/,
    );
  });

  it("Program Files 路径按扫描盘生成候选", () => {
    assert.deepEqual(
      buildWindowsPathCandidates("%ProgramFiles%\\Steam\\steam.exe", {
        env: {},
        drives: ["C:", "D:"],
      }),
      [
        "C:\\Program Files\\Steam\\steam.exe",
        "D:\\Program Files\\Steam\\steam.exe",
      ],
    );
    assert.deepEqual(
      buildWindowsPathCandidates("%ProgramFiles(x86)%\\Tencent\\Weixin\\Weixin.exe", {
        env: {},
        drives: ["D:"],
      }),
      ["D:\\Program Files (x86)\\Tencent\\Weixin\\Weixin.exe"],
    );
  });

  it("其他变量仍按当前环境展开", () => {
    assert.deepEqual(
      buildWindowsPathCandidates("%LOCALAPPDATA%\\Programs\\Douyin\\Douyin.exe", {
        env: { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" },
        drives: ["D:"],
      }),
      ["C:\\Users\\me\\AppData\\Local\\Programs\\Douyin\\Douyin.exe"],
    );
  });

  it("扫描结果带上本次使用的盘符", async () => {
    const result = await scan({
      catalog: [],
      env: { SystemDrive: "C:" },
      platform: "win32",
      drives: ["D:"],
    });

    assert.deepEqual(result.drives, ["C:", "D:"]);
  });
});

describe("SOFTWARE_CATALOG", () => {
  it("每个条目都说明用途、调用方式与替代方案", () => {
    const ids = new Set<string>();

    for (const entry of SOFTWARE_CATALOG) {
      assert.equal(typeof entry.id, "string");
      assert.equal(ids.has(entry.id), false, `重复 id：${entry.id}`);
      ids.add(entry.id);

      assert.ok(["cli", "app"].includes(entry.kind), `${entry.id} 的 kind 无效`);
      assert.ok(Array.isArray(entry.capabilities) && entry.capabilities.length > 0);
      assert.ok(Array.isArray(entry.tasks) && entry.tasks.length > 0);
      assert.ok(Array.isArray(entry.methods) && entry.methods.length > 0);
      assert.ok(Array.isArray(entry.alternatives) && entry.alternatives.length > 0);
      assert.ok(
        entry.capabilities.every((item) => typeof item === "string" && item.length > 0),
      );
    }
  });

  it("覆盖常用可调用软件、Office COM 与常见 GUI 软件", () => {
    const ids = SOFTWARE_CATALOG.map((entry) => entry.id);

    for (const expected of [
      "git",
      "node",
      "ffmpeg",
      "powershell",
      "curl",
      "office-word",
      "steam",
      "wechat",
      "douyin",
      "quark-drive",
      "onedrive",
    ]) {
      assert.ok(ids.includes(expected), `目录缺少 ${expected}`);
    }
  });
});

describe("scan", () => {
  it("PATH 找到命令后读取版本并保留能力说明", async () => {
    const dir = await createTempDir();
    const commandPath = path.join(dir, "fake.cmd");
    await writeFile(commandPath, "@echo off\n", "utf8");

    const result = await scan({
      catalog: [
        {
          id: "fake",
          name: "Fake Tool",
          kind: "cli",
          commands: ["fake"],
          versionArgs: ["--version"],
          capabilities: ["做假事"],
          tasks: ["执行示例任务"],
          methods: ["fake run"],
          alternatives: ["没有替代"],
        },
      ],
      env: { PATH: dir, PATHEXT: ".CMD" },
      platform: "win32",
      runVersion: async () => "9.9.9",
    });

    assert.equal(result.schemaVersion, 1);
    assert.equal(result.items[0].available, true);
    assert.equal(result.items[0].callable, true);
    assert.equal(result.items[0].version, "9.9.9");
    assertSamePath(result.items[0].path, commandPath);
    assert.deepEqual(result.items[0].connection, { status: "ok" });
    assert.deepEqual(result.items[0].capabilities, ["做假事"]);
    assert.deepEqual(result.items[0].methods, ["fake run"]);
    assert.deepEqual(result.items[0].alternatives, ["没有替代"]);
  });

  it("未安装时保留能力与替代方案，并标记不可调用", async () => {
    const result = await scan({
      catalog: [
        {
          id: "ghost",
          name: "Ghost",
          kind: "cli",
          commands: ["ghost"],
          versionArgs: ["--version"],
          capabilities: ["隐形"],
          tasks: ["执行示例任务"],
          methods: ["ghost run"],
          alternatives: ["改用 curl"],
        },
      ],
      env: { PATH: "" },
      platform: "win32",
      runVersion: async () => "ignored",
      includeUncallable: true,
    });

    assert.equal(result.items[0].available, false);
    assert.equal(result.items[0].callable, false);
    assert.deepEqual(result.items[0].alternatives, ["改用 curl"]);
    assert.deepEqual(result.items[0].connection, { status: "skipped", reason: "未安装" });
  });

  it("版本探测失败时保留安装状态，但不再算可调用", async () => {
    const dir = await createTempDir();
    await writeFile(path.join(dir, "fake.exe"), "", "utf8");

    const result = await scan({
      catalog: [
        {
          id: "fake",
          name: "Fake",
          kind: "cli",
          commands: ["fake"],
          versionArgs: ["--version"],
          capabilities: ["做假事"],
          tasks: ["执行示例任务"],
          methods: ["fake run"],
          alternatives: ["没有替代"],
        },
      ],
      env: { PATH: dir, PATHEXT: ".EXE" },
      platform: "win32",
      includeUncallable: true,
      runVersion: async () => {
        throw new Error("spawn EACCES");
      },
    });

    assert.equal(result.items[0].available, true);
    assert.equal(result.items[0].installed, true);
    assert.equal(result.items[0].callable, false);
    assert.equal(result.items[0].error, "spawn EACCES");
    assert.equal(result.items[0].connection.status, "failed");
    assert.ok(result.items[0].connection.hints!.includes("命令没有执行权限"));
  });

  it("浏览器版本优先读文件版本，不执行 --version", async () => {
    const dir = await createTempDir();
    await writeFile(path.join(dir, "chrome.exe"), "", "utf8");

    const result = await scan({
      catalog: [
        {
          id: "chrome",
          name: "Google Chrome",
          kind: "app",
          windowsPaths: ["%ProgramFiles%\\chrome.exe"],
          versionSource: "file",
          actions: [
            {
              id: "open-url",
              executor: "windows-shell",
              risk: "low",
              description: "打开网页",
            },
          ],
          capabilities: ["打开网页"],
          tasks: ["打开网页"],
          methods: ["chrome.exe <URL>"],
          alternatives: ["Edge"],
        },
      ],
      env: { PATH: "", ProgramFiles: dir },
      platform: "win32",
      registeredExecutors: ["windows-shell"],
      runVersion: async () => {
        throw new Error("不应该执行 --version");
      },
      readFileVersion: async () => "120.0.6099.110",
    });

    assert.equal(result.items[0].version, "120.0.6099.110");
    assert.equal(result.items[0].connection.status, "ok");
    assert.equal(result.items[0].callable, true);
    assert.equal(result.items[0].executorRegistered, true);
    assert.equal(result.items[0].error, undefined);
  });

  it("PATH 找不到时使用已知 Windows 路径", async () => {
    const dir = await createTempDir();
    const exePath = path.join(dir, "tool.exe");
    await writeFile(exePath, "", "utf8");

    const result = await scan({
      catalog: [
        {
          id: "tool",
          name: "Tool",
          kind: "cli",
          commands: ["tool"],
          versionArgs: ["--version"],
          windowsPaths: ["%LOCALAPPDATA%\\tool.exe"],
          capabilities: ["用途"],
          tasks: ["执行示例任务"],
          methods: ["tool run"],
          alternatives: ["替代"],
        },
      ],
      env: { PATH: "", LOCALAPPDATA: dir },
      platform: "win32",
      runVersion: async () => "1.0.0",
    });

    assert.equal(result.items[0].available, true);
    assertSamePath(result.items[0].path, exePath);
  });

  it("从注册表发现安装在非标准盘符的 GUI 软件", async () => {
    const dir = await createTempDir();
    const appDir = path.join(dir, "Steam");
    const exePath = path.join(appDir, "steam.exe");
    await mkdir(appDir, { recursive: true });
    await writeFile(exePath, "", "utf8");

    const result = await scan({
      catalog: [
        {
          id: "steam",
          name: "Steam",
          kind: "app",
          windowsDisplayNames: ["Steam"],
          windowsExeNames: ["steam.exe"],
          capabilities: ["启动游戏"],
          tasks: ["启动游戏"],
          methods: ["start steam://open/library"],
          alternatives: ["Steam Web API"],
        },
      ],
      env: { PATH: "" },
      platform: "win32",
      includeUncallable: true,
      readWindowsApps: async () => [
        {
          displayName: "Steam",
          displayVersion: "2.10.91.91",
          installLocation: appDir,
          displayIcon: path.join(appDir, "uninstall.exe"),
        },
      ],
      runVersion: async () => {
        throw new Error("GUI 软件不应执行版本探测");
      },
    });

    assert.equal(result.items[0].available, true);
    assert.equal(result.items[0].callable, false);
    assert.equal(result.items[0].version, "2.10.91.91");
    assert.equal(result.items[0].connection.status, "skipped");
    assertSamePath(result.items[0].path, exePath);
  });

  it("注册表路径带引号和图标序号时也能解析", async () => {
    const dir = await createTempDir();
    const appDir = path.join(dir, "QQNT");
    const exePath = path.join(appDir, "QQ.exe");
    await mkdir(appDir, { recursive: true });
    await writeFile(exePath, "", "utf8");

    const result = await scan({
      catalog: [
        {
          id: "qq",
          name: "QQ",
          kind: "app",
          windowsDisplayNames: ["QQ"],
          windowsExeNames: ["QQ.exe"],
          capabilities: ["聊天"],
          tasks: ["打开聊天窗口"],
          methods: ["start QQ.exe"],
          alternatives: ["QQ 机器人框架"],
        },
      ],
      env: { PATH: "" },
      platform: "win32",
      includeUncallable: true,
      readWindowsApps: async () => [
        {
          displayName: "QQ",
          displayVersion: "9.9.36",
          installLocation: `"${appDir}"`,
          displayIcon: `"${exePath}",0`,
        },
      ],
    });

    assert.equal(result.items[0].available, true);
    assert.equal(result.items[0].callable, false);
    assertSamePath(result.items[0].path, exePath);
  });

  it("GUI 软件只有注册执行器后才算可调用", async () => {
    const dir = await createTempDir();
    const exePath = path.join(dir, "WINWORD.EXE");
    await writeFile(exePath, "", "utf8");

    const result = await scan({
      catalog: [
        {
          id: "office-word",
          name: "Microsoft Word",
          kind: "app",
          windowsPaths: ["%ProgramFiles%\\WINWORD.EXE"],
          callableVia: "PowerShell COM",
          capabilities: ["处理文档"],
          tasks: ["生成文档"],
          methods: ["New-Object -ComObject Word.Application"],
          alternatives: ["用 Pandoc"],
        },
      ],
      env: { PATH: "", ProgramFiles: dir },
      platform: "win32",
      includeUncallable: true,
      runVersion: async () => {
        throw new Error("不应该执行");
      },
    });

    assert.equal(result.items[0].available, true);
    assert.equal(result.items[0].callable, false);
    assert.equal(result.items[0].executorRegistered, false);
    assert.equal(result.items[0].callableVia, "PowerShell COM");
    assert.equal(result.items[0].connection.status, "skipped");
    assert.match(result.items[0].connection.reason!, /PowerShell COM/);

    const registered = await scan({
      catalog: [
        {
          id: "office-word",
          name: "Microsoft Word",
          kind: "app",
          windowsPaths: ["%ProgramFiles%\\WINWORD.EXE"],
          callableVia: "PowerShell COM",
          automationSupported: true,
          actions: [
            {
              id: "export-pdf",
              executor: "powershell-com",
              risk: "high",
              description: "通过 COM 导出 PDF",
            },
          ],
          capabilities: ["处理文档"],
          tasks: ["生成文档"],
          methods: ["New-Object -ComObject Word.Application"],
          alternatives: ["用 Pandoc"],
        },
      ],
      env: { PATH: "", ProgramFiles: dir },
      platform: "win32",
      registeredExecutors: ["powershell-com"],
      runVersion: async () => {
        throw new Error("不应该执行");
      },
    });

    assert.equal(registered.items[0].callable, true);
    assert.equal(registered.items[0].executorRegistered, true);
    assert.deepEqual(registered.items[0].actions.map((action) => action.id), [
      "export-pdf",
    ]);
  });

  it("没有版本参数时连接测试标为跳过", async () => {
    const dir = await createTempDir();
    await writeFile(path.join(dir, "noversion.exe"), "", "utf8");

    const result = await scan({
      catalog: [
        {
          id: "noversion",
          name: "NoVersion",
          kind: "cli",
          commands: ["noversion"],
          capabilities: ["用途"],
          tasks: ["执行示例任务"],
          methods: ["noversion"],
          alternatives: ["替代"],
        },
      ],
      env: { PATH: dir, PATHEXT: ".EXE" },
      platform: "win32",
    });

    assert.equal(result.items[0].available, true);
    assert.equal(result.items[0].connection.status, "skipped");
    assert.match(result.items[0].connection.reason!, /没有可用的连接测试命令/);
  });

  it("默认只返回可调用软件，过滤未安装、仅 GUI 与连接失败", async () => {
    const dir = await createTempDir();
    await writeFile(path.join(dir, "ok.exe"), "", "utf8");
    await writeFile(path.join(dir, "broken.exe"), "", "utf8");

    const result = await scan({
      catalog: [
        {
          id: "ok",
          name: "Ok",
          kind: "cli",
          commands: ["ok"],
          versionArgs: ["--version"],
          capabilities: ["用途"],
          tasks: ["任务"],
          methods: ["ok run"],
          alternatives: ["替代"],
        },
        {
          id: "broken",
          name: "Broken",
          kind: "cli",
          commands: ["broken"],
          versionArgs: ["--version"],
          capabilities: ["用途"],
          tasks: ["任务"],
          methods: ["broken run"],
          alternatives: ["替代"],
        },
        {
          id: "flatpak",
          name: "Flatpak",
          kind: "app",
          capabilities: ["装软件"],
          tasks: ["安装应用"],
          methods: ["flatpak install"],
          alternatives: ["apt"],
        },
      ],
      env: { PATH: dir, PATHEXT: ".EXE" },
      platform: "win32",
      runVersion: async (commandPath) => {
        if (commandPath.toLowerCase().endsWith("broken.exe")) {
          throw new Error("spawn EACCES");
        }

        return "1.0.0";
      },
    });

    assert.deepEqual(
      result.items.map((item) => item.id),
      ["ok"],
    );
  });

  it("includeUncallable 保留目录内的不可调用条目", async () => {
    const result = await scan({
      catalog: [
        {
          id: "ghost",
          name: "Ghost",
          kind: "cli",
          commands: ["ghost"],
          versionArgs: ["--version"],
          capabilities: ["隐形"],
          tasks: ["执行示例任务"],
          methods: ["ghost run"],
          alternatives: ["改用 curl"],
        },
      ],
      env: { PATH: "" },
      platform: "win32",
      includeUncallable: true,
    });

    assert.deepEqual(
      result.items.map((item) => item.id),
      ["ghost"],
    );
  });

  it("includeAll 追加注册表里未收录的程序，并排除已覆盖软件", async () => {
    const dir = await createTempDir();
    const appDir = path.join(dir, "Steam");
    const exePath = path.join(appDir, "steam.exe");
    await mkdir(appDir, { recursive: true });
    await writeFile(exePath, "", "utf8");

    const result = await scan({
      catalog: [
        {
          id: "steam",
          name: "Steam",
          kind: "app",
          windowsDisplayNames: ["Steam"],
          windowsExeNames: ["steam.exe"],
          capabilities: ["启动游戏"],
          tasks: ["启动游戏"],
          methods: ["start steam://open/library"],
          alternatives: ["Steam Web API"],
        },
      ],
      env: { PATH: "" },
      platform: "win32",
      includeAll: true,
      readWindowsApps: async () => [
        {
          displayName: "Steam",
          displayVersion: "2.10.91.91",
          installLocation: appDir,
          displayIcon: path.join(appDir, "uninstall.exe"),
        },
        {
          displayName: "Foo App",
          displayVersion: "1.2.3",
          publisher: "Foo Inc.",
          installLocation: dir,
        },
        {
          displayName: "Bar",
        },
      ],
    });

    const names = result.items.map((item) => item.name);
    assert.deepEqual(names, ["Steam", "Bar", "Foo App"]);

    const foo = result.items.find((item) => item.name === "Foo App")!;
    assert.equal(foo.kind, "program");
    assert.equal(foo.available, true);
    assert.equal(foo.callable, false);
    assert.equal(foo.version, "1.2.3");
    assert.equal(foo.publisher, "Foo Inc.");
    assertSamePath(foo.path, dir);
    assert.deepEqual(foo.capabilities, []);
    assert.deepEqual(foo.tasks, []);
    assert.deepEqual(foo.methods, []);
    assert.match(foo.alternatives[0]!, /未收录调用方式/);
    assert.deepEqual(foo.connection, {
      status: "skipped",
      reason: "未收录调用方式",
    });

    const bar = result.items.find((item) => item.name === "Bar")!;
    assert.equal(bar.path, undefined);
    assert.equal(bar.version, undefined);
  });
});

describe("formatScanReport", () => {
  it("分组展示可调用、连接失败与未安装软件", () => {
    const report = formatScanReport({
      scannedAt: "2026-12-01T02:00:00.000Z",
      items: [
        {
          id: "git",
          name: "Git",
          kind: "cli",
          available: true,
          installed: true,
          probeable: true,
          automationSupported: false,
          executorRegistered: false,
          actions: [],
          callable: true,
          version: "2.45.1",
          path: "C:\\Git\\cmd\\git.exe",
          capabilities: ["版本控制"],
          tasks: ["查看改动"],
          methods: ["git status"],
          alternatives: ["安装 Git"],
          connection: { status: "ok" },
        },
        {
          id: "docker",
          name: "Docker",
          kind: "cli",
          available: true,
          installed: true,
          probeable: true,
          automationSupported: false,
          executorRegistered: false,
          actions: [],
          callable: true,
          path: "C:\\Docker\\docker.exe",
          capabilities: ["容器"],
          tasks: ["查看容器"],
          methods: ["docker ps"],
          alternatives: ["用本机进程"],
          connection: {
            status: "failed",
            error: "connect ECONNREFUSED",
            hints: ["需要确认 Docker Desktop 已启动"],
          },
        },
        {
          id: "pandoc",
          name: "Pandoc",
          kind: "cli",
          available: false,
          installed: false,
          probeable: true,
          automationSupported: false,
          executorRegistered: false,
          actions: [],
          callable: false,
          capabilities: ["文档转换"],
          tasks: ["转换文档"],
          methods: ["pandoc a.md -o a.docx"],
          alternatives: ["用 Office COM"],
          connection: { status: "skipped", reason: "未安装" },
        },
        {
          id: "steam",
          name: "Steam",
          kind: "app",
          available: true,
          installed: true,
          probeable: false,
          automationSupported: false,
          executorRegistered: false,
          actions: [],
          callable: false,
          version: "2.10.91.91",
          path: "D:\\Steam\\steam.exe",
          capabilities: ["启动游戏"],
          tasks: ["启动游戏"],
          methods: ["start steam://open/library"],
          alternatives: ["Steam Web API"],
          connection: {
            status: "skipped",
            reason: "仅桌面 GUI，没有可用的命令行或脚本入口",
          },
        },
      ],
    });

    assert.match(report, /检测到 1 个可调用软件/);
    assert.match(report, /另有 1 个已安装但仅 GUI/);
    assert.match(report, /1 个已安装但连接失败/);
    assert.match(report, /1 个未安装/);
    assert.match(report, /\[可用\] Git 2\.45\.1/);
    assert.match(report, /可执行任务：查看改动/);
    assert.match(report, /可执行任务：启动游戏/);
    assert.match(report, /调用方式：git status/);
    assert.match(report, /已安装但仅 GUI/);
    assert.match(report, /\[仅 GUI\] Steam 2\.10\.91\.91/);
    assert.match(report, /启动\/自动化方式：start steam:\/\/open\/library/);
    assert.match(report, /已安装但连接失败：/);
    assert.match(report, /需要确认 Docker Desktop 已启动/);
    assert.match(report, /\[未安装\] Pandoc/);
    assert.match(report, /替代方案：\n {6}- 用 Office COM/);
  });

  it("分组展示未收录调用方式的其他已安装软件", () => {
    const report = formatScanReport({
      scannedAt: "2026-12-01T02:00:00.000Z",
      items: [
        {
          id: "installed:1",
          name: "Foo App",
          kind: "program",
          available: true,
          installed: true,
          probeable: false,
          automationSupported: false,
          executorRegistered: false,
          actions: [],
          callable: false,
          version: "1.2.3",
          publisher: "Foo Inc.",
          path: "D:\\Foo",
          capabilities: [],
          tasks: [],
          methods: [],
          alternatives: ["未收录调用方式；可在软件界面操作，或补充到 software-scanner 目录"],
          connection: { status: "skipped", reason: "未收录调用方式" },
        },
      ],
    });

    assert.match(report, /1 个其他已安装软件未收录调用方式/);
    assert.match(report, /其他已安装软件（未收录调用方式）：/);
    assert.match(report, /\[未收录\] Foo App 1\.2\.3（D:\\Foo）/);
    assert.match(report, /发布者：Foo Inc\./);
    assert.match(report, /软件功能：未收录/);
  });
});
