/**
 * 诊断包端口。
 *
 * 用例只处理路径、时间范围与 Bytes；文件系统细节由适配器负责。
 * 所有路径都相对于数据目录，适配器应拒绝逃逸出数据目录的路径。
 */
import type { DiagnosticsEnvironment } from "../domain/diagnostics.js";

/** 读取结果。 */
export interface DiagnosticsReadResult {
  /** 文件不存在时返回 null。 */
  readonly content: Buffer | null;
  /** 文件修改时间（毫秒）；不存在时为 0。 */
  readonly mtimeMs: number;
}

/** 诊断包文件端口。 */
export interface DiagnosticsIo {
  /** 读取数据目录下的相对路径。 */
  read(relativePath: string): Promise<DiagnosticsReadResult>;
  /** 列出数据目录下某个子目录中的文件名；目录不存在时返回空数组。 */
  list(relativeDir: string): Promise<readonly string[]>;
  /** 写入数据目录下的相对路径；自动创建父目录。 */
  write(relativePath: string, content: Uint8Array): Promise<void>;
  /** 把相对路径解析成绝对路径，供界面展示。 */
  resolve(relativePath: string): string;
}

/** 诊断环境提供者。 */
export interface DiagnosticsEnvironmentProvider {
  (): Promise<DiagnosticsEnvironment> | DiagnosticsEnvironment;
}

/** 健康快照提供者；默认读取最近一次自检结果。 */
export interface DiagnosticsHealthProvider {
  (): Promise<unknown> | unknown;
}
