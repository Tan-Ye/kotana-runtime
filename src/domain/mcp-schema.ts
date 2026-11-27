/**
 * 把 MCP 服务端声明的 JSON Schema 降级成 Kotana 工具调度器能校验的结构。
 *
 * 调度器当前只接受顶层 `type: "object"`，并且只检查顶层属性的
 * `type` / `enum`。真实 MCP 服务端常用 `anyOf` / `oneOf` / `$ref`，
 * 这些结构无法被现有校验器理解，因此统一降级为宽松对象：
 * 保留 required 和能识别的属性类型，其余交还给服务端校验。
 */

/** 顶层兜底 Schema：任意对象都通过。 */
const LOOSE_OBJECT_SCHEMA: Readonly<Record<string, unknown>> = {
  type: "object",
  properties: {},
  additionalProperties: true,
};

/** 当前调度器支持的属性类型。 */
const SUPPORTED_TYPES = new Set([
  "string",
  "number",
  "integer",
  "boolean",
  "object",
  "array",
  "null",
]);

/** 组合关键字；出现时无法用当前校验器表达。 */
const COMBINATION_KEYS = ["$ref", "anyOf", "oneOf", "allOf"] as const;

/** 规范化一个 MCP 工具输入 Schema。 */
export function normalizeMcpToolSchema(
  schema: unknown,
): Readonly<Record<string, unknown>> {
  if (!isRecord(schema)) {
    return LOOSE_OBJECT_SCHEMA;
  }

  const rawProperties = isRecord(schema.properties) ? schema.properties : {};
  const properties: Record<string, unknown> = {};

  for (const [name, propertySchema] of Object.entries(rawProperties)) {
    properties[name] = sanitizePropertySchema(propertySchema);
  }

  const required = Array.isArray(schema.required)
    ? schema.required.filter(
        (field): field is string =>
          typeof field === "string" &&
          Boolean(field.trim()) &&
          Object.prototype.hasOwnProperty.call(properties, field),
      )
    : [];

  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
    // 服务端的真实参数可能带 $defs 或组合结构，这里不再禁止额外字段。
    additionalProperties: true,
  };
}

/**
 * 清理单个属性的 Schema。
 *
 * 组合结构或引用一律视为「任意值」，但仍保留能识别的 enum，
 * 让模型至少不会被错误的类型限制卡住。
 */
function sanitizePropertySchema(schema: unknown): Readonly<Record<string, unknown>> {
  if (!isRecord(schema)) {
    return {};
  }

  const hasCombination = COMBINATION_KEYS.some((key) => schema[key] !== undefined);
  const type = normalizeType(schema.type, hasCombination);
  const enumValues = normalizeEnum(schema.enum);
  const description =
    typeof schema.description === "string" && schema.description.trim()
      ? schema.description.trim()
      : undefined;

  return {
    ...(type === undefined ? {} : { type }),
    ...(enumValues === undefined ? {} : { enum: enumValues }),
    ...(description === undefined ? {} : { description }),
  };
}

/** 只保留单个受支持的类型；数组类型和组合结构一律放开。 */
function normalizeType(
  value: unknown,
  hasCombination: boolean,
): string | undefined {
  if (hasCombination || typeof value !== "string") {
    return undefined;
  }

  return SUPPORTED_TYPES.has(value) ? value : undefined;
}

/** 只保留由基础类型组成的非空 enum。 */
function normalizeEnum(value: unknown): readonly unknown[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }

  const allowed = value.every((item) => {
    const type = typeof item;
    return type === "string" || type === "number" || type === "boolean" || item === null;
  });

  return allowed ? value : undefined;
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
