/** 数据目录里一个实际文件。 */
export interface DataFileEntry {
  /** 相对数据目录的 POSIX 路径。 */
  readonly path: string;
  readonly size: number;
}

/**
 * 数据目录访问端口。
 *
 * 所有路径都是相对数据目录的 POSIX 路径；实现必须拒绝越界路径（绝对路径、
 * `..` 与符号链接），保证备份与清除只作用于 Kotana 自己的数据。
 */
export interface DataDirectory {
  /** 递归列出给定根路径下的文件；根可以是文件或目录。 */
  listFiles(roots: readonly string[]): Promise<readonly DataFileEntry[]>;
  /** 判断一个条目（文件或目录）是否存在。 */
  exists(relativePath: string): Promise<boolean>;
  /** 读取一个文件的原始字节。 */
  readFile(relativePath: string): Promise<Buffer>;
  /** 覆盖写入一个文件，自动创建父目录。 */
  writeFile(relativePath: string, content: Buffer): Promise<void>;
  /** 追加写入一个文件，自动创建父目录。 */
  appendFile(relativePath: string, content: Buffer): Promise<void>;
  /** 删除文件或整个目录；不存在时视为成功。 */
  clear(relativePath: string): Promise<void>;
}
