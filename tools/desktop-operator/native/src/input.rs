//! 受控 GUI 原子动作执行引擎（preflight / click / scroll / type_text / press_key）。
//!
//! 安全不变量：
//! - 每次操作前/后均强校验 hwnd + pid + processStartTime 三元组（TOCTOU 双验）；
//! - 坐标类操作（click / scroll）强制非空 allowedRegions 且执行 WindowFromPoint + GA_ROOT 防遮挡校验；
//! - 坐标映射基于虚拟桌面（SM_*VIRTUALSCREEN + MOUSEEVENTF_VIRTUALDESK），兼容多屏负坐标与 DPI 缩放；
//! - type_text 仅用 SendInput(KEYEVENTF_UNICODE)，零剪贴板触碰，硬拒绝控制符与换行；
//!   每批 32 个 UTF-16 码元发送前均复核 GetForegroundWindow() == target_hwnd；
//! - SendInput 返回值必须等于预期事件数，否则显式报 INPUT_INJECTION_BLOCKED（暴露 UIPI/Low Integrity 拦截）。

use std::time::Instant;

use serde_json::json;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYBD_EVENT_FLAGS,
    KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL,
    MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN,
    MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL, MOUSEINPUT, VIRTUAL_KEY,
    VK_BACK, VK_CONTROL, VK_DOWN, VK_END, VK_ESCAPE, VK_HOME, VK_LEFT, VK_RETURN, VK_RIGHT,
    VK_TAB, VK_UP,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
};

use crate::protocol::{
    error_codes, ClickOutput, CoordinateSpace, FocusPolicy, HelperError, IntPoint, MouseButton,
    PixelRect, PointInput, PreflightOutput, PressKeyOutput, RegionRectInput,
    ResolvedPointOutput, ScrollOutput, TypeTextOutput, WindowTarget, SCHEMA_VERSION,
};
use crate::window::{
    check_point_occlusion, check_window_state_blocker, ensure_foreground,
    ensure_window_operable_state, is_foreground_window, now_iso8601, verify_target_binding,
};

/// 单批 Unicode SendInput 最大 UTF-16 码元数（批间复核前台焦点）。
const UNICODE_CHUNK_SIZE: usize = 32;
/// 滚轮单次增量绝对值上限。
const MAX_SCROLL_DELTA: i32 = 2_400;
/// 文本硬上限（与 TS 端 HARD_MAX_TEXT_LENGTH 保持一致）。
const HARD_MAX_TEXT_LENGTH: usize = 2_000;

/// 虚拟桌面边界（支持多屏负坐标）。
#[derive(Debug, Clone, Copy)]
pub struct VirtualScreen {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

fn current_virtual_screen() -> VirtualScreen {
    unsafe {
        VirtualScreen {
            x: GetSystemMetrics(SM_XVIRTUALSCREEN),
            y: GetSystemMetrics(SM_YVIRTUALSCREEN),
            width: GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1),
            height: GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1),
        }
    }
}

/// 将虚拟桌面像素坐标转换为 SendInput `MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK` 的 0..=65535 坐标。
pub fn to_virtual_desktop_abs(screen_x: i32, screen_y: i32, vs: VirtualScreen) -> (i32, i32) {
    let w = (vs.width - 1).max(1) as f64;
    let h = (vs.height - 1).max(1) as f64;
    let nx = ((screen_x - vs.x) as f64 * 65_535.0 / w).round().clamp(0.0, 65_535.0) as i32;
    let ny = ((screen_y - vs.y) as f64 * 65_535.0 / h).round().clamp(0.0, 65_535.0) as i32;
    (nx, ny)
}

