/**
 * 桌宠版本号处理。
 *
 * 只做纯字符串比较，不读取文件、不访问网络；版本检测、在线更新和构建脚本
 * 都复用同一套规则，避免本地与生产环境对“是否更新”判断不一致。
 */

/** 严格的桌宠版本号格式（禁止路径分隔符与 `..`，防止路径穿越）。 */
const SAFE_PET_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;

/** 判断规范化后的版本号是否安全且合法。 */
export function isValidPetVersion(value: string): boolean {
  const normalized = normalizePetVersion(value);
  return (
    normalized.length > 0 &&
    normalized.length <= 64 &&
    !normalized.includes("..") &&
    SAFE_PET_VERSION_PATTERN.test(normalized)
  );
}

/** 去掉版本号前缀的 `v` 和首尾空白。 */
export function normalizePetVersion(value: string): string {
  return value.trim().replace(/^v/u, "");
}

/**
 * 比较两个版本号。
 *
 * 返回负数表示 left 更旧，0 表示相同，正数表示 left 更新。
 * 支持 `0.4.9` 与 `0.4.9-beta.1` 这类常见格式；预发布版本小于同号正式版。
 */
export function comparePetVersions(left: string, right: string): number {
  const parse = (value: string): { core: number[]; pre: string[] } => {
    const normalized = normalizePetVersion(value);
    const [coreText = "", preText = ""] = normalized.split("-", 2);
    const core = coreText.split(".").map((part) => Number.parseInt(part, 10) || 0);
    const pre = preText ? preText.split(".") : [];
    return { core, pre };
  };

  const a = parse(left);
  const b = parse(right);
  const length = Math.max(a.core.length, b.core.length);

  for (let index = 0; index < length; index += 1) {
    const difference = (a.core[index] ?? 0) - (b.core[index] ?? 0);
    if (difference !== 0) return difference;
  }

  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;

  const preLength = Math.max(a.pre.length, b.pre.length);
  for (let index = 0; index < preLength; index += 1) {
    const leftPart = a.pre[index];
    const rightPart = b.pre[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;

    const leftNumber = /^\d+$/u.test(leftPart) ? Number(leftPart) : undefined;
    const rightNumber = /^\d+$/u.test(rightPart) ? Number(rightPart) : undefined;
    if (leftNumber !== undefined && rightNumber !== undefined) {
      return leftNumber - rightNumber;
    }
    return leftPart < rightPart ? -1 : 1;
  }

  return 0;
}

/** 判断 candidate 是否比 current 更新。 */
export function isPetVersionNewer(candidate: string, current: string): boolean {
  return comparePetVersions(candidate, current) > 0;
}
