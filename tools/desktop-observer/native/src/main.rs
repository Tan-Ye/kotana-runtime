//! desktop-observer 原生辅助进程入口。
//! 启动即启用 PER_MONITOR_AWARE_V2 DPI 感知，从 stdin 读取单个 JSON 请求并向 stdout 输出单个 JSON 响应。

mod capture;
mod diff;
mod ocr;
mod protocol;
mod uia;
mod window;

use std::io::{self, Read, Write};
use std::process::ExitCode;

use protocol::{
    error_codes, DiffThresholds, HelperError, HelperRequest, HelperResponse,
};

fn dispatch(req: HelperRequest) -> Result<serde_json::Value, HelperError> {
    let value = match req {
        HelperRequest::ListWindows { filter } => {
            serde_json::to_value(window::list_windows(&filter)?)
        }
        HelperRequest::InspectWindow { target } => {
            serde_json::to_value(window::inspect_window(&target)?)
        }
        HelperRequest::Capture {
            target,
            crop,
            coordinate_space,
            output_path,
            include_base64,
        } => serde_json::to_value(capture::execute_capture(
            &target,
            crop.as_ref(),
            coordinate_space,
            output_path.as_deref(),
            include_base64,
        )?),
        HelperRequest::Diff {
            before_path,
            after_path,
            pixel_delta_threshold,
            min_changed_pixel_ratio,
            min_dhash_distance,
        } => serde_json::to_value(diff::diff_png_files(
            &before_path,
            &after_path,
            DiffThresholds {
                pixel_delta_threshold,
                min_changed_pixel_ratio,
                min_d_hash_distance: min_dhash_distance,
            },
        )?),
        HelperRequest::OcrImage {
            image_path,
            language,
            scale_factor,
        } => serde_json::to_value(ocr::ocr_image_file(&image_path, &language, scale_factor)?),
        HelperRequest::OcrWindow {
            target,
            crop,
            coordinate_space,
            language,
            scale_factor,
        } => serde_json::to_value(ocr::ocr_bound_window(
            &target,
            crop.as_ref(),
            coordinate_space,
            &language,
            scale_factor,
        )?),
        HelperRequest::UiaTree {
            target,
            max_depth,
            max_nodes,
            include_offscreen,
        } => serde_json::to_value(uia::inspect_uia_tree(
            &target,
            max_depth,
            max_nodes,
            include_offscreen,
        )?),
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

    let mut input = String::new();
    if let Err(err) = io::stdin().read_to_string(&mut input) {
        let h_err = HelperError::new(
            error_codes::INVALID_CONFIG,
            format!("读取 stdin 请求失败: {err}"),
        );
        let code = h_err.exit_code();
        write_response(&HelperResponse::err(h_err));
        return ExitCode::from(code as u8);
    }

    let request: HelperRequest = match serde_json::from_str(&input) {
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
    //! 自建安全测试窗口集成测试：仅操作本测试进程创建并立即销毁的自绘窗口，
    //! 严禁抓取或枚举检查宿主机其他应用（如 QQNT）窗口。

    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        BeginPaint, CreateFontW, CreateSolidBrush, DeleteObject, DrawTextW, EndPaint, FillRect,
        SelectObject, SetBkMode, SetTextColor, DT_CENTER, DT_SINGLELINE, DT_VCENTER,
        FONT_CHARSET, FONT_CLIP_PRECISION, FONT_OUTPUT_PRECISION, FONT_QUALITY, PAINTSTRUCT,
        TRANSPARENT,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, PeekMessageW,
        RegisterClassW, ShowWindow, TranslateMessage, MSG, PM_REMOVE, SW_MINIMIZE,
        SW_SHOWNOACTIVATE, WM_PAINT, WNDCLASSW, WS_EX_NOACTIVATE, WS_OVERLAPPEDWINDOW,
    };

    use super::*;
    use crate::protocol::{CoordinateSpace, CropRectInput, WindowTarget};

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
        if msg == WM_PAINT {
            let mut ps = PAINTSTRUCT::default();
            let hdc = BeginPaint(hwnd, &mut ps);
            let mut rc = RECT::default();
            let _ = windows::Win32::UI::WindowsAndMessaging::GetClientRect(hwnd, &mut rc);

            // 白色背景 + 左上角红色块 + 居中高对比文字，方便验证截图颜色与 OCR
            let white = CreateSolidBrush(COLORREF(0x00FF_FFFF));
            let _ = FillRect(hdc, &rc, white);
            let _ = DeleteObject(white.into());

            let blue_block = CreateSolidBrush(COLORREF(0x00FF_0000)); // BGR = 蓝色
            let block_rc = RECT {
                left: 16,
                top: 16,
                right: 96,
                bottom: 96,
            };
            let _ = FillRect(hdc, &block_rc, blue_block);
            let _ = DeleteObject(blue_block.into());

            let font_name = wide_null("Microsoft YaHei");
            let font = CreateFontW(
                36,
                0,
                0,
                0,
                700,
                0,
                0,
                0,
                FONT_CHARSET(1),
                FONT_OUTPUT_PRECISION(0),
                FONT_CLIP_PRECISION(0),
                FONT_QUALITY(0),
                0,
                PCWSTR(font_name.as_ptr()),
            );
            let prev_font = SelectObject(hdc, font.into());
            let _ = SetBkMode(hdc, TRANSPARENT);
            let _ = SetTextColor(hdc, COLORREF(0x0000_0000));
            let mut label: Vec<u16> = OsStr::new("HELLO 2026").encode_wide().collect();
            let mut text_rc = RECT {
                left: 0,
                top: 110,
                right: rc.right,
                bottom: rc.bottom,
            };
            let _ = DrawTextW(
                hdc,
                &mut label,
                &mut text_rc,
                DT_CENTER | DT_VCENTER | DT_SINGLELINE,
            );
            let _ = SelectObject(hdc, prev_font);
            let _ = DeleteObject(font.into());

            let _ = EndPaint(hwnd, &ps);
            return LRESULT(0);
        }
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

    struct SafeTestWindow {
        hwnd: HWND,
        target: WindowTarget,
    }

    impl SafeTestWindow {
        fn create() -> Self {
            window::enable_per_monitor_dpi_awareness();
            let seq = CLASS_SEQ.fetch_add(1, Ordering::Relaxed);
            let class_name = format!(
                "KotanaDesktopObserverTest_{}_{}",
                std::process::id(),
                seq
            );
            let class_w = wide_null(&class_name);
            let title_w = wide_null("DesktopObserverSafeTest");

            let hinst = unsafe { GetModuleHandleW(None).expect("module handle") };
            let wc = WNDCLASSW {
                lpfnWndProc: Some(test_wnd_proc),
                hInstance: hinst.into(),
                lpszClassName: PCWSTR(class_w.as_ptr()),
                ..Default::default()
            };
            let atom = unsafe { RegisterClassW(&wc) };
            assert_ne!(atom, 0, "RegisterClassW failed");

            // WS_EX_NOACTIVATE + SW_SHOWNOACTIVATE：不抢焦点、不打扰用户
            let hwnd = unsafe {
                CreateWindowExW(
                    WS_EX_NOACTIVATE,
                    PCWSTR(class_w.as_ptr()),
                    PCWSTR(title_w.as_ptr()),
                    WS_OVERLAPPEDWINDOW,
                    -2000, // 移至不可见安全坐标，仍为非最小化可见态，绝不打扰用户桌面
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

            let my_pid = std::process::id();
            let list = window::list_windows(&protocol::ListWindowsFilter {
                pid: Some(my_pid),
                title_contains: Some("DesktopObserverSafeTest".to_string()),
                include_minimized: true,
                include_hidden: true,
                include_cloaked: true,
                ..Default::default()
            })
            .expect("list own window");
            let found = list
                .windows
                .into_iter()
                .find(|w| w.hwnd == window::format_hwnd(hwnd.0 as usize as u64))
                .expect("find own test window");

            Self {
                hwnd,
                target: WindowTarget {
                    hwnd: found.hwnd,
                    pid: found.pid,
                    process_start_time: found.process_start_time,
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
    fn self_window_binding_capture_diff_ocr_uia_and_minimized_guard() {
        let win = SafeTestWindow::create();

        // 1. 强绑定校验：正确三元组通过，篡改 pid/processStartTime 必拦截
        let inspected = window::inspect_window(&win.target).expect("inspect own window");
        assert!(inspected.capturable);
        assert_eq!(inspected.window.title, "DesktopObserverSafeTest");

        let mut bad_pid = win.target.clone();
        bad_pid.pid += 1;
        assert_eq!(
            window::inspect_window(&bad_pid).unwrap_err().code,
            error_codes::WINDOW_BINDING_MISMATCH
        );

        let mut bad_start = win.target.clone();
        bad_start.process_start_time = "133000000000000000".to_string();
        assert_eq!(
            window::inspect_window(&bad_start).unwrap_err().code,
            error_codes::WINDOW_BINDING_MISMATCH
        );

        // 2. 后台客户区截图 + 原子落盘 + 非空白验证 + diff 对比
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("test-tmp-{stamp}"));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let full_png = tmp_dir.join("full.png");
        let crop_png = tmp_dir.join("crop.png");

        let cap = capture::execute_capture(
            &win.target,
            None,
            CoordinateSpace::Client,
            Some(full_png.to_str().unwrap()),
            true,
        )
        .expect("capture own window");
        assert!(cap.image_base64.is_some());
        assert!(!cap.fingerprint.is_likely_blank, "captured frame should not be blank");
        assert!(full_png.exists());

        let cropped = capture::execute_capture(
            &win.target,
            Some(&CropRectInput::Normalized {
                x: 0.0,
                y: 0.0,
                width: 0.5,
                height: 0.5,
            }),
            CoordinateSpace::Client,
            Some(crop_png.to_str().unwrap()),
            false,
        )
        .expect("capture cropped");
        assert!(cropped.image_size.width < cap.image_size.width);

        let same_diff = diff::diff_png_files(
            full_png.to_str().unwrap(),
            full_png.to_str().unwrap(),
            DiffThresholds {
                pixel_delta_threshold: 12,
                min_changed_pixel_ratio: 0.002,
                min_d_hash_distance: 2,
            },
        )
        .expect("diff same");
        assert!(!same_diff.changed);
        assert!(same_diff.exact_match);

        let crop_diff = diff::diff_png_files(
            full_png.to_str().unwrap(),
            crop_png.to_str().unwrap(),
            DiffThresholds {
                pixel_delta_threshold: 12,
                min_changed_pixel_ratio: 0.002,
                min_d_hash_distance: 2,
            },
        )
        .expect("diff different size");
        assert!(crop_diff.changed);
        assert!(!crop_diff.dimensions_match);

        // 3. 只读 UIA 探针
        let uia_res = uia::inspect_uia_tree(&win.target, 2, 50, false).expect("uia tree");
        assert!(uia_res.node_count >= 1);
        assert_eq!(uia_res.root.control_type, "Window");

        // 4. WinRT OCR（若本机安装 zh-Hans-CN 则验证识别，否则验证诚实报错 OCR_LANGUAGE_UNAVAILABLE）
        match ocr::ocr_image_file(full_png.to_str().unwrap(), "zh-Hans-CN", 2.0) {
            Ok(ocr_res) => {
                assert_eq!(ocr_res.engine, "winrt-ocr");
                assert!(
                    ocr_res.text.to_uppercase().contains("HELLO")
                        || ocr_res.text.contains("2026"),
                    "unexpected OCR output: {}",
                    ocr_res.text
                );
            }
            Err(err) => {
                assert_eq!(err.code, error_codes::OCR_LANGUAGE_UNAVAILABLE);
            }
        }

        // 5. 不存在语言包必须显式报 OCR_LANGUAGE_UNAVAILABLE
        let bad_lang = ocr::ocr_image_file(full_png.to_str().unwrap(), "zz-ZZ-FAKE", 1.0);
        assert_eq!(
            bad_lang.unwrap_err().code,
            error_codes::OCR_LANGUAGE_UNAVAILABLE
        );

        // 6. 最小化状态必须返回 WINDOW_MINIMIZED 且不自动还原
        unsafe {
            let _ = ShowWindow(win.hwnd, SW_MINIMIZE);
        }
        pump_messages();
        let min_inspect = window::inspect_window(&win.target).expect("inspect minimized");
        assert!(!min_inspect.capturable);
        assert_eq!(
            min_inspect.uncapturable_reason.as_deref(),
            Some(error_codes::WINDOW_MINIMIZED)
        );
        let min_cap = capture::execute_capture(&win.target, None, CoordinateSpace::Window, None, true);
        assert_eq!(min_cap.unwrap_err().code, error_codes::WINDOW_MINIMIZED);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
