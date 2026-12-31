# desktop-observer

面向数字个体与 AI 宿主（如 Kotana Runtime）的 **只读、强绑定、零焦点干扰** Windows 桌面窗口感知与本地变化检测独立工具。

严格遵守 [TOOLS_API.md](../../docs/TOOLS_API.md) 与 [05-独立工具开发总纲.md](../../docs/05-独立工具开发总纲.md)：

- 零反向依赖：不依赖 `app/` 或兄弟仓库，不读取环境变量，不写默认路径。
- 零业务语义：不包含 QQ 业务规则、LLM / CognitionGateway / API Key 逻辑。
- 双入口共享实现：`exports["."]` 为零副作用类式库入口，`exports["./entry"]` 为独立 CLI。
- 零 npm 运行时依赖：TS 源码依赖 Node `>=22.18` 原生类型剥离直跑；底层由独立 Rust 原生辅助程序 `desktop-observer-helper.exe` 执行。

---

## 安全红线（多实例私号硬隔离）

1. **禁止按进程名/标题自动盲抓窗口，禁止默认全屏截屏**：
   - 本工具完全不提供桌面屏幕 DC（`BitBlt`）抓取能力，仅调用 `PrintWindow(hwnd, hdc, PW_RENDERFULLCONTENT)`。
   - `listWindows()` 仅返回顶层窗口只读元数据，供宿主或人工明确挑选目标后构造 `WindowTarget`。
2. **强身份绑定三元组校验（含 TOCTOU 二次复核）**：
   - `inspectWindow` / `capture` / `ocrWindow` / `uiaTree` 必须显式传入 `{ hwnd, pid, processStartTime }`（Win32 FILETIME 100ns 无符号整数字符串）。
   - 原生层在每次操作前原子校验 `IsWindow` → `pid` 匹配 → `GetProcessTimes` 创建时间匹配；截图完成后立即再次复核，防止 PID/HWND 复用串号。
   - 若提权进程拒绝读取创建时间，返回 `ACCESS_DENIED`，绝不跳过校验。
3. **纯只读与零焦点干扰**：
   - 严禁调用任何修改焦点、激活、还原、显示或键鼠输入注入 API。
   - 窗口不存在返回 `WINDOW_NOT_FOUND`；隐藏/托盘返回 `WINDOW_HIDDEN`；最小化返回 `WINDOW_MINIMIZED`（不自动还原）；虚拟桌面/挂起遮罩返回 `WINDOW_CLOAKED`。
4. **输出目录沙盒**：
   - 构造 `DesktopObserver` 时若指定 `outputDir`（须绝对路径），所有 `capture` 落盘路径必须严格位于 `outputDir` 内，拦截 `..` 路径穿越与符号链接逃逸（`PATH_OUTSIDE_OUTPUT_DIR`）。
   - 既未传 `outputPath` 也未配置 `outputDir` 时，必须显式设置 `includeBase64: true` 纯内存返回，绝不回落到 `cwd` 或用户目录。

---

## 构建与测试

```bash
# 构建原生 Rust 辅助程序（生成 native/target/release/desktop-observer-helper.exe）
pnpm --dir tools/desktop-observer build:native

# 原生 Rust 单元测试与自建安全窗口集成测试（不触碰任何第三方/用户窗口）
pnpm --dir tools/desktop-observer test:native

# TS 类型检查与离线单元测试 / CLI 契约测试
pnpm --dir tools/desktop-observer typecheck
pnpm --dir tools/desktop-observer test
```

> 说明：本工具原生层仅支持 Windows（`win32`）；在非 Windows 平台上调用原生能力会显式返回 `PLATFORM_UNSUPPORTED`。

---

## 库 API 示例（`exports["."]`）

```ts
import { DesktopObserver, DESKTOP_OBSERVER_ERROR_CODES } from "desktop-observer";

const observer = new DesktopObserver({
  outputDir: "D:\\runtime-data\\desktop-cache", // 可选，必须为绝对路径
  timeoutMs: 10_000,
});

// 1. 仅枚举元信息，不截图
const { windows } = await observer.listWindows({ processName: "Notepad" });
const win = windows[0];
if (!win) throw new Error("未找到窗口");

const target = {
  hwnd: win.hwnd,
  pid: win.pid,
  processStartTime: win.processStartTime,
};

// 2. 校验强绑定与可捕获性
const status = await observer.inspectWindow(target);
if (!status.capturable) {
  console.log("不可捕获原因:", status.uncapturableReason);
}

// 3. 后台局部截图（启用 PER_MONITOR_AWARE_V2 与 PW_RENDERFULLCONTENT）
const frame = await observer.capture(target, {
  crop: { unit: "normalized", x: 0.33, y: 0.0, width: 0.67, height: 1.0 },
  coordinateSpace: "window",
});

// 4. 零成本本地帧变化检测
const diff = await observer.diff(previousPngPath, frame.outputPath!);
if (diff.changed) {
  // 5. 可选 WinRT OCR 本地粗筛（默认 zh-Hans-CN + 2x 放大，不替代云端 vision 精读）
  const ocr = await observer.ocrImage(frame.outputPath!, {
    language: "zh-Hans-CN",
    scaleFactor: 2,
  });
  console.log(ocr.normalizedText, ocr.textSha256);
}
```

