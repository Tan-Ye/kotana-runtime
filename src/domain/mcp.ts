import type { Mode } from "./mode.js";
import {
  isToolPermission,
  type ToolPermission,
} from "./tool-permission.js";

/**
 * MCP 服务器配置与工具描述。
 *
 * 这里的类型不依赖任何传输实现：stdio 和 HTTP 共用同一份配置结构，
 * 具体连接方式由适配器按 `transport.kind` 决定。
 */

/** MCP 服务器支持的传输方式。 */
export type McpTransportKind = "stdio" | "http";

/** stdio 传输：由 Kotana 拉起子进程，用逐行 JSON 通信。 */
export interface McpStdioTransportConfig {
  /** 传输类型。 */
  readonly kind: "stdio";
  /** 要执行的命令。 */
  readonly command: string;
  /** 命令参数。 */
  readonly args?: readonly string[];
  /** 追加到子进程环境变量上的键值。 */
  readonly env?: Readonly<Record<string, string>>;
  /** 子进程工作目录。 */
  readonly cwd?: string;
}

/** HTTP 传输：直接访问远端或本机的 MCP 端点。 */
export interface McpHttpTransportConfig {
  /** 传输类型。 */
  readonly kind: "http";
  /** MCP 端点地址，必须是 http(s) URL。 */
  readonly url: string;
  /** 附加请求头，例如 Authorization。 */
  readonly headers?: Readonly<Record<string, string>>;
}

/** 一种 MCP 传输配置。 */
export type McpTransportConfig =
  | McpStdioTransportConfig
  | McpHttpTransportConfig;

/** 一个 MCP 服务器的完整配置。 */
export interface McpServerConfig {
  /** 服务器稳定标识，用于生成工具名前缀，只能使用字母数字下划线连字符。 */
  readonly id: string;
  /** 是否在启动时自动连接。 */
  readonly enabled: boolean;
  /** 传输配置。 */
  readonly transport: McpTransportConfig;
  /**
   * 服务器级白名单：只有所需权限全部被它覆盖的工具才会注册给模型。
   * 缺省只允许 safe，避免默认把本地进程或网络能力暴露给模型。
   */
  readonly allowedPermissions: readonly ToolPermission[];
  /** 单次 MCP 请求超时时间，单位为毫秒。 */
  readonly timeoutMs?: number;
  /** 这个服务器提供的工具在哪些模式下生效；缺省表示全部模式。 */
  readonly modes?: readonly Mode[];
}

/** MCP 服务端声明的一个工具。 */
export interface McpToolInfo {
  /** 服务端工具名。 */
  readonly name: string;
  /** 工具说明。 */
  readonly description?: string;
  /** 工具输入参数的 JSON Schema。 */
  readonly inputSchema: Readonly<Record<string, unknown>>;
  /** 服务端声明工具是否只读。 */
  readonly readOnly?: boolean;
  /** 服务端声明工具是否具有破坏性。 */
  readonly destructive?: boolean;
}

/** MCP tools/call 返回的一条内容。 */
export interface McpContentItem {
  /** 内容类型，常见值是 text。 */
  readonly type?: string;
  /** 文本内容。 */
  readonly text?: string;
  /** 其它服务端自定义字段原样保留。 */
  readonly [key: string]: unknown;
}

/** MCP tools/call 的原始结果。 */
export interface McpCallToolResult {
  /** 内容列表。 */
  readonly content?: readonly McpContentItem[];
  /** 结构化结果，部分服务端会直接返回对象。 */
  readonly structuredContent?: unknown;
  /** 服务端是否把这次调用标记为失败。 */
  readonly isError?: boolean;
  /** 其它服务端自定义字段原样保留。 */
  readonly [key: string]: unknown;
}

/** MCP 服务器 id 的允许格式。 */
const MCP_SERVER_ID_PATTERN = /^[a-zA-Z0-9_-]{1,32}$/;

/** 服务器 id 的最大长度。 */
const MAX_SERVER_ID_LENGTH = 32;

/** 是否是一个合法的 MCP 服务器 id。 */
export function isValidMcpServerId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_SERVER_ID_LENGTH &&
    MCP_SERVER_ID_PATTERN.test(value)
  );
}

/**
 * 校验并规范化一份 MCP 服务器配置列表。
 *
 * 配置由用户直接编辑，因此所有约束集中在这里：
 * 存储层和设置面板只负责搬运，不各自猜测默认值。
 */
