//! Runtime 子进程生命周期。
//!
//! 启动器不实现 Runtime 逻辑，只负责用正确的环境变量拉起
//! `node app/dist/cli/entry.js run`，再通过控制接口确认它已经就绪。
//! 没有 API Key 时也照常启动：Provider 校验由 Runtime 在真正调用模型时完成。

use crate::control::{self, ControlClient, RuntimeStatus};
use crate::layout::{Environment, Layout};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// 等待 Runtime 控制接口就绪的上限。
const START_TIMEOUT: Duration = Duration::from_secs(30);

/// 等待 Runtime 优雅退出的上限。
const STOP_TIMEOUT: Duration = Duration::from_secs(10);

/// 强制结束后等待清理的上限。
const KILL_TIMEOUT: Duration = Duration::from_secs(3);

/// 拉起 Runtime 所需的非敏感与敏感配置。
#[derive(Debug, Clone)]
pub struct StartOptions<'a> {
    /// Provider 标识。
    pub provider: &'a str,
    /// 模型名称。
    pub model: &'a str,
    /// API 地址。
    pub base_url: &'a str,
    /// API Key；提供时仅通过环境变量注入，缺失时 Runtime 仍可启动。
    pub api_key: Option<&'a str>,
}

/// 读取当前运行中的 Runtime 状态；未运行或接口不可达时返回 None。
pub fn current_status(layout: &Layout) -> Option<RuntimeStatus> {
    let file = control::read_control_file(&layout.data_dir)
        .ok()
        .flatten()?;
    ControlClient::from_file(&file).status().ok()
}

/// 启动 Runtime 并等待控制接口就绪。
pub fn start(layout: &Layout, options: &StartOptions<'_>) -> Result<RuntimeStatus, String> {
    if let Some(status) = current_status(layout) {
        return Ok(status);
    }

    preflight(layout)?;

    let node = layout.node_exe.as_ref().ok_or_else(|| {
        "找不到 node.exe。便携包应包含 node.exe，开发环境请安装 Node.js 或设置 KOTANA_NODE_EXE。"
            .to_string()
    })?;

    fs::create_dir_all(layout.data_dir.join("logs"))
        .map_err(|error| format!("创建日志目录失败：{error}"))?;
    let log_path = layout.data_dir.join("logs").join("runtime.out.log");
    let mut log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|error| format!("打开 Runtime 日志失败（{}）：{error}", log_path.display()))?;
    let stderr = log
        .try_clone()
        .map_err(|error| format!("复制 Runtime 日志句柄失败：{error}"))?;

    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let _ = writeln!(log, "\n=== Kotana Runtime 启动（{millis}）===");

    let mut command = Command::new(node);
    command
        .arg(&layout.runtime_entry)
        .arg("run")
        .current_dir(&layout.root)
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(stderr))
        .env("KOTANA_ENV", layout.environment.as_str())
        .env("KOTANA_INSTALL_DIR", &layout.root)
        .env("KOTANA_DATA_DIR", &layout.data_dir)
        .env("KOTANA_PROVIDER", options.provider)
        // 值班台由启动器经 Runtime 拉起，自己不再创建第二个托盘图标。
        .env("KOTANA_WEB_CONSOLE_NO_TRAY", "1");

    if !options.model.trim().is_empty() {
        command.env("KOTANA_MODEL", options.model);
    }
    if !options.base_url.trim().is_empty() {
        command.env("KOTANA_BASE_URL", options.base_url);
    }
    match options.api_key.filter(|key| !key.trim().is_empty()) {
        Some(key) => {
            command.env("KOTANA_API_KEY", key);
        }
        None => {
            command.env_remove("KOTANA_API_KEY");
        }
    }
    if let Some(exe) = &layout.web_console_exe {
        command.env("KOTANA_WEB_CONSOLE_EXE", exe);
    }
    if layout.environment == Environment::Production {
        if let Some(pet_dir) = &layout.pet_dir {
            command.env("KOTANA_PET_BUNDLED_DIR", pet_dir);
        }
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW：无头 Runtime 不弹控制台窗口。
        command.creation_flags(0x0800_0000);
    }

    let mut child = command
        .spawn()
        .map_err(|error| format!("启动 Runtime 失败：{error}"))?;

    wait_until_ready(layout, &mut child, &log_path, node)
}

