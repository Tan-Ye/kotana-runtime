//! 窗口强身份绑定校验（hwnd + pid + processStartTime）、状态检查、
//! 严格前景/可控置前检查与像素级防遮挡校验（WindowFromPoint + GA_ROOT）。
//!
//! 硬性红线：
//! - 绝不按进程名/标题盲抓或操控窗口；
//! - 绝不调用 ShowWindow(SW_RESTORE) 还原最小化窗口；
//! - TARGET_OCCLUDED 诊断严禁返回遮挡窗口的标题或进程名，防止泄露私密窗口信息。

use std::ffi::c_void;
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::json;
use windows::core::PWSTR;
use windows::Win32::Foundation::{
    CloseHandle, ERROR_ACCESS_DENIED, FILETIME, HANDLE, HWND, POINT, RECT,
};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::Graphics::Gdi::ClientToScreen;
use windows::Win32::System::Threading::{
    GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::HiDpi::{
    GetDpiForWindow, SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetAncestor, GetClassNameW, GetClientRect, GetForegroundWindow, GetWindowRect,
    GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindow,
    IsWindowVisible, IsZoomed, SetForegroundWindow, WindowFromPoint, GA_ROOT,
};

use crate::protocol::{
    error_codes, FocusPolicy, HelperError, PixelRect, RestoreForegroundOutput, WindowSnapshot,
    WindowState, WindowTarget, SCHEMA_VERSION,
};

/// 经强绑定校验后的窗口句柄及快照。
#[derive(Debug, Clone)]
pub struct VerifiedWindow {
    pub hwnd: HWND,
    pub snapshot: WindowSnapshot,
    pub target: WindowTarget,
}

/// 在进程启动最早期启用 PER_MONITOR_AWARE_V2 DPI 感知，确保坐标换算与像素命中一致。
pub fn enable_per_monitor_dpi_awareness() {
    unsafe {
        if let Err(err) = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) {
            eprintln!("desktop-operator-helper: 设置 PER_MONITOR_AWARE_V2 失败（可忽略若宿主已设置）: {err}");
        }
    }
}

/// 格式化 HWND 为 "0x" + 至少 8 位大写十六进制。
pub fn format_hwnd(raw: u64) -> String {
    format!("0x{raw:08X}")
}

/// 获取当前系统 UTC ISO-8601 时间戳（精确到毫秒）。
pub fn now_iso8601() -> String {
    match SystemTime::now().duration_since(UNIX_EPOCH) {
        Ok(dur) => unix_secs_to_iso8601(dur.as_secs(), dur.subsec_millis()),
        Err(_) => "1970-01-01T00:00:00.000Z".to_string(),
    }
}

fn unix_secs_to_iso8601(total_secs: u64, millis: u32) -> String {
    let days = (total_secs / 86_400) as i64;
    let sec_of_day = total_secs % 86_400;
    let hour = sec_of_day / 3_600;
    let minute = (sec_of_day % 3_600) / 60;
    let second = sec_of_day % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { y + 1 } else { y };

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

/// 解析并规范化 HWND 字符串（支持十六进制 "0x..." 或十进制无符号整数，拒绝 0）。
pub fn parse_hwnd(raw: &str) -> Result<(isize, String), HelperError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(HelperError::new(
            error_codes::INVALID_TARGET,
            "hwnd 不能为空",
        ));
    }

    let parsed: u64 = if let Some(hex) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        if hex.is_empty() || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(HelperError::with_details(
                error_codes::INVALID_TARGET,
                format!("hwnd 十六进制格式非法: {raw}"),
                json!({ "hwnd": raw }),
            ));
        }
        u64::from_str_radix(hex, 16).map_err(|_| {
            HelperError::with_details(
                error_codes::INVALID_TARGET,
                format!("hwnd 超出 64 位无符号整数范围: {raw}"),
                json!({ "hwnd": raw }),
            )
        })?
    } else if trimmed.chars().all(|c| c.is_ascii_digit()) {
        trimmed.parse::<u64>().map_err(|_| {
            HelperError::with_details(
                error_codes::INVALID_TARGET,
                format!("hwnd 超出 64 位无符号整数范围: {raw}"),
                json!({ "hwnd": raw }),
            )
        })?
    } else {
        return Err(HelperError::with_details(
            error_codes::INVALID_TARGET,
            format!("hwnd 必须是 0x 十六进制或十进制正整数: {raw}"),
            json!({ "hwnd": raw }),
        ));
    };

    if parsed == 0 {
        return Err(HelperError::new(
            error_codes::INVALID_TARGET,
            "hwnd 不能为 0",
        ));
    }

    Ok((parsed as usize as isize, format_hwnd(parsed)))
}