export function normalizeMcpServerConfigs(
  value: unknown,
): readonly McpServerConfig[] {
  if (!Array.isArray(value)) {
    throw new Error("MCP 配置必须是一个服务器数组");
  }

  const seen = new Set<string>();
  const servers: McpServerConfig[] = [];

  value.forEach((item, index) => {
    const record = asRecord(item);

    if (!record) {
      throw new Error(`MCP 配置第 ${index + 1} 项不是对象`);
    }

    const id = typeof record.id === "string" ? record.id.trim() : "";

    if (!isValidMcpServerId(id)) {
      throw new Error(
        `MCP 服务器 id 无效：${id || "(空)"}；只能使用 1-${MAX_SERVER_ID_LENGTH} 位字母、数字、下划线或连字符`,
      );
    }

    if (seen.has(id)) {
      throw new Error(`MCP 服务器 id 重复：${id}`);
    }
    seen.add(id);

    servers.push({
      id,
      enabled: record.enabled === undefined ? true : record.enabled === true,
      transport: normalizeTransport(record.transport, id),
      allowedPermissions: normalizePermissions(record.allowedPermissions, id),
      ...(record.timeoutMs === undefined
        ? {}
        : { timeoutMs: normalizeTimeout(record.timeoutMs, id) }),
      ...(record.modes === undefined
        ? {}
        : { modes: normalizeModes(record.modes, id) }),
    });
  });

  return servers;
}

/**
 * 解析设置面板里可能出现的三种配置形态：
 * - Kotana 原生服务器数组；
 * - `{ servers: [...] }` 包装；
 * - 其它 MCP 客户端常用的 `{ mcpServers: { id: {...} } }` 映射。
 */
export function parseMcpServerConfigInput(
  value: unknown,
): readonly McpServerConfig[] {
  if (Array.isArray(value)) {
    return normalizeMcpServerConfigs(value);
  }

  const record = asRecord(value);

  if (!record) {
    throw new Error("MCP 配置必须是 JSON 对象或服务器数组");
  }

  if (Array.isArray(record.servers)) {
    return normalizeMcpServerConfigs(record.servers);
  }

  const map = asRecord(record.mcpServers);

  if (!map) {
    throw new Error(
      "MCP 配置需要是服务器数组、包含 servers 数组，或使用 mcpServers 映射",
    );
  }

  return normalizeMcpServerConfigs(convertMcpServersMap(map));
}

/**
 * 把标准 `mcpServers` 映射转成 Kotana 的服务器数组。
 *
 * 这里只做结构搬运，字段校验仍交给 normalizeMcpServerConfigs；
 * `command` 允许像 `pnpm dlx` 一样把前几个参数写在一起，读取时自动拆开。
 */
function convertMcpServersMap(
  map: Readonly<Record<string, unknown>>,
): unknown[] {
  return Object.entries(map).map(([id, value]) => {
    const record = asRecord(value) ?? {};
    const command = typeof record.command === "string" ? record.command.trim() : "";
    const url = typeof record.url === "string" ? record.url.trim() : "";
    const base = {
      id,
      // 标准配置用 disabled 标记停用；额外兼容 enabled: false。
      enabled: record.disabled === true ? false : record.enabled !== false,
      ...(record.allowedPermissions === undefined
        ? {}
        : { allowedPermissions: record.allowedPermissions }),
      ...(record.timeoutMs === undefined ? {} : { timeoutMs: record.timeoutMs }),
      ...(record.modes === undefined ? {} : { modes: record.modes }),
    };

    if (command) {
      const [executable, ...inlineArgs] = splitCommandLine(command);
      const args = [
        ...inlineArgs,
        ...(Array.isArray(record.args) ? record.args : []),
      ];

      return {
        ...base,
        transport: {
          kind: "stdio",
          command: executable ?? command,
          ...(args.length > 0 ? { args } : {}),
          ...(record.env === undefined ? {} : { env: record.env }),
          ...(record.cwd === undefined ? {} : { cwd: record.cwd }),
        },
      };
    }

    if (url) {
      return {
        ...base,
        transport: {
          kind: "http",
          url,
          ...(record.headers === undefined ? {} : { headers: record.headers }),
        },
      };
    }

    // 缺 command/url 时保留原 transport，让校验层给出明确错误。
    return { ...base, transport: record.transport };
  });
}

/** 按空白切分命令，支持用引号包住带空格的路径。 */
function splitCommandLine(value: string): string[] {
  const tokens: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(value)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? "");
  }

  return tokens;
}

