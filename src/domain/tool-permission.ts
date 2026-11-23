/** 工具可以声明的最小权限集合。 */
export const TOOL_PERMISSIONS = [
  "safe",
  "filesystem.read",
  "filesystem.write",
  "network",
  "process",
] as const;

/** 工具声明的能力权限。 */
export type ToolPermission = (typeof TOOL_PERMISSIONS)[number];

/** 默认工具只能使用不涉及外部副作用的安全能力。 */
export const DEFAULT_TOOL_PERMISSIONS: readonly ToolPermission[] = ["safe"];

/** 判断未知值是否为受支持的工具权限。 */
export function isToolPermission(value: unknown): value is ToolPermission {
  return typeof value === "string" && (TOOL_PERMISSIONS as readonly string[]).includes(value);
}

/** 返回工具的有效权限；未声明权限的工具只能使用安全能力。 */
export function getToolPermissions(
  permissions: readonly ToolPermission[] | undefined,
): readonly ToolPermission[] {
  return permissions === undefined ? DEFAULT_TOOL_PERMISSIONS : permissions;
}
