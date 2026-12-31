import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyzeTask, formatAnalysis } from "../src/analyze.js";

describe("analyzeTask", () => {
  it("识别编码任务并给出执行工程师岗位", () => {
    const result = analyzeTask("帮我修复登录页面的 bug，并补上回归测试");

    assert.equal(result.schemaVersion, 1);
    assert.equal(result.taskType.id, "coding");
    assert.equal(result.taskType.name, "编码实现");
    assert.equal(result.suggestedRole, "执行工程师");
    assert.equal(result.complexity, "medium");
    assert.deepEqual(result.skills, ["前端", "调试", "测试"]);
    assert.ok(result.keywords.includes("bug"));
    assert.ok(result.acceptanceCriteria.length > 0);
  });

  it("识别文档任务", () => {
    const result = analyzeTask("写一份 README 使用说明");

    assert.equal(result.taskType.id, "writing");
    assert.equal(result.suggestedRole, "文档写作");
    assert.deepEqual(result.skills, ["文档"]);
  });

  it("识别研究任务", () => {
    const result = analyzeTask("调研三个本地模型服务并对比它们支持的调用方法");

    assert.equal(result.taskType.id, "research");
    assert.equal(result.suggestedRole, "研究分析");
    assert.deepEqual(result.skills, ["研究"]);
  });

  it("识别运维任务", () => {
    const result = analyzeTask("把服务部署到服务器并配置 nginx");

    assert.equal(result.taskType.id, "ops");
    assert.equal(result.suggestedRole, "运维部署");
    assert.deepEqual(result.skills, ["运维"]);
  });

  it("识别数据任务", () => {
    const result = analyzeTask("统计这个月的用户数据并生成图表");

    assert.equal(result.taskType.id, "data");
    assert.equal(result.suggestedRole, "数据分析");
  });

  it("桌面端设置面板识别为编码任务而不是运维任务", () => {
    const result = analyzeTask(
      "给桌面端加一个设置面板，支持主题切换、快捷键配置，并同步到本地存储。",
    );

    assert.equal(result.taskType.id, "coding");
    assert.equal(result.complexity, "medium");
    assert.equal(result.suggestedRole, "执行工程师");
    assert.ok(result.skills.includes("UI"));
    assert.ok(result.skills.includes("存储"));
  });

  it("多交付物文档任务至少为中复杂度", () => {
    const result = analyzeTask(
      "写一份面向非技术用户的产品使用说明，包含截图和常见问题。",
    );

    assert.equal(result.taskType.id, "writing");
    assert.equal(result.complexity, "medium");
    assert.equal(result.suggestedRole, "文档写作");
    assert.ok(result.skills.includes("文档"));
  });

  it("迁移改造任务识别架构与存储技能", () => {
    const result = analyzeTask(
      "重构整个鉴权系统，把 session 存储迁移到 Redis，并保证并发登录性能，补全回归测试。",
    );

    assert.equal(result.taskType.id, "coding");
    assert.equal(result.complexity, "high");
    assert.ok(result.skills.includes("架构"));
    assert.ok(result.skills.includes("存储"));
  });

  it("多步骤运维任务识别为运维部署", () => {
    const result = analyzeTask(
      "把现有 Node 服务部署到新服务器，配置 nginx 和 HTTPS 证书，并加上监控和回滚方案。",
    );

    assert.equal(result.taskType.id, "ops");
    assert.equal(result.suggestedRole, "运维部署");
    assert.equal(result.complexity, "medium");
  });

  it("大范围改造标记为高复杂度", () => {
    const result = analyzeTask("重构整个鉴权系统，迁移数据库并保证并发性能");

    assert.equal(result.taskType.id, "coding");
    assert.equal(result.complexity, "high");
    assert.ok(result.risks.length > 0);
  });

  it("短任务标记为低复杂度", () => {
    const result = analyzeTask("修个错别字");

    assert.equal(result.complexity, "low");
    assert.ok(result.risks.some((risk) => risk.includes("描述较短")));
  });

  it("空文本直接报错", () => {
    assert.throws(() => analyzeTask("   "), /任务文本不能为空/u);
  });

  it("新增编码关键词不会再被归到运维", () => {
    const tasks = [
      "加一个设置面板",
      "调整界面交互",
      "支持主题切换",
      "增加快捷键按钮",
      "弹出弹窗",
      "同步到客户端",
    ];

    for (const task of tasks) {
      assert.equal(analyzeTask(task).taskType.id, "coding", task);
    }
  });

  it("配置不再单独把任务判成运维", () => {
    assert.equal(analyzeTask("修改服务器配置").taskType.id, "ops");
    assert.equal(analyzeTask("调整主题配置").taskType.id, "coding");
  });

  it("多步骤信号会把短任务提升到中复杂度", () => {
    const tasks = [
      "补充文档并检查",
      "补充文档以及检查",
      "补充文档包含检查",
      "补充文档支持检查",
      "整理资料、检查",
    ];

    for (const task of tasks) {
      assert.equal(analyzeTask(task).complexity, "medium", task);
    }

    // 没有多步骤信号的短任务仍然判低。
    assert.equal(analyzeTask("补充文档").complexity, "low");
  });

  it("新增技能规则可以识别", () => {
    const cases = [
      ["重构登录模块", "架构"],
      ["把 session 缓存到 Redis", "存储"],
      ["给设置面板加主题和快捷键", "UI"],
      ["使用说明要包含截图和常见问题", "文档"],
    ];

    for (const [task, skill] of cases) {
      assert.ok(
        analyzeTask(task).skills.includes(skill),
        `${task} 应识别 ${skill}`,
      );
    }
  });

  it("新增技能词会出现在命中关键词里", () => {
    const result = analyzeTask("使用说明要包含截图和常见问题");

    assert.ok(result.keywords.includes("截图"));
    assert.ok(result.keywords.includes("常见问题"));
  });

  it("允许注入时间", () => {
    const result = analyzeTask("写周报", { now: () => "2026-11-30T00:00:00.000Z" });

    assert.equal(result.analyzedAt, "2026-11-30T00:00:00.000Z");
  });

  it("输出 actionable 字段并在纯键值或无动作信号时提示风险", () => {
    const coding = analyzeTask("修复登录页面的 bug");
    assert.equal(coding.actionable, true);

    const doc = analyzeTask("写一份产品使用说明");
    assert.equal(doc.actionable, true);

    const kv = analyzeTask("qq:3908296207,password:ds123456");
    assert.equal(kv.actionable, false);
    assert.ok(
      kv.risks.some((risk) => risk.includes("未识别出明确的动作或交付目标")),
    );

    const plainId = analyzeTask("3908296207");
    assert.equal(plainId.actionable, false);
    assert.ok(
      plainId.risks.some((risk) => risk.includes("未识别出明确的动作或交付目标")),
    );
  });
});

describe("formatAnalysis", () => {
  it("输出任务类型、建议岗位和验收建议", () => {
    const report = formatAnalysis(analyzeTask("帮我修复登录页面的 bug，并补上回归测试"));

    assert.match(report, /任务分析：编码实现 \/ 中复杂度/u);
    assert.match(report, /建议岗位：执行工程师/u);
    assert.match(report, /关键技能：前端、调试、测试/u);
    assert.match(report, /验收建议：/u);
  });
});
