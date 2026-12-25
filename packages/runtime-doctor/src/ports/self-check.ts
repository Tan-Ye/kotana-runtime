/**
 * 自检端口。
 *
 * 自检服务只依赖这些端口；文件、网络与存储实现都在适配器里。
 */
import type {
  ProbeResult,
  SelfCheckEnvironment,
  SelfCheckResult,
} from "../domain/self-check.js";

/** 动态探针；每项返回可读结论。 */
export interface SelfCheckProbes {
  /** 数据目录可创建、可写入。 */
  dataDirWritable(dataDir: string): Promise<ProbeResult>;
  /** 本机回环端口可绑定。 */
  controlPort(): Promise<ProbeResult>;
  /** 模型目录可访问。 */
  modelDirAccessible(
    modelDir: string,
    configured: boolean,
  ): Promise<ProbeResult>;
  /** 数据目录所在磁盘剩余空间。 */
  diskFree(dataDir: string): Promise<ProbeResult>;
}

/** 自检环境提供者；由宿主装配层注入真实版本与 agent 状态。 */
export interface SelfCheckEnvironmentProvider {
  (): Promise<SelfCheckEnvironment> | SelfCheckEnvironment;
}

/** 最近一次自检结果的持久化。 */
export interface SelfCheckStore {
  read(): Promise<SelfCheckResult | null>;
  write(result: SelfCheckResult): Promise<void>;
}
