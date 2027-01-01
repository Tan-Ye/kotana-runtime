import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DispatchService } from "../../src/application/dispatch-service.js";
import { DispatchRefusalError } from "../../src/message/dispatch-preparation.js";
import type { StewardService } from "../../src/application/steward-service.js";
import type { AgentEvent } from "../../src/ports/agent-executor.js";
import { agentNeedsLoginError } from "../../src/application/error-catalog.js";
import { FileDispatchRecordStore } from "../../src/adapters/persistence/file-dispatch-record-store.js";
import type {
  HostAction,
  HostActionExecutor,
  HostActionResult,
} from "../../src/ports/host-action-executor.js";
import type { BlockedActionAudit } from "../../src/ports/blocked-action-audit.js";
import type { BlockedActionAuditEvent } from "../../src/domain/risk-policy.js";
import { RiskAssessmentService } from "../../src/application/risk-assessment-service.js";
import type { RiskClassifierPort } from "../../src/message/risk-classifier.js";

const dirs: string[] = [];

async function createService(options: {
  readonly hostResult?: Partial<HostActionResult>;
  readonly stewardResult?: Record<string, unknown>;
  readonly stewardDelayMs?: number;
  readonly prepareError?: Error;
  readonly agentEvents?: readonly AgentEvent[];
  readonly blockedAudit?: BlockedActionAudit;
  readonly riskAssessment?: RiskAssessmentService;
  readonly notifyTerminal?: (input: {
    readonly id: string;
    readonly status: string;
    readonly text: string;
    readonly error?: string;
  }) => void;
  readonly resolveAppLaunch?: (name: string) => Promise<
    | { readonly ok: true; readonly target: { readonly id: string; readonly name: string; readonly path: string } }
    | { readonly ok: false; readonly reason: string }
  >;
} = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "kotana-dispatch-service-"));
  dirs.push(dataDir);
  const journal = new FileDispatchRecordStore({ dataDir });
  const hostCalls: HostAction[] = [];
  const hostActions: HostActionExecutor = {
    async run(action): Promise<HostActionResult> {
      hostCalls.push(action);
      return {
        ok: true,
        action: action.action,
        target: action.action === "browser.open" ? (action.target ?? "default") : action.target,
        program: "Google Chrome",
        path: "C:\\Chrome\\chrome.exe",
        pid: 42,
        pidAlive: true,
        durationMs: 1,
        ...options.hostResult,
      };
    },
  };
  const stewardCalls: { contract: unknown }[] = [];
  const steward = {
    submit(input: { text: string; context?: Record<string, string> }) {
      return {
        id: "task-1",
        text: input.text,
        context: input.context ?? {},
        createdAt: "2026-12-03T00:00:00.000Z",
      };
    },
    async dispatch(
      _task: unknown,
      dispatchOptions: {
        contract: unknown;
        onEvent?: (event: AgentEvent) => void;
      },
    ) {
      stewardCalls.push({ contract: dispatchOptions.contract });

      if (options.stewardDelayMs !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, options.stewardDelayMs));
      }

      for (const event of options.agentEvents ?? []) {
        dispatchOptions.onEvent?.(event);
      }

      return {
        task: { id: "task-1", text: "", context: {}, createdAt: "" },
        outcome: "done",
        text: "完成",
        speech: "干完了",
        durationMs: 5,
        eventCount: 0,
        exitCode: 0,
        stdout: "ok",
        stderr: "",
        toolCalls: [],
        conclusion: "完成",
        ...options.stewardResult,
      };
    },
  } as unknown as StewardService;
  let prepared = 0;
  const service = new DispatchService({
    hostActions,
    steward,
    journal,
    cwd: "D:/work",
    prepareAgentJob: async () => {
      if (options.prepareError !== undefined) {
        throw options.prepareError;
      }

      prepared += 1;
      return {
        kind: "agent",
        capability: "code.dev",
        capabilityLabel: "代码开发",
        agentId: "dsh",
        agentName: "dsh",
        toolCatalog: "## 可调用工具",
      };
    },
    ...(options.resolveAppLaunch === undefined
      ? {}
      : { resolveAppLaunch: options.resolveAppLaunch }),
    ...(options.blockedAudit === undefined
      ? {}
      : { blockedAudit: options.blockedAudit }),
    ...(options.riskAssessment === undefined
      ? {}
      : { riskAssessment: options.riskAssessment }),
    ...(options.notifyTerminal === undefined
      ? {}
      : { notifyTerminal: options.notifyTerminal }),
    now: () => "2026-12-03T00:00:00.000Z",
  });

  return {
    service,
    journal,
    hostCalls,
    stewardCalls,
    preparedCount: () => prepared,
  };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("DispatchService", () => {
  it("直接动作不准备 agent、不扫描软件", async () => {
    const { service, preparedCount, hostCalls, journal } = await createService();

    const outcome = await service.run("打开谷歌浏览器");

    expect(outcome.status).toBe("completed");
    expect(outcome.plan.kind).toBe("direct-action");
    expect(preparedCount()).toBe(0);
    expect(hostCalls).toEqual([
      { action: "browser.open", target: "chrome", risk: "low" },
    ]);

    const record = await journal.get(outcome.id);
    expect(record?.status).toBe("completed");
    expect(record?.events.map((event) => event.status)).toEqual([
      "submitted",
      "planned",
      "dispatched",
      "running",
      "completed",
    ]);
  });

  it("顺手动作：打开网址直接执行，不写派活记录、不询问审批", async () => {
    const { service, hostCalls, journal } = await createService();
    const outcome = await service.runQuickAction("打开 bilibili.com");

    expect(outcome?.status).toBe("completed");
    expect(outcome?.plan.kind).toBe("direct-action");
    expect(hostCalls).toEqual([
      {
        action: "browser.open",
        target: "default",
        risk: "low",
        url: "https://bilibili.com",
      },
    ]);
    expect(await journal.list(10)).toEqual([]);
  });

  it("顺手动作：启动已登记软件不走审批；名单外软件直接说明原因", async () => {
    const { service, hostCalls } = await createService({
      resolveAppLaunch: async (name) =>
        name === "Steam"
          ? {
              ok: true,
              target: { id: "steam", name: "Steam", path: "C:\\Steam\\steam.exe" },
            }
          : { ok: false, reason: `「${name}」不在可调用的软件名单中。` },
    });

    const launched = await service.runQuickAction("打开 Steam");
    const rejected = await service.runQuickAction("打开红果");

    expect(launched?.status).toBe("completed");
    expect(rejected?.status).toBe("failed");
    expect(rejected?.error).toContain("不在可调用的软件名单");
    expect(hostCalls).toHaveLength(1);
  });

  it("顺手动作：复杂任务不当作顺手动作", async () => {
    const { service, hostCalls } = await createService();

    expect(await service.runQuickAction("修复登录页")).toBeNull();
    expect(await service.runQuickAction("打开 bilibili.com 并下载视频")).toBeNull();
    expect(hostCalls).toHaveLength(0);
  });

  it("后台派活的直接动作也不再走审批", async () => {
    const { service } = await createService();

    const outcome = await service.run("打开谷歌浏览器");

    expect(outcome.status).toBe("completed");
  });

  it("直接动作失败时写入失败原因", async () => {
    const { service, journal } = await createService({
      hostResult: {
        ok: false,
        error: { code: "TARGET_NOT_FOUND", message: "没有找到 chrome" },
      },
    });

    const outcome = await service.run("打开谷歌浏览器");

    expect(outcome.status).toBe("failed");
    expect(outcome.error).toBe("没有找到 chrome");

    const record = await journal.get(outcome.id);
    expect(record?.status).toBe("failed");
    expect(record?.message).toBe("没有找到 chrome");
  });

  it("不在可调用名单的软件直接拒绝，不派给 agent", async () => {
    const { service, preparedCount, hostCalls, journal } = await createService({
      resolveAppLaunch: async () => ({
        ok: false,
        reason: "「红果」不在可调用的软件名单中。",
      }),
    });

    const outcome = await service.run("打开红果");

    expect(outcome.plan.kind).toBe("app-launch");
    expect(outcome.status).toBe("failed");
    expect(outcome.error).toContain("不在可调用的软件名单");
    expect(preparedCount()).toBe(0);
    expect(hostCalls).toHaveLength(0);

    const record = await journal.get(outcome.id);
    expect(record?.status).toBe("failed");
    expect(record?.events.map((event) => event.status)).toEqual([
      "submitted",
      "planned",
      "failed",
    ]);
  });

  it("可调用软件按已登记路径启动", async () => {
    const { service, hostCalls } = await createService({
      resolveAppLaunch: async () => ({
        ok: true,
        target: { id: "steam", name: "Steam", path: "C:\\Steam\\steam.exe" },
      }),
    });

    const outcome = await service.run("打开 Steam");

    expect(outcome.status).toBe("completed");
    expect(hostCalls).toEqual([
      {
        action: "app.launch",
        target: "steam",
        path: "C:\\Steam\\steam.exe",
        risk: "low",
      },
    ]);
  });

  it("桌面 GUI 任务进入能力路由，无执行者时明确拒绝", async () => {
    const { service, preparedCount } = await createService({
      prepareError: new DispatchRefusalError(
        "当前没有执行者声明「桌面界面操作」能力。不会强行改派给其它执行者。",
      ),
    });

    const outcome = await service.run("点击保存按钮");

    expect(outcome.plan.kind).toBe("agent-job");
    expect(outcome.status).toBe("failed");
    expect(outcome.error).toContain("桌面界面操作");
    expect(preparedCount()).toBe(0);
  });

  it("高风险动作直接阻断：不写派活记录、不询问审批，只写阻断审计", async () => {
    const audited: BlockedActionAuditEvent[] = [];
    const blockedAudit: BlockedActionAudit = {
      async append(event) {
        audited.push(event);
      },
      async readAll() {
        return [...audited];
      },
    };
    const { service, journal, preparedCount } = await createService({
      blockedAudit,
    });

    const outcome = await service.run("删除临时目录", {
      channel: "qq",
    });

    expect(outcome.plan.kind).toBe("blocked");
    expect(outcome.status).toBe("blocked");
    expect(outcome.blocked?.category).toBe("delete");
    expect(preparedCount()).toBe(0);
    expect(await journal.get(outcome.id)).toBeNull();
    expect(audited).toEqual([
      {
        schemaVersion: 1,
        at: "2026-12-03T00:00:00.000Z",
        source: "rule",
        action: "删除临时目录",
        category: "delete",
        title: "删除或清空数据",
        reason: expect.stringContaining("难以恢复"),
        matched: "删除",
        channel: "qq",
        policyAction: "require_approval",
      },
    ]);
  });

  it("模型识别出隐含高风险时同样阻断，审计标记为 model", async () => {
    const audited: BlockedActionAuditEvent[] = [];
    const blockedAudit: BlockedActionAudit = {
      async append(event) {
        audited.push(event);
      },
      async readAll() {
        return [...audited];
      },
    };
    const calls: string[] = [];
    const riskClassifier: RiskClassifierPort = {
      async classify(text) {
        calls.push(text);
        return {
          risk: "high",
          category: "delete",
          reason: "用户暗示丢弃文件",
        };
      },
    };
    const riskAssessment = new RiskAssessmentService({
      classifier: riskClassifier,
      audit: blockedAudit,
      now: () => "2026-12-03T00:00:00.000Z",
    });
    const { service, journal, preparedCount } = await createService({
      blockedAudit,
      riskAssessment,
    });

    const outcome = await service.run("这个文件我不想要了，你看着办", {
      channel: "web",
    });

    expect(outcome.status).toBe("blocked");
    expect(outcome.blocked?.category).toBe("delete");
    expect(calls).toEqual(["这个文件我不想要了，你看着办"]);
    expect(preparedCount()).toBe(0);
    expect(await journal.get(outcome.id)).toBeNull();
    expect(audited).toEqual([
      expect.objectContaining({
        source: "model",
        channel: "web",
        category: "delete",
        policyAction: "require_approval",
      }),
    ]);
  });

  it("approvedRiskCategories 放行可审批类别，但绝不放行 hard_block 死线", async () => {
    const { service, preparedCount } = await createService();

    const approved = await service.run("删除临时目录", {
      channel: "cli",
      approvedRiskCategories: ["delete"],
    });
    expect(approved.status).toBe("completed");
    expect(preparedCount()).toBe(1);

    const hardBlocked = await service.run("修改系统注册表", {
      channel: "cli",
      approvedRiskCategories: ["system-settings"],
    });
    expect(hardBlocked.status).toBe("blocked");
    expect(hardBlocked.blocked?.category).toBe("system-settings");
    expect(hardBlocked.blocked?.action).toBe("hard_block");
    expect(preparedCount()).toBe(1);
  });

  it("消息入口预判阻断只记录审计，不创建任务", async () => {
    const audited: BlockedActionAuditEvent[] = [];
    const blockedAudit: BlockedActionAudit = {
      async append(event) {
        audited.push(event);
      },
      async readAll() {
        return [...audited];
      },
    };
    const { service, journal } = await createService({ blockedAudit });

    const decision = await service.assessAndBlock("重启电脑", "web");

    expect(decision?.category).toBe("shutdown-restart");
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({ channel: "web", action: "重启电脑" });
    expect(await journal.list()).toEqual([]);
  });

  it("没有执行者具备能力时明确拒绝，不退回 dsh", async () => {
    const { service, journal, preparedCount } = await createService({
      prepareError: new DispatchRefusalError(
        "当前没有可执行「文档处理」的执行者：豆包（未检测到）。不会强行改派给其它执行者。",
      ),
    });

    const outcome = await service.run("写一份产品报告");

    expect(outcome.status).toBe("failed");
    expect(outcome.error).toContain("豆包");
    expect(outcome.error).toContain("不会强行改派给其它执行者");
    expect(preparedCount()).toBe(0);

    const record = await journal.get(outcome.id);
    expect(record?.status).toBe("failed");
    expect(record?.message).toContain("文档处理");
  });

  it("复杂任务才准备 agent，并把执行契约交给管家", async () => {
    const { service, preparedCount, stewardCalls, journal } = await createService();

    const outcome = await service.run("修复登录页");

    expect(outcome.status).toBe("completed");
    expect(preparedCount()).toBe(1);
    expect(stewardCalls[0]?.contract).toMatchObject({
      cwd: "D:/work",
      allowedPaths: ["D:/work"],
      timeoutMs: 120_000,
      networkPolicy: "inherit",
      uiAccess: false,
      approvalPolicy: "before-write",
    });

    const record = await journal.get(outcome.id);
    expect(record?.status).toBe("completed");
    expect(record?.agentId).toBe("dsh");
    expect(record?.stewardTaskId).toBe("task-1");
    expect(record?.exitCode).toBe(0);
    expect(record?.stdout).toBe("ok");
    expect(record?.conclusion).toBe("完成");
  });

  it("后台任务把最终状态写进记录", async () => {
    const { service, journal } = await createService();

    const handle = await service.start("修复登录页");
    expect(handle.plan.kind).toBe("agent-job");

    const record = await waitForTerminal(service, handle.id);
    expect(record.status).toBe("completed");
  });

  it("取消与忽略 AbortSignal 的完成结果竞争时，最终只能落盘为已取消", async () => {
    const { service, journal } = await createService({ stewardDelayMs: 40 });
    const handle = await service.start("修复登录页");

    for (let attempt = 0; attempt < 50; attempt += 1) {
      const record = await service.status(handle.id);
      if (record?.status === "running") {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 2));
    }

    const [first, second] = await Promise.all([
      service.cancel(handle.id),
      service.cancel(handle.id),
    ]);
    const record = await waitForTerminal(service, handle.id);

    expect(first).toEqual({ canceled: true });
    expect(second).toEqual({ canceled: false, reason: "取消请求已提交" });
    expect(record.status).toBe("cancelled");
    expect(record.events.filter((event) =>
      ["completed", "failed", "timed-out", "cancelled"].includes(event.status),
    )).toHaveLength(1);
    expect((await journal.get(handle.id))?.status).toBe("cancelled");
  });

  it("并发重试同一失败任务只创建一条新派活", async () => {
    const { service } = await createService({
      resolveAppLaunch: async () => ({
        ok: false,
        reason: "「红果」不在可调用的软件名单中。",
      }),
    });
    const failed = await service.run("打开红果");

    const [first, second] = await Promise.all([
      service.retry(failed.id),
      service.retry(failed.id),
    ]);

    expect(first.id).toBe(second.id);
    await waitForTerminal(service, first.id);
  });
  it("第一次重试已落盘后，第二次重试复用仍在执行的子任务", async () => {
    const { service } = await createService({
      stewardDelayMs: 40,
      stewardResult: { outcome: "failed", text: "未完成：测试失败" },
    });
    const failed = await service.run("修复登录页");

    const first = await service.retry(failed.id);
    const second = await service.retry(failed.id);

    expect(second.id).toBe(first.id);
    await waitForTerminal(service, first.id);
  });
  it("已完成任务不能再次取消", async () => {
    const { service } = await createService();
    const outcome = await service.run("修复登录页");

    expect(await service.cancel(outcome.id)).toEqual({
      canceled: false,
      reason: "工单已结束（completed）",
    });
  });

  it("未知任务取消给出可读原因", async () => {
    const { service } = await createService();

    expect(await service.cancel("missing")).toEqual({
      canceled: false,
      reason: "没有这条工单",
    });
  });

  it("软件不在名单时写入结构化的可操作错误", async () => {
    const { service, journal } = await createService({
      resolveAppLaunch: async () => ({
        ok: false,
        reason: "「红果」不在可调用的软件名单中。",
      }),
    });

    const outcome = await service.run("打开红果");
    const record = await journal.get(outcome.id);

    expect(outcome.actionableError?.code).toBe("SOFTWARE_NOT_CALLABLE");
    expect(record?.error?.code).toBe("SOFTWARE_NOT_CALLABLE");
    expect(record?.error?.actions.some((action) => action.kind === "open-view")).toBe(
      true,
    );
  });

  it("能力拒绝可以带细分错误，而不是统一成通用拒绝", async () => {
    const login = agentNeedsLoginError("豆包", "doubao", "doubao login", "未登录");
    const { service, journal } = await createService({
      prepareError: new DispatchRefusalError("豆包需要登录", login),
    });

    const outcome = await service.run("写一份产品报告");
    const record = await journal.get(outcome.id);

    expect(outcome.actionableError).toBe(login);
    expect(record?.error?.code).toBe("AGENT_NEEDS_LOGIN");
  });

  it("失败任务可以重试，新记录保留来源；完成的任务不能重试", async () => {
    const { service } = await createService({
      resolveAppLaunch: async () => ({
        ok: false,
        reason: "「红果」不在可调用的软件名单中。",
      }),
    });

    const failed = await service.run("打开红果");
    const retried = await service.retry(failed.id);
    const record = await waitForTerminal(service, retried.id);

    expect(record.id).not.toBe(failed.id);
    expect(record.retryOf).toBe(failed.id);
    expect(record.status).toBe("failed");

    const completed = await service.run("打开谷歌浏览器");
    await expect(service.retry(completed.id)).rejects.toThrow(
      "只有失败、超时或已取消的工单可以重试",
    );
  });

  it("需要审批时给出可操作状态，而不是普通失败", async () => {
    const { service, journal } = await createService({
      stewardResult: {
        outcome: "needs-approval",
        text: "需要确认是否写入 D:/work",
        conclusion: "等待确认",
      },
    });

    const outcome = await service.run("修复登录页");
    const record = await journal.get(outcome.id);

    expect(record?.status).toBe("needs-approval");
    expect(record?.error?.code).toBe("APPROVAL_REQUIRED");
    expect(
      record?.error?.actions.some(
        (action) => action.kind === "open-view" && action.view === "chat",
      ),
    ).toBe(true);
  });

  it("把 agent 中间事件转成步骤并落盘", async () => {
    const { service, journal } = await createService({
      agentEvents: [
        {
          kind: "tool_call",
          at: "2026-12-03T00:00:01.000Z",
          raw: { tool: "read_file", arguments: { path: "a.ts" } },
        },
        {
          kind: "text",
          at: "2026-12-03T00:00:02.000Z",
          raw: { text: "正在修复" },
        },
      ],
    });

    const outcome = await service.run("修复登录页");
    const record = await journal.get(outcome.id);

    expect(record?.steps?.map((step) => step.kind)).toEqual([
      "tool_call",
      "text",
      "final",
    ]);
    expect(record?.steps?.[0]?.title).toContain("read_file");
  });

  it("终态只通知一次，并带上任务原文与失败原因", async () => {
    const notified: {
      id: string;
      status: string;
      text: string;
      error?: string;
    }[] = [];
    const { service } = await createService({
      stewardResult: { outcome: "failed", text: "", speech: "", conclusion: undefined },
      notifyTerminal: (input) => {
        notified.push(input);
      },
    });

    const handle = await service.start("修复登录页");
    await waitForTerminal(service, handle.id);

    for (let attempt = 0; attempt < 100 && notified.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    expect(notified).toHaveLength(1);
    expect(notified[0]).toMatchObject({
      id: handle.id,
      status: "failed",
      text: "修复登录页",
    });
  });

  it("前台任务不重复走陪伴投递", async () => {
    const notified: string[] = [];
    const { service } = await createService({
      notifyTerminal: (input) => {
        notified.push(input.status);
      },
    });

    const outcome = await service.run("修复登录页");

    expect(outcome.status).toBe("completed");
    expect(notified).toEqual([]);
  });

  it("被规则阻断时不发终态通知", async () => {
    const notified: string[] = [];
    const { service } = await createService({
      notifyTerminal: (input) => {
        notified.push(input.status);
      },
    });

    const outcome = await service.run("删除所有文件");

    expect(outcome.status).toBe("blocked");
    expect(notified).toEqual([]);
  });
});

/** 轮询直到记录进入结束状态。 */
async function waitForTerminal(
  service: DispatchService,
  id: string,
): Promise<NonNullable<Awaited<ReturnType<DispatchService["status"]>>>> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const record = await service.status(id);

    if (
      record !== null &&
      ["completed", "failed", "timed-out", "cancelled"].includes(record.status)
    ) {
      return record;
    }

    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  throw new Error(`派活 ${id} 没有在预期时间内结束`);
}
