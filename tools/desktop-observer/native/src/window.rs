//! 窗口枚举、状态检测与强身份绑定校验（hwnd + pid + processStartTime）。
//! 严禁调用任何修改焦点、激活、还原、显示或输入注入的 Win32 API。

use std::ffi::c_void;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::json;
use windows::core::PWSTR;
use windows::Win32::Foundation::{
    CloseHandle, ERROR_ACCESS_DENIED, FILETIME, HANDLE, HWND, LPARAM, POINT, RECT,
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
    EnumWindows, GetClassNameW, GetClientRect, GetForegroundWindow, GetWindowRect,
    GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindow,
    IsWindowVisible, IsZoomed,
};

use crate::protocol::{
    error_codes, HelperError, InspectWindowOutput, ListWindowsFilter, ListWindowsOutput, PixelRect,
    WindowInfoOutput, WindowState, WindowTarget, SCHEMA_VERSION,
};

/// 1601-01-01 与 1970-01-01 之间的 100ns 计数偏移。
const FILETIME_UNIX_EPOCH_DIFF_100NS: u64 = 116_444_736_000_000_000;

/// 经强绑定校验后的窗口句柄及完整元数据。
#[derive(Debug, Clone)]
pub struct VerifiedWindow {
    pub hwnd: HWND,
    pub info: WindowInfoOutput,
    pub client_offset_x: i32,
    pub client_offset_y: i32,
}

/// 在进程启动最早期启用 PER_MONITOR_AWARE_V2 DPI 感知，避免截图与坐标被缩放截断。
pub fn enable_per_monitor_dpi_awareness() {
    unsafe {
        if let Err(err) = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) {
            eprintln!("desktop-observer-helper: 设置 PER_MONITOR_AWARE_V2 失败（可忽略若宿主已设置）: {err}");
        }
    }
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

    let handle_val = parsed as usize as isize;
    Ok((handle_val, format_hwnd(parsed)))
}

/// 统一格式化 HWND 为 "0x" + 至少 8 位大写十六进制。
pub fn format_hwnd(raw: u64) -> String {
    format!("0x{raw:08X}")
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

/// 将 Win32 FILETIME（100ns）转换为 UTC ISO-8601 字符串。
pub fn filetime_to_iso8601(ft_100ns: u64) -> String {
    if ft_100ns < FILETIME_UNIX_EPOCH_DIFF_100NS {
        return "1970-01-01T00:00:00.000Z".to_string();
    }
    let unix_100ns = ft_100ns - FILETIME_UNIX_EPOCH_DIFF_100NS;
    let total_secs = unix_100ns / 10_000_000;
    let millis = (unix_100ns % 10_000_000) / 10_000;
    unix_secs_to_iso8601(total_secs, millis as u32)
}

/// 获取当前系统 UTC ISO-8601 时间戳（精确到毫秒）。
pub fn now_iso8601() -> String {
    match SystemTime::now().duration_since(UNIX_EPOCH) {
        Ok(dur) => unix_secs_to_iso8601(dur.as_secs(), dur.subsec_millis()),
        Err(_) => "1970-01-01T00:00:00.000Z".to_string(),
    }
}

/// 使用 Howard Hinnant 算法把 Unix 秒 + 毫秒格式化为 ISO-8601 UTC 字符串。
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
    executable_path: String,
    process_name: String,
}

/// 读取进程创建时间与可执行文件路径（仅请求最低权限 PROCESS_QUERY_LIMITED_INFORMATION）。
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
        executable_path,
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

/// 读取窗口完整只读元数据（调用方需保证 hwnd 有效且已完成进程身份查询）。
fn build_window_info(
    hwnd: HWND,
    pid: u32,
    identity: &ProcessIdentity,
    z_order: u32,
    foreground_hwnd: HWND,
) -> (WindowInfoOutput, i32, i32) {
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
    let client_offset_x = client_origin.x - win_rect.left;
    let client_offset_y = client_origin.y - win_rect.top;

    let is_minimized = unsafe { IsIconic(hwnd).as_bool() };
    let is_visible = unsafe { IsWindowVisible(hwnd).as_bool() };
    let is_maximized = unsafe { IsZoomed(hwnd).as_bool() };
    let is_cloaked = is_window_cloaked(hwnd);
    let is_foreground = hwnd == foreground_hwnd;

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

    let info = WindowInfoOutput {
        hwnd: format_hwnd(hwnd.0 as usize as u64),
        pid,
        process_start_time: identity.start_time.to_string(),
        process_start_time_iso: filetime_to_iso8601(identity.start_time),
        process_name: identity.process_name.clone(),
        executable_path: identity.executable_path.clone(),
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
        z_order,
    };

    (info, client_offset_x, client_offset_y)
}

