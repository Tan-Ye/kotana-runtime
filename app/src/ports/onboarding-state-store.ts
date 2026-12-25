/**
 * 首次使用引导状态持久化端口。
 *
 * 只保存「用户跳过/关闭过引导」这类偏好，不保存业务状态；
 * 每一步是否完成由 OnboardingService 用真实检测校正。
 */
import type { OnboardingStateDocument } from "../domain/onboarding.js";

export interface OnboardingStateStore {
  /** 读取引导状态；文件不存在时返回 null。 */
  read(): Promise<OnboardingStateDocument | null>;

  /** 覆盖写入引导状态。 */
  write(state: OnboardingStateDocument): Promise<void>;
}
