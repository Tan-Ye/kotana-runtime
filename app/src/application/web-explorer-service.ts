/**
 * web-explorer 应用层门禁服务。
 *
 * 在独立工具端口之上统一强制执行：
 * 1. 全局急停阻断（`ExecutionControl.isPaused()`）与在途请求实时中止（`registerRun`）；
 * 2. 认知分级与月度预算水位联动（`CognitionGateway.evaluateAccess` / `runLocal`）；
 * 3. 只读状态快照与运行计数（严禁暴露任何 apiKey）。
 */
import type { BudgetCategory, BudgetWaterline } from "usage-metering";
import {
  CognitionGatewayError,
  type CognitionProfile,
} from "../domain/cognition.js";
import { ExecutionPausedError } from "../domain/execution-control.js";
import type { CognitionGateway } from "../ports/cognition-gateway.js";
import type { ExecutionControl } from "../ports/execution-control.js";
import {
  WEB_EXPLORER_PORT_ERROR_CODES,
  WebExplorerPortError,
  type UpdateWebExplorerConfigInput,
  type WebExplorerConfig,
  type WebExplorerConfigSnapshot,
  type WebExplorerPort,
  type WebExplorerSearchProviderKind,
  type WebExtractLinksOptions,
  type WebExtractLinksResult,
  type WebInspectOptions,
  type WebInspectResult,
  type WebReadFeedOptions,
  type WebReadFeedResult,
  type WebReadPageOptions,
  type WebReadPageResult,
  type WebSearchOptions,
  type WebSearchResult,
} from "../ports/web-explorer.js";

/** 发起网络访问的主体类型。 */
export type WebAccessInitiator = "user" | "autonomous";

/** 受门禁管控的 5 类 web-explorer 操作。 */
export type WebAccessOperation =
  | "inspect"
  | "read"
  | "links"
  | "feed"
  | "search";

/** 门禁上下文（绝不包含 endpoint / apiKey / allowProxyFakeIp 等安全配置）。 */
export interface WebAccessContext {
  readonly initiator?: WebAccessInitiator;
  readonly purpose?: string;
  readonly category?: BudgetCategory;
  readonly channel?: string;
  readonly estimatedAmount?: number;
  readonly signal?: AbortSignal;
}

/** 无副作用访问预检结果。 */
export interface WebAccessCheckResult {
  readonly allowed: boolean;
  readonly code?:
    | "EXECUTION_PAUSED"
    | "BUDGET_EXHAUSTED"
    | "BUDGET_THROTTLED"
    | "AUTONOMOUS_PAUSED"
    | "SEARCH_NOT_CONFIGURED";
  readonly reason?: string;
  readonly waterline?: BudgetWaterline;
}

/** 运行计数快照。 */
export interface WebExplorerServiceCounters {
  readonly inspect: number;
  readonly read: number;
  readonly links: number;
  readonly feed: number;
  readonly search: number;
  readonly blockedByPause: number;
  readonly blockedByBudget: number;
}

/** 对外只读诊断状态（严禁包含任何 apiKey）。 */
export interface WebExplorerServiceStatus {
  readonly paused: boolean;
  readonly waterline: BudgetWaterline | null;
  readonly allowProxyFakeIp: boolean;
  readonly cacheEnabled: boolean;
  readonly cacheDir: string | null;
  readonly searchConfigured: boolean;
  readonly searchProvider: WebExplorerSearchProviderKind | null;
  readonly searchConfigError: string | null;
  readonly counters: WebExplorerServiceCounters;
}

/** 配置热更新回调返回的新端口、生效配置与快照。 */
export interface WebExplorerConfigUpdateResult {
  readonly config: WebExplorerConfig;
  readonly port: WebExplorerPort;
  readonly snapshot: WebExplorerConfigSnapshot;
}

