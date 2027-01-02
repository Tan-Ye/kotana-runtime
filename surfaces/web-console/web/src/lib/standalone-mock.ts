/**
 * 主界面独立检视 / 自检共享桩宿主（零外部依赖）。
 *
 * 同时服务于两种独立启动模式：
 * 1. 浏览器秒开检视（`pnpm console:preview` 或无 IPC 说明页点击进入）；
 * 2. Tauri 真窗口独立宿主（`scripts/standalone.mjs` 通过 stdio JSONL + 本地 HTTP 桩喂数）。
 *
 * 注意：此模块仅在显式开启独立检视或运行 `standalone.mjs` 时激活；
 * 生产环境由 Kotana 主程序拉起主界面时绝不触发，不掩盖真实连接错误。
 */
import type {
  ApprovalRequest,
  BookshelfItemView,
  BookshelfListView,
  BudgetConfigView,
  BudgetCategory,
  CapabilitiesView,
  CognitionGatewayStatusView,
  CognitionModelRole,
  CognitionRoutingView,
  CollectorStatus,
  DispatchRecord,
  ExecutionControlView,
  ExperiencePrivacy,
  EnvironmentSettingsView,
  SubjectIsolationAuditRecordView,
  WorldStateSnapshotView,
  GrowthAuditRecordView,
  PersonProfileView,
  ProactiveConsentStatus,
  RelationshipAuditRecordView,
  SocialInteractionRecordView,
  SocialSettingsView,
  HomeFileReadResultView,
  HomeSubdirectory,
  IndividualStateView,
  IndividualTemplateId,
  InsightReport,
  InterestItemView,
  LifeActivityRecordView,
  LifeCheckpointView,
  LifeGoalView,
  LifeSettingsView,
  LifeStateView,
  LongTermGoalView,
  Memory,
  MemoryType,
  OnboardingStatusView,
  OnboardingStepKey,
  OnboardingStepStatus,
  Persona,
  PersonalityAuditRecordView,
  PersonalityTraits,
  PersonalWorkStatus,
  PersonalWorkView,
  ProactiveStatus,
  ProviderConfigView,
  ReflectionPeriod,
  ReflectionReportView,
  RunLogEvent,
  SelfCheckResultView,
  Session,
  SoftwareScanResult,
  SourceRecommendationStatus,
  SourceRecommendationView,
  StewardRecord,
  Task,
  UpdateExpressionStyleInput,
  UpdateLifeSettingsInput,
  UsagePricingView,
  UsageSummaryView,
  VerifiedSkillView,
  WatchStatus,
  WatchTriggerRecord,
  FactLogId,
  StorageHealthReport,
  StorageLogsClearResult,
  WebExplorerConfigSnapshotView,
  WebExplorerSearchDepthView,
  WebExplorerSearchSelectionView,
  WebExplorerStatusView,
  DesktopOperatorSettingsView,
  GuiActionKindView,
  GuiActionReceiptStatusView,
  GuiActionReceiptView,
  GuiActionView,
  GuiAuditRecordView,
  GuiRegionRectView,
  GuiWriteGrantView,
  QqWindowBindingView,
  QqWindowBridgeAuditRecordView,
  QqWindowBridgeRuntimeStateView,
  QqWindowBridgeSettingsView,
  QqWindowExchangeRecordView,
  QqWindowFocusModeView,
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
    name: "Kotana",
    summary: "本地运行、模型解耦的独立数字个体",
    description: "本地优先、持续存在、可自主生活与长期成长的独立数字个体。",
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

  let webConfigState: {
    allowProxyFakeIp: boolean;
    cacheEnabled: boolean;
    searchProvider: WebExplorerSearchSelectionView;
    searchEndpoint: string | null;
    searchDepth: WebExplorerSearchDepthView | null;
  } = {
    allowProxyFakeIp: false,
    cacheEnabled: true,
    searchProvider: "none",
    searchEndpoint: null,
    searchDepth: null,
  };

  const buildWebConfigSnapshot = (): WebExplorerConfigSnapshotView => {
    const provider =
      webConfigState.searchProvider === "none"
        ? null
        : webConfigState.searchProvider;
    const searchConfigured =
      provider === "searxng" && webConfigState.searchEndpoint !== null;
    const searchConfigError =
      provider === null
        ? "尚未配置搜索源，可直接读取用户提供的网页链接。"
        : provider === "searxng" && webConfigState.searchEndpoint === null
          ? "使用自托管 SearXNG 时必须填写搜索服务地址。"
          : provider === "brave" || provider === "tavily"
            ? `搜索源 ${provider} 缺少 KOTANA_WEB_EXPLORER_SEARCH_API_KEY，请通过环境变量注入密钥。`
            : null;
    return {
      persisted: { ...webConfigState },
      effective: {
        allowProxyFakeIp: webConfigState.allowProxyFakeIp,
        cacheEnabled: webConfigState.cacheEnabled,
        cacheDir: webConfigState.cacheEnabled
          ? `${dataDir}/cache/web-explorer`
          : null,
        searchConfigured,
        searchProvider: searchConfigured ? provider : null,
        searchEndpoint: webConfigState.searchEndpoint,
        searchDepth: provider === "tavily" ? webConfigState.searchDepth : null,
        searchApiKeyConfigured: false,
        searchConfigError,
      },
      envOverrides: [],
    };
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
      metadata: {
        kotana: {
          schemaVersion: 1,
          subjectId: "owner",
          subjectType: "owner",
          source: "conversation",
          confidence: 0.95,
          importance: 0.8,
          occurredAt: iso(-7_200_000),
          evidenceIds: ["msg-u-pref-1"],
          privacy: "private",
          verification: "confirmed",
        },
      },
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
      metadata: {
        kotana: {
          schemaVersion: 1,
          subjectId: "owner",
          subjectType: "owner",
          source: "conversation",
          confidence: 0.92,
          importance: 0.78,
          occurredAt: iso(-43_200_000),
          evidenceIds: ["msg-w1"],
          privacy: "local_only",
          verification: "confirmed",
        },
      },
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
      metadata: {
        kotana: {
          schemaVersion: 1,
          subjectId: "ind-standalone-preview",
          subjectType: "self",
          source: "action_result",
          confidence: 0.98,
          importance: 0.65,
          occurredAt: iso(-240_000),
          evidenceIds: ["dsp-demo-1"],
          privacy: "public",
          verification: "confirmed",
        },
      },
      createdAt: iso(-240_000),
      updatedAt: iso(-240_000),
    },
    {
      id: "mem-conflict-a",
      type: "fact",
      content: "本地阅读清单默认优先读完《时间简史》第一章",
      status: "active",
      tags: ["reading"],
      source: "system",
      sessionKind: "standard",
      metadata: {
        kotana: {
          schemaVersion: 1,
          subjectId: "ind-standalone-preview",
          subjectType: "self",
          source: "reading",
          confidence: 0.6,
          importance: 0.55,
          occurredAt: iso(-12_000_000),
          evidenceIds: ["life:activity:act-1"],
          privacy: "private",
          verification: "disputed",
          conflict: {
            status: "disputed",
            relatedMemoryIds: ["mem-conflict-b"],
            reason: "两段笔记对下一章阅读顺序描述不一致",
            markedAt: iso(-1_000_000),
          },
        },
      },
      createdAt: iso(-12_000_000),
      updatedAt: iso(-1_000_000),
    },
    {
      id: "mem-conflict-b",
      type: "fact",
      content: "本地阅读清单优先续读《宇宙与算法》第二节",
      status: "active",
      tags: ["reading"],
      source: "system",
      sessionKind: "standard",
      metadata: {
        kotana: {
          schemaVersion: 1,
          subjectId: "ind-standalone-preview",
          subjectType: "self",
          source: "reflection",
          confidence: 0.68,
          importance: 0.55,
          occurredAt: iso(-9_000_000),
          evidenceIds: ["life:activity:act-2"],
          privacy: "private",
          verification: "disputed",
          conflict: {
            status: "disputed",
            relatedMemoryIds: ["mem-conflict-a"],
            reason: "两段笔记对下一章阅读顺序描述不一致",
            markedAt: iso(-1_000_000),
          },
        },
      },
      createdAt: iso(-9_000_000),
      updatedAt: iso(-1_000_000),
    },
    {
      id: "mem-legacy",
      type: "note",
      content: "早期未标注主体的兼容历史笔记条目",
      status: "active",
      source: "cli",
      createdAt: iso(-172_800_000),
      updatedAt: iso(-172_800_000),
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
      argsPreview: 'window="飞书 - 研发周报草稿" text="本周完成主界面 chat 界面重构…"',
      preview: {
        kind: "desktop",
        action: "输入文本",
        target: "Feishu",
        window: "飞书 - 研发周报草稿",
        element: "正文编辑区",
        content: "本周完成主界面 chat 界面重构与独立自检模式（共 186 字）",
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
      firstChat: "done",
    },
    detected: {
      provider: true,
      agent: true,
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
      description: "记录主界面与控制接口的写操作、限流与拒绝事实。",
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

  // ==================== Stage 1–5.1 检视桩数据 ====================
  const baseTraits: PersonalityTraits = {
    openness: 0.54,
    conscientiousness: 0.52,
    extraversion: 0.46,
    agreeableness: 0.53,
    emotionalStability: 0.55,
    curiosity: 0.58,
    independence: 0.51,
    creativity: 0.53,
    empathy: 0.54,
    patience: 0.52,
    confidence: 0.49,
    humor: 0.48,
    caution: 0.51,
    reflectiveness: 0.56,
  };

  const evolvedTraits: PersonalityTraits = {
    ...baseTraits,
    curiosity: 0.61,
    reflectiveness: 0.58,
  };

  let individualState: IndividualStateView = {
    identity: {
      individualId: "ind-standalone-preview",
      name: persona.name,
      originMode: "legacy_imported",
      selfAwareness: {
        isDigitalBeing: true,
        hasPhysicalBody: false,
        modelDecoupled: true,
        zeroFabricatedHistory: true,
        relationshipPreset: "none",
      },
      nameHistory: [
        {
          previousName: null,
          nextName: persona.name,
          changedAt: iso(-86_400_000 * 5),
          reason: "旧配置兼容导入",
        },
      ],
    },
    birth: {
      bornAt: iso(-86_400_000 * 5),
      birthTimezone: "Asia/Shanghai",
      birthMode: "legacy_imported",
      traitSeed: "preview-seed-01",
      firstExperienceMemoryId: "mem-1",
    },
    timeline: {
      bornAt: iso(-86_400_000 * 5),
      accumulatedActiveMs: 86_400_000 * 1.6,
      activeSessionStartedAt: iso(-7_200_000),
      lastHeartbeatAt: iso(-10_000),
      lastShutdownAt: iso(-21_600_000),
      lastOfflineGapMs: 14_400_000,
      totalBootCount: 12,
    },
    personality: {
      baseline: baseTraits,
      current: evolvedTraits,
      transient: null,
    },
    expressionStyle: {
      sentenceLength: "balanced",
      humorFrequency: 0.35,
      emojiFrequency: 0.2,
      formality: 0.35,
      directness: 0.68,
      preferredAddressing: "你",
      habitualPhrases: ["顺便一提", "我先记下来了"],
      avoidedPhrases: ["好的收到"],
    },
    compatOverlay: {
      name: persona.name,
      summary: persona.summary,
      description: persona.description,
      updatedAt: persona.updatedAt,
    },
    revision: 4,
    updatedAt: iso(-3_600_000),
  };

  let individualAudits: PersonalityAuditRecordView[] = [
    {
      schemaVersion: 1,
      changeId: "chg-preview-1",
      kind: "evolve",
      revisionBefore: 2,
      revisionAfter: 3,
      occurredAt: iso(-86_400_000 * 2),
      actor: "experience_reflection",
      reason: "连续阅读本地书籍并完成笔记，好奇心与反思倾向温和提升",
      evidenceIds: ["life:activity:act-1", "life:activity:act-2"],
      deltas: { curiosity: 0.03, reflectiveness: 0.02 },
      before: baseTraits,
      after: evolvedTraits,
    },
  ];

  let lifeState: LifeStateView = {
    schemaVersion: 1,
    revision: 18,
    emotions: {
      joy: 0.48,
      curiosity: 0.66,
      satisfaction: 0.52,
      surprise: 0.14,
      confusion: 0.12,
      disappointment: 0.06,
      tension: 0.1,
    },
    mood: {
      current: "focused",
      valence: 0.42,
      arousal: 0.48,
      updatedAt: iso(-300_000),
    },
    energy: 0.78,
    needs: {
      curiosity: 0.62,
      recreation: 0.34,
      social: 0.28,
      creation: 0.56,
      expression: 0.4,
      achievement: 0.45,
      order: 0.5,
      autonomy: 0.36,
      novelty: 0.58,
      rest: 0.24,
    },
    attention: {
      focus: "idle_background",
      priority: 10,
      activityId: null,
      activityKind: null,
      focusDepth: 0.35,
      interruptible: true,
      startedAt: iso(-600_000),
      note: "等待空闲调度或新消息",
    },
    shareState: {
      lastSharedAt: iso(-5_400_000),
      dayKey: new Date(now).toISOString().slice(0, 10),
      sharesToday: 1,
    },
    lastTickAt: iso(-60_000),
    lastActivityAt: iso(-5_400_000),
    lastActiveSeenAt: iso(-60_000),
    updatedAt: iso(-60_000),
  };

  let lifeSettings: LifeSettingsView = {
    schemaVersion: 1,
    enabled: true,
    autonomousApiEnabled: true,
    shareEnabled: true,
    tickIntervalMs: 30_000,
    decisionIntervalMs: 300_000,
    shareCooldownMs: 4 * 3_600_000,
    maxSharesPerDay: 3,
    dndStartHour: 23,
    dndEndHour: 8,
    webExploreEnabled: false,
    webFeedUrls: ["https://blog.nodejs.org/feed.xml"],
    webBookmarkUrls: ["https://example.com/reading-note"],
    webTopicExploreEnabled: false,
    maxTopicExplorationsPerDay: 3,
  };

  const lifeCheckpoint: LifeCheckpointView | null = null;

  const mockBookshelf: BookshelfItemView[] = [
    {
      relativePath: "Books/cosmos-notes.md",
      title: "宇宙与时间札记",
      author: "示例作者",
      format: "md",
      size: 18_420,
      modifiedAt: iso(-86_400_000),
      charOffset: 6_200,
      totalChars: 12_400,
      progressPercent: 50,
      currentChapter: "第二章 时间的尺度",
      chapterIndex: 2,
      totalChapters: 4,
      chunksRead: 3,
      completed: false,
      priority: true,
      paused: false,
      lastReadAt: iso(-7_200_000),
      lastNotePath: "Notes/read-cosmos-notes-2026-12-29.md",
      dossierPath: "Notes/book-dossier-cosmos-notes.md",
      quotesPath: "Collection/quotes-cosmos-notes.md",
      runningSummary: "从夜空与钟表出发讨论人类如何感知时间，目前读到相对尺度与记忆的关系。",
      charactersCount: 2,
      themesCount: 3,
      quotesCount: 2,
    },
  ];

  let mockHomeFiles: {
    relativePath: string;
    subdir: HomeSubdirectory;
    name: string;
    modifiedAt: string;
    previewable: boolean;
    content: string;
    reason?: string;
  }[] = [
    {
      relativePath: "Diary/2026-12-29.md",
      subdir: "Diary",
      name: "2026-12-29.md",
      modifiedAt: iso(-3_600_000),
      previewable: true,
      content:
        "# 2026-12-29 日记\n\n今天读了一段本地书籍，整理了两段有分歧的阅读笔记。把待核实的部分留给观测页面确认，没有擅自覆盖旧记录。",
    },
    {
      relativePath: "Books/cosmos-notes.md",
      subdir: "Books",
      name: "cosmos-notes.md",
      modifiedAt: iso(-86_400_000 * 3),
      previewable: true,
      content:
        "# 宇宙与算法（节选）\n\n## 第一章 时间的箭头\n\n记忆之所以能区分过去与未来，是因为我们不断留下可回溯的记录与证据。",
    },
    {
      relativePath: "Notes/read-reflection.md",
      subdir: "Notes",
      name: "read-reflection.md",
      modifiedAt: iso(-5_400_000),
      previewable: true,
      content:
        "# 阅读笔记：时间与持续身份\n\n- 实际活跃时长与自然存在时长必须分开计算。\n- 离线期间不编造虚假活动。\n- 有疑问时先记入目标清单，等待空闲继续查证。",
    },
    {
      relativePath: "Works/digital-journal-guide.md",
      subdir: "Works",
      name: "digital-journal-guide.md",
      modifiedAt: iso(-10_800_000),
      previewable: true,
      content:
        "# 数字生命笔记方法\n\n- 创作动机：整理自己对真实记录与记忆边界的理解。\n\n## v1 · 2026-12-27（创建初稿）\n\n记录每一次阅读和思考时，保留出处与时间。\n\n## v2 · 2026-12-29（补充主体隔离）\n\n把用户的偏好和自己的体验分开保存，避免混在一起。",
    },
    {
      relativePath: "Pictures/sketch.png",
      subdir: "Pictures",
      name: "sketch.png",
      modifiedAt: iso(-28_800_000),
      previewable: false,
      content: "",
      reason: "当前文件为非文本格式，仅展示元信息。",
    },
  ];

  let lifeActivities: LifeActivityRecordView[] = [
    {
      schemaVersion: 1,
      id: "act-1",
      kind: "read_book",
      status: "completed",
      startedAt: iso(-14_400_000),
      endedAt: iso(-13_800_000),
      summary: "续读《宇宙与算法》第一章，摘录了关于时间箭头与记忆记录的段落。",
      reason: "求知与新鲜感需求偏高",
      usedApi: true,
      cognitionLevel: "L3",
      goalId: "lgoal-1",
      outputFiles: ["Notes/read-reflection.md"],
      evidenceIds: ["home:Books/cosmos-notes.md", "home:Notes/read-reflection.md"],
      memoryIds: ["mem-conflict-a"],
    },
    {
      schemaVersion: 1,
      id: "act-2",
      kind: "write_diary",
      status: "completed",
      startedAt: iso(-4_200_000),
      endedAt: iso(-3_600_000),
      summary: "记录了今天的阅读收获与两段待核实笔记的分歧。",
      reason: "表达与秩序需求累积",
      usedApi: false,
      cognitionLevel: "L1",
      outputFiles: ["Diary/2026-12-29.md"],
      evidenceIds: ["home:Diary/2026-12-29.md"],
      memoryIds: ["mem-conflict-b"],
    },
  ];

  const lifeGoals: LifeGoalView[] = [
    {
      id: "lgoal-1",
      title: "梳理阅读与记忆边界",
      question: "如何在笔记里清晰区分原文事实与自己的延展思考？",
      status: "in_progress",
      sourceActivityId: "act-1",
      relatedFiles: ["Notes/read-reflection.md", "Works/digital-journal-guide.md"],
      createdAt: iso(-13_800_000),
      updatedAt: iso(-3_600_000),
      progressNote: "已在思考笔记中列出三条记录规则。",
      attemptCount: 2,
    },
  ];

  let sourceRecommendations: SourceRecommendationView[] = [
    {
      schemaVersion: 1,
      id: "src-mock-pending-1",
      kind: "bookmark",
      url: "https://example.org/history-of-calendars",
      title: "世界历法演进简史",
      reason: "在探索置闰规则时查阅过，结构清晰且引用可靠，适合留作后续对照阅读。",
      topic: "古代天文历法",
      sourceActivityId: "act-1",
      evidenceIds: [
        "life:activity:act-1",
        "web:url:https://example.org/history-of-calendars",
      ],
      status: "pending",
      createdAt: iso(-7_200_000),
      updatedAt: iso(-7_200_000),
    },
    {
      schemaVersion: 1,
      id: "src-mock-approved-1",
      kind: "feed",
      url: "https://blog.nodejs.org/feed.xml",
      title: "Node.js 官方动态",
      reason: "版本更新说明权威且稳定。",
      topic: "本地优先运行时",
      sourceActivityId: "act-1",
      evidenceIds: [
        "life:activity:act-1",
        "web:url:https://blog.nodejs.org/feed.xml",
      ],
      status: "approved",
      createdAt: iso(-86_400_000),
      updatedAt: iso(-43_200_000),
      decidedAt: iso(-43_200_000),
    },
  ];

  let growthInterests: InterestItemView[] = [
    {
      id: "int-1",
      topic: "时间与记忆哲学",
      normalizedTopic: "时间与记忆哲学",
      stage: "stable_interest",
      strength: 0.72,
      engagementCount: 5,
      firstEngagedAt: iso(-86_400_000 * 4),
      lastEngagedAt: iso(-3_600_000),
      evidenceIds: ["life:activity:act-1", "life:activity:act-2"],
      relatedFiles: ["Notes/read-reflection.md"],
      updatedAt: iso(-3_600_000),
    },
    {
      id: "int-2",
      topic: "结构化写作",
      normalizedTopic: "结构化写作",
      stage: "short_term_curiosity",
      strength: 0.48,
      engagementCount: 3,
      firstEngagedAt: iso(-86_400_000 * 2),
      lastEngagedAt: iso(-10_800_000),
      evidenceIds: ["growth:work:work-1:v2"],
      relatedFiles: ["Works/digital-journal-guide.md"],
      updatedAt: iso(-10_800_000),
    },
  ];

  let growthGoals: LongTermGoalView[] = [
    {
      id: "ggoal-1",
      title: "完成《数字生命笔记方法》三版修订",
      why: "沉淀一套可持续维护、主体清晰的个人记录习惯",
      status: "active",
      planSteps: [
        {
          id: "step-1",
          title: "写出初稿并明确动机",
          status: "completed",
          resultSummary: "已完成 v1 初稿",
          evidenceIds: ["growth:work:work-1:v1"],
          updatedAt: iso(-172_800_000),
        },
        {
          id: "step-2",
          title: "补充主体隔离章节",
          status: "completed",
          resultSummary: "已完成 v2 修订",
          evidenceIds: ["growth:work:work-1:v2"],
          updatedAt: iso(-10_800_000),
        },
        {
          id: "step-3",
          title: "汇总实践案例并定稿",
          status: "pending",
          evidenceIds: [],
          updatedAt: iso(-10_800_000),
        },
      ],
      sourceEvidenceIds: ["life:activity:act-1"],
      resultEvidenceIds: ["growth:work:work-1:v2"],
      relatedFiles: ["Works/digital-journal-guide.md"],
      consecutiveFailures: 0,
      requiresExtraPermission: false,
      createdAt: iso(-172_800_000),
      updatedAt: iso(-10_800_000),
    },
  ];

  let mockEnvSettings: EnvironmentSettingsView = {
    schemaVersion: 1,
    enabled: true,
    injectToPrompt: true,
    suppressLightShareWhenOwnerFocused: true,
    focusThresholdMs: 20 * 60_000,
    updatedAt: iso(-600_000),
  };

  let mockDesktopSettings = {
    schemaVersion: 1 as const,
    visionOutboundEnabled: false,
    ocrPreScreenEnabled: true,
    ocrLanguage: "zh-Hans-CN",
    ocrScaleFactor: 2,
    visionMaxTokens: 4096,
    pollingEnabled: false,
    pollIntervalMs: 10_000,
    diffPixelDeltaThreshold: 12,
    diffMinChangedPixelRatio: 0.002,
    diffMinDHashDistance: 2,
    injectToPrompt: true,
    notifyOnChange: false,
    notifyCooldownMs: 300_000,
    updatedAt: iso(-600_000),
  };
  const mockDesktopWindows = [
    {
      hwnd: "0x001A0B2C",
      pid: 24680,
      processStartTime: "134000000000000101",
      processStartTimeIso: iso(-7_200_000),
      processName: "QQ.exe",
      executablePath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
      title: "QQ",
      className: "Chrome_WidgetWin_1",
      state: "normal" as const,
      bounds: { x: 120, y: 80, width: 840, height: 560 },
      clientBounds: { x: 120, y: 80, width: 840, height: 560 },
      dpi: 96,
      scaleFactor: 1,
      isForeground: false,
      isMinimized: false,
      isVisible: true,
      isCloaked: false,
      zOrder: 3,
    },
    {
      hwnd: "0x002B1C3D",
      pid: 25790,
      processStartTime: "134000000000000202",
      processStartTimeIso: iso(-6_800_000),
      processName: "QQ.exe",
      executablePath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
      title: "QQ",
      className: "Chrome_WidgetWin_1",
      state: "normal" as const,
      bounds: { x: 240, y: 120, width: 840, height: 560 },
      clientBounds: { x: 240, y: 120, width: 840, height: 560 },
      dpi: 96,
      scaleFactor: 1,
      isForeground: false,
      isMinimized: false,
      isVisible: true,
      isCloaked: false,
      zOrder: 4,
    },
    {
      hwnd: "0x003C2D4E",
      pid: 31002,
      processStartTime: "134000000000000303",
      processStartTimeIso: iso(-3_600_000),
      processName: "Notepad.exe",
      executablePath: "C:\\Windows\\System32\\notepad.exe",
      title: "草稿.txt - 记事本",
      className: "Notepad",
      state: "minimized" as const,
      bounds: { x: -32000, y: -32000, width: 199, height: 34 },
      clientBounds: { x: -32000, y: -32000, width: 199, height: 34 },
      dpi: 96,
      scaleFactor: 1,
      isForeground: false,
      isMinimized: true,
      isVisible: true,
      isCloaked: false,
      zOrder: 8,
    },
  ];
  let mockDesktopBindings: Array<Record<string, unknown>> = [];
  let mockDesktopObservations: Array<Record<string, unknown>> = [];
  let mockDesktopAudits: Array<Record<string, unknown>> = [
    {
      schemaVersion: 1,
      id: "daud-seed-1",
      kind: "settings.updated",
      summary: "离线检视模式已初始化默认安全设置（关闭视觉外发与自动轮询）",
      createdAt: iso(-600_000),
    },
  ];
  let mockGuiSettings: DesktopOperatorSettingsView = {
    schemaVersion: 1,
    enabled: false,
    maxActionsPerMinute: 12,
    maxConsecutiveFailures: 3,
    maxTextLength: 500,
    allowChatProposals: false,
    captureFrameFingerprints: true,
    approvalTimeoutMs: 120_000,
    updatedAt: iso(-600_000),
  };
  let mockGuiGrants: GuiWriteGrantView[] = [];
  let mockGuiReceipts: GuiActionReceiptView[] = [];
  let mockGuiAudits: GuiAuditRecordView[] = [
    {
      schemaVersion: 1,
      id: "gaud-gui-seed-1",
      kind: "settings.updated",
      summary: "离线检视模式已初始化受控桌面操作默认设置（总开关关闭、零操作许可）",
      createdAt: iso(-600_000),
    },
  ];
  let mockQqWinSettings: QqWindowBridgeSettingsView = {
    schemaVersion: 1,
    enabled: false,
    pollingEnabled: false,
    pollIntervalMs: 4_000,
    focusMode: "queue_wait",
    ocrPreScreenEnabled: true,
    ocrLanguage: "zh-Hans-CN",
    ocrScaleFactor: 2,
    visionMaxTokens: 4_096,
    diffPixelDeltaThreshold: 12,
    diffMinChangedPixelRatio: 0.002,
    diffMinDHashDistance: 2,
    maxRepliesPerMinute: 6,
    maxConsecutiveFailures: 3,
    maxReplyChars: 360,
    maxSegments: 3,
    queueTtlMs: 120_000,
    updatedAt: iso(-600_000),
  };
  let mockQqWinBinding: QqWindowBindingView | null = null;
  let mockQqWinState: QqWindowBridgeRuntimeStateView = {
    schemaVersion: 1,
    baselineSeeded: false,
    seenFingerprints: [],
    recentOutboundTexts: [],
    updatedAt: iso(-600_000),
  };
  let mockQqWinExchanges: QqWindowExchangeRecordView[] = [];
  let mockQqWinAudits: QqWindowBridgeAuditRecordView[] = [
    {
      schemaVersion: 1,
      id: "qqa-seed-1",
      kind: "settings.updated",
      summary: "离线检视模式已初始化 QQ 窗口私聊默认设置（总开关关闭、排队不抢焦点）",
      createdAt: iso(-600_000),
    },
  ];
  const mockQqWinCounters = {
    polls: 0,
    captures: 0,
    unchangedSkipped: 0,
    ocrSkipped: 0,
    visionCalls: 0,
    inboundDetected: 0,
    repliesSent: 0,
    proactiveSent: 0,
    repliesQueued: 0,
    blockedByPause: 0,
    blockedByBudget: 0,
    blockedByRateLimit: 0,
    blockedBySafety: 0,
    mismatchDisarmed: 0,
    circuitOpened: 0,
  };
  const mockGuiCounters = {
    preflights: 0,
    completed: 0,
    blocked: 0,
    failed: 0,
    approvalDenied: 0,
    rateLimited: 0,
    mismatchDisarmed: 0,
    circuitOpened: 0,
    chatProposalsQueued: 0,
    chatProposalsBlocked: 0,
  };
  const pendingGuiApprovals = new Map<
    string,
    (outcome: "approved" | "rejected" | "paused") => void
  >();
  const appendGuiAudit = (
    kind: GuiAuditRecordView["kind"],
    summary: string,
    grantId?: string,
    receiptId?: string,
  ): void => {
    mockGuiAudits = [
      ...mockGuiAudits,
      {
        schemaVersion: 1,
        id: `gaud-gui-${Date.now().toString(36)}-${mockGuiAudits.length + 1}`,
        kind,
        summary,
        ...(grantId ? { grantId } : {}),
        ...(receiptId ? { receiptId } : {}),
        createdAt: iso(),
      },
    ];
  };
  const VALID_GUI_ACTIONS = new Set<string>([
    "click",
    "scroll",
    "type_text",
    "hotkey",
    "submit_key",
    "submit_click",
  ]);
  const ALLOWED_GUI_HOTKEYS = new Set<string>([
    "ctrl+a",
    "backspace",
    "escape",
    "tab",
    "up",
    "down",
    "left",
    "right",
    "home",
    "end",
  ]);
  const ALLOWED_GUI_SUBMIT_KEYS = new Set<string>(["enter", "ctrl+enter"]);
  const mockGuiCredentialRe =
    /(?:sk-[A-Za-z0-9]{16,}|(?:密码|口令|password|token|api[_\s-]?key)\s*[:=：]\s*\S+)/iu;
  const mockDesktopCounters = {
    captures: 0,
    unchangedSkipped: 0,
    ocrSkipped: 0,
    blankSkipped: 0,
    visionCalls: 0,
    visionTruncated: 0,
    blockedByPause: 0,
    blockedByBudget: 0,
    blockedByPrivacy: 0,
    mismatchDisarmed: 0,
    notificationsDelivered: 0,
  };

  let mockMultimodalSettings: {
    schemaVersion: 1;
    bodyEnabled: boolean;
    visionOutboundEnabled: boolean;
    audioOutboundEnabled: boolean;
    ttsEnabled: boolean;
    maxImageBytes: number;
    maxAudioBytes: number;
    capabilities: Record<
      "workspace_read" | "workspace_write" | "host_open_url" | "host_launch_app" | "speech_tts",
      boolean
    >;
    authorizedRoots: Array<{
      id: string;
      path: string;
      label: string;
      permission: "read" | "read_write";
      addedAt: string;
    }>;
    updatedAt: string;
  } = {
    schemaVersion: 1,
    bodyEnabled: false,
    visionOutboundEnabled: true,
    audioOutboundEnabled: false,
    ttsEnabled: false,
    maxImageBytes: 4 * 1024 * 1024,
    maxAudioBytes: 10 * 1024 * 1024,
    capabilities: {
      workspace_read: false,
      workspace_write: false,
      host_open_url: false,
      host_launch_app: false,
      speech_tts: false,
    },
    authorizedRoots: [],
    updatedAt: iso(),
  };
  let mockMediaObservations: Array<Record<string, unknown>> = [];
  let mockBodyReceipts: Array<Record<string, unknown>> = [];
  const mockMultimodalAudits: Array<Record<string, unknown>> = [];
  let mockEnvAudits: SubjectIsolationAuditRecordView[] = [
    {
      schemaVersion: 1,
      id: "eaud-seed-1",
      at: iso(-1_800_000),
      kind: "subject.isolated",
      actor: "owner",
      summary: "已将用户网易云音乐听歌活动隔离为 owner，未写入自身经历",
    },
  ];

  let mockEnvDeferred = 1;

  const buildMockWorldState = (): WorldStateSnapshotView => ({
    schemaVersion: 1,
    observedAt: iso(),
    timezone: "Asia/Shanghai",
    dayPart: "afternoon",
    collector: {
      available: mockEnvSettings.enabled,
      running: mockEnvSettings.enabled,
      paused: false,
      probeState: mockEnvSettings.enabled ? "running" : "disabled",
      todayTotal: mockEnvSettings.enabled ? 128 : 0,
      ...(mockEnvSettings.enabled ? { lastEventAt: iso(-120_000) } : {}),
    },
    ownerActivity: mockEnvSettings.enabled
      ? {
          actor: "owner",
          presence: "focused",
          activeMs: 5_400_000,
          idleMs: 300_000,
          switches: 18,
          focusApp: "Visual Studio Code",
          focusLongestMs: 2_100_000,
          primaryCategory: "coding",
          mediaActive: true,
          topActivities: [
            {
              actor: "owner",
              name: "Visual Studio Code",
              category: "coding",
              rawCategory: "coding",
              durationMs: 3_600_000,
              isMedia: false,
            },
            {
              actor: "owner",
              name: "网易云音乐",
              category: "media_audio",
              rawCategory: "music",
              durationMs: 1_800_000,
              isMedia: true,
            },
          ],
          recentSearches: ["typescript 类型收窄"],
          digest: "活跃约 90 分钟，主要使用 VS Code 与网易云音乐。",
          observedAt: iso(),
        }
      : {
          actor: "owner",
          presence: "unknown",
          activeMs: 0,
          idleMs: 0,
          switches: 0,
          focusApp: null,
          focusLongestMs: 0,
          primaryCategory: "unknown",
          mediaActive: false,
          topActivities: [],
          recentSearches: [],
          digest: null,
          observedAt: null,
        },
    selfActivity: {
      actor: "self",
      attentionFocus: "idle_background",
      activeActivityKind: null,
      recentCompletedCount: 2,
      recentSummaries: ["阅读本地书籍并记录摘录", "整理个人笔记"],
    },
    isolationStats: {
      totalOwnerObservations: mockEnvSettings.enabled ? 6 : 0,
      preventedSelfContaminations: 1,
      deferredSharesDueToFocus: mockEnvDeferred,
    },
    settings: mockEnvSettings,
  });

  let mockSocialSettings: SocialSettingsView = {
    schemaVersion: 1,
    enabled: true,
    allowExternalQqContacts: true,
    defaultDnd: { enabled: true, startHour: 23, endHour: 8 },
    globalMaxProactivePerDay: 5,
    defaultPersonMaxProactivePerDay: 2,
    defaultCooldownMs: 4 * 3_600_000,
    aiDisclosureIntervalDays: 30,
    updatedAt: iso(-600_000),
  };

  let mockProfiles: PersonProfileView[] = [
    {
      schemaVersion: 1,
      id: "person-owner-preview",
      role: "owner",
      displayName: "绑定人",
      knownNicknames: ["绑定人"],
      identities: [
        { channel: "qq", externalId: "qq-owner-001", boundAt: iso(-86_400_000), verified: true },
      ],
      metrics: {
        familiarity: 0.72,
        trust: 0.78,
        respect: 0.81,
        closeness: 0.62,
        comfort: 0.75,
        sharedInterest: 0.66,
        collaboration: 0.8,
        boundaryClarity: 0.74,
      },
      sharedTopics: ["本地运行时", "阅读笔记"],
      sharedExperienceIds: ["msg-seed-1"],
      boundaries: ["晚上 23 点后不主动打扰"],
      proactiveConsent: "granted",
      consentUpdatedAt: iso(-86_400_000),
      consentSource: "cli",
      aiIdentityDisclosed: true,
      lastDisclosedAt: iso(-86_400_000),
      stopChat: { active: false },
      dnd: { enabled: true, startHour: 23, endHour: 8 },
      frequencyLimit: { maxProactivePerDay: 5, minCooldownMs: 4 * 3_600_000 },
      outreachStats: {
        dayKey: iso().slice(0, 10),
        sentToday: 1,
        lastProactiveAt: iso(-7_200_000),
        lastInboundAt: iso(-1_200_000),
        lastOutboundAt: iso(-1_180_000),
        totalInteractions: 18,
      },
      createdAt: iso(-604_800_000),
      updatedAt: iso(-1_180_000),
    },
    {
      schemaVersion: 1,
      id: "person-contact-01",
      role: "contact",
      displayName: "林夕",
      knownNicknames: ["林夕"],
      note: "读书交流联系人（独立档案示例）",
      identities: [
        { channel: "qq", externalId: "qq-friend-001", boundAt: iso(-172_800_000), verified: true },
      ],
      metrics: {
        familiarity: 0.34,
        trust: 0.4,
        respect: 0.55,
        closeness: 0.22,
        comfort: 0.48,
        sharedInterest: 0.42,
        collaboration: 0.25,
        boundaryClarity: 0.65,
      },
      sharedTopics: ["科幻短篇"],
      sharedExperienceIds: [],
      boundaries: ["只聊书单，不涉及工作"],
      proactiveConsent: "denied",
      aiIdentityDisclosed: false,
      stopChat: { active: false },
      dnd: { enabled: true, startHour: 23, endHour: 8 },
      frequencyLimit: { maxProactivePerDay: 2, minCooldownMs: 4 * 3_600_000 },
      outreachStats: {
        dayKey: iso().slice(0, 10),
        sentToday: 0,
        lastProactiveAt: null,
        lastInboundAt: iso(-3_600_000),
        lastOutboundAt: iso(-3_580_000),
        totalInteractions: 4,
      },
      createdAt: iso(-172_800_000),
      updatedAt: iso(-3_580_000),
    },
  ];

  let mockInteractions: SocialInteractionRecordView[] = [
    {
      schemaVersion: 1,
      id: "int-seed-1",
      personId: "person-owner-preview",
      channel: "qq",
      direction: "inbound",
      summary: "对话互动（讨论 Stage 5.3 设计）",
      evidenceId: "msg-seed-1",
      at: iso(-1_200_000),
    },
  ];

  let mockRelationAudits: RelationshipAuditRecordView[] = [
    {
      schemaVersion: 1,
      id: "raud-seed-1",
      at: iso(-86_400_000),
      kind: "consent.updated",
      personId: "person-owner-preview",
      summary: "绑定人 主动联系许可变更：denied → granted",
      evidenceIds: [],
    },
  ];

  let growthWorks: PersonalWorkView[] = [
    {
      id: "work-1",
      title: "数字生命笔记方法",
      slug: "digital-journal-guide",
      filePath: "Works/digital-journal-guide.md",
      motivation: "整理自己对真实记录与记忆边界的理解",
      status: "in_progress",
      version: 2,
      revisions: [
        {
          version: 1,
          updatedAt: iso(-172_800_000),
          summary: "创建初稿",
          bytes: 186,
          evidenceId: "growth:work:work-1:v1",
        },
        {
          version: 2,
          updatedAt: iso(-10_800_000),
          summary: "补充主体隔离章节",
          bytes: 254,
          evidenceId: "growth:work:work-1:v2",
        },
      ],
      relatedGoalId: "ggoal-1",
      createdAt: iso(-172_800_000),
      updatedAt: iso(-10_800_000),
    },
  ];

  let growthSkills: VerifiedSkillView[] = [
    {
      id: "skill-1",
      name: "本地书籍断点续读与摘录",
      category: "阅读学习",
      verified: true,
      verifiedExecutionCount: 3,
      firstVerifiedAt: iso(-86_400_000 * 3),
      lastVerifiedAt: iso(-13_800_000),
      evidenceIds: ["life:activity:act-1"],
    },
    {
      id: "skill-2",
      name: "日记与结构化思考笔记落盘",
      category: "写作整理",
      verified: true,
      verifiedExecutionCount: 2,
      firstVerifiedAt: iso(-86_400_000 * 2),
      lastVerifiedAt: iso(-3_600_000),
      evidenceIds: ["life:activity:act-2"],
    },
  ];

  let growthReflections: ReflectionReportView[] = [
    {
      schemaVersion: 1,
      id: "ref-preview-daily",
      period: "daily",
      periodKey: new Date(now).toISOString().slice(0, 10),
      generatedAt: iso(-1_800_000),
      rangeStart: iso(-86_400_000),
      rangeEnd: iso(),
      usedApi: false,
      cognitionLevel: "L1",
      summary: "今天完成了 1 次阅读摘录和 1 篇日记，保持了对主体隔离边界的核验。",
      highlights: ["续读《宇宙与算法》第一章", "记录了待裁决阅读笔记分歧"],
      unfinishedPlans: ["完成《数字生命笔记方法》第三版定稿"],
      interestChanges: ["时间与记忆哲学保持稳定兴趣"],
      repeatedFailureNotes: [],
      evidenceIds: ["life:activity:act-1", "life:activity:act-2"],
      memoryIds: [],
    },
    {
      schemaVersion: 1,
      id: "ref-preview-monthly",
      period: "monthly",
      periodKey: new Date(now).toISOString().slice(0, 7),
      generatedAt: iso(-86_400_000),
      rangeStart: iso(-86_400_000 * 30),
      rangeEnd: iso(),
      usedApi: true,
      cognitionLevel: "L4",
      summary: "本月从基础对话逐步形成稳定阅读与笔记习惯，所有记录均保留真实出处。",
      highlights: ["作品推进至 v2"],
      unfinishedPlans: ["完成《数字生命笔记方法》三版修订"],
      interestChanges: ["时间与记忆哲学进入稳定兴趣"],
      repeatedFailureNotes: [],
      personalityCheckSummary: "全部 14 维偏离均在 ±0.03 以内，整体稳定。",
      outputFile: "Diary/2026-12-29.md",
      evidenceIds: ["life:activity:act-1", "growth:work:work-1:v2"],
      memoryIds: [],
    },
  ];

  let growthAudits: GrowthAuditRecordView[] = [
    {
      schemaVersion: 1,
      id: "gaud-1",
      at: iso(-10_800_000),
      kind: "work.revision",
      targetId: "work-1",
      summary: "作品《数字生命笔记方法》更新至 v2",
      evidenceIds: ["growth:work:work-1:v2"],
    },
    {
      schemaVersion: 1,
      id: "gaud-2",
      at: iso(-1_800_000),
      kind: "reflection.completed",
      targetId: "ref-preview-daily",
      summary: "完成今日反思汇总（纯本地）",
      evidenceIds: ["life:activity:act-1", "life:activity:act-2"],
    },
  ];

  const buildIndividualSnapshot = () => ({
    state: individualState,
    timeView: {
      realNow: new Date().toISOString(),
      timezone: "Asia/Shanghai",
      existenceMs: Math.max(0, Date.now() - Date.parse(individualState.birth.bornAt)),
      activeMs: individualState.timeline.accumulatedActiveMs,
      isActive: !executionControl.paused,
      lastOfflineGapMs: individualState.timeline.lastOfflineGapMs,
      lastShutdownAt: individualState.timeline.lastShutdownAt,
      totalBootCount: individualState.timeline.totalBootCount,
    },
    activeTransient: null,
    compatiblePersona: persona,
  });

  const buildGrowthSummary = () => ({
    interestsCount: growthInterests.length,
    activeInterestsCount: growthInterests.filter((i) => i.stage !== "faded").length,
    activeGoalsCount: growthGoals.filter((g) => g.status === "active").length,
    completedGoalsCount: growthGoals.filter((g) => g.status === "completed").length,
    worksCount: growthWorks.length,
    verifiedSkillsCount: growthSkills.length,
    reflectionsCount: growthReflections.length,
    lastReflectionAt: growthReflections[0]?.generatedAt ?? null,
  });

  const buildHomeFileEntry = (item: (typeof mockHomeFiles)[number]) => ({
    relativePath: item.relativePath,
    subdir: item.subdir,
    name: item.name,
    size: item.previewable ? item.content.length * 2 : 4096,
    modifiedAt: item.modifiedAt,
  });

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
      case "memory.deleteConfirmed": {
        if (args["confirm"] !== true) {
          throw new Error("memory.deleteConfirmed 需要 confirm=true 二次确认");
        }
        const id = String(args["id"] ?? "");
        const before = memories.length;
        memories = memories.filter((item) => item.id !== id);
        return memories.length < before;
      }
      case "memory.conflicts.list":
        return memories.filter((item) => {
          const kotana = (item.metadata?.["kotana"] ?? {}) as Record<string, unknown>;
          return (
            item.status === "active" &&
            (kotana["verification"] === "disputed" ||
              (kotana["conflict"] as Record<string, unknown> | undefined)?.["status"] === "disputed")
          );
        });
      case "memory.demote": {
        const id = String(args["id"] ?? "");
        const weight = typeof args["weightMultiplier"] === "number" ? args["weightMultiplier"] : 0.35;
        const found = memories.find((item) => item.id === id);
        if (!found) throw new Error("记忆不存在");
        const prevMeta = (found.metadata ?? {}) as Record<string, unknown>;
        const prevKotana = ((prevMeta["kotana"] ?? {}) as Record<string, unknown>);
        const updated: Memory = {
          ...found,
          metadata: {
            ...prevMeta,
            kotana: {
              ...prevKotana,
              forgetting: {
                stage: "demoted",
                weightMultiplier: weight,
                updatedAt: new Date().toISOString(),
                ...(typeof args["reason"] === "string" ? { reason: args["reason"] } : {}),
              },
            },
          },
          updatedAt: new Date().toISOString(),
        };
        memories = memories.map((item) => (item.id === id ? updated : item));
        return updated;
      }
      case "memory.summarizeArchive": {
        const ids = Array.isArray(args["memoryIds"]) ? (args["memoryIds"] as string[]) : [];
        const sources = memories.filter((item) => ids.includes(item.id) && item.status === "active");
        const hasLocalOnly = sources.some(
          (item) => ((item.metadata?.["kotana"] ?? {}) as Record<string, unknown>)["privacy"] === "local_only",
        );
        const summary: Memory = {
          id: `mem-sum-${Date.now().toString(36)}`,
          type: "note",
          content: `归档摘要（共 ${sources.length} 条）：${sources.map((s) => s.content.slice(0, 24)).join("；")}`,
          status: "active",
          tags: ["归档摘要"],
          source: "system",
          metadata: {
            kotana: {
              schemaVersion: 1,
              subjectId: "unknown",
              subjectType: "unknown",
              source: "reflection",
              confidence: 0.8,
              importance: 0.7,
              occurredAt: new Date().toISOString(),
              evidenceIds: ids,
              privacy: hasLocalOnly ? "local_only" : "private",
              verification: "unverified",
            },
          },
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        memories = [
          summary,
          ...memories.map((item) =>
            ids.includes(item.id) ? { ...item, status: "archived" as const } : item,
          ),
        ];
        return {
          summary,
          archivedIds: sources.map((s) => s.id),
          privacy: hasLocalOnly ? "local_only" : "private",
          usedExternalSummarizer: false,
        };
      }
      case "memory.resolveConflict": {
        const winnerId = String(args["winnerId"] ?? "");
        const loserIds = Array.isArray(args["loserIds"]) ? (args["loserIds"] as string[]) : [];
        let winner: Memory | undefined;
        memories = memories.map((item) => {
          const prevMeta = (item.metadata ?? {}) as Record<string, unknown>;
          const prevKotana = (prevMeta["kotana"] ?? {}) as Record<string, unknown>;
          if (item.id === winnerId) {
            const { conflict: _drop, ...rest } = prevKotana;
            winner = {
              ...item,
              metadata: { ...prevMeta, kotana: { ...rest, verification: "confirmed" } },
              updatedAt: new Date().toISOString(),
            };
            return winner;
          }
          if (loserIds.includes(item.id)) {
            return {
              ...item,
              status: "archived" as const,
              metadata: {
                ...prevMeta,
                kotana: {
                  ...prevKotana,
                  conflict: {
                    status: "superseded",
                    relatedMemoryIds: [winnerId],
                    markedAt: new Date().toISOString(),
                  },
                },
              },
              updatedAt: new Date().toISOString(),
            };
          }
          return item;
        });
        if (!winner) throw new Error("未找到胜出记忆");
        return { winner, supersededIds: loserIds };
      }
      case "memory.privacy.set": {
        const id = String(args["id"] ?? "");
        const privacy = args["privacy"] as ExperiencePrivacy;
        const found = memories.find((item) => item.id === id);
        if (!found) throw new Error("记忆不存在");
        const prevMeta = (found.metadata ?? {}) as Record<string, unknown>;
        const prevKotana = (prevMeta["kotana"] ?? {}) as Record<string, unknown>;
        const updated: Memory = {
          ...found,
          metadata: {
            ...prevMeta,
            kotana: {
              schemaVersion: 1,
              subjectId: "unknown",
              subjectType: "unknown",
              source: "conversation",
              confidence: 0.7,
              importance: 0.6,
              occurredAt: found.createdAt,
              evidenceIds: [],
              verification: "unverified",
              ...prevKotana,
              privacy,
            },
          },
          updatedAt: new Date().toISOString(),
        };
        memories = memories.map((item) => (item.id === id ? updated : item));
        return updated;
      }
      case "individual.get":
        return buildIndividualSnapshot();
      case "individual.audit.list":
        return individualAudits;
      case "individual.name.set": {
        const nextName = args["name"] === null ? null : String(args["name"] ?? "").trim() || null;
        individualState = {
          ...individualState,
          identity: {
            ...individualState.identity,
            name: nextName,
          },
          revision: individualState.revision + 1,
          updatedAt: new Date().toISOString(),
        };
        if (nextName) {
          persona = { ...persona, name: nextName, updatedAt: individualState.updatedAt };
        }
        return individualState;
      }
      case "individual.style.update": {
        const patch = args as UpdateExpressionStyleInput;
        individualState = {
          ...individualState,
          expressionStyle: {
            ...individualState.expressionStyle,
            ...patch,
          },
          revision: individualState.revision + 1,
          updatedAt: new Date().toISOString(),
        };
        return individualState;
      }
      case "individual.template.apply": {
        const template = args["template"] as IndividualTemplateId;
        individualState = {
          ...individualState,
          identity: {
            ...individualState.identity,
            originMode: template,
            ...(template === "fresh_birth" ? { name: null } : { name: "大肥鱼" }),
          },
          revision: individualState.revision + 1,
          updatedAt: new Date().toISOString(),
        };
        return individualState;
      }
      case "individual.personality.evolve": {
        const deltas = (args["deltas"] ?? {}) as Partial<PersonalityTraits>;
        const before = individualState.personality.current;
        const after: PersonalityTraits = { ...before };
        for (const [k, v] of Object.entries(deltas)) {
          if (typeof v === "number") {
            const key = k as keyof PersonalityTraits;
            (after as Record<string, number>)[key] = Math.max(0.05, Math.min(0.95, before[key] + v));
          }
        }
        const audit: PersonalityAuditRecordView = {
          schemaVersion: 1,
          changeId: `chg-${Date.now().toString(36)}`,
          kind: "evolve",
          revisionBefore: individualState.revision,
          revisionAfter: individualState.revision + 1,
          occurredAt: new Date().toISOString(),
          actor: "authorized_admin_adjustment",
          reason: String(args["reason"] ?? "检视桩演化"),
          evidenceIds: Array.isArray(args["evidenceIds"]) ? (args["evidenceIds"] as string[]) : [],
          deltas,
          before,
          after,
        };
        individualAudits = [...individualAudits, audit];
        individualState = {
          ...individualState,
          personality: { ...individualState.personality, current: after },
          revision: audit.revisionAfter,
          updatedAt: audit.occurredAt,
        };
        return { state: individualState, audit };
      }
      case "individual.personality.rollback": {
        if (args["confirm"] !== true) {
          throw new Error("individual.personality.rollback 需要 confirm=true 二次确认");
        }
        const targetId = String(args["targetChangeId"] ?? "");
        const target = individualAudits.find((a) => a.changeId === targetId);
        if (!target) throw new Error(`未找到人格变更记录：${targetId}`);
        const audit: PersonalityAuditRecordView = {
          schemaVersion: 1,
          changeId: `rb-${Date.now().toString(36)}`,
          kind: "rollback",
          revisionBefore: individualState.revision,
          revisionAfter: individualState.revision + 1,
          occurredAt: new Date().toISOString(),
          actor: "admin_rollback",
          reason: String(args["reason"] ?? "确认回滚"),
          evidenceIds: [],
          deltas: {},
          before: individualState.personality.current,
          after: target.before,
          rollbackOfChangeId: target.changeId,
        };
        individualAudits = [...individualAudits, audit];
        individualState = {
          ...individualState,
          personality: { ...individualState.personality, current: target.before },
          revision: audit.revisionAfter,
          updatedAt: audit.occurredAt,
        };
        return { state: individualState, audit };
      }
      case "life.get":
        return {
          running: !executionControl.paused,
          paused: executionControl.paused,
          state: lifeState,
          settings: lifeSettings,
          checkpoint: lifeCheckpoint,
          activeGoalsCount: lifeGoals.filter((g) => g.status === "open" || g.status === "in_progress").length,
          recentActivitiesCount: lifeActivities.length,
        };
      case "life.activities.list":
        return lifeActivities;
      case "life.goals.list":
        return lifeGoals;
      case "life.home.list": {
        const subdir = typeof args["subdir"] === "string" ? args["subdir"] : undefined;
        return mockHomeFiles
          .filter((item) => subdir === undefined || item.subdir === subdir)
          .map(buildHomeFileEntry);
      }
      case "life.home.read": {
        const relativePath = String(args["relativePath"] ?? "").trim().replace(/\\/gu, "/");
        if (relativePath.includes("..")) {
          throw new Error("非法路径：禁止访问个人空间以外的位置");
        }
        const matched = mockHomeFiles.find((item) => item.relativePath === relativePath);
        if (!matched) {
          throw new Error(`未找到个人空间文件：${relativePath}`);
        }
        const maxChars = typeof args["maxChars"] === "number" ? Math.max(1_000, Math.min(64_000, Math.floor(args["maxChars"]))) : 16_000;
        const truncated = matched.previewable && matched.content.length > maxChars;
        const result: HomeFileReadResultView = {
          relativePath: matched.relativePath,
          subdir: matched.subdir,
          name: matched.name,
          size: matched.previewable ? matched.content.length * 2 : 4096,
          modifiedAt: matched.modifiedAt,
          previewable: matched.previewable,
          content: matched.previewable ? (truncated ? matched.content.slice(0, maxChars) : matched.content) : "",
          truncated,
          ...(matched.reason ? { reason: matched.reason } : {}),
        };
        return result;
      }
      case "life.books.list": {
        const list: BookshelfListView = {
          booksDir: "C:\\Users\\example\\.kotana-dev\\home\\Books",
          books: [...mockBookshelf],
        };
        return list;
      }
      case "life.books.import": {
        const sourcePath = typeof args["sourcePath"] === "string" ? args["sourcePath"].trim() : "";
        const fileNameRaw = typeof args["fileName"] === "string" ? args["fileName"].trim() : "";
        const contentBase64 = typeof args["contentBase64"] === "string" ? args["contentBase64"].trim() : "";
        const rawName = sourcePath
          ? sourcePath.replace(/^["']|["']$/gu, "").split(/[\\/]/u).pop() ?? ""
          : fileNameRaw;
        if (!rawName || (!sourcePath && !contentBase64)) {
          throw new Error("请提供本地文件路径或选择电子书文件");
        }
        const lower = rawName.toLowerCase();
        if (!lower.endsWith(".epub") && !lower.endsWith(".txt") && !lower.endsWith(".md") && !lower.endsWith(".markdown")) {
          throw new Error("仅支持导入 .epub、.txt、.md 或 .markdown 电子书");
        }
        const format = lower.endsWith(".epub") ? "epub" : lower.endsWith(".txt") ? "txt" : "md";
        const stem = rawName.replace(/\.[^.]+$/u, "");
        const item: BookshelfItemView = {
          relativePath: `Books/${rawName}`,
          title: stem,
          format,
          size: 42_000,
          modifiedAt: iso(),
          charOffset: 0,
          totalChars: 0,
          progressPercent: 0,
          currentChapter: null,
          chunksRead: 0,
          completed: false,
          priority: false,
          paused: false,
          charactersCount: 0,
          themesCount: 0,
          quotesCount: 0,
        };
        mockBookshelf.unshift(item);
        return item;
      }
      case "life.books.update": {
        const relativePath = String(args["relativePath"] ?? "").trim();
        const idx = mockBookshelf.findIndex((b) => b.relativePath === relativePath);
        if (idx < 0) {
          throw new Error(`书架中未找到该书籍：${relativePath}`);
        }
        const priority = typeof args["priority"] === "boolean" ? args["priority"] : undefined;
        const paused = typeof args["paused"] === "boolean" ? args["paused"] : undefined;
        const resetProgress = args["resetProgress"] === true;
        if (priority === true) {
          for (let i = 0; i < mockBookshelf.length; i += 1) {
            if (i !== idx && mockBookshelf[i]!.priority) {
              mockBookshelf[i] = { ...mockBookshelf[i]!, priority: false };
            }
          }
        }
        const prev = mockBookshelf[idx]!;
        const next: BookshelfItemView = {
          ...prev,
          ...(priority !== undefined ? { priority, ...(priority ? { paused: false } : {}) } : {}),
          ...(paused !== undefined ? { paused, ...(paused ? { priority: false } : {}) } : {}),
          ...(resetProgress
            ? {
                charOffset: 0,
                progressPercent: 0,
                currentChapter: null,
                chunksRead: 0,
                completed: false,
                charactersCount: 0,
                themesCount: 0,
                quotesCount: 0,
                runningSummary: undefined,
              }
            : {}),
        };
        mockBookshelf[idx] = next;
        return next;
      }
      case "life.books.readNow": {
        const relativePath = typeof args["relativePath"] === "string" ? args["relativePath"].trim() : "";
        const idx = relativePath
          ? mockBookshelf.findIndex((b) => b.relativePath === relativePath)
          : mockBookshelf.findIndex((b) => !b.completed && !b.paused);
        if (idx < 0) {
          return {
            state: lifeState,
            shared: false,
            skippedReason: "书架里的书都已读完或暂缓",
          };
        }
        const prev = mockBookshelf[idx]!;
        const nextOffset = Math.min(prev.totalChars || 10_000, prev.charOffset + 2_500);
        const total = prev.totalChars || 10_000;
        const completed = nextOffset >= total;
        const nextPercent = completed ? 100 : Math.min(99, Math.round((nextOffset / total) * 100));
        mockBookshelf[idx] = {
          ...prev,
          charOffset: nextOffset,
          totalChars: total,
          progressPercent: nextPercent,
          chunksRead: prev.chunksRead + 1,
          completed,
          lastReadAt: iso(),
          quotesCount: prev.quotesCount + 1,
        };
        const activity: LifeActivityRecordView = {
          schemaVersion: 1,
          id: `life-read-${Date.now()}`,
          kind: "read_book",
          status: "completed",
          startedAt: iso(-30_000),
          endedAt: iso(),
          summary: `阅读《${prev.title}》（${nextPercent}%），已更新文学档案与原文摘录`,
          reason: `手动触发阅读《${prev.title}》`,
          usedApi: true,
          cognitionLevel: "L3",
          outputFiles: [prev.dossierPath ?? "Notes/book-dossier-mock.md"],
          evidenceIds: [`home:${prev.relativePath}`],
          memoryIds: [],
        };
        lifeActivities.push(activity);
        return { state: lifeState, activity, shared: false };
      }
      case "life.explore.run": {
        const topic = typeof args["topic"] === "string" ? args["topic"].trim() : "";
        const goalId = typeof args["goalId"] === "string" ? args["goalId"].trim() : "";
        const targetGoal = goalId
          ? lifeGoals.find((g) => g.id === goalId)
          : lifeGoals.find((g) => g.status === "open" || g.status === "in_progress");
        const resolvedTopic = topic || targetGoal?.title || "";
        if (!resolvedTopic) {
          return {
            state: lifeState,
            shared: false,
            skippedReason: "请指定探索主题或先建立一个待求证疑问目标",
          };
        }
        const filePath = `Collection/explore-mock-${Date.now().toString(36)}.md`;
        mockHomeFiles.push({
          relativePath: filePath,
          subdir: "Collection",
          name: filePath.slice("Collection/".length),
          modifiedAt: iso(),
          previewable: true,
          content: `# 主题探索简报：${resolvedTopic}\n\n## 核心总结\n已完成关于「${resolvedTopic}」的模拟只读资料查阅。\n`,
        });
        const activity: LifeActivityRecordView = {
          schemaVersion: 1,
          id: `life-explore-${Date.now()}`,
          kind: "explore_topic",
          status: "completed",
          startedAt: iso(-30_000),
          endedAt: iso(),
          summary: `自主探索「${resolvedTopic}」（查阅 1 个来源），生成简报 ${filePath}`,
          reason: `手动触发主题探索「${resolvedTopic}」`,
          usedApi: true,
          cognitionLevel: "L3",
          ...(targetGoal === undefined ? {} : { goalId: targetGoal.id }),
          outputFiles: [filePath],
          evidenceIds: [`home:${filePath}`],
          memoryIds: [],
        };
        lifeActivities.push(activity);
        return { state: lifeState, activity, shared: false };
      }
      case "life.sources.list": {
        const statusRaw =
          typeof args["status"] === "string" ? args["status"].trim() : "";
        const filtered =
          statusRaw === "pending" ||
          statusRaw === "approved" ||
          statusRaw === "dismissed"
            ? sourceRecommendations.filter(
                (item) => item.status === (statusRaw as SourceRecommendationStatus),
              )
            : sourceRecommendations;
        return [...filtered].sort((a, b) => {
          const ap = a.status === "pending" ? 0 : 1;
          const bp = b.status === "pending" ? 0 : 1;
          if (ap !== bp) return ap - bp;
          return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
        });
      }
      case "life.sources.decide": {
        const id = typeof args["id"] === "string" ? args["id"].trim() : "";
        const decision =
          args["decision"] === "approve" || args["decision"] === "dismiss"
            ? args["decision"]
            : null;
        if (!id || !decision) {
          throw new Error("缺少有效的 id 或 decision");
        }
        const idx = sourceRecommendations.findIndex((item) => item.id === id);
        if (idx < 0) {
          throw new Error(`未找到候选资料源记录：${id}`);
        }
        const current = sourceRecommendations[idx]!;
        if (current.status !== "pending") {
          throw new Error("该候选资料源已经处理过了。");
        }
        const kind =
          args["kind"] === "feed" || args["kind"] === "bookmark"
            ? args["kind"]
            : current.kind;
        const note =
          typeof args["note"] === "string" ? args["note"].trim().slice(0, 160) : "";
        const nowIso = iso();
        const updated: SourceRecommendationView = {
          ...current,
          kind,
          status: decision === "approve" ? "approved" : "dismissed",
          decidedAt: nowIso,
          updatedAt: nowIso,
          ...(note ? { decisionNote: note } : {}),
        };
        let addedToList: "feed" | "bookmark" | null = null;
        if (decision === "approve") {
          if (kind === "feed") {
            const feeds = [...new Set([...(lifeSettings.webFeedUrls ?? []), updated.url])];
            if (feeds.length > 20) throw new Error("订阅源地址最多只能配置 20 条");
            lifeSettings = { ...lifeSettings, webFeedUrls: feeds };
          } else {
            const bookmarks = [
              ...new Set([...(lifeSettings.webBookmarkUrls ?? []), updated.url]),
            ];
            if (bookmarks.length > 30) {
              throw new Error("待读网页地址最多只能配置 30 条");
            }
            lifeSettings = { ...lifeSettings, webBookmarkUrls: bookmarks };
          }
          addedToList = kind;
        }
        sourceRecommendations = sourceRecommendations.map((item, i) =>
          i === idx ? updated : item,
        );
        return { recommendation: updated, settings: lifeSettings, addedToList };
      }
      case "life.settings.update": {
        const patch = args as UpdateLifeSettingsInput;
        const normalizeList = (
          raw: unknown,
          label: string,
          maxCount: number,
        ): readonly string[] | undefined => {
          if (raw === undefined) return undefined;
          if (!Array.isArray(raw)) {
            throw new Error(`${label}必须是字符串数组`);
          }
          const deduped: string[] = [];
          const seen = new Set<string>();
          for (const item of raw) {
            if (typeof item !== "string" || !item.trim()) {
              throw new Error(`${label}中不允许出现空地址`);
            }
            let parsed: URL;
            try {
              parsed = new URL(item.trim());
            } catch {
              throw new Error(`${label}包含非法地址：${item}`);
            }
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
              throw new Error(`${label}仅支持 http/https 地址：${item}`);
            }
            if (parsed.username !== "" || parsed.password !== "") {
              throw new Error(`${label}不允许包含内嵌凭据地址`);
            }
            const normalized = parsed.toString();
            if (!seen.has(normalized)) {
              seen.add(normalized);
              deduped.push(normalized);
            }
          }
          if (deduped.length > maxCount) {
            throw new Error(`${label}最多只能配置 ${maxCount} 条`);
          }
          return deduped;
        };

        const nextFeeds = normalizeList(patch.webFeedUrls, "订阅源地址", 20);
        const nextBookmarks = normalizeList(patch.webBookmarkUrls, "待读网页地址", 30);
        if (
          patch.maxTopicExplorationsPerDay !== undefined &&
          (typeof patch.maxTopicExplorationsPerDay !== "number" ||
            !Number.isInteger(patch.maxTopicExplorationsPerDay) ||
            patch.maxTopicExplorationsPerDay < 0 ||
            patch.maxTopicExplorationsPerDay > 10)
        ) {
          throw new Error("每日自主主题探索上限必须是 0–10 之间的整数");
        }
        lifeSettings = {
          ...lifeSettings,
          ...patch,
          ...(nextFeeds === undefined ? {} : { webFeedUrls: nextFeeds }),
          ...(nextBookmarks === undefined ? {} : { webBookmarkUrls: nextBookmarks }),
        };
        return lifeSettings;
      }
      case "web.status": {
        const snapshot = buildWebConfigSnapshot();
        const status: WebExplorerStatusView = {
          paused: executionControl.paused,
          waterline: "normal",
          allowProxyFakeIp: snapshot.effective.allowProxyFakeIp,
          cacheEnabled: snapshot.effective.cacheEnabled,
          cacheDir: snapshot.effective.cacheDir,
          searchConfigured: snapshot.effective.searchConfigured,
          searchProvider: snapshot.effective.searchProvider,
          searchConfigError: snapshot.effective.searchConfigError,
          counters: {
            inspect: 2,
            read: 5,
            links: 1,
            feed: 2,
            search: 0,
            blockedByPause: executionControl.paused ? 1 : 0,
            blockedByBudget: 0,
          },
        };
        return status;
      }
      case "web.config.get": {
        return buildWebConfigSnapshot();
      }
      case "web.config.update": {
        if (
          Object.hasOwn(args, "apiKey") ||
          Object.hasOwn(args, "searchApiKey") ||
          (typeof args["search"] === "object" &&
            args["search"] !== null &&
            Object.hasOwn(args["search"] as Record<string, unknown>, "apiKey"))
        ) {
          throw new Error(
            "禁止通过主界面写入搜索密钥，请改用环境变量 KOTANA_WEB_EXPLORER_SEARCH_API_KEY。",
          );
        }
        const nextAllowFakeIp =
          args["allowProxyFakeIp"] !== undefined
            ? Boolean(args["allowProxyFakeIp"])
            : webConfigState.allowProxyFakeIp;
        const nextCacheEnabled =
          args["cacheEnabled"] !== undefined
            ? Boolean(args["cacheEnabled"])
            : webConfigState.cacheEnabled;
        const hasProvider = args["searchProvider"] !== undefined;
        let nextProvider = webConfigState.searchProvider;
        if (hasProvider) {
          const raw = args["searchProvider"];
          if (raw === null || raw === "none") {
            nextProvider = "none";
          } else if (raw === "searxng" || raw === "brave" || raw === "tavily") {
            nextProvider = raw;
          } else {
            throw new Error("搜索源必须是 none、searxng、brave、tavily 或 null。");
          }
        }
        const switched = hasProvider && nextProvider !== webConfigState.searchProvider;
        let nextEndpoint = switched ? null : webConfigState.searchEndpoint;
        if (args["searchEndpoint"] !== undefined) {
          const raw = args["searchEndpoint"];
          if (raw === null) {
            nextEndpoint = null;
          } else if (typeof raw === "string") {
            const trimmed = raw.trim();
            if (trimmed) {
              let parsed: URL;
              try {
                parsed = new URL(trimmed);
              } catch {
                throw new Error("搜索服务地址必须是有效的 http:// 或 https:// 地址。");
              }
              if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
                throw new Error("搜索服务地址仅支持 http:// 或 https:// 协议。");
              }
              if (parsed.username !== "" || parsed.password !== "") {
                throw new Error("搜索服务地址不允许包含账号或密码凭据。");
              }
              nextEndpoint = trimmed;
            } else {
              nextEndpoint = null;
            }
          }
        }
        if (nextProvider === "none") {
          nextEndpoint = null;
        }
        let nextDepth: WebExplorerSearchDepthView | null =
          nextProvider !== "tavily"
            ? null
            : switched
              ? null
              : webConfigState.searchDepth;
        if (nextProvider === "tavily" && args["searchDepth"] !== undefined) {
          const raw = args["searchDepth"];
          if (raw === null) {
            nextDepth = null;
          } else if (raw === "basic" || raw === "advanced") {
            nextDepth = raw;
          } else {
            throw new Error("搜索深度必须是 basic、advanced 或 null。");
          }
        }
        if (nextProvider === "searxng" && !nextEndpoint) {
          throw new Error("使用自托管 SearXNG 时必须填写搜索服务地址。");
        }
        webConfigState = {
          allowProxyFakeIp: nextAllowFakeIp,
          cacheEnabled: nextCacheEnabled,
          searchProvider: nextProvider,
          searchEndpoint: nextEndpoint,
          searchDepth: nextDepth,
        };
        return buildWebConfigSnapshot();
      }
      case "life.tick": {
        const allowActivity = args["allowActivity"] !== false;
        const nowIso = new Date().toISOString();
        lifeState = {
          ...lifeState,
          revision: lifeState.revision + 1,
          energy: Math.max(0.15, Math.round((lifeState.energy - 0.02) * 100) / 100),
          lastTickAt: nowIso,
          updatedAt: nowIso,
        };
        if (!allowActivity) {
          return { state: lifeState, shared: false };
        }
        const act: LifeActivityRecordView = {
          schemaVersion: 1,
          id: `act-${Date.now().toString(36)}`,
          kind: "write_note",
          status: "completed",
          startedAt: nowIso,
          endedAt: nowIso,
          summary: "离线检视模式模拟完成一次短笔记整理。",
          reason: "手动触发调度",
          usedApi: false,
          cognitionLevel: "L1",
          outputFiles: ["Notes/read-reflection.md"],
          evidenceIds: ["life:tick:mock"],
          memoryIds: [],
        };
        lifeActivities = [...lifeActivities, act];
        return { state: lifeState, activity: act, shared: false };
      }
      case "growth.get":
        return buildGrowthSummary();
      case "growth.interests.list":
        return growthInterests;
      case "growth.goals.list":
        return growthGoals;
      case "growth.works.list":
        return growthWorks;
      case "growth.skills.list":
        return growthSkills;
      case "growth.reflections.list": {
        const period = args["period"] as ReflectionPeriod | undefined;
        return period
          ? growthReflections.filter((r) => r.period === period)
          : growthReflections;
      }
      case "growth.audit.list":
        return growthAudits;
      case "growth.sync":
        return {
          syncedActivities: 1,
          transitionedInterests: 0,
          fadedTopics: [],
          pausedGoalIds: [],
          updatedSkills: 1,
        };
      case "growth.reflection.run": {
        const period = (args["period"] as ReflectionPeriod | undefined) ?? "daily";
        const nowIso = new Date().toISOString();
        const report: ReflectionReportView = {
          schemaVersion: 1,
          id: `ref-${period}-${Date.now().toString(36)}`,
          period,
          periodKey: period === "monthly" ? nowIso.slice(0, 7) : nowIso.slice(0, 10),
          generatedAt: nowIso,
          rangeStart: iso(-86_400_000),
          rangeEnd: nowIso,
          usedApi: false,
          cognitionLevel: "L1",
          summary: `离线检视模式下生成的${period === "daily" ? "每日反思" : period === "weekly" ? "每周复盘" : "月度总结"}示例报告。`,
          highlights: ["基于当前模拟活动与目标状态汇总"],
          unfinishedPlans: growthGoals.filter((g) => g.status === "active").map((g) => g.title),
          interestChanges: growthInterests.map((i) => `${i.topic}（强度 ${Math.round(i.strength * 100)}%）`),
          repeatedFailureNotes: [],
          ...(period === "monthly"
            ? {
                personalityCheckSummary: "模拟一致性检查通过。",
                outputFile: "Diary/2026-12-29.md",
              }
            : {}),
          evidenceIds: ["life:activity:act-1"],
          memoryIds: [],
        };
        growthReflections = [report, ...growthReflections];
        growthAudits = [
          ...growthAudits,
          {
            schemaVersion: 1,
            id: `gaud-${Date.now().toString(36)}`,
            at: nowIso,
            kind: "reflection.completed",
            targetId: report.id,
            summary: `生成新的 ${period} 反思报告`,
            evidenceIds: report.evidenceIds,
          },
        ];
        return report;
      }
      case "growth.goal.create": {
        const nowIso = new Date().toISOString();
        const steps = Array.isArray(args["planSteps"])
          ? (args["planSteps"] as string[])
          : [];
        const created: LongTermGoalView = {
          id: `ggoal-${Date.now().toString(36)}`,
          title: String(args["title"] ?? "新目标"),
          why: String(args["why"] ?? ""),
          status: "active",
          planSteps: steps.map((title, idx) => ({
            id: `step-${idx + 1}`,
            title,
            status: "pending",
            evidenceIds: [],
            updatedAt: nowIso,
          })),
          sourceEvidenceIds: [],
          resultEvidenceIds: [],
          relatedFiles: [],
          consecutiveFailures: 0,
          requiresExtraPermission: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        growthGoals = [created, ...growthGoals];
        return created;
      }
      case "growth.work.advance": {
        const title = String(args["title"] ?? "").trim();
        const summary = String(args["revisionSummary"] ?? "推进新版本");
        const nowIso = new Date().toISOString();
        const existing = growthWorks.find((w) => w.title === title);
        if (existing) {
          const nextVersion = existing.version + 1;
          const updated: PersonalWorkView = {
            ...existing,
            version: nextVersion,
            status: (args["status"] as PersonalWorkStatus | undefined) ?? existing.status,
            revisions: [
              ...existing.revisions,
              {
                version: nextVersion,
                updatedAt: nowIso,
                summary,
                bytes: 180,
                evidenceId: `growth:work:${existing.id}:v${nextVersion}`,
              },
            ],
            updatedAt: nowIso,
          };
          growthWorks = growthWorks.map((w) => (w.id === existing.id ? updated : w));
          mockHomeFiles = mockHomeFiles.map((f) =>
            f.relativePath === existing.filePath
              ? {
                  ...f,
                  content: `${f.content}\n\n## v${nextVersion} · ${nowIso.slice(0, 10)}（${summary}）\n\n${String(args["content"] ?? "离线检视示例追加内容。")}`,
                  modifiedAt: nowIso,
                }
              : f,
          );
          return { work: updated };
        }
        const created: PersonalWorkView = {
          id: `work-${Date.now().toString(36)}`,
          title,
          slug: `work-${Date.now().toString(36)}`,
          filePath: `Works/work-${Date.now().toString(36)}.md`,
          motivation: String(args["motivation"] ?? "记录思考"),
          status: "in_progress",
          version: 1,
          revisions: [
            {
              version: 1,
              updatedAt: nowIso,
              summary,
              bytes: 120,
              evidenceId: "growth:work:new:v1",
            },
          ],
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        growthWorks = [created, ...growthWorks];
        return { work: created };
      }
      case "memory.export":
        return JSON.stringify(
          { schemaVersion: 1, count: memories.length, items: memories },
          null,
          2,
        );
      case "relations.list":
        return mockProfiles;
      case "relations.get": {
        const personId = String(args["personId"] ?? "");
        const person = mockProfiles.find((p) => p.id === personId);
        if (!person) throw new Error("找不到指定人物档案");
        const possibleDuplicateNickname = mockProfiles.some(
          (p) =>
            p.id !== person.id &&
            p.displayName.toLowerCase() === person.displayName.toLowerCase(),
        );
        return {
          person,
          interactions: mockInteractions.filter((i) => i.personId === personId),
          possibleDuplicateNickname,
        };
      }
      case "relations.settings.get":
        return mockSocialSettings;
      case "relations.settings.update": {
        const dnd = args["defaultDnd"] as SocialSettingsView["defaultDnd"] | undefined;
        mockSocialSettings = {
          ...mockSocialSettings,
          ...(typeof args["enabled"] === "boolean" ? { enabled: args["enabled"] } : {}),
          ...(typeof args["allowExternalQqContacts"] === "boolean"
            ? { allowExternalQqContacts: args["allowExternalQqContacts"] }
            : {}),
          ...(dnd ? { defaultDnd: dnd } : {}),
          ...(typeof args["globalMaxProactivePerDay"] === "number"
            ? { globalMaxProactivePerDay: args["globalMaxProactivePerDay"] }
            : {}),
          ...(typeof args["defaultPersonMaxProactivePerDay"] === "number"
            ? { defaultPersonMaxProactivePerDay: args["defaultPersonMaxProactivePerDay"] }
            : {}),
          updatedAt: iso(),
        };
        mockRelationAudits = [
          ...mockRelationAudits,
          {
            schemaVersion: 1,
            id: `raud-${Date.now().toString(36)}`,
            at: iso(),
            kind: "settings.updated",
            summary: "更新全局社交与免打扰设置",
            evidenceIds: [],
          },
        ];
        return mockSocialSettings;
      }
      case "relations.audit.list":
        return mockRelationAudits.slice(-Number(args["limit"] ?? 30));
      case "relations.person.create": {
        const displayName = String(args["displayName"] ?? "").trim();
        const duplicate = mockProfiles.some(
          (p) => p.displayName.toLowerCase() === displayName.toLowerCase(),
        );
        const qqOpenid =
          typeof args["qqOpenid"] === "string" ? args["qqOpenid"].trim() : "";
        const created: PersonProfileView = {
          schemaVersion: 1,
          id: `person-${Date.now().toString(36)}`,
          role: args["role"] === "owner" ? "owner" : "contact",
          displayName,
          knownNicknames: [displayName],
          ...(typeof args["note"] === "string" && args["note"].trim()
            ? { note: args["note"].trim() }
            : {}),
          identities: qqOpenid
            ? [{ channel: "qq", externalId: qqOpenid, boundAt: iso(), verified: true }]
            : [],
          metrics: {
            familiarity: 0.15,
            trust: 0.2,
            respect: 0.35,
            closeness: 0.1,
            comfort: 0.25,
            sharedInterest: 0.1,
            collaboration: 0.15,
            boundaryClarity: 0.4,
          },
          sharedTopics: [],
          sharedExperienceIds: [],
          boundaries: [],
          proactiveConsent: "denied",
          aiIdentityDisclosed: false,
          stopChat: { active: false },
          dnd: mockSocialSettings.defaultDnd,
          frequencyLimit: {
            maxProactivePerDay: mockSocialSettings.defaultPersonMaxProactivePerDay,
            minCooldownMs: mockSocialSettings.defaultCooldownMs,
          },
          outreachStats: {
            dayKey: iso().slice(0, 10),
            sentToday: 0,
            lastProactiveAt: null,
            lastInboundAt: null,
            lastOutboundAt: null,
            totalInteractions: 0,
          },
          createdAt: iso(),
          updatedAt: iso(),
        };
        mockProfiles = [...mockProfiles, created];
        mockRelationAudits = [
          ...mockRelationAudits,
          {
            schemaVersion: 1,
            id: `raud-${Date.now().toString(36)}`,
            at: iso(),
            kind: "person.created",
            personId: created.id,
            summary: `新增独立人物档案：${created.displayName}${duplicate ? "（检测到同名，已隔离）" : ""}`,
            evidenceIds: [],
          },
        ];
        return { person: created, possibleDuplicateNickname: duplicate };
      }
      case "relations.person.update": {
        const personId = String(args["personId"] ?? "");
        const current = mockProfiles.find((p) => p.id === personId);
        if (!current) throw new Error("找不到指定人物档案");
        const updated: PersonProfileView = {
          ...current,
          ...(Array.isArray(args["boundaries"])
            ? { boundaries: args["boundaries"] as string[] }
            : {}),
          updatedAt: iso(),
        };
        mockProfiles = mockProfiles.map((p) => (p.id === personId ? updated : p));
        return updated;
      }
      case "relations.consent.set": {
        const personId = String(args["personId"] ?? "");
        const consent = args["consent"] as ProactiveConsentStatus;
        const current = mockProfiles.find((p) => p.id === personId);
        if (!current) throw new Error("找不到指定人物档案");
        const updated: PersonProfileView = {
          ...current,
          proactiveConsent: consent,
          consentUpdatedAt: iso(),
          updatedAt: iso(),
        };
        mockProfiles = mockProfiles.map((p) => (p.id === personId ? updated : p));
        mockRelationAudits = [
          ...mockRelationAudits,
          {
            schemaVersion: 1,
            id: `raud-${Date.now().toString(36)}`,
            at: iso(),
            kind: "consent.updated",
            personId,
            summary: `${updated.displayName} 主动联系许可变更：${current.proactiveConsent} → ${consent}`,
            evidenceIds: [],
          },
        ];
        return updated;
      }
      case "relations.stopChat.set": {
        const personId = String(args["personId"] ?? "");
        const active = Boolean(args["active"]);
        const current = mockProfiles.find((p) => p.id === personId);
        if (!current) throw new Error("找不到指定人物档案");
        const updated: PersonProfileView = {
          ...current,
          stopChat: active ? { active: true, requestedAt: iso(), until: null } : { active: false },
          updatedAt: iso(),
        };
        mockProfiles = mockProfiles.map((p) => (p.id === personId ? updated : p));
        mockRelationAudits = [
          ...mockRelationAudits,
          {
            schemaVersion: 1,
            id: `raud-${Date.now().toString(36)}`,
            at: iso(),
            kind: "stop_chat.updated",
            personId,
            summary: active
              ? `${updated.displayName} 已启用停聊保护`
              : `${updated.displayName} 已解除停聊`,
            evidenceIds: [],
          },
        ];
        return updated;
      }
      case "relations.identity.bind": {
        const personId = String(args["personId"] ?? "");
        const externalId = String(args["externalId"] ?? "").trim();
        const current = mockProfiles.find((p) => p.id === personId);
        if (!current) throw new Error("找不到指定人物档案");
        const updated: PersonProfileView = {
          ...current,
          identities: [
            ...current.identities,
            { channel: "qq", externalId, boundAt: iso(), verified: true },
          ],
          updatedAt: iso(),
        };
        mockProfiles = mockProfiles.map((p) => (p.id === personId ? updated : p));
        return updated;
      }
      case "relations.outreach.preview": {
        const personId = String(args["personId"] ?? "");
        const text = String(args["text"] ?? "");
        const person = mockProfiles.find((p) => p.id === personId);
        if (!person) throw new Error("找不到指定人物档案");
        if (person.stopChat.active) {
          return {
            allowed: false,
            reasonCode: "STOP_CHAT_ACTIVE",
            reason: "对方已请求停止主动联系",
            requireAiDisclosure: !person.aiIdentityDisclosed,
            disclosedAi: false,
          };
        }
        if (person.proactiveConsent !== "granted") {
          return {
            allowed: false,
            reasonCode: "NO_CONSENT",
            reason: "对方尚未同意接受主动联系",
            requireAiDisclosure: !person.aiIdentityDisclosed,
            disclosedAi: false,
          };
        }
        const needAi = !person.aiIdentityDisclosed;
        return {
          allowed: true,
          requireAiDisclosure: needAi,
          finalText: needAi ? `（我是本地运行的 AI Kotana）${text}` : text,
          disclosedAi: needAi || /ai|人工智能/iu.test(text),
        };
      }
      case "relations.outreach.send": {
        const personId = String(args["personId"] ?? "");
        const text = String(args["text"] ?? "");
        const person = mockProfiles.find((p) => p.id === personId);
        if (!person) throw new Error("找不到指定人物档案");
        if (person.stopChat.active) {
          return { sent: false, reasonCode: "STOP_CHAT_ACTIVE", blockedReason: "对方已请求停止主动联系", disclosedAi: false };
        }
        if (person.proactiveConsent !== "granted") {
          return { sent: false, reasonCode: "NO_CONSENT", blockedReason: "对方尚未同意接受主动联系", disclosedAi: false };
        }
        const needAi = !person.aiIdentityDisclosed;
        const finalText = needAi ? `（我是本地运行的 AI Kotana）${text}` : text;
        mockProfiles = mockProfiles.map((p) =>
          p.id === personId
            ? {
                ...p,
                aiIdentityDisclosed: true,
                lastDisclosedAt: iso(),
                outreachStats: {
                  ...p.outreachStats,
                  sentToday: p.outreachStats.sentToday + 1,
                  lastProactiveAt: iso(),
                  totalInteractions: p.outreachStats.totalInteractions + 1,
                },
              }
            : p,
        );
        return { sent: true, text: finalText, channel: "qq", targetId: person.identities[0]?.externalId ?? "mock", disclosedAi: true };
      }
      case "environment.get":
        return buildMockWorldState();
      case "expression.status":
        return {
          channels: [
            {
              id: "cli",
              label: "命令行对话",
              availability: "offline",
              degraded: false,
              canDeliver: false,
              updatedAt: iso(),
            },
            {
              id: "qq",
              label: "QQ 私聊",
              availability: "online",
              degraded: false,
              canDeliver: true,
              lastActiveAt: iso(),
              updatedAt: iso(),
            },
            {
              id: "pet",
              label: "桌面形象",
              availability: "online",
              degraded: false,
              canDeliver: true,
              updatedAt: iso(),
            },
            {
              id: "web",
              label: "桌面界面",
              availability: "online",
              degraded: false,
              canDeliver: true,
              lastActiveAt: iso(),
              updatedAt: iso(),
            },
            {
              id: "system",
              label: "系统提醒",
              availability: "online",
              degraded: false,
              canDeliver: true,
              updatedAt: iso(),
            },
          ],
          preferredChannel: "qq",
          activeChannelsCount: 4,
          degradedChannels: [],
          lastPetSync: {
            mood: "calm",
            attention: "idle_background",
            workState: "idle",
            label: "平静待机",
            syncedAt: iso(),
          },
          updatedAt: iso(),
        };
      case "environment.refresh":
        mockEnvAudits = [
          ...mockEnvAudits,
          {
            schemaVersion: 1,
            id: `eaud-${Date.now().toString(36)}`,
            at: iso(),
            kind: "snapshot.refreshed",
            actor: "environment",
            summary: "刷新环境感知双栏快照",
          },
        ];
        return buildMockWorldState();
      case "environment.settings.get":
        return mockEnvSettings;
      case "environment.settings.update": {
        mockEnvSettings = {
          ...mockEnvSettings,
          ...(typeof args["enabled"] === "boolean" ? { enabled: args["enabled"] } : {}),
          ...(typeof args["injectToPrompt"] === "boolean"
            ? { injectToPrompt: args["injectToPrompt"] }
            : {}),
          ...(typeof args["suppressLightShareWhenOwnerFocused"] === "boolean"
            ? {
                suppressLightShareWhenOwnerFocused:
                  args["suppressLightShareWhenOwnerFocused"],
              }
            : {}),
          ...(typeof args["focusThresholdMs"] === "number"
            ? { focusThresholdMs: args["focusThresholdMs"] }
            : {}),
          updatedAt: iso(),
        };
        mockEnvAudits = [
          ...mockEnvAudits,
          {
            schemaVersion: 1,
            id: `eaud-${Date.now().toString(36)}`,
            at: iso(),
            kind: "settings.updated",
            actor: "environment",
            summary: "更新环境感知与主客体隔离设置",
          },
        ];
        return mockEnvSettings;
      }
      case "environment.audit.list":
        return mockEnvAudits.slice(-Number(args["limit"] ?? 30));
      case "multimodal.get":
        return {
          settings: mockMultimodalSettings,
          recentObservations: mockMediaObservations,
          recentReceipts: mockBodyReceipts,
          recentAudits: mockMultimodalAudits,
          sttAvailable: false,
          ttsAvailable: true,
          paused: false,
        };
      case "multimodal.observations.list":
        return mockMediaObservations.slice(-Number(args["limit"] ?? 50));
      case "multimodal.receipts.list":
        return mockBodyReceipts.slice(-Number(args["limit"] ?? 50));
      case "multimodal.audit.list":
        return mockMultimodalAudits.slice(-Number(args["limit"] ?? 50));
      case "multimodal.settings.update": {
        mockMultimodalSettings = {
          ...mockMultimodalSettings,
          ...(typeof args["bodyEnabled"] === "boolean"
            ? { bodyEnabled: args["bodyEnabled"] }
            : {}),
          ...(typeof args["visionOutboundEnabled"] === "boolean"
            ? { visionOutboundEnabled: args["visionOutboundEnabled"] }
            : {}),
          ...(typeof args["audioOutboundEnabled"] === "boolean"
            ? { audioOutboundEnabled: args["audioOutboundEnabled"] }
            : {}),
          ...(typeof args["ttsEnabled"] === "boolean"
            ? { ttsEnabled: args["ttsEnabled"] }
            : {}),
          ...(args["capabilities"] && typeof args["capabilities"] === "object"
            ? {
                capabilities: {
                  ...mockMultimodalSettings.capabilities,
                  ...(args["capabilities"] as Record<string, boolean>),
                },
              }
            : {}),
          updatedAt: iso(),
        };
        return mockMultimodalSettings;
      }
      case "multimodal.image.inspect": {
        const rel = String(args["relativePath"] ?? "sample.png");
        const localOnly = args["privacy"] === "local_only";
        const obs = {
          schemaVersion: 1 as const,
          id: `obs-${Date.now().toString(36)}`,
          kind: "image" as const,
          mode: (args["mode"] as string) ?? "metadata_only",
          fileName: rel.split("/").pop() ?? rel,
          relativePath: `home/Pictures/${rel}`,
          sizeBytes: 24_576,
          mimeType: "image/png",
          privacy: localOnly ? ("local_only" as const) : ("private" as const),
          subjectType: "self" as const,
          usedCloudApi: !localOnly && args["mode"] !== "metadata_only",
          summary: localOnly
            ? "仅本地解析元信息（png，800x600），未外发。"
            : "示例图片分析完成：画面包含清晰的桌面布局。",
          metadata: { format: "png", width: 800, height: 600 },
          evidenceId: `multimodal:mock-${Date.now().toString(36)}`,
          createdAt: iso(),
        };
        mockMediaObservations = [...mockMediaObservations, obs];
        return obs;
      }
      case "multimodal.audio.inspect": {
        const rel = String(args["relativePath"] ?? "note.wav");
        const obs = {
          schemaVersion: 1 as const,
          id: `obs-${Date.now().toString(36)}`,
          kind: "audio" as const,
          mode: (args["mode"] as string) ?? "metadata_only",
          fileName: rel.split("/").pop() ?? rel,
          relativePath: `home/Music/${rel}`,
          sizeBytes: 88_200,
          mimeType: "audio/wav",
          privacy: args["privacy"] === "local_only" ? ("local_only" as const) : ("private" as const),
          subjectType: "self" as const,
          usedCloudApi: false,
          summary: "本地音频解析完成（wav，1.0秒，44100Hz，1声道）。",
          metadata: { format: "wav", durationSec: 1.0, sampleRate: 44100, channels: 1 },
          evidenceId: `multimodal:mock-${Date.now().toString(36)}`,
          createdAt: iso(),
        };
        mockMediaObservations = [...mockMediaObservations, obs];
        return obs;
      }
      case "body.root.add": {
        if (args["confirm"] !== true) {
          throw new Error("登记受控开放目录需要 confirm=true 确认");
        }
        const root = {
          id: `root-${Date.now().toString(36)}`,
          path: String(args["path"] ?? "D:\\Notes"),
          label: String(args["label"] ?? "示例目录"),
          permission: args["permission"] === "read_write" ? ("read_write" as const) : ("read" as const),
          addedAt: iso(),
        };
        mockMultimodalSettings = {
          ...mockMultimodalSettings,
          authorizedRoots: [...mockMultimodalSettings.authorizedRoots, root],
          updatedAt: iso(),
        };
        return root;
      }
      case "body.root.remove": {
        const rootId = String(args["rootId"] ?? "");
        const before = mockMultimodalSettings.authorizedRoots.length;
        mockMultimodalSettings = {
          ...mockMultimodalSettings,
          authorizedRoots: mockMultimodalSettings.authorizedRoots.filter((r) => r.id !== rootId),
          updatedAt: iso(),
        };
        return { removed: mockMultimodalSettings.authorizedRoots.length < before };
      }
      case "body.action.execute": {
        const action = (args["action"] ?? {}) as Record<string, unknown>;
        const rcp = {
          schemaVersion: 1 as const,
          id: `rcp-${Date.now().toString(36)}`,
          actionKind: String(action["kind"] ?? "speech.speak"),
          targetSummary: String(action["text"] ?? action["relativePath"] ?? "sample"),
          status: mockMultimodalSettings.bodyEnabled ? ("completed" as const) : ("blocked" as const),
          requiresConfirm: false,
          confirmed: args["confirm"] === true,
          durationMs: 12,
          summary: mockMultimodalSettings.bodyEnabled
            ? "已完成受控空间示例操作。"
            : "受控电脑空间总开关未开启，操作已拦截。",
          at: iso(),
        };
        mockBodyReceipts = [...mockBodyReceipts, rcp];
        return rcp;
      }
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
          name: "Kotana",
          summary: "本地运行、模型解耦的独立数字个体",
          description: "本地优先、持续存在、可自主生活与长期成长的独立数字个体。",
          updatedAt: new Date().toISOString(),
        };
        return persona;
      case "desktop.get":
        return {
          settings: mockDesktopSettings,
          bindings: mockDesktopBindings,
          recentObservations: mockDesktopObservations.slice(-30),
          recentAudits: mockDesktopAudits.slice(-40),
          counters: { ...mockDesktopCounters },
          paused: false,
          pollingActive: false,
        };
      case "desktop.windows.list": {
        const procFilter =
          typeof args["processName"] === "string"
            ? args["processName"].trim().toLowerCase()
            : "";
        const titleFilter =
          typeof args["titleContains"] === "string"
            ? args["titleContains"].toLowerCase()
            : "";
        const includeMinimized = args["includeMinimized"] !== false;
        const filtered = mockDesktopWindows.filter((w) => {
          if (!includeMinimized && w.isMinimized) return false;
          if (
            procFilter &&
            !w.processName.toLowerCase().includes(procFilter.replace(/\.exe$/u, ""))
          ) {
            return false;
          }
          if (titleFilter && !w.title.toLowerCase().includes(titleFilter)) {
            return false;
          }
          return true;
        });
        return {
          schemaVersion: 1,
          windows: filtered,
          total: filtered.length,
          skippedInaccessible: 0,
        };
      }
      case "desktop.observations.list": {
        const bid =
          typeof args["bindingId"] === "string" ? args["bindingId"].trim() : "";
        const limit = Number(args["limit"] ?? 50);
        const items = bid
          ? mockDesktopObservations.filter((item) => item["bindingId"] === bid)
          : mockDesktopObservations;
        return items.slice(-Math.max(1, limit));
      }
      case "desktop.audit.list":
        return mockDesktopAudits.slice(-Math.max(1, Number(args["limit"] ?? 50)));
      case "desktop.settings.update": {
        if (
          typeof args["visionMaxTokens"] === "number" &&
          (!Number.isInteger(args["visionMaxTokens"]) ||
            args["visionMaxTokens"] < 2048 ||
            args["visionMaxTokens"] > 8192)
        ) {
          throw new Error("visionMaxTokens 必须是 2048..8192 之间的整数");
        }
        mockDesktopSettings = {
          ...mockDesktopSettings,
          ...(typeof args["visionOutboundEnabled"] === "boolean"
            ? { visionOutboundEnabled: args["visionOutboundEnabled"] }
            : {}),
          ...(typeof args["ocrPreScreenEnabled"] === "boolean"
            ? { ocrPreScreenEnabled: args["ocrPreScreenEnabled"] }
            : {}),
          ...(typeof args["ocrLanguage"] === "string" && args["ocrLanguage"].trim()
            ? { ocrLanguage: args["ocrLanguage"].trim() }
            : {}),
          ...(typeof args["ocrScaleFactor"] === "number"
            ? { ocrScaleFactor: args["ocrScaleFactor"] }
            : {}),
          ...(typeof args["visionMaxTokens"] === "number"
            ? { visionMaxTokens: args["visionMaxTokens"] }
            : {}),
          ...(typeof args["pollingEnabled"] === "boolean"
            ? { pollingEnabled: args["pollingEnabled"] }
            : {}),
          ...(typeof args["pollIntervalMs"] === "number"
            ? { pollIntervalMs: args["pollIntervalMs"] }
            : {}),
          ...(typeof args["injectToPrompt"] === "boolean"
            ? { injectToPrompt: args["injectToPrompt"] }
            : {}),
          ...(typeof args["notifyOnChange"] === "boolean"
            ? { notifyOnChange: args["notifyOnChange"] }
            : {}),
          ...(typeof args["notifyCooldownMs"] === "number"
            ? { notifyCooldownMs: args["notifyCooldownMs"] }
            : {}),
          updatedAt: iso(),
        };
        mockDesktopAudits = [
          ...mockDesktopAudits,
          {
            schemaVersion: 1,
            id: `daud-${Date.now().toString(36)}`,
            kind: "settings.updated",
            summary: `更新桌面感知设置（visionOutbound=${mockDesktopSettings.visionOutboundEnabled}, maxTokens=${mockDesktopSettings.visionMaxTokens}）`,
            createdAt: iso(),
          },
        ];
        return mockDesktopSettings;
      }
      case "desktop.binding.add": {
        if (args["confirm"] !== true) {
          throw new Error("新增桌面窗口绑定需要显式确认（confirm=true）");
        }
        const label = String(args["label"] ?? "").trim();
        if (!label) throw new Error("绑定标签 label 不能为空");
        const targetRaw = (args["target"] ?? {}) as Record<string, unknown>;
        const hwnd = String(targetRaw["hwnd"] ?? "").trim();
        const pid = Number(targetRaw["pid"] ?? 0);
        const processStartTime = String(targetRaw["processStartTime"] ?? "").trim();
        if (!hwnd || !Number.isInteger(pid) || pid <= 0 || !processStartTime) {
          throw new Error("target 必须包含完整的 hwnd、pid 与 processStartTime");
        }
        const duplicate = mockDesktopBindings.find((b) => {
          const t = b["target"] as Record<string, unknown>;
          return (
            String(t["hwnd"]).toLowerCase() === hwnd.toLowerCase() &&
            Number(t["pid"]) === pid &&
            String(t["processStartTime"]) === processStartTime
          );
        });
        if (duplicate) {
          throw new Error(`该窗口三元组已绑定（bindingId=${String(duplicate["id"])}）`);
        }
        const matched = mockDesktopWindows.find(
          (w) =>
            w.hwnd.toLowerCase() === hwnd.toLowerCase() &&
            w.pid === pid &&
            w.processStartTime === processStartTime,
        );
        const created = {
          id: `bind-${(mockDesktopBindings.length + 1).toString().padStart(2, "0")}`,
          label,
          target: { hwnd: matched?.hwnd ?? hwnd, pid, processStartTime },
          ...(args["crop"] ? { crop: args["crop"] } : {}),
          coordinateSpace: args["coordinateSpace"] === "client" ? "client" : "window",
          readingMode:
            args["readingMode"] === "general_screen"
              ? "general_screen"
              : "chat_transcript",
          privacy: args["privacy"] === "local_only" ? "local_only" : "private",
          visionEnabled: args["visionEnabled"] !== false,
          requireOcrTextChange: args["requireOcrTextChange"] === true,
          enabled: args["enabled"] !== false,
          health: matched?.isMinimized ? "minimized" : "active",
          windowTitleSnapshot: matched?.title ?? label,
          processNameSnapshot: matched?.processName ?? "Unknown.exe",
          createdAt: iso(),
          updatedAt: iso(),
        };
        mockDesktopBindings = [...mockDesktopBindings, created];
        mockDesktopAudits = [
          ...mockDesktopAudits,
          {
            schemaVersion: 1,
            id: `daud-${Date.now().toString(36)}`,
            kind: "binding.added",
            summary: `新增桌面绑定：${label}（${String(created["processNameSnapshot"])} ${String(created["target"] && (created["target"] as Record<string, unknown>)["hwnd"])}）`,
            bindingId: created.id,
            createdAt: iso(),
          },
        ];
        return created;
      }
      case "desktop.binding.update": {
        const bindingId = String(args["bindingId"] ?? "");
        const idx = mockDesktopBindings.findIndex((b) => b["id"] === bindingId);
        if (idx === -1) throw new Error(`未找到桌面绑定：${bindingId}`);
        const current = mockDesktopBindings[idx] as Record<string, unknown>;
        const next: Record<string, unknown> = {
          ...current,
          ...(typeof args["label"] === "string" && args["label"].trim()
            ? { label: args["label"].trim() }
            : {}),
          ...(args["privacy"] === "private" || args["privacy"] === "local_only"
            ? { privacy: args["privacy"] }
            : {}),
          ...(typeof args["enabled"] === "boolean"
            ? { enabled: args["enabled"] }
            : {}),
          ...(typeof args["visionEnabled"] === "boolean"
            ? { visionEnabled: args["visionEnabled"] }
            : {}),
          ...(typeof args["requireOcrTextChange"] === "boolean"
            ? { requireOcrTextChange: args["requireOcrTextChange"] }
            : {}),
          updatedAt: iso(),
        };
        mockDesktopBindings = mockDesktopBindings.map((b, i) =>
          i === idx ? next : b,
        );
        return next;
      }
      case "desktop.binding.remove": {
        const bindingId = String(args["bindingId"] ?? "");
        const before = mockDesktopBindings.length;
        mockDesktopBindings = mockDesktopBindings.filter(
          (b) => b["id"] !== bindingId,
        );
        if (mockDesktopBindings.length < before) {
          mockDesktopAudits = [
            ...mockDesktopAudits,
            {
              schemaVersion: 1,
              id: `daud-${Date.now().toString(36)}`,
              kind: "binding.removed",
              summary: `移除桌面绑定：${bindingId}`,
              bindingId,
              createdAt: iso(),
            },
          ];
          return { removed: true };
        }
        return { removed: false };
      }
      case "desktop.observe": {
        const bindingId = String(args["bindingId"] ?? "");
        const binding = mockDesktopBindings.find((b) => b["id"] === bindingId);
        if (!binding) throw new Error(`未找到桌面绑定：${bindingId}`);
        mockDesktopCounters.captures += 1;
        const isMin = binding["health"] === "minimized";
        const isLocalOnly = binding["privacy"] === "local_only";
        let rec: Record<string, unknown>;
        if (isMin) {
          rec = {
            schemaVersion: 1,
            id: `dobs-${Date.now().toString(36)}`,
            bindingId,
            bindingLabel: String(binding["label"]),
            status: "window_minimized",
            changed: false,
            usedCloudApi: false,
            diagnostic: "目标窗口已最小化，不会自动还原。",
            capturedAt: iso(),
            durationMs: 12,
          };
        } else if (isLocalOnly) {
          mockDesktopCounters.blockedByPrivacy += 1;
          rec = {
            schemaVersion: 1,
            id: `dobs-${Date.now().toString(36)}`,
            bindingId,
            bindingLabel: String(binding["label"]),
            status: "local_only_skipped",
            changed: true,
            diffReason: "initial_frame",
            ocrText: "你 好 测 试",
            ocrNormalizedText: "你 好 测 试",
            ocrTextSha256: "mock-ocr-sha",
            usedCloudApi: false,
            diagnostic: "该绑定设为仅本地保留（local_only），已跳过云端视觉精读。",
            capturedAt: iso(),
            durationMs: 84,
          };
        } else if (!mockDesktopSettings.visionOutboundEnabled || binding["visionEnabled"] === false) {
          mockDesktopCounters.blockedByPrivacy += 1;
          rec = {
            schemaVersion: 1,
            id: `dobs-${Date.now().toString(36)}`,
            bindingId,
            bindingLabel: String(binding["label"]),
            status: "vision_disabled",
            changed: true,
            diffReason: "initial_frame",
            ocrText: "你 好 测 试",
            ocrNormalizedText: "你 好 测 试",
            ocrTextSha256: "mock-ocr-sha",
            usedCloudApi: false,
            diagnostic: "宿主级 visionOutboundEnabled 已关闭，仅完成本地变化检测与 OCR 粗筛。",
            capturedAt: iso(),
            durationMs: 82,
          };
        } else {
          mockDesktopCounters.visionCalls += 1;
          rec = {
            schemaVersion: 1,
            id: `dobs-${Date.now().toString(36)}`,
            bindingId,
            bindingLabel: String(binding["label"]),
            status: "observed",
            changed: true,
            diffReason: args["forceVision"] ? "initial_frame" : "both_exceeded",
            changedPixelRatio: 0.0124,
            dHashDistance: 6,
            ocrText: "晚 上 吃 什 么",
            ocrNormalizedText: "晚 上 吃 什 么",
            ocrTextSha256: "mock-ocr-sha-2",
            usedCloudApi: true,
            visionAnalysis: {
              mode: String(binding["readingMode"]),
              parsed: true,
              activePeer: "示例联系人",
              summary: "示例联系人询问晚餐计划",
              confidence: "high",
              messages: [
                {
                  sender: "示例联系人",
                  side: "left",
                  text: "晚上吃什么？",
                  timeHint: "17:20",
                },
                {
                  sender: "自己",
                  side: "right",
                  text: "我先看看冰箱～",
                  timeHint: "17:21",
                },
              ],
              rawText: "{}",
            },
            capturedAt: iso(),
            durationMs: 312,
          };
        }
        mockDesktopObservations = [...mockDesktopObservations, rec];
        return rec;
      }
      case "desktop.uia.inspect": {
        const bindingId = String(args["bindingId"] ?? "");
        const binding = mockDesktopBindings.find((b) => b["id"] === bindingId);
        if (!binding) throw new Error(`未找到桌面绑定：${bindingId}`);
        return {
          schemaVersion: 1,
          target: binding["target"],
          root: {
            controlType: "Window",
            name: String(binding["windowTitleSnapshot"]),
            automationId: "",
            className: "Chrome_WidgetWin_1",
            bounds: { x: 120, y: 80, width: 840, height: 560 },
            isEnabled: true,
            isOffscreen: false,
            children: [
              {
                controlType: "Pane",
                name: "Chrome Legacy Window",
                automationId: "",
                className: "Chrome_RenderWidgetHostHWND",
                bounds: { x: 120, y: 80, width: 840, height: 560 },
                isEnabled: true,
                isOffscreen: false,
                children: [],
              },
            ],
          },
          nodeCount: 2,
          truncated: false,
          maxDepthReached: false,
          durationMs: 14,
        };
      }
      case "gui.get":
        return {
          settings: mockGuiSettings,
          grants: mockGuiGrants,
          recentReceipts: mockGuiReceipts.slice(-30),
          recentAudits: mockGuiAudits.slice(-40),
          counters: { ...mockGuiCounters },
          paused: executionControl.paused,
        };
      case "gui.settings.update": {
        const checkInt = (
          key: string,
          min: number,
          max: number,
        ): number | undefined => {
          const val = args[key];
          if (val === undefined) return undefined;
          if (
            typeof val !== "number" ||
            !Number.isInteger(val) ||
            val < min ||
            val > max
          ) {
            throw new Error(`${key} 必须是 ${min}..${max} 之间的整数`);
          }
          return val;
        };
        const maxActionsPerMinute = checkInt("maxActionsPerMinute", 1, 60);
        const maxConsecutiveFailures = checkInt(
          "maxConsecutiveFailures",
          1,
          10,
        );
        const maxTextLength = checkInt("maxTextLength", 1, 2000);
        const approvalTimeoutMs = checkInt(
          "approvalTimeoutMs",
          5_000,
          300_000,
        );
        mockGuiSettings = {
          ...mockGuiSettings,
          ...(typeof args["enabled"] === "boolean"
            ? { enabled: args["enabled"] }
            : {}),
          ...(typeof args["allowChatProposals"] === "boolean"
            ? { allowChatProposals: args["allowChatProposals"] }
            : {}),
          ...(maxActionsPerMinute === undefined ? {} : { maxActionsPerMinute }),
          ...(maxConsecutiveFailures === undefined
            ? {}
            : { maxConsecutiveFailures }),
          ...(maxTextLength === undefined ? {} : { maxTextLength }),
          ...(typeof args["captureFrameFingerprints"] === "boolean"
            ? { captureFrameFingerprints: args["captureFrameFingerprints"] }
            : {}),
          ...(approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs }),
          updatedAt: iso(),
        };
        appendGuiAudit(
          "settings.updated",
          `更新受控操作设置（enabled=${mockGuiSettings.enabled}, allowChatProposals=${mockGuiSettings.allowChatProposals}, maxPerMin=${mockGuiSettings.maxActionsPerMinute}）`,
        );
        return mockGuiSettings;
      }
      case "gui.grant.add": {
        if (executionControl.paused) {
          throw new Error("已急停：已停止所有受控桌面操作，请先恢复执行。");
        }
        if (args["confirm"] !== true) {
          throw new Error("新增窗口操作许可需要显式确认（confirm=true）");
        }
        const label = String(args["label"] ?? "").trim();
        if (!label) throw new Error("操作许可标签 label 不能为空");
        const targetRaw = (args["target"] ?? {}) as Record<string, unknown>;
        const hwnd = String(targetRaw["hwnd"] ?? "").trim();
        const pid = Number(targetRaw["pid"] ?? 0);
        const processStartTime = String(
          targetRaw["processStartTime"] ?? "",
        ).trim();
        if (!hwnd || !Number.isInteger(pid) || pid <= 0 || !processStartTime) {
          throw new Error("target 必须包含完整的 hwnd、pid 与 processStartTime");
        }
        const actionsRaw = Array.isArray(args["allowedActions"])
          ? (args["allowedActions"] as string[])
          : [];
        if (
          actionsRaw.length === 0 ||
          actionsRaw.some((item) => !VALID_GUI_ACTIONS.has(item))
        ) {
          throw new Error("allowedActions 必须是非空的有效动作数组");
        }
        const regionsRaw = Array.isArray(args["allowedRegions"])
          ? (args["allowedRegions"] as GuiRegionRectView[])
          : [];
        if (regionsRaw.length === 0) {
          throw new Error("allowedRegions 必须是非空允许区域数组");
        }
        const duplicate = mockGuiGrants.find(
          (g) =>
            g.target.hwnd.toLowerCase() === hwnd.toLowerCase() &&
            g.target.pid === pid &&
            g.target.processStartTime === processStartTime,
        );
        if (duplicate) {
          throw new Error(`该窗口三元组已存在操作许可（grantId=${duplicate.id}）`);
        }
        const matched = mockDesktopWindows.find(
          (w) =>
            w.hwnd.toLowerCase() === hwnd.toLowerCase() &&
            w.pid === pid &&
            w.processStartTime === processStartTime,
        );
        const nowIso = iso();
        const grant: GuiWriteGrantView = {
          id: `gui-${(mockGuiGrants.length + 1).toString().padStart(2, "0")}`,
          label,
          target: { hwnd: matched?.hwnd ?? hwnd, pid, processStartTime },
          allowedActions: [...new Set(actionsRaw)] as GuiActionKindView[],
          allowedRegions: regionsRaw,
          coordinateSpace:
            args["coordinateSpace"] === "window" ? "window" : "client",
          allowActivate: args["allowActivate"] === true,
          ...(typeof args["observerBindingId"] === "string" &&
          args["observerBindingId"].trim()
            ? { observerBindingId: args["observerBindingId"].trim() }
            : {}),
          enabled: args["enabled"] !== false,
          health: matched?.isMinimized ? "minimized" : "active",
          consecutiveFailures: 0,
          windowTitleSnapshot: matched?.title ?? label,
          processNameSnapshot: matched?.processName ?? "Unknown.exe",
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        mockGuiGrants = [...mockGuiGrants, grant];
        appendGuiAudit(
          "grant.added",
          `新增窗口操作许可：${grant.label}（${grant.processNameSnapshot} ${grant.target.hwnd}）`,
          grant.id,
        );
        return grant;
      }
      case "gui.grant.update": {
        const grantId = String(args["grantId"] ?? "");
        const idx = mockGuiGrants.findIndex((g) => g.id === grantId);
        if (idx === -1) throw new Error(`未找到操作许可：${grantId}`);
        const current = mockGuiGrants[idx]!;
        if (args["enabled"] === true && current.health === "binding_mismatch") {
          throw new Error("身份失配的操作许可禁止原地启用，请移除后重新扫描创建。");
        }
        const enablingActivate =
          args["allowActivate"] === true && !current.allowActivate;
        if (enablingActivate && args["confirm"] !== true) {
          throw new Error("开启 allowActivate 必须显式确认（confirm=true）");
        }
        const resettingCircuit =
          args["enabled"] === true && current.health === "circuit_open";
        if (resettingCircuit && args["confirm"] !== true) {
          throw new Error("解除熔断并重新启用必须显式确认（confirm=true）");
        }
        const baseNext: GuiWriteGrantView = {
          ...current,
          ...(typeof args["label"] === "string" && args["label"].trim()
            ? { label: args["label"].trim() }
            : {}),
          ...(Array.isArray(args["allowedActions"]) &&
          args["allowedActions"].length > 0
            ? {
                allowedActions: [
                  ...new Set(args["allowedActions"] as string[]),
                ] as GuiActionKindView[],
              }
            : {}),
          ...(Array.isArray(args["allowedRegions"]) &&
          args["allowedRegions"].length > 0
            ? { allowedRegions: args["allowedRegions"] as GuiRegionRectView[] }
            : {}),
          ...(args["coordinateSpace"] === "client" ||
          args["coordinateSpace"] === "window"
            ? { coordinateSpace: args["coordinateSpace"] }
            : {}),
          ...(typeof args["allowActivate"] === "boolean"
            ? { allowActivate: args["allowActivate"] }
            : {}),
          ...(typeof args["enabled"] === "boolean"
            ? { enabled: args["enabled"] }
            : {}),
          ...(resettingCircuit
            ? { health: "active" as const, consecutiveFailures: 0 }
            : {}),
          updatedAt: iso(),
        };
        let next: GuiWriteGrantView = baseNext;
        if (args["observerBindingId"] === null) {
          const { observerBindingId: _drop, ...withoutObs } = next;
          next = withoutObs;
        } else if (typeof args["observerBindingId"] === "string") {
          const trimmedObs = args["observerBindingId"].trim();
          if (trimmedObs) {
            next = { ...next, observerBindingId: trimmedObs };
          } else {
            const { observerBindingId: _drop, ...withoutObs } = next;
            next = withoutObs;
          }
        }
        mockGuiGrants = mockGuiGrants.map((g, i) => (i === idx ? next : g));
        appendGuiAudit("grant.updated", `更新操作许可：${next.label}`, next.id);
        return next;
      }
      case "gui.grant.remove": {
        const grantId = String(args["grantId"] ?? "");
        const before = mockGuiGrants.length;
        mockGuiGrants = mockGuiGrants.filter((g) => g.id !== grantId);
        if (mockGuiGrants.length < before) {
          appendGuiAudit("grant.removed", `移除操作许可：${grantId}`, grantId);
          return { removed: true };
        }
        return { removed: false };
      }
      case "gui.preflight": {
        if (executionControl.paused) {
          throw new Error("已急停：已停止所有受控桌面操作，请先恢复执行。");
        }
        const grantId = String(args["grantId"] ?? "");
        const grant = mockGuiGrants.find((g) => g.id === grantId);
        if (!grant) throw new Error(`未找到操作许可：${grantId}`);
        mockGuiCounters.preflights += 1;
        const matched = mockDesktopWindows.find(
          (w) => w.hwnd.toLowerCase() === grant.target.hwnd.toLowerCase(),
        );
        const bounds = matched?.bounds ?? { x: 120, y: 80, width: 840, height: 560 };
        const clientBounds = matched?.clientBounds ?? bounds;
        const point = args["point"] as
          | { unit: "normalized" | "pixels"; x: number; y: number }
          | undefined;
        let inAllowedRegion: boolean | undefined;
        let resolvedPoint:
          | { localX: number; localY: number; screenX: number; screenY: number }
          | undefined;
        if (point) {
          const cw = clientBounds.width;
          const ch = clientBounds.height;
          const cx = clientBounds.x;
          const cy = clientBounds.y;
          const localX =
            point.unit === "normalized" ? Math.round(point.x * cw) : point.x;
          const localY =
            point.unit === "normalized" ? Math.round(point.y * ch) : point.y;
          resolvedPoint = {
            localX,
            localY,
            screenX: cx + localX,
            screenY: cy + localY,
          };
          inAllowedRegion = grant.allowedRegions.some((r) => {
            const rx = r.unit === "normalized" ? r.x * cw : r.x;
            const ry = r.unit === "normalized" ? r.y * ch : r.y;
            const rw = r.unit === "normalized" ? r.width * cw : r.width;
            const rh = r.unit === "normalized" ? r.height * ch : r.height;
            return (
              localX >= rx &&
              localY >= ry &&
              localX <= rx + rw &&
              localY <= ry + rh
            );
          });
        }
        const blockers: string[] = [];
        if (grant.health === "minimized") blockers.push("WINDOW_MINIMIZED");
        if (inAllowedRegion === false) blockers.push("OUT_OF_ALLOWED_REGION");
        appendGuiAudit(
          "preflight.checked",
          `预检操作许可「${grant.label}」：operable=${blockers.length === 0}`,
          grant.id,
        );
        return {
          schemaVersion: 1,
          checkedAt: iso(),
          target: grant.target,
          window: {
            hwnd: grant.target.hwnd,
            pid: grant.target.pid,
            processStartTime: grant.target.processStartTime,
            processName: grant.processNameSnapshot,
            title: grant.windowTitleSnapshot,
            className: matched?.className ?? "Chrome_WidgetWin_1",
            state: grant.health === "minimized" ? "minimized" : "normal",
            bounds,
            clientBounds,
            dpi: matched?.dpi ?? 96,
            scaleFactor: matched?.scaleFactor ?? 1,
            isForeground: true,
            isMinimized: grant.health === "minimized",
            isVisible: true,
            isCloaked: false,
          },
          operable: blockers.length === 0,
          blockers,
          isForeground: true,
          ...(resolvedPoint === undefined ? {} : { resolvedPoint }),
          ...(inAllowedRegion === undefined ? {} : { inAllowedRegion }),
          ...(resolvedPoint === undefined ? {} : { occluded: false }),
        };
      }
      case "gui.action.execute": {
        const grantId = String(args["grantId"] ?? "");
        const grant = mockGuiGrants.find((g) => g.id === grantId);
        if (!grant) throw new Error(`未找到操作许可：${grantId}`);
        const action = (args["action"] ?? {}) as GuiActionView;
        const focusPolicy = grant.allowActivate
          ? ("allow_activate" as const)
          : ("require_foreground" as const);
        const makeReceipt = (
          status: GuiActionReceiptStatusView,
          tier: GuiActionReceiptView["tier"],
          summary: string,
          extra?: Partial<GuiActionReceiptView>,
        ): GuiActionReceiptView => {
          const rec: GuiActionReceiptView = {
            schemaVersion: 1,
            id: `guir-${Date.now().toString(36)}-${mockGuiReceipts.length + 1}`,
            grantId: grant.id,
            grantLabel: grant.label,
            target: grant.target,
            actionKind: action.kind,
            tier,
            status,
            summary,
            focusPolicy,
            durationMs: 18,
            executedAt: iso(),
            ...extra,
          };
          mockGuiReceipts = [...mockGuiReceipts, rec];
          if (status === "completed") mockGuiCounters.completed += 1;
          else if (status === "approval_rejected" || status === "approval_expired")
            mockGuiCounters.approvalDenied += 1;
          else if (status === "failed") mockGuiCounters.failed += 1;
          else mockGuiCounters.blocked += 1;
          appendGuiAudit(
            status === "completed"
              ? "action.completed"
              : status === "approval_rejected" || status === "approval_expired"
                ? "action.approval_denied"
                : status === "failed"
                  ? "action.failed"
                  : "action.blocked",
            summary,
            grant.id,
            rec.id,
          );
          return rec;
        };

        const tier: GuiActionReceiptView["tier"] =
          action.kind === "click" || action.kind === "scroll"
            ? "T1"
            : action.kind === "submit_key" || action.kind === "submit_click"
              ? "T3"
              : "T2";

        if (action.kind === "type_text") {
          if (typeof action.text !== "string" || action.text.length === 0) {
            throw new Error("type_text 的 text 不能为空");
          }
          // eslint-disable-next-line no-control-regex
          if (/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/u.test(action.text)) {
            throw new Error(
              "type_text 硬拒绝换行与控制字符（含 C0/C1/U+0085/U+2028/U+2029）",
            );
          }
          const charCount = Array.from(action.text).length;
          if (charCount > mockGuiSettings.maxTextLength) {
            throw new Error(
              `type_text 文本长度 ${charCount} 超过上限 ${mockGuiSettings.maxTextLength}`,
            );
          }
        }
        if (
          action.kind === "hotkey" &&
          ALLOWED_GUI_SUBMIT_KEYS.has(action.key.trim().toLowerCase())
        ) {
          throw new Error(
            `提交键「${action.key.trim().toLowerCase()}」禁止通过 T2 hotkey 调用，必须使用 T3 submit_key 并经强制审批`,
          );
        }
        if (executionControl.paused) {
          return makeReceipt("blocked_paused", tier, `急停拦截：${action.kind}`, {
            errorCode: "PAUSED",
          });
        }
        if (!mockGuiSettings.enabled) {
          return makeReceipt(
            "blocked_disabled",
            tier,
            `总开关未开启，已拦截：${action.kind}`,
            { errorCode: "GUI_DISABLED" },
          );
        }
        if (!grant.enabled || grant.health === "binding_mismatch" || grant.health === "circuit_open") {
          return makeReceipt(
            "blocked_grant_disabled",
            tier,
            `许可「${grant.label}」未启用或已禁用`,
            { errorCode: "GRANT_DISABLED" },
          );
        }
        if (
          action.kind === "type_text" &&
          mockGuiCredentialRe.test(action.text)
        ) {
          return makeReceipt(
            "blocked_credential",
            "T4",
            "待输入文本疑似包含明文凭据，已拦截。",
            { errorCode: "CREDENTIAL_BLOCKED" },
          );
        }
        if (
          action.kind === "hotkey" &&
          !ALLOWED_GUI_HOTKEYS.has(action.key.trim().toLowerCase())
        ) {
          return makeReceipt(
            "blocked_t4",
            "T4",
            `高危或非白名单按键已永久阻断：${action.key}`,
            { errorCode: "T4_BLOCKED" },
          );
        }
        if (
          action.kind === "submit_key" &&
          !ALLOWED_GUI_SUBMIT_KEYS.has(action.key.trim().toLowerCase())
        ) {
          return makeReceipt(
            "blocked_t4",
            "T4",
            `非法提交键已阻断：${action.key}`,
            { errorCode: "T4_BLOCKED" },
          );
        }
        if (!grant.allowedActions.includes(action.kind)) {
          return makeReceipt(
            "blocked_action_not_allowed",
            tier,
            `动作 ${action.kind} 不在许可允许列表内`,
            { errorCode: "ACTION_NOT_ALLOWED" },
          );
        }
        if (tier === "T1") {
          if (args["confirm"] !== true) {
            return makeReceipt(
              "blocked_confirm_required",
              "T1",
              `T1 动作缺少 confirm=true：${action.kind}`,
              { errorCode: "CONFIRM_REQUIRED" },
            );
          }
          if (action.kind === "click" || action.kind === "scroll") {
            const matchedWin = mockDesktopWindows.find(
              (w) => w.hwnd.toLowerCase() === grant.target.hwnd.toLowerCase(),
            );
            const cw = matchedWin?.clientBounds.width ?? 840;
            const ch = matchedWin?.clientBounds.height ?? 560;
            const px =
              action.point.unit === "normalized"
                ? action.point.x * cw
                : action.point.x;
            const py =
              action.point.unit === "normalized"
                ? action.point.y * ch
                : action.point.y;
            const inRegion = grant.allowedRegions.some((r) => {
              const rx = r.unit === "normalized" ? r.x * cw : r.x;
              const ry = r.unit === "normalized" ? r.y * ch : r.y;
              const rw = r.unit === "normalized" ? r.width * cw : r.width;
              const rh = r.unit === "normalized" ? r.height * ch : r.height;
              return px >= rx && py >= ry && px <= rx + rw && py <= ry + rh;
            });
            if (!inRegion) {
              return makeReceipt(
                "failed",
                "T1",
                `目标点 (${Math.round(px)}, ${Math.round(py)}) 不在允许区域内`,
                { errorCode: "OUT_OF_ALLOWED_REGION" },
              );
            }
          }
          return makeReceipt(
            "completed",
            "T1",
            `已完成 T1 ${action.kind}（离线模拟）`,
            { frameChanged: true },
          );
        }

        // T2 / T3：进入审批队列并等待 approval.respond 收敛
        const approvalId = `appr-gui-${Date.now().toString(36)}-${mockGuiReceipts.length + 1}`;
        const detailText =
          action.kind === "type_text"
            ? `输入 ${Array.from(action.text).length} 字`
            : action.kind === "hotkey" || action.kind === "submit_key"
              ? `按键 ${action.key}`
              : `提交点击 (${action.point.x},${action.point.y})`;
        const req: ApprovalRequest = {
          schemaVersion: 1,
          id: approvalId,
          origin: "web",
          title: `${tier} 桌面操作：${action.kind}`,
          detail: `目标许可：${grant.label}（${grant.target.hwnd}）\n${detailText}`,
          toolName: `gui.${action.kind}`,
          argsPreview: detailText,
          preview: {
            kind: "desktop",
            action: `gui.${action.kind}`,
            target: grant.processNameSnapshot,
            window: `${grant.label} (${grant.target.hwnd})`,
            content: detailText,
            summary: `${tier} ${action.kind} @ ${grant.label}`,
            detail: detailText,
          },
          risk: "write",
          status: "pending",
          createdAt: iso(),
          expiresAt: iso(mockGuiSettings.approvalTimeoutMs),
        };
        approvals = [req, ...approvals];
        return new Promise<GuiActionReceiptView>((resolve) => {
          pendingGuiApprovals.set(approvalId, (outcome) => {
            if (outcome === "approved") {
              resolve(
                makeReceipt(
                  "completed",
                  tier,
                  `审批通过并完成 ${tier} ${action.kind}（离线模拟）`,
                  {
                    approvalId,
                    approvalStatus: "approved",
                    frameChanged: true,
                  },
                ),
              );
            } else if (outcome === "paused") {
              resolve(
                makeReceipt(
                  "blocked_paused",
                  tier,
                  `等待审批期间触发急停，已中止：${action.kind}`,
                  {
                    approvalId,
                    approvalStatus: "expired",
                    errorCode: "PAUSED",
                  },
                ),
              );
            } else {
              resolve(
                makeReceipt(
                  "approval_rejected",
                  tier,
                  `审批已拒绝：${action.kind}`,
                  {
                    approvalId,
                    approvalStatus: "rejected",
                    errorCode: "APPROVAL_REJECTED",
                  },
                ),
              );
            }
          });
        });
      }
      case "gui.receipts.list": {
        const gid =
          typeof args["grantId"] === "string" ? args["grantId"].trim() : "";
        const st =
          typeof args["status"] === "string" ? args["status"].trim() : "";
        const limit = Math.max(1, Number(args["limit"] ?? 50));
        return mockGuiReceipts
          .filter((r) => (!gid || r.grantId === gid) && (!st || r.status === st))
          .slice(-limit);
      }
      case "gui.audit.list": {
        const limit = Math.max(1, Number(args["limit"] ?? 50));
        return mockGuiAudits.slice(-limit);
      }
      case "qqwin.get":
        return {
          settings: mockQqWinSettings,
          binding: mockQqWinBinding,
          state: mockQqWinState,
          pendingReply: null,
          recentExchanges: mockQqWinExchanges.slice(-30),
          recentAudits: mockQqWinAudits.slice(-40),
          counters: { ...mockQqWinCounters },
          paused: executionControl.paused,
          pollingActive:
            !executionControl.paused &&
            mockQqWinSettings.enabled &&
            mockQqWinSettings.pollingEnabled &&
            mockQqWinBinding !== null &&
            mockQqWinBinding.enabled &&
            mockQqWinBinding.health !== "binding_mismatch" &&
            mockQqWinBinding.health !== "circuit_open",
        };
      case "qqwin.windows.list": {
        const filtered = mockDesktopWindows.filter((w) =>
          w.processName.toLowerCase().includes("qq"),
        );
        return {
          schemaVersion: 1,
          windows: filtered,
          total: filtered.length,
          skippedInaccessible: 0,
        };
      }
      case "qqwin.settings.update": {
        const nextMode = args["focusMode"] as QqWindowFocusModeView | undefined;
        if (
          nextMode === "temporary_activate_restore" &&
          mockQqWinSettings.focusMode !== "temporary_activate_restore" &&
          args["confirm"] !== true
        ) {
          throw new Error(
            "开启「临时置前发送后切回原窗口」需要显式确认（confirm=true）",
          );
        }
        mockQqWinSettings = {
          ...mockQqWinSettings,
          ...(typeof args["enabled"] === "boolean"
            ? { enabled: args["enabled"] }
            : {}),
          ...(typeof args["pollingEnabled"] === "boolean"
            ? { pollingEnabled: args["pollingEnabled"] }
            : {}),
          ...(typeof args["pollIntervalMs"] === "number"
            ? { pollIntervalMs: args["pollIntervalMs"] }
            : {}),
          ...(nextMode === "queue_wait" ||
          nextMode === "temporary_activate_restore"
            ? { focusMode: nextMode }
            : {}),
          ...(typeof args["ocrPreScreenEnabled"] === "boolean"
            ? { ocrPreScreenEnabled: args["ocrPreScreenEnabled"] }
            : {}),
          ...(typeof args["maxRepliesPerMinute"] === "number"
            ? { maxRepliesPerMinute: args["maxRepliesPerMinute"] }
            : {}),
          ...(typeof args["maxReplyChars"] === "number"
            ? { maxReplyChars: args["maxReplyChars"] }
            : {}),
          ...(typeof args["maxSegments"] === "number"
            ? { maxSegments: args["maxSegments"] }
            : {}),
          updatedAt: iso(0),
        };
        mockQqWinAudits = [
          ...mockQqWinAudits,
          {
            schemaVersion: 1,
            id: `qqa-${mockQqWinAudits.length + 1}`,
            kind: "settings.updated",
            summary: `更新设置（enabled=${mockQqWinSettings.enabled}, polling=${mockQqWinSettings.pollingEnabled}, focusMode=${mockQqWinSettings.focusMode}）`,
            createdAt: iso(0),
          },
        ];
        return mockQqWinSettings;
      }
      case "qqwin.binding.set": {
        if (args["confirm"] !== true) {
          throw new Error("绑定 QQ 测试小号窗口必须携带 confirm=true 确认");
        }
        const targetRaw = (args["target"] ?? {}) as Record<string, unknown>;
        const hwnd = String(targetRaw["hwnd"] ?? "");
        const pid = Number(targetRaw["pid"] ?? 0);
        const start = String(targetRaw["processStartTime"] ?? "");
        const peers = Array.isArray(args["allowedPeerTitles"])
          ? args["allowedPeerTitles"]
              .filter((p): p is string => typeof p === "string")
              .map((p) => p.trim())
              .filter(Boolean)
          : [];
        if (!hwnd || pid <= 0 || !start || peers.length === 0) {
          throw new Error("请完整提供窗口三元组与主人白名单标题");
        }
        const matchedWin = mockDesktopWindows.find((w) => w.hwnd === hwnd);
        mockQqWinBinding = {
          id: "qqwin-mock-1",
          label:
            typeof args["label"] === "string" && args["label"].trim()
              ? args["label"].trim()
              : "QQ 测试小号",
          target: { hwnd, pid, processStartTime: start },
          allowedPeerTitles: peers,
          coordinateSpace: "client",
          chatCrop: { unit: "normalized", x: 0.33, y: 0, width: 0.67, height: 1 },
          inputRegion: {
            unit: "normalized",
            x: 0.33,
            y: 0.74,
            width: 0.64,
            height: 0.15,
          },
          inputPoint: { unit: "normalized", x: 0.55, y: 0.8 },
          submitKey:
            args["submitKey"] === "ctrl+enter" ? "ctrl+enter" : "enter",
          enabled: true,
          health: matchedWin?.isMinimized ? "minimized" : "active",
          consecutiveFailures: 0,
          windowTitleSnapshot: matchedWin?.title ?? "QQ",
          processNameSnapshot: matchedWin?.processName ?? "QQ.exe",
          createdAt: iso(0),
          updatedAt: iso(0),
        };
        mockQqWinState = {
          schemaVersion: 1,
          baselineSeeded: false,
          seenFingerprints: [],
          recentOutboundTexts: [],
          updatedAt: iso(0),
        };
        mockQqWinAudits = [
          ...mockQqWinAudits,
          {
            schemaVersion: 1,
            id: `qqa-${mockQqWinAudits.length + 1}`,
            kind: "binding.set",
            summary: `离线绑定窗口：${mockQqWinBinding.label}（${hwnd} pid=${pid}）`,
            bindingId: mockQqWinBinding.id,
            createdAt: iso(0),
          },
        ];
        return mockQqWinBinding;
      }
      case "qqwin.binding.update": {
        if (mockQqWinBinding === null) {
          throw new Error("当前还没有已绑定的 QQ 窗口");
        }
        const resetCircuit =
          args["enabled"] === true &&
          mockQqWinBinding.health === "circuit_open";
        if (resetCircuit && args["confirm"] !== true) {
          throw new Error("解除熔断需要显式确认（confirm=true）");
        }
        mockQqWinBinding = {
          ...mockQqWinBinding,
          ...(typeof args["enabled"] === "boolean"
            ? { enabled: args["enabled"] }
            : {}),
          ...(resetCircuit ? { health: "active", consecutiveFailures: 0 } : {}),
          updatedAt: iso(0),
        };
        return mockQqWinBinding;
      }
      case "qqwin.binding.clear": {
        if (args["confirm"] !== true) {
          throw new Error("解绑 QQ 测试小号窗口必须携带 confirm=true 确认");
        }
        mockQqWinBinding = null;
        mockQqWinState = {
          schemaVersion: 1,
          baselineSeeded: false,
          seenFingerprints: [],
          recentOutboundTexts: [],
          updatedAt: iso(0),
        };
        mockQqWinAudits = [
          ...mockQqWinAudits,
          {
            schemaVersion: 1,
            id: `qqa-${mockQqWinAudits.length + 1}`,
            kind: "binding.cleared",
            summary: "已解绑 QQ 窗口并清空待发队列与缓存帧",
            createdAt: iso(0),
          },
        ];
        return { cleared: true };
      }
      case "qqwin.poll": {
        mockQqWinCounters.polls += 1;
        let rec: QqWindowExchangeRecordView;
        if (executionControl.paused) {
          mockQqWinCounters.blockedByPause += 1;
          rec = {
            schemaVersion: 1,
            id: `qqex-${mockQqWinExchanges.length + 1}`,
            status: "blocked_paused",
            focusMode: mockQqWinSettings.focusMode,
            usedCloudApi: false,
            errorCode: "PAUSED",
            diagnostic: "已急停，暂停执行 QQ 窗口检测。",
            durationMs: 2,
            createdAt: iso(0),
          };
        } else if (!mockQqWinSettings.enabled) {
          rec = {
            schemaVersion: 1,
            id: `qqex-${mockQqWinExchanges.length + 1}`,
            status: "ignored_disabled",
            focusMode: mockQqWinSettings.focusMode,
            usedCloudApi: false,
            diagnostic: "QQ 窗口私聊总开关未开启。",
            durationMs: 1,
            createdAt: iso(0),
          };
        } else if (mockQqWinBinding === null) {
          rec = {
            schemaVersion: 1,
            id: `qqex-${mockQqWinExchanges.length + 1}`,
            status: "ignored_no_binding",
            focusMode: mockQqWinSettings.focusMode,
            usedCloudApi: false,
            diagnostic: "尚未绑定测试小号 QQ 窗口。",
            durationMs: 1,
            createdAt: iso(0),
          };
        } else if (!mockQqWinState.baselineSeeded) {
          mockQqWinCounters.captures += 1;
          mockQqWinCounters.visionCalls += 1;
          mockQqWinState = { ...mockQqWinState, baselineSeeded: true, updatedAt: iso(0) };
          rec = {
            schemaVersion: 1,
            id: `qqex-${mockQqWinExchanges.length + 1}`,
            bindingId: mockQqWinBinding.id,
            status: "ignored_baseline",
            peerTitle: mockQqWinBinding.allowedPeerTitles[0],
            focusMode: mockQqWinSettings.focusMode,
            usedCloudApi: true,
            diagnostic: "离线示例：首帧基线播种完成。",
            durationMs: 120,
            createdAt: iso(0),
          };
        } else {
          mockQqWinCounters.captures += 1;
          mockQqWinCounters.unchangedSkipped += 1;
          rec = {
            schemaVersion: 1,
            id: `qqex-${mockQqWinExchanges.length + 1}`,
            bindingId: mockQqWinBinding.id,
            status: "ignored_unchanged",
            focusMode: mockQqWinSettings.focusMode,
            usedCloudApi: false,
            diagnostic: "离线示例：画面无变化。",
            durationMs: 18,
            createdAt: iso(0),
          };
        }
        mockQqWinExchanges = [...mockQqWinExchanges, rec];
        return rec;
      }
      case "qqwin.send": {
        if (args["confirm"] !== true) {
          throw new Error("通过 QQ 测试小号窗口主动发送消息必须携带 confirm=true 确认");
        }
        const peerTitle = String(args["peerTitle"] ?? "").trim();
        const text = String(args["text"] ?? "").trim();
        if (!peerTitle || !text) {
          throw new Error("qqwin.send 必须提供非空 peerTitle 与 text");
        }
        let rec: QqWindowExchangeRecordView;
        if (executionControl.paused) {
          mockQqWinCounters.blockedByPause += 1;
          rec = {
            schemaVersion: 1,
            id: `qqex-${mockQqWinExchanges.length + 1}`,
            status: "blocked_paused",
            peerTitle,
            focusMode: mockQqWinSettings.focusMode,
            usedCloudApi: false,
            errorCode: "PAUSED",
            diagnostic: "已急停，暂停主动发送 QQ 消息。",
            durationMs: 2,
            createdAt: iso(0),
          };
        } else if (!mockQqWinSettings.enabled) {
          rec = {
            schemaVersion: 1,
            id: `qqex-${mockQqWinExchanges.length + 1}`,
            status: "ignored_disabled",
            peerTitle,
            focusMode: mockQqWinSettings.focusMode,
            usedCloudApi: false,
            diagnostic: "QQ 窗口私聊总开关未开启。",
            durationMs: 1,
            createdAt: iso(0),
          };
        } else if (mockQqWinBinding === null) {
          rec = {
            schemaVersion: 1,
            id: `qqex-${mockQqWinExchanges.length + 1}`,
            status: "ignored_no_binding",
            peerTitle,
            focusMode: mockQqWinSettings.focusMode,
            usedCloudApi: false,
            diagnostic: "尚未绑定测试小号 QQ 窗口。",
            durationMs: 1,
            createdAt: iso(0),
          };
        } else if (!mockQqWinBinding.allowedPeerTitles.includes(peerTitle)) {
          rec = {
            schemaVersion: 1,
            id: `qqex-${mockQqWinExchanges.length + 1}`,
            bindingId: mockQqWinBinding.id,
            status: "ignored_peer_not_whitelisted",
            peerTitle,
            focusMode: mockQqWinSettings.focusMode,
            usedCloudApi: false,
            errorCode: "PEER_NOT_WHITELISTED",
            diagnostic: `目标会话「${peerTitle}」未精确匹配主人白名单。`,
            durationMs: 2,
            createdAt: iso(0),
          };
        } else {
          mockQqWinCounters.proactiveSent += 1;
          rec = {
            schemaVersion: 1,
            id: `qqex-${mockQqWinExchanges.length + 1}`,
            bindingId: mockQqWinBinding.id,
            status: "proactive_sent",
            peerTitle,
            outboundPreview: text.slice(0, 120),
            segmentCount: 1,
            focusMode: mockQqWinSettings.focusMode,
            usedCloudApi: true,
            diagnostic: "离线示例：已通过会话核验并主动发送。",
            durationMs: 85,
            createdAt: iso(0),
          };
          mockQqWinAudits = [
            ...mockQqWinAudits,
            {
              schemaVersion: 1,
              id: `qqa-${mockQqWinAudits.length + 1}`,
              kind: "proactive.sent",
              bindingId: mockQqWinBinding.id,
              summary: `离线示例：已主动发送给「${peerTitle}」：${text.slice(0, 60)}`,
              createdAt: iso(0),
            },
          ];
        }
        mockQqWinExchanges = [...mockQqWinExchanges, rec];
        return rec;
      }
      case "qqwin.exchanges.list": {
        const limit = Math.max(1, Number(args["limit"] ?? 30));
        return mockQqWinExchanges.slice(-limit);
      }
      case "qqwin.audit.list": {
        const limit = Math.max(1, Number(args["limit"] ?? 40));
        return mockQqWinAudits.slice(-limit);
      }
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
        for (const [id, settle] of pendingGuiApprovals.entries()) {
          pendingGuiApprovals.delete(id);
          approvals = approvals.filter((item) => item.id !== id);
          settle("paused");
        }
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
        const guiResolver = pendingGuiApprovals.get(id);
        if (guiResolver) {
          pendingGuiApprovals.delete(id);
          guiResolver(approved ? "approved" : "rejected");
        }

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
            appVersion: "1.2.0",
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
        throw new Error(`主界面不支持请求：${method}`);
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

