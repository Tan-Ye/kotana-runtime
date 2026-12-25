import { spawn } from "node:child_process";
import type { ProactiveChannel } from "../../ports/proactive-channel.js";

/** 系统通知渠道配置。 */
export interface SystemNotificationChannelOptions {
  /** 通知标题；默认 Kotana。 */
  readonly title?: string;
  /** 平台标识；默认取当前 Node 平台，测试可注入。 */
  readonly platform?: NodeJS.Platform;
  /** 注入进程启动实现，便于测试。 */
  readonly spawnImpl?: typeof spawn;
}

/** 托盘气泡显示时长。 */
const BALLOON_MS = 5_000;

/**
 * Windows 系统通知渠道。
 *
 * 用 PowerShell 的 NotifyIcon 弹一次托盘气泡；只在 Windows 上可用。
 * 没有任何业务判断，只负责把一段文本变成系统级提醒。
 */
export class SystemNotificationChannel implements ProactiveChannel {
  /** 渠道标识。 */
  readonly id = "system" as const;

  private readonly title: string;
  private readonly platform: NodeJS.Platform;
  private readonly spawnImpl: typeof spawn;

  /** 创建系统通知渠道。 */
  constructor(options: SystemNotificationChannelOptions = {}) {
    this.title = options.title?.trim() || "Kotana";
    this.platform = options.platform ?? process.platform;
    this.spawnImpl = options.spawnImpl ?? spawn;
  }

  /** 只有 Windows 提供托盘通知。 */
  isAvailable(): boolean {
    return this.platform === "win32";
  }

  /** 弹出一次系统通知。 */
  async send(text: string): Promise<void> {
    if (!this.isAvailable()) {
      throw new Error(`当前平台不支持系统通知：${this.platform}`);
    }

    const script = buildPowerShellScript(this.title, text);
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    const child = this.spawnImpl(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-EncodedCommand",
        encoded,
      ],
      {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      },
    );

    await new Promise<void>((resolve, reject) => {
      child.once("spawn", () => resolve());
      child.once("error", reject);
    });
    child.unref();
  }
}

/** 构造不拼接用户输入的 PowerShell 脚本。 */
function buildPowerShellScript(title: string, text: string): string {
  return [
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -AssemblyName System.Drawing",
    "$notify = New-Object System.Windows.Forms.NotifyIcon",
    "$notify.Icon = [System.Drawing.SystemIcons]::Information",
    "$notify.Visible = $true",
    `$notify.ShowBalloonTip(${String(BALLOON_MS)}, '${escapePowerShell(title)}', '${escapePowerShell(text)}', [System.Windows.Forms.ToolTipIcon]::Info)`,
    `Start-Sleep -Milliseconds ${String(BALLOON_MS + 1_000)}`,
    "$notify.Dispose()",
  ].join("\r\n");
}

/** 转义 PowerShell 单引号字符串，并压平换行与控制字符。 */
function escapePowerShell(value: string): string {
  return value.replace(/[\r\n\u0000-\u001f]+/g, " ").replace(/'/g, "''");
}
