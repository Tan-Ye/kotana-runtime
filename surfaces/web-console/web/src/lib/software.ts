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

/** 按关键词过滤软件列表（匹配名称、发布者、能力、调用方式与替代方案）。 */
export function filterSoftwareItems(
  items: readonly SoftwareScanItem[],
  query: string,
): readonly SoftwareScanItem[] {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return items;

  return items.filter((item) => {
    const haystack = [
      item.name,
      item.publisher ?? "",
      item.capabilities.join(" "),
      softwareMethod(item),
      item.alternatives.join(" "),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(keyword);
  });
}
