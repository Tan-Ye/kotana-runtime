import { describe, expect, it } from "vitest";
import { RiskAssessmentService } from "../../src/application/risk-assessment-service.js";
import type { RiskClassifierPort } from "../../src/message/risk-classifier.js";
import type { BlockedActionAudit } from "../../src/ports/blocked-action-audit.js";
import type { BlockedActionAuditEvent } from "../../src/domain/risk-policy.js";

function createAudit(): {
  readonly events: BlockedActionAuditEvent[];
  readonly audit: BlockedActionAudit;
} {
  const events: BlockedActionAuditEvent[] = [];

  return {
    events,
    audit: {
      async append(event) {
        events.push(event);
      },
      async readAll() {
        return [...events];
      },
    },
  };
}

function classifier(
  result: unknown,
  calls: string[] = [],
): RiskClassifierPort {
  return {
    async classify(text) {
      calls.push(text);

      if (result instanceof Error) {
        throw result;
      }

      return result as Awaited<ReturnType<RiskClassifierPort["classify"]>>;
    },
  };
}

describe("RiskAssessmentService", () => {
  it("词表命中优先，不调用模型", async () => {
    const calls: string[] = [];
    const { events, audit } = createAudit();
    const service = new RiskAssessmentService({
      classifier: classifier(
        { risk: "low", category: "none", reason: "" },
        calls,
      ),
      audit,
      now: () => "2026-12-08T00:00:00.000Z",
    });

    const result = await service.assess("删除临时目录", { channel: "qq" });

    expect(result.action).toBe("require_approval");
    expect(result.source).toBe("rule");
    expect(result.modelAttempted).toBe(false);
    expect(calls).toEqual([]);
    expect(events[0]).toMatchObject({
      source: "rule",
      channel: "qq",
      category: "delete",
      policyAction: "require_approval",
    });

    const hard = await service.assess("修改系统注册表", { channel: "cli" });
    expect(hard.action).toBe("hard_block");
    expect(hard.decision?.category).toBe("system-settings");
    expect(events[1]).toMatchObject({
      source: "rule",
      channel: "cli",
      category: "system-settings",
      policyAction: "hard_block",
    });
  });

  it("隐含意图被模型判定为高风险并写 model 审计", async () => {
    const calls: string[] = [];
    const { events, audit } = createAudit();
    const service = new RiskAssessmentService({
      classifier: classifier(
        { risk: "high", category: "delete", reason: "用户暗示丢弃文件" },
        calls,
      ),
      audit,
      now: () => "2026-12-08T00:00:00.000Z",
    });

    const result = await service.assess("这个文件我不想要了，你看着办", {
      channel: "web",
    });

    expect(result.action).toBe("require_approval");
    expect(result.source).toBe("model");
    expect(result.modelAttempted).toBe(true);
    expect(result.modelFailed).toBe(false);
    expect(result.decision?.category).toBe("delete");
    expect(result.decision?.matched).toBe("用户暗示丢弃文件");
    expect(calls).toEqual(["这个文件我不想要了，你看着办"]);
    expect(events).toEqual([
      expect.objectContaining({
        source: "model",
        channel: "web",
        category: "delete",
        policyAction: "require_approval",
        action: "这个文件我不想要了，你看着办",
      }),
    ]);
  });

  it("模型失败退回词表结果，不误伤也不放行规则命中", async () => {
    const calls: string[] = [];
    const { events, audit } = createAudit();
    const service = new RiskAssessmentService({
      classifier: classifier(new Error("分类服务不可用"), calls),
      audit,
    });

    const implicit = await service.assess("这个文件我不想要了，你看着办");
    const rule = await service.assess("重启电脑");

    expect(implicit.decision).toBeNull();
    expect(implicit.modelAttempted).toBe(true);
    expect(implicit.modelFailed).toBe(true);
    expect(rule.decision?.category).toBe("shutdown-restart");
    expect(rule.source).toBe("rule");
    expect(rule.modelAttempted).toBe(false);
    expect(events.map((event) => event.source)).toEqual(["rule"]);
  });

  it("模型输出高风险但类别无效时按失败降级", async () => {
    const service = new RiskAssessmentService({
      classifier: classifier({ risk: "high", category: "none", reason: "" }),
    });

    const result = await service.assess("这个文件我不想要了，你看着办");

    expect(result.decision).toBeNull();
    expect(result.modelFailed).toBe(true);
  });

  it("模型判低风险时不阻断", async () => {
    const { events, audit } = createAudit();
    const service = new RiskAssessmentService({
      classifier: classifier({ risk: "low", category: "none", reason: "" }),
      audit,
    });

    const result = await service.assess("打开计算器");

    expect(result.decision).toBeNull();
    expect(result.modelAttempted).toBe(true);
    expect(events).toEqual([]);
  });

  it("闲聊、疑问、过去时和代码任务不调用模型", async () => {
    const calls: string[] = [];
    const service = new RiskAssessmentService({
      classifier: classifier(new Error("不应该被调用"), calls),
    });

    for (const text of [
      "你好",
      "怎么删除文件？",
      "支付接口怎么写",
      "我昨天删除了文件",
      "修复删除按钮",
    ]) {
      const result = await service.assess(text);

      expect(result.modelAttempted).toBe(false);
      expect(result.decision).toBeNull();
    }

    expect(calls).toEqual([]);
  });

  it("recordApprovalOutcome 写入审批结果审计字段", async () => {
    const { events, audit } = createAudit();
    const service = new RiskAssessmentService({
      audit,
      now: () => "2027-01-01T00:00:00.000Z",
    });

    const assessed = await service.assess("删除临时目录", { channel: "cli" });
    await service.recordApprovalOutcome({
      text: "删除临时目录",
      decision: assessed.decision!,
      source: "rule",
      channel: "cli",
      outcome: "approved",
      approvalId: "approval-xyz",
    });

    expect(events[1]).toMatchObject({
      policyAction: "require_approval",
      approvalOutcome: "approved",
      approvalId: "approval-xyz",
      channel: "cli",
    });
  });

  it("纯闲聊和疑问不触发模型，即使模型会误报高风险", async () => {
    const calls: string[] = [];
    const service = new RiskAssessmentService({
      classifier: classifier(
        { risk: "high", category: "delete", reason: "误报" },
        calls,
      ),
    });

    const result = await service.assess("怎么删除文件？");

    expect(result.decision).toBeNull();
    expect(calls).toEqual([]);
  });
});