export interface WebExplorerServiceOptions {
  readonly port: WebExplorerPort;
  readonly config: WebExplorerConfig;
  readonly executionControl?: Pick<ExecutionControl, "isPaused" | "registerRun">;
  readonly cognitionGateway?: Pick<
    CognitionGateway,
    "evaluateAccess" | "runLocal" | "getStatus"
  >;
  /** 可选：读取包含已持久化配置、生效状态与环境变量覆写清单的快照。 */
  readonly getConfigSnapshot?: () =>
    | Promise<WebExplorerConfigSnapshot>
    | WebExplorerConfigSnapshot;
  /** 可选：校验、落盘并构造新端口实现（严禁在应用层直接读写 config.json）。 */
  readonly applyConfigUpdate?: (
    patch: UpdateWebExplorerConfigInput,
  ) => Promise<WebExplorerConfigUpdateResult>;
}

const PAUSED_ERROR_MESSAGE = "已急停：已停止网络探索与网页读取，请先恢复执行。";

type GateDecision =
  | { readonly kind: "allow"; readonly profile?: CognitionProfile; readonly waterline?: BudgetWaterline }
  | {
      readonly kind: "deny_pause";
      readonly reason: string;
    }
  | {
      readonly kind: "deny_search_unconfigured";
      readonly reason: string;
    }
  | {
      readonly kind: "deny_budget";
      readonly code: "BUDGET_EXHAUSTED" | "BUDGET_THROTTLED" | "AUTONOMOUS_PAUSED";
      readonly reason: string;
      readonly waterline?: BudgetWaterline;
      readonly profile: CognitionProfile;
    };

/**
 * web-explorer 门禁应用服务。
 */
export class WebExplorerService {
  private port: WebExplorerPort;
  private config: WebExplorerConfig;
  private readonly executionControl:
    | Pick<ExecutionControl, "isPaused" | "registerRun">
    | undefined;
  private readonly cognitionGateway:
    | Pick<CognitionGateway, "evaluateAccess" | "runLocal" | "getStatus">
    | undefined;
  private readonly getConfigSnapshot:
    | (() => Promise<WebExplorerConfigSnapshot> | WebExplorerConfigSnapshot)
    | undefined;
  private readonly applyConfigUpdate:
    | ((
        patch: UpdateWebExplorerConfigInput,
      ) => Promise<WebExplorerConfigUpdateResult>)
    | undefined;
  private configUpdateQueue: Promise<void> = Promise.resolve();

  private readonly counters = {
    inspect: 0,
    read: 0,
    links: 0,
    feed: 0,
    search: 0,
    blockedByPause: 0,
    blockedByBudget: 0,
  };

  constructor(options: WebExplorerServiceOptions) {
    this.port = options.port;
    this.config = options.config;
    this.executionControl = options.executionControl;
    this.cognitionGateway = options.cognitionGateway;
    this.getConfigSnapshot = options.getConfigSnapshot;
    this.applyConfigUpdate = options.applyConfigUpdate;
  }

  /** 读取当前网络探索宿主配置快照（不含密钥原文）。 */
  async getConfig(): Promise<WebExplorerConfigSnapshot> {
    if (this.getConfigSnapshot !== undefined) {
      return this.getConfigSnapshot();
    }
    const provider = this.port.getSearchProviderName();
    return {
      persisted: {
        allowProxyFakeIp: this.config.allowProxyFakeIp,
        cacheEnabled: this.config.cacheEnabled,
        searchProvider: provider ?? "none",
        searchEndpoint: this.config.search?.endpoint ?? null,
        searchDepth:
          provider === "tavily"
            ? (this.config.search?.searchDepth ?? null)
            : null,
      },
      effective: {
        allowProxyFakeIp: this.config.allowProxyFakeIp,
        cacheEnabled: this.config.cacheEnabled,
        cacheDir:
          this.config.cacheEnabled && this.config.cacheDir !== undefined
            ? this.config.cacheDir
            : null,
        searchConfigured: this.port.isSearchConfigured(),
        searchProvider: provider,
        searchEndpoint: this.config.search?.endpoint ?? null,
        searchDepth:
          provider === "tavily"
            ? (this.config.search?.searchDepth ?? null)
            : null,
        searchApiKeyConfigured:
          this.config.search?.apiKey !== undefined &&
          this.config.search.apiKey.trim() !== "",
        searchConfigError: this.config.searchConfigError ?? null,
      },
      envOverrides: [],
    };
  }