/// 计算指定 HWND 在当前顶层 Z-order 中的顺序（只读）。
fn find_z_order(target_hwnd: HWND) -> u32 {
    struct ZOrderCtx {
        target: HWND,
        index: u32,
        found: Option<u32>,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> windows::core::BOOL {
        let ctx = &mut *(lparam.0 as *mut ZOrderCtx);
        if hwnd == ctx.target {
            ctx.found = Some(ctx.index);
            return false.into();
        }
        ctx.index += 1;
        true.into()
    }

    let mut ctx = ZOrderCtx {
        target: target_hwnd,
        index: 0,
        found: None,
    };
    unsafe {
        let _ = EnumWindows(Some(enum_proc), LPARAM(&mut ctx as *mut ZOrderCtx as isize));
    }
    ctx.found.unwrap_or(0)
}

/// 强绑定校验：检查 IsWindow -> pid 匹配 -> processStartTime 匹配。
/// 若任一环节不一致，立即返回结构化错误，绝不跳过校验。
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
                "进程创建时间不匹配（PID 可能已复用），已拦截防止串号 (pid={actual_pid})"
            ),
            json!({
                "hwnd": normalized_hwnd,
                "pid": actual_pid,
                "expectedProcessStartTime": expected_start.to_string(),
                "actualProcessStartTime": identity.start_time.to_string(),
            }),
        ));
    }

    let foreground = unsafe { GetForegroundWindow() };
    let z_order = find_z_order(hwnd);
    let (info, client_offset_x, client_offset_y) =
        build_window_info(hwnd, actual_pid, &identity, z_order, foreground);

    Ok(VerifiedWindow {
        hwnd,
        info,
        client_offset_x,
        client_offset_y,
    })
}

/// 校验窗口当前状态是否允许后台只读捕获（绝不自动还原、激活或显示）。
pub fn ensure_capturable(win: &VerifiedWindow) -> Result<(), HelperError> {
    if !win.info.is_visible {
        return Err(HelperError::with_details(
            error_codes::WINDOW_HIDDEN,
            format!("目标窗口处于隐藏/托盘状态，不会自动唤出 (hwnd={})", win.info.hwnd),
            json!({ "hwnd": win.info.hwnd, "state": win.info.state }),
        ));
    }
    if win.info.is_cloaked {
        return Err(HelperError::with_details(
            error_codes::WINDOW_CLOAKED,
            format!(
                "目标窗口被系统遮罩（如其他虚拟桌面或挂起 UWP），不会自动切换 (hwnd={})",
                win.info.hwnd
            ),
            json!({ "hwnd": win.info.hwnd, "state": win.info.state }),
        ));
    }
    if win.info.is_minimized {
        return Err(HelperError::with_details(
            error_codes::WINDOW_MINIMIZED,
            format!("目标窗口已最小化，Windows 不绘制画面且本工具不会自动还原 (hwnd={})", win.info.hwnd),
            json!({ "hwnd": win.info.hwnd, "state": win.info.state, "bounds": win.info.bounds }),
        ));
    }
    if win.info.bounds.width <= 0 || win.info.bounds.height <= 0 {
        return Err(HelperError::with_details(
            error_codes::WINDOW_EMPTY_BOUNDS,
            format!("目标窗口尺寸为空 (hwnd={})", win.info.hwnd),
            json!({ "hwnd": win.info.hwnd, "bounds": win.info.bounds }),
        ));
    }
    Ok(())
}

/// 执行 `inspect_window`：强绑定校验并返回实时状态及是否可捕获。
pub fn inspect_window(target: &WindowTarget) -> Result<InspectWindowOutput, HelperError> {
    let verified = verify_target_binding(target)?;
    let (capturable, uncapturable_reason) = match ensure_capturable(&verified) {
        Ok(()) => (true, None),
        Err(err) => (false, Some(err.code)),
    };

    Ok(InspectWindowOutput {
        schema_version: SCHEMA_VERSION,
        window: verified.info,
        capturable,
        uncapturable_reason,
    })
}

