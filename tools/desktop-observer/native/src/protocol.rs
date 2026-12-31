//! 原生辅助进程通信协议：stdin JSON 请求 -> stdout JSON 响应。
//! 全部字段与 TypeScript 端契约保持一致（schemaVersion = 1，只增不减）。

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const SCHEMA_VERSION: u32 = 1;

/// 稳定错误码集合，与 TypeScript `DESKTOP_OBSERVER_ERROR_CODES` 一一对应。
pub mod error_codes {
    pub const INVALID_CONFIG: &str = "INVALID_CONFIG";
    pub const INVALID_TARGET: &str = "INVALID_TARGET";
    pub const INVALID_CROP_RECT: &str = "INVALID_CROP_RECT";
    pub const WINDOW_NOT_FOUND: &str = "WINDOW_NOT_FOUND";
    pub const WINDOW_BINDING_MISMATCH: &str = "WINDOW_BINDING_MISMATCH";
    pub const WINDOW_MINIMIZED: &str = "WINDOW_MINIMIZED";
    pub const WINDOW_HIDDEN: &str = "WINDOW_HIDDEN";
    pub const WINDOW_CLOAKED: &str = "WINDOW_CLOAKED";
    pub const WINDOW_EMPTY_BOUNDS: &str = "WINDOW_EMPTY_BOUNDS";
    pub const ACCESS_DENIED: &str = "ACCESS_DENIED";
    pub const CAPTURE_FAILED: &str = "CAPTURE_FAILED";
    pub const IMAGE_READ_FAILED: &str = "IMAGE_READ_FAILED";
    pub const OCR_LANGUAGE_UNAVAILABLE: &str = "OCR_LANGUAGE_UNAVAILABLE";
    pub const OCR_FAILED: &str = "OCR_FAILED";
    pub const UIA_FAILED: &str = "UIA_FAILED";
    pub const HELPER_EXECUTION_FAILED: &str = "HELPER_EXECUTION_FAILED";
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

    /// 对应 CLI 退出码：参数/目标/裁剪类返回 2，其余返回 1。
    pub fn exit_code(&self) -> i32 {
        match self.code.as_str() {
            error_codes::INVALID_CONFIG
            | error_codes::INVALID_TARGET
            | error_codes::INVALID_CROP_RECT => 2,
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

/// 强绑定窗口目标：防止多实例 PID/HWND 复用串号。
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowTarget {
    pub hwnd: String,
    pub pid: u32,
    pub process_start_time: String,
}

/// 像素矩形与尺寸。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PixelRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageSize {
    pub width: u32,
    pub height: u32,
}

/// 坐标系类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum CoordinateSpace {
    #[default]
    Window,
    Client,
}

/// 裁剪矩形输入（显式区分归一化与像素单位）。
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "unit", rename_all = "lowercase")]
pub enum CropRectInput {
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

/// 窗口列表过滤条件。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListWindowsFilter {
    pub process_name: Option<String>,
    pub title_contains: Option<String>,
    pub pid: Option<u32>,
    #[serde(default = "default_true")]
    pub include_minimized: bool,
    #[serde(default)]
    pub include_hidden: bool,
    #[serde(default)]
    pub include_cloaked: bool,
}

fn default_true() -> bool {
    true
}

fn default_ocr_language() -> String {
    "zh-Hans-CN".to_string()
}

fn default_ocr_scale() -> f64 {
    2.0
}

fn default_pixel_delta() -> u8 {
    12
}

fn default_min_changed_ratio() -> f64 {
    0.002
}

fn default_min_dhash_distance() -> u32 {
    2
}

fn default_max_depth() -> u32 {
    4
}

fn default_max_nodes() -> u32 {
    200
}

/// 原生辅助程序请求体。
#[derive(Debug, Deserialize)]
#[serde(tag = "command", rename_all = "snake_case")]
pub enum HelperRequest {
    ListWindows {
        #[serde(default)]
        filter: ListWindowsFilter,
    },
    InspectWindow {
        target: WindowTarget,
    },
    Capture {
        target: WindowTarget,
        #[serde(default)]
        crop: Option<CropRectInput>,
        #[serde(default, rename = "coordinateSpace")]
        coordinate_space: CoordinateSpace,
        #[serde(default, rename = "outputPath")]
        output_path: Option<String>,
        #[serde(default, rename = "includeBase64")]
        include_base64: bool,
    },
    Diff {
        #[serde(rename = "beforePath")]
        before_path: String,
        #[serde(rename = "afterPath")]
        after_path: String,
        #[serde(default = "default_pixel_delta", rename = "pixelDeltaThreshold")]
        pixel_delta_threshold: u8,
        #[serde(default = "default_min_changed_ratio", rename = "minChangedPixelRatio")]
        min_changed_pixel_ratio: f64,
        #[serde(default = "default_min_dhash_distance", rename = "minDHashDistance")]
        min_dhash_distance: u32,
    },
    OcrImage {
        #[serde(rename = "imagePath")]
        image_path: String,
        #[serde(default = "default_ocr_language")]
        language: String,
        #[serde(default = "default_ocr_scale", rename = "scaleFactor")]
        scale_factor: f64,
    },
    OcrWindow {
        target: WindowTarget,
        #[serde(default)]
        crop: Option<CropRectInput>,
        #[serde(default, rename = "coordinateSpace")]
        coordinate_space: CoordinateSpace,
        #[serde(default = "default_ocr_language")]
        language: String,
        #[serde(default = "default_ocr_scale", rename = "scaleFactor")]
        scale_factor: f64,
    },
    UiaTree {
        target: WindowTarget,
        #[serde(default = "default_max_depth", rename = "maxDepth")]
        max_depth: u32,
        #[serde(default = "default_max_nodes", rename = "maxNodes")]
        max_nodes: u32,
        #[serde(default, rename = "includeOffscreen")]
        include_offscreen: bool,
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

/// 顶层窗口只读元数据。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfoOutput {
    pub hwnd: String,
    pub pid: u32,
    pub process_start_time: String,
    pub process_start_time_iso: String,
    pub process_name: String,
    pub executable_path: String,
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
    pub z_order: u32,
}

/// `list_windows` 输出。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListWindowsOutput {
    pub schema_version: u32,
    pub windows: Vec<WindowInfoOutput>,
    pub total: usize,
    pub skipped_inaccessible: usize,
}

