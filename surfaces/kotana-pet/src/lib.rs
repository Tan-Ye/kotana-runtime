//! Kotana 自研轻量原生桌宠核心库入口（纯 Rust + Win32 分层窗口 + VP9-alpha 实时解码）。
//!
//! 严格保持 `docs/TOOLS_API.md` 进程型契约：
//! - `--runtime-dir <绝对路径>`（单实例锁目录）
//! - `--skins-dir <绝对路径>`（动态扫描多皮肤包）
//! - `--stdio`（stdin JSONL 命令 / stdout JSONL 事件流，EOF 自动优雅退出）
//! - `--smoke` / `--status` / `--help`

pub mod aboutme_pets;
pub mod behaviors;
pub mod bubble;
pub mod config;
pub mod lock;
pub mod media;
pub mod protocol;
pub mod skins;
pub mod state_machine;
pub mod webm;
pub mod window;

use crate::config::{parse_args, usage_text, LaunchConfig, PetSettings, RunMode};
use crate::lock::{query_status, RuntimeLockGuard};
use crate::protocol::{emit_event, read_command_loop, HostCommand, PetEvent};
use crate::skins::scan_skins_dir;
use crate::window::{run_win32_window, WM_APP_COMMAND};
use std::io;
use std::sync::mpsc;
use windows_sys::Win32::UI::WindowsAndMessaging::PostMessageW;

/// 程序主入口：返回退出码（0 为正常，非 0 为失败）。
pub fn run_cli<I, S>(args: I) -> i32
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let config = match parse_args(args) {
        Ok(cfg) => cfg,
        Err(err) => {
            eprintln!("参数错误：{err}\n\n{}", usage_text());
            return 2;
        }
    };

    match config.mode {
        RunMode::Help => {
            println!("{}", usage_text());
            0
        }
        RunMode::Status => {
            let status = query_status(&config.runtime_dir);
            match serde_json::to_string(&status) {
                Ok(json) => {
                    println!("{json}");
                    0
                }
                Err(err) => {
                    eprintln!("序列化状态失败：{err}");
                    1
                }
            }
        }
        RunMode::Smoke => run_smoke(config),
        RunMode::Run { stdio } => run_window_app(config, stdio),
    }
}

/// 冒烟校验模式：完成皮肤动态扫描、单实例锁与 `ready` 事件发射后正常退出。
fn run_smoke(config: LaunchConfig) -> i32 {
    let skins_dir = match config.skins_dir {
        Some(dir) => dir,
        None => {
            eprintln!("[MISSING_SKINS_DIR] --smoke 模式必须提供 --skins-dir");
            return 2;
        }
    };

    let catalog = match scan_skins_dir(&skins_dir) {
        Ok(cat) => cat,
        Err(err) => {
            eprintln!("皮肤目录校验失败：{err}");
            return 3;
        }
    };
    for warn in &catalog.warnings {
        eprintln!("[kotana-pet][warn] {warn}");
    }

    let _lock = match RuntimeLockGuard::acquire(&config.runtime_dir, &skins_dir) {
        Ok(guard) => guard,
        Err(err) => {
            eprintln!("获取运行锁失败：{err}");
            return 4;
        }
    };

    let active_skin_id = catalog
        .resolve_skin("deepseek")
        .map(|s| s.id.clone())
        .unwrap_or_default();

    emit_event(&PetEvent::Ready {
        schema_version: 1,
        pid: std::process::id(),
        runtime_dir: config.runtime_dir.display().to_string(),
        skins_dir: skins_dir.display().to_string(),
        skin_id: active_skin_id,
        skins: catalog.skins,
    });
    0
}

/// 正常纯 Win32 窗口运行模式。
fn run_window_app(config: LaunchConfig, stdio: bool) -> i32 {
    let skins_dir = match config.skins_dir {
        Some(dir) => dir,
        None => {
            eprintln!("[MISSING_SKINS_DIR] 缺少 --skins-dir");
            return 2;
        }
    };

    let catalog = match scan_skins_dir(&skins_dir) {
        Ok(cat) => cat,
        Err(err) => {
            eprintln!("皮肤目录校验失败：{err}");
            return 3;
        }
    };
    for warn in &catalog.warnings {
        eprintln!("[kotana-pet][warn] {warn}");
    }

    let _lock = match RuntimeLockGuard::acquire(&config.runtime_dir, &skins_dir) {
        Ok(guard) => guard,
        Err(err) => {
            eprintln!("获取运行锁失败：{err}");
            return 4;
        }
    };

    let mut settings = PetSettings::default();
    if let Some(skin) = catalog.resolve_skin(&settings.skin_id) {
        settings.skin_id = skin.id.clone();
    }

    let ready_event = PetEvent::Ready {
        schema_version: 1,
        pid: std::process::id(),
        runtime_dir: config.runtime_dir.display().to_string(),
        skins_dir: skins_dir.display().to_string(),
        skin_id: settings.skin_id.clone(),
        skins: catalog.skins.clone(),
    };

    let (cmd_tx, cmd_rx) = if stdio {
        let (tx, rx) = mpsc::channel::<HostCommand>();
        (Some(tx), Some(rx))
    } else {
        (None, None)
    };

    run_win32_window(skins_dir, catalog, settings, ready_event, cmd_rx, |hwnd| {
        if let Some(tx) = cmd_tx {
            let hwnd_addr = hwnd as usize;
            std::thread::spawn(move || {
                let stdin = io::stdin();
                let notify = move || unsafe {
                    let _ = PostMessageW(hwnd_addr as _, WM_APP_COMMAND, 0, 0);
                };
                read_command_loop(
                    stdin.lock(),
                    |cmd| {
                        let is_shutdown = matches!(cmd, HostCommand::Shutdown {});
                        let _ = tx.send(cmd);
                        notify();
                        !is_shutdown
                    },
                    || {
                        let _ = tx.send(HostCommand::Shutdown {});
                        notify();
                    },
                );
            });
        }
    })
}
