//! desktop-operator 原生辅助进程入口。
//! 启动即启用 PER_MONITOR_AWARE_V2 DPI 感知，从 stdin 读取单个 JSON 请求并向 stdout 输出单个 JSON 响应。

mod input;
mod protocol;
mod window;

use std::io::{self, Read, Write};
use std::process::ExitCode;

use protocol::{error_codes, HelperError, HelperRequest, HelperResponse};

fn dispatch(req: HelperRequest) -> Result<serde_json::Value, HelperError> {
    let value = match req {
        HelperRequest::Preflight {
            target,
            coordinate_space,
            point,
            allowed_regions,
        } => serde_json::to_value(input::execute_preflight(
            &target,
            coordinate_space,
            point.as_ref(),
            allowed_regions.as_deref(),
        )?),
        HelperRequest::Click {
            target,
            point,
            allowed_regions,
            button,
            click_count,
            coordinate_space,
            focus_policy,
        } => serde_json::to_value(input::execute_click(
            &target,
            &point,
            &allowed_regions,
            button,
            click_count,
            coordinate_space,
            focus_policy,
        )?),
        HelperRequest::Scroll {
            target,
            point,
            allowed_regions,
            delta_x,
            delta_y,
            coordinate_space,
            focus_policy,
        } => serde_json::to_value(input::execute_scroll(
            &target,
            &point,
            &allowed_regions,
            delta_x,
            delta_y,
            coordinate_space,
            focus_policy,
        )?),
        HelperRequest::TypeText {
            target,
            text,
            focus_policy,
        } => serde_json::to_value(input::execute_type_text(&target, &text, focus_policy)?),
        HelperRequest::PressKey {
            target,
            key,
            focus_policy,
        } => serde_json::to_value(input::execute_press_key(&target, &key, focus_policy)?),
        HelperRequest::RestoreForeground { hwnd } => {
            serde_json::to_value(window::restore_foreground_window(&hwnd)?)
        }
    };

    value.map_err(|err| {
        HelperError::new(
            error_codes::HELPER_EXECUTION_FAILED,
            format!("序列化响应失败: {err}"),
        )
    })
}

fn write_response(resp: &HelperResponse) {
    let mut stdout = io::stdout().lock();
    if let Ok(json) = serde_json::to_string(resp) {
        let _ = stdout.write_all(json.as_bytes());
        let _ = stdout.write_all(b"\n");
        let _ = stdout.flush();
    }
}

fn main() -> ExitCode {
    window::enable_per_monitor_dpi_awareness();

    let mut raw_input = String::new();
    if let Err(err) = io::stdin().read_to_string(&mut raw_input) {
        let h_err = HelperError::new(
            error_codes::INVALID_CONFIG,
            format!("读取 stdin 请求失败: {err}"),
        );
        let code = h_err.exit_code();
        write_response(&HelperResponse::err(h_err));
        return ExitCode::from(code as u8);
    }

    let request: HelperRequest = match serde_json::from_str(&raw_input) {
        Ok(req) => req,
        Err(err) => {
            let h_err = HelperError::new(
                error_codes::INVALID_CONFIG,
                format!("解析 JSON 请求失败: {err}"),
            );
            let code = h_err.exit_code();
            write_response(&HelperResponse::err(h_err));
            return ExitCode::from(code as u8);
        }
    };

    match dispatch(request) {
        Ok(data) => {
            write_response(&HelperResponse::ok(data));
            ExitCode::SUCCESS
        }
        Err(err) => {
            let code = err.exit_code();
            write_response(&HelperResponse::err(err));
            ExitCode::from(code as u8)
        }
    }
}

