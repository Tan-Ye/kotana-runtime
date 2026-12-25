/**
 * 启动自检用例。
 *
 * 依次执行固定 7 项检查，把探针结果包装成统一结构。
 * 所有环境信息由宿主注入，服务本身不读进程环境。
 */
import {
  hasBlockingFailure,
  summarizeOverall,
  type SelfCheckCheck,
  type SelfCheckEnvironment,
  type SelfCheckResult,
} from "../domain/self-check.js";
import {
  SELF_CHECK_SCHEMA_VERSION,
  SELF_CHECK_TYPE,
} from "../domain/self-check.js";
import type {
  SelfCheckEnvironmentProvider,
  SelfCheckProbes,
  SelfCheckStore,
} from "../ports/self-check.js";

/** 自检服务的依赖。 */
export interface SelfCheckServiceOptions {
  readonly probes: SelfCheckProbes;
  readonly environment: SelfCheckEnvironmentProvider;
  /** 最近一次结果的持久化；未提供时只返回不保存。 */
  readonly store?: SelfCheckStore;
  /** 测试注入的当前时间；默认使用 new Date。 */
  readonly now?: () => Date;
}

/** 自检服务。 */
export class SelfCheckService {
  private readonly probes: SelfCheckProbes;
  private readonly environment: SelfCheckEnvironmentProvider;
  private readonly store: SelfCheckStore | undefined;
  private readonly now: () => Date;

  constructor(options: SelfCheckServiceOptions) {
    this.probes = options.probes;
    this.environment = options.environment;
    this.store = options.store;
    this.now = options.now ?? (() => new Date());
  }

  /** 读取最近一次自检结果。 */
  async readLast(): Promise<SelfCheckResult | null> {
    return this.store?.read() ?? null;
  }

  /** 执行一次完整自检；默认覆盖最近一次结果。 */
  async run(): Promise<SelfCheckResult> {
    const environment = await this.environment();
    const checks: SelfCheckCheck[] = [
      await this.checkDataDir(environment),
      await this.checkControlPort(),
      this.checkVersions(environment),
      this.checkProvider(environment),
      this.checkAgents(environment),
      await this.checkModelDir(environment),
      await this.checkDisk(environment),
    ];

    const result: SelfCheckResult = {
      schemaVersion: SELF_CHECK_SCHEMA_VERSION,
      type: SELF_CHECK_TYPE,
      checkedAt: environment.checkedAt.trim() || this.now().toISOString(),
      overall: summarizeOverall(checks),
      blocking: hasBlockingFailure(checks),
      checks,
    };

    // 当数据目录本身不可写时跳过持久化，避免掩盖真实的自检结论。
    const dataDirCheck = checks.find((check) => check.id === "data-dir-writable");
    if (this.store !== undefined && dataDirCheck?.status !== "fail") {
      await this.store.write(result).catch(() => undefined);
    }
    return result;
  }

  /** 数据目录可写；失败阻塞启动。 */
  private async checkDataDir(
    environment: SelfCheckEnvironment,
  ): Promise<SelfCheckCheck> {
    const probe = await this.probes.dataDirWritable(environment.dataDir);
    return {
      id: "data-dir-writable",
      title: "数据目录可写",
      status: probe.status,
      summary: probe.summary,
      blocking: true,
      ...(probe.remediation === undefined
        ? {}
        : { remediation: probe.remediation }),
      ...(probe.details === undefined ? {} : { details: probe.details }),
    };
  }

  /** 控制面端口可绑定；失败阻塞启动。 */
  private async checkControlPort(): Promise<SelfCheckCheck> {
    const probe = await this.probes.controlPort();
    return {
      id: "control-port",
      title: "控制面端口可用",
      status: probe.status,
      summary: probe.summary,
      blocking: true,
      ...(probe.remediation === undefined
        ? {}
        : { remediation: probe.remediation }),
      ...(probe.details === undefined ? {} : { details: probe.details }),
    };
  }

