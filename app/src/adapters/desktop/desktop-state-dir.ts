/**
 * agent-desktop 状态目录准备。
 *
 * Windows 上 agent-desktop 要求 AGENT_DESKTOP_HOME 的 DACL 只包含
 * 当前用户、SYSTEM 和 Administrators；从父目录继承来的其他 ACE
 * （例如沙箱或共享账户）会让它直接报 PERM_DENIED。MCP 和 CLI
 * 两条执行路径都必须在启动子进程前调用这里。
 */
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { userInfo } from "node:os";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** 创建状态目录并尽力收紧权限。 */
export async function prepareDesktopStateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });

  if (process.platform !== "win32") {
    return;
  }

  const user = process.env.USERNAME?.trim() || readSystemUserName();

  if (!user) {
    return;
  }

  try {
    await execFileAsync(
      "icacls",
      [
        dir,
        "/inheritance:r",
        "/grant:r",
        `${user}:(OI)(CI)F`,
        "*S-1-5-18:(OI)(CI)F",
        "*S-1-5-32-544:(OI)(CI)F",
      ],
      { windowsHide: true, encoding: "utf8", timeout: 10_000 },
    );
  } catch {
    // 目录可能已在正确的卷或权限模型上；不因收紧失败阻断工具调用，
    // 真正的权限问题会由 agent-desktop 返回 PERM_DENIED。
  }
}

/** 环境变量缺失时从系统账户信息取当前用户名。 */
function readSystemUserName(): string | undefined {
  try {
    return userInfo().username.trim() || undefined;
  } catch {
    return undefined;
  }
}