/// 解析 `processStartTime`（100ns 无符号 FILETIME 十进制字符串，拒绝 0）。
pub fn parse_process_start_time(raw: &str) -> Result<u64, HelperError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || !trimmed.chars().all(|c| c.is_ascii_digit()) {
        return Err(HelperError::with_details(
            error_codes::INVALID_TARGET,
            format!("processStartTime 必须是无符号十进制整数字符串: {raw}"),
            json!({ "processStartTime": raw }),
        ));
    }
    let val = trimmed.parse::<u64>().map_err(|_| {
        HelperError::with_details(
            error_codes::INVALID_TARGET,
            format!("processStartTime 超出 u64 范围: {raw}"),
            json!({ "processStartTime": raw }),
        )
    })?;
    if val == 0 {
        return Err(HelperError::new(
            error_codes::INVALID_TARGET,
            "processStartTime 不能为 0",
        ));
    }
    Ok(val)
}

/// RAII 句柄守卫，确保 OpenProcess 返回句柄必被关闭。
struct OwnedHandle(HANDLE);

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

struct ProcessIdentity {
    start_time: u64,
    process_name: String,
}

fn query_process_identity(pid: u32) -> Result<ProcessIdentity, HelperError> {
    let raw_handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }
        .map_err(|err| {
            let win32_code = err.code().0 as u32;
            let is_denied = win32_code == ERROR_ACCESS_DENIED.0
                || win32_code == (0x8007_0000 | ERROR_ACCESS_DENIED.0);
            if is_denied {
                HelperError::with_details(
                    error_codes::ACCESS_DENIED,
                    format!("无权限读取进程身份信息 (pid={pid})"),
                    json!({ "pid": pid }),
                )
            } else {
                HelperError::with_details(
                    error_codes::WINDOW_NOT_FOUND,
                    format!("无法打开目标进程 (pid={pid}): {err}"),
                    json!({ "pid": pid }),
                )
            }
        })?;
    let handle = OwnedHandle(raw_handle);

    let mut creation = FILETIME::default();
    let mut exit = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();

    unsafe {
        GetProcessTimes(handle.0, &mut creation, &mut exit, &mut kernel, &mut user).map_err(
            |err| {
                HelperError::with_details(
                    error_codes::ACCESS_DENIED,
                    format!("读取进程创建时间失败 (pid={pid}): {err}"),
                    json!({ "pid": pid }),
                )
            },
        )?;
    }

    let start_time = ((creation.dwHighDateTime as u64) << 32) | (creation.dwLowDateTime as u64);

    let mut buf = vec![0u16; 1024];
    let mut len = buf.len() as u32;
    let executable_path = unsafe {
        if QueryFullProcessImageNameW(
            handle.0,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .is_ok()
        {
            String::from_utf16_lossy(&buf[..len as usize])
        } else {
            String::new()
        }
    };

    let process_name = Path::new(&executable_path)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();

    Ok(ProcessIdentity {
        start_time,
        process_name,
    })
}

fn read_window_title(hwnd: HWND) -> String {
    unsafe {
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return String::new();
        }
        let mut buf = vec![0u16; (len as usize) + 2];
        let copied = GetWindowTextW(hwnd, &mut buf);
        if copied <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..copied as usize])
    }
}

fn read_window_class(hwnd: HWND) -> String {
    unsafe {
        let mut buf = vec![0u16; 256];
        let copied = GetClassNameW(hwnd, &mut buf);
        if copied <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..copied as usize])
    }
}

fn is_window_cloaked(hwnd: HWND) -> bool {
    let mut cloaked: u32 = 0;
    let hr = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut c_void,
            std::mem::size_of::<u32>() as u32,
        )
    };
    hr.is_ok() && cloaked != 0
}

