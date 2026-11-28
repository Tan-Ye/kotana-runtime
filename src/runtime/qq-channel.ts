import { ChannelRouter, type ChannelRouterLog } from "../application/channel-router.js";
import { QqBotChannel } from "../adapters/channels/qqbot-channel.js";
import { readQqCredentials } from "../adapters/channels/qq-credentials.js";
import type { RuntimeService } from "../application/runtime-service.js";
import type { SessionService } from "../application/session-service.js";

/** 启动 QQ 渠道需要的依赖。 */
export interface StartQqChannelOptions {
  /** 本地数据目录；凭据从这里读。 */
  readonly dataDir: string;
  /** Runtime 主服务。 */
  readonly runtimeService: RuntimeService;
  /** 会话服务。 */
  readonly sessionService: SessionService;
  /** 日志出口。 */
  readonly log?: ChannelRouterLog;
}

/** 已启动的 QQ 渠道。 */
export interface RunningQqChannel {
  readonly channel: QqBotChannel;
  readonly router: ChannelRouter;
}

/**
 * 按本地凭据启动 QQ 私聊渠道。
 *
 * 没有绑定凭据时返回 null（正常状态，不报错）；绑定后启动失败会抛出，
 * 由调用方决定是提示还是记录日志。
 */
export async function startQqChannel(
  options: StartQqChannelOptions,
): Promise<RunningQqChannel | null> {
  const credentials = await readQqCredentials(options.dataDir);

  if (!credentials) {
    return null;
  }

  const channelLog = options.log;

  const channel = new QqBotChannel({
    appId: credentials.appId,
    appSecret: credentials.appSecret,
    ...(credentials.allowOpenid === undefined
      ? {}
      : { allowOpenid: credentials.allowOpenid }),
    ...(channelLog === undefined
      ? {}
      : {
          log: (level, message, meta) => {
            channelLog(level, message, meta);
          },
        }),
  });

  const router = new ChannelRouter({
    channel,
    runtimeService: options.runtimeService,
    sessionService: options.sessionService,
    ...(channelLog === undefined ? {} : { log: channelLog }),
  });

  await router.start();

  return { channel, router };
}
