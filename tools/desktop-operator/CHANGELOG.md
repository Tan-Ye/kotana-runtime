# Changelog

## 0.1.0 - 2026-12-31

- 初始发布独立受控 GUI 原子操作工具 `tools/desktop-operator/`（模块 4A），与只读 `tools/desktop-observer/` 物理隔离。
- 提供双入口：`exports["."]` 零副作用库入口与 `exports["./entry"]` CLI 入口（`schemaVersion: 1`）。
- 落地 Rust 原生辅助程序 `desktop-operator-helper.exe`：`PER_MONITOR_AWARE_V2`、强绑定三元组前/后双验、默认严格 `require_foreground`（可选 `allow_activate` 但禁还原最小化窗口）、非空允许区域与 `WindowFromPoint + GA_ROOT` 像素防遮挡、虚拟桌面坐标换算、`SendInput(KEYEVENTF_UNICODE)` 零剪贴板分批键入及批间前景复核、双端白名单热键与 `SendInput` 注入计数强校验。
- 补齐 TS 参数/契约/CLI 单测与 Rust 单元测试 + 离屏自建安全窗口集成测试（零 `SendInput`、零外部窗口触碰）。
