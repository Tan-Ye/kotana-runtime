//! 原生辅助进程通信协议：stdin JSON 请求 -> stdout JSON 响应。
//! 全部字段与 TypeScript 端契约保持一致（schemaVersion = 1，只增不减）。

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const SCHEMA_VERSION: u32 = 1;

/// 稳定错误码集合，与 TypeScript `DESKTOP_OPERATOR_ERROR_CODES` 严格一一对应。
pub mod error_codes {
    pub const INVALID_CONFIG: &str = "INVALID_CONFIG";
    pub const INVALID_TARGET: &str = "INVALID_TARGET";
    pub const INVALID_POINT: &str = "INVALID_POINT";
    pub const INVALID_REGION: &str = "INVALID_REGION";
    pub const INVALID_INPUT: &str = "INVALID_INPUT";
    pub const DISALLOWED_KEY: &str = "DISALLOWED_KEY";
    pub const HELPER_EXECUTION_FAILED: &str = "HELPER_EXECUTION_FAILED";
    pub const WINDOW_NOT_FOUND: &str = "WINDOW_NOT_FOUND";
    pub const WINDOW_BINDING_MISMATCH: &str = "WINDOW_BINDING_MISMATCH";
    pub const WINDOW_MINIMIZED: &str = "WINDOW_MINIMIZED";
    pub const WINDOW_HIDDEN: &str = "WINDOW_HIDDEN";
    pub const WINDOW_CLOAKED: &str = "WINDOW_CLOAKED";
    pub const WINDOW_EMPTY_BOUNDS: &str = "WINDOW_EMPTY_BOUNDS";
    pub const WINDOW_NOT_FOREGROUND: &str = "WINDOW_NOT_FOREGROUND";
    pub const ACTIVATION_FAILED: &str = "ACTIVATION_FAILED";
    pub const OUT_OF_ALLOWED_REGION: &str = "OUT_OF_ALLOWED_REGION";
    pub const TARGET_OCCLUDED: &str = "TARGET_OCCLUDED";
    pub const FOCUS_LOST_DURING_INPUT: &str = "FOCUS_LOST_DURING_INPUT";
    pub const INPUT_INJECTION_BLOCKED: &str = "INPUT_INJECTION_BLOCKED";
    pub const ACCESS_DENIED: &str = "ACCESS_DENIED";
}

/// 结构化业务/参数错误。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HelperError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

impl HelperError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            details: None,
        }
    }

    pub fn with_details(
        code: impl Into<String>,
        message: impl Into<String>,
        details: Value,
    ) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            details: Some(details),
        }
    }

    /// 对应 CLI 退出码：参数/校验类返回 2，其余返回 1。
    pub fn exit_code(&self) -> i32 {
        match self.code.as_str() {
            error_codes::INVALID_CONFIG
            | error_codes::INVALID_TARGET
            | error_codes::INVALID_POINT
            | error_codes::INVALID_REGION
            | error_codes::INVALID_INPUT
            | error_codes::DISALLOWED_KEY => 2,
            _ => 1,
        }
    }
}

/// 统一响应帧。
#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum HelperResponse {
    Ok { ok: bool, data: Value },
    Err { ok: bool, error: HelperError },
}

impl HelperResponse {
    pub fn ok(data: Value) -> Self {
        Self::Ok { ok: true, data }
    }

    pub fn err(error: HelperError) -> Self {
        Self::Err { ok: false, error }
    }
}

/// 强绑定窗口目标三元组（防多实例 PID/HWND 复用串号）。
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowTarget {
    pub hwnd: String,
    pub pid: u32,
    pub process_start_time: String,
}

/// 二维整数坐标。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntPoint {
    pub x: i32,
    pub y: i32,
}

/// 像素矩形。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PixelRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// 坐标空间：默认 client。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum CoordinateSpace {
    #[default]
    Client,
    Window,
}

/// 焦点策略：默认严格要求目标已在前台。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum FocusPolicy {
    #[default]
    RequireForeground,
    AllowActivate,
}

/// 鼠标按键（仅支持左键与右键）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum MouseButton {
    #[default]
    Left,
    Right,
}

/// 目标点输入（显式区分归一化与像素单位）。
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "unit", rename_all = "lowercase")]
pub enum PointInput {
    Normalized { x: f64, y: f64 },
    Pixels { x: i32, y: i32 },
}

/// 允许区域矩形输入（显式区分归一化与像素单位）。
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "unit", rename_all = "lowercase")]
pub enum RegionRectInput {
    Normalized {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    },
    Pixels {
        x: i32,
        y: i32,
        width: i32,
        height: i32,
    },
}

fn default_click_count() -> u8 {
    1
}