/// 停止 Runtime。
///
/// 返回 true 表示确实停止了运行中的 Runtime；false 表示它本来就没有运行。
/// 控制接口不可达时只清理陈旧控制文件，不会对可能被复用的 pid 执行强杀。
pub fn stop(layout: &Layout) -> Result<bool, String> {
    let file = match control::read_control_file(&layout.data_dir) {
        Ok(Some(file)) => file,
        Ok(None) => return Ok(false),
        Err(error) => return Err(error),
    };

    let client = ControlClient::from_file(&file);
    if client.status().is_err() {
        let _ = fs::remove_file(control::control_path(&layout.data_dir));
        return Ok(false);
    }

    // 先请求优雅退出；即使请求失败也继续等待，Runtime 可能已在退出。
    let _ = client.shutdown();

    let control_path = control::control_path(&layout.data_dir);
    if wait_for_control_removal(&control_path, STOP_TIMEOUT) {
        return Ok(true);
    }

    // 优雅退出可能已经完成，只是控制文件因权限或占用没被删除。
    if !process_alive(file.pid) {
        let _ = fs::remove_file(&control_path);
        return Ok(true);
    }

    #[cfg(windows)]
    kill_tree(file.pid)?;

    if wait_for_control_removal(&control_path, KILL_TIMEOUT) {
        let _ = fs::remove_file(&control_path);
        return Ok(true);
    }

    if !process_alive(file.pid) {
        let _ = fs::remove_file(&control_path);
        return Ok(true);
    }

    Err(format!(
        "Runtime（进程 {}）没有在超时内退出，请手动结束该进程。",
        file.pid
    ))
}

/// 启动前置检查；缺件时给出可操作的错误，而不是让 Runtime 中途崩溃。
fn preflight(layout: &Layout) -> Result<(), String> {
    if !layout.runtime_entry.is_file() {
        return Err(format!(
            "Runtime 尚未构建：{}。开发环境请先执行 `pnpm build`；便携包请重新运行打包脚本。",
            layout.runtime_entry.display()
        ));
    }

    if layout.environment == Environment::Production {
        let Some(pet_dir) = &layout.pet_dir else {
            return Err(format!(
                "便携包缺少桌宠目录：{}。请重新运行 `pnpm pack:portable`。",
                layout.root.join("pet").display()
            ));
        };

        if !pet_dir.join("win-unpacked").join("dsh-pet.exe").is_file()
            || !pet_dir.join("version.json").is_file()
        {
            return Err(format!(
                "便携包内的桌宠不完整：{}。请重新运行 `pnpm pack:portable`。",
                pet_dir.display()
            ));
        }
    }

    Ok(())
}

/// 轮询控制文件直到 Runtime 就绪、退出或超时。
fn wait_until_ready(
    layout: &Layout,
    child: &mut Child,
    log_path: &Path,
    node: &Path,
) -> Result<RuntimeStatus, String> {
    let deadline = Instant::now() + START_TIMEOUT;

    loop {
        if let Some(status) = current_status(layout) {
            return Ok(status);
        }

        match child.try_wait() {
            Ok(Some(exit)) => {
                let tail = read_log_tail(log_path);
                return Err(format!(
                    "Runtime 进程已退出（{exit}）。请检查 node、Provider 设置和日志。{}",
                    tail
                ));
            }
            Ok(None) => {}
            Err(error) => {
                return Err(format!(
                    "检查 Runtime 进程状态失败（node={}）：{error}",
                    node.display()
                ));
            }
        }

        if Instant::now() >= deadline {
            let _ = child.kill();
            let tail = read_log_tail(log_path);
            return Err(format!(
                "Runtime 启动超时（{} 秒）。请查看日志：{}。{}",
                START_TIMEOUT.as_secs(),
                log_path.display(),
                tail
            ));
        }

        sleep(Duration::from_millis(250));
    }
}

