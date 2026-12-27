//! 运行目录单实例锁与 `--status` 状态查询。
//!
//! 锁文件位于 `<runtimeDir>/pet.lock`，只记录进程 ID 与生效路径，不保存业务配置。
//! 当检测到僵尸锁（对应 PID 已退出）时自动清理。

use serde::{Deserialize, Serialize};
use std::fmt;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const LOCK_FILE_NAME: &str = "pet.lock";

/// 锁文件内容。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LockRecord {
    pub schema_version: u32,
    pub pid: u32,
    pub runtime_dir: String,
    pub skins_dir: String,
    pub started_at_ms: u64,
}

/// `--status` 输出结构（遵循 `TOOLS_API.md` 第 6 条：带 `schemaVersion`，字段只增不减）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PetProcessStatus {
    pub schema_version: u32,
    pub running: bool,
    pub runtime_dir: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skins_dir: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
}

/// 锁操作错误。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LockError {
    pub code: &'static str,
    pub message: String,
}

impl LockError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl fmt::Display for LockError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for LockError {}

/// 持有单实例锁的守卫；Drop 时自动删除锁文件。
#[derive(Debug)]
pub struct RuntimeLockGuard {
    lock_path: PathBuf,
    pid: u32,
}

impl RuntimeLockGuard {
    /// 获取单实例锁；若已有存活实例则返回 `ALREADY_RUNNING`。
    pub fn acquire(runtime_dir: &Path, skins_dir: &Path) -> Result<Self, LockError> {
        fs::create_dir_all(runtime_dir).map_err(|err| {
            LockError::new(
                "RUNTIME_DIR_UNWRITABLE",
                format!("无法创建运行目录 {}：{err}", runtime_dir.display()),
            )
        })?;

        let lock_path = runtime_dir.join(LOCK_FILE_NAME);
        let pid = std::process::id();
        let record = LockRecord {
            schema_version: 1,
            pid,
            runtime_dir: runtime_dir.display().to_string(),
            skins_dir: skins_dir.display().to_string(),
            started_at_ms: now_ms(),
        };
        let payload = serde_json::to_string_pretty(&record)
            .map_err(|err| LockError::new("LOCK_SERIALIZE_FAILED", err.to_string()))?;

        // 最多尝试两次：第一次冲突时检查是否为僵尸锁，若是则清理后重试。
        for attempt in 0..2 {
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&lock_path)
            {
                Ok(mut file) => {
                    file.write_all(payload.as_bytes()).map_err(|err| {
                        LockError::new("LOCK_WRITE_FAILED", format!("写入锁文件失败：{err}"))
                    })?;
                    return Ok(Self { lock_path, pid });
                }
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                    if attempt == 0 {
                        if let Some(existing) = read_lock_record(&lock_path) {
                            if is_process_alive(existing.pid) {
                                return Err(LockError::new(
                                    "ALREADY_RUNNING",
                                    format!(
                                        "运行目录 {} 已有桌宠实例运行（pid={}）",
                                        runtime_dir.display(),
                                        existing.pid
                                    ),
                                ));
                            }
                        }
                        // 锁损坏或对应进程已退出，按僵尸锁清理后重试。
                        let _ = fs::remove_file(&lock_path);
                    } else {
                        return Err(LockError::new(
                            "LOCK_CONFLICT",
                            format!("无法获取锁文件：{}", lock_path.display()),
                        ));
                    }
                }
                Err(err) => {
                    return Err(LockError::new(
                        "LOCK_CREATE_FAILED",
                        format!("创建锁文件失败：{err}"),
                    ));
                }
            }
        }

        Err(LockError::new("LOCK_CONFLICT", "获取单实例锁失败"))
    }
}

impl Drop for RuntimeLockGuard {
    fn drop(&mut self) {
        if let Some(record) = read_lock_record(&self.lock_path) {
            if record.pid == self.pid {
                let _ = fs::remove_file(&self.lock_path);
            }
        }
    }
}

/// 查询指定运行目录的桌宠状态（只读，不创建目录）。
pub fn query_status(runtime_dir: &Path) -> PetProcessStatus {
    let lock_path = runtime_dir.join(LOCK_FILE_NAME);
    if let Some(record) = read_lock_record(&lock_path) {
        if is_process_alive(record.pid) {
            return PetProcessStatus {
                schema_version: 1,
                running: true,
                runtime_dir: record.runtime_dir,
                skins_dir: Some(record.skins_dir),
                pid: Some(record.pid),
            };
        }
    }

    PetProcessStatus {
        schema_version: 1,
        running: false,
        runtime_dir: runtime_dir.display().to_string(),
        skins_dir: None,
        pid: None,
    }
}

fn read_lock_record(lock_path: &Path) -> Option<LockRecord> {
    let content = fs::read_to_string(lock_path).ok()?;
    serde_json::from_str::<LockRecord>(&content).ok()
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 判断给定 PID 是否仍存活。
#[cfg(windows)]
fn is_process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    if pid == std::process::id() {
        return true;
    }

    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const STILL_ACTIVE: u32 = 259;

    extern "system" {
        fn OpenProcess(desired_access: u32, inherit_handle: i32, process_id: u32) -> *mut core::ffi::c_void;
        fn GetExitCodeProcess(handle: *mut core::ffi::c_void, exit_code: *mut u32) -> i32;
        fn CloseHandle(handle: *mut core::ffi::c_void) -> i32;
    }

    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut exit_code: u32 = 0;
        let ok = GetExitCodeProcess(handle, &mut exit_code);
        CloseHandle(handle);
        ok != 0 && exit_code == STILL_ACTIVE
    }
}

#[cfg(not(windows))]
fn is_process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    if pid == std::process::id() {
        return true;
    }
    Path::new(&format!("/proc/{pid}")).exists()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join(format!(
                "lock-{label}-{}-{}",
                std::process::id(),
                now_ms()
            ));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn acquires_reports_running_and_releases_lock() {
        let runtime = temp_dir("basic");
        let skins = temp_dir("skins");

        assert!(!query_status(&runtime).running);

        let guard = RuntimeLockGuard::acquire(&runtime, &skins).unwrap();
        let status = query_status(&runtime);
        assert!(status.running);
        assert_eq!(status.pid, Some(std::process::id()));

        // 同目录第二次加锁应拒绝
        let err = RuntimeLockGuard::acquire(&runtime, &skins).unwrap_err();
        assert_eq!(err.code, "ALREADY_RUNNING");

        drop(guard);
        assert!(!query_status(&runtime).running);
        let _ = fs::remove_dir_all(&runtime);
    }

    #[test]
    fn cleans_up_stale_zombie_lock() {
        let runtime = temp_dir("stale");
        let skins = temp_dir("skins2");
        fs::create_dir_all(&runtime).unwrap();

        let stale = LockRecord {
            schema_version: 1,
            pid: 999_999_999,
            runtime_dir: runtime.display().to_string(),
            skins_dir: skins.display().to_string(),
            started_at_ms: 1,
        };
        fs::write(
            runtime.join(LOCK_FILE_NAME),
            serde_json::to_string(&stale).unwrap(),
        )
        .unwrap();

        assert!(!query_status(&runtime).running);
        let guard = RuntimeLockGuard::acquire(&runtime, &skins).unwrap();
        assert!(query_status(&runtime).running);
        drop(guard);
        let _ = fs::remove_dir_all(&runtime);
    }
}
