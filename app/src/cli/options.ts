/** CLI 参数。 */
export interface CliOptions {
  /** 启动时恢复的会话 ID。 */
  readonly sessionId?: string;
  /** .env 文件路径。 */
  readonly envFile: string;
  /** 派活给下属时使用的工作目录。 */
  readonly workDir?: string;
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
    ...(noPet ? { noPet: true } : {}),
    help,
  };
}

/** 无头模式帮助文本。 */
export const RUN_HELP = `Kotana 无头常驻模式

用法：
  kotana run
  kotana run --env-file <path>
  kotana run --work-dir <path>

说明：
  不进入交互提示，启动桌宠、QQ 和值班台后常驻运行。
  控制接口信息写入数据目录下的 control.json；退出由信号或控制接口触发。
`;

/** CLI 帮助文本。 */
export const CLI_HELP = `Kotana 本地 CLI

用法：
  kotana cli
  kotana cli --no-pet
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
  /activity [remember]
                       查看采集数据形成的今日活动摘要，或写入长期记忆
  /proactive [status|on|off|interval <分钟>|now]
                       主动关心的开关、间隔与立即触发（默认关闭）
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
  /qq status           查看 QQ 绑定与连接状态
  /qq bind             扫码绑定 QQ 机器人并启动私聊通道
  /qq say <文本>        主动给绑定人推一条 QQ 消息
  /qq off              解绑 QQ 并停止通道
  /web [start|stop|status]
                       启动、停止或查看值班台；退出 CLI 时自动关闭
  /backup [路径]       导出会话、记忆、审批、工单、用量与设置；凭据整体排除
  /restore <归档> [merge|overwrite]
                       校验归档后恢复；冲突时由你选择合并或覆盖，恢复前自动备份
  /clear               预览并清除本地数据（需两次确认，不可恢复）
  /exit                 退出 CLI

其他输入先由模型判断是聊天、派活还是桌面操作：聊天交给当前模型服务，任务自动派给执行者，
桌面操作会通过内置桌面工具观察或操作当前界面（写操作逐次确认：CLI 在终端答复，QQ 用下一条消息答复），
并把提取到的关键词写进长期记忆。/task 仍可强制派活。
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

/** 读取 --option=value 形式的值。 */
function requireInlineValue(argument: string, option: string): string {
  const value = argument.slice(option.length + 1).trim();

  if (!value) {
    throw new CliArgumentError(`参数 ${option} 需要一个值`);
  }

  return value;
}
