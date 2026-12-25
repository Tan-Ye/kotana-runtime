import {
  ONBOARDING_OPTIONAL_STEPS,
  ONBOARDING_STEP_KEYS,
  createOnboardingState,
  emptyOnboardingSteps,
  type OnboardingDetected,
  type OnboardingStateDocument,
  type OnboardingStatusView,
  type OnboardingStepKey,
  type OnboardingStepStatus,
  type OnboardingSteps,
} from "../domain/onboarding.js";
import type { OnboardingStateStore } from "../ports/onboarding-state-store.js";

/** 引导服务依赖。 */
export interface OnboardingServiceOptions {
  /** 引导状态持久化端口。 */
  readonly store: OnboardingStateStore;
  /** Provider 是否已配置可用凭据。 */
  readonly providerConfigured: () => boolean | Promise<boolean>;
  /** 是否已经成功完成过一轮聊天。 */
  readonly firstChatDone: () => boolean | Promise<boolean>;
  /** QQ 是否已绑定。 */
  readonly qqBound: () => boolean | Promise<boolean>;
  /**
   * 是否已安装可真实调用的 agent。
   *
   * 这一步由 Agents 页的真实扫描结果决定；不注入时按未安装处理，
   * 避免首屏为了引导额外扫描一次本机 agent。
   */
  readonly agentAvailable?: () => boolean | Promise<boolean>;
  /** 当前时间函数。 */
  readonly now?: () => string;
}

/**
 * 首次使用引导服务。
 *
 * 只保存「跳过/关闭」这类用户偏好；每一步是否真正完成，读取时都会用
 * 真实检测校正，不因为用户点过按钮就写成 done。
 *
 * 真实检测结果不写回文件，保证检测永远是最新的；只有用户主动跳过、
 * 关闭或重置时才落盘。
 */
export class OnboardingService {
  private readonly store: OnboardingStateStore;
  private readonly providerConfigured: OnboardingServiceOptions["providerConfigured"];
  private readonly firstChatDone: OnboardingServiceOptions["firstChatDone"];
  private readonly qqBound: OnboardingServiceOptions["qqBound"];
  private readonly agentAvailable: NonNullable<
    OnboardingServiceOptions["agentAvailable"]
  >;
  private readonly now: () => string;

  constructor(options: OnboardingServiceOptions) {
    this.store = options.store;
    this.providerConfigured = options.providerConfigured;
    this.firstChatDone = options.firstChatDone;
    this.qqBound = options.qqBound;
    this.agentAvailable = options.agentAvailable ?? (() => false);
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 读取引导状态，并用真实检测校正每一步。 */
  async getStatus(): Promise<OnboardingStatusView> {
    const { document, started } = await this.readDocument();
    const detected = await this.detect();
    const steps = applyDetection(document.steps, detected);
    const completed =
      steps.provider === "done" && steps.firstChat === "done";

    return {
      schemaVersion: 1,
      steps,
      detected,
      dismissed: document.dismissed,
      started,
      completed,
      updatedAt: document.updatedAt,
    };
  }

  /**
   * 明确开始引导。
   *
   * 新用户首次进入时写入引导文件，重启后即使 Provider 已经配置，
   * 也能继续走完剩余步骤，而不会被误判成「配置好的老用户」。
   */
  async start(): Promise<OnboardingStatusView> {
    const { document, started } = await this.readDocument();

    if (!started) {
      await this.store.write(this.touch(document));
    }

    return this.getStatus();
  }

  /**
   * 手动标记可选步骤。
   *
   * 只允许把 agent / qq 标记为 skipped 或 pending；provider 与 firstChat
   * 由真实检测决定，不能手动伪造完成。
   */
  async markStep(
    step: OnboardingStepKey,
    status: OnboardingStepStatus,
  ): Promise<OnboardingStatusView> {
    if (!ONBOARDING_OPTIONAL_STEPS.includes(step)) {
      throw new Error("这一引导步骤由真实检测决定，不能手动修改。");
    }

    if (status === "done") {
      throw new Error("完成状态只能来自真实检测，不能手动标记。");
    }

    const { document } = await this.readDocument();
    await this.store.write(
      this.touch({
        ...document,
        steps: { ...document.steps, [step]: status },
      }),
    );

    return this.getStatus();
  }

  /** 稍后再说：关闭引导但保留已经完成的步骤。 */
  async dismiss(): Promise<OnboardingStatusView> {
    const { document } = await this.readDocument();
    await this.store.write(this.touch({ ...document, dismissed: true }));

    return this.getStatus();
  }

  /** 重新打开引导：清掉关闭与跳过状态，已完成的步骤仍按真实检测展示。 */
  async reset(): Promise<OnboardingStatusView> {
    const { document } = await this.readDocument();
    await this.store.write(
      this.touch({
        ...document,
        dismissed: false,
        steps: emptyOnboardingSteps(),
      }),
    );

    return this.getStatus();
  }

  /** 读取文件；不存在时返回未开始的默认状态，文件存在即视为已开始。 */
  private async readDocument(): Promise<{
    document: OnboardingStateDocument;
    started: boolean;
  }> {
    const stored = await this.store.read();

    if (stored !== null) {
      return { document: stored, started: true };
    }

    return { document: createOnboardingState(this.now()), started: false };
  }

  /** 并行读取四项真实检测；任何一项失败都按未完成处理，不阻断其它步骤。 */
  private async detect(): Promise<OnboardingDetected> {
    const [provider, agent, qq, firstChat] = await Promise.all([
      safeDetect(this.providerConfigured),
      safeDetect(this.agentAvailable),
      safeDetect(this.qqBound),
      safeDetect(this.firstChatDone),
    ]);

    return { provider, agent, qq, firstChat };
  }

  /** 更新时间戳并按步骤顺序整理，避免把检测结果写进文件。 */
  private touch(document: OnboardingStateDocument): OnboardingStateDocument {
    return {
      schemaVersion: 1,
      steps: normalizeSteps(document.steps),
      dismissed: document.dismissed,
      updatedAt: this.now(),
    };
  }
}

/** 把检测结果叠加到已保存的步骤上；检测为 done 时覆盖 skipped。 */
function applyDetection(
  steps: OnboardingSteps,
  detected: OnboardingDetected,
): OnboardingSteps {
  const next: OnboardingSteps = { ...steps };

  for (const key of ONBOARDING_STEP_KEYS) {
    if (detected[key]) {
      next[key] = "done";
    }
  }

  return normalizeSteps(next);
}

/** 只保留四个已知步骤，顺序固定。 */
function normalizeSteps(steps: OnboardingSteps): OnboardingSteps {
  return {
    provider: steps.provider,
    agent: steps.agent,
    qq: steps.qq,
    firstChat: steps.firstChat,
  };
}

/** 单项检测失败按 false 处理，避免一个探测失败让整页引导报错。 */
async function safeDetect(run: () => boolean | Promise<boolean>): Promise<boolean> {
  try {
    return Boolean(await run());
  } catch {
    return false;
  }
}
