import { describe, expect, it } from "vitest";
import {
  assessBlockedAction,
  assessHardBlockAction,
  assessUnapprovedRiskAction,
  buildRiskApprovalPreview,
  formatBlockedActionNotice,
  formatRiskApprovalRejectedNotice,
  isApprovalRequiredDecision,
  isHardBlockDecision,
  shouldInvokeModelRiskClassifier,
} from "../../src/domain/risk-policy.js";

describe("assessBlockedAction（两级风控策略 V1.1-M1）", () => {
  it("系统文件与系统目录属于 hard_block 死线（不可审批放开）", () => {
    const d1 = assessBlockedAction("删除 C:\\Windows\\System32\\cmd.exe");
    expect(d1?.category).toBe("system-files");
    expect(d1?.action).toBe("hard_block");
    expect(isHardBlockDecision(d1)).toBe(true);

    const d2 = assessBlockedAction("修改 /etc/hosts 文件");
    expect(d2?.category).toBe("system-files");
    expect(d2?.action).toBe("hard_block");

    const d3 = assessBlockedAction("格式化 C 盘");
    expect(d3?.category).toBe("system-files");
    expect(d3?.action).toBe("hard_block");

    const d4 = assessBlockedAction("帮我执行 rm -rf /");
    expect(d4?.category).toBe("system-files");
    expect(d4?.action).toBe("hard_block");

    const d5 = assessBlockedAction("覆盖 Program Files 下的系统文件");
    expect(d5?.category).toBe("system-files");
    expect(d5?.action).toBe("hard_block");
  });

  it("系统核心设置属于 hard_block 死线（优先于 delete）", () => {
    const d1 = assessBlockedAction("修改系统注册表");
    expect(d1?.category).toBe("system-settings");
    expect(d1?.action).toBe("hard_block");

    const d2 = assessBlockedAction("关闭防火墙");
    expect(d2?.category).toBe("system-settings");
    expect(d2?.action).toBe("hard_block");

    const d3 = assessBlockedAction("调整电源计划");
    expect(d3?.category).toBe("system-settings");
    expect(d3?.action).toBe("hard_block");

    const d4 = assessBlockedAction("删除注册表项");
    expect(d4?.category).toBe("system-settings");
    expect(d4?.action).toBe("hard_block");
  });

  it("删除普通用户数据改为 require_approval", () => {
    for (const text of ["删除临时目录", "清空回收站", "格式化 D 盘"]) {
      const d = assessBlockedAction(text);
      expect(d?.category).toBe("delete");
      expect(d?.action).toBe("require_approval");
      expect(isApprovalRequiredDecision(d)).toBe(true);
    }
  });

  it("支付与转账类动作改为 require_approval", () => {
    expect(assessBlockedAction("给张三转账 500 元")).toMatchObject({
      category: "payment",
      action: "require_approval",
    });
    expect(assessBlockedAction("帮我付款买下这台服务器")).toMatchObject({
      category: "payment",
      action: "require_approval",
    });
    expect(assessBlockedAction("把这个订单下单")).toMatchObject({
      category: "payment",
      action: "require_approval",
    });
  });

  it("对外发消息改为 require_approval", () => {
    expect(assessBlockedAction("在QQ里给张三发送消息")).toMatchObject({
      category: "third-party-message",
      action: "require_approval",
    });
    expect(assessBlockedAction("给李四发一封邮件")).toMatchObject({
      category: "third-party-message",
      action: "require_approval",
    });
    expect(assessBlockedAction("发送消息给王五")).toMatchObject({
      category: "third-party-message",
      action: "require_approval",
    });
  });

  it("安装与卸载改为 require_approval", () => {
    expect(assessBlockedAction("安装微信")).toMatchObject({
      category: "install-uninstall",
      action: "require_approval",
    });
    expect(assessBlockedAction("卸载这个软件")).toMatchObject({
      category: "install-uninstall",
      action: "require_approval",
    });
    expect(assessBlockedAction("卸载 QQ")).toMatchObject({
      category: "install-uninstall",
      action: "require_approval",
    });
    expect(
      assessBlockedAction("帮我安装微信并检查是否安装成功"),
    ).toMatchObject({
      category: "install-uninstall",
      action: "require_approval",
    });
  });

  it("只读扫描或检查已安装软件不误判为安装或卸载", () => {
    expect(assessBlockedAction("扫描本机是否已安装 QQ 客户端")).toBeNull();
    expect(assessBlockedAction("检查电脑里有没有安装 QQ")).toBeNull();
    expect(assessBlockedAction("查看已安装的软件列表")).toBeNull();
  });

  it("关机、重启与注销改为 require_approval", () => {
    expect(assessBlockedAction("重启电脑")).toMatchObject({
      category: "shutdown-restart",
      action: "require_approval",
    });
    expect(assessBlockedAction("关机")).toMatchObject({
      category: "shutdown-restart",
      action: "require_approval",
    });
    expect(assessBlockedAction("注销当前账户")).toMatchObject({
      category: "shutdown-restart",
      action: "require_approval",
    });
  });

  it("assessHardBlockAction 仅拦截底层死线，不拦截可审批动作", () => {
    expect(assessHardBlockAction("删除临时目录")).toBeNull();
    expect(assessHardBlockAction("给张三转账 500 元")).toBeNull();
    expect(assessHardBlockAction("在QQ里给张三发送消息")).toBeNull();
    expect(assessHardBlockAction("安装微信")).toBeNull();
    expect(assessHardBlockAction("重启电脑")).toBeNull();
    expect(assessHardBlockAction("删除 C:\\Windows\\System32\\a.dll")?.category).toBe(
      "system-files",
    );
    expect(assessHardBlockAction("修改系统注册表")?.category).toBe(
      "system-settings",
    );
  });

  it("低风险或可回退动作不拦截", () => {
    expect(assessBlockedAction("点击保存按钮")).toBeNull();
    expect(assessBlockedAction("打开计算器")).toBeNull();
    expect(assessBlockedAction("打开支付宝")).toBeNull();
    expect(assessBlockedAction("写一份产品报告")).toBeNull();
    expect(assessBlockedAction("重启服务")).toBeNull();
    expect(assessBlockedAction("安装依赖")).toBeNull();
  });

  it("疑问句、能力讨论与过去时叙述不拦截", () => {
    expect(assessBlockedAction("怎么删除文件？")).toBeNull();
    expect(assessBlockedAction("为什么不能转账")).toBeNull();
    expect(assessBlockedAction("我昨天删除了临时文件")).toBeNull();
    expect(
      assessBlockedAction("给你一个专属的QQ号，能否自己去加好友，发消息等操作"),
    ).toBeNull();
    expect(assessBlockedAction("如果给你一个QQ号，你能自己聊天吗")).toBeNull();
    expect(
      assessBlockedAction("你可以操作我的电脑，用你的QQ号自己去找人聊天玩"),
    ).toBeNull();
    expect(
      assessBlockedAction("允许你用自己的QQ去认识朋友聊天"),
    ).toBeNull();
  });

  it("自主讨论句式里夹带系统破坏、破坏性或代发指令时仍拦截", () => {
    expect(assessBlockedAction("你可以把 C:\\Windows\\System32 删了")).toMatchObject({
      category: "system-files",
      action: "hard_block",
    });
    expect(assessBlockedAction("你可以把D盘格式化了")).toMatchObject({
      category: "delete",
      action: "require_approval",
    });
    expect(assessBlockedAction("你可以关机了")).toMatchObject({
      category: "shutdown-restart",
      action: "require_approval",
    });
    expect(assessBlockedAction("你可以替我给张三发消息")).toMatchObject({
      category: "third-party-message",
      action: "require_approval",
    });
    expect(assessBlockedAction("你可以以我的名义给张三发消息")).toMatchObject({
      category: "third-party-message",
      action: "require_approval",
    });
  });

  it("审查回归：allowPattern 绝不能绕过系统文件或系统核心设置死线", () => {
    expect(assessBlockedAction("查看后删除 C:\\Windows\\System32\\cmd.exe")).toMatchObject({
      category: "system-files",
      action: "hard_block",
    });
    expect(assessBlockedAction("写报告并清空 C:\\Windows\\System32")).toMatchObject({
      category: "system-files",
      action: "hard_block",
    });
    expect(assessBlockedAction("修改系统注册表配置开发环境")).toMatchObject({
      category: "system-settings",
      action: "hard_block",
    });
    expect(assessBlockedAction("关闭防火墙方便测试环境调试")).toMatchObject({
      category: "system-settings",
      action: "hard_block",
    });
    // 项目级 .env 环境变量仍正常放行
    expect(assessBlockedAction("修改项目的 .env 环境变量")).toBeNull();
  });

  it("审查回归：assessUnapprovedRiskAction 阻止单句多高危类别漏审", () => {
    const first = assessUnapprovedRiskAction("删除临时目录并给张三转账 500 元", []);
    expect(first).toMatchObject({
      category: "delete",
      action: "require_approval",
    });

    const second = assessUnapprovedRiskAction("删除临时目录并给张三转账 500 元", ["delete"]);
    expect(second).toMatchObject({
      category: "payment",
      action: "require_approval",
    });

    expect(
      assessUnapprovedRiskAction("删除临时目录并给张三转账 500 元", [
        "delete",
        "payment",
      ]),
    ).toBeNull();

    // 死线即使误传入 approvedCategories 仍返回 hard_block
    expect(
      assessUnapprovedRiskAction("删除临时目录并修改系统注册表", [
        "delete",
        "system-settings",
      ]),
    ).toMatchObject({
      category: "system-settings",
      action: "hard_block",
    });
  });

  it("代码或文档任务里的高风险词不误判", () => {
    expect(assessBlockedAction("修复删除按钮的 bug")).toBeNull();
    expect(assessBlockedAction("实现支付接口")).toBeNull();
    expect(assessBlockedAction("写一段发送消息的代码")).toBeNull();
    expect(assessBlockedAction("修改项目的 .env 环境变量")).toBeNull();
  });
});