fn base_rect_for_space(bounds: PixelRect, client_bounds: PixelRect, space: CoordinateSpace) -> Result<PixelRect, HelperError> {
    let rect = match space {
        CoordinateSpace::Client => client_bounds,
        CoordinateSpace::Window => bounds,
    };
    if rect.width <= 0 || rect.height <= 0 {
        return Err(HelperError::with_details(
            error_codes::WINDOW_EMPTY_BOUNDS,
            "目标窗口坐标系区域宽高为空",
            json!({ "width": rect.width, "height": rect.height }),
        ));
    }
    Ok(rect)
}

/// 将归一化或像素点解析为局部坐标与屏幕坐标（严格限制在目标矩形内部）。
pub fn resolve_point(point: &PointInput, base: PixelRect) -> Result<ResolvedPointOutput, HelperError> {
    let (local_x, local_y) = match point {
        PointInput::Normalized { x, y } => {
            if !x.is_finite() || !y.is_finite() || *x < 0.0 || *x > 1.0 || *y < 0.0 || *y > 1.0 {
                return Err(HelperError::with_details(
                    error_codes::INVALID_POINT,
                    "归一化坐标 point 必须满足 0<=x<=1 且 0<=y<=1",
                    json!({ "x": x, "y": y }),
                ));
            }
            let max_x = (base.width - 1).max(0) as f64;
            let max_y = (base.height - 1).max(0) as f64;
            ((x * max_x).round() as i32, (y * max_y).round() as i32)
        }
        PointInput::Pixels { x, y } => {
            if *x < 0 || *y < 0 || *x >= base.width || *y >= base.height {
                return Err(HelperError::with_details(
                    error_codes::INVALID_POINT,
                    format!("像素坐标 ({x}, {y}) 超出目标区域 ({}x{})", base.width, base.height),
                    json!({ "x": x, "y": y, "width": base.width, "height": base.height }),
                ));
            }
            (*x, *y)
        }
    };

    Ok(ResolvedPointOutput {
        local_x,
        local_y,
        screen_x: base.x + local_x,
        screen_y: base.y + local_y,
    })
}

/// 将归一化或像素允许区域解析为局部矩形。
pub fn resolve_region(region: &RegionRectInput, base: PixelRect) -> Result<PixelRect, HelperError> {
    match region {
        RegionRectInput::Normalized { x, y, width, height } => {
            if !x.is_finite()
                || !y.is_finite()
                || !width.is_finite()
                || !height.is_finite()
                || *x < 0.0
                || *y < 0.0
                || *width <= 0.0
                || *height <= 0.0
                || x + width > 1.000_001
                || y + height > 1.000_001
            {
                return Err(HelperError::with_details(
                    error_codes::INVALID_REGION,
                    "归一化允许区域必须满足 0<=x,y 且 w,h>0 且 x+w<=1, y+h<=1",
                    json!({ "x": x, "y": y, "width": width, "height": height }),
                ));
            }
            let rx = (x * base.width as f64).floor() as i32;
            let ry = (y * base.height as f64).floor() as i32;
            let rw = ((width * base.width as f64).ceil() as i32).max(1);
            let rh = ((height * base.height as f64).ceil() as i32).max(1);
            let clamped_w = rw.min((base.width - rx).max(0));
            let clamped_h = rh.min((base.height - ry).max(0));
            Ok(PixelRect {
                x: rx,
                y: ry,
                width: clamped_w,
                height: clamped_h,
            })
        }
        RegionRectInput::Pixels { x, y, width, height } => {
            if *x < 0 || *y < 0 || *width <= 0 || *height <= 0 {
                return Err(HelperError::with_details(
                    error_codes::INVALID_REGION,
                    "像素允许区域必须为非负坐标且宽高为正整数",
                    json!({ "x": x, "y": y, "width": width, "height": height }),
                ));
            }
            Ok(PixelRect {
                x: *x,
                y: *y,
                width: *width,
                height: *height,
            })
        }
    }
}

