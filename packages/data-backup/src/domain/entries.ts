/**
 * Kotana 数据目录里可以被备份、恢复或清除的条目。
 *
 * 路径统一使用相对数据目录的 POSIX 形式。备份与清除是两套独立开关：
 * 会话、记忆这类需要迁移的数据会备份；日志、截图、凭据和工具缓存不进入
 * 归档，但其中一部分仍属于「清除本地数据」的范围。
 */
export type DataEntryKind = "file" | "directory";

/** 一条数据条目的定义。 */
export interface DataEntryDefinition {
  readonly id: string;
  /** 中文名称，供 CLI 与主界面展示。 */
  readonly label: string;
  /** 相对数据目录的 POSIX 路径。 */
  readonly path: string;
  readonly kind: DataEntryKind;
  /** 是否写入迁移归档。 */
  readonly backup: boolean;
  /** 是否属于「清除本地数据」。 */
  readonly clear: boolean;
  /** 是否包含凭据；为 true 时绝不写入归档。 */
  readonly credential: boolean;
  /** 不备份、不清理或需要特别说明时的原因。 */
  readonly reason?: string;
}

/** 备份与清除共同使用的条目表；顺序即展示顺序。 */
export const DATA_ENTRIES: readonly DataEntryDefinition[] = [
  {
    id: "sessions",
    label: "会话",
    path: "sessions",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "memories",
    label: "长期记忆",
    path: "memories",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "approvals",
    label: "审批审计",
    path: "approvals",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "steward",
    label: "派活记录",
    path: "steward",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "usage",
    label: "用量明细",
    path: "usage",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "usage-pricing",
    label: "模型单价",
    path: "usage-pricing.json",
    kind: "file",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "budget",
    label: "月度预算与账本",
    path: "budget",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "onboarding",
    label: "使用引导",
    path: "onboarding.json",
    kind: "file",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "config",
    label: "运行设置",
    path: "config.json",
    kind: "file",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "persona",
    label: "人格",
    path: "persona.json",
    kind: "file",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "individual",
    label: "个体身份与人格",
    path: "individual",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "life",
    label: "内在状态与生活记录",
    path: "life",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "home",
    label: "个人空间",
    path: "home",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "growth",
    label: "成长与反思记录",
    path: "growth",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "relations",
    label: "人际关系与社交记录",
    path: "relations",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "environment",
    label: "环境感知与隔离记录",
    path: "environment",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "multimodal",
    label: "多模态与受控空间记录",
    path: "multimodal",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "desktop-observer",
    label: "桌面感知绑定与观测记录",
    path: "desktop-observer",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "desktop-operator",
    label: "受控 GUI 写授权与回执审计",
    path: "desktop-operator",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "qq-window-bridge",
    label: "QQ 窗口受控私聊配置与审计",
    path: "qq-window-bridge",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "proactive",
    label: "主动关心",
    path: "proactive.json",
    kind: "file",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "proactive-activity",
    label: "主动关心渠道",
    path: "proactive-activity.json",
    kind: "file",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "runtime",
    label: "运行状态",
    path: "runtime",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "execution-control",
    label: "急停状态",
    path: "execution-control.json",
    kind: "file",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "agents",
    label: "岗位设置",
    path: "agents",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "risk",
    label: "风险阻断记录",
    path: "risk",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "control-audit",
    label: "控制面审计",
    path: "control",
    kind: "directory",
    backup: false,
    clear: true,
    credential: false,
    reason: "控制面审计只记录本机操作轨迹，不进入迁移归档；清除本地数据时会删除。",
  },
  {
    id: "watch-settings",
    label: "自动派单设置",
    path: "watch.json",
    kind: "file",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "watch",
    label: "自动派单记录",
    path: "watch",
    kind: "directory",
    backup: true,
    clear: true,
    credential: false,
  },
  {
    id: "logs",
    label: "运行日志",
    path: "logs",
    kind: "directory",
    backup: false,
    clear: true,
    credential: false,
    reason: "运行日志包含对话上下文片段，不进入迁移归档；清除时会删除。",
  },
  {
    id: "desktop-screenshots",
    label: "桌面截图",
    path: "desktop-screenshots",
    kind: "directory",
    backup: false,
    clear: true,
    credential: false,
    reason: "桌面截图可能包含敏感信息，不进入迁移归档；清除时会删除。",
  },
  {
    id: "qq-credentials",
    label: "QQ 凭据",
    path: "channels/qq/credentials.json",
    kind: "file",
    backup: false,
    clear: true,
    credential: true,
    reason: "包含 QQ 机器人密钥，绝不写入归档；清除时会删除，需要重新扫码绑定。",
  },
  {
    id: "launcher",
    label: "启动器控制文件",
    path: "launcher",
    kind: "directory",
    backup: false,
    clear: false,
    credential: true,
    reason: "包含启动器 Bearer 令牌与凭据引用，不进入归档，也不由 Kotana 清除。",
  },
  {
    id: "collector",
    label: "采集器数据",
    path: "collector",
    kind: "directory",
    backup: false,
    clear: false,
    credential: false,
    reason: "采集器数据库由采集器自己管理，不进入归档。",
  },
  {
    id: "pet",
    label: "桌宠缓存",
    path: "pet",
    kind: "directory",
    backup: false,
    clear: false,
    credential: false,
    reason: "桌宠源码与运行缓存，不进入归档。",
  },
  {
    id: "agent-desktop",
    label: "桌面代理状态",
    path: "agent-desktop",
    kind: "directory",
    backup: false,
    clear: false,
    credential: false,
    reason: "桌面代理的私有状态，不进入归档。",
  },
  {
    id: "web-console",
    label: "主界面缓存",
    path: "web-console",
    kind: "directory",
    backup: false,
    clear: false,
    credential: false,
    reason: "主界面窗口与构建缓存，不进入归档。",
  },
  {
    id: "backups",
    label: "备份归档",
    path: "backups",
    kind: "directory",
    backup: false,
    clear: false,
    credential: false,
    reason: "备份归档本身不会进入新归档，也不会被清除，方便重装后恢复。",
  },
];