/// 等待控制文件被 Runtime 删除。
fn wait_for_control_removal(path: &Path, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;

    loop {
        if !path.exists() {
            return true;
        }

        if Instant::now() >= deadline {
            return false;
        }

        sleep(Duration::from_millis(100));
    }
}

/// 判断进程是否仍然存在（Windows）。
#[cfg(windows)]
fn process_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return false;
    }

    unsafe { CloseHandle(handle) };
    true
}

/// 非 Windows 平台不提供进程探测；返回 true 让后续逻辑继续。
#[cfg(not(windows))]
fn process_alive(_pid: u32) -> bool {
    true
}

/// 强制结束 Runtime 进程树（Windows）。
#[cfg(windows)]
fn kill_tree(pid: u32) -> Result<(), String> {
    use std::os::windows::process::CommandExt;

    let output = Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x0800_0000)
        .status()
        .map_err(|error| format!("无法执行 taskkill（进程 {pid}）：{error}"))?;

    if !output.success() {
        return Err(format!("taskkill 未能结束 Runtime 进程 {pid}"));
    }

    Ok(())
}

/// 读取日志末尾，用于把失败原因带回界面。
fn read_log_tail(path: &Path) -> String {
    const MAX_BYTES: usize = 1500;

    let mut file = match fs::File::open(path) {
        Ok(file) => file,
        Err(_) => return String::new(),
    };

    let mut buffer = Vec::new();
    if file.read_to_end(&mut buffer).is_err() || buffer.is_empty() {
        return String::new();
    }

    let start = buffer.len().saturating_sub(MAX_BYTES);
    let text = String::from_utf8_lossy(&buffer[start..]).trim().to_string();
    if text.is_empty() {
        String::new()
    } else {
        format!("\n最近日志：\n{text}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::{Environment, Layout};
    use std::path::PathBuf;

    fn layout_with_meta(label: &str) -> Layout {
        let root = std::env::temp_dir().join(format!(
            "kotana-launcher-runtime-{}-{}",
            std::process::id(),
            label
        ));
        let data_dir = root.join("data");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&data_dir).unwrap();

        Layout {
            root: root.clone(),
            environment: Environment::Production,
            data_dir,
            node_exe: Some(PathBuf::from("node.exe")),
            runtime_entry: root.join("app").join("dist").join("cli").join("entry.js"),
            pet_dir: None,
            web_console_exe: None,
        }
    }

    fn options() -> StartOptions<'static> {
        StartOptions {
            provider: "fake",
            model: "",
            base_url: "",
            api_key: None,
        }
    }

    #[test]
    fn start_reports_missing_runtime_build() {
        let layout = layout_with_meta("missing");
        let error = start(&layout, &options()).unwrap_err();

        assert!(error.contains("Runtime 尚未构建"));
    }

    #[test]
    fn start_reports_missing_pet_in_production() {
        let layout = layout_with_meta("pet");
        fs::create_dir_all(layout.runtime_entry.parent().unwrap()).unwrap();
        fs::write(&layout.runtime_entry, "").unwrap();

        let error = start(&layout, &options()).unwrap_err();

        assert!(error.contains("缺少桌宠目录"));
    }

    #[test]
    fn start_without_api_key_is_allowed_by_preflight() {
        let layout = layout_with_meta("no-key");
        fs::create_dir_all(layout.runtime_entry.parent().unwrap()).unwrap();
        fs::write(&layout.runtime_entry, "").unwrap();

        // 缺桌宠时仍会失败，但错误与 API Key 无关。
        let error = start(&layout, &options()).unwrap_err();
        assert!(!error.contains("API Key"));
    }
}