/// 原生辅助程序请求体。
#[derive(Debug, Deserialize)]
#[serde(tag = "command", rename_all = "snake_case")]
pub enum HelperRequest {
    Preflight {
        target: WindowTarget,
        #[serde(default, rename = "coordinateSpace")]
        coordinate_space: CoordinateSpace,
        #[serde(default)]
        point: Option<PointInput>,
        #[serde(default, rename = "allowedRegions")]
        allowed_regions: Option<Vec<RegionRectInput>>,
    },
    Click {
        target: WindowTarget,
        point: PointInput,
        #[serde(rename = "allowedRegions")]
        allowed_regions: Vec<RegionRectInput>,
        #[serde(default)]
        button: MouseButton,
        #[serde(default = "default_click_count", rename = "clickCount")]
        click_count: u8,
        #[serde(default, rename = "coordinateSpace")]
        coordinate_space: CoordinateSpace,
        #[serde(default, rename = "focusPolicy")]
        focus_policy: FocusPolicy,
    },
    Scroll {
        target: WindowTarget,
        point: PointInput,
        #[serde(rename = "allowedRegions")]
        allowed_regions: Vec<RegionRectInput>,
        #[serde(default, rename = "deltaX")]
        delta_x: i32,
        #[serde(rename = "deltaY")]
        delta_y: i32,
        #[serde(default, rename = "coordinateSpace")]
        coordinate_space: CoordinateSpace,
        #[serde(default, rename = "focusPolicy")]
        focus_policy: FocusPolicy,
    },
    TypeText {
        target: WindowTarget,
        text: String,
        #[serde(default, rename = "focusPolicy")]
        focus_policy: FocusPolicy,
    },
    PressKey {
        target: WindowTarget,
        key: String,
        #[serde(default, rename = "focusPolicy")]
        focus_policy: FocusPolicy,
    },
    RestoreForeground {
        hwnd: String,
    },
}

/// 窗口状态字符串枚举。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowState {
    Normal,
    Minimized,
    Maximized,
    Hidden,
    Cloaked,
}

/// 预检返回的窗口只读快照。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowSnapshot {
    pub hwnd: String,
    pub pid: u32,
    pub process_start_time: String,
    pub process_name: String,
    pub title: String,
    pub class_name: String,
    pub state: WindowState,
    pub bounds: PixelRect,
    pub client_bounds: PixelRect,
    pub dpi: u32,
    pub scale_factor: f64,
    pub is_foreground: bool,
    pub is_minimized: bool,
    pub is_visible: bool,
    pub is_cloaked: bool,
}

/// 预检解析后的点坐标。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedPointOutput {
    pub local_x: i32,
    pub local_y: i32,
    pub screen_x: i32,
    pub screen_y: i32,
}

/// `preflight` 输出。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreflightOutput {
    pub schema_version: u32,
    pub checked_at: String,
    pub target: WindowTarget,
    pub window: WindowSnapshot,
    pub operable: bool,
    pub blockers: Vec<String>,
    pub is_foreground: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_point: Option<ResolvedPointOutput>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub in_allowed_region: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub occluded: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hit_root_hwnd: Option<String>,
}

/// `click` 输出。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClickOutput {
    pub schema_version: u32,
    pub executed_at: String,
    pub action: &'static str,
    pub target: WindowTarget,
    pub activated: bool,
    pub screen_point: IntPoint,
    pub local_point: IntPoint,
    pub button: MouseButton,
    pub click_count: u8,
    pub events_injected: u32,
    pub post_verified: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_foreground_hwnd: Option<String>,
    pub duration_ms: u64,
}

/// `scroll` 输出。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrollOutput {
    pub schema_version: u32,
    pub executed_at: String,
    pub action: &'static str,
    pub target: WindowTarget,
    pub activated: bool,
    pub screen_point: IntPoint,
    pub local_point: IntPoint,
    pub delta_x: i32,
    pub delta_y: i32,
    pub events_injected: u32,
    pub post_verified: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_foreground_hwnd: Option<String>,
    pub duration_ms: u64,
}

/// `type_text` 输出。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TypeTextOutput {
    pub schema_version: u32,
    pub executed_at: String,
    pub action: &'static str,
    pub target: WindowTarget,
    pub activated: bool,
    pub char_count: usize,
    pub utf16_unit_count: usize,
    pub events_injected: u32,
    pub post_verified: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_foreground_hwnd: Option<String>,
    pub duration_ms: u64,
}

/// `press_key` 输出。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PressKeyOutput {
    pub schema_version: u32,
    pub executed_at: String,
    pub action: &'static str,
    pub target: WindowTarget,
    pub activated: bool,
    pub key: String,
    pub events_injected: u32,
    pub post_verified: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_foreground_hwnd: Option<String>,
    pub duration_ms: u64,
}

/// `restore_foreground` 输出（零输入注入、绝不还原最小化窗口）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreForegroundOutput {
    pub schema_version: u32,
    pub executed_at: String,
    pub action: &'static str,
    pub hwnd: String,
    pub restored: bool,
    pub already_foreground: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub duration_ms: u64,
}
