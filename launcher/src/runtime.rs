//! Runtime 子进程生命周期。
//!
//! 启动器不实现 Runtime 逻辑，只负责用正确的环境变量拉起
//! `node app/dist/cli/entry.js run`，再通过控制接口确认它已经就绪。
//! 没有 API Key 时也照常启动：Provider 校验由 Runtime 在真正调用模型时完成。

use crate::control::{self, ControlClient, RuntimeStatus};
use crate::layout::{Environment, Layout};
use crate::portable_manifest;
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

/// Runtime 退出兜底。
///
/// Runtime 会拉起桌宠、值班台和 agent-desktop 等子进程。启动器退出时只靠
/// 一次 HTTP 退出请求并不可靠：Runtime 可能正忙、清理可能超时，Electron
/// 子进程还可能先换过主进程。把 Runtime 放进一个「句柄关闭即结束」的作业
/// 对象后，无论启动器是托盘退出、崩溃还是被任务管理器结束，作业里的整棵
/// 进程树都会随启动器进程一起消失，不会留下孤儿进程。
#[cfg(windows)]
mod job {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;
    use std::ptr::null;
    use std::sync::OnceLock;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    /// 保存作业句柄；句柄有意不关闭，进程退出时由系统关闭并结束作业。
    static JOB: OnceLock<usize> = OnceLock::new();

    /// 把 Runtime 进程加入启动器的退出作业；失败时不影响启动。
    pub fn assign(child: &Child) {
        let handle = *JOB.get_or_init(|| unsafe {
            let job = CreateJobObjectW(null(), null());
            if job.is_null() {
                return 0;
            }

            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let configured = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const c_void,
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if configured == 0 {
                CloseHandle(job);
                return 0;
            }

            job as usize
        });

        if handle == 0 {
            return;
        }

        unsafe {
            AssignProcessToJobObject(handle as HANDLE, child.as_raw_handle() as HANDLE);
        }
    }
}

/// 非 Windows 平台不需要作业对象。
#[cfg(not(windows))]
mod job {
    use std::process::Child;

    pub fn assign(_child: &Child) {}
}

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

    // 上一次 Runtime 被强制结束后可能留下 runtime.lock；确认锁里的进程已经
    // 退出就清掉，否则新 Runtime 会以「已有实例」为由拒绝启动。
    clear_stale_runtime_lock(layout);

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
            command.env("KOTANA_PET_DIR", pet_dir);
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
    // 先绑进启动器退出作业，再等待就绪；此后 Runtime 拉起的桌宠、值班台和
    // agent-desktop 都会继承同一作业，启动器退出时一起结束。
    job::assign(&child);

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

    let control_path = control::control_path(&layout.data_dir);
    if !process_alive(file.pid) {
        // 控制文件来自已经退出的 Runtime，清理后按「本来就没运行」处理。
        let _ = fs::remove_file(&control_path);
        return Ok(false);
    }

    // 状态查询可能因为 Runtime 正忙于长任务而超时；退出请求仍要发出去，
    // 不能因为一次 status 失败就放弃，否则启动器退出后会留下整棵进程树。
    let client = ControlClient::from_file(&file);
    let _ = client.shutdown();

    if wait_for_process_exit(file.pid, STOP_TIMEOUT) {
        let _ = fs::remove_file(&control_path);
        remove_stale_runtime_lock(layout, file.pid);
        return Ok(true);
    }

    // 优雅退出超时：只对确认仍是 Runtime 的 node 进程强杀，避免 pid 被复用后误杀。
    #[cfg(windows)]
    {
        if is_node_process(file.pid) {
            kill_tree(file.pid)?;
        }
    }

    if wait_for_process_exit(file.pid, KILL_TIMEOUT) {
        let _ = fs::remove_file(&control_path);
        remove_stale_runtime_lock(layout, file.pid);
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

        if !pet_dir.join("kotana-pet.exe").is_file() || !pet_dir.join("skins").is_dir() {
            return Err(format!(
                "便携包内的桌宠不完整（缺少 kotana-pet.exe 或 skins/）：{}。请重新运行 `pnpm pack:portable`。",
                pet_dir.display()
            ));
        }

        portable_manifest::validate(&layout.root)?;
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

/// 等待 Runtime 进程真正退出。
///
/// 只等 `control.json` 被删除是不够的：Runtime 会先关闭控制接口，再清理
/// 桌宠、值班台和 agent-desktop。启动器必须等到进程本身结束，否则提前退出
/// 会把仍在清理的子进程留在后台。
fn wait_for_process_exit(pid: u32, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;

    loop {
        if !process_alive(pid) {
            return true;
        }

        if Instant::now() >= deadline {
            return false;
        }

        sleep(Duration::from_millis(100));
    }
}

/// 判断给定 pid 是否仍然是 node 进程，防止控制文件过期后误杀复用 pid 的其它程序。
#[cfg(windows)]
fn is_node_process(pid: u32) -> bool {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return false;
    }

    // 长路径下 MAX_PATH 不够；留足缓冲区避免把 Runtime 误判成其它程序。
    let mut buffer = vec![0u16; 32_768];
    let mut length = buffer.len() as u32;
    let ok = unsafe { QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut length) };
    unsafe { CloseHandle(handle) };

    if ok == 0 {
        return false;
    }

    let path = OsString::from_wide(&buffer[..length as usize]);
    Path::new(&path)
        .file_name()
        .and_then(|name| name.to_str())
        .map(|name| name.eq_ignore_ascii_case("node.exe"))
        .unwrap_or(false)
}

