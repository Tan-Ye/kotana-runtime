import { runServer } from "./server.js";

/**
 * QQ 渠道服务的类式库 API。
 *
 * 调用方通过 `new QqChannelServer(options)` 创建实例后调用 `start()`；进程入口
 * 在 `./entry`（src/main.js），两者共享同一套 stdio 协议实现。导入本模块不会
 * 建目录、连 QQ 或读取 stdin。
 */
export class QqChannelServer {
  /** @type {object} */
  #options;

  /**
   * @param {object} options 与 runServer 相同的启动参数。
   * @param {string} options.dataDir 本地数据目录（绝对路径）；工具只写这里。
   * @param {string} [options.outboxPath] 主动推送队列文件；必须在 dataDir 内。
   * @param {NodeJS.ReadableStream} [options.input] 协议输入流，默认 stdin。
   * @param {NodeJS.WritableStream} [options.output] 协议输出流，默认 stdout。
   * @param {(level: "warn" | "error", message: string) => void} [options.log] 诊断日志出口。
   * @param {(options: object) => object} [options.createChannel] 测试注入：创建渠道实例。
   */
  constructor(options) {
    this.#options = options;
  }

  /**
   * 启动 stdio 服务，直到输入流关闭或出错才返回。
   *
   * 启动时校验 `dataDir` 等基础配置；校验失败不会建目录或连接 QQ。
   *
   * @returns {Promise<void>}
   */
  async start() {
    await runServer(this.#options);
  }
}
