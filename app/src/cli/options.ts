/** CLI 参数。 */
export interface CliOptions {
  /** 启动时恢复的会话 ID。 */
  readonly sessionId?: string;
  /** .env 文件路径。 */
  readonly envFile: string;
  /** 派活给下属时使用的工作目录。 */
  readonly workDir?: string;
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
  let help = false;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    if (argument === "--help" || argument === "-h") {
      help = true;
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
    help,
  };
}

/** 无头模式帮助文本。 */
export const RUN_HELP = `Kotana Runtime 无头常驻模式

用法：
  kotana run
  kotana run --env-file <path>
  kotana run --work-dir <path>

说明：
  不创建交互提示，启动桌宠、QQ 和值班台控制接口后常驻运行。
  控制接口信息写入数据目录下的 control.json；退出由信号或控制接口触发。
`;

/** CLI 帮助文本。 */
export const CLI_HELP = `Kotana Runtime 本地 CLI

用法：
  kotana cli
  kotana cli --session <session-id>
  kotana cli --env-file <path>
  kotana cli --work-dir <path>

交互命令：
  /help                 显示帮助
  /session              显示当前会话
  /sessions             列出会话
  /new                  创建并切换到新会话
  /close                关闭当前会话
  /memory <关键词>     搜索本地 active 记忆
  /agents                             检测并测试本机 agent、桌面客户端与本地模型服务
  /agents role <id> <岗位>            给检测到的 agent 设置工作岗位
  /agents role <id> --clear           清除 agent 的工作岗位
  /agents test <id> [文本]            确认后真实调用一次 agent（会消耗额度或创建会话）
  /tools [--drives C,D] [--include-uncallable | --all]
                                       检测本机软件；默认只显示可调用，--all 显示全部已安装
  /analyze <任务文本>                  分析任务并给出建议岗位（不派活）
  /task <要做的事>                    按岗位选择下属并派活；工具清单随工单下发
  /qq status           查看 QQ 绑定与连接状态
  /qq bind             扫码绑定 QQ 机器人并启动私聊通道
  /qq say <文本>        主动给绑定人推一条 QQ 消息
  /qq off              解绑 QQ 并停止通道
  /web [start|stop|status]
                       启动、停止或查看只读值班台；退出 CLI 时自动关闭
  /exit                 退出 CLI

其他输入会作为用户消息发送给当前 Provider。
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