/// 检查局部点是否落在任一允许区域内（左闭右开）。
pub fn point_in_any_region(local_x: i32, local_y: i32, regions: &[RegionRectInput], base: PixelRect) -> Result<bool, HelperError> {
    if regions.is_empty() {
        return Err(HelperError::new(
            error_codes::INVALID_REGION,
            "allowedRegions 不能为空（禁止无边界坐标操作）",
        ));
    }
    for region in regions {
        let r = resolve_region(region, base)?;
        if local_x >= r.x && local_x < r.x + r.width && local_y >= r.y && local_y < r.y + r.height {
            return Ok(true);
        }
    }
    Ok(false)
}

/// 校验 Unicode 输入文本（零控制字符、零换行、硬上限 2000 字符）。
pub fn validate_text_input(text: &str) -> Result<usize, HelperError> {
    if text.is_empty() {
        return Err(HelperError::new(
            error_codes::INVALID_INPUT,
            "text 不能为空",
        ));
    }
    let mut char_count = 0usize;
    for (idx, ch) in text.char_indices() {
        let cp = ch as u32;
        if cp <= 0x1F || cp == 0x7F {
            return Err(HelperError::with_details(
                error_codes::INVALID_INPUT,
                format!("text 包含被禁止的控制字符（0x{cp:02X}），禁止换行或控制序列"),
                json!({ "index": idx, "codePoint": cp }),
            ));
        }
        char_count += 1;
    }
    if char_count > HARD_MAX_TEXT_LENGTH {
        return Err(HelperError::with_details(
            error_codes::INVALID_INPUT,
            format!("text 长度（{char_count}）超过硬上限（{HARD_MAX_TEXT_LENGTH}）"),
            json!({ "charCount": char_count, "max": HARD_MAX_TEXT_LENGTH }),
        ));
    }
    Ok(char_count)
}

/// 解析严格白名单热键：返回 (normalized_name, use_ctrl, main_vk)。
pub fn resolve_allowed_key(raw: &str) -> Result<(String, bool, VIRTUAL_KEY), HelperError> {
    let normalized = raw.trim().to_ascii_lowercase();
    let (use_ctrl, vk) = match normalized.as_str() {
        "ctrl+a" => (true, VIRTUAL_KEY(0x41)),
        "ctrl+enter" => (true, VK_RETURN),
        "enter" => (false, VK_RETURN),
        "backspace" => (false, VK_BACK),
        "escape" => (false, VK_ESCAPE),
        "tab" => (false, VK_TAB),
        "up" => (false, VK_UP),
        "down" => (false, VK_DOWN),
        "left" => (false, VK_LEFT),
        "right" => (false, VK_RIGHT),
        "home" => (false, VK_HOME),
        "end" => (false, VK_END),
        _ => {
            return Err(HelperError::with_details(
                error_codes::DISALLOWED_KEY,
                format!("按键 \"{raw}\" 不在允许白名单内"),
                json!({ "key": raw }),
            ));
        }
    };
    Ok((normalized, use_ctrl, vk))
}

