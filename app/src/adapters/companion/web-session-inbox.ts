import { createMessage } from "../../domain/message.js";
import type { SessionService } from "../../application/session-service.js";

/** 值班台站内消息发布所需的最小依赖。 */
export interface WebProactiveInboxTarget {
  /** 读取当前活动会话并按会话串行追加消息。 */
  readonly sessionService: Pick<SessionService, "getActive" | "appendMessage">;
}

/**
 * 把主动问候追加到当前活动会话，让值班台对话流直接显示为站内消息。
 *
 * 通过 `sessionService.appendMessage` 在串行临界区内重读最新快照再写入，
 * 避免与并发对话相互覆盖；若期间当前会话恰好被关闭，则重新读取活动会话
 * （会自动回退到长期聊天会话）并重试一次，绝不覆写已关闭会话。
 */
export async function publishProactiveToSession(
  target: WebProactiveInboxTarget,
  text: string,
  createdAt: string,
): Promise<void> {
  const session = await target.sessionService.getActive();
  const message = createMessage({
    role: "assistant",
    content: text,
    createdAt,
    metadata: { proactive: true },
  });

  try {
    await target.sessionService.appendMessage(session.id, message, createdAt);
  } catch (error) {
    if (!isClosedSessionError(error)) {
      throw error;
    }

    const fallback = await target.sessionService.getActive();
    await target.sessionService.appendMessage(fallback.id, message, createdAt);
  }
}

/** 判断错误是否为「会话已关闭，无法追加消息」。 */
function isClosedSessionError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.includes("已关闭的会话不能追加消息")
  );
}
