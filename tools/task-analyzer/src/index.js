import { analyzeTask } from "./analyze.js";

/**
 * 派活文字分析的库 API。
 *
 * 调用方通过 `new TaskAnalyzer()` 创建实例后调用 `analyze()`；进程入口在
 * `./entry`（src/main.js），两者共享同一套规则实现。导入本模块不会读取 stdin
 * 或执行分析。
 */
export class TaskAnalyzer {
  /**
   * 分析一段派活文本。
   *
   * @param {string} text 任务文本。
   * @param {{ now?: () => string }} [options] 测试可注入当前时间。
   * @returns {ReturnType<typeof analyzeTask>} 结构化分析结果。
   */
  analyze(text, options = {}) {
    return analyzeTask(text, options);
  }
}
