import { createMessage } from "../../domain/message.js";
import { appendMessage } from "../../domain/session.js";
import type { SessionService } from "../../application/session-service.js";
import type { SessionStore } from "../../ports/session-store.js";

/** 值班台站内消息发布所需的最小依赖。 */
export interface WebProactiveInboxTarget {
  /** 读取当前活动会话。 */
  readonly sessionService: Pick<SessionService, "getActive">;
  /** 持久化追加后的会话。 */
  readonly sessionStore: Pick<SessionStore, "save">;
}

/**
 * 把主动问候追加到当前活动会话，让值班台对话流直接显示为站内消息。
 *
 * 只负责把一条已生成好的文本落进会话；渠道选择与只投递一次由
 * companion-presence 的投递服务保证。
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

  await target.sessionStore.save(appendMessage(session, message, createdAt));
}