/** 校验传输配置。 */
function normalizeTransport(
  value: unknown,
  serverId: string,
): McpTransportConfig {
  const record = asRecord(value);

  if (!record) {
    throw new Error(`MCP 服务器 ${serverId} 缺少 transport 配置`);
  }

  if (record.kind === "stdio") {
    const command = typeof record.command === "string" ? record.command.trim() : "";

    if (!command) {
      throw new Error(`MCP 服务器 ${serverId} 的 command 不能为空`);
    }

    return {
      kind: "stdio",
      command,
      ...(record.args === undefined
        ? {}
        : { args: normalizeStringArray(record.args, serverId, "args") }),
      ...(record.env === undefined
        ? {}
        : { env: normalizeStringRecord(record.env, serverId, "env") }),
      ...(typeof record.cwd === "string" && record.cwd.trim()
        ? { cwd: record.cwd.trim() }
        : {}),
    };
  }

  if (record.kind === "http") {
    const url = typeof record.url === "string" ? record.url.trim() : "";

    if (!/^https?:\/\//i.test(url)) {
      throw new Error(`MCP 服务器 ${serverId} 的 url 必须是 http(s) 地址`);
    }

    return {
      kind: "http",
      url,
      ...(record.headers === undefined
        ? {}
        : { headers: normalizeStringRecord(record.headers, serverId, "headers") }),
    };
  }

  throw new Error(
    `MCP 服务器 ${serverId} 的 transport.kind 必须是 "stdio" 或 "http"`,
  );
}

/** 校验权限白名单；缺省只允许 safe。 */
function normalizePermissions(
  value: unknown,
  serverId: string,
): readonly ToolPermission[] {
  if (value === undefined) {
    return ["safe"];
  }

  if (!Array.isArray(value)) {
    throw new Error(`MCP 服务器 ${serverId} 的 allowedPermissions 必须是数组`);
  }

  const permissions = [...new Set(value)];

  for (const permission of permissions) {
    if (!isToolPermission(permission)) {
      throw new Error(
        `MCP 服务器 ${serverId} 的 allowedPermissions 包含未知权限：${String(permission)}`,
      );
    }
  }

  return permissions;
}

/** 校验超时时间。 */
function normalizeTimeout(value: unknown, serverId: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(`MCP 服务器 ${serverId} 的 timeoutMs 必须是正整数毫秒`);
  }

  return value;
}

/** 校验模式列表。 */
function normalizeModes(value: unknown, serverId: string): readonly Mode[] {
  if (!Array.isArray(value)) {
    throw new Error(`MCP 服务器 ${serverId} 的 modes 必须是数组`);
  }

  const modes: Mode[] = [];

  for (const mode of value) {
    if (mode !== "leisure" && mode !== "work") {
      throw new Error(`MCP 服务器 ${serverId} 的 modes 包含未知模式：${String(mode)}`);
    }

    if (!modes.includes(mode)) {
      modes.push(mode);
    }
  }

  return modes;
}

/** 校验字符串数组。 */
function normalizeStringArray(
  value: unknown,
  serverId: string,
  field: string,
): readonly string[] {
  if (!Array.isArray(value)) {
    throw new Error(`MCP 服务器 ${serverId} 的 ${field} 必须是字符串数组`);
  }

  return value.map((item, index) => {
    if (typeof item !== "string") {
      throw new Error(`MCP 服务器 ${serverId} 的 ${field}[${index}] 必须是字符串`);
    }

    return item;
  });
}

/** 校验字符串键值表。 */
function normalizeStringRecord(
  value: unknown,
  serverId: string,
  field: string,
): Readonly<Record<string, string>> {
  const record = asRecord(value);

  if (!record) {
    throw new Error(`MCP 服务器 ${serverId} 的 ${field} 必须是对象`);
  }

  const result: Record<string, string> = {};

  for (const [key, item] of Object.entries(record)) {
    if (typeof item !== "string") {
      throw new Error(`MCP 服务器 ${serverId} 的 ${field}.${key} 必须是字符串`);
    }

    result[key] = item;
  }

  return result;
}

/**
 * 计算一个 MCP 工具需要的能力。
 *
 * 只有服务端明确声明只读时才视为 safe；否则至少需要进程或网络能力，
 * 声明了破坏性再追加写文件能力，交给服务器级白名单裁决。
 */
export function resolveMcpToolPermissions(
  tool: McpToolInfo,
  kind: McpTransportKind,
): readonly ToolPermission[] {
  if (tool.readOnly === true) {
    return ["safe"];
  }

  const permissions: ToolPermission[] = [
    "safe",
    kind === "http" ? "network" : "process",
  ];

  if (tool.destructive === true) {
    permissions.push("filesystem.write");
  }

  return permissions;
}

/** 从 tools/call 结果里提取可读文本。 */
export function mcpResultText(result: McpCallToolResult): string {
  const parts: string[] = [];

  for (const item of result.content ?? []) {
    if (typeof item.text === "string" && item.text.trim()) {
      parts.push(item.text);
    }
  }

  if (parts.length === 0 && result.structuredContent !== undefined) {
    try {
      parts.push(JSON.stringify(result.structuredContent));
    } catch {
      // 无法序列化的结构化结果直接忽略，避免吞掉整个调用。
    }
  }

  return parts.join("\n").trim();
}

/** 判断未知值是否为普通对象。 */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