  /** 运行时与 Tauri 壳版本。 */
  private checkVersions(environment: SelfCheckEnvironment): SelfCheckCheck {
    const shellVersion = environment.shellVersion;

    if (shellVersion === null || shellVersion.trim() === "") {
      return {
        id: "versions",
        title: "运行时与壳版本",
        status: "warn",
        summary: `运行时 ${environment.appVersion}；未找到 Tauri 壳版本。`,
        remediation:
          "确认安装包包含 web-console 的 tauri.conf.json；开发环境可由仓库根读取。",
        blocking: false,
        details: {
          appVersion: environment.appVersion,
          shellVersion: null,
        },
      };
    }

    if (shellVersion !== environment.appVersion) {
      return {
        id: "versions",
        title: "运行时与壳版本",
        status: "warn",
        summary: `运行时 ${environment.appVersion}，壳 ${shellVersion}，两者不一致。`,
        remediation:
          "用同一版本的安装包重新安装，或重新执行 web-console 构建，避免界面与运行时接口不匹配。",
        blocking: false,
        details: {
          appVersion: environment.appVersion,
          shellVersion,
        },
      };
    }

    return {
      id: "versions",
      title: "运行时与壳版本",
      status: "pass",
      summary: `运行时与壳均为 ${environment.appVersion}。`,
      blocking: false,
      details: {
        appVersion: environment.appVersion,
        shellVersion,
      },
    };
  }

  /** Provider 是否配置。 */
  private checkProvider(environment: SelfCheckEnvironment): SelfCheckCheck {
    const { provider, model } = environment.provider;
    const label = model === null ? provider : `${provider} / ${model}`;

    if (environment.provider.configured) {
      return {
        id: "provider",
        title: "Provider 配置",
        status: "pass",
        summary: `已配置：${label}。`,
        blocking: false,
        details: { provider, model },
      };
    }

    return {
      id: "provider",
      title: "Provider 配置",
      status: "fail",
      summary: `Provider ${label} 缺少 API Key，聊天、记忆与派活不可用。`,
      remediation:
        "打开设置中心填写 API Key 并保存，启动器会重启 Runtime 使配置生效。",
      blocking: false,
      details: { provider, model },
    };
  }

  /** 各 agent 的安装与登录状态。 */
  private checkAgents(environment: SelfCheckEnvironment): SelfCheckCheck {
    const agents = environment.agents;

    if (agents.length === 0) {
      return {
        id: "agents",
        title: "执行者状态",
        status: "warn",
        summary: "未检测到任何 agent；代码与文档任务暂时无法派发。",
        remediation:
          "打开 Agents 页安装 dsh、Claude Code、Antigravity 或豆包，并完成登录。",
        blocking: false,
        details: { items: [] },
      };
    }

    const items = agents.map((agent) => ({
      id: agent.id,
      name: agent.name,
      status: agent.status,
      version: agent.version ?? null,
      loginHint: agent.loginHint ?? null,
    }));
    const problems = agents.filter((agent) => agent.status !== "available");

    if (problems.length === 0) {
      return {
        id: "agents",
        title: "执行者状态",
        status: "pass",
        summary: `${agents.length} 个 agent 均可用。`,
        blocking: false,
        details: { items },
      };
    }

    const hasError = problems.some((agent) => agent.status === "error");
    const detail = problems
      .map((agent) => `${agent.name}：${agentStatusLabel(agent.status)}`)
      .join("；");

    return {
      id: "agents",
      title: "执行者状态",
      status: hasError ? "fail" : "warn",
      summary: detail,
      remediation:
        "打开 Agents 页查看每个 agent 的状态：未安装的按提示安装，未登录的执行登录命令，探测失败的检查 PATH 或指定已有路径。",
      blocking: false,
      details: { items },
    };
  }

  /** 模型目录可访问。 */
  private async checkModelDir(
    environment: SelfCheckEnvironment,
  ): Promise<SelfCheckCheck> {
    const probe = await this.probes.modelDirAccessible(
      environment.modelDir,
      environment.modelDirConfigured,
    );
    return {
      id: "model-dir",
      title: "模型目录",
      status: probe.status,
      summary: probe.summary,
      blocking: false,
      ...(probe.remediation === undefined
        ? {}
        : { remediation: probe.remediation }),
      ...(probe.details === undefined ? {} : { details: probe.details }),
    };
  }

  /** 磁盘剩余空间。 */
  private async checkDisk(
    environment: SelfCheckEnvironment,
  ): Promise<SelfCheckCheck> {
    const probe = await this.probes.diskFree(environment.dataDir);
    return {
      id: "disk-space",
      title: "磁盘剩余空间",
      status: probe.status,
      summary: probe.summary,
      blocking: false,
      ...(probe.remediation === undefined
        ? {}
        : { remediation: probe.remediation }),
      ...(probe.details === undefined ? {} : { details: probe.details }),
    };
  }
}

/** agent 状态中文文案。 */
function agentStatusLabel(status: string): string {
  switch (status) {
    case "available":
      return "可用";
    case "needs_login":
      return "已安装未登录";
    case "missing":
      return "未安装";
    case "error":
      return "探测失败";
    default:
      return status;
  }
}
