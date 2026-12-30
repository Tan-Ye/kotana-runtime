//! 纯 Win32 托盘。
//!
//! 启动器不依赖 Tauri / WebView2：这里创建一个隐藏消息窗口，用
//! `Shell_NotifyIconW` 挂托盘图标，右键菜单负责打开主界面、启停 Kotana 主程序
//! 和退出；左键直接打开主界面。

use crate::launcher_server::Launcher;
use std::cell::RefCell;
use std::ffi::c_void;
use std::fs::OpenOptions;
use std::io::Write;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Shell::{
    Shell_NotifyIconW, NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE, NIM_MODIFY,
    NOTIFYICONDATAW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu, DestroyWindow,
    DispatchMessageW, GetCursorPos, GetMessageW, LoadIconW, PostMessageW, PostQuitMessage,
    RegisterClassW, SetForegroundWindow, TrackPopupMenu, TranslateMessage, MF_GRAYED, MF_SEPARATOR,
    MF_STRING, MSG, TPM_RIGHTBUTTON, WM_APP, WM_CLOSE, WM_COMMAND, WM_DESTROY, WM_LBUTTONUP,
    WM_NULL, WM_RBUTTONUP, WNDCLASSW,
};

/// 托盘回调消息。
const WM_TRAY: u32 = WM_APP + 1;

/// 托盘图标 ID。
const TRAY_ID: u32 = 1;

/// 托盘图标资源 ID，与 launcher.rc 中一致。
const ICON_RESOURCE_ID: usize = 1;

/// 菜单命令 ID。
const MENU_STATUS: u32 = 1;
const MENU_OPEN_WEB: u32 = 2;
const MENU_SETTINGS: u32 = 3;
const MENU_TOGGLE: u32 = 4;
const MENU_RESTART: u32 = 5;
const MENU_QUIT: u32 = 6;

/// 最近一次已知的 Runtime 运行状态；由轮询线程刷新，菜单读取缓存。
static RUNTIME_RUNNING: AtomicBool = AtomicBool::new(false);

/// 托盘图标是否已经成功添加；失败时由轮询线程继续重试。
static TRAY_ADDED: AtomicBool = AtomicBool::new(false);

/// 托盘是否已经退出。
static STOPPED: AtomicBool = AtomicBool::new(false);

/// 窗口线程内的托盘上下文。
struct Context {
    launcher: Arc<Launcher>,
}

thread_local! {
    static CONTEXT: RefCell<Option<Context>> = RefCell::new(None);
}

/// 托盘动作。
#[derive(Debug, Clone, Copy)]
enum MenuAction {
    /// 打开主界面。
    OpenWeb,
    /// 启动 Runtime。
    Start,
    /// 停止 Runtime。
    Stop,
    /// 重启 Runtime。
    Restart,
}

