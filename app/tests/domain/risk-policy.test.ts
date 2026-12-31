import { describe, expect, it } from "vitest";
import {
  assessBlockedAction,
  formatBlockedActionNotice,
  shouldInvokeModelRiskClassifier,
} from "../../src/domain/risk-policy.js";

describe("assessBlockedAction", () => {
  it("删除类动作直接阻断", () => {
    expect(assessBlockedAction("删除临时目录")?.category).toBe("delete");
    expect(assessBlockedAction("清空回收站")?.category).toBe("delete");
    expect(assessBlockedAction("格式化 D 盘")?.category).toBe("delete");
  });

  it("支付与转账类动作直接阻断", () => {
    expect(assessBlockedAction("给张三转账 500 元")?.category).toBe("payment");
    expect(assessBlockedAction("帮我付款买下这台服务器")?.category).toBe(
      "payment",
    );
    expect(assessBlockedAction("把这个订单下单")?.category).toBe("payment");
  });

  it("向第三方发消息直接阻断", () => {
    expect(
      assessBlockedAction("在QQ里给张三发送消息")?.category,
    ).toBe("third-party-message");
    expect(assessBlockedAction("给李四发一封邮件")?.category).toBe(
      "third-party-message",
    );
    expect(assessBlockedAction("发送消息给王五")?.category).toBe(
      "third-party-message",
    );
  });

  it("修改系统设置直接阻断", () => {
    expect(assessBlockedAction("修改系统注册表")?.category).toBe(
      "system-settings",
    );
    expect(assessBlockedAction("关闭防火墙")?.category).toBe("system-settings");
    expect(assessBlockedAction("调整电源计划")?.category).toBe(
      "system-settings",
    );
  });

  it("安装与卸载直接阻断", () => {
    expect(assessBlockedAction("安装微信")?.category).toBe("install-uninstall");
    expect(assessBlockedAction("卸载这个软件")?.category).toBe(
      "install-uninstall",
    );
    expect(assessBlockedAction("卸载 QQ")?.category).toBe("install-uninstall");
    expect(
      assessBlockedAction("帮我安装微信并检查是否安装成功")?.category,
    ).toBe("install-uninstall");
  });

  it("只读扫描或检查已安装软件不误判为安装或卸载", () => {
    expect(assessBlockedAction("扫描本机是否已安装 QQ 客户端")).toBeNull();
    expect(assessBlockedAction("检查电脑里有没有安装 QQ")).toBeNull();
    expect(assessBlockedAction("查看已安装的软件列表")).toBeNull();
  });

  it("关机、重启与注销直接阻断", () => {
    expect(assessBlockedAction("重启电脑")?.category).toBe("shutdown-restart");
    expect(assessBlockedAction("关机")?.category).toBe("shutdown-restart");
    expect(assessBlockedAction("注销当前账户")?.category).toBe(
      "shutdown-restart",
    );
  });

  it("低风险或可回退动作不阻断", () => {
    expect(assessBlockedAction("点击保存按钮")).toBeNull();
    expect(assessBlockedAction("打开计算器")).toBeNull();
    expect(assessBlockedAction("打开支付宝")).toBeNull();
    expect(assessBlockedAction("写一份产品报告")).toBeNull();
    expect(assessBlockedAction("重启服务")).toBeNull();
    expect(assessBlockedAction("安装依赖")).toBeNull();
  });

  it("疑问句、能力讨论与过去时叙述不阻断", () => {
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

  it("自主讨论句式里夹带破坏性或代发指令时仍严格阻断", () => {
    expect(assessBlockedAction("你可以把D盘格式化了")?.category).toBe("delete");
    expect(assessBlockedAction("你可以关机了")?.category).toBe(
      "shutdown-restart",
    );
    expect(assessBlockedAction("你可以替我给张三发消息")?.category).toBe(
      "third-party-message",
    );
    expect(
      assessBlockedAction("你可以以我的名义给张三发消息")?.category,
    ).toBe("third-party-message");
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

describe("formatBlockedActionNotice", () => {
  it("说明原因和用户可以自己怎么做，不出现内部实现术语", () => {
    const decision = assessBlockedAction("删除临时目录");

    expect(decision).not.toBeNull();

    const text = formatBlockedActionNotice(decision!);

    expect(text).toContain("这个操作我不会代做：删除或清空数据");
    expect(text).toContain("原因：");
    expect(text).toContain("你可以自己这样做：");
    expect(text).not.toContain("agent");
    expect(text).not.toContain("dsh");
    expect(text).not.toContain("审批");
    expect(text).not.toContain("白名单");
  });

  it("代发消息的阻断文案区分已登记AI社交与代替用户对外发信", () => {
    const decision = assessBlockedAction("在QQ里给张三发送消息");

    expect(decision?.category).toBe("third-party-message");

    const text = formatBlockedActionNotice(decision!);

    expect(text).toContain("代替你向他人发送消息");
    expect(text).toContain("已登记且对方知情同意");
    expect(text).toContain("/relations");
    expect(text).not.toContain("agent");
    expect(text).not.toContain("dsh");
    expect(text).not.toContain("审批");
    expect(text).not.toContain("白名单");
    expect(text).not.toContain("授权");
  });

  it("纯凭据输入不再调用模型风险分类器，但含高风险词仍被词表直接阻断", () => {
    expect(
      shouldInvokeModelRiskClassifier("qq:3908296207,password:ds123456"),
    ).toBe(false);
    expect(assessBlockedAction("删除文件 password:123")?.category).toBe(
      "delete",
    );
  });
});
