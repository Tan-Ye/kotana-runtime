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
  /task <要做的事>      派活给下属（dsh headless），回报验收结论
  /qq status           查看 QQ 绑定与连接状态
  /qq bind             扫码绑定 QQ 机器人并启动私聊通道
  /qq say <文本>        主动给绑定人推一条 QQ 消息
  /qq off              解绑 QQ 并停止通道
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
