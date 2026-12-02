// butler 的唯一公共入口：Butler 类。
// 数据由 BehaviorCollector 的 query/stats 接口提供，butler 只负责事件语义化与分析。
import {
  resolveCollectorCommand,
  resolveDataDir,
  queryEvents as queryCollectorEvents,
  collectorStats as readCollectorStats,
} from './collector-client.js';
import { buildTimeline } from './timeline.js';
import { analyzeRange } from './analyzers/range.js';
import { analyzeDaily } from './analyzers/daily.js';
import { formatRange, formatDaily } from './report/text.js';

/**
 * 构造函数是唯一入口。构造时显式传入采集器绝对路径并完成校验；
 * 所有 API 都通过实例调用，不提供函数导出或静态方法。
 */
export class Butler {
  constructor({ collector, dataDir } = {}) {
    this._command = resolveCollectorCommand(collector);
    this._dataDir = resolveDataDir(dataDir);
  }

  async queryEvents(from, to, { kinds = null, app = null } = {}) {
    return queryCollectorEvents(from, to, { command: this._command, dataDir: this._dataDir, kinds, app });
  }

  async collectorStats() {
    return readCollectorStats({ command: this._command, dataDir: this._dataDir });
  }

  buildTimeline(events, range) {
    return buildTimeline(events, range);
  }

  analyzeRange(timeline, options) {
    return analyzeRange(timeline, options);
  }

  analyzeDaily(timeline) {
    return analyzeDaily(timeline);
  }

  formatRange(result, options) {
    return formatRange(result, options);
  }

  formatDaily(result, options) {
    return formatDaily(result, options);
  }
}
