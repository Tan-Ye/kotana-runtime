/**
 * 活动会话指针持久化端口。
 *
 * 会话文件本身是共享的，但「当前在用哪一条会话」需要跨入口共享。
 * 该端口只保存一个指向已有会话的 ID，不复制会话内容，也不参与消息存储。
 */
export interface ActiveSessionStore {
  /** 读取当前活动会话 ID；没有指针时返回 null。 */
  read(): Promise<string | null>;

  /** 写入活动会话 ID；传 null 表示清除指针。 */
  write(sessionId: string | null): Promise<void>;
}