  /**
   * 串行校验、持久化并热更新非敏感宿主配置。
   * 保留当前运行周期累计计数，硬拒绝任何搜索密钥字段。
   */
  async updateConfig(
    patch: UpdateWebExplorerConfigInput,
  ): Promise<WebExplorerConfigSnapshot> {
    if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
      throw new WebExplorerPortError(
        WEB_EXPLORER_PORT_ERROR_CODES.INVALID_CONFIG,
        "网络探索配置更新参数必须是对象",
      );
    }
    const raw = patch as unknown as Record<string, unknown>;
    if (
      Object.hasOwn(raw, "apiKey") ||
      Object.hasOwn(raw, "searchApiKey") ||
      (typeof raw["search"] === "object" &&
        raw["search"] !== null &&
        Object.hasOwn(raw["search"], "apiKey"))
    ) {
      throw new WebExplorerPortError(
        WEB_EXPLORER_PORT_ERROR_CODES.INVALID_CONFIG,
        "禁止通过主界面配置接口写入搜索密钥，请改用环境变量 KOTANA_WEB_EXPLORER_SEARCH_API_KEY。",
      );
    }
    if (this.applyConfigUpdate === undefined) {
      throw new WebExplorerPortError(
        WEB_EXPLORER_PORT_ERROR_CODES.INVALID_CONFIG,
        "当前运行环境未启用网络探索配置写入能力。",
      );
    }

    const apply = this.applyConfigUpdate;
    const run = this.configUpdateQueue.then(async () => {
      const updated = await apply(patch);
      this.config = updated.config;
      this.port = updated.port;
      return updated.snapshot;
    });
    this.configUpdateQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** 无副作用预检当前是否允许执行指定操作。 */
  async evaluateAccess(
    operation: WebAccessOperation,
    context: WebAccessContext = {},
  ): Promise<WebAccessCheckResult> {
    const decision = await this.decideGate(operation, context);
    switch (decision.kind) {
      case "allow":
        return {
          allowed: true,
          ...(decision.waterline === undefined
            ? {}
            : { waterline: decision.waterline }),
        };
      case "deny_pause":
        return {
          allowed: false,
          code: "EXECUTION_PAUSED",
          reason: decision.reason,
        };
      case "deny_search_unconfigured":
        return {
          allowed: false,
          code: "SEARCH_NOT_CONFIGURED",
          reason: decision.reason,
        };
      case "deny_budget":
        return {
          allowed: false,
          code: decision.code,
          reason: decision.reason,
          ...(decision.waterline === undefined
            ? {}
            : { waterline: decision.waterline }),
        };
    }
  }

  /** 返回只读诊断状态快照（不包含任何密钥）。 */
  async getStatus(): Promise<WebExplorerServiceStatus> {
    let waterline: BudgetWaterline | null = null;
    let gatewayPaused = false;
    if (this.cognitionGateway !== undefined) {
      try {
        const status = await this.cognitionGateway.getStatus();
        waterline = status.budget.waterline;
        gatewayPaused = status.paused;
      } catch {
        waterline = null;
        gatewayPaused = false;
      }
    }

    return {
      paused: (this.executionControl?.isPaused() ?? false) || gatewayPaused,
      waterline,
      allowProxyFakeIp: this.config.allowProxyFakeIp,
      cacheEnabled: this.config.cacheEnabled,
      cacheDir:
        this.config.cacheEnabled && this.config.cacheDir !== undefined
          ? this.config.cacheDir
          : null,
      searchConfigured: this.port.isSearchConfigured(),
      searchProvider: this.port.getSearchProviderName(),
      searchConfigError: this.config.searchConfigError ?? null,
      counters: { ...this.counters },
    };
  }

  /** URL 安全预检（受急停阻断；正常情况下计入本地 L1）。 */
  async inspectUrl(
    url: string,
    options?: WebInspectOptions & WebAccessContext,
  ): Promise<WebInspectResult> {
    return this.executeGated("inspect", options, (signal) =>
      this.port.inspectUrl(url, { signal }),
    );
  }