fn build_snapshot(hwnd: HWND, pid: u32, identity: &ProcessIdentity) -> WindowSnapshot {
    let mut win_rect = RECT::default();
    unsafe {
        let _ = GetWindowRect(hwnd, &mut win_rect);
    }
    let bounds = PixelRect {
        x: win_rect.left,
        y: win_rect.top,
        width: (win_rect.right - win_rect.left).max(0),
        height: (win_rect.bottom - win_rect.top).max(0),
    };

    let mut client_rect = RECT::default();
    let mut client_origin = POINT { x: 0, y: 0 };
    unsafe {
        let _ = GetClientRect(hwnd, &mut client_rect);
        let _ = ClientToScreen(hwnd, &mut client_origin);
    }
    let client_bounds = PixelRect {
        x: client_origin.x,
        y: client_origin.y,
        width: (client_rect.right - client_rect.left).max(0),
        height: (client_rect.bottom - client_rect.top).max(0),
    };

    let is_minimized = unsafe { IsIconic(hwnd).as_bool() };
    let is_visible = unsafe { IsWindowVisible(hwnd).as_bool() };
    let is_maximized = unsafe { IsZoomed(hwnd).as_bool() };
    let is_cloaked = is_window_cloaked(hwnd);
    let is_foreground = unsafe { GetForegroundWindow() == hwnd };

    let raw_dpi = unsafe { GetDpiForWindow(hwnd) };
    let dpi = if raw_dpi == 0 { 96 } else { raw_dpi };
    let scale_factor = ((dpi as f64 / 96.0) * 100.0).round() / 100.0;

    let state = if !is_visible {
        WindowState::Hidden
    } else if is_cloaked {
        WindowState::Cloaked
    } else if is_minimized {
        WindowState::Minimized
    } else if is_maximized {
        WindowState::Maximized
    } else {
        WindowState::Normal
    };

    WindowSnapshot {
        hwnd: format_hwnd(hwnd.0 as usize as u64),
        pid,
        process_start_time: identity.start_time.to_string(),
        process_name: identity.process_name.clone(),
        title: read_window_title(hwnd),
        class_name: read_window_class(hwnd),
        state,
        bounds,
        client_bounds,
        dpi,
        scale_factor,
        is_foreground,
        is_minimized,
        is_visible,
        is_cloaked,
    }
}

/// 强绑定校验：IsWindow -> pid 匹配 -> processStartTime 匹配。
pub fn verify_target_binding(target: &WindowTarget) -> Result<VerifiedWindow, HelperError> {
    let (hwnd_raw, normalized_hwnd) = parse_hwnd(&target.hwnd)?;
    if target.pid == 0 {
        return Err(HelperError::new(
            error_codes::INVALID_TARGET,
            "pid 必须是正整数",
        ));
    }
    let expected_start = parse_process_start_time(&target.process_start_time)?;
    let hwnd = HWND(hwnd_raw as *mut c_void);

    let exists = unsafe { IsWindow(Some(hwnd)).as_bool() };
    if !exists {
        return Err(HelperError::with_details(
            error_codes::WINDOW_NOT_FOUND,
            format!("目标窗口不存在或已关闭 (hwnd={normalized_hwnd})"),
            json!({ "hwnd": normalized_hwnd, "pid": target.pid }),
        ));
    }

    let mut actual_pid: u32 = 0;
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut actual_pid));
    }
    if actual_pid == 0 {
        return Err(HelperError::with_details(
            error_codes::WINDOW_NOT_FOUND,
            format!("无法解析目标窗口所属进程 (hwnd={normalized_hwnd})"),
            json!({ "hwnd": normalized_hwnd }),
        ));
    }
    if actual_pid != target.pid {
        return Err(HelperError::with_details(
            error_codes::WINDOW_BINDING_MISMATCH,
            format!(
                "窗口所属 PID 不匹配（期望 {}，实际 {}），已拦截防止串号",
                target.pid, actual_pid
            ),
            json!({
                "hwnd": normalized_hwnd,
                "expectedPid": target.pid,
                "actualPid": actual_pid,
            }),
        ));
    }

    let identity = query_process_identity(actual_pid)?;
    if identity.start_time != expected_start {
        return Err(HelperError::with_details(
            error_codes::WINDOW_BINDING_MISMATCH,
            format!(
                "进程创建时间不匹配（期望 {expected_start}，实际 {}），疑似 PID 复用，已拦截",
                identity.start_time
            ),
            json!({
                "hwnd": normalized_hwnd,
                "pid": actual_pid,
                "expectedProcessStartTime": expected_start.to_string(),
                "actualProcessStartTime": identity.start_time.to_string(),
            }),
        ));
    }

    let snapshot = build_snapshot(hwnd, actual_pid, &identity);
    Ok(VerifiedWindow {
        hwnd,
        snapshot,
        target: WindowTarget {
            hwnd: normalized_hwnd,
            pid: actual_pid,
            process_start_time: identity.start_time.to_string(),
        },
    })
}

