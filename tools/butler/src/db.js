// 采集器查询传输层的兼容入口。
// butler 不再打开 SQLite；这里保留文件名以减少外部 import 的破坏，实际实现位于 collector-client.js。
export { queryEvents, collectorStats } from './collector-client.js';
