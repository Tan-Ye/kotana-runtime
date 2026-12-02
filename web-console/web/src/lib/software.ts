import type { SoftwareScanItem, SoftwareScanResult } from "./types";

/** 可调用软件的判定：已安装、可调用且连接测试没有失败。 */
export function isCallable(item: SoftwareScanItem): boolean {
  return item.available && item.callable && item.connection?.status !== "failed";
}

/** 从扫描结果里筛出可调用软件。 */
export function callableItems(
  software: SoftwareScanResult,
): readonly SoftwareScanItem[] {
  return software.items.filter(isCallable);
}

/** 软件调用方式的首选展示。 */
export function softwareMethod(item: SoftwareScanItem): string {
  return item.methods[0] ?? item.callableVia ?? item.command ?? "未收录";
}
