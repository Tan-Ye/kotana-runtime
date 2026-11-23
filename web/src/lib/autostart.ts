import { invoke as tauriInvoke } from "@tauri-apps/api/core";

/**
 * 开机自启属于桌面壳能力（写 Windows 注册表 HKCU），不属于 Runtime，
 * 它属于进程级设置，所以直接走 Tauri 命令，不进 SDK。
 */

/** 读取当前是否已设置开机自启。 */
export async function readAutostart(): Promise<boolean> {
  return tauriInvoke<boolean>("kotana_autostart_get");
}

/**
 * 开关开机自启，返回设置后的真实状态。
 *
 * 开发构建（`pnpm tauri:dev`）下 Rust 侧会拒绝写入并抛出中文说明，
 * 因为那时可执行文件是 `target/debug/kotana.exe`，写进注册表没有意义。
 */
export async function setAutostart(enabled: boolean): Promise<boolean> {
  return tauriInvoke<boolean>("kotana_autostart_set", { enabled });
}
