import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWebConsoleService } from "../src/runtime/web-console-service.js";
import type { RuntimeComponents } from "../src/runtime/create-runtime.js";
import { ControlPlaneService } from "../src/control-plane/control-plane-service.js";
import type { ControlAuditEntry } from "../src/control-plane/audit.js";
import { IndividualService } from "../src/application/individual-service.js";
import { LifeEngineService } from "../src/application/life-engine-service.js";
import { WebExplorerService } from "../src/application/web-explorer-service.js";
import { ExecutionControlService } from "../src/application/execution-control-service.js";
import {
  ExecutionPausedError,
  createExecutionControlState,
  type ExecutionControlState,
} from "../src/domain/execution-control.js";
import { FileHomeSpace } from "../src/adapters/persistence/file-home-space.js";
import { FileLifeStore } from "../src/adapters/persistence/file-life-store.js";
import {
  FileIndividualStateStore,
  FilePersonalityAuditStore,
} from "../src/adapters/persistence/file-individual-store.js";

/** 测试期间的临时数据目录。 */
const tempDirs: string[] = [];

/** 创建一个带 steward 目录的临时数据目录。 */
function makeDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kotana-web-console-"));
  mkdirSync(join(dir, "steward"), { recursive: true });
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Provider 的脱敏视图。 */
const providerView = {
  provider: "deepseek",
  model: "deepseek-chat",
  baseUrl: "https://api.example.com",
  timeoutMs: 30000,
  hasApiKey: true,
  maxRetries: 2,
  rateLimitMaxRequests: 0,
  rateLimitWindowMs: 0,
};

/** 一份最小的运行状态。 */
const runtimeState = {
  mode: { id: "mode-1", mode: "leisure" as const, changedAt: "2026-01-01T00:00:00.000Z" },
  tasks: [],
  updatedAt: "2026-01-01T00:00:00.000Z",
};

/** 一份最小的分析报告。 */
const insightReport = {
  from: 0,
  to: 1,
  analysis: {
    from: 0,
    to: 1,
    spanMs: 1,
    activeMs: 1,
    idleMs: 0,
    unrecordedMs: 0,
    switches: 0,
    clickCount: 0,
    apps: [],
    searches: [],
    gaps: [],
  },
  text: "今天的采集摘要",
};

/** 一份最小的采集器状态。 */
const collectorStatus = {
  running: true,
  paused: false,
  dataDir: "D:/collector",
  dbPath: "D:/collector/data.db",
  todayTotal: 1,
  totalEvents: 2,
};

/** 一份最小的软件扫描结果。 */
const softwareResult = {
  schemaVersion: 1 as const,
  scannedAt: "2026-01-01T00:00:00.000Z",
  platform: "win32",
  items: [],
};