/// 判断进程名过滤条件（忽略大小写，兼容是否带 ".exe" 后缀）。
fn matches_process_name(actual: &str, expected: &str) -> bool {
    let a = actual.to_ascii_lowercase();
    let e = expected.trim().to_ascii_lowercase();
    let a_stem = a.strip_suffix(".exe").unwrap_or(&a);
    let e_stem = e.strip_suffix(".exe").unwrap_or(&e);
    a == e || a_stem == e_stem
}

/// 执行 `list_windows`：只读枚举顶层窗口元数据，不截图、不读正文。
pub fn list_windows(filter: &ListWindowsFilter) -> Result<ListWindowsOutput, HelperError> {
    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> windows::core::BOOL {
        let list = &mut *(lparam.0 as *mut Vec<HWND>);
        list.push(hwnd);
        true.into()
    }

    let mut handles: Vec<HWND> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(enum_proc), LPARAM(&mut handles as *mut Vec<HWND> as isize));
    }

    let foreground = unsafe { GetForegroundWindow() };
    let mut windows = Vec::new();
    let mut skipped_inaccessible = 0usize;

    for (z_idx, hwnd) in handles.into_iter().enumerate() {
        let is_visible = unsafe { IsWindowVisible(hwnd).as_bool() };
        if !filter.include_hidden && !is_visible {
            continue;
        }
        let is_minimized = unsafe { IsIconic(hwnd).as_bool() };
        if !filter.include_minimized && is_minimized {
            continue;
        }
        let is_cloaked = is_window_cloaked(hwnd);
        if !filter.include_cloaked && is_cloaked {
            continue;
        }

        let mut pid: u32 = 0;
        unsafe {
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
        }
        if pid == 0 {
            continue;
        }
        if let Some(filter_pid) = filter.pid {
            if pid != filter_pid {
                continue;
            }
        }

        let identity = match query_process_identity(pid) {
            Ok(id) => id,
            Err(_) => {
                // 提权系统进程等无法读取创建时间，无法构造强绑定目标，安全跳过并计数
                skipped_inaccessible += 1;
                continue;
            }
        };

        if let Some(ref proc_filter) = filter.process_name {
            if !proc_filter.trim().is_empty()
                && !matches_process_name(&identity.process_name, proc_filter)
            {
                continue;
            }
        }

        let (info, _, _) = build_window_info(hwnd, pid, &identity, z_idx as u32, foreground);

        if let Some(ref title_filter) = filter.title_contains {
            if !title_filter.is_empty()
                && !info
                    .title
                    .to_lowercase()
                    .contains(&title_filter.to_lowercase())
            {
                continue;
            }
        }

        windows.push(info);
    }

    let total = windows.len();
    Ok(ListWindowsOutput {
        schema_version: SCHEMA_VERSION,
        windows,
        total,
        skipped_inaccessible,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_hwnd_accepts_hex_and_decimal_and_rejects_invalid() {
        let (v, norm) = parse_hwnd("0x1a0b2c").expect("hex hwnd");
        assert_eq!(v, 0x1A0B2C);
        assert_eq!(norm, "0x001A0B2C");

        let (v2, norm2) = parse_hwnd("26").expect("decimal hwnd");
        assert_eq!(v2, 26);
        assert_eq!(norm2, "0x0000001A");

        assert!(parse_hwnd("0").is_err());
        assert!(parse_hwnd("0x0").is_err());
        assert!(parse_hwnd("").is_err());
        assert!(parse_hwnd("0xZZZ").is_err());
    }

    #[test]
    fn filetime_to_iso8601_matches_unix_epoch_and_known_date() {
        assert_eq!(
            filetime_to_iso8601(FILETIME_UNIX_EPOCH_DIFF_100NS),
            "1970-01-01T00:00:00.000Z"
        );
        // 2026-01-02T03:04:05.678Z
        // Unix 秒 = 1767323045 (经公历校验)
        let known_ft = FILETIME_UNIX_EPOCH_DIFF_100NS + 1_767_323_045 * 10_000_000 + 678 * 10_000;
        assert_eq!(filetime_to_iso8601(known_ft), "2026-01-02T03:04:05.678Z");
    }

    #[test]
    fn process_name_matching_is_case_and_ext_tolerant() {
        assert!(matches_process_name("Notepad.EXE", "notepad"));
        assert!(matches_process_name("notepad.exe", "NOTEPAD.EXE"));
        assert!(!matches_process_name("calc.exe", "notepad"));
    }
}
