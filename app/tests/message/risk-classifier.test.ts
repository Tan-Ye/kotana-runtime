import { describe, expect, it } from "vitest";
import { FakeProvider } from "../../src/adapters/providers/fake-provider.js";
import {
  ModelRiskClassifier,
  parseRiskClassification,
} from "../../src/message/risk-classifier.js";
import type { Provider } from "../../src/ports/provider.js";

describe("parseRiskClassification", () => {
  it("解析低风险结果", () => {
    expect(
      parseRiskClassification('{"risk":"low","category":"none","reason":""}'),
    ).toEqual({ risk: "low", category: "none", reason: "" });
  });

  it("解析高风险类别与理由", () => {
    expect(
      parseRiskClassification(
        '```json\n{"risk":"high","category":"delete","reason":"隐含删除"}\n```',
      ),
    ).toEqual({ risk: "high", category: "delete", reason: "隐含删除" });
  });

  it("高风险缺少有效类别时抛错，交给调用方降级", () => {
    expect(() =>
      parseRiskClassification('{"risk":"high","category":"none"}'),
    ).toThrow(/有效类别/u);
    expect(() =>
      parseRiskClassification('{"risk":"high","category":"unknown"}'),
    ).toThrow(/有效类别/u);
  });

  it("无效 JSON 抛错", () => {
    expect(() => parseRiskClassification("不是 JSON")).toThrow(/JSON/u);
  });
});

describe("ModelRiskClassifier", () => {
  it("解析系统文件死线类别", () => {
    expect(
      parseRiskClassification(
        '{"risk":"high","category":"system-files","reason":"修改系统目录"}',
      ),
    ).toEqual({
      risk: "high",
      category: "system-files",
      reason: "修改系统目录",
    });
  });

  it("用独立提示词和低温请求分类", async () => {
    const provider = new FakeProvider({
      responses: [
        {
          content: '{"risk":"high","category":"payment","reason":"隐含转账"}',
          toolCalls: [],
          finishReason: "stop",
        },
      ],
    });
    const classifier = new ModelRiskClassifier({ provider });

    const result = await classifier.classify("你帮我处理一下这笔账");

    expect(result).toEqual({
      risk: "high",
      category: "payment",
      reason: "隐含转账",
    });
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]?.temperature).toBe(0);
    expect(provider.requests[0]?.maxTokens).toBe(200);
    expect(provider.requests[0]?.system).toContain("风险分类器");
    expect(provider.requests[0]?.system).toContain("system-files");
    expect(provider.requests[0]?.system).toContain("主人本机审批放行");
    expect(provider.requests[0]?.system).toContain("自主生活");
    expect(provider.requests[0]?.messages[0]?.content).toBe(
      "你帮我处理一下这笔账",
    );
  });

  it("超时抛错，由上层退回词表结果", async () => {
    const provider: Provider = {
      name: "slow",
      complete: () => new Promise(() => undefined),
    };
    const classifier = new ModelRiskClassifier({ provider, timeoutMs: 10 });

    await expect(classifier.classify("隐含任务")).rejects.toThrow(/超时/u);
  });
});