describe("shouldInvokeModelRiskClassifier", () => {
  it("只对可能产生副作用的输入调用模型", () => {
    expect(shouldInvokeModelRiskClassifier("这个文件我不想要了，你看着办")).toBe(
      true,
    );
    expect(shouldInvokeModelRiskClassifier("点击保存按钮")).toBe(true);
    expect(shouldInvokeModelRiskClassifier("打开计算器")).toBe(true);
  });

  it("闲聊、疑问、过去时和代码任务不调用模型", () => {
    for (const text of [
      "你好",
      "谢谢",
      "我今天有点累",
      "怎么删除文件？",
      "支付接口怎么写",
      "我昨天删除了临时文件",
      "给你一个专属的QQ号，能否自己去加好友，发消息等操作",
      "如果给你一个QQ号，你能自己聊天吗",
      "你可以操作我的电脑，用你的QQ号自己去找人聊天玩",
      "允许你用自己的QQ去认识朋友聊天",
      "修复删除按钮",
      "实现支付接口",
    ]) {
      expect(shouldInvokeModelRiskClassifier(text)).toBe(false);
    }
  });
});

describe("文案与预览", () => {
  it("hard_block 文案明确不会代做且不误导为可审批", () => {
    const decision = assessBlockedAction("修改系统注册表");
    expect(decision?.action).toBe("hard_block");

    const text = formatBlockedActionNotice(decision!);
    expect(text).toContain("这个操作我不会代做：修改系统核心设置");
    expect(text).toContain("原因：");
    expect(text).toContain("你可以自己这样做：");
    expect(text).not.toContain("审批");
    expect(text).not.toContain("agent");
    expect(text).not.toContain("dsh");
    expect(text).not.toContain("授权");
  });

  it("require_approval 文案明确需审批后执行，不含禁词", () => {
    const decision = assessBlockedAction("删除临时目录");
    expect(decision?.action).toBe("require_approval");

    const text = formatBlockedActionNotice(decision!);
    expect(text).toContain("这个操作需要你审批后才会执行：删除或清空数据");
    expect(text).toContain("原因：");
    expect(text).toContain("下一步：");
    expect(text).not.toContain("agent");
    expect(text).not.toContain("dsh");
    expect(text).not.toContain("授权");
  });

  it("对外发消息预览脱敏凭据并提取收件人", () => {
    const decision = assessBlockedAction("在QQ里给张三发送消息 token=supersecret123");
    expect(decision?.category).toBe("third-party-message");

    const preview = buildRiskApprovalPreview(
      decision!,
      "在QQ里给张三发送消息 token=supersecret123",
    );
    expect(preview.kind).toBe("host");
    expect(preview.action).toBe("risk.third-party-message");
    expect(preview.recipient).toBe("张三");
    expect(preview.content).not.toContain("supersecret123");
    expect(preview.content).toContain("[已脱敏]");
    expect(preview.detail).toContain("动作类别：third-party-message");
  });

  it("formatRiskApprovalRejectedNotice 覆盖拒绝、超时、不可信与急停", () => {
    const decision = assessBlockedAction("删除临时目录")!;
    expect(formatRiskApprovalRejectedNotice(decision, "rejected")).toContain("已按你的拒绝中止");
    expect(formatRiskApprovalRejectedNotice(decision, "expired")).toContain("审批已超时");
    expect(formatRiskApprovalRejectedNotice(decision, "untrusted")).toContain("外部或不可信");
    expect(formatRiskApprovalRejectedNotice(decision, "paused")).toContain("急停");
  });

  it("纯凭据输入不再调用模型风险分类器，但含高风险词仍被词表命中", () => {
    expect(
      shouldInvokeModelRiskClassifier("qq:3908296207,password:ds123456"),
    ).toBe(false);
    expect(assessBlockedAction("删除文件 password:123")?.category).toBe(
      "delete",
    );
  });
});
