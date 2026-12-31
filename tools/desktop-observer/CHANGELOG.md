# Changelog

本项目遵循语义化版本规范，对外 JSON 契约携带 `schemaVersion: 1`（字段只增不减）。

## [0.1.0] - 2026-12-31

### 新增
- **零构建双入口包骨架**：遵循 `TOOLS_API.md`，提供零副作用库入口 `exports["."]`（`DesktopObserver`、`DesktopObserverError`、`DESKTOP_OBSERVER_ERROR_CODES`、`SCHEMA_VERSION` 与类型）与独立 CLI 入口 `exports["./entry"]`（`list-windows` / `inspect-window` / `capture` / `diff` / `ocr` / `uia-tree`），零 npm 运行时依赖，不读环境变量、不依赖 `app/`。
- **多实例硬隔离与安全边界**：严禁按进程名/标题盲抓或全屏截屏；强制 `WindowTarget { hwnd, pid, processStartTime }` 三元组校验与截图后 TOCTOU 二次复核；严格拦截 `outputDir` 越界与符号链接逃逸；只读不改焦点、不自动还原最小化/隐藏窗口。
- **Rust 原生辅助程序（`desktop-observer-helper`）**：启用 `PER_MONITOR_AWARE_V2` DPI 感知；基于 `PrintWindow(PW_RENDERFULLCONTENT)` 后台截图并修正 alpha 通道、计算 SHA-256 / 64-bit dHash / 亮度统计与空白帧诊断；实现 PNG 双图像素 diff（含变化像素占比、平均绝对差、dHash 汉明距离与外接变化框）；封装 WinRT `Windows.Media.Ocr`（默认 `zh-Hans-CN` + 2x 放大，坐标还原回原图）；封装只读 `IUIAutomation` 树遍历探针（深度与节点上限硬约束）。
- **自动化测试与文档**：补齐 TS 校验/编排/CLI 离线测试与 Rust 单元测试 + 自建安全 Win32 窗口实机集成测试（覆盖绑定防串号、后台截图、裁剪、diff、WinRT OCR、UIA 与最小化门禁）。
