//! Kotana 轻量启动器入口。
//!
//! 正式构建使用 Windows 子系统，避免双击时弹出控制台窗口。
//! 启动器负责托盘、设置、凭据与 Runtime 生命周期；Runtime 仍是独立进程。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod autostart;
mod control;
mod instance;
mod launcher_server;
mod layout;
mod portable_manifest;
mod runtime;
mod secrets;
mod settings;
mod tray;

use crate::launcher_server::Launcher;
use crate::layout::{Environment, Layout};
use std::path::Path;
use std::sync::Arc;
use std::thread;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();

    match args.first().map(String::as_str) {
        Some("--help") | Some("-h") => print_help(),
        Some("--stop") => stop_command(),
        Some("--status") => status_command(),
        Some("--verify") => verify_command(),
        Some("--autostart") => autostart_command(&args[1..]),
        Some(other) => {
            eprintln!("未知参数：{other}");
            print_help();
            std::process::exit(1);
        }
        None => {
            if let Err(error) = run() {
                eprintln!("Kotana 启动器：{error}");
                show_error(&error);
                std::process::exit(1);
            }
        }
    }
}

/// 常驻启动流程。
fn run() -> Result<(), String> {
    let (layout, init_error) = resolve_layout_or_fallback();
    if let Some(error) = &init_error {
        return Err(error.clone());
    }
    if layout.environment == Environment::Production {
        portable_manifest::validate(&layout.root)
            .map_err(|error| format!("便携包启动自检失败，已拒绝启动 Runtime：{error}"))?;
    }
    let launcher = Arc::new(Launcher::new(layout, init_error));

    // 单实例：第二个启动器通知已有实例打开主界面后退出。
    let focus_launcher = Arc::clone(&launcher);
    let guard = match instance::acquire(&launcher.layout().data_dir, move || {
        let launcher = Arc::clone(&focus_launcher);
        thread::spawn(move || {
            let _ = launcher.web_start();
        });
    }) {
        Ok(guard) => guard,
        Err(error) => {
            eprintln!("{error}");
            return Ok(());
        }
    };

    let hwnd = tray::create(Arc::clone(&launcher))?;
    launcher.set_quit_hook(move || tray::post_close(hwnd));

    let server = launcher_server::start(Arc::clone(&launcher))?;

    // 没有 API Key 也启动 Runtime；Provider 在真正调用模型时才校验。
    // 生产便携包完整性已在创建托盘前完成自检；其它 Runtime 错误仍通过状态页展示，
    // 保留无 Key 时可先打开设置中心的首次引导体验。
    let _ = launcher.start_runtime();

    // 首次运行（未配置 Provider 或缺少 Key）直接打开设置中心。
    if !launcher.status().configured {
        let _ = launcher.web_start();
    }

    tray::run_message_loop();

    drop(server);
    let _ = launcher.stop_runtime();
    drop(guard);

    Ok(())
}

/// 解析布局；失败时退回 exe 所在目录，并把错误交给设置中心展示。
fn resolve_layout_or_fallback() -> (Layout, Option<String>) {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(Path::to_path_buf))
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_default());

    match layout::resolve_from_process(&exe_dir) {
        Ok(layout) => (layout, None),
        Err(error) => (fallback_layout(&exe_dir), Some(error)),
    }
}

/// 根目录解析失败时的兜底布局。
fn fallback_layout(exe_dir: &Path) -> Layout {
    Layout {
        root: exe_dir.to_path_buf(),
        environment: Environment::Production,
        data_dir: exe_dir.join("data"),
        node_exe: None,
        runtime_entry: exe_dir
            .join("app")
            .join("dist")
            .join("cli")
            .join("entry.js"),
        pet_dir: None,
        web_console_exe: None,
    }
}