fn mouse_input(dx: i32, dy: i32, mouse_data: u32, flags: windows::Win32::UI::Input::KeyboardAndMouse::MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: mouse_data,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn key_input(vk: VIRTUAL_KEY, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

/// 调用 SendInput 并强校验实际注入计数；若小于预期立即报 INPUT_INJECTION_BLOCKED（暴露 UIPI 拦截）。
fn send_inputs_checked(inputs: &[INPUT]) -> Result<u32, HelperError> {
    if inputs.is_empty() {
        return Ok(0);
    }
    let expected = inputs.len() as u32;
    let sent = unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent != expected {
        return Err(HelperError::with_details(
            error_codes::INPUT_INJECTION_BLOCKED,
            format!(
                "SendInput 注入事件数不足（预期 {expected}，实际 {sent}），疑似被 UIPI/完整性级别拦截"
            ),
            json!({ "expected": expected, "sent": sent }),
        ));
    }
    Ok(sent)
}

/// T0 只读预检：零输入注入、不抢焦点、不还原最小化窗口。
pub fn execute_preflight(
    target: &WindowTarget,
    coordinate_space: CoordinateSpace,
    point: Option<&PointInput>,
    allowed_regions: Option<&[RegionRectInput]>,
) -> Result<PreflightOutput, HelperError> {
    let verified = verify_target_binding(target)?;
    let mut blockers: Vec<String> = Vec::new();

    if let Some(code) = check_window_state_blocker(&verified.snapshot) {
        blockers.push(code.to_string());
    }

    let is_fg = verified.snapshot.is_foreground;
    if !is_fg {
        blockers.push(error_codes::WINDOW_NOT_FOREGROUND.to_string());
    }

    let mut resolved_point: Option<ResolvedPointOutput> = None;
    let mut in_allowed_region: Option<bool> = None;
    let mut occluded: Option<bool> = None;
    let mut hit_root_hwnd: Option<String> = None;

    if let Some(pt) = point {
        let base_res = base_rect_for_space(
            verified.snapshot.bounds,
            verified.snapshot.client_bounds,
            coordinate_space,
        );
        match base_res {
            Ok(base) => {
                let rp = resolve_point(pt, base)?;
                if let Some(regions) = allowed_regions {
                    if !regions.is_empty() {
                        let inside = point_in_any_region(rp.local_x, rp.local_y, regions, base)?;
                        in_allowed_region = Some(inside);
                        if !inside {
                            blockers.push(error_codes::OUT_OF_ALLOWED_REGION.to_string());
                        }
                    }
                }
                let (is_occ, root_hex) = check_point_occlusion(verified.hwnd, rp.screen_x, rp.screen_y);
                occluded = Some(is_occ);
                hit_root_hwnd = root_hex;
                if is_occ {
                    blockers.push(error_codes::TARGET_OCCLUDED.to_string());
                }
                resolved_point = Some(rp);
            }
            Err(err) => {
                blockers.push(err.code);
            }
        }
    }

    Ok(PreflightOutput {
        schema_version: SCHEMA_VERSION,
        checked_at: now_iso8601(),
        target: verified.target,
        window: verified.snapshot,
        operable: blockers.is_empty(),
        blockers,
        is_foreground: is_fg,
        resolved_point,
        in_allowed_region,
        occluded,
        hit_root_hwnd,
    })
}

/// T1/T3 区域受限点击。
#[allow(clippy::too_many_arguments)]
pub fn execute_click(
    target: &WindowTarget,
    point: &PointInput,
    allowed_regions: &[RegionRectInput],
    button: MouseButton,
    click_count: u8,
    coordinate_space: CoordinateSpace,
    focus_policy: FocusPolicy,
) -> Result<ClickOutput, HelperError> {
    if click_count != 1 && click_count != 2 {
        return Err(HelperError::with_details(
            error_codes::INVALID_INPUT,
            format!("clickCount 必须是 1 或 2，收到: {click_count}"),
            json!({ "clickCount": click_count }),
        ));
    }

    let started = Instant::now();
    let verified = verify_target_binding(target)?;
    ensure_window_operable_state(&verified.snapshot)?;

    let base = base_rect_for_space(
        verified.snapshot.bounds,
        verified.snapshot.client_bounds,
        coordinate_space,
    )?;
    let rp = resolve_point(point, base)?;
    if !point_in_any_region(rp.local_x, rp.local_y, allowed_regions, base)? {
        return Err(HelperError::with_details(
            error_codes::OUT_OF_ALLOWED_REGION,
            format!("目标点 ({}, {}) 不在任何允许区域内，已拦截点击", rp.local_x, rp.local_y),
            json!({ "localX": rp.local_x, "localY": rp.local_y }),
        ));
    }

    let activated = ensure_foreground(verified.hwnd, focus_policy)?;

    // 置前/确认前景后复核遮挡，防止刚置前瞬间被系统弹窗覆盖
    let (is_occ, root_hex) = check_point_occlusion(verified.hwnd, rp.screen_x, rp.screen_y);
    if is_occ {
        return Err(HelperError::with_details(
            error_codes::TARGET_OCCLUDED,
            "目标点击坐标被其他窗口遮挡，已拦截点击",
            json!({
                "screenX": rp.screen_x,
                "screenY": rp.screen_y,
                "hitRootHwnd": root_hex,
            }),
        ));
    }

    let vs = current_virtual_screen();
    let (abs_x, abs_y) = to_virtual_desktop_abs(rp.screen_x, rp.screen_y, vs);
    let (down_flag, up_flag) = match button {
        MouseButton::Left => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
        MouseButton::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
    };

    let mut inputs = Vec::with_capacity(1 + (click_count as usize) * 2);
    inputs.push(mouse_input(
        abs_x,
        abs_y,
        0,
        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
    ));
    for _ in 0..click_count {
        inputs.push(mouse_input(0, 0, 0, down_flag));
        inputs.push(mouse_input(0, 0, 0, up_flag));
    }

    let injected = send_inputs_checked(&inputs)?;
    let _post = verify_target_binding(&verified.target)?;

    Ok(ClickOutput {
        schema_version: SCHEMA_VERSION,
        executed_at: now_iso8601(),
        action: "click",
        target: verified.target,
        activated,
        screen_point: IntPoint { x: rp.screen_x, y: rp.screen_y },
        local_point: IntPoint { x: rp.local_x, y: rp.local_y },
        button,
        click_count,
        events_injected: injected,
        post_verified: true,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

/// T1 区域受限滚轮滚动。
#[allow(clippy::too_many_arguments)]
pub fn execute_scroll(
    target: &WindowTarget,
    point: &PointInput,
    allowed_regions: &[RegionRectInput],
    delta_x: i32,
    delta_y: i32,
    coordinate_space: CoordinateSpace,
    focus_policy: FocusPolicy,
) -> Result<ScrollOutput, HelperError> {
    if !(-MAX_SCROLL_DELTA..=MAX_SCROLL_DELTA).contains(&delta_x)
        || !(-MAX_SCROLL_DELTA..=MAX_SCROLL_DELTA).contains(&delta_y)
        || (delta_x == 0 && delta_y == 0)
    {
        return Err(HelperError::with_details(
            error_codes::INVALID_INPUT,
            format!("滚动增量非法（范围 [-{MAX_SCROLL_DELTA}, {MAX_SCROLL_DELTA}] 且不可同为 0）"),
            json!({ "deltaX": delta_x, "deltaY": delta_y }),
        ));
    }

    let started = Instant::now();
    let verified = verify_target_binding(target)?;
    ensure_window_operable_state(&verified.snapshot)?;

    let base = base_rect_for_space(
        verified.snapshot.bounds,
        verified.snapshot.client_bounds,
        coordinate_space,
    )?;
    let rp = resolve_point(point, base)?;
    if !point_in_any_region(rp.local_x, rp.local_y, allowed_regions, base)? {
        return Err(HelperError::with_details(
            error_codes::OUT_OF_ALLOWED_REGION,
            format!("目标点 ({}, {}) 不在任何允许区域内，已拦截滚动", rp.local_x, rp.local_y),
            json!({ "localX": rp.local_x, "localY": rp.local_y }),
        ));
    }

    let activated = ensure_foreground(verified.hwnd, focus_policy)?;

    let (is_occ, root_hex) = check_point_occlusion(verified.hwnd, rp.screen_x, rp.screen_y);
    if is_occ {
        return Err(HelperError::with_details(
            error_codes::TARGET_OCCLUDED,
            "目标滚动坐标被其他窗口遮挡，已拦截滚动",
            json!({
                "screenX": rp.screen_x,
                "screenY": rp.screen_y,
                "hitRootHwnd": root_hex,
            }),
        ));
    }

    let vs = current_virtual_screen();
    let (abs_x, abs_y) = to_virtual_desktop_abs(rp.screen_x, rp.screen_y, vs);

    let mut inputs = Vec::with_capacity(3);
    inputs.push(mouse_input(
        abs_x,
        abs_y,
        0,
        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
    ));
    if delta_y != 0 {
        inputs.push(mouse_input(0, 0, delta_y as u32, MOUSEEVENTF_WHEEL));
    }
    if delta_x != 0 {
        inputs.push(mouse_input(0, 0, delta_x as u32, MOUSEEVENTF_HWHEEL));
    }

    let injected = send_inputs_checked(&inputs)?;
    let _post = verify_target_binding(&verified.target)?;

    Ok(ScrollOutput {
        schema_version: SCHEMA_VERSION,
        executed_at: now_iso8601(),
        action: "scroll",
        target: verified.target,
        activated,
        screen_point: IntPoint { x: rp.screen_x, y: rp.screen_y },
        local_point: IntPoint { x: rp.local_x, y: rp.local_y },
        delta_x,
        delta_y,
        events_injected: injected,
        post_verified: true,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

/// T2 Unicode 文本键入（零剪贴板触碰，按 32 UTF-16 码元分批且批间复核前台焦点）。
pub fn execute_type_text(
    target: &WindowTarget,
    text: &str,
    focus_policy: FocusPolicy,
) -> Result<TypeTextOutput, HelperError> {
    let char_count = validate_text_input(text)?;
    let utf16_units: Vec<u16> = text.encode_utf16().collect();

    let started = Instant::now();
    let verified = verify_target_binding(target)?;
    ensure_window_operable_state(&verified.snapshot)?;
    let activated = ensure_foreground(verified.hwnd, focus_policy)?;

    let mut total_injected: u32 = 0;
    for chunk in utf16_units.chunks(UNICODE_CHUNK_SIZE) {
        if !is_foreground_window(verified.hwnd) {
            return Err(HelperError::with_details(
                error_codes::FOCUS_LOST_DURING_INPUT,
                "键入过程中目标窗口失去前台焦点，已立即中止防止输入落入其他窗口",
                json!({ "injectedEventsBeforeAbort": total_injected }),
            ));
        }

        let mut inputs = Vec::with_capacity(chunk.len() * 2);
        for &unit in chunk {
            inputs.push(key_input(VIRTUAL_KEY(0), unit, KEYEVENTF_UNICODE));
            inputs.push(key_input(
                VIRTUAL_KEY(0),
                unit,
                KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
            ));
        }
        total_injected += send_inputs_checked(&inputs)?;
    }

    let _post = verify_target_binding(&verified.target)?;

    Ok(TypeTextOutput {
        schema_version: SCHEMA_VERSION,
        executed_at: now_iso8601(),
        action: "type_text",
        target: verified.target,
        activated,
        char_count,
        utf16_unit_count: utf16_units.len(),
        events_injected: total_injected,
        post_verified: true,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

/// T2/T3 白名单按键/组合键执行（组合键失败路径确保释放 Ctrl 防止卡键）。
pub fn execute_press_key(
    target: &WindowTarget,
    raw_key: &str,
    focus_policy: FocusPolicy,
) -> Result<PressKeyOutput, HelperError> {
    let (normalized_key, use_ctrl, main_vk) = resolve_allowed_key(raw_key)?;

    let started = Instant::now();
    let verified = verify_target_binding(target)?;
    ensure_window_operable_state(&verified.snapshot)?;
    let activated = ensure_foreground(verified.hwnd, focus_policy)?;

    let injected: u32 = if use_ctrl {
        let mut total = send_inputs_checked(&[key_input(VK_CONTROL, 0, KEYBD_EVENT_FLAGS(0))])?;
        let main_res = send_inputs_checked(&[
            key_input(main_vk, 0, KEYBD_EVENT_FLAGS(0)),
            key_input(main_vk, 0, KEYEVENTF_KEYUP),
        ]);
        // 无论主键是否成功，务必尝试释放 Ctrl 键避免系统卡键
        let release_res = send_inputs_checked(&[key_input(VK_CONTROL, 0, KEYEVENTF_KEYUP)]);
        total += main_res?;
        total += release_res?;
        total
    } else {
        send_inputs_checked(&[
            key_input(main_vk, 0, KEYBD_EVENT_FLAGS(0)),
            key_input(main_vk, 0, KEYEVENTF_KEYUP),
        ])?
    };

    let _post = verify_target_binding(&verified.target)?;

    Ok(PressKeyOutput {
        schema_version: SCHEMA_VERSION,
        executed_at: now_iso8601(),
        action: "press_key",
        target: verified.target,
        activated,
        key: normalized_key,
        events_injected: injected,
        post_verified: true,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn virtual_desktop_mapping_handles_negative_multi_monitor_coords() {
        let vs = VirtualScreen {
            x: -1920,
            y: 0,
            width: 3840,
            height: 1080,
        };
        assert_eq!(to_virtual_desktop_abs(-1920, 0, vs), (0, 0));
        assert_eq!(to_virtual_desktop_abs(1919, 1079, vs), (65_535, 65_535));
        let (mx, my) = to_virtual_desktop_abs(0, 540, vs);
        assert!((mx - 32_776).abs() <= 20);
        assert!((my - 32_798).abs() <= 40);
    }

    #[test]
    fn resolve_point_and_region_enforce_boundaries() {
        let base = PixelRect { x: 100, y: 200, width: 800, height: 600 };
        let rp = resolve_point(&PointInput::Normalized { x: 0.5, y: 0.5 }, base).unwrap();
        assert_eq!(rp.local_x, 400);
        assert_eq!(rp.local_y, 300);
        assert_eq!(rp.screen_x, 500);
        assert_eq!(rp.screen_y, 500);

        assert_eq!(
            resolve_point(&PointInput::Pixels { x: 800, y: 10 }, base).unwrap_err().code,
            error_codes::INVALID_POINT
        );

        let regions = vec![RegionRectInput::Normalized { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }];
        assert!(point_in_any_region(400, 300, &regions, base).unwrap());
        assert!(!point_in_any_region(10, 10, &regions, base).unwrap());
        assert_eq!(
            point_in_any_region(400, 300, &[], base).unwrap_err().code,
            error_codes::INVALID_REGION
        );
    }

    #[test]
    fn validate_text_input_rejects_control_chars_and_newlines() {
        assert_eq!(validate_text_input("你好世界 123!").unwrap(), 9);
        assert_eq!(validate_text_input("").unwrap_err().code, error_codes::INVALID_INPUT);
        assert_eq!(validate_text_input("a\nb").unwrap_err().code, error_codes::INVALID_INPUT);
        assert_eq!(validate_text_input("a\rb").unwrap_err().code, error_codes::INVALID_INPUT);
        assert_eq!(validate_text_input("a\0b").unwrap_err().code, error_codes::INVALID_INPUT);
        assert_eq!(validate_text_input(&"a".repeat(2001)).unwrap_err().code, error_codes::INVALID_INPUT);
    }

    #[test]
    fn resolve_allowed_key_enforces_strict_whitelist() {
        assert_eq!(resolve_allowed_key("ctrl+enter").unwrap().0, "ctrl+enter");
        assert!(resolve_allowed_key("CTRL+A").unwrap().1);
        assert!(!resolve_allowed_key("escape").unwrap().1);

        for forbidden in ["alt+f4", "win+r", "ctrl+v", "delete", "shift+delete", "alt+tab"] {
            assert_eq!(
                resolve_allowed_key(forbidden).unwrap_err().code,
                error_codes::DISALLOWED_KEY
            );
        }
    }
}