---

## CLI 示例（`exports["./entry"]`）

成功时 `stdout` 仅输出单个含 `schemaVersion: 1` 的 JSON 对象（退出码 `0`）；失败时 `stderr` 仅输出 `{ error: { name, code, message, details? } }`（参数/目标/裁剪/路径越界错误退出码 `2`，运行期/窗口状态错误退出码 `1`）。

```bash
# 查看帮助
node tools/desktop-observer/src/main.ts --help

# 枚举顶层窗口元信息
node tools/desktop-observer/src/main.ts list-windows --process-name QQ

# 检查强绑定窗口状态
node tools/desktop-observer/src/main.ts inspect-window \
  --hwnd 0x001A0B2C --pid 12345 --process-start-time 134000000000000000

# 后台局部截图（归一化裁剪 + 落盘到受控目录）
node tools/desktop-observer/src/main.ts capture \
  --hwnd 0x001A0B2C --pid 12345 --process-start-time 134000000000000000 \
  --output-dir D:\tmp\obs --crop-norm 0.33,0,0.67,1

# 两张 PNG 帧差异检测
node tools/desktop-observer/src/main.ts diff \
  --before D:\tmp\obs\a.png --after D:\tmp\obs\b.png

# 本地 WinRT OCR 粗筛（图像或强绑定窗口内存直连）
node tools/desktop-observer/src/main.ts ocr --image D:\tmp\obs\a.png --language zh-Hans-CN --scale-factor 2

# 可选只读 UIA 树探针
node tools/desktop-observer/src/main.ts uia-tree \
  --hwnd 0x001A0B2C --pid 12345 --process-start-time 134000000000000000 \
  --max-depth 4 --max-nodes 200
```

---

## 稳定错误码

| 类别 | 错误码 | CLI 退出码 | 说明 |
| --- | --- | --- | --- |
| 参数/边界 | `INVALID_CONFIG` | `2` | 缺参、相对路径、非法超时/阈值或无落盘且未开 base64 |
| 参数/边界 | `INVALID_TARGET` | `2` | `hwnd` / `pid` / `processStartTime` 格式非法或缺失 |
| 参数/边界 | `INVALID_CROP_RECT` | `2` | 裁剪矩形越界或单位/取值非法 |
| 参数/边界 | `PATH_OUTSIDE_OUTPUT_DIR` | `2` | `outputPath` 超出受控 `outputDir` 或发生符号链接逃逸 |
| 平台/进程 | `PLATFORM_UNSUPPORTED` | `1` | 非 Windows 宿主机 |
| 平台/进程 | `HELPER_NOT_FOUND` | `1` | 找不到 `desktop-observer-helper.exe` |
| 平台/进程 | `HELPER_EXECUTION_FAILED` | `1` | 原生进程启动失败、崩溃或输出非法 JSON |
| 平台/进程 | `TIMEOUT` / `ABORTED` | `1` | 超时或被 `AbortSignal` 取消 |
| 窗口身份/状态 | `WINDOW_NOT_FOUND` | `1` | 句柄失效、窗口已关闭或收进托盘后无顶层窗口 |
| 窗口身份/状态 | `WINDOW_BINDING_MISMATCH` | `1` | `pid` 或 `processStartTime` 与当前句柄不匹配（含 TOCTOU） |
| 窗口身份/状态 | `WINDOW_MINIMIZED` | `1` | 窗口处于最小化状态（不自动还原） |
| 窗口身份/状态 | `WINDOW_HIDDEN` | `1` | 窗口不可见/隐藏状态（不自动显示） |
| 窗口身份/状态 | `WINDOW_CLOAKED` | `1` | 窗口被 DWM 遮罩（其他虚拟桌面或挂起 UWP） |
| 窗口身份/状态 | `WINDOW_EMPTY_BOUNDS` | `1` | 窗口或客户区宽高为 0 |
| 窗口身份/状态 | `ACCESS_DENIED` | `1` | 无权限读取目标进程身份信息 |
| 能力执行 | `CAPTURE_FAILED` | `1` | `PrintWindow` 或 PNG 编解码/写盘失败 |
| 能力执行 | `IMAGE_READ_FAILED` | `1` | PNG 文件读取或解码失败 |
| 能力执行 | `OCR_LANGUAGE_UNAVAILABLE` | `1` | 系统未安装指定 WinRT OCR 语言包 |
| 能力执行 | `OCR_FAILED` | `1` | WinRT OCR 调用失败 |
| 能力执行 | `UIA_FAILED` | `1` | 只读 UIA 遍历失败 |

---

## 已知限制

- Electron/Chromium 类应用（如 QQNT）在后台态下 UIA 往往仅暴露少量外壳节点，无法直接读取聊天文本；此类场景需以 `capture` + `diff`（+ 可选 `ocr` 粗筛）作为本地变化检测主链路，精读交由宿主调用多模态视觉模型完成。
- WinRT OCR 在中文场景可能存在汉字间插空格或少量拆字/错字，且无法区分气泡左右与头像语义，**仅定位为零成本本地粗筛**。
- 原生辅助程序当前按次启动（冷启动+截图约 50–80ms），不常驻后台守护。