/// `inspect_window` 输出。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectWindowOutput {
    pub schema_version: u32,
    pub window: WindowInfoOutput,
    pub capturable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uncapturable_reason: Option<String>,
}

/// 帧指纹，用于零成本变化检测与空白帧诊断。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameFingerprint {
    pub sha256: String,
    pub d_hash: String,
    pub mean_luma: f64,
    pub luma_std_dev: f64,
    pub is_likely_blank: bool,
}

/// `capture` 输出。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureOutput {
    pub schema_version: u32,
    pub target: WindowTarget,
    pub window_size: ImageSize,
    pub coordinate_space: CoordinateSpace,
    pub applied_crop: PixelRect,
    pub image_size: ImageSize,
    pub dpi: u32,
    pub scale_factor: f64,
    pub output_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_base64: Option<String>,
    pub byte_length: usize,
    pub fingerprint: FrameFingerprint,
    pub captured_at: String,
    pub duration_ms: u64,
}

/// 变化判定阈值快照。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffThresholds {
    pub pixel_delta_threshold: u8,
    pub min_changed_pixel_ratio: f64,
    pub min_d_hash_distance: u32,
}

/// `diff` 输出。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffOutput {
    pub schema_version: u32,
    pub changed: bool,
    pub exact_match: bool,
    pub dimensions_match: bool,
    pub reason: String,
    pub before_size: ImageSize,
    pub after_size: ImageSize,
    pub changed_pixel_count: u64,
    pub total_pixel_count: u64,
    pub changed_pixel_ratio: f64,
    pub mean_abs_diff: f64,
    pub d_hash_distance: u32,
    pub changed_bounds: Option<PixelRect>,
    pub thresholds: DiffThresholds,
    pub duration_ms: u64,
}

/// OCR 词级与行级结构。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrWordOutput {
    pub text: String,
    pub bounds: PixelRect,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrLineOutput {
    pub text: String,
    pub bounds: PixelRect,
    pub words: Vec<OcrWordOutput>,
}

/// `ocr_image` / `ocr_window` 输出。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrOutput {
    pub schema_version: u32,
    pub engine: String,
    pub language: String,
    pub scale_factor: f64,
    pub image_size: ImageSize,
    pub text: String,
    pub normalized_text: String,
    pub text_sha256: String,
    pub lines: Vec<OcrLineOutput>,
    pub duration_ms: u64,
}

/// UIA 树节点输出。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiaNodeOutput {
    pub control_type: String,
    pub name: String,
    pub automation_id: String,
    pub class_name: String,
    pub bounds: PixelRect,
    pub is_enabled: bool,
    pub is_offscreen: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value_preview: Option<String>,
    pub children: Vec<UiaNodeOutput>,
}

/// `uia_tree` 输出。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiaTreeOutput {
    pub schema_version: u32,
    pub target: WindowTarget,
    pub root: UiaNodeOutput,
    pub node_count: u32,
    pub truncated: bool,
    pub max_depth_reached: bool,
    pub duration_ms: u64,
}

/// 轻量 RFC 4648 Base64 编码器，避免引入额外第三方依赖。
pub fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let mut chunks = input.chunks_exact(3);
    for chunk in &mut chunks {
        let n = ((chunk[0] as u32) << 16) | ((chunk[1] as u32) << 8) | (chunk[2] as u32);
        out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
        out.push(TABLE[(n & 0x3F) as usize] as char);
    }
    let rem = chunks.remainder();
    match rem.len() {
        1 => {
            let n = (rem[0] as u32) << 16;
            out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
            out.push('=');
            out.push('=');
        }
        2 => {
            let n = ((rem[0] as u32) << 16) | ((rem[1] as u32) << 8);
            out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
            out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
            out.push('=');
        }
        _ => {}
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_encodes_rfc4648_vectors() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
    }
}