/// 判断进程是否仍然存在（Windows）。
#[cfg(windows)]
fn process_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
    };

    let handle = unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            0,
            pid,
        )
    };
    if handle.is_null() {
        return false;
    }

    // 仅能打开进程还不够：进程已结束但仍有句柄未释放时，OpenProcess 也会成功。
    // 用 WaitForSingleObject 看内核对象是否已置为有信号（已退出）。
    let state = unsafe { WaitForSingleObject(handle, 0) };
    unsafe { CloseHandle(handle) };
    state == WAIT_TIMEOUT
}

/// 非 Windows 平台不提供进程探测；返回 true 让后续逻辑继续。
#[cfg(not(windows))]
fn process_alive(_pid: u32) -> bool {
    true
}

/// 启动前清理属于已退出 Runtime 的 `runtime.lock`。
///
/// 正常退出时 Runtime 会自己删锁；强制结束或崩溃时锁会留下。只要锁里的
/// 进程确实已经退出，就先清掉，避免新 Runtime 被陈旧锁挡住。
fn clear_stale_runtime_lock(layout: &Layout) {
    let path = layout.data_dir.join("runtime.lock");
    let Some(pid) = read_lock_pid(&path) else {
        return;
    };

    if !process_alive(pid) {
        let _ = fs::remove_file(&path);
    }
}

/// 停止成功后按 pid 清理 `runtime.lock`，避免被强杀的 Runtime 留下陈旧锁。
fn remove_stale_runtime_lock(layout: &Layout, pid: u32) {
    let path = layout.data_dir.join("runtime.lock");
    if read_lock_pid(&path) == Some(pid) && !process_alive(pid) {
        let _ = fs::remove_file(&path);
    }
}

/// 读取 `runtime.lock` 里记录的 pid。
fn read_lock_pid(path: &Path) -> Option<u32> {
    let text = fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    value
        .get("pid")?
        .as_u64()
        .and_then(|pid| u32::try_from(pid).ok())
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
    use std::io::{Seek, SeekFrom};
    const MAX_BYTES: usize = 1500;

    let mut file = match fs::File::open(path) {
        Ok(file) => file,
        Err(_) => return String::new(),
    };

    let len = match file.metadata() {
        Ok(meta) => meta.len(),
        Err(_) => return String::new(),
    };
    if len == 0 {
        return String::new();
    }

    let read_len = (len as usize).min(MAX_BYTES);
    if file.seek(SeekFrom::End(-(read_len as i64))).is_err() {
        return String::new();
    }

    let mut buffer = vec![0u8; read_len];
    if file.read_exact(&mut buffer).is_err() {
        return String::new();
    }

    let text = String::from_utf8_lossy(&buffer).trim().to_string();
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
    fn read_lock_pid_parses_runtime_lock() {
        let layout = layout_with_meta("read-lock");
        let path = layout.data_dir.join("runtime.lock");
        fs::write(
            &path,
            format!(r#"{{"schemaVersion":1,"pid":{}}}"#, std::process::id()),
        )
        .unwrap();

        assert_eq!(read_lock_pid(&path), Some(std::process::id()));
    }

    #[test]
    fn clear_stale_runtime_lock_keeps_live_owner() {
        let layout = layout_with_meta("live-lock");
        let path = layout.data_dir.join("runtime.lock");
        fs::write(
            &path,
            format!(r#"{{"schemaVersion":1,"pid":{}}}"#, std::process::id()),
        )
        .unwrap();

        clear_stale_runtime_lock(&layout);

        assert!(path.exists());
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

    #[test]
    fn production_preflight_rejects_missing_portable_manifest() {
        let mut layout = layout_with_meta("manifest-missing");
        fs::create_dir_all(layout.runtime_entry.parent().unwrap()).unwrap();
        fs::write(&layout.runtime_entry, "").unwrap();
        let pet_dir = layout.root.join("pet");
        fs::create_dir_all(pet_dir.join("skins")).unwrap();
        fs::write(pet_dir.join("kotana-pet.exe"), "").unwrap();
        layout.pet_dir = Some(pet_dir);

        let error = preflight(&layout).unwrap_err();
        assert!(error.contains("PORTABLE_MANIFEST_MISSING"));
    }

    #[test]
    fn production_preflight_rejects_incomplete_kotana_pet_dir() {
        let mut layout = layout_with_meta("pet-incomplete");
        fs::create_dir_all(layout.runtime_entry.parent().unwrap()).unwrap();
        fs::write(&layout.runtime_entry, "").unwrap();
        let pet_dir = layout.root.join("pet");
        fs::create_dir_all(&pet_dir).unwrap();
        layout.pet_dir = Some(pet_dir);

        let error = preflight(&layout).unwrap_err();
        assert!(error.contains("kotana-pet.exe"));
    }

    #[test]
    fn development_preflight_does_not_require_portable_manifest() {
        let mut layout = layout_with_meta("manifest-development");
        layout.environment = Environment::Development;
        fs::create_dir_all(layout.runtime_entry.parent().unwrap()).unwrap();
        fs::write(&layout.runtime_entry, "").unwrap();

        assert!(preflight(&layout).is_ok());
    }
}
