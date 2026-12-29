/**
 * 值班台独立检视 / 自检共享桩宿主（零外部依赖）。
 *
 * 同时服务于两种独立启动模式：
 * 1. 浏览器秒开检视（`pnpm console:preview` 或无 IPC 说明页点击进入）；
 * 2. Tauri 真窗口独立宿主（`scripts/standalone.mjs` 通过 stdio JSONL + 本地 HTTP 桩喂数）。
 *
 * 注意：此模块仅在显式开启独立检视或运行 `standalone.mjs` 时激活；
 * 生产环境由 Kotana 主程序拉起值班台时绝不触发，不掩盖真实连接错误。
 */
import type {
  ApprovalRequest,
  BudgetConfigView,
  BudgetCategory,
  CapabilitiesView,
  CognitionGatewayStatusView,
  CognitionModelRole,
  CognitionRoutingView,
  CollectorStatus,
  DispatchRecord,
  ExecutionControlView,
  InsightReport,
  Memory,
  MemoryType,
  OnboardingStatusView,
  OnboardingStepKey,
  OnboardingStepStatus,
  Persona,
  ProactiveStatus,
  ProviderConfigView,
  RunLogEvent,
  SelfCheckResultView,
  Session,
  SoftwareScanResult,
  StewardRecord,
  Task,
  UsagePricingView,
  UsageSummaryView,
  WatchStatus,
  WatchTriggerRecord,
  FactLogId,
  StorageHealthReport,
  StorageLogsClearResult,
} from "./types.ts";

/** 独立桩宿主对外提供的两个处理入口（对应 Tauri 的两个 invoke 命令）。 */
export interface StandaloneMockResponder {
  handleKotanaRequest(method: string, payload: unknown): unknown;
  handleLauncherRequest(method: string, path: string, payload: unknown): unknown;
}

