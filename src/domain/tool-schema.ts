/** 当前工具调度器支持的基础 JSON Schema 类型。 */
export type SupportedToolSchemaType =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "object"
  | "array"
  | "null";

/**
 * 校验工具参数 Schema 的结构。
 * 注册工具时调用，避免把格式错误的 Schema 放进技能注册表。
 */
export function validateToolSchema(
  schema: unknown,
): string | null {
  if (!isRecord(schema)) {
    return "工具参数 Schema 必须是对象";
  }

  if (
    schema.type !== undefined &&
    (typeof schema.type !== "string" || schema.type !== "object")
  ) {
    return "工具参数 Schema 的顶层 type 必须是 object";
  }

  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) {
      return "工具参数 Schema 的 required 必须是字符串数组";
    }

    const requiredNames = new Set<string>();

    for (const field of schema.required) {
      if (typeof field !== "string" || !field.trim()) {
        return "工具参数 Schema 的 required 必须是非空字符串数组";
      }

      if (requiredNames.has(field)) {
        return `工具参数 Schema 的 required 存在重复字段：${field}`;
      }

      requiredNames.add(field);
    }
  }

  if (schema.properties !== undefined) {
    if (!isRecord(schema.properties)) {
      return "工具参数 Schema 的 properties 必须是对象";
    }

    for (const [name, propertySchema] of Object.entries(schema.properties)) {
      const error = validatePropertySchema(propertySchema, name);

      if (error) {
        return error;
      }
    }
  }

  if (
    schema.additionalProperties !== undefined &&
    typeof schema.additionalProperties !== "boolean"
  ) {
    return "工具参数 Schema 的 additionalProperties 必须是布尔值";
  }

  return null;
}

/** 校验单个工具参数的基础 Schema。 */
function validatePropertySchema(
  schema: unknown,
  propertyName: string,
): string | null {
  if (!isRecord(schema)) {
    return `参数 Schema 无效：${propertyName}`;
  }

  if (schema.type !== undefined) {
    if (
      typeof schema.type !== "string" ||
      !isSupportedType(schema.type)
    ) {
      return `参数 Schema 类型无效：${propertyName}`;
    }
  }

  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
      return `参数 Schema 的 enum 无效：${propertyName}`;
    }
  }

  return null;
}

/** 判断 Schema 类型是否在当前阶段的支持范围内。 */
function isSupportedType(value: string): value is SupportedToolSchemaType {
  return (
    value === "string" ||
    value === "number" ||
    value === "integer" ||
    value === "boolean" ||
    value === "object" ||
    value === "array" ||
    value === "null"
  );
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
