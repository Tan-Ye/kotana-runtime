/**
 * Kotana 个人空间（`<dataDir>/home/`）安全沙盒访问端口。
 */
import type {
  HomeSubdirectory,
  WritableHomeSubdirectory,
} from "../domain/life.js";

/** 个人空间内的单个文件元信息。 */
export interface HomeFileEntry {
  /** 相对 `<dataDir>/home/` 的 POSIX 路径（例如 `Notes/read-foo.md`）。 */
  readonly relativePath: string;
  readonly subdir: HomeSubdirectory;
  readonly name: string;
  readonly size: number;
  readonly modifiedAt: string;
}

/** 本地书籍条目。 */
export interface HomeBookEntry {
  readonly relativePath: string;
  readonly title: string;
  readonly size: number;
  readonly modifiedAt: string;
}

/** 分块读取书籍片段的结果。 */
export interface BookChunkResult {
  readonly relativePath: string;
  readonly title: string;
  readonly text: string;
  readonly startOffset: number;
  readonly nextOffset: number;
  readonly totalChars: number;
  readonly completed: boolean;
  readonly chapterHint: string | null;
}

/** 写入个人空间笔记/日记/作品的结果。 */
export interface WriteHomeFileResult {
  readonly relativePath: string;
  readonly bytesWritten: number;
  readonly appended: boolean;
}

/** 个人空间安全访问端口。 */
export interface HomeSpace {
  /** 幂等创建 8 个标准子目录（Diary/Books/Notes/Music/Pictures/Collection/Works/Projects）。 */
  ensureLayout(): Promise<void>;
  /** 列出全部或指定子目录下的文件元信息。 */
  listDirectory(subdir?: HomeSubdirectory): Promise<readonly HomeFileEntry[]>;
  /** 列出 `Books/` 下的 `.md` / `.txt` 可读文本书目。 */
  listBooks(): Promise<readonly HomeBookEntry[]>;
  /** 从指定字符偏移分块读取本地书籍真实片段（尽量对齐换行/句末）。 */
  readBookChunk(
    relativePath: string,
    offsetChars: number,
    maxChars: number,
  ): Promise<BookChunkResult>;
  /** 只读 `<dataDir>/home/` 内的文本文件。 */
  readTextFile(relativePath: string, maxChars?: number): Promise<string>;
  /** 写入或追加个人空间文件（非追加模式下遇同名自动递增版本后缀，不覆写旧作品）。 */
  writeNoteFile(input: {
    readonly subdir: WritableHomeSubdirectory;
    readonly fileName: string;
    readonly content: string;
    readonly append?: boolean;
  }): Promise<WriteHomeFileResult>;
}
