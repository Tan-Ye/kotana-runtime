/** 目录里的一个普通文件。 */
export interface WatchDirectoryEntry {
  readonly name: string;
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
  /** ISO 时间；模板里的 {{modifiedAt}} 使用。 */
  readonly modifiedAt: string;
}

/**
 * 监听与文件读取端口。
 *
 * 判断「文件是否稳定」需要重复读取元数据；指纹由内容计算，
 * 这样同一份内容换个文件名复制进来也不会重复派活。
 */
export interface WatchFileSystem {
  /** 列出目录里的普通文件；目录不可访问时抛错。 */
  listFiles(directory: string): Promise<readonly WatchDirectoryEntry[]>;
  /** 读取单个文件元数据；文件不存在时返回 null。 */
  stat(filePath: string): Promise<WatchDirectoryEntry | null>;
  /** 计算文件内容指纹。 */
  fingerprint(filePath: string): Promise<string>;
  /** 监听目录变化；返回停止监听的函数。 */
  watch(
    directory: string,
    listener: () => void,
    onError?: (error: unknown) => void,
  ): Promise<() => void>;
}