/// 检查窗口是否处于可操作状态（拒绝隐藏、遮罩、最小化；绝不自动还原最小化窗口）。
pub fn check_window_state_blocker(snapshot: &WindowSnapshot) -> Option<&'static str> {
    if !snapshot.is_visible {
        Some(error_codes::WINDOW_HIDDEN)
    } else if snapshot.is_cloaked {
        Some(error_codes::WINDOW_CLOAKED)
    } else if snapshot.is_minimized {
        Some(error_codes::WINDOW_MINIMIZED)
    } else {
        None
    }
}

/// 强制校验窗口处于可操作状态。
pub fn ensure_window_operable_state(snapshot: &WindowSnapshot) -> Result<(), HelperError> {
    if let Some(code) = check_window_state_blocker(snapshot) {
        let message = match code {
            error_codes::WINDOW_HIDDEN => "目标窗口当前处于隐藏状态，已拒绝操作",
            error_codes::WINDOW_CLOAKED => "目标窗口当前处于 DWM 遮罩状态（如其他虚拟桌面），已拒绝操作",
            error_codes::WINDOW_MINIMIZED => "目标窗口当前处于最小化状态，策略禁止自动还原，已拒绝操作",
            _ => "目标窗口当前不可操作",
        };
        return Err(HelperError::with_details(
            code,
            message,
            json!({ "hwnd": snapshot.hwnd }),
        ));
    }
    Ok(())
}

/// 判断指定窗口当前是否为系统前台窗口。
pub fn is_foreground_window(hwnd: HWND) -> bool {
    unsafe { GetForegroundWindow() == hwnd }
}

/// 读取当前系统前台窗口句柄（十六进制）；为空则返回 None。
pub fn get_foreground_hwnd_hex() -> Option<String> {
    let fg = unsafe { GetForegroundWindow() };
    if fg.0.is_null() {
        None
    } else {
        Some(format_hwnd(fg.0 as usize as u64))
    }
}

/// 确保目标窗口拥有前台焦点，并在临时置前成功时返回置前前的原前台句柄。
/// - RequireForeground：非前台直接返回 WINDOW_NOT_FOREGROUND，绝不抢焦点；
/// - AllowActivate：仅对已通过状态检查（非最小化/非隐藏/非遮罩）的窗口调用 SetForegroundWindow，
///   并轮询复检最多 10 次 × 15ms；仍失败则返回 ACTIVATION_FAILED。
pub fn ensure_foreground(
    hwnd: HWND,
    policy: FocusPolicy,
) -> Result<(bool, Option<String>), HelperError> {
    if is_foreground_window(hwnd) {
        return Ok((false, None));
    }

    match policy {
        FocusPolicy::RequireForeground => Err(HelperError::with_details(
            error_codes::WINDOW_NOT_FOREGROUND,
            "目标窗口未处于前台，require_foreground 策略拒绝执行（绝不自动抢焦点）",
            json!({ "hwnd": format_hwnd(hwnd.0 as usize as u64) }),
        )),
        FocusPolicy::AllowActivate => {
            let target_hex = format_hwnd(hwnd.0 as usize as u64);
            let previous_fg = get_foreground_hwnd_hex().filter(|h| h != &target_hex);
            unsafe {
                let _ = SetForegroundWindow(hwnd);
            }
            for _ in 0..10 {
                if is_foreground_window(hwnd) {
                    return Ok((true, previous_fg));
                }
                thread::sleep(Duration::from_millis(15));
            }
            Err(HelperError::with_details(
                error_codes::ACTIVATION_FAILED,
                "尝试置前目标窗口失败，未能确认前台句柄匹配目标窗口，已拦截操作",
                json!({ "hwnd": target_hex }),
            ))
        }
    }
}

