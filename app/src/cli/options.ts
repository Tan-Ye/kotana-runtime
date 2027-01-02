import type { RuntimeMode } from "../runtime/config.js";

/** CLI 参数。 */
export interface CliOptions {
  /** 启动时恢复的会话 ID。 */
  readonly sessionId?: string;
  /** .env 文件路径。 */
  readonly envFile: string;
  /** 派活给下属时使用的工作目录。 */
  readonly workDir?: string;
  /** 显式运行模式（desktop / headless / development）。 */
  readonly mode?: RuntimeMode;
  /** 是否跳过桌宠启动（仅用于最小 CLI 启动与开发调试）。 */
  readonly noPet?: boolean;
  /** 是否只显示帮助。 */
  readonly help: boolean;
}

/** CLI 参数解析错误。 */
export class CliArgumentError extends Error {
  /** 创建 CLI 参数错误。 */
  constructor(message: string) {
    super(message);
    this.name = "CliArgumentError";
  }
}

/** 解析最小本地 CLI 参数。 */
export function parseCliArgs(argv: readonly string[]): CliOptions {
  let sessionId: string | undefined;
  let envFile = ".env";
  let workDir: string | undefined;
  let mode: RuntimeMode | undefined;
  let noPet = false;
  let help = false;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    if (argument === "--help" || argument === "-h") {
      help = true;
      continue;
    }

    if (argument === "--no-pet") {
      noPet = true;
      continue;
    }

    if (argument === "--headless") {
      mode = "headless";
      continue;
    }

    if (argument === "--mode") {
      mode = parseModeValue(requireValue(argv, ++index, argument));
      continue;
    }

    if (argument?.startsWith("--mode=")) {
      mode = parseModeValue(requireInlineValue(argument, "--mode"));
      continue;
    }

    if (argument === "--session" || argument === "-s") {
      sessionId = requireValue(argv, ++index, argument);
      continue;
    }

    if (argument === "--env-file") {
      envFile = requireValue(argv, ++index, argument);
      continue;
    }

    if (argument === "--work-dir" || argument === "-w") {
      workDir = requireValue(argv, ++index, argument);
      continue;
    }

    if (argument?.startsWith("--session=")) {
      sessionId = requireInlineValue(argument, "--session");
      continue;
    }

    if (argument?.startsWith("--env-file=")) {
      envFile = requireInlineValue(argument, "--env-file");
      continue;
    }

    if (argument?.startsWith("--work-dir=")) {
      workDir = requireInlineValue(argument, "--work-dir");
      continue;
    }

    throw new CliArgumentError(`未知参数：${argument}`);
  }

  return {
    ...(sessionId ? { sessionId } : {}),
    envFile,
    ...(workDir ? { workDir } : {}),
    ...(mode ? { mode } : {}),
    ...(noPet ? { noPet: true } : {}),
    help,
  };
}

/** 无头模式帮助文本。 */
export const RUN_HELP = `Kotana 无头常驻模式

用法：
  kotana run
  kotana run --headless
  kotana run --mode <desktop|headless|development>
  kotana run --no-pet
  kotana run --env-file <path>
  kotana run --work-dir <path>

说明：
  不进入交互提示，启动控制接口与可选的主界面和桌宠后常驻运行。
  --headless / --mode headless 会跳过桌宠；desktop 模式下桌宠启动失败或异常退出时，主程序仍会继续运行。
  控制接口信息写入数据目录下的 control.json；退出由信号或控制接口触发。
`;