  /** 安全读取网页正文。 */
  async readPage(
    url: string,
    options?: WebReadPageOptions & WebAccessContext,
  ): Promise<WebReadPageResult> {
    const callOptions: Omit<WebReadPageOptions, "signal"> = {
      ...(options?.maxChars === undefined
        ? {}
        : { maxChars: options.maxChars }),
      ...(options?.skipCache === undefined
        ? {}
        : { skipCache: options.skipCache }),
    };
    return this.executeGated("read", options, (signal) =>
      this.port.readPage(url, { ...callOptions, signal }),
    );
  }

  /** 提取规范化页面链接。 */
  async extractLinks(
    url: string,
    options?: WebExtractLinksOptions & WebAccessContext,
  ): Promise<WebExtractLinksResult> {
    const callOptions: Omit<WebExtractLinksOptions, "signal"> = {
      ...(options?.sameOriginOnly === undefined
        ? {}
        : { sameOriginOnly: options.sameOriginOnly }),
    };
    return this.executeGated("links", options, (signal) =>
      this.port.extractLinks(url, { ...callOptions, signal }),
    );
  }

  /** 只读解析 RSS / Atom 订阅源。 */
  async readFeed(
    url: string,
    options?: WebReadFeedOptions & WebAccessContext,
  ): Promise<WebReadFeedResult> {
    const callOptions: Omit<WebReadFeedOptions, "signal"> = {
      ...(options?.limit === undefined ? {} : { limit: options.limit }),
    };
    return this.executeGated("feed", options, (signal) =>
      this.port.readFeed(url, { ...callOptions, signal }),
    );
  }

  /** 经宿主配置的搜索源执行检索。 */
  async search(
    query: string,
    options?: WebSearchOptions & WebAccessContext,
  ): Promise<WebSearchResult> {
    const callOptions: Omit<WebSearchOptions, "signal"> = {
      ...(options?.limit === undefined ? {} : { limit: options.limit }),
      ...(options?.language === undefined
        ? {}
        : { language: options.language }),
    };
    return this.executeGated("search", options, (signal) =>
      this.port.search(query, { ...callOptions, signal }),
    );
  }

  private async decideGate(
    operation: WebAccessOperation,
    context: WebAccessContext,
  ): Promise<GateDecision> {
    // 1. 急停门禁：覆盖全部 5 类操作。
    if (this.executionControl?.isPaused() === true) {
      return { kind: "deny_pause", reason: PAUSED_ERROR_MESSAGE };
    }

    // 2. 搜索源可用性预检（避免未配凭据时误触发预算阻断语义）。
    if (operation === "search" && !this.port.isSearchConfigured()) {
      return {
        kind: "deny_search_unconfigured",
        reason:
          this.config.searchConfigError ??
          "尚未配置搜索源，请先配置搜索源后再执行检索。",
      };
    }

    // 3. 认知分级与预算水位门禁。
    const profile = this.resolveBudgetProfile(operation, context);
    if (profile === undefined || this.cognitionGateway === undefined) {
      return { kind: "allow" };
    }

    const check = await this.cognitionGateway.evaluateAccess(
      profile,
      context.estimatedAmount,
    );
    if (!check.allowed) {
      return {
        kind: "deny_budget",
        code: check.code ?? "BUDGET_THROTTLED",
        reason:
          check.reason ?? "受当前预算水位或暂停策略限制，已阻止本次网络访问。",
        ...(check.waterline === undefined
          ? {}
          : { waterline: check.waterline }),
        profile,
      };
    }

    return {
      kind: "allow",
      profile,
      waterline: check.waterline,
    };
  }

  private async assertAllowed(
    operation: WebAccessOperation,
    context: WebAccessContext = {},
  ): Promise<{ readonly profile?: CognitionProfile }> {
    const decision = await this.decideGate(operation, context);
    if (decision.kind === "allow") {
      return decision.profile === undefined
        ? {}
        : { profile: decision.profile };
    }
    if (decision.kind === "deny_pause") {
      this.counters.blockedByPause += 1;
      throw new ExecutionPausedError(decision.reason);
    }
    if (decision.kind === "deny_search_unconfigured") {
      throw new WebExplorerPortError(
        WEB_EXPLORER_PORT_ERROR_CODES.SEARCH_NOT_CONFIGURED,
        decision.reason,
      );
    }
    if (decision.code === "AUTONOMOUS_PAUSED") {
      this.counters.blockedByPause += 1;
    } else {
      this.counters.blockedByBudget += 1;
    }
    throw new CognitionGatewayError(decision.code, decision.reason, {
      ...(decision.waterline === undefined
        ? {}
        : { waterline: decision.waterline }),
      level: decision.profile.level,
      category: decision.profile.category,
    });
  }