/// `--stop`：请求已有启动器退出；启动器不在时直接停止 Runtime。
fn stop_command() {
    let (layout, _) = resolve_layout_or_fallback();

    if let Ok(Some(file)) = launcher_server::read_control_file(&layout.data_dir) {
        if launcher_server::request_from_file(&file, "POST", "/quit").is_ok() {
            println!("已请求 Kotana 启动器退出。");
            return;
        }
    }

    match runtime::stop(&layout) {
        Ok(true) => println!("已停止 Kotana Runtime。"),
        Ok(false) => println!("Kotana 启动器与 Runtime 都没有运行。"),
        Err(error) => eprintln!("停止 Kotana 失败：{error}"),
    }
}

/// `--status`：打印启动器状态后退出，便于排障。
fn status_command() {
    let (layout, _) = resolve_layout_or_fallback();

    let file = match launcher_server::read_control_file(&layout.data_dir) {
        Ok(Some(file)) => file,
        Ok(None) => {
            eprintln!("Kotana 启动器未运行。");
            std::process::exit(1);
        }
        Err(error) => {
            eprintln!("{error}");
            std::process::exit(1);
        }
    };

    match launcher_server::request_from_file(&file, "GET", "/status") {
        Ok(value) => {
            let text = serde_json::to_string_pretty(&value).unwrap_or_else(|_| value.to_string());
            println!("{text}");
        }
        Err(error) => {
            eprintln!("读取启动器状态失败：{error}");
            std::process::exit(1);
        }
    }
}

/// `--verify`：只执行启动器布局和 production 便携包清单校验，不拉起 Runtime。
fn verify_command() {
    let (layout, init_error) = resolve_layout_or_fallback();
    if let Some(error) = init_error {
        eprintln!("Kotana 便携包校验失败：{error}");
        std::process::exit(1);
    }

    if layout.environment == Environment::Production {
        if let Err(error) = portable_manifest::validate(&layout.root) {
            eprintln!("Kotana 便携包校验失败：{error}");
            std::process::exit(1);
        }
        println!("Kotana 便携包完整性校验通过：{}", layout.root.display());
    } else {
        println!(
            "Kotana development 环境不要求 portable-manifest.json。布局校验通过。\n根目录：{}",
            layout.root.display()
        );
    }
}

/// `--autostart`：管理当前用户的 Kotana 登录启动项。
fn autostart_command(arguments: &[String]) {
    let action = match arguments {
        [] => "status",
        [action] if matches!(action.as_str(), "enable" | "disable" | "status") => action.as_str(),
        _ => {
            eprintln!("用法：kotana-launcher --autostart <enable|disable|status>");
            std::process::exit(1);
        }
    };

    let (layout, init_error) = resolve_layout_or_fallback();
    if let Some(error) = init_error {
        eprintln!("Kotana 自启操作失败：{error}");
        std::process::exit(1);
    }
    if layout.environment != Environment::Production {
        println!("Kotana development 环境不修改 Windows 用户自启项。");
        return;
    }

    let result = match action {
        "enable" => autostart::set_enabled(true).map(|status| ("已开启", status)),
        "disable" => autostart::set_enabled(false).map(|status| ("已关闭", status)),
        "status" => autostart::status().map(|status| ("当前状态", status)),
        _ => unreachable!("action 已在上面校验"),
    };

    match result {
        Ok((label, status)) => println!(
            "{label}：enabled={} configured={} conflict={}",
            status.enabled, status.configured, status.conflict
        ),
        Err(error) => {
            eprintln!("Kotana 自启操作失败：{error}");
            std::process::exit(1);
        }
    }
}
fn print_help() {
    println!(
        "Kotana 启动器

用法：
  kotana-launcher           常驻启动：托盘 + Runtime
  kotana-launcher --stop    请求已有启动器退出
  kotana-launcher --status  打印启动器状态
  kotana-launcher --verify  只校验布局和便携包完整性，不启动 Runtime
  kotana-launcher --autostart <enable|disable|status>  管理当前用户开机自启
  kotana-launcher --help    显示帮助"
    );
}

/// 在 Windows 子系统模式下用消息框展示启动失败原因。
fn show_error(message: &str) {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};

    let text: Vec<u16> = std::ffi::OsStr::new(message)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let title: Vec<u16> = std::ffi::OsStr::new("Kotana 启动器")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_ICONERROR | MB_OK,
        );
    }
}