/** 需要写入归档的条目。 */
export const BACKUP_ENTRIES: readonly DataEntryDefinition[] = DATA_ENTRIES.filter(
  (entry) => entry.backup,
);

/** 属于「清除本地数据」的条目。 */
export const CLEAR_ENTRIES: readonly DataEntryDefinition[] = DATA_ENTRIES.filter(
  (entry) => entry.clear,
);

/** 明确不写入归档的条目与原因。 */
export const BACKUP_SKIPPED_ENTRIES: readonly DataEntryDefinition[] =
  DATA_ENTRIES.filter((entry) => !entry.backup);

/**
 * 判断路径是否指向凭据文件。
 *
 * 除了条目表里的 QQ 凭据，任何命名为 credentials.json 的文件都按凭据处理，
 * 避免工具新增凭据文件后悄悄进入归档。
 */
export function isCredentialPath(relativePath: string): boolean {
  return /(^|\/)credentials\.json$/iu.test(relativePath);
}

/**
 * 判断归档路径是否允许写入恢复目标。
 *
 * 必须命中 `BACKUP_ENTRIES` 白名单（精确匹配文件项，或位于目录项之下），
 * 且不能命中任何凭据路径规则；禁止向 `launcher/`、`backups/` 或未知目录写入。
 */
export function isAllowedBackupPath(relativePath: string): boolean {
  if (isCredentialPath(relativePath)) {
    return false;
  }

  const normalized = relativePath.toLowerCase();
  return BACKUP_ENTRIES.some((entry) => {
    const entryPath = entry.path.toLowerCase();
    return entry.kind === "file"
      ? normalized === entryPath
      : normalized.startsWith(`${entryPath}/`);
  });
}
