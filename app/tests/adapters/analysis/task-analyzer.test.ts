import { describe, expect, it } from "vitest";
import {
  TaskAnalyzer,
  parseTaskAnalysis,
} from "../../../src/adapters/analysis/task-analyzer.js";

function payload() {
  return {
    schemaVersion: 1,
    analyzedAt: "2026-11-30T12:00:00.000Z",
    summary: "修复登录页面的 bug",
    taskType: { id: "coding", name: "编码实现" },
    complexity: "medium",
    suggestedRole: "执行工程师",
    skills: ["前端", "调试"],
    keywords: ["修复", "bug", "页面"],
    risks: ["可能涉及现有代码改动，需要回归测试"],
    acceptanceCriteria: ["目标功能可以复现验证", "相关测试或构建通过"],
  };
}

describe("TaskAnalyzer", () => {
  it("解析工具返回的任务分析结果", async () => {
    const analyzer = new TaskAnalyzer({
      run: async (text) => {
        expect(text).toBe("修复登录页面的 bug");
        return JSON.stringify(payload());
      },
    });

    const result = await analyzer.analyze(" 修复登录页面的 bug ");

    expect(result.taskType).toEqual({ id: "coding", name: "编码实现" });
    expect(result.complexity).toBe("medium");
    expect(result.suggestedRole).toBe("执行工程师");
    expect(result.skills).toEqual(["前端", "调试"]);
    expect(result.acceptanceCriteria).toHaveLength(2);
  });

  it("空文本直接报错", async () => {
    const analyzer = new TaskAnalyzer({ run: async () => "{}" });

    await expect(analyzer.analyze("   ")).rejects.toThrow("任务文本不能为空");
  });

  it("输出不是 JSON 时明确报错", async () => {
    const analyzer = new TaskAnalyzer({ run: async () => "not json" });

    await expect(analyzer.analyze("修复 bug")).rejects.toThrow("不是有效 JSON");
  });

  it("缺少字段时明确报错", () => {
    expect(() =>
      parseTaskAnalysis(
        JSON.stringify({ schemaVersion: 1, summary: "只有摘要" }),
      ),
    ).toThrow("缺少任务类型、复杂度或建议岗位");
  });

  it("数组字段类型错误时明确报错", () => {
    expect(() =>
      parseTaskAnalysis(JSON.stringify({ ...payload(), skills: ["前端", 1] })),
    ).toThrow("skills 必须是字符串数组");
  });

  it("兼容解析可选布尔字段 actionable 并拒绝非布尔值", () => {
    const parsedTrue = parseTaskAnalysis(
      JSON.stringify({ ...payload(), actionable: true }),
    );
    expect(parsedTrue.actionable).toBe(true);

    const parsedFalse = parseTaskAnalysis(
      JSON.stringify({ ...payload(), actionable: false }),
    );
    expect(parsedFalse.actionable).toBe(false);

    expect(() =>
      parseTaskAnalysis(JSON.stringify({ ...payload(), actionable: "yes" })),
    ).toThrow("actionable 必须是布尔值");
  });
});