/** CLI 帮助文本。 */
export const CLI_HELP = `Kotana 本地 CLI

用法：
  kotana cli
  kotana cli --no-pet
  kotana cli --headless
  kotana cli --mode <desktop|headless|development>
  kotana cli --session <session-id>
  kotana cli --env-file <path>
  kotana cli --work-dir <path>

交互命令：
  /help                 显示帮助
  /session              显示当前会话
  /sessions             列出会话（带「当前」标记）
  /new                  创建并切换到新会话（全局活动会话）
  /switch <id>          切换全局活动会话；其他入口下一条消息跟随
  /close                关闭当前会话并回到长期聊天会话
  /memory [list|search|show|add|edit|type|tags|archive|delete|export]
                       查看、搜索、编辑、归档、永久删除或导出长期记忆
  /persona [name|summary|description|reset]
                       查看或修改可持久化的人格；下一轮对话生效
  /activity [remember|world]
                       查看采集数据形成的今日活动摘要、写入记忆或查看主客体分离环境快照
  /env                 等价于 /activity world
  /proactive [status|on|off|interval <分钟>|now]
                       主动关心的开关、间隔与立即触发（默认关闭）
  /individual          查看持续个体身份、三套时间、先天/后天人格与风格档案
  /individual name <名称|--clear>
                       设置个体名称或恢复未命名
  /individual template <fresh|dafeiyu>
                       切换全新诞生或「大肥鱼」历史兼容模板（不改 ID/出生时间）
  /individual style <字段> <值>
                       修改表达风格（sentenceLength/directness/formality/humor/emoji/addressing）
  /individual audit [条数]
                       查看后天人格变更与回滚审计历史
  /individual rollback <changeId> [原因]
                       回滚指定人格变更记录
  /life [status|activities|goals|home|books|on|off|tick|web|explore]
                       查看与控制内在状态、自主活动、目标、个人空间、书架、探索轨迹与候选资料源确认
  /growth [status|interests|goals|works|skills|sync|reflect <daily|weekly|monthly>]
                       查看成长与反思进度（兴趣、跨日目标、作品、技能与周期反思）
  /relations [show|add|consent|stop|boundary|outreach|audit]
                       查看与管理多维人际关系、主动联系许可、停聊与免打扰设置
  /media [status|image <路径>|audio <路径>]
                       图片/OCR 与音频本地感知（别名 /multimodal，支持 --ocr 与 --local-only）
  /body [status|roots|enable|disable|list <rootId>|read <rootId> <路径>|audit]
                       查看与管理受控电脑空间、开放目录及只读操作回执
  /browse [status|inspect|read|links|feed|search]
                       只读网页检查、正文阅读、链接/订阅源解析与检索（别名 /explore）
  /desktop [status|windows|bind|unbind|observe|settings|uia]
                       只读强绑定桌面感知（默认关闭视觉外发与自动轮询，禁止盲抓/外部联系人调用）
  /gui [status|enable|disable|settings|grant|preflight|click|scroll|type|key|receipts|audit]
                       受控强绑定桌面 GUI 写操作（默认关闭、独立许可、T2/T3 审批、硬拒外部联系人；settings 支持 --chat-proposals on|off 开启日常对话 T1/T2/T3 提案）
  /qqwin [status|windows|bind|unbind|enable|disable|settings|poll|send|history|audit]
                       强绑定普通 QQ 测试小号窗口的受控私聊收发与主动发送（默认关闭、默认排队不抢焦点、仅精确匹配白名单会话）
  /agents                             检测本机可用执行者、桌面客户端与本地模型服务
  /agents role <id> <岗位>            给检测到的执行者设置工作岗位
  /agents role <id> --clear           清除执行者的工作岗位
  /agents test <id> [文本]            确认后真实调用一次执行者（会消耗额度或创建会话）
  /tools [--drives C,D] [--include-uncallable | --all]
                                       检测本机软件；默认只显示可调用，--all 显示全部已安装
  /analyze <任务文本>                  分析任务并给出建议岗位（不派活）
  /task <要做的事>                    手动强制派活；普通输入会先由模型判断用途
  /task status [id]                   查看工单；不带 id 时列出最近的工单
  /task cancel <id>                   取消正在运行或未结束的工单
  /task --background <要做的事>       后台派活，立即返回工单 id
  /stop                               急停：停止所有运行或排队的派活，并暂停接受新派活
  /resume                             显式恢复：重新接受新任务
  /control                            查看急停状态
  /web [start|stop|status]
                       启动、停止或查看主界面；退出 CLI 时自动关闭
  /backup [路径]       导出会话、记忆、个体档案、预算、生活空间、成长、关系、环境、多模态、审批、工单、用量与设置；凭据整体排除
  /restore <归档> [merge|overwrite]
                       校验归档后恢复；冲突时由你选择合并或覆盖，恢复前自动备份
  /clear               预览并清除本地数据（需两次确认，不可恢复）
  /exit                 退出 CLI

其他输入会自动分流：闲聊与讨论交由当前模型服务回应，明确任务交由轻动作或对应执行者处理；
需要受控电脑空间操作请通过 /body 开启；对话与派活中提取的有效信息会写入长期记忆。/task 仍可强制派活。
`;

/** 读取需要的下一个参数。 */
function requireValue(
  argv: readonly string[],
  index: number,
  option: string,
): string {
  const value = argv[index]?.trim();

  if (!value) {
    throw new CliArgumentError(`参数 ${option} 需要一个值`);
  }

  return value;
}

/** 校验并解析 --mode 参数值。 */
function parseModeValue(value: string): RuntimeMode {
  if (value === "desktop" || value === "headless" || value === "development") {
    return value;
  }

  throw new CliArgumentError(
    `无效的 --mode 参数：${value}（可选：desktop、headless、development）`,
  );
}

/** 读取 --option=value 形式的值。 */
function requireInlineValue(argument: string, option: string): string {
  const value = argument.slice(option.length + 1).trim();

  if (!value) {
    throw new CliArgumentError(`参数 ${option} 需要一个值`);
  }

  return value;
}