#[cfg(test)]
mod integration_tests {
    //! 自建安全测试窗口集成测试：
    //! - 仅操作本测试进程创建并立即销毁的 WS_EX_NOACTIVATE 离屏窗口；
    //! - 严禁触碰宿主机任何外部窗口，严禁调用 SendInput 或抢占用户焦点！

    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::{AtomicU32, Ordering};

    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, PeekMessageW,
        RegisterClassW, ShowWindow, TranslateMessage, MSG, PM_REMOVE, SW_MINIMIZE,
        SW_SHOWNOACTIVATE, WNDCLASSW, WS_EX_NOACTIVATE, WS_OVERLAPPEDWINDOW,
    };

    use super::*;
    use crate::protocol::{
        CoordinateSpace, FocusPolicy, MouseButton, PointInput, RegionRectInput, WindowTarget,
    };

    static CLASS_SEQ: AtomicU32 = AtomicU32::new(1);

    fn wide_null(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    unsafe extern "system" fn test_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    fn pump_messages() {
        unsafe {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    }

    fn current_process_start_time() -> String {
        let mut creation = windows::Win32::Foundation::FILETIME::default();
        let mut exit = windows::Win32::Foundation::FILETIME::default();
        let mut kernel = windows::Win32::Foundation::FILETIME::default();
        let mut user = windows::Win32::Foundation::FILETIME::default();
        unsafe {
            GetProcessTimes(
                GetCurrentProcess(),
                &mut creation,
                &mut exit,
                &mut kernel,
                &mut user,
            )
            .expect("GetProcessTimes");
        }
        let val = ((creation.dwHighDateTime as u64) << 32) | (creation.dwLowDateTime as u64);
        val.to_string()
    }

    struct SafeTestWindow {
        hwnd: HWND,
        target: WindowTarget,
    }

    impl SafeTestWindow {
        fn create() -> Self {
            window::enable_per_monitor_dpi_awareness();
            let seq = CLASS_SEQ.fetch_add(1, Ordering::Relaxed);
            let class_name = format!(
                "KotanaDesktopOperatorTest_{}_{}",
                std::process::id(),
                seq
            );
            let class_w = wide_null(&class_name);
            let title_w = wide_null("DesktopOperatorSafeTest");
            let hinst = unsafe { GetModuleHandleW(None).expect("module handle") };
            let wc = WNDCLASSW {
                lpfnWndProc: Some(test_wnd_proc),
                hInstance: hinst.into(),
                lpszClassName: PCWSTR(class_w.as_ptr()),
                ..Default::default()
            };
            let atom = unsafe { RegisterClassW(&wc) };
            assert_ne!(atom, 0, "RegisterClassW failed");

            let hwnd = unsafe {
                CreateWindowExW(
                    WS_EX_NOACTIVATE,
                    PCWSTR(class_w.as_ptr()),
                    PCWSTR(title_w.as_ptr()),
                    WS_OVERLAPPEDWINDOW,
                    -2000,
                    0,
                    480,
                    320,
                    None,
                    None,
                    Some(hinst.into()),
                    None,
                )
                .expect("CreateWindowExW")
            };
            unsafe {
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            }
            pump_messages();

            Self {
                hwnd,
                target: WindowTarget {
                    hwnd: window::format_hwnd(hwnd.0 as usize as u64),
                    pid: std::process::id(),
                    process_start_time: current_process_start_time(),
                },
            }
        }
    }

    impl Drop for SafeTestWindow {
        fn drop(&mut self) {
            unsafe {
                let _ = DestroyWindow(self.hwnd);
            }
            pump_messages();
        }
    }

    #[test]
    fn self_window_guards_binding_region_foreground_and_minimized() {
        let win = SafeTestWindow::create();

        // 1. T0 preflight：正确三元组可读取快照，不抛异常，且诚实报告非前台blocker
        let pre = input::execute_preflight(
            &win.target,
            CoordinateSpace::Client,
            Some(&PointInput::Normalized { x: 0.5, y: 0.5 }),
            Some(&[RegionRectInput::Normalized {
                x: 0.2,
                y: 0.2,
                width: 0.6,
                height: 0.6,
            }]),
        )
        .expect("preflight own window");
        assert_eq!(pre.window.title, "DesktopOperatorSafeTest");
        assert_eq!(pre.in_allowed_region, Some(true));
        assert!(!pre.is_foreground);
        assert!(!pre.operable);
        assert!(pre
            .blockers
            .iter()
            .any(|b| b == error_codes::WINDOW_NOT_FOREGROUND));

        // 2. 篡改 pid / processStartTime 必须返回 WINDOW_BINDING_MISMATCH
        let mut bad_pid = win.target.clone();
        bad_pid.pid += 1;
        assert_eq!(
            input::execute_preflight(&bad_pid, CoordinateSpace::Client, None, None)
                .unwrap_err()
                .code,
            error_codes::WINDOW_BINDING_MISMATCH
        );

        let mut bad_start = win.target.clone();
        bad_start.process_start_time = "133000000000000000".to_string();
        assert_eq!(
            input::execute_preflight(&bad_start, CoordinateSpace::Client, None, None)
                .unwrap_err()
                .code,
            error_codes::WINDOW_BINDING_MISMATCH
        );

        // 3. 框外点击必须返回 OUT_OF_ALLOWED_REGION
        let outside = input::execute_click(
            &win.target,
            &PointInput::Normalized { x: 0.05, y: 0.05 },
            &[RegionRectInput::Normalized {
                x: 0.5,
                y: 0.5,
                width: 0.4,
                height: 0.4,
            }],
            MouseButton::Left,
            1,
            CoordinateSpace::Client,
            FocusPolicy::RequireForeground,
        );
        assert_eq!(outside.unwrap_err().code, error_codes::OUT_OF_ALLOWED_REGION);

        // 4. 非前台窗口在 require_foreground 下必须拒绝 click / type_text / press_key（零 SendInput）
        let not_fg_click = input::execute_click(
            &win.target,
            &PointInput::Normalized { x: 0.5, y: 0.5 },
            &[RegionRectInput::Normalized {
                x: 0.0,
                y: 0.0,
                width: 1.0,
                height: 1.0,
            }],
            MouseButton::Left,
            1,
            CoordinateSpace::Client,
            FocusPolicy::RequireForeground,
        );
        assert_eq!(not_fg_click.unwrap_err().code, error_codes::WINDOW_NOT_FOREGROUND);

        let not_fg_type = input::execute_type_text(
            &win.target,
            "hello",
            FocusPolicy::RequireForeground,
        );
        assert_eq!(not_fg_type.unwrap_err().code, error_codes::WINDOW_NOT_FOREGROUND);

        let not_fg_key = input::execute_press_key(
            &win.target,
            "enter",
            FocusPolicy::RequireForeground,
        );
        assert_eq!(not_fg_key.unwrap_err().code, error_codes::WINDOW_NOT_FOREGROUND);

        // 5. 最小化窗口即使传入 allow_activate 也必须报 WINDOW_MINIMIZED 且绝不自动还原
        unsafe {
            let _ = ShowWindow(win.hwnd, SW_MINIMIZE);
        }
        pump_messages();
        let min_type = input::execute_type_text(
            &win.target,
            "hello",
            FocusPolicy::AllowActivate,
        );
        assert_eq!(min_type.unwrap_err().code, error_codes::WINDOW_MINIMIZED);

        // 6. restore_foreground 对最小化窗口绝不调用 SW_RESTORE
        let restore_min = window::restore_foreground_window(&win.target.hwnd).unwrap();
        assert!(!restore_min.restored);
        assert!(!restore_min.already_foreground);
        assert_eq!(restore_min.reason.as_deref(), Some(error_codes::WINDOW_MINIMIZED));

        // 7. restore_foreground 拒绝非法 hwnd
        assert_eq!(
            window::restore_foreground_window("0x0").unwrap_err().code,
            error_codes::INVALID_TARGET
        );
    }

    #[test]
    fn json_protocol_deserializes_all_commands() {
        let req: HelperRequest = serde_json::from_str(
            r#"{
                "command": "click",
                "target": { "hwnd": "0x1234", "pid": 42, "processStartTime": "100" },
                "point": { "unit": "normalized", "x": 0.5, "y": 0.5 },
                "allowedRegions": [{ "unit": "pixels", "x": 0, "y": 0, "width": 100, "height": 100 }],
                "button": "right",
                "clickCount": 2,
                "coordinateSpace": "client",
                "focusPolicy": "require_foreground"
            }"#,
        )
        .unwrap();
        assert!(matches!(req, HelperRequest::Click { .. }));

        let restore_req: HelperRequest = serde_json::from_str(
            r#"{
                "command": "restore_foreground",
                "hwnd": "0x1234"
            }"#,
        )
        .unwrap();
        assert!(matches!(restore_req, HelperRequest::RestoreForeground { .. }));
    }
}
