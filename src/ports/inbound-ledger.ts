/** 一条已经处理过的入站消息。 */
export interface InboundLedgerEntry {
  /** 渠道标识，例如 `bilibili-danmaku`。 */
  readonly channel: string;
  /** 渠道侧的原始消息 id；没有 id 时由适配器自己生成稳定指纹。 */
  readonly messageId: string;
  /** 第一次见到这条消息的时间。 */
  readonly firstSeenAt: string;
}

/**
 * 入站消息去重台账。
 *
 * 平台会重推、重连、补发消息，同一个 `messageId` 可能到两次以上；
 * 没有台账就会重复回答、重复写记忆。这里的语义是「先来者赢」：
 * `remember` 第一次返回 true，之后返回 false。
 */
export interface InboundLedger {
  /**
   * 记下一条入站消息。
   * @returns 第一次见到返回 true，重复投递返回 false。
   */
  remember(
    channel: string,
    messageId: string,
    seenAt?: string,
  ): Promise<boolean>;

  /** 只读查询，供排障和测试使用。 */
  has(channel: string, messageId: string): Promise<boolean>;

  /** 清掉超过保留期的记录，返回删除条数。 */
  prune(retentionMs: number, now?: Date): Promise<number>;
}
