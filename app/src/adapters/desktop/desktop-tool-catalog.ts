/**
 * agent-desktop 桌面工具白名单。
 *
 * 只暴露完成「先观察、再操作、再确认」闭环所需的最小工具集，
 * 不把全部 75 个工具交给模型，避免选择困难和误用。
 * 参数名与 agent-desktop MCP 保持一致（snake_case），CLI 执行器负责
 * 转换成命令行参数。
 */
import type { DesktopToolDefinition } from "../../ports/desktop-tool-executor.js";

/** 白名单工具定义。 */
export const DESKTOP_TOOL_CATALOG: readonly DesktopToolDefinition[] = [
  {
    name: "desktop_list_windows",
    description:
      "列出当前可见的桌面窗口。开始操作前先用它确认目标应用和窗口；可按应用名过滤。",
    risk: "read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        app: {
          type: "string",
          description: "按应用名过滤；大小写不敏感，需精确匹配应用名。",
        },
        timeout_ms: {
          type: "integer",
          description: "枚举超时毫秒数，默认 5000。",
        },
      },
    },
  },
  {
    name: "desktop_snapshot",
    description:
      "读取应用窗口的无障碍树，返回带 ref 的结构化元素列表。操作前必须先用它或 desktop_find 找到目标；操作后重新 snapshot 确认结果。",
    risk: "read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        app: { type: "string", description: "按应用名过滤。" },
        window_id: {
          type: "string",
          description: "只读取指定窗口；窗口 id 来自 desktop_list_windows。",
        },
        interactive_only: {
          type: "boolean",
          description: "只返回可交互元素，适合大多数操作。",
        },
        compact: {
          type: "boolean",
          description: "压缩树结构，减少输出体积。",
        },
        skeleton: {
          type: "boolean",
          description: "只返回浅层概览，适合先看大型应用结构。",
        },
        max_depth: {
          type: "integer",
          description: "最大树深度，默认 10。",
        },
        root: {
          type: "string",
          description: "从某个 ref 开始读取子树。",
        },
        surface: {
          type: "string",
          description: "要读取的界面表面，默认 window。",
        },
        include_bounds: {
          type: "boolean",
          description: "包含元素坐标与尺寸。",
        },
        timeout_ms: {
          type: "integer",
          description: "观察超时毫秒数，默认 3000；Chromium 应用可调大。",
        },
      },
    },
  },
  {
    name: "desktop_find",
    description:
      "按角色、名称、值或文本搜索元素，比完整 snapshot 更省上下文。找到目标后使用返回的 ref。",
    risk: "read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        app: { type: "string", description: "按应用名过滤。" },
        window_id: { type: "string", description: "限定窗口 id。" },
        role: {
          type: "string",
          description: "无障碍角色，例如 button、textfield、checkbox。",
        },
        name: { type: "string", description: "按可访问名称或标签匹配。" },
        value: { type: "string", description: "按当前值匹配。" },
        text: {
          type: "string",
          description: "在名称、值、标题或描述中查找文本。",
        },
        description: { type: "string", description: "按可访问描述匹配。" },
        native_id: { type: "string", description: "按原生自动化 id 匹配。" },
        exact: { type: "boolean", description: "要求大小写不敏感精确匹配。" },
        root: { type: "string", description: "只在该 ref 子树内搜索。" },
        surface: { type: "string", description: "搜索的界面表面，默认 window。" },
        count: { type: "boolean", description: "只返回匹配数量。" },
        first: { type: "boolean", description: "只返回第一个匹配。" },
        last: { type: "boolean", description: "只返回最后一个匹配。" },
        nth: { type: "integer", description: "返回第 N 个匹配，从 0 开始。" },
        limit: {
          type: "integer",
          description: "最多返回多少个匹配，默认 50；0 表示全部。",
        },
        states: {
          type: "array",
          items: { type: "string" },
          description: "按状态过滤，可重复；追加 =true 或 =false。",
        },
        timeout_ms: { type: "integer", description: "遍历超时毫秒数，默认 5000。" },
      },
    },
  },
  {
    name: "desktop_get",
    description: "读取某个元素的属性：文本、值、标题、边界、角色或状态。",
    risk: "read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["ref_id"],
      properties: {
        ref_id: {
          type: "string",
          description: "来自 snapshot 的完整 ref，形如 @snapshot:eN。",
        },
        property: {
          type: "string",
          description: "属性名：text、value、title、bounds、role、states；默认 text。",
        },
      },
    },
  },
  {
    name: "desktop_click",
    description:
      "点击一个元素（无障碍 press 动作）。点击前必须确认 ref 属于最新快照；点击后重新观察确认结果。",
    risk: "write",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["ref_id"],
      properties: {
        ref_id: {
          type: "string",
          description: "来自最新 snapshot 的完整 ref，形如 @snapshot:eN。",
        },
        timeout_ms: {
          type: "integer",
          description: "等待元素可操作的最长时间，默认 5000。",
        },
      },
    },
  },
  {
    name: "desktop_set_value",
    description:
      "直接设置输入框、下拉框等元素的值。适合填写表单；写入前确认目标 ref 正确。",
    risk: "write",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["ref_id"],
      properties: {
        ref_id: {
          type: "string",
          description: "来自最新 snapshot 的完整 ref。",
        },
        value: { type: "string", description: "要设置的值。" },
        timeout_ms: {
          type: "integer",
          description: "等待元素可操作的最长时间，默认 5000。",
        },
      },
    },
  },
  {
    name: "desktop_press",
    description:
      "发送一个按键组合，例如 return、escape、tab、ctrl+c。只用于确认、切换焦点或关闭菜单等明确动作。",
    risk: "write",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["combo"],
      properties: {
        combo: {
          type: "string",
          description: "按键组合，例如 return、escape、tab、ctrl+c、shift+tab。",
        },
        app: { type: "string", description: "目标应用名；不聚焦窗口直接把键发给它。" },
        window_id: { type: "string", description: "目标窗口 id。" },
      },
    },
  },
  {
    name: "desktop_wait",
    description:
      "等待一段时间、元素出现、文本出现或窗口出现。用它替代盲目 sleep；超时后重新观察。",
    risk: "read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        ms: { type: "integer", description: "等待毫秒数。" },
        element: { type: "string", description: "等待该 ref 出现在树中。" },
        text: { type: "string", description: "等待应用中出现该文本。" },
        window: { type: "string", description: "等待该标题的窗口出现。" },
        event: {
          type: "string",
          description:
            "等待桌面事件：window-opened、window-closed、app-launched、app-terminated、focus-changed、surface-appeared、surface-dismissed。",
        },
        predicate: {
          type: "string",
          description: "元素等待条件：exists、enabled、visible、actionable、value。",
        },
        value: { type: "string", description: "predicate=value 时的期望值。" },
        action: {
          type: "string",
          description: "predicate=actionable 时检查的动作：click、type、set-value、clear。",
        },
        timeout: { type: "integer", description: "等待超时毫秒数，默认 30000。" },
        app: { type: "string", description: "限定应用。" },
        window_id: { type: "string", description: "限定窗口 id。" },
      },
    },
  },
  {
    name: "desktop_screenshot",
    description:
      "把应用窗口截图保存为 PNG 文件，并返回文件路径。截图可能包含隐私内容，只用于用户明确要求的场景。",
    risk: "read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["output_path"],
      properties: {
        output_path: {
          type: "string",
          description: "PNG 保存路径。Kotana 会自动填入数据目录下的截图路径。",
        },
        app: { type: "string", description: "按应用名过滤。" },
        window_id: { type: "string", description: "限定窗口 id。" },
        screen: {
          type: "integer",
          description: "按显示器序号截图；0 表示主显示器。",
        },
      },
    },
  },
];

/** 工具名到定义的映射，便于执行前查风险等级。 */
const TOOL_BY_NAME = new Map(
  DESKTOP_TOOL_CATALOG.map((tool) => [tool.name, tool] as const),
);

/** 按名称查白名单工具；不在白名单时返回 undefined。 */
export function findDesktopTool(
  name: string,
): DesktopToolDefinition | undefined {
  return TOOL_BY_NAME.get(name);
}

/** 判断工具是否在白名单内。 */
export function isAllowedDesktopTool(name: string): boolean {
  return TOOL_BY_NAME.has(name);
}

/** 永远不向 agent-desktop 传递的危险参数。 */
const BLOCKED_ARGUMENTS = new Set(["force"]);

/**
 * 清理模型给出的工具参数。
 *
 * press 的 force 会让 agent-desktop 放行危险快捷键，CLI 和 MCP
 * 两条路径都不接受这个参数；其余未知参数保留，由工具自身校验。
 */
export function sanitizeDesktopToolArguments(
  args: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(args)) {
    if (!BLOCKED_ARGUMENTS.has(key)) {
      result[key] = value;
    }
  }

  return result;
}
