/** 缺少 Tauri IPC 时展示给用户的说明。 */
export const MISSING_TAURI_IPC_HINT = "这个页面需要由 Tauri 桌面壳启动（pnpm tauri:dev），浏览器里没有 IPC，无法连接本地 Runtime。";
/**
 * 判断当前页面是否运行在 Tauri WebView 里。
 *
 * 只认 `__TAURI_INTERNALS__.invoke`，因为 @tauri-apps/api 的 invoke()
 * 最终就是调用它；读别的全局标记会得到错误结论。
 */
export function hasTauriIpc(scope = globalThis) {
    return typeof scope.__TAURI_INTERNALS__?.invoke === "function";
}