/** 创建一份带内存状态（可发消息、可切会话、可审批、可改记忆与人格）的独立检视桩。 */
export function createStandaloneMockResponder(
  dataDir = "D:/kotana-standalone-preview",
): StandaloneMockResponder {
  const now = Date.now();
  const iso = (offsetMs = 0) => new Date(now + offsetMs).toISOString();

  let provider: ProviderConfigView = {
    provider: "deepseek",
    model: "deepseek-chat",
    baseUrl: "https://api.deepseek.com",
    timeoutMs: 60_000,
    hasApiKey: true,
    maxRetries: 2,
    rateLimitMaxRequests: 60,
    rateLimitWindowMs: 60_000,
  };

  let persona: Persona = {
    name: "大肥鱼",
    summary: "负责接话、记事、验收汇报；复杂代码与文档自动分给本机执行者处理。",
    description: "本地优先、温和利落的个人管家。",
    updatedAt: iso(-3_600_000),
  };

  let proactive: ProactiveStatus = {
    settings: {
      enabled: true,
      intervalMinutes: 90,
      lastTriggeredAt: iso(-1_800_000),
    },
    running: true,
  };

  let petMockSettings: {
    skinId: string;
    skinMode: "manual" | "follow-provider";
    layerMode: "topmost" | "normal" | "bottom";
    scale: number;
    locked: boolean;
    confineToScreen: boolean;
    casualEnabled: boolean;
    walkEnabled: boolean;
    sleepAfterMinutes: number;
    muted: boolean;
    volume: number;
  } = {
    skinId: "deepseek",
    skinMode: "manual",
    layerMode: "topmost",
    scale: 1,
    locked: false,
    confineToScreen: true,
    casualEnabled: true,
    walkEnabled: false,
    sleepAfterMinutes: 0,
    muted: false,
    volume: 0.8,
  };

  let executionControl: ExecutionControlView = {
    paused: false,
  };

  let activeSessionId = "kotana-companion";

  let sessions: Session[] = [
    {
      id: "kotana-companion",
      title: "长期陪伴会话",
      kind: "companion",
      status: "active",
      createdAt: iso(-86_400_000),
      updatedAt: iso(-120_000),
      messages: [
        {
          id: "msg-1",
          role: "assistant",
          content:
            "看你已经在编辑器里连续专注 **1 小时 15 分钟** 啦，起来活动一下肩膀吧～\n顺便汇报一声：上午你在 CLI 里交代的目录校验规则，我已经记进记忆里了。",
          metadata: { proactive: true },
          createdAt: iso(-1_800_000),
        },
        {
          id: "msg-2",
          role: "user",
          content: "帮我让 dsh 跑一下 watch-dispatch 的单测，看看指纹去重有没有回归问题。",
          metadata: { origin: "qq" },
          createdAt: iso(-300_000),
        },
        {
          id: "msg-3",
          role: "assistant",
          content:
            "`dsh` 已经跑完了，18 条断言全部通过：\n```bash\n✓ test/fingerprint.test.ts (8 tests) 142ms\n✓ test/stability-detector.test.ts (6 tests) 98ms\n✓ test/watch-service.test.ts (4 tests) 210ms\n```\n你可以在下方输入框直接试发消息、切换右上角三套主题，或点击头像测试上传与历史记录删除。",
          createdAt: iso(-240_000),
        },
      ],
    },
    {
      id: "session-work-1",
      title: "便携包校验排查",
      kind: "standard",
      status: "active",
      createdAt: iso(-172_800_000),
      updatedAt: iso(-43_200_000),
      messages: [
        {
          id: "msg-w1",
          role: "user",
          content: "记录一下：安装便携包前必须先做清单哈希校验。",
          metadata: { origin: "cli" },
          createdAt: iso(-43_300_000),
        },
        {
          id: "msg-w2",
          role: "assistant",
          content: "明白，已把便携包二次哈希校验写入指示记忆。",
          createdAt: iso(-43_200_000),
        },
      ],
    },
  ];

  let memories: Memory[] = [
    {
      id: "mem-1",
      type: "preference",
      content: "按模块推进开发，每完成一个模块跑完验证并提醒开启新会话",
      status: "active",
      tags: ["workflow"],
      source: "web",
      sessionKind: "companion",
      createdAt: iso(-7_200_000),
      updatedAt: iso(-7_200_000),
    },
    {
      id: "mem-2",
      type: "instruction",
      content: "便携包全新目录安装需先校验 portable-manifest.json 再原子落地",
      status: "active",
      tags: ["launcher"],
      source: "cli",
      sessionKind: "standard",
      createdAt: iso(-43_200_000),
      updatedAt: iso(-43_200_000),
    },
    {
      id: "mem-3",
      type: "event",
      content: "watch-dispatch 指纹去重单测验收通过",
      status: "active",
      source: "qq",
      sessionKind: "companion",
      createdAt: iso(-240_000),
      updatedAt: iso(-240_000),
    },
  ];

  let approvals: ApprovalRequest[] = [
    {
      schemaVersion: 1,
      id: "appr-demo-1",
      origin: "qq",
      taskId: "dsp-demo-2",
      title: "向「飞书 - 周报草稿」输入框填入 186 字验收摘要",
      detail: "type_text (186 字)",
      taskText: "把今天的单测验收结论填进飞书周报草稿窗口，不点发送",
      toolName: "type_text",
      argsPreview: 'window="飞书 - 研发周报草稿" text="本周完成值班台 chat 界面重构…"',
      preview: {
        kind: "desktop",
        action: "输入文本",
        target: "Feishu",
        window: "飞书 - 研发周报草稿",
        element: "正文编辑区",
        content: "本周完成值班台 chat 界面重构与独立自检模式（共 186 字）",
        summary: "向飞书周报草稿编辑框填入汇总段落，不触发发送动作",
        detail: "示例历史桌面审批记录",
      },
      risk: "write",
      createdAt: iso(-15_000),
      expiresAt: iso(180_000),
      status: "pending",
    },
  ];

  let dispatches: DispatchRecord[] = [
    {
      id: "dsp-demo-1",
      status: "completed",
      text: "跑一下 watch-dispatch 的单测",
      capability: "code.dev",
      capabilityLabel: "代码开发",
      agentId: "dsh",
      agentName: "dsh",
      durationMs: 26_400,
      conclusion: "3 个测试文件共 18 项断言全部通过。",
      createdAt: iso(-300_000),
      updatedAt: iso(-273_600),
      steps: [
        {
          schemaVersion: 1,
          dispatchId: "dsp-demo-1",
          at: iso(-298_000),
          kind: "status",
          title: "识别为代码开发任务，分给执行者 dsh",
        },
        {
          schemaVersion: 1,
          dispatchId: "dsp-demo-1",
          at: iso(-280_000),
          kind: "tool_call",
          title: "执行测试套件并收集断言结果",
        },
        {
          schemaVersion: 1,
          dispatchId: "dsp-demo-1",
          at: iso(-273_600),
          kind: "final",
          title: "18 项断言通过，管家验收完成",
        },
      ],
      artifacts: [
        {
          label: "fingerprint.test.ts",
          path: "packages/watch-dispatch/test/fingerprint.test.ts",
          kind: "file",
        },
      ],
    },
  ];

  const tasks: Task[] = [];
  const steward: StewardRecord[] = [];
  const logs: RunLogEvent[] = [
    {
      schemaVersion: 1,
      eventId: "log-1",
      eventType: "run.completed",
      level: "info",
      occurredAt: iso(-240_000),
      runId: "dsp-demo-1",
      sessionId: "kotana-companion",
      payload: { summary: "独立检视示例日志：单测验收完成" },
    },
  ];

  let collector: CollectorStatus = {
    running: true,
    paused: false,
    dataDir: `${dataDir}/collector`,
    dbPath: `${dataDir}/collector/events.db`,
    todayTotal: 1_842,
    totalEvents: 12_480,
    lastEventAt: iso(-10_000),
  };

  const insight: InsightReport = {
    from: now - 25_200_000,
    to: now,
    text: "今日主要在 VS Code 与浏览器中专注开发。",
    analysis: {
      from: now - 25_200_000,
      to: now,
      spanMs: 25_200_000,
      activeMs: 16_560_000,
      idleMs: 3_600_000,
      unrecordedMs: 5_040_000,
      switches: 64,
      clickCount: 820,
      firstActivity: now - 25_200_000,
      lastActivity: now - 10_000,
      focus: {
        longestMs: 4_500_000,
        longestApp: "Visual Studio Code",
        avgSegmentMs: 1_500_000,
      },
      apps: [
        {
          name: "Visual Studio Code",
          apps: ["Code.exe"],
          category: "coding",
          ms: 10_080_000,
        },
        {
          name: "Microsoft Edge",
          apps: ["msedge.exe"],
          category: "browser",
          ms: 3_960_000,
        },
        {
          name: "Windows Terminal",
          apps: ["WindowsTerminal.exe"],
          category: "terminal",
          ms: 2_520_000,
        },
      ],
      searches: [],
      gaps: [],
    },
  };

  const software: SoftwareScanResult = {
    schemaVersion: 1,
    scannedAt: iso(-600_000),
    platform: "win32",
    drives: ["C:"],
    items: [
      {
        id: "vscode",
        name: "Visual Studio Code",
        kind: "cli",
        available: true,
        callable: true,
        command: "code",
        version: "1.96.0",
        capabilities: ["代码编辑"],
        tasks: ["打开工作区或文件"],
        methods: ["code <path>"],
        alternatives: [],
      },
      {
        id: "obsidian",
        name: "Obsidian",
        kind: "app",
        available: true,
        callable: true,
        path: "C:/Program Files/Obsidian/Obsidian.exe",
        version: "1.7.7",
        capabilities: ["笔记查看"],
        tasks: ["打开本地知识笔记"],
        methods: ["直接启动可执行文件"],
        alternatives: [],
      },
    ],
  };

  const capabilities: CapabilitiesView = {
    schemaVersion: 1,
    scannedAt: iso(-300_000),
    self: {
      id: "kotana",
      name: "Kotana 自己做",
      capabilities: [
        { capability: "app.launch", label: "启动软件", available: true },
        { capability: "browser.open", label: "打开网页", available: true },
      ],
    },
    executors: [
      {
        id: "dsh",
        name: "dsh",
        status: "available",
        statusLabel: "可用",
        capabilities: [{ capability: "code.dev", label: "代码开发", available: true }],
      },
      {
        id: "doubao",
        name: "豆包",
        status: "available",
        statusLabel: "可用",
        capabilities: [{ capability: "doc.process", label: "文档处理", available: true }],
      },
    ],
    rules: [],
    examples: [],
    scenarios: [
      {
        id: "demo.code",
        title: "派给 dsh 检查类型",
        prompt: "帮我让 dsh 检查当前工作区的 TypeScript 类型",
        capability: "code.dev",
        capabilityLabel: "代码开发",
        executorId: "dsh",
        executorName: "dsh",
        etaLabel: "约 20 秒",
        recommended: true,
      },
      {
        id: "demo.doc",
        title: "派给豆包整理简报",
        prompt: "让豆包把今天的改动要点整理成三段简报",
        capability: "doc.process",
        capabilityLabel: "文档处理",
        executorId: "doubao",
        executorName: "豆包",
        etaLabel: "约 15 秒",
        recommended: false,
      },
      {
        id: "demo.launch",
        title: "打开 VS Code",
        prompt: "打开 Visual Studio Code",
        capability: "app.launch",
        capabilityLabel: "启动软件",
        executorId: "kotana",
        executorName: "Kotana 自己做",
        etaLabel: "几秒内",
        recommended: false,
      },
    ],
    software: {
      scanned: true,
      callableCount: 2,
    },
  };

  let onboarding: OnboardingStatusView = {
    schemaVersion: 1,
    steps: {
      provider: "done",
      agent: "done",
      qq: "done",
      firstChat: "done",
    },
    detected: {
      provider: true,
      agent: true,
      qq: true,
      firstChat: true,
    },
    dismissed: true,
    started: false,
    completed: true,
    updatedAt: iso(-86_400_000),
  };

  let watchStatus: WatchStatus = {
    settings: { enabled: false, rules: [] },
    running: false,
    activeDirectories: [],
  };
  const watchRecords: WatchTriggerRecord[] = [];

  let pricing: UsagePricingView = {
    currency: "CNY",
    models: {
      "deepseek-chat": { inputPerMillionTokens: 2, outputPerMillionTokens: 8 },
    },
  };

  let budgetConfig: BudgetConfigView = {
    schemaVersion: 1,
    monthlyLimit: 100,
    currency: "CNY",
    allocations: {
      chat: 35,
      autonomous_decision: 15,
      memory: 12,
      learning: 10,
      reflection: 8,
      multimodal: 10,
      reserve: 10,
    },
    fallbackPricing: { inputPerMillionTokens: 4, outputPerMillionTokens: 16 },
    thresholds: { warn: 0.6, throttle: 0.8, chatOnly: 0.9, hardStop: 0.95 },
  };

  let configuredRoles: Partial<Record<CognitionModelRole, string>> = {};

  const buildCognitionRouting = (): CognitionRoutingView => ({
    defaultProvider: provider.provider,
    defaultModel: provider.model,
    roles: [
      {
        role: "chat",
        label: "日常对话",
        provider: provider.provider,
        model: configuredRoles.chat ?? provider.model,
        configuredModel: configuredRoles.chat ?? null,
      },
      {
        role: "lightweight",
        label: "轻量任务",
        provider: provider.provider,
        model: configuredRoles.lightweight ?? provider.model,
        configuredModel: configuredRoles.lightweight ?? null,
      },
      {
        role: "reasoning",
        label: "深度推理",
        provider: provider.provider,
        model: configuredRoles.reasoning ?? provider.model,
        configuredModel: configuredRoles.reasoning ?? null,
      },
      {
        role: "vision",
        label: "视觉多模态",
        provider: provider.provider,
        model: configuredRoles.vision ?? provider.model,
        configuredModel: configuredRoles.vision ?? null,
      },
    ],
  });

  const buildBudgetStatus = (): CognitionGatewayStatusView => {
    const monthDate = new Date(now);
    const month = `${monthDate.getFullYear()}-${String(monthDate.getMonth() + 1).padStart(2, "0")}`;
    const spentMap: Record<BudgetCategory, number> = {
      chat: 12.4,
      autonomous_decision: 2.1,
      memory: 1.6,
      learning: 0.8,
      reflection: 0.5,
      multimodal: 0,
      reserve: 0,
    };
    const settledAmount = Object.values(spentMap).reduce((sum, v) => sum + v, 0);
    const usageRatio =
      budgetConfig.monthlyLimit > 0
        ? Math.round((settledAmount / budgetConfig.monthlyLimit) * 10_000) / 10_000
        : 1;
    const waterline =
      usageRatio >= budgetConfig.thresholds.hardStop
        ? "exhausted"
        : usageRatio >= budgetConfig.thresholds.chatOnly
          ? "chat_only"
          : usageRatio >= budgetConfig.thresholds.throttle
            ? "throttle"
            : usageRatio >= budgetConfig.thresholds.warn
              ? "warning"
              : "normal";
    const labels: Record<BudgetCategory, string> = {
      chat: "日常交流",
      autonomous_decision: "自主决策",
      memory: "记忆处理",
      learning: "学习探索",
      reflection: "反思总结",
      multimodal: "多模态",
      reserve: "弹性预留",
    };

    return {
      paused: executionControl.paused,
      budget: {
        month,
        currency: budgetConfig.currency,
        monthlyLimit: budgetConfig.monthlyLimit,
        settledAmount,
        reservedAmount: 0,
        effectiveSpent: settledAmount,
        remainingAmount: Math.max(0, budgetConfig.monthlyLimit - settledAmount),
        usageRatio,
        waterline,
        activeReservations: 0,
        conservativeSettlementCount: 0,
        totalSettlementCount: 8,
        thresholds: budgetConfig.thresholds,
        byCategory: (Object.keys(labels) as BudgetCategory[]).map((category) => {
          const allocated = budgetConfig.allocations[category];
          const spent = spentMap[category];
          return {
            category,
            label: labels[category],
            allocated,
            spent,
            reserved: 0,
            ratio: allocated > 0 ? spent / allocated : spent > 0 ? 1 : 0,
          };
        }),
      },
      routing: buildCognitionRouting(),
      counters: { L0: 120, L1: 42, L2: 5, L3: 8, L4: 1 },
      blockedByBudgetCount: 0,
      blockedByPauseCount: 0,
      lastNetworkError: null,
    };
  };

  const doctor: SelfCheckResultView = {
    schemaVersion: 1,
    type: "self-check",
    checkedAt: iso(-600_000),
    overall: "pass",
    blocking: false,
    checks: [
      {
        id: "data-dir",
        title: "独立检视数据目录可写",
        status: "pass",
        summary: `当前使用独立目录 ${dataDir}`,
        blocking: false,
      },
    ],
  };

  let mockFactLogs: {
    id: FactLogId;
    label: string;
    relativePath: string;
    description: string;
    exists: boolean;
    bytes: number;
    lines: number;
  }[] = [
    {
      id: "dispatch-events",
      label: "派活状态事实日志",
      relativePath: "steward/dispatch-events.jsonl",
      description: "记录工单生命周期状态迁移，清理后历史工单状态将不再展示。",
      exists: true,
      bytes: 18_432,
      lines: 42,
    },
    {
      id: "dispatch-steps",
      label: "派活中间步骤日志",
      relativePath: "steward/dispatch-steps.jsonl",
      description: "记录执行者工具调用与过程步骤，通常增长最快。",
      exists: true,
      bytes: 642_048,
      lines: 1_240,
    },
    {
      id: "dispatches",
      label: "派活验收报告日志",
      relativePath: "steward/dispatches.jsonl",
      description: "记录已完成派活的验收报告摘要。",
      exists: true,
      bytes: 8_192,
      lines: 18,
    },
    {
      id: "approvals",
      label: "审批审计日志",
      relativePath: "approvals/approvals.jsonl",
      description: "记录桌面写操作审批的请求、答复与过期事实。",
      exists: true,
      bytes: 4_096,
      lines: 12,
    },
    {
      id: "control-audit",
      label: "控制面审计日志",
      relativePath: "control/audit.jsonl",
      description: "记录值班台与控制接口的写操作、限流与拒绝事实。",
      exists: true,
      bytes: 12_288,
      lines: 36,
    },
    {
      id: "blocked-actions",
      label: "风险阻断审计日志",
      relativePath: "risk/blocked-actions.jsonl",
      description: "记录被领域规则或风险模型拦截的高风险操作。",
      exists: false,
      bytes: 0,
      lines: 0,
    },
    {
      id: "watch-records",
      label: "自动派活触发记录",
      relativePath: "watch/records.jsonl",
      description: "记录目录监听触发的自动派活历史。",
      exists: false,
      bytes: 0,
      lines: 0,
    },
  ];

  function buildStorageHealth(): StorageHealthReport {
    const thresholds = {
      maxFileBytes: 10 * 1024 * 1024,
      maxFileLines: 10_000,
      maxTotalBytes: 50 * 1024 * 1024,
      maxTotalLines: 50_000,
    };
    let totalBytes = 0;
    let totalLines = 0;
    const exceededIds: FactLogId[] = [];
    const entries = mockFactLogs.map((item) => {
      totalBytes += item.bytes;
      totalLines += item.lines;
      const reasons: ("bytes" | "lines")[] = [];
      if (item.bytes >= thresholds.maxFileBytes) reasons.push("bytes");
      if (item.lines >= thresholds.maxFileLines) reasons.push("lines");
      const exceeded = reasons.length > 0;
      if (exceeded) exceededIds.push(item.id);
      return {
        ...item,
        exceeded,
        reasons,
        byteRatio: Math.round((item.bytes / thresholds.maxFileBytes) * 1000) / 1000,
        lineRatio: Math.round((item.lines / thresholds.maxFileLines) * 1000) / 1000,
      };
    });
    const totalReasons: ("bytes" | "lines")[] = [];
    if (totalBytes >= thresholds.maxTotalBytes) totalReasons.push("bytes");
    if (totalLines >= thresholds.maxTotalLines) totalReasons.push("lines");
    const totalExceeded = totalReasons.length > 0;
    const status = exceededIds.length > 0 || totalExceeded ? "warn" : "ok";
    return {
      schemaVersion: 1,
      checkedAt: new Date().toISOString(),
      status,
      thresholds,
      totalBytes,
      totalLines,
      totalExceeded,
      totalReasons,
      entries,
      exceededIds,
      summary:
        status === "ok"
          ? `事实日志共 ${(totalBytes / 1024).toFixed(1)} KB / ${totalLines.toLocaleString("zh-CN")} 条，均在阈值内。`
          : "存在超阈值事实日志，建议清理。",
    };
  }

  function buildUsageSummary(): UsageSummaryView {
    const windowView = {
      from: iso(-86_400_000),
      to: iso(),
      totals: {
        modelCalls: 12,
        promptTokens: 18_400,
        completionTokens: 4_200,
        totalTokens: 22_600,
        unknownUsageCalls: 0,
        partialUsageCalls: 0,
        dispatches: dispatches.length,
        dispatchDurationMs: 26_400,
        degradedDispatches: 0,
      },
      byChannel: [
        {
          channel: "web" as const,
          calls: 7,
          promptTokens: 10_400,
          completionTokens: 2_400,
          totalTokens: 12_800,
          unknownUsageCalls: 0,
        },
        {
          channel: "qq" as const,
          calls: 5,
          promptTokens: 8_000,
          completionTokens: 1_800,
          totalTokens: 9_800,
          unknownUsageCalls: 0,
        },
      ],
      byModel: [
        {
          model: "deepseek-chat",
          calls: 12,
          promptTokens: 18_400,
          completionTokens: 4_200,
          totalTokens: 22_600,
          unknownUsageCalls: 0,
          cost: 0.0704,
        },
      ],
      byAgent: [
        {
          agentId: "dsh",
          agentName: "dsh",
          dispatches: dispatches.length,
          durationMs: 26_400,
          degradedDispatches: 0,
          completed: dispatches.length,
          failed: 0,
        },
      ],
      cost: {
        amount: 0.0704,
        currency: "CNY",
        available: true,
        incomplete: false,
        unpricedModels: [],
      },
    };
    return {
      schemaVersion: 1,
      generatedAt: iso(),
      today: windowView,
      last7Days: windowView,
      pricing: {
        configured: true,
        currency: pricing.currency,
        unpricedModels: [],
      },
    };
  }

  function handleChatSend(rawText: string) {
    const text = rawText.trim();
    const at = new Date().toISOString();
    const userMsg = {
      id: `msg-u-${Date.now().toString(36)}`,
      role: "user" as const,
      content: text,
      metadata: { origin: "web" },
      createdAt: at,
    };

    const isCode = /dsh|类型|typecheck|代码|单测/iu.test(text);
    const isDoc = /豆包|简报|日报|整理|文档/iu.test(text);
    const isDirect = /^打开/u.test(text);

    let createdDispatch: DispatchRecord | null = null;
    if (isCode || isDoc || isDirect) {
      const capabilityLabel = isCode
        ? "代码开发"
        : isDoc
          ? "文档处理"
          : "启动软件";
      const agentId = isCode ? "dsh" : isDoc ? "doubao" : "kotana";
      const agentName = isCode ? "dsh" : isDoc ? "豆包" : "Kotana 自己做";
      createdDispatch = {
        id: `dsp-${Date.now().toString(36).slice(-5)}`,
        status: "completed",
        text,
        capability: isCode ? "code.dev" : isDoc ? "doc.process" : "app.launch",
        capabilityLabel,
        agentId,
        agentName,
        durationMs: 1_250,
        conclusion: `独立检视模拟执行完成：已按「${capabilityLabel}」路由给 ${agentName}。`,
        createdAt: at,
        updatedAt: new Date(Date.now() + 200).toISOString(),
        steps: [
          {
            schemaVersion: 1,
            dispatchId: "dsp-sim",
            at,
            kind: "status",
            title: `识别为${capabilityLabel}，分给 ${agentName}`,
          },
          {
            schemaVersion: 1,
            dispatchId: "dsp-sim",
            at: new Date(Date.now() + 200).toISOString(),
            kind: "final",
            title: "模拟执行完毕并通过验收",
          },
        ],
      };
      dispatches = [createdDispatch, ...dispatches];
    }

    const replyText = createdDispatch
      ? `（独立检视模拟回复）已替你把「**${text}**」交给 **${createdDispatch.agentName}** 处理妥当！`
      : `（独立检视模拟回复）收到你的消息：「${text}」。当前为独立界面检视模式，连上 Kotana 主程序后这里会直接走真实模型与持久会话。`;

    const assistantMsg = {
      id: `msg-a-${Date.now().toString(36)}`,
      role: "assistant" as const,
      content: replyText,
      createdAt: new Date(Date.now() + 250).toISOString(),
    };

    sessions = sessions.map((session) =>
      session.id === activeSessionId
        ? {
            ...session,
            updatedAt: assistantMsg.createdAt,
            messages: [...session.messages, userMsg, assistantMsg],
          }
        : session,
    );

    const newMem: Memory = {
      id: `mem-${Date.now().toString(36)}`,
      type: "note",
      content: `检视会话记录：${text.slice(0, 36)}`,
      status: "active",
      source: "web",
      sessionKind: "companion",
      createdAt: assistantMsg.createdAt,
      updatedAt: assistantMsg.createdAt,
    };
    memories = [newMem, ...memories];

    return {
      text: replyText,
      dispatch: createdDispatch,
      error: null,
      memoryWritten: [
        { id: newMem.id, type: newMem.type, content: newMem.content },
      ],
    };
  }

  function handleKotanaRequest(method: string, payload: unknown): unknown {
    const args =
      typeof payload === "object" && payload !== null
        ? (payload as Record<string, unknown>)
        : {};

    switch (method) {
      case "metadata.get":
        return {
          provider,
          activeSessionId,
          embedding: { enabled: true, model: "BAAI/bge-m3", error: null },
        };
      case "state.get":
        return {
          mode: { id: "mode-1", mode: "work", changedAt: iso(-3_600_000) },
          tasks,
          updatedAt: iso(),
        };
      case "session.list":
        return sessions;
      case "session.get":
        return (
          sessions.find((item) => item.id === args["sessionId"]) ?? null
        );
      case "session.activate": {
        const target = sessions.find((item) => item.id === args["sessionId"]);
        if (!target) throw new Error("会话不存在");
        activeSessionId = target.id;
        return target;
      }
      case "task.list":
        return tasks;
      case "task.get": {
        const found = tasks.find((item) => item.id === args["taskId"]);
        if (!found) throw new Error("任务不存在");
        return found;
      }
      case "memory.list":
        return memories;
      case "memory.get":
        return memories.find((item) => item.id === args["id"]) ?? null;
      case "memory.search": {
        const q = String(args["query"] ?? "").trim().toLowerCase();
        return q
          ? memories.filter((item) => item.content.toLowerCase().includes(q))
          : memories;
      }
      case "memory.update": {
        const id = String(args["id"] ?? "");
        const found = memories.find((item) => item.id === id);
        if (!found) throw new Error("记忆不存在");
        const updated: Memory = {
          ...found,
          content:
            typeof args["content"] === "string" ? args["content"] : found.content,
          type: (args["type"] as MemoryType | undefined) ?? found.type,
          ...(Array.isArray(args["tags"])
            ? { tags: args["tags"] as string[] }
            : {}),
          updatedAt: new Date().toISOString(),
        };
        memories = memories.map((item) => (item.id === id ? updated : item));
        return updated;
      }
      case "memory.archive": {
        const id = String(args["id"] ?? "");
        const found = memories.find((item) => item.id === id);
        if (!found) throw new Error("记忆不存在");
        const archived: Memory = {
          ...found,
          status: "archived",
          updatedAt: new Date().toISOString(),
        };
        memories = memories.map((item) => (item.id === id ? archived : item));
        return archived;
      }
      case "memory.delete": {
        const id = String(args["id"] ?? "");
        const before = memories.length;
        memories = memories.filter((item) => item.id !== id);
        return memories.length < before;
      }
      case "memory.export":
        return JSON.stringify(
          { schemaVersion: 1, count: memories.length, items: memories },
          null,
          2,
        );
      case "persona.get":
        return persona;
      case "persona.update":
        persona = {
          name:
            typeof args["name"] === "string" && args["name"].trim()
              ? args["name"].trim()
              : persona.name,
          summary:
            typeof args["summary"] === "string"
              ? args["summary"]
              : persona.summary,
          description:
            typeof args["description"] === "string"
              ? args["description"]
              : persona.description,
          updatedAt: new Date().toISOString(),
        };
        return persona;
      case "persona.reset":
        persona = {
          name: "大肥鱼",
          summary: "负责接话、记事、验收汇报；复杂代码与文档自动分给本机执行者处理。",
          description: "本地优先、温和利落的个人管家。",
          updatedAt: new Date().toISOString(),
        };
        return persona;
      case "proactive.get":
        return proactive;
      case "proactive.update":
        proactive = {
          ...proactive,
          settings: {
            ...proactive.settings,
            ...(typeof args["enabled"] === "boolean"
              ? { enabled: args["enabled"] }
              : {}),
            ...(typeof args["intervalMinutes"] === "number"
              ? { intervalMinutes: args["intervalMinutes"] }
              : {}),
          },
        };
        return proactive;
      case "proactive.trigger":
        return { text: "嗨，独立检视模式下触发了一次主动问候示例～" };
      case "pet.get":
        return {
          running: false,
          skinId: petMockSettings.skinId,
          hasSkins: true,
          settings: petMockSettings,
          skins: [],
        };
      case "pet.update":
        petMockSettings = {
          ...petMockSettings,
          ...(typeof args["skinId"] === "string"
            ? { skinId: args["skinId"] }
            : {}),
          ...(args["skinMode"] === "manual" ||
          args["skinMode"] === "follow-provider"
            ? { skinMode: args["skinMode"] }
            : {}),
          ...(args["layerMode"] === "topmost" ||
          args["layerMode"] === "normal" ||
          args["layerMode"] === "bottom"
            ? { layerMode: args["layerMode"] }
            : {}),
          ...(typeof args["scale"] === "number" ? { scale: args["scale"] } : {}),
          ...(typeof args["locked"] === "boolean"
            ? { locked: args["locked"] }
            : {}),
          ...(typeof args["casualEnabled"] === "boolean"
            ? { casualEnabled: args["casualEnabled"] }
            : {}),
          ...(typeof args["walkEnabled"] === "boolean"
            ? { walkEnabled: args["walkEnabled"] }
            : {}),
          ...(typeof args["sleepAfterMinutes"] === "number"
            ? { sleepAfterMinutes: args["sleepAfterMinutes"] }
            : {}),
          ...(typeof args["muted"] === "boolean" ? { muted: args["muted"] } : {}),
          ...(typeof args["volume"] === "number"
            ? { volume: args["volume"] }
            : {}),
        };
        return {
          running: false,
          skinId: petMockSettings.skinId,
          hasSkins: true,
          settings: petMockSettings,
          skins: [],
        };
      case "pet.skins.refresh":
        return { ok: true, skins: [] };
      case "pet.action.play":
        return { ok: true };
      case "activity.digest":
      case "activity.remember":
        return { ok: true };
      case "steward.history":
        return steward;
      case "dispatch.list":
        return dispatches;
      case "dispatch.get":
        return dispatches.find((item) => item.id === args["id"]) ?? null;
      case "dispatch.cancel": {
        const id = String(args["id"] ?? "");
        dispatches = dispatches.map((item) =>
          item.id === id
            ? { ...item, status: "cancelled", updatedAt: new Date().toISOString() }
            : item,
        );
        return { canceled: true };
      }
      case "dispatch.retry": {
        const source = dispatches.find((item) => item.id === args["id"]);
        if (!source) return null;
        const retried: DispatchRecord = {
          ...source,
          id: `dsp-retry-${Date.now().toString(36).slice(-4)}`,
          status: "completed",
          retryOf: source.id,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        dispatches = [retried, ...dispatches];
        return retried;
      }
      case "watch.get":
        return watchStatus;
      case "watch.update":
        watchStatus = {
          ...watchStatus,
          settings: {
            enabled:
              typeof args["enabled"] === "boolean"
                ? args["enabled"]
                : watchStatus.settings.enabled,
            rules: Array.isArray(args["rules"])
              ? (args["rules"] as WatchStatus["settings"]["rules"])
              : watchStatus.settings.rules,
          },
        };
        return watchStatus;
      case "watch.records":
        return watchRecords;
      case "control.get":
        return executionControl;
      case "control.pause":
        executionControl = {
          paused: true,
          pausedAt: new Date().toISOString(),
          reason: typeof args["reason"] === "string" ? args["reason"] : "手动急停",
          stopped: 0,
        };
        return executionControl;
      case "control.resume":
        executionControl = { paused: false };
        return executionControl;
      case "insight.daily":
      case "insight.range":
        return insight;
      case "logs.query":
        return logs;
      case "collector.status":
        return collector;
      case "software.list":
      case "software.scan":
        return software;
      case "capabilities.get":
        return capabilities;
      case "approval.list":
        return approvals;
      case "approval.respond": {
        const id = String(args["id"] ?? "");
        const approved = Boolean(args["approved"]);
        const target = approvals.find((item) => item.id === id);
        if (!target) return { ok: false, reason: "not-found" };
        const nextStatus = approved ? ("approved" as const) : ("rejected" as const);
        const updated: ApprovalRequest = { ...target, status: nextStatus };
        approvals = approvals.filter((item) => item.id !== id);

        const followUp = {
          id: `msg-appr-${Date.now().toString(36)}`,
          role: "assistant" as const,
          content: approved
            ? `已收到批准并完成操作：**${target.title}**。`
            : `已按你的决定取消操作：**${target.title}**。`,
          createdAt: new Date().toISOString(),
        };
        sessions = sessions.map((session) =>
          session.id === activeSessionId
            ? {
                ...session,
                updatedAt: followUp.createdAt,
                messages: [...session.messages, followUp],
              }
            : session,
        );
        return { ok: true, status: nextStatus, request: updated };
      }
      case "onboarding.get":
      case "onboarding.start":
        return onboarding;
      case "onboarding.mark": {
        const step = args["step"] as OnboardingStepKey;
        const status = args["status"] as OnboardingStepStatus;
        onboarding = {
          ...onboarding,
          steps: { ...onboarding.steps, [step]: status },
          updatedAt: new Date().toISOString(),
        };
        return onboarding;
      }
      case "onboarding.dismiss":
        onboarding = { ...onboarding, dismissed: true };
        return onboarding;
      case "onboarding.reset":
        onboarding = { ...onboarding, dismissed: false, completed: false, started: true };
        return onboarding;
      case "usage.summary":
        return buildUsageSummary();
      case "usage.export":
        return {
          fileName: "usage-preview.jsonl",
          content: '{"schemaVersion":1,"demo":true}\n',
          recordCount: 1,
          from: iso(-86_400_000),
          to: iso(),
        };
      case "usage.pricing.get":
        return pricing;
      case "usage.pricing.update":
        pricing = {
          currency:
            typeof args["currency"] === "string" ? args["currency"] : pricing.currency,
          models:
            (args["models"] as UsagePricingView["models"] | undefined) ??
            pricing.models,
        };
        return pricing;
      case "budget.status":
        return buildBudgetStatus();
      case "budget.config.get":
        return budgetConfig;
      case "budget.config.update": {
        const nextLimit =
          typeof args["monthlyLimit"] === "number" && args["monthlyLimit"] > 0
            ? args["monthlyLimit"]
            : budgetConfig.monthlyLimit;
        const nextAllocations =
          typeof args["allocations"] === "object" && args["allocations"] !== null
            ? {
                ...budgetConfig.allocations,
                ...(args["allocations"] as Partial<Record<BudgetCategory, number>>),
              }
            : budgetConfig.allocations;
        budgetConfig = {
          ...budgetConfig,
          monthlyLimit: nextLimit,
          currency:
            typeof args["currency"] === "string" && args["currency"].trim()
              ? args["currency"].trim().toUpperCase()
              : budgetConfig.currency,
          allocations: nextAllocations,
        };
        return budgetConfig;
      }
      case "cognition.routing.get":
        return buildCognitionRouting();
      case "cognition.routing.update": {
        const roles =
          typeof args["roles"] === "object" && args["roles"] !== null
            ? (args["roles"] as Partial<Record<CognitionModelRole, string | null>>)
            : {};
        const nextRoles = { ...configuredRoles };
        for (const role of ["chat", "lightweight", "reasoning", "vision"] as const) {
          const raw = roles[role];
          if (raw === undefined) continue;
          if (raw === null || raw.trim() === "") {
            delete nextRoles[role];
          } else {
            nextRoles[role] = raw.trim();
          }
        }
        configuredRoles = nextRoles;
        return buildCognitionRouting();
      }
      case "backup.create":
        return {
          archivePath: `${dataDir}/backups/preview-backup.zip`,
          fileCount: 6,
          totalBytes: 24_576,
          excluded: [],
          skipped: [],
          createdAt: new Date().toISOString(),
          encrypted: Boolean(args["passphrase"]),
        };
      case "backup.inspect":
        return {
          compatible: true,
          archivePath: String(args["archivePath"] ?? ""),
          encrypted: false,
          conflicts: [],
          manifest: {
            format: "kotana-backup",
            schemaVersion: 1,
            dataSchemaVersion: 1,
            appVersion: "0.1.0",
            createdAt: iso(),
            fileCount: 6,
            totalBytes: 24_576,
            checksum: "sha256:preview",
            excluded: [],
            skipped: [],
            encrypted: false,
          },
        };
      case "backup.restore":
        return {
          archivePath: String(args["archivePath"] ?? ""),
          strategy: "merge",
          restored: [],
          merged: [],
          skipped: [],
          autoBackupPath: null,
          encrypted: false,
        };
      case "data.clear.preview":
        return { entries: [], kept: [] };
      case "data.clear":
        return { deleted: [], kept: [] };
      case "storage.health.get":
        return buildStorageHealth();
      case "storage.logs.clear": {
        const ids = Array.isArray(args["ids"])
          ? (args["ids"] as FactLogId[])
          : [];
        let freedBytes = 0;
        let clearedLines = 0;
        const clearedIds: FactLogId[] = [];
        mockFactLogs = mockFactLogs.map((item) => {
          if (ids.includes(item.id) && item.exists) {
            clearedIds.push(item.id);
            freedBytes += item.bytes;
            clearedLines += item.lines;
            return { ...item, exists: false, bytes: 0, lines: 0 };
          }
          return item;
        });
        const result: StorageLogsClearResult = {
          clearedIds,
          freedBytes,
          clearedLines,
          report: buildStorageHealth(),
        };
        return result;
      }
      case "audit.query":
        return [];
      case "audit.export":
        return "";
      case "doctor.selfcheck.get":
      case "doctor.selfcheck.run":
        return doctor;
      case "doctor.diagnostics.preview":
        return {
          schemaVersion: 1,
          format: "kotana-diagnostics",
          generatedAt: iso(),
          range: { days: 7, from: iso(-604_800_000), to: iso() },
          entries: [],
          excluded: [],
          totalBytes: 0,
          estimatedZipBytes: 0,
          maxBytes: 10_485_760,
        };
      case "doctor.diagnostics.export":
        return {
          schemaVersion: 1,
          format: "kotana-diagnostics",
          archivePath: `${dataDir}/diagnostics-preview.zip`,
          bytes: 1024,
          createdAt: iso(),
          range: { days: 7, from: iso(-604_800_000), to: iso() },
          entries: [],
          excluded: [],
          manifest: {},
        };
      case "chat.send":
        return handleChatSend(String(args["text"] ?? ""));
      default:
        throw new Error(`值班台不支持请求：${method}`);
    }
  }

  function handleLauncherRequest(
    method: string,
    path: string,
    payload: unknown,
  ): unknown {
    const body =
      typeof payload === "object" && payload !== null
        ? (payload as Record<string, unknown>)
        : {};

    const launcherStatus = () => ({
      root: dataDir,
      dataDir,
      environment: "standalone-preview",
      configured: provider.hasApiKey,
      runtime: {
        running: true,
        pid: 10001,
        provider: provider.provider,
        model: provider.model,
        webRunning: true,
        qqBound: true,
        qqState: "connected",
        petRunning: false,
      },
      settings: {
        provider: provider.provider,
        model: provider.model ?? "deepseek-chat",
        baseUrl: provider.baseUrl ?? "https://api.deepseek.com",
        hasApiKey: provider.hasApiKey,
        petEnabled: false,
        autostartConfigured: false,
        autostartEnabled: false,
        autostartConflict: false,
        autostartSupported: true,
      },
      lastError: null,
    });

    if (method === "GET" && path === "/status") return launcherStatus();
    if (method === "POST" && path === "/settings") {
      provider = {
        ...provider,
        provider:
          typeof body["provider"] === "string"
            ? body["provider"]
            : provider.provider,
        model:
          typeof body["model"] === "string" ? body["model"] : provider.model,
        baseUrl:
          typeof body["baseUrl"] === "string"
            ? body["baseUrl"]
            : provider.baseUrl,
        hasApiKey:
          typeof body["apiKey"] === "string" && body["apiKey"].trim() !== ""
            ? true
            : provider.hasApiKey,
      };
      return launcherStatus();
    }
    if (
      method === "POST" &&
      (path === "/runtime/start" ||
        path === "/runtime/stop" ||
        path === "/runtime/restart" ||
        path === "/web/start" ||
        path === "/pet" ||
        path === "/pet/autostart" ||
        path === "/autostart")
    ) {
      return launcherStatus();
    }
    if (path === "/qq/status" || path === "/qq/bind") {
      return { state: "connected", appId: "standalone-preview" };
    }
    if (path.startsWith("/collector/")) {
      if (path === "/collector/stop") collector = { ...collector, running: false };
      if (path === "/collector/start")
        collector = { ...collector, running: true, paused: false };
      if (path === "/collector/pause") collector = { ...collector, paused: true };
      if (path === "/collector/resume")
        collector = { ...collector, paused: false };
      return collector;
    }
    if (path.startsWith("/agents/")) {
      const agentsStatus = {
        schemaVersion: 1 as const,
        scannedAt: new Date().toISOString(),
        privateToolsDir: `${dataDir}/tools`,
        items: [
          {
            id: "dsh",
            name: "dsh",
            builtin: false,
            status: "available" as const,
            version: "0.2.2-rc.1",
            capabilities: ["代码开发"],
            loginHint: "已就绪",
            invokable: true,
          },
          {
            id: "doubao",
            name: "豆包",
            builtin: false,
            status: "available" as const,
            capabilities: ["文档处理"],
            loginHint: "已就绪",
            invokable: true,
          },
        ],
      };
      if (method === "GET" && path === "/agents/status") return agentsStatus;
      return { status: agentsStatus, message: "独立检视模拟操作已完成" };
    }
    if (method === "POST" && path === "/quit") return null;

    throw new Error(`启动器接口不在白名单：${method} ${path}`);
  }

  return {
    handleKotanaRequest,
    handleLauncherRequest,
  };
}

/** 将独立检视桩包装为与 Tauri `invoke` 同签名的异步调用函数。 */
export function createStandaloneMockInvoke(
  responder: StandaloneMockResponder = createStandaloneMockResponder(),
): <T>(
  command: string,
  args?: Readonly<Record<string, unknown>>,
) => Promise<T> {
  return async <T>(
    command: string,
    args?: Readonly<Record<string, unknown>>,
  ): Promise<T> => {
    if (command === "kotana_request") {
      const method = String(args?.["method"] ?? "");
      return responder.handleKotanaRequest(
        method,
        args?.["payload"] ?? null,
      ) as T;
    }
    if (command === "launcher_request") {
      const method = String(args?.["method"] ?? "GET");
      const path = String(args?.["path"] ?? "/status");
      return responder.handleLauncherRequest(
        method,
        path,
        args?.["payload"] ?? null,
      ) as T;
    }
    if (command === "kotana_app_exit") {
      return undefined as T;
    }
    throw new Error(`不支持的命令：${command}`);
  };
}

let browserMockInvoke:
  | (<T>(
      command: string,
      args?: Readonly<Record<string, unknown>>,
    ) => Promise<T>)
  | null = null;

/** 在浏览器无 Tauri IPC 环境下显式开启或关闭离线检视调用桥。 */
export function setBrowserStandaloneActive(active: boolean): void {
  browserMockInvoke = active ? createStandaloneMockInvoke() : null;
}

/** 获取当前已激活的浏览器离线检视调用桥；未开启时返回 null。 */
export function getBrowserStandaloneInvoke():
  | (<T>(
      command: string,
      args?: Readonly<Record<string, unknown>>,
    ) => Promise<T>)
  | null {
  return browserMockInvoke;
}