/// 尝试将前台焦点切回先前的窗口句柄；绝不调用 ShowWindow(SW_RESTORE) 还原最小化窗口，零输入注入。
pub fn restore_foreground_window(raw_hwnd: &str) -> Result<RestoreForegroundOutput, HelperError> {
    let started = Instant::now();
    let (hwnd_raw, normalized_hwnd) = parse_hwnd(raw_hwnd)?;
    let hwnd = HWND(hwnd_raw as *mut c_void);

    let finish = |restored: bool, already_foreground: bool, reason: Option<&str>| {
        RestoreForegroundOutput {
            schema_version: SCHEMA_VERSION,
            executed_at: now_iso8601(),
            action: "restore_foreground",
            hwnd: normalized_hwnd.clone(),
            restored,
            already_foreground,
            reason: reason.map(|s| s.to_string()),
            duration_ms: started.elapsed().as_millis() as u64,
        }
    };

    if !unsafe { IsWindow(Some(hwnd)).as_bool() } {
        return Ok(finish(false, false, Some(error_codes::WINDOW_NOT_FOUND)));
    }
    if !unsafe { IsWindowVisible(hwnd).as_bool() } {
        return Ok(finish(false, false, Some(error_codes::WINDOW_HIDDEN)));
    }
    if is_window_cloaked(hwnd) {
        return Ok(finish(false, false, Some(error_codes::WINDOW_CLOAKED)));
    }
    if unsafe { IsIconic(hwnd).as_bool() } {
        return Ok(finish(false, false, Some(error_codes::WINDOW_MINIMIZED)));
    }
    if is_foreground_window(hwnd) {
        return Ok(finish(true, true, None));
    }

    unsafe {
        let _ = SetForegroundWindow(hwnd);
    }
    for _ in 0..5 {
        if is_foreground_window(hwnd) {
            return Ok(finish(true, false, None));
        }
        thread::sleep(Duration::from_millis(15));
    }
    Ok(finish(false, false, Some("RESTORE_FAILED")))
}

/// 像素级防遮挡校验：调用 WindowFromPoint -> GetAncestor(GA_ROOT)，
/// 顶层命中句柄必须严格等于目标 hwnd。
/// 返回 `(is_occluded, hit_root_hwnd)`，严禁读取或返回遮挡窗口的标题/进程名。
pub fn check_point_occlusion(target_hwnd: HWND, screen_x: i32, screen_y: i32) -> (bool, Option<String>) {
    let hit = unsafe { WindowFromPoint(POINT { x: screen_x, y: screen_y }) };
    if hit.0.is_null() {
        return (true, None);
    }
    let root = unsafe { GetAncestor(hit, GA_ROOT) };
    let effective = if root.0.is_null() { hit } else { root };
    let root_hex = format_hwnd(effective.0 as usize as u64);
    (effective != target_hwnd, Some(root_hex))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_hwnd_accepts_hex_and_dec_and_rejects_invalid() {
        let (v1, s1) = parse_hwnd("0x1a2b").unwrap();
        assert_eq!(v1, 0x1a2b);
        assert_eq!(s1, "0x00001A2B");

        let (v2, s2) = parse_hwnd("255").unwrap();
        assert_eq!(v2, 255);
        assert_eq!(s2, "0x000000FF");

        assert_eq!(parse_hwnd("0x0").unwrap_err().code, error_codes::INVALID_TARGET);
        assert_eq!(parse_hwnd("").unwrap_err().code, error_codes::INVALID_TARGET);
        assert_eq!(parse_hwnd("not-hex").unwrap_err().code, error_codes::INVALID_TARGET);
    }

    #[test]
    fn parse_process_start_time_validates_u64() {
        assert_eq!(parse_process_start_time("133500000000000000").unwrap(), 133_500_000_000_000_000);
        assert_eq!(parse_process_start_time("0").unwrap_err().code, error_codes::INVALID_TARGET);
        assert_eq!(parse_process_start_time("-1").unwrap_err().code, error_codes::INVALID_TARGET);
        assert_eq!(parse_process_start_time("abc").unwrap_err().code, error_codes::INVALID_TARGET);
    }
}
