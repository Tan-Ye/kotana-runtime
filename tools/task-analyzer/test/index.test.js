import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TaskAnalyzer } from "../src/index.js";

describe("TaskAnalyzer 库 API", () => {
  it("导入后通过实例分析文本，不读取 stdin", () => {
    const analyzer = new TaskAnalyzer();
    const result = analyzer.analyze("修复登录页面的 bug", {
      now: () => "2026-12-01T00:00:00.000Z",
    });

    assert.equal(result.schemaVersion, 1);
    assert.equal(result.analyzedAt, "2026-12-01T00:00:00.000Z");
    assert.equal(result.taskType.id, "coding");
    assert.ok(result.suggestedRole.length > 0);
  });

  it("实例可复用，每次分析独立返回", () => {
    const analyzer = new TaskAnalyzer();
    const first = analyzer.analyze("写一份 README 文档");
    const second = analyzer.analyze("部署服务并检查日志");

    assert.equal(first.taskType.id, "writing");
    assert.equal(second.taskType.id, "ops");
  });

  it("空文本明确报错", () => {
    assert.throws(() => new TaskAnalyzer().analyze("   "), /不能为空/);
  });
});