/// 创建托盘图标与隐藏消息窗口，返回窗口句柄。
pub fn create(launcher: Arc<Launcher>) -> Result<isize, String> {
    let data_dir = launcher.layout().data_dir.clone();

    unsafe {
        let instance = GetModuleHandleW(null());
        if instance.is_null() {
            return Err("无法获取启动器模块句柄".to_string());
        }

        let class_name = wide("KotanaLauncherTrayWindow");
        let window_name = wide("Kotana");
        let icon = load_icon(instance);

        let window_class = WNDCLASSW {
            style: 0,
            lpfnWndProc: Some(window_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: instance,
            hIcon: icon,
            hCursor: null_mut(),
            hbrBackground: null_mut(),
            lpszMenuName: null(),
            lpszClassName: class_name.as_ptr(),
        };

        if RegisterClassW(&window_class) == 0 {
            return Err(format!(
                "注册托盘窗口类失败（错误 {}）",
                windows_sys::Win32::Foundation::GetLastError()
            ));
        }

        let hwnd = CreateWindowExW(
            0,
            class_name.as_ptr(),
            window_name.as_ptr(),
            0,
            0,
            0,
            0,
            0,
            null_mut(),
            null_mut(),
            instance,
            null(),
        );

        if hwnd.is_null() {
            return Err(format!(
                "创建托盘窗口失败（错误 {}）",
                windows_sys::Win32::Foundation::GetLastError()
            ));
        }

        match add_icon(hwnd) {
            Ok(()) => {
                TRAY_ADDED.store(true, Ordering::Relaxed);
                append_tray_log(&data_dir, "托盘图标已添加");
            }
            Err(error) => {
                // 资源管理器尚未就绪或受限终端会拒绝；不致命，由轮询线程继续重试。
                append_tray_log(
                    &data_dir,
                    &format!("添加托盘图标失败（错误 {error}），将每 3 秒重试"),
                );
                eprintln!("添加托盘图标失败（错误 {error}），启动器将在后台重试。");
            }
        }

        CONTEXT.with(|cell| {
            *cell.borrow_mut() = Some(Context {
                launcher: Arc::clone(&launcher),
            });
        });

        let poll_launcher = Arc::clone(&launcher);
        let poll_hwnd = hwnd as isize;
        thread::spawn(move || poll_loop(poll_launcher, poll_hwnd));

        Ok(hwnd as isize)
    }
}

/// 运行 Win32 消息循环，直到托盘窗口关闭。
pub fn run_message_loop() {
    unsafe {
        let mut message: MSG = std::mem::zeroed();
        while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
}

/// 从其它线程请求关闭托盘窗口。
pub fn post_close(hwnd: isize) {
    unsafe {
        PostMessageW(hwnd as HWND, WM_CLOSE, 0, 0);
    }
}

/// 托盘窗口过程。
unsafe extern "system" fn window_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match message {
        WM_TRAY => {
            match lparam as u32 {
                WM_LBUTTONUP => spawn_from_context(MenuAction::OpenWeb),
                WM_RBUTTONUP => show_menu(hwnd),
                _ => {}
            }
            0
        }
        WM_COMMAND => {
            let id = (wparam & 0xFFFF) as u32;
            handle_command(hwnd, id);
            0
        }
        WM_CLOSE => {
            remove_icon(hwnd);
            DestroyWindow(hwnd);
            0
        }
        WM_DESTROY => {
            STOPPED.store(true, Ordering::Relaxed);
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(hwnd, message, wparam, lparam),
    }
}

/// 处理菜单命令。
unsafe fn handle_command(hwnd: HWND, id: u32) {
    match id {
        MENU_OPEN_WEB => spawn_from_context(MenuAction::OpenWeb),
        // 设置中心与主界面是同一个窗口；未配置时前端会自动进入设置页。
        MENU_SETTINGS => spawn_from_context(MenuAction::OpenWeb),
        MENU_TOGGLE => {
            let running = RUNTIME_RUNNING.load(Ordering::Relaxed);
            spawn_from_context(if running {
                MenuAction::Stop
            } else {
                MenuAction::Start
            });
        }
        MENU_RESTART => spawn_from_context(MenuAction::Restart),
        MENU_QUIT => post_close(hwnd as isize),
        _ => {}
    }
}

/// 从线程内上下文取出启动器并执行动作。
fn spawn_from_context(action: MenuAction) {
    CONTEXT.with(|cell| {
        if let Some(context) = cell.borrow().as_ref() {
            spawn_action(Arc::clone(&context.launcher), action);
        }
    });
}

/// 在后台线程执行动作，避免阻塞消息循环。
fn spawn_action(launcher: Arc<Launcher>, action: MenuAction) {
    thread::spawn(move || {
        match action {
            MenuAction::OpenWeb => {
                let _ = launcher.web_start();
            }
            MenuAction::Start => {
                let _ = launcher.start_runtime();
            }
            MenuAction::Stop => {
                let _ = launcher.stop_runtime();
            }
            MenuAction::Restart => {
                let _ = launcher.restart_runtime();
            }
        }

        RUNTIME_RUNNING.store(launcher.status().runtime.running, Ordering::Relaxed);
    });
}

/// 右键菜单。
unsafe fn show_menu(hwnd: HWND) {
    let mut point = POINT { x: 0, y: 0 };
    if GetCursorPos(&mut point) == 0 {
        return;
    }

    let menu = CreatePopupMenu();
    if menu.is_null() {
        return;
    }

    let running = RUNTIME_RUNNING.load(Ordering::Relaxed);
    let status = wide(if running {
        "Kotana 主程序：运行中"
    } else {
        "Kotana 主程序：已停止"
    });
    let open_web = wide("打开主界面");
    let settings = wide("设置中心");
    let toggle = wide(if running {
        "停止 Kotana 主程序"
    } else {
        "启动 Kotana 主程序"
    });
    let restart = wide("重启 Kotana 主程序");
    let quit = wide("退出");

    AppendMenuW(
        menu,
        MF_STRING | MF_GRAYED,
        MENU_STATUS as usize,
        status.as_ptr(),
    );
    AppendMenuW(menu, MF_SEPARATOR, 0, null());
    AppendMenuW(menu, MF_STRING, MENU_OPEN_WEB as usize, open_web.as_ptr());
    AppendMenuW(menu, MF_STRING, MENU_SETTINGS as usize, settings.as_ptr());
    AppendMenuW(menu, MF_SEPARATOR, 0, null());
    AppendMenuW(menu, MF_STRING, MENU_TOGGLE as usize, toggle.as_ptr());
    let restart_flags = if running {
        MF_STRING
    } else {
        MF_STRING | MF_GRAYED
    };
    AppendMenuW(menu, restart_flags, MENU_RESTART as usize, restart.as_ptr());
    AppendMenuW(menu, MF_SEPARATOR, 0, null());
    AppendMenuW(menu, MF_STRING, MENU_QUIT as usize, quit.as_ptr());

    SetForegroundWindow(hwnd);
    TrackPopupMenu(menu, TPM_RIGHTBUTTON, point.x, point.y, 0, hwnd, null());
    PostMessageW(hwnd, WM_NULL, 0, 0);
    DestroyMenu(menu);
}

/// 每 3 秒刷新托盘提示与运行状态缓存。
fn poll_loop(launcher: Arc<Launcher>, hwnd_value: isize) {
    loop {
        thread::sleep(Duration::from_secs(3));
        if STOPPED.load(Ordering::Relaxed) {
            return;
        }

        if !TRAY_ADDED.load(Ordering::Relaxed) {
            match unsafe { add_icon(hwnd_value as HWND) } {
                Ok(()) => {
                    TRAY_ADDED.store(true, Ordering::Relaxed);
                    append_tray_log(&launcher.layout().data_dir, "托盘图标已添加（重试成功）");
                }
                Err(_) => {
                    // 失败原因首次添加时已记录，避免每 3 秒刷屏。
                }
            }
        }

        let status = launcher.status();
        let running = status.runtime.running;
        RUNTIME_RUNNING.store(running, Ordering::Relaxed);

        let text = if running {
            "Kotana · 主程序运行中"
        } else {
            "Kotana · 主程序已停止"
        };
        unsafe {
            update_tooltip(hwnd_value as HWND, text);
        }
    }
}

/// 尝试添加托盘图标。
unsafe fn add_icon(hwnd: HWND) -> Result<(), u32> {
    let instance = GetModuleHandleW(null());
    let icon = load_icon(instance);
    let mut data = notify_data(hwnd);
    data.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
    data.uCallbackMessage = WM_TRAY;
    data.hIcon = icon;
    copy_text(&mut data.szTip, "Kotana · 主程序已停止");

    if Shell_NotifyIconW(NIM_ADD, &data) == 0 {
        Err(windows_sys::Win32::Foundation::GetLastError())
    } else {
        Ok(())
    }
}

/// 追加托盘日志；日志失败不影响运行。
fn append_tray_log(data_dir: &Path, message: &str) {
    let file = data_dir.join("launcher").join("tray.log");
    if let Some(parent) = file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut handle) = OpenOptions::new().create(true).append(true).open(&file) {
        let _ = writeln!(handle, "[{}] {message}", unix_timestamp());
    }
}

/// 当前 Unix 秒，足够用于本机排障日志。
fn unix_timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// 更新托盘 tooltip。
unsafe fn update_tooltip(hwnd: HWND, text: &str) {
    let mut data = notify_data(hwnd);
    data.uFlags = NIF_TIP;
    copy_text(&mut data.szTip, text);
    let _ = Shell_NotifyIconW(NIM_MODIFY, &data);
}

/// 删除托盘图标。
unsafe fn remove_icon(hwnd: HWND) {
    let data = notify_data(hwnd);
    let _ = Shell_NotifyIconW(NIM_DELETE, &data);
    TRAY_ADDED.store(false, Ordering::Relaxed);
}

/// 构造带窗口与图标 ID 的通知数据。
unsafe fn notify_data(hwnd: HWND) -> NOTIFYICONDATAW {
    let mut data: NOTIFYICONDATAW = std::mem::zeroed();
    data.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
    data.hWnd = hwnd;
    data.uID = TRAY_ID;
    data
}

/// 加载嵌入式托盘图标，失败时退回系统默认图标。
unsafe fn load_icon(instance: *mut c_void) -> *mut c_void {
    // windows-sys 里 HINSTANCE / HMODULE / HICON 都是指针别名。
    let icon = LoadIconW(instance, ICON_RESOURCE_ID as *const u16);
    if icon.is_null() {
        // IDI_APPLICATION = 32512。
        LoadIconW(null_mut(), 32512usize as *const u16)
    } else {
        icon
    }
}

/// 复制 tooltip 文本，保留结尾 NUL。
fn copy_text(target: &mut [u16], text: &str) {
    let encoded: Vec<u16> = std::ffi::OsStr::new(text)
        .encode_wide()
        .take(target.len().saturating_sub(1))
        .collect();
    target[..encoded.len()].copy_from_slice(&encoded);
}

/// 转成以 NUL 结尾的 UTF-16。
fn wide(value: &str) -> Vec<u16> {
    std::ffi::OsStr::new(value)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}
