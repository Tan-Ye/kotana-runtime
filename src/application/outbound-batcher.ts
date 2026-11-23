/** 出站合并器的配置。 */
export interface OutboundBatcherOptions {
  /** 两次发送之间的最小间隔（毫秒），缺省 1200。 */
  readonly minIntervalMs?: number;
  /** 单条消息的最大长度，超过后强制切分，缺省 180。 */
  readonly maxLength?: number;
  /** 可以作为断句点的字符，缺省中英文常用标点与换行。 */
  readonly boundaries?: readonly string[];
  /** 少于这个长度的片段先攒着，缺省 8 个字符。 */
  readonly minLength?: number;
}

const DEFAULT_BOUNDARIES = [
  "\n",
  "。",
  "！",
  "？",
  "；",
  "…",
  "，",
  ".",
  "!",
  "?",
  ";",
  ",",
];

/**
 * 把流式的文本增量攒成适合发到 IM 的整段消息。
 *
 * 直接逐 token 往渠道发会被限流、刷屏；这里的做法是：
 * 1. 遇到断句符且距上次发送超过 `minIntervalMs` 就发一段；
 * 2. 攒到 `maxLength` 就强制切（优先在空白处切）；
 * 3. 流结束时用 `flush()` 把剩余的文字发完。
 *
 * 这个类不碰网络，时间也由调用方传入，方便单测。
 */
export class OutboundBatcher {
  private buffer = "";
  private lastEmitAt = 0;

  private readonly minIntervalMs: number;
  private readonly maxLength: number;
  private readonly boundaries: readonly string[];
  private readonly minLength: number;

  constructor(options: OutboundBatcherOptions = {}) {
    this.minIntervalMs = options.minIntervalMs ?? 1_200;
    this.maxLength = options.maxLength ?? 180;
    this.boundaries = options.boundaries ?? DEFAULT_BOUNDARIES;
    this.minLength = options.minLength ?? 8;
  }

  /** 追加一段流式增量。 */
  push(delta: string): void {
    if (!delta) return;
    this.buffer += delta;
  }

  /** 当前还没发出去的文字。 */
  get buffered(): string {
    return this.buffer;
  }

  /**
   * 取出此刻可以发送的批次；没有到时机时返回空数组。
   */
  takeReady(now: Date = new Date()): readonly string[] {
    const chunks: string[] = [];

    for (;;) {
      if (this.buffer.length === 0) break;
      if (now.getTime() - this.lastEmitAt < this.minIntervalMs) break;

      const cut = this.findCut();
      if (cut <= 0) break;

      chunks.push(this.buffer.slice(0, cut).trim());
      this.buffer = this.buffer.slice(cut);
      this.lastEmitAt = now.getTime();
    }

    return chunks.filter((chunk) => chunk.length > 0);
  }

  /** 流结束时把剩下的内容全部取走（必要时按 maxLength 切块）。 */
  flush(): readonly string[] {
    const chunks: string[] = [];

    while (this.buffer.trim().length > 0) {
      const cut = Math.min(this.buffer.length, this.maxLength);
      chunks.push(this.buffer.slice(0, cut).trim());
      this.buffer = this.buffer.slice(cut);
    }

    this.buffer = "";
    return chunks.filter((chunk) => chunk.length > 0);
  }

  /** 找一个可以下刀的位置；返回 0 表示还不到发的时候。 */
  private findCut(): number {
    if (this.buffer.length >= this.maxLength) {
      return this.softCut(this.maxLength);
    }

    // 从后往前找最后一个断句符，保证发出的是一句完整的话。
    let cut = 0;
    for (const mark of this.boundaries) {
      const index = this.buffer.lastIndexOf(mark);
      if (index >= 0) cut = Math.max(cut, index + mark.length);
    }

    // 太短的片段先攒着，避免「嗯。」这种半句频繁打扰；
    // 流结束时由 flush() 兜底把最后一句发出去。
    if (cut < this.minLength) return 0;
    return cut;
  }

  /** 在指定位置附近找空白，找不到就硬切。 */
  private softCut(limit: number): number {
    const head = this.buffer.slice(0, limit);
    const space = Math.max(head.lastIndexOf(" "), head.lastIndexOf("\n"));
    return space > limit * 0.6 ? space + 1 : limit;
  }
}