/** 构造一个只带只读方法所需字段的假 Runtime。 */
function fakeRuntime(dataDir: string): {
  runtime: RuntimeComponents;
  facade: Record<string, ReturnType<typeof vi.fn>>;
  dispatchService: {
    list: ReturnType<typeof vi.fn>;
    status: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
    retry: ReturnType<typeof vi.fn>;
  };
  softwareScanner: { scan: ReturnType<typeof vi.fn> };
  insightSource: { daily: ReturnType<typeof vi.fn>; range: ReturnType<typeof vi.fn> };
  sessionService: {
    activeSessionId: ReturnType<typeof vi.fn>;
    activate: ReturnType<typeof vi.fn>;
  };
  approvalService: {
    list: ReturnType<typeof vi.fn>;
    respond: ReturnType<typeof vi.fn>;
  };
  capabilitiesService: { get: ReturnType<typeof vi.fn> };
  memoryService: {
    update: ReturnType<typeof vi.fn>;
    archive: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
    exportAll: ReturnType<typeof vi.fn>;
  };
  personaService: {
    get: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    reset: ReturnType<typeof vi.fn>;
  };
  proactiveService: {
    status: ReturnType<typeof vi.fn>;
    configure: ReturnType<typeof vi.fn>;
    triggerNow: ReturnType<typeof vi.fn>;
  };
  activityContext: {
    getDigest: ReturnType<typeof vi.fn>;
    syncDailyMemory: ReturnType<typeof vi.fn>;
  };
  dataManagementService: {
    createBackup: ReturnType<typeof vi.fn>;
    inspectBackup: ReturnType<typeof vi.fn>;
    restoreBackup: ReturnType<typeof vi.fn>;
    previewClear: ReturnType<typeof vi.fn>;
    clearLocalData: ReturnType<typeof vi.fn>;
  };
  storageHealthService: {
    inspect: ReturnType<typeof vi.fn>;
    clearLogs: ReturnType<typeof vi.fn>;
  };
  selfCheckService: {
    readLast: ReturnType<typeof vi.fn>;
    run: ReturnType<typeof vi.fn>;
  };
  diagnosticsService: {
    preview: ReturnType<typeof vi.fn>;
    export: ReturnType<typeof vi.fn>;
  };
  controlPlane: ControlPlaneService;
  auditEntries: ControlAuditEntry[];
} {
  const facade = {
    getProviderConfig: vi.fn(() => providerView),
    getSession: vi.fn(async () => null),
    listSessions: vi.fn(async () => []),
    getMemory: vi.fn(async () => null),
    listMemories: vi.fn(async () => []),
    searchMemories: vi.fn(async () => []),
    getState: vi.fn(async () => runtimeState),
    getTask: vi.fn(async () => ({ id: "task-1" })),
    listTasks: vi.fn(async () => []),
    queryLogs: vi.fn(async () => []),
  };
  const insightSource = {
    daily: vi.fn(async () => insightReport),
    range: vi.fn(async () => insightReport),
  };
  const softwareScanner = { scan: vi.fn(async () => softwareResult) };
  const dispatchService = {
    list: vi.fn(async () => []),
    status: vi.fn(async () => null),
    cancel: vi.fn(async () => ({ canceled: true })),
    retry: vi.fn(async () => ({ id: "dispatch-retry" })),
  };
  const sessionService = {
    activeSessionId: vi.fn(async () => "kotana-companion"),
    activate: vi.fn(async (sessionId: string) => ({
      id: sessionId,
      status: "active",
      messages: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    })),
  };
  const approvalService = {
    list: vi.fn(() => []),
    respond: vi.fn(async (id: string, approved: boolean) => ({
      ok: true,
      status: approved ? "approved" : "rejected",
      request: { schemaVersion: 1, id, status: approved ? "approved" : "rejected" },
    })),
  };
  const capabilitiesView = {
    schemaVersion: 1 as const,
    scannedAt: "2026-01-01T00:00:00.000Z",
    self: { id: "kotana", name: "Kotana 自身", capabilities: [] },
    executors: [],
    rules: [],
    examples: [],
    software: { scanned: true, callableCount: 0 },
  };
  const capabilitiesService = { get: vi.fn(async () => capabilitiesView) };
  const memory = {
    id: "memory-1",
    type: "fact" as const,
    content: "用户常住上海",
    status: "active" as const,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const memoryService = {
    update: vi.fn(async () => ({ ...memory, content: "用户搬到杭州" })),
    archive: vi.fn(async () => ({ ...memory, status: "archived" })),
    delete: vi.fn(async () => true),
    exportAll: vi.fn(async () => '{"schemaVersion":1,"count":1}'),
  };
  const persona = {
    name: "大肥鱼",
    summary: "本地管家",
    description: "温和",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const personaService = {
    get: vi.fn(async () => persona),
    update: vi.fn(async () => ({ ...persona, name: "小肥鱼" })),
    reset: vi.fn(async () => persona),
  };
  const proactiveSettings = { enabled: false, intervalMinutes: 120 };
  const proactiveService = {
    status: vi.fn(async () => ({ settings: proactiveSettings, running: false })),
    configure: vi.fn(async () => ({
      settings: { ...proactiveSettings, enabled: true },
      running: true,
    })),
    triggerNow: vi.fn(async () => "今天也别忘了喝水。"),
  };
  const activityContext = {
    getDigest: vi.fn(async () => "活跃约 30 分钟。"),
    syncDailyMemory: vi.fn(async () => undefined),
  };
  const dataManagementService = {
    createBackup: vi.fn(async (input: { outputPath?: string }) => ({
      archivePath: input.outputPath ?? "D:/data/backups/archive.json",
      fileCount: 1,
      totalBytes: 10,
      excluded: [],
      skipped: [],
      createdAt: "2026-01-01T00:00:00.000Z",
    })),
    inspectBackup: vi.fn(async (input: { archivePath: string }) => ({
      compatible: true,
      archivePath: input.archivePath,
      manifest: {
        format: "kotana-backup",
        schemaVersion: 1,
        dataSchemaVersion: 1,
        appVersion: "0.1.0",
        createdAt: "2026-01-01T00:00:00.000Z",
        fileCount: 1,
        totalBytes: 10,
        checksum: "checksum",
        excluded: [],
        skipped: [],
      },
      conflicts: [],
    })),
    restoreBackup: vi.fn(
      async (input: { archivePath: string; strategy?: "merge" | "overwrite" }) => ({
        archivePath: input.archivePath,
        strategy: input.strategy ?? "overwrite",
        restored: [],
        merged: [],
        skipped: [],
        autoBackupPath: null,
      }),
    ),
    previewClear: vi.fn(async () => ({
      entries: [
        {
          id: "sessions",
          label: "会话",
          path: "sessions",
          exists: true,
          fileCount: 1,
          totalBytes: 10,
        },
      ],
      kept: [],
    })),
    clearLocalData: vi.fn(async () => ({ deleted: [], kept: [] })),
  };
  const auditEntries: ControlAuditEntry[] = [];
  const controlPlane = new ControlPlaneService({
    audit: {
      append: async (entry) => {
        auditEntries.push(entry);
      },
      readAll: async () => [...auditEntries],
    },
  });
  const selfCheckResult = {
    schemaVersion: 1,
    type: "self-check",
    checkedAt: "2026-01-01T00:00:00.000Z",
    overall: "pass",
    blocking: false,
    checks: [],
  };
  const diagnosticsPreview = {
    schemaVersion: 1,
    format: "kotana-diagnostics",
    generatedAt: "2026-01-01T00:00:00.000Z",
    range: { days: 1, from: "x", to: "y" },
    entries: [],
    excluded: [],
    totalBytes: 0,
    estimatedZipBytes: 512,
    maxBytes: 1024,
  };
  const selfCheckService = {
    readLast: vi.fn(async () => selfCheckResult),
    run: vi.fn(async () => selfCheckResult),
  };
  const diagnosticsService = {
    preview: vi.fn(async () => diagnosticsPreview),
    export: vi.fn(async () => ({
      ...diagnosticsPreview,
      archivePath: "D:/diag.zip",
      bytes: 100,
      createdAt: "2026-01-01T00:00:00.000Z",
      manifest: {},
    })),
  };
  const runtime = {
    config: { dataDir },
    facade,
    selfCheckService,
    diagnosticsService,
    insightSource,
    activityCollector: { status: vi.fn(async () => collectorStatus) },
    softwareScanner,
    dispatchService,
    sessionService,
    approvalService,
    capabilitiesService,
    memoryService,
    personaService,
    proactiveService,
    activityContext,
    dataManagementService,
    storageHealthService: {
      inspect: vi.fn(async () => ({
        schemaVersion: 1,
        checkedAt: "2026-12-27T08:00:00.000Z",
        status: "ok",
        thresholds: { maxFileBytes: 1024, maxFileLines: 100, maxTotalBytes: 4096, maxTotalLines: 400 },
        totalBytes: 0, totalLines: 0, totalExceeded: false, totalReasons: [], entries: [], exceededIds: [], summary: "ok",
      })),
      clearLogs: vi.fn(async (ids: readonly string[]) => ({
        clearedIds: ids, freedBytes: 120, clearedLines: 5,
        report: {
          schemaVersion: 1, checkedAt: "2026-12-27T08:00:00.000Z", status: "ok",
          thresholds: { maxFileBytes: 1024, maxFileLines: 100, maxTotalBytes: 4096, maxTotalLines: 400 },
          totalBytes: 0, totalLines: 0, totalExceeded: false, totalReasons: [], entries: [], exceededIds: [], summary: "ok",
        },
      })),
    },
    notifyWatchChange: vi.fn(),
    individualService: new IndividualService({
      stateStore: new FileIndividualStateStore({ dataDir }),
      auditStore: new FilePersonalityAuditStore({ dataDir }),
      heartbeatIntervalMs: 0,
    }),
    controlPlane,
  } as unknown as RuntimeComponents;

  return {
    runtime,
    facade,
    dispatchService,
    softwareScanner,
    insightSource,
    sessionService,
    approvalService,
    capabilitiesService,
    memoryService,
    personaService,
    proactiveService,
    activityContext,
    dataManagementService,
    storageHealthService: (runtime as unknown as { storageHealthService: { inspect: ReturnType<typeof vi.fn>; clearLogs: ReturnType<typeof vi.fn> } }).storageHealthService,
    selfCheckService,
    diagnosticsService,
    controlPlane,
    auditEntries,
  };
}

describe("createWebConsoleService", () => {
  it("拒绝白名单外的方法", async () => {
    const { runtime } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await expect(service.handle("chat.start", null)).rejects.toThrow(
      "主界面不支持请求：chat.start",
    );
  });

  it("备份、恢复与清除请求交给 data-backup 服务", async () => {
    const { runtime, dataManagementService } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await expect(
      service.handle("backup.create", { outputPath: "D:/b.json" }),
    ).resolves.toMatchObject({ archivePath: "D:/b.json" });
    expect(dataManagementService.createBackup).toHaveBeenCalledWith({
      outputPath: "D:/b.json",
    });

    await expect(
      service.handle("backup.inspect", { archivePath: "D:/b.json" }),
    ).resolves.toMatchObject({ compatible: true });
    await expect(
      service.handle("backup.restore", {
        archivePath: "D:/b.json",
        strategy: "merge",
        confirm: true,
      }),
    ).resolves.toMatchObject({ strategy: "merge" });
    expect(dataManagementService.restoreBackup).toHaveBeenCalledWith({
      archivePath: "D:/b.json",
      strategy: "merge",
    });

    await expect(service.handle("data.clear.preview", null)).resolves.toMatchObject(
      { entries: expect.any(Array) },
    );
    await expect(
      service.handle("data.clear", { confirmation: "DELETE" }),
    ).resolves.toBeTruthy();
    expect(dataManagementService.clearLocalData).toHaveBeenCalledWith({
      confirmation: "DELETE",
    });
  });

  it("备份口令传给服务但不写入审计", async () => {
    const { runtime, dataManagementService, auditEntries } =
      fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);
    const passphrase = "audit-secret-passphrase";

    await service.handle("backup.create", {
      outputPath: "D:/b.json",
      passphrase,
    });
    await service.handle("backup.inspect", {
      archivePath: "D:/b.json",
      passphrase,
    });
    await service.handle("backup.restore", {
      archivePath: "D:/b.json",
      strategy: "overwrite",
      confirm: true,
      passphrase,
    });

    expect(dataManagementService.createBackup).toHaveBeenCalledWith({
      outputPath: "D:/b.json",
      passphrase,
    });
    expect(dataManagementService.inspectBackup).toHaveBeenCalledWith({
      archivePath: "D:/b.json",
      passphrase,
    });
    expect(dataManagementService.restoreBackup).toHaveBeenCalledWith({
      archivePath: "D:/b.json",
      strategy: "overwrite",
      passphrase,
    });

    const auditText = JSON.stringify(auditEntries);
    expect(auditText).not.toContain(passphrase);
    expect(auditText).toContain("[REDACTED]");
  });

  it("自检与诊断包请求路由到 runtime-doctor 服务", async () => {
    const { runtime, selfCheckService, diagnosticsService } = fakeRuntime(
      makeDataDir(),
    );
    const service = createWebConsoleService(runtime);

    await expect(service.handle("doctor.selfcheck.get", null)).resolves.toMatchObject(
      { type: "self-check" },
    );
    await expect(service.handle("doctor.selfcheck.run", null)).resolves.toMatchObject(
      { overall: "pass" },
    );
    await expect(
      service.handle("doctor.diagnostics.preview", { days: 1 }),
    ).resolves.toMatchObject({ schemaVersion: 1 });
    await expect(
      service.handle("doctor.diagnostics.export", { days: 1 }),
    ).resolves.toMatchObject({ archivePath: "D:/diag.zip" });

    expect(selfCheckService.run).toHaveBeenCalledTimes(1);
    expect(diagnosticsService.preview).toHaveBeenCalledWith({ days: 1 });
    expect(diagnosticsService.export).toHaveBeenCalledWith({ days: 1 });
  });

  it("chat.send 交给共享消息处理并返回回复", async () => {
    const { runtime } = fakeRuntime(makeDataDir());
    const handleMessage = vi.fn(async () => "好的");
    const service = createWebConsoleService(runtime, { handleMessage });

    await expect(service.handle("chat.send", { text: "你好" })).resolves.toEqual({
      text: "好的",
      dispatch: null,
      error: null,
      memoryWritten: [],
    });
    expect(handleMessage).toHaveBeenCalledWith("你好");
  });

  it("chat.send 把本轮派活记录带回主界面", async () => {
    const { runtime } = fakeRuntime(makeDataDir());
    const dispatch = {
      id: "dispatch-1",
      status: "completed",
      text: "打开谷歌浏览器",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:01.000Z",
      events: [],
    } as const;
    const handleMessage = vi.fn(async () => ({ text: "已打开", dispatch }));
    const service = createWebConsoleService(runtime, { handleMessage });

    await expect(service.handle("chat.send", { text: "打开谷歌浏览器" })).resolves.toEqual({
      text: "已打开",
      dispatch,
      error: null,
      memoryWritten: [],
    });
  });

  it("chat.send 把本轮写入的记忆提示带回主界面", async () => {
    const { runtime } = fakeRuntime(makeDataDir());
    const memoryWritten = [
      {
        id: "memory-1",
        type: "event" as const,
        content: "派活「打开计算器」已完成",
      },
    ];
    const handleMessage = vi.fn(async () => ({
      text: "已打开",
      dispatch: null,
      error: null,
      memoryWritten,
    }));
    const service = createWebConsoleService(runtime, { handleMessage });

    await expect(service.handle("chat.send", { text: "打开计算器" })).resolves.toEqual({
      text: "已打开",
      dispatch: null,
      error: null,
      memoryWritten,
    });
  });

  it("dispatch.list 读取派活记录而不是只读验收报告", async () => {
    const { runtime, dispatchService } = fakeRuntime(makeDataDir());
    const records = [
      { id: "dispatch-1", status: "completed", text: "打开谷歌浏览器" },
    ];
    dispatchService.list.mockResolvedValue(records);
    const service = createWebConsoleService(runtime);

    await expect(service.handle("dispatch.list", { limit: 5 })).resolves.toBe(records);
    expect(dispatchService.list).toHaveBeenCalledWith(5);
  });

  it("dispatch.get、dispatch.cancel 与 dispatch.retry 转发到派活服务", async () => {
    const { runtime, dispatchService } = fakeRuntime(makeDataDir());
    const record = { id: "dispatch-1", status: "running", text: "跑长任务" };
    dispatchService.status.mockResolvedValue(record);
    const service = createWebConsoleService(runtime);

    await expect(service.handle("dispatch.get", { id: "dispatch-1" })).resolves.toBe(
      record,
    );
    await expect(
      service.handle("dispatch.cancel", { id: "dispatch-1", confirm: true }),
    ).resolves.toEqual({ canceled: true });
    await expect(
      service.handle("dispatch.retry", { id: "dispatch-1", confirm: true }),
    ).resolves.toBe(record);

    expect(dispatchService.cancel).toHaveBeenCalledWith("dispatch-1");
    expect(dispatchService.retry).toHaveBeenCalledWith("dispatch-1");
    expect(dispatchService.status).toHaveBeenCalledWith("dispatch-retry");
  });

  it("approval.list 返回所有渠道的 pending，approval.respond 以 Web 身份答复", async () => {
    const { runtime, approvalService } = fakeRuntime(makeDataDir());
    const pending = {
      schemaVersion: 1 as const,
      id: "approval-1",
      origin: "qq" as const,
      title: "桌面写操作：desktop_click",
      detail: "{}",
      risk: "write" as const,
      createdAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-01T00:02:00.000Z",
      status: "pending" as const,
    };
    approvalService.list.mockReturnValue([pending]);
    const service = createWebConsoleService(runtime);

    await expect(service.handle("approval.list", null)).resolves.toEqual([pending]);
    await expect(
      service.handle("approval.respond", { id: "approval-1", approved: true }),
    ).resolves.toMatchObject({ ok: true, status: "approved" });
    expect(approvalService.respond).toHaveBeenCalledWith("approval-1", true, {
      origin: "web",
    });
  });

  it("approval.respond 缺少布尔答复时返回可读错误", async () => {
    const { runtime } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await expect(
      service.handle("approval.respond", { id: "approval-1", approved: "yes" }),
    ).rejects.toThrow("approved 必须是布尔值");
  });

  it("未接入消息处理时拒绝 chat.send", async () => {
    const { runtime } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await expect(service.handle("chat.send", { text: "你好" })).rejects.toThrow(
      "主界面未接入消息处理",
    );
  });

  it("返回 Provider 的脱敏视图与当前活动会话", async () => {
    const { runtime } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await expect(service.handle("metadata.get", null)).resolves.toEqual({
      provider: providerView,
      activeSessionId: "kotana-companion",
      embedding: { enabled: false, model: null, error: null },
    });
  });

  it("session.activate 切换活动会话并返回目标会话", async () => {
    const { runtime, sessionService } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await expect(
      service.handle("session.activate", { sessionId: "session-2" }),
    ).resolves.toMatchObject({ id: "session-2", status: "active" });
    expect(sessionService.activate).toHaveBeenCalledWith("session-2");
  });

  it("把任务与日志查询转给 Runtime 门面", async () => {
    const { runtime, facade } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await service.handle("task.list", null);
    await service.handle("logs.query", { runId: "run-1" });

    expect(facade.listTasks).toHaveBeenCalledOnce();
    expect(facade.queryLogs).toHaveBeenCalledWith({ runId: "run-1" });
  });

  it("insight.daily 接受空 payload 并按今天计算", async () => {
    const { runtime, insightSource } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await expect(service.handle("insight.daily", null)).resolves.toBe(insightReport);
    expect(insightSource.daily).toHaveBeenCalledOnce();
  });

  it("capabilities.get 返回能力分工视图", async () => {
    const { runtime, capabilitiesService } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    const result = await service.handle("capabilities.get", null);

    expect(result).toMatchObject({
      schemaVersion: 1,
      self: { id: "kotana" },
      software: { scanned: true },
    });
    expect(capabilitiesService.get).toHaveBeenCalledOnce();
  });

  it("缓存软件扫描结果", async () => {
    const { runtime, softwareScanner } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await expect(service.handle("software.list", null)).resolves.toBeNull();
    await expect(service.handle("software.scan", { includeAll: true })).resolves.toBe(
      softwareResult,
    );
    await expect(service.handle("software.list", null)).resolves.toBe(softwareResult);
    expect(softwareScanner.scan).toHaveBeenCalledWith({ includeAll: true });
  });

  it("读取派发记录并按最新在前返回", async () => {
    const dataDir = makeDataDir();
    writeFileSync(
      join(dataDir, "steward", "dispatches.jsonl"),
      [
        JSON.stringify({ at: "2026-01-01T00:00:00.000Z", report: { id: 1 } }),
        "不是 JSON 的坏行",
        JSON.stringify({ at: "2026-01-02T00:00:00.000Z", report: { id: 2 } }),
      ].join("\n"),
    );
    const { runtime } = fakeRuntime(dataDir);
    const service = createWebConsoleService(runtime);

    await expect(service.handle("steward.history", null)).resolves.toEqual([
      { at: "2026-01-02T00:00:00.000Z", report: { id: 2 } },
      { at: "2026-01-01T00:00:00.000Z", report: { id: 1 } },
    ]);
  });

  it("memory.update / archive / delete / export 转发到记忆服务", async () => {
    const { runtime, memoryService } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await service.handle("memory.update", {
      id: "memory-1",
      content: "用户搬到杭州",
      type: "fact",
      tags: ["地点"],
    });
    expect(memoryService.update).toHaveBeenCalledWith("memory-1", {
      content: "用户搬到杭州",
      type: "fact",
      tags: ["地点"],
    });

    await expect(service.handle("memory.archive", { id: "memory-1" })).resolves.toMatchObject({
      status: "archived",
    });
    await expect(service.handle("memory.delete", { id: "memory-1" })).resolves.toBe(true);
    await expect(service.handle("memory.export", null)).resolves.toContain("schemaVersion");
  });

  it("memory.update 拒绝未知分类", async () => {
    const { runtime } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await expect(
      service.handle("memory.update", { id: "memory-1", type: "unknown" }),
    ).rejects.toThrow("type 必须是");
  });

  it("persona / proactive / activity 方法有真实调用方", async () => {
    const { runtime, personaService, proactiveService, activityContext } =
      fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await expect(service.handle("persona.get", null)).resolves.toMatchObject({
      name: "大肥鱼",
    });
    await service.handle("persona.update", { name: "小肥鱼" });
    expect(personaService.update).toHaveBeenCalledWith({ name: "小肥鱼" });

    await expect(service.handle("proactive.update", { enabled: true })).resolves.toMatchObject({
      settings: { enabled: true },
    });
    expect(proactiveService.configure).toHaveBeenCalledWith({ enabled: true });
    await expect(service.handle("proactive.trigger", null)).resolves.toEqual({
      text: "今天也别忘了喝水。",
    });

    await expect(service.handle("activity.digest", null)).resolves.toEqual({
      digest: "活跃约 30 分钟。",
    });
    await expect(service.handle("activity.remember", null)).resolves.toEqual({
      ok: true,
    });
    expect(activityContext.syncDailyMemory).toHaveBeenCalled();
  });

  it("写方法经控制面留下审计，读方法不写审计", async () => {
    const { runtime, auditEntries } = fakeRuntime(makeDataDir());
    const handleMessage = vi.fn(async () => "好的");
    const service = createWebConsoleService(runtime, { handleMessage });

    await service.handle("metadata.get", null);
    expect(auditEntries).toHaveLength(0);

    await service.handle("chat.send", { text: "你好" });
    await service.handle("memory.archive", { id: "memory-1" });

    expect(auditEntries.map((entry) => entry.method)).toEqual([
      "chat.send",
      "memory.archive",
    ]);
    expect(auditEntries.every((entry) => entry.source === "web-console")).toBe(true);
    expect(auditEntries.every((entry) => entry.outcome === "ok")).toBe(true);
    expect(auditEntries.every((entry) => entry.durationMs >= 0)).toBe(true);
  });

  it("危险方法缺少确认时拒绝并写审计", async () => {
    const { runtime, auditEntries } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await expect(
      service.handle("dispatch.cancel", { id: "dispatch-1" }),
    ).rejects.toThrow("confirm=true");
    await expect(
      service.handle("data.clear", {}),
    ).rejects.toThrow('confirmation="DELETE"');

    expect(auditEntries.map((entry) => entry.outcome)).toEqual([
      "confirmation-required",
      "confirmation-required",
    ]);
    expect(auditEntries.every((entry) => entry.risk === "dangerous")).toBe(true);
  });

  it("只读审计查询与导出复用控制面存储", async () => {
    const { runtime } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await service.handle("memory.archive", { id: "memory-1" });
    const queried = (await service.handle("audit.query", {
      limit: 10,
    })) as readonly { readonly method: string }[];

    expect(queried.map((entry) => entry.method)).toEqual(["memory.archive"]);

    const exported = (await service.handle("audit.export", {
      limit: 10,
    })) as { readonly count: number };

    expect(exported.count).toBe(1);
  });

  it("storage.health.get 与 storage.logs.clear 受控制面确认保护并转发到服务", async () => {
    const { runtime, storageHealthService, auditEntries } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await expect(service.handle("storage.health.get", null)).resolves.toMatchObject({ schemaVersion: 1, status: "ok" });
    expect(storageHealthService.inspect).toHaveBeenCalledTimes(1);

    await expect(service.handle("storage.logs.clear", { ids: ["dispatch-steps"] })).rejects.toThrow("confirm=true");
    expect(auditEntries.at(-1)?.outcome).toBe("confirmation-required");

    await expect(service.handle("storage.logs.clear", { ids: ["dispatch-steps"], confirm: true })).resolves.toMatchObject({ clearedIds: ["dispatch-steps"], clearedLines: 5 });
    expect(storageHealthService.clearLogs).toHaveBeenCalledWith(["dispatch-steps"]);
  });

  it("pet.get 与 pet.update 经控制面白名单透传 layerMode", async () => {
    const { runtime, auditEntries } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    const initial = (await service.handle("pet.get", {})) as { settings: { layerMode: string } };
    expect(initial.settings.layerMode).toBe("topmost");

    const updated = (await service.handle("pet.update", { layerMode: "bottom" })) as { settings: { layerMode: string } };
    expect(updated.settings.layerMode).toBe("bottom");
    expect(auditEntries.map((entry) => entry.method)).toEqual(["pet.update"]);
  });

  it("Stage 1：individual.* 读写接口、硬上限拦截与回滚二次确认", async () => {
    const { runtime, auditEntries } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    const initial = (await service.handle("individual.get", null)) as {
      state: { identity: { individualId: string; name: string | null; originMode: string } };
    };
    expect(initial.state.identity.name).toBeNull();
    expect(initial.state.identity.originMode).toBe("fresh_birth");

    await service.handle("individual.name.set", { name: "星川", reason: "主界面命名" });
    await service.handle("individual.style.update", {
      sentenceLength: "balanced",
      directness: 0.7,
    });
    const afterTemplate = (await service.handle("individual.template.apply", {
      template: "legacy_dafeiyu",
    })) as { identity: { individualId: string; originMode: string } };
    expect(afterTemplate.identity.individualId).toBe(initial.state.identity.individualId);
    expect(afterTemplate.identity.originMode).toBe("legacy_dafeiyu");

    await expect(
      service.handle("individual.personality.evolve", {
        reason: "无证据",
        evidenceIds: [],
        deltas: { curiosity: 0.01 },
      }),
    ).rejects.toThrow("evidenceIds");

    const evolved = (await service.handle("individual.personality.evolve", {
      reason: "授权微调",
      evidenceIds: ["exp-web-1"],
      deltas: { curiosity: 0.02 },
    })) as { audit: { changeId: string } };

    const audits = (await service.handle("individual.audit.list", {
      limit: 10,
    })) as readonly { changeId: string }[];
    expect(audits).toHaveLength(1);

    await expect(
      service.handle("individual.personality.rollback", {
        targetChangeId: evolved.audit.changeId,
        reason: "未确认回滚",
      }),
    ).rejects.toThrow("confirm=true");
    expect(auditEntries.at(-1)?.outcome).toBe("confirmation-required");

    await expect(
      service.handle("individual.personality.rollback", {
        targetChangeId: evolved.audit.changeId,
        reason: "确认回滚",
        confirm: true,
      }),
    ).resolves.toMatchObject({ audit: { kind: "rollback" } });
  });

  it("Stage 5.2：life.home.read 只读预览、截断、非文本识别与路径穿越拦截", async () => {
    const dataDir = makeDataDir();
    const homeSpace = new FileHomeSpace({ dataDir });
    await homeSpace.ensureLayout();
    await homeSpace.writeNoteFile({
      subdir: "Notes",
      fileName: "hello.md",
      content: "# 你好\n这是一条真实阅读笔记。",
    });
    await homeSpace.writeNoteFile({
      subdir: "Works",
      fileName: "long.txt",
      content: "甲".repeat(2_000),
    });
    mkdirSync(join(dataDir, "home", "Pictures"), { recursive: true });
    writeFileSync(
      join(dataDir, "home", "Pictures", "demo.png"),
      Buffer.from([137, 80, 78, 71]),
    );
    writeFileSync(join(dataDir, "secret.txt"), "top-secret", "utf8");

    const { runtime } = fakeRuntime(dataDir);
    const lifeEngine = new LifeEngineService({
      lifeStore: new FileLifeStore({ dataDir }),
      homeSpace,
      cognitionGateway: {
        runLocal: (_level: string, fn: () => unknown) => fn(),
      } as never,
      experienceService: {} as never,
      memoryService: { list: async () => [] },
      individualReader: runtime.individualService,
    });
    (runtime as { lifeEngine: LifeEngineService }).lifeEngine = lifeEngine;
    const service = createWebConsoleService(runtime);

    const note = (await service.handle("life.home.read", {
      relativePath: "Notes/hello.md",
    })) as { previewable: boolean; content: string; truncated: boolean };
    expect(note.previewable).toBe(true);
    expect(note.truncated).toBe(false);
    expect(note.content).toContain("真实阅读笔记");

    const long = (await service.handle("life.home.read", {
      relativePath: "Works/long.txt",
      maxChars: 1_000,
    })) as { previewable: boolean; content: string; truncated: boolean };
    expect(long.previewable).toBe(true);
    expect(long.truncated).toBe(true);
    expect(long.content).toHaveLength(1_000);

    const image = (await service.handle("life.home.read", {
      relativePath: "Pictures/demo.png",
    })) as { previewable: boolean; content: string; reason?: string };
    expect(image.previewable).toBe(false);
    expect(image.content).toBe("");
    expect(image.reason).toContain("非文本格式");

    await expect(
      service.handle("life.home.read", {
        relativePath: "../secret.txt",
      }),
    ).rejects.toThrow();
  });

  it("web.* 6 个只读控制面接口正常返回、校验参数、忽略危险覆盖字段并遵守急停", async () => {
    const dataDir = makeDataDir();
    const { runtime, auditEntries } = fakeRuntime(dataDir);
    const readPage = vi.fn(async (url: string, _opts?: Record<string, unknown>) => ({
      schemaVersion: 1 as const,
      requestedUrl: url,
      finalUrl: url,
      statusCode: 200,
      contentType: "text/html",
      fetchedAt: "2026-12-30T00:00:00.000Z",
      title: "T",
      byline: null,
      publishedAt: null,
      siteName: null,
      language: "zh",
      excerpt: "E",
      text: "Body",
      truncated: false,
      markdown: "Body",
      links: [],
      fromCache: false,
      durationMs: 1,
    }));
    const search = vi.fn(async (query: string, _opts?: Record<string, unknown>) => ({
      schemaVersion: 1 as const,
      query,
      provider: "searxng",
      fetchedAt: "2026-12-30T00:00:00.000Z",
      items: [],
      durationMs: 1,
    }));
    const inspectUrl = vi.fn(async (url: string) => ({
      schemaVersion: 1 as const,
      inputUrl: url,
      normalizedUrl: url,
      protocol: "https:" as const,
      hostname: "example.com",
      port: "",
      resolvedAddresses: ["93.184.216.34"],
      allowed: true as const,
    }));
    const extractLinks = vi.fn(async (url: string, _opts?: Record<string, unknown>) => ({
      schemaVersion: 1 as const,
      requestedUrl: url,
      finalUrl: url,
      fetchedAt: "2026-12-30T00:00:00.000Z",
      links: [],
      total: 0,
      durationMs: 1,
    }));
    const readFeed = vi.fn(async (url: string, _opts?: Record<string, unknown>) => ({
      schemaVersion: 1 as const,
      requestedUrl: url,
      finalUrl: url,
      fetchedAt: "2026-12-30T00:00:00.000Z",
      feedFormat: "rss" as const,
      feedTitle: "Feed",
      siteUrl: null,
      items: [],
      durationMs: 1,
    }));

    let pausedState: ExecutionControlState = createExecutionControlState();
    const executionControl = new ExecutionControlService({
      store: {
        load: () => pausedState,
        save: async (next) => {
          pausedState = next;
        },
      },
      now: () => "2026-12-30T00:00:00.000Z",
    });
    const webExplorerService = new WebExplorerService({
      port: {
        isSearchConfigured: () => true,
        getSearchProviderName: () => "searxng",
        inspectUrl,
        readPage,
        extractLinks,
        readFeed,
        search,
      },
      config: {
        allowProxyFakeIp: false,
        cacheEnabled: true,
        cacheDir: join(dataDir, "cache", "web-explorer"),
        search: { provider: "searxng", endpoint: "http://127.0.0.1:8080" },
      },
      executionControl,
    });

    (runtime as unknown as { webExplorerService: WebExplorerService }).webExplorerService =
      webExplorerService;

    const service = createWebConsoleService(runtime);

    expect(await service.handle("web.status", {})).toMatchObject({
      searchConfigured: true,
      searchProvider: "searxng",
      paused: false,
    });
    expect(
      await service.handle("web.inspect", { url: "https://example.com/" }),
    ).toMatchObject({ allowed: true });
    await service.handle("web.read", {
      url: "https://example.com/a",
      maxChars: 500,
      skipCache: true,
      // 伪造安全覆盖字段不应透传
      endpoint: "http://evil.local",
      apiKey: "should-not-forward",
      allowProxyFakeIp: true,
    });
    expect(readPage).toHaveBeenCalledTimes(1);
    const readCallOptions = readPage.mock.calls[0]?.[1] as Record<string, unknown> | undefined;
    expect(readCallOptions?.["maxChars"]).toBe(500);
    expect(readCallOptions?.["skipCache"]).toBe(true);
    expect(readCallOptions?.["endpoint"]).toBeUndefined();
    expect(readCallOptions?.["apiKey"]).toBeUndefined();
    expect(readCallOptions?.["allowProxyFakeIp"]).toBeUndefined();

    await service.handle("web.links", {
      url: "https://example.com/a",
      sameOriginOnly: true,
    });
    expect(extractLinks).toHaveBeenCalledTimes(1);
    expect(
      (extractLinks.mock.calls[0]?.[1] as Record<string, unknown> | undefined)?.["sameOriginOnly"],
    ).toBe(true);

    await service.handle("web.feed", {
      url: "https://example.com/feed.xml",
      limit: 5,
    });
    expect(readFeed).toHaveBeenCalledTimes(1);
    expect(
      (readFeed.mock.calls[0]?.[1] as Record<string, unknown> | undefined)?.["limit"],
    ).toBe(5);

    await service.handle("web.search", {
      query: "kotana",
      limit: 4,
      language: "zh",
      endpoint: "http://evil.local",
      apiKey: "should-not-forward",
    });
    expect(search).toHaveBeenCalledTimes(1);
    const searchCallOptions = search.mock.calls[0]?.[1] as Record<string, unknown> | undefined;
    expect(searchCallOptions?.["limit"]).toBe(4);
    expect(searchCallOptions?.["language"]).toBe("zh");
    expect(searchCallOptions?.["endpoint"]).toBeUndefined();
    expect(searchCallOptions?.["apiKey"]).toBeUndefined();

    // 6 个只读接口正常调用均不产生控制面写审计。
    expect(auditEntries).toHaveLength(0);

    // 参数校验
    await expect(service.handle("web.inspect", {})).rejects.toThrow();
    await expect(service.handle("web.search", {})).rejects.toThrow();
    await expect(
      service.handle("web.read", { url: "https://example.com/", maxChars: 0 }),
    ).rejects.toThrow("maxChars 必须是正整数");
    await expect(
      service.handle("web.read", {
        url: "https://example.com/",
        skipCache: "yes",
      }),
    ).rejects.toThrow("skipCache 必须是布尔值");
    await expect(
      service.handle("web.links", {
        url: "https://example.com/",
        sameOriginOnly: 1,
      }),
    ).rejects.toThrow("sameOriginOnly 必须是布尔值");
    await expect(
      service.handle("web.feed", { url: "https://example.com/f", limit: -1 }),
    ).rejects.toThrow("limit 必须是正整数");

    // 急停状态下调用 web.read 应被拒绝且不再触达底层 port。
    await executionControl.pause("测试急停");
    await expect(
      service.handle("web.read", { url: "https://example.com/paused" }),
    ).rejects.toBeInstanceOf(ExecutionPausedError);
    expect(readPage).toHaveBeenCalledTimes(1);

    // 静态核对 Tauri ALLOWED_METHODS 白名单包含全部 6 个 web.* 方法。
    const tauriLib = readFileSync(
      fileURLToPath(
        new URL(
          "../../surfaces/web-console/src-tauri/src/lib.rs",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    for (const method of [
      "web.status",
      "web.config.get",
      "web.config.update",
      "web.inspect",
      "web.read",
      "web.links",
      "web.feed",
      "web.search",
    ]) {
      expect(tauriLib).toContain(`"${method}"`);
    }
  });

  it("web.config.get / web.config.update 校验参数并硬拒绝密钥字段", async () => {
    const dataDir = makeDataDir();
    const { runtime } = fakeRuntime(dataDir);
    const getConfig = vi.fn(async () => ({
      persisted: {
        allowProxyFakeIp: false,
        cacheEnabled: true,
        searchProvider: "none" as const,
        searchEndpoint: null,
        searchDepth: null,
      },
      effective: {
        allowProxyFakeIp: false,
        cacheEnabled: true,
        cacheDir: null,
        searchConfigured: false,
        searchProvider: null,
        searchEndpoint: null,
        searchDepth: null,
        searchApiKeyConfigured: false,
        searchConfigError: null,
      },
      envOverrides: [],
    }));
    const updateConfig = vi.fn(async (patch: Record<string, unknown>) => ({
      persisted: {
        allowProxyFakeIp: Boolean(patch["allowProxyFakeIp"]),
        cacheEnabled: true,
        searchProvider: (patch["searchProvider"] ?? "none") as "searxng" | "none",
        searchEndpoint: (patch["searchEndpoint"] ?? null) as string | null,
        searchDepth: null,
      },
      effective: {
        allowProxyFakeIp: Boolean(patch["allowProxyFakeIp"]),
        cacheEnabled: true,
        cacheDir: null,
        searchConfigured: patch["searchProvider"] === "searxng",
        searchProvider:
          patch["searchProvider"] === "searxng" ? ("searxng" as const) : null,
        searchEndpoint: (patch["searchEndpoint"] ?? null) as string | null,
        searchDepth: null,
        searchApiKeyConfigured: false,
        searchConfigError: null,
      },
      envOverrides: [],
    }));
    (runtime as unknown as Record<string, unknown>)["webExplorerService"] = {
      getConfig,
      updateConfig,
    };

    const service = createWebConsoleService(runtime);
    expect(await service.handle("web.config.get", {})).toMatchObject({
      persisted: { allowProxyFakeIp: false, searchProvider: "none" },
    });

    await service.handle("web.config.update", {
      allowProxyFakeIp: true,
      searchProvider: "searxng",
      searchEndpoint: "http://127.0.0.1:8080",
    });
    expect(updateConfig).toHaveBeenCalledWith({
      allowProxyFakeIp: true,
      searchProvider: "searxng",
      searchEndpoint: "http://127.0.0.1:8080",
    });

    await expect(
      service.handle("web.config.update", { apiKey: "secret" }),
    ).rejects.toThrow("禁止通过主界面写入搜索密钥");
    await expect(
      service.handle("web.config.update", { search: { apiKey: "secret" } }),
    ).rejects.toThrow("禁止通过主界面写入搜索密钥");
    await expect(
      service.handle("web.config.update", {
        searchProvider: "searxng",
        searchEndpoint: "ftp://example.com",
      }),
    ).rejects.toThrow("仅支持 http:// 或 https:// 协议");
    await expect(
      service.handle("web.config.update", {
        searchProvider: "searxng",
        searchEndpoint: "http://user:pw@127.0.0.1:8080",
      }),
    ).rejects.toThrow("不允许包含账号或密码凭据");
    await expect(
      service.handle("web.config.update", { allowProxyFakeIp: "true" }),
    ).rejects.toThrow("allowProxyFakeIp 必须是布尔值");
  });

  it("life.settings.update 支持网页自主探索配置并拒绝非法 URL", async () => {
    const dataDir = makeDataDir();
    const { runtime } = fakeRuntime(dataDir);
    const lifeEngine = new LifeEngineService({
      lifeStore: new FileLifeStore({ dataDir }),
      homeSpace: new FileHomeSpace({ dataDir }),
      cognitionGateway: {
        runLocal: (_level: string, fn: () => unknown) => fn(),
      } as never,
      experienceService: {} as never,
      memoryService: { list: async () => [] },
      individualReader: runtime.individualService,
    });
    (runtime as { lifeEngine: LifeEngineService }).lifeEngine = lifeEngine;
    const service = createWebConsoleService(runtime);

    const updated = (await service.handle("life.settings.update", {
      webExploreEnabled: true,
      webFeedUrls: ["https://example.com/rss.xml"],
      webBookmarkUrls: ["https://docs.example/intro"],
    })) as {
      webExploreEnabled?: boolean;
      webFeedUrls?: readonly string[];
      webBookmarkUrls?: readonly string[];
    };
    expect(updated.webExploreEnabled).toBe(true);
    expect(updated.webFeedUrls).toEqual(["https://example.com/rss.xml"]);
    expect(updated.webBookmarkUrls).toEqual(["https://docs.example/intro"]);

    await expect(
      service.handle("life.settings.update", {
        webFeedUrls: ["http://user:pw@example.com/rss.xml"],
      }),
    ).rejects.toThrow("生活引擎配置参数超出合法范围");
  });

  it("desktop.* 控制面方法与 Tauri ALLOWED_METHODS 白名单完全对齐且新增绑定需 confirm=true", async () => {
    const dataDir = makeDataDir();
    const { runtime } = fakeRuntime(dataDir);
    const bindWindow = vi.fn(async () => ({ id: "bind-1" }));
    const inspectUiaTree = vi.fn(async () => ({ schemaVersion: 1, nodeCount: 1 }));
    (runtime as unknown as Record<string, unknown>).desktopObserverService = {
      getSnapshot: async () => ({ bindings: [], paused: false, pollingActive: false }),
      listWindows: async () => ({ schemaVersion: 1, windows: [], total: 0, skippedInaccessible: 0 }),
      listObservations: async () => [],
      listAudits: async () => [],
      updateSettings: async (patch: unknown) => patch,
      bindWindow,
      updateBinding: async () => ({ id: "bind-1" }),
      removeBinding: async () => true,
      observeBinding: async () => ({ id: "dobs-1", status: "unchanged", usedCloudApi: false }),
      inspectUiaTree,
    };

    const service = createWebConsoleService(runtime);
    expect(await service.handle("desktop.get", {})).toMatchObject({ paused: false });

    await expect(
      service.handle("desktop.binding.add", {
        label: "测试",
        target: { hwnd: "0x10", pid: 100, processStartTime: "123" },
      }),
    ).rejects.toThrow("confirm=true");
    expect(bindWindow).not.toHaveBeenCalled();

    const added = await service.handle("desktop.binding.add", {
      label: "测试",
      target: { hwnd: "0x10", pid: 100, processStartTime: "123" },
      confirm: true,
    });
    expect(added).toEqual({ id: "bind-1" });
    expect(bindWindow).toHaveBeenCalledTimes(1);

    await service.handle("desktop.uia.inspect", {
      bindingId: "bind-1",
      maxDepth: 0,
      maxNodes: 20,
    });
    expect(inspectUiaTree).toHaveBeenCalledWith("bind-1", {
      maxDepth: 0,
      maxNodes: 20,
    });

    const tauriLib = readFileSync(
      fileURLToPath(
        new URL(
          "../../surfaces/web-console/src-tauri/src/lib.rs",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    for (const method of [
      "desktop.get",
      "desktop.windows.list",
      "desktop.observations.list",
      "desktop.audit.list",
      "desktop.settings.update",
      "desktop.binding.add",
      "desktop.binding.update",
      "desktop.binding.remove",
      "desktop.observe",
      "desktop.uia.inspect",
    ]) {
      expect(tauriLib).toContain(`"${method}"`);
    }
  });

  it("gui.* 控制面方法与 Tauri ALLOWED_METHODS 白名单完全对齐且新增授权需 confirm=true", async () => {
    const dataDir = makeDataDir();
    const { runtime } = fakeRuntime(dataDir);
    const addGrant = vi.fn(async () => ({ id: "gui-1" }));
    const executeAction = vi.fn(async () => ({ id: "guir-1", status: "completed" }));
    (runtime as unknown as Record<string, unknown>).desktopOperatorService = {
      getSnapshot: async () => ({ grants: [], paused: false, settings: { enabled: false } }),
      updateSettings: async (patch: unknown) => patch,
      addGrant,
      updateGrant: async () => ({ id: "gui-1" }),
      removeGrant: async () => true,
      preflightGrant: async () => ({ schemaVersion: 1, operable: true, blockers: [] }),
      executeAction,
      listReceipts: async () => [],
      listAudits: async () => [],
    };

    const service = createWebConsoleService(runtime);
    expect(await service.handle("gui.get", {})).toMatchObject({ paused: false });

    await expect(
      service.handle("gui.grant.add", {
        label: "测试",
        target: { hwnd: "0x10", pid: 100, processStartTime: "123" },
        allowedActions: ["click"],
        allowedRegions: [{ unit: "normalized", x: 0.1, y: 0.6, width: 0.8, height: 0.3 }],
      }),
    ).rejects.toThrow("confirm=true");
    expect(addGrant).not.toHaveBeenCalled();

    const added = await service.handle("gui.grant.add", {
      label: "测试",
      target: { hwnd: "0x10", pid: 100, processStartTime: "123" },
      allowedActions: ["click"],
      allowedRegions: [{ unit: "normalized", x: 0.1, y: 0.6, width: 0.8, height: 0.3 }],
      confirm: true,
    });
    expect(added).toEqual({ id: "gui-1" });
    expect(addGrant).toHaveBeenCalledTimes(1);

    await service.handle("gui.action.execute", {
      grantId: "gui-1",
      action: { kind: "click", point: { unit: "normalized", x: 0.5, y: 0.8 } },
      confirm: true,
    });
    expect(executeAction).toHaveBeenCalledWith({
      grantId: "gui-1",
      action: { kind: "click", point: { unit: "normalized", x: 0.5, y: 0.8 } },
      confirm: true,
      origin: "web",
    });

    const tauriLib = readFileSync(
      fileURLToPath(
        new URL(
          "../../surfaces/web-console/src-tauri/src/lib.rs",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    for (const method of [
      "gui.get",
      "gui.settings.update",
      "gui.grant.add",
      "gui.grant.update",
      "gui.grant.remove",
      "gui.preflight",
      "gui.action.execute",
      "gui.receipts.list",
      "gui.audit.list",
    ]) {
      expect(tauriLib).toContain(`"${method}"`);
    }

    // 严格校验可选字段，拒绝静默忽略或降级默认
    expect(
      await service.handle("gui.settings.update", { allowChatProposals: true }),
    ).toEqual({ allowChatProposals: true });
    await expect(
      service.handle("gui.settings.update", { allowChatProposals: "true" }),
    ).rejects.toThrow("allowChatProposals 必须是布尔值");
    await expect(
      service.handle("gui.settings.update", { enabled: "true" }),
    ).rejects.toThrow("enabled 必须是布尔值");
    await expect(
      service.handle("gui.settings.update", { maxTextLength: "800" }),
    ).rejects.toThrow("maxTextLength 必须是有限数字");
    await expect(
      service.handle("gui.grant.add", {
        label: "测试",
        target: { hwnd: "0x10", pid: 100, processStartTime: "123" },
        allowedActions: ["click"],
        allowedRegions: [{ unit: "normalized", x: 0.1, y: 0.6, width: 0.8, height: 0.3 }],
        coordinateSpace: "screen",
        confirm: true,
      }),
    ).rejects.toThrow("coordinateSpace");
    await expect(
      service.handle("gui.action.execute", {
        grantId: "gui-1",
        action: {
          kind: "click",
          point: { unit: "normalized", x: 0.5, y: 0.8 },
          button: "middle",
        },
        confirm: true,
      }),
    ).rejects.toThrow("button");
    await expect(
      service.handle("gui.action.execute", {
        grantId: "gui-1",
        action: {
          kind: "click",
          point: { unit: "normalized", x: 0.5, y: 0.8 },
          clickCount: 3,
        },
        confirm: true,
      }),
    ).rejects.toThrow("clickCount");
    await expect(
      service.handle("gui.receipts.list", { status: "bogus_status" }),
    ).rejects.toThrow("不支持的 GUI 回执状态");
  });

  it("qqwin.* 控制面方法与 Tauri ALLOWED_METHODS 白名单完全对齐且绑定/解绑强制 confirm=true", async () => {
    const dataDir = makeDataDir();
    const { runtime } = fakeRuntime(dataDir);
    const bindWindow = vi.fn(async () => ({ id: "qqwin-1" }));
    const unbindWindow = vi.fn(async () => undefined);
    const sendMessage = vi.fn(async () => ({ status: "proactive_sent", peerTitle: "夜,太朦胧" }));
    (runtime as unknown as Record<string, unknown>).qqWindowBridgeService = {
      getSnapshot: async () => ({ paused: false, pollingActive: false }),
      listCandidateWindows: async () => ({ schemaVersion: 1, windows: [], total: 0, skippedInaccessible: 0 }),
      updateSettings: async (patch: Record<string, unknown>, opts?: { confirm?: boolean }) => {
        if (patch.focusMode === "temporary_activate_restore" && opts?.confirm !== true) {
          throw new Error("需要显式确认（confirm=true）");
        }
        return patch;
      },
      bindWindow,
      updateBinding: async () => ({ id: "qqwin-1" }),
      unbindWindow,
      pollOnce: async () => ({ status: "ignored_unchanged" }),
      sendMessage,
      listExchanges: async () => [],
      listAudits: async () => [],
    };

    const service = createWebConsoleService(runtime);
    expect(await service.handle("qqwin.get", {})).toMatchObject({ paused: false });
    expect(await service.handle("qqwin.windows.list", {})).toMatchObject({ total: 0 });
    expect(await service.handle("qqwin.exchanges.list", { limit: 10 })).toEqual([]);
    expect(await service.handle("qqwin.audit.list", { limit: 10 })).toEqual([]);
    expect(await service.handle("qqwin.poll", { forceVision: true })).toEqual({ status: "ignored_unchanged" });

    await expect(service.handle("qqwin.send", {
      peerTitle: "夜,太朦胧",
      text: "晚上好",
    })).rejects.toThrow("confirm=true");
    expect(sendMessage).not.toHaveBeenCalled();
    expect(await service.handle("qqwin.send", {
      peerTitle: "夜,太朦胧",
      text: "晚上好",
      confirm: true,
    })).toMatchObject({ status: "proactive_sent" });

    await expect(service.handle("qqwin.binding.set", {
      target: { hwnd: "0x10", pid: 100, processStartTime: "123" },
      allowedPeerTitles: ["夜,太朦胧"],
    })).rejects.toThrow("confirm=true");
    expect(bindWindow).not.toHaveBeenCalled();
    expect(await service.handle("qqwin.binding.set", {
      target: { hwnd: "0x10", pid: 100, processStartTime: "123" },
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    })).toEqual({ id: "qqwin-1" });

    await expect(service.handle("qqwin.binding.clear", {})).rejects.toThrow("confirm=true");
    expect(unbindWindow).not.toHaveBeenCalled();
    expect(await service.handle("qqwin.binding.clear", { confirm: true })).toEqual({ cleared: true });

    await expect(service.handle("qqwin.settings.update", { focusMode: "temporary_activate_restore" })).rejects.toThrow("confirm=true");
    expect(await service.handle("qqwin.settings.update", { focusMode: "temporary_activate_restore", confirm: true })).toEqual({ focusMode: "temporary_activate_restore" });

    const tauriSrc = readFileSync(new URL("../../surfaces/web-console/src-tauri/src/lib.rs", import.meta.url), "utf8");
    for (const m of [
      "qqwin.get", "qqwin.windows.list", "qqwin.settings.update",
      "qqwin.binding.set", "qqwin.binding.update", "qqwin.binding.clear",
      "qqwin.poll", "qqwin.send", "qqwin.exchanges.list", "qqwin.audit.list",
    ]) {
      expect(tauriSrc).toContain(`"${m}"`);
    }
  });

  it("life.books.* 控制面方法与 Tauri ALLOWED_METHODS 白名单完全对齐", async () => {
    const dataDir = makeDataDir();
    const { runtime } = fakeRuntime(dataDir);
    const listBookshelf = vi.fn(async () => ({ booksDir: "D:/home/Books", books: [] }));
    const importBook = vi.fn(async (input: unknown) => ({ relativePath: "Books/demo.epub", input }));
    const updateBookState = vi.fn(async (input: unknown) => ({ relativePath: "Books/demo.epub", input }));
    const readBookNow = vi.fn(async (input: unknown) => ({ shared: false, input }));
    (runtime as unknown as Record<string, unknown>).lifeEngine = {
      listBookshelf,
      importBook,
      updateBookState,
      readBookNow,
    };

    const service = createWebConsoleService(runtime);
    expect(await service.handle("life.books.list", null)).toEqual({
      booksDir: "D:/home/Books",
      books: [],
    });
    await service.handle("life.books.import", { sourcePath: "D:\\Books\\demo.epub" });
    expect(importBook).toHaveBeenCalledWith({ sourcePath: "D:\\Books\\demo.epub" });
    await service.handle("life.books.update", {
      relativePath: "Books/demo.epub",
      priority: true,
    });
    expect(updateBookState).toHaveBeenCalledWith({
      relativePath: "Books/demo.epub",
      priority: true,
    });
    await service.handle("life.books.readNow", { relativePath: "Books/demo.epub" });
    expect(readBookNow).toHaveBeenCalledWith({ relativePath: "Books/demo.epub" });

    const tauriSrc = readFileSync(
      new URL("../../surfaces/web-console/src-tauri/src/lib.rs", import.meta.url),
      "utf8",
    );
    for (const m of [
      "life.books.list",
      "life.books.import",
      "life.books.update",
      "life.books.readNow",
    ]) {
      expect(tauriSrc).toContain(`"${m}"`);
    }
  });

  it("life.explore.run 与 life.settings.update 自主探索字段与 Tauri ALLOWED_METHODS 白名单对齐", async () => {
    const dataDir = makeDataDir();
    const { runtime } = fakeRuntime(dataDir);
    const exploreTopicNow = vi.fn(async (input: unknown) => ({ shared: false, input }));
    const updateSettings = vi.fn(async (patch: unknown) => patch);
    (runtime as unknown as Record<string, unknown>).lifeEngine = {
      exploreTopicNow,
      updateSettings,
    };

    const service = createWebConsoleService(runtime);
    await service.handle("life.explore.run", {
      topic: "古代天文历法",
      question: "为什么需要置闰",
      goalId: "goal-1",
      seedUrl: "https://example.org/index",
    });
    expect(exploreTopicNow).toHaveBeenCalledWith({
      topic: "古代天文历法",
      question: "为什么需要置闰",
      goalId: "goal-1",
      seedUrl: "https://example.org/index",
    });

    await service.handle("life.settings.update", {
      webTopicExploreEnabled: true,
      maxTopicExplorationsPerDay: 4,
    });
    expect(updateSettings).toHaveBeenCalledWith({
      webTopicExploreEnabled: true,
      maxTopicExplorationsPerDay: 4,
    });

    const tauriSrc = readFileSync(
      new URL("../../surfaces/web-console/src-tauri/src/lib.rs", import.meta.url),
      "utf8",
    );
    expect(tauriSrc).toContain('"life.explore.run"');
  });

  it("life.sources.* 控制面方法与 Tauri ALLOWED_METHODS 白名单对齐", async () => {
    const dataDir = makeDataDir();
    const { runtime } = fakeRuntime(dataDir);
    const listSourceRecommendations = vi.fn(async () => []);
    const decideSourceRecommendation = vi.fn(async (input: unknown) => ({ input }));
    (runtime as unknown as Record<string, unknown>).lifeEngine = {
      listSourceRecommendations,
      decideSourceRecommendation,
    };

    const service = createWebConsoleService(runtime);
    await service.handle("life.sources.list", { status: "pending" });
    expect(listSourceRecommendations).toHaveBeenCalledWith({ status: "pending" });
    await service.handle("life.sources.decide", {
      id: "src-1",
      decision: "approve",
      kind: "feed",
      note: "长期关注",
    });
    expect(decideSourceRecommendation).toHaveBeenCalledWith({
      id: "src-1",
      decision: "approve",
      kind: "feed",
      note: "长期关注",
    });
    await expect(
      service.handle("life.sources.decide", { id: "src-1", decision: "bad" }),
    ).rejects.toThrow();

    const tauriSrc = readFileSync(
      new URL("../../surfaces/web-console/src-tauri/src/lib.rs", import.meta.url),
      "utf8",
    );
    expect(tauriSrc).toContain('"life.sources.list"');
    expect(tauriSrc).toContain('"life.sources.decide"');
  });
});