  /**
   * 判定本次操作是否需要经过 CognitionGateway 预算水位校验。
   * - inspect：纯本地预检，返回 undefined（记本地 L1）。
   * - read / links / feed：autonomous 走 L3/learning；user 零云端费用走本地 L1。
   * - search：autonomous 一律走 L3/learning；user 仅对付费 API（brave/tavily）走 L2/chat，
   *   自托管 searxng 零外部费用走本地 L1。
   */
  private resolveBudgetProfile(
    operation: WebAccessOperation,
    context: WebAccessContext,
  ): CognitionProfile | undefined {
    if (operation === "inspect") {
      return undefined;
    }

    const initiator: WebAccessInitiator = context.initiator ?? "user";
    if (initiator === "autonomous") {
      return {
        level: "L3",
        role: "chat",
        category: context.category ?? "learning",
        autonomous: true,
        priority: "background",
        purpose: context.purpose ?? `learning.web_${operation}`,
      };
    }

    if (operation === "search") {
      const provider = this.port.getSearchProviderName();
      const isPaidSearch = provider === "brave" || provider === "tavily";
      if (isPaidSearch) {
        return {
          level: "L2",
          role: "lightweight",
          category: context.category ?? "chat",
          autonomous: false,
          priority: "realtime",
          purpose: context.purpose ?? "web.search",
        };
      }
    }

    return undefined;
  }

  private recordLocalTick(): void {
    this.cognitionGateway?.runLocal("L1", () => undefined);
  }

  /**
   * 统一执行门禁、AbortSignal 桥接、registerRun 二次急停校验与精确计次。
   * 防止 evaluateAccess 异步等待期间触发急停导致的 TOCTOU 漏洞，
   * 并保证已取消请求不会误计入操作次数或本地 L1 统计。
   */
  private async executeGated<T>(
    operation: WebAccessOperation,
    context: WebAccessContext | undefined,
    task: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const externalSignal = context?.signal;
    if (externalSignal?.aborted === true) {
      throw new WebExplorerPortError(
        WEB_EXPLORER_PORT_ERROR_CODES.CANCELLED,
        "网页操作已取消",
      );
    }

    const decision = await this.assertAllowed(operation, context);

    const controller = new AbortController();
    const onExternalAbort = (): void => {
      controller.abort(externalSignal?.reason);
    };
    if (externalSignal !== undefined) {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
    const unregister = this.executionControl?.registerRun(controller);

    try {
      // registerRun 完成后二次校验急停，封堵 evaluateAccess 异步等待窗口。
      if (this.executionControl?.isPaused() === true) {
        this.counters.blockedByPause += 1;
        throw new ExecutionPausedError(PAUSED_ERROR_MESSAGE);
      }
      if (controller.signal.aborted) {
        throw new WebExplorerPortError(
          WEB_EXPLORER_PORT_ERROR_CODES.CANCELLED,
          "网页操作已取消",
        );
      }

      if (decision.profile === undefined) {
        this.recordLocalTick();
      }
      this.counters[operation] += 1;

      const result = await task(controller.signal);
      if (controller.signal.aborted) {
        throw new WebExplorerPortError(
          WEB_EXPLORER_PORT_ERROR_CODES.CANCELLED,
          "网页操作已取消",
        );
      }
      return result;
    } catch (error) {
      if (
        controller.signal.aborted &&
        !(error instanceof ExecutionPausedError) &&
        !(
          error instanceof WebExplorerPortError &&
          error.code === WEB_EXPLORER_PORT_ERROR_CODES.CANCELLED
        )
      ) {
        throw new WebExplorerPortError(
          WEB_EXPLORER_PORT_ERROR_CODES.CANCELLED,
          "网页操作已取消",
          { cause: error },
        );
      }
      throw error;
    } finally {
      if (externalSignal !== undefined) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
      unregister?.();
    }
  }
}
