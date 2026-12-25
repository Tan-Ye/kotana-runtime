/** 已处理文件指纹的持久化状态。 */
export interface WatchState {
  readonly schemaVersion: 1;
  /** 指纹 → 首次处理时间。 */
  readonly processed: Readonly<Record<string, string>>;
}

/** 空状态。 */
export const EMPTY_WATCH_STATE: WatchState = {
  schemaVersion: 1,
  processed: {},
};

/** 文件去重状态的持久化端口。 */
export interface WatchStateStore {
  /** 读取状态；文件不存在时返回空状态。 */
  load(): Promise<WatchState>;
  /** 记录一个已经处理过的文件指纹。 */
  markProcessed(fingerprint: string, at: string): Promise<void>;
}
