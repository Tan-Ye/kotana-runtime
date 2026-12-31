# desktop-operator

面向数字个体与 AI 宿主的**受控、强绑定 Windows 桌面 GUI 原子操作工具**（与只读感知工具 `tools/desktop-observer/` 物理隔离）。

- 零 npm 运行时依赖，不依赖 `app/`，不读取环境变量，不启常驻守护。
- 遵守仓库 `docs/TOOLS_API.md` 双入口规范：`exports["."]`（零副作用库入口）与 `exports["./entry"]`（独立 CLI，共享实现，输出 `schemaVersion: 1`）。
- 底层由独立 Rust 原生辅助程序 `desktop-operator-helper.exe`（`native/`）执行强身份校验与受控 `SendInput`。

## 安全红线与硬边界

1. **强绑定三元组前/后双验**：所有方法必须显式传入 `{ hwnd, pid, processStartTime }`；操作前与操作后均复核身份，防止多实例 PID/HWND 复用串号（失配返回 `WINDOW_BINDING_MISMATCH`）。
2. **默认严格前景策略（1A）**：`focusPolicy` 默认 `"require_foreground"`，目标窗口非前台时绝不自动抢焦点（返回 `WINDOW_NOT_FOREGROUND`）；显式传入 `"allow_activate"` 仅对非最小化/非隐藏/非遮罩窗口尝试 `SetForegroundWindow` 并轮询核验，**绝不调用 `ShowWindow(SW_RESTORE)` 还原最小化窗口**。
3. **非空允许区域与像素防遮挡**：`click` 与 `scroll` 强制要求非空 `allowedRegions`（框外硬拒 `OUT_OF_ALLOWED_REGION`），并调用 `WindowFromPoint` → `GetAncestor(GA_ROOT)` 核验顶层命中句柄严格等于目标 `hwnd`（被遮挡返回 `TARGET_OCCLUDED`，且严禁泄露遮挡窗口标题或进程名）。
4. **零剪贴板 Unicode 键入（2A）**：`typeText` 仅使用 `SendInput(KEYEVENTF_UNICODE)` 分批（32 UTF-16 码元）注入，批间复核前台焦点；硬拒绝 `\r`、`\n`、`\0` 及所有 C0/DEL 控制字符，避免意外触发发送。
5. **白名单热键**：`pressKey` 仅放行 `ctrl+a`、`backspace`、`escape`、`tab`、`up`、`down`、`left`、`right`、`home`、`end`、`enter`、`ctrl+enter`，任何危险热键（如 `alt+f4`、`win+*`、`ctrl+v`、`delete`）双端硬拒 `DISALLOWED_KEY`；组合键异常路径强制释放 `VK_CONTROL` 防卡键。
6. **UIPI 显式报错**：每次 `SendInput` 后强校验返回事件数是否等于预期；不足立即返回 `INPUT_INJECTION_BLOCKED`（暴露 Low Integrity/UIPI 拦截）。

## 导出 API（`exports["."]`）

```ts
import { DesktopOperator } from "desktop-operator";

const operator = new DesktopOperator({
  helperPath: "C:\\abs\\path\\to\\desktop-operator-helper.exe", // 可选；不传则按本包默认路径查找
  timeoutMs: 10_000,      // 可选，范围 [100, 120000]
  maxTextLength: 500,     // 可选，范围 [1, 2000]
});
```

5 个原子方法：
- `preflight(target, { coordinateSpace?, point?, allowedRegions? })`：T0 只读预检，零输入注入；
- `click(target, { point, allowedRegions, button?, clickCount?, coordinateSpace?, focusPolicy? })`；
- `scroll(target, { point, allowedRegions, deltaY, deltaX?, coordinateSpace?, focusPolicy? })`；
- `typeText(target, { text, focusPolicy? })`；
- `pressKey(target, { key, focusPolicy? })`。

## CLI 用法（`exports["./entry"]`）

```bash
node tools/desktop-operator/src/main.ts --help
node tools/desktop-operator/src/main.ts preflight --hwnd 0x1234 --pid 4321 --process-start-time 133500000000000000
node tools/desktop-operator/src/main.ts click --hwnd 0x1234 --pid 4321 --process-start-time 133500000000000000 --point-norm 0.5,0.85 --allow-region-norm 0.33,0.75,0.6,0.2
node tools/desktop-operator/src/main.ts scroll --hwnd 0x1234 --pid 4321 --process-start-time 133500000000000000 --point-px 200,200 --allow-region-px 0,0,500,500 --delta-y -120
node tools/desktop-operator/src/main.ts type-text --hwnd 0x1234 --pid 4321 --process-start-time 133500000000000000 --text "你好"
node tools/desktop-operator/src/main.ts press-key --hwnd 0x1234 --pid 4321 --process-start-time 133500000000000000 --key enter
```

退出码：`0` 成功；`1` 运行时/窗口状态/安全阻断错误；`2` 参数/校验错误。

## 已知限制与本机环境提示

- 仅支持 Windows 宿主机；Chromium/Electron 应用通常忽略后台消息，本工具采用 `SendInput`，因此要求目标窗口前台无遮挡。
- 若构建目录带有 Windows NTFS Low Mandatory Level 标签，直接运行的 `.exe` 会被 UIPI 拦截 `SendInput`（返回 `INPUT_INJECTION_BLOCKED`）；实机验证时应将 `.exe` 复制到 Medium Integrity 目录并通过 `helperPath` 显式指向副本，**不要修改仓库或宿主机 ACL**。
- 首期仅实现 `SendInput(KEYEVENTF_UNICODE)`，不含剪贴板粘贴回退模式；如后续实机发现长中文丢字，再另行评审受控快照粘贴模式。

## 验证命令

```bash
node app/node_modules/typescript/bin/tsc -p tools/desktop-operator/tsconfig.json --noEmit
node --test tools/desktop-operator/test/*.test.ts
cargo test --manifest-path tools/desktop-operator/native/Cargo.toml --offline
cargo build --manifest-path tools/desktop-operator/native/Cargo.toml --release --offline
```
