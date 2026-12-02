//! 启动器单实例。
//!
//! 第一个启动器在 `<dataDir>/launcher/instance.json` 写入 pid 与一个本机
//! 焦点端口；第二个启动器连接该端口发送 `focus`，已有实例打开值班台后，
//! 第二个启动器自行退出。

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

/// 单实例记录。
#[derive(Debug, Clone, Serialize, Deserialize)]
struct InstanceFile {
    /// 启动器进程号。
    pid: u32,
    /// 接收聚焦请求的端口。
    port: u16,
}

/// 当前启动器的单实例守卫；释放时删除记录文件。
#[derive(Debug)]
pub struct InstanceGuard {
    path: PathBuf,
    stopped: Arc<AtomicBool>,
}

impl Drop for InstanceGuard {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Relaxed);
        let _ = fs::remove_file(&self.path);
    }
}

/// 单实例记录文件路径。
pub fn instance_path(data_dir: &Path) -> PathBuf {
    data_dir.join("launcher").join("instance.json")
}

/// 获取单实例锁。
///
/// 已有实例可达时返回错误；陈旧记录会被清理。`on_focus` 在第二个启动器
/// 请求聚焦时被调用，由调用方负责打开值班台。
pub fn acquire(
    data_dir: &Path,
    on_focus: impl Fn() + Send + 'static,
) -> Result<InstanceGuard, String> {
    let path = instance_path(data_dir);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("创建启动器记录目录失败：{error}"))?;
    }

    if let Some(existing) = read_instance(&path) {
        if request_focus(existing.port) {
            return Err("Kotana 启动器已在运行。已通知已有实例打开值班台。".to_string());
        }

        // 端口不可达，说明上次异常退出留下的记录已经失效。
        let _ = fs::remove_file(&path);
    }

    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|error| format!("创建启动器焦点端口失败：{error}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|error| format!("设置启动器焦点端口失败：{error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("读取启动器焦点端口失败：{error}"))?
        .port();

    write_instance(
        &path,
        &InstanceFile {
            pid: std::process::id(),
            port,
        },
    )?;

    let stopped = Arc::new(AtomicBool::new(false));
    let thread_stopped = Arc::clone(&stopped);
    thread::spawn(move || {
        while !thread_stopped.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_read_timeout(Some(Duration::from_millis(300)));
                    let mut buffer = [0u8; 32];
                    let read = stream.read(&mut buffer).unwrap_or(0);
                    let command = String::from_utf8_lossy(&buffer[..read]);
                    if command.trim().eq_ignore_ascii_case("focus") {
                        on_focus();
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(150));
                }
                Err(_) => break,
            }
        }
    });

    Ok(InstanceGuard { path, stopped })
}

/// 读取单实例记录；内容缺失或损坏时视为没有记录。
fn read_instance(path: &Path) -> Option<InstanceFile> {
    let content = fs::read_to_string(path).ok()?;
    serde_json::from_str(&content).ok()
}

/// 请求已有实例聚焦。
fn request_focus(port: u16) -> bool {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&address, Duration::from_millis(300)) else {
        return false;
    };

    stream
        .write_all(b"focus\n")
        .and_then(|_| stream.flush())
        .is_ok()
}

/// 原子写入单实例记录。
fn write_instance(path: &Path, file: &InstanceFile) -> Result<(), String> {
    let text = serde_json::to_string_pretty(file)
        .map_err(|error| format!("序列化启动器记录失败：{error}"))?;
    let temporary = path.with_extension(format!("json.{}.tmp", std::process::id()));

    fs::write(&temporary, format!("{text}\n"))
        .map_err(|error| format!("写入启动器记录失败：{error}"))?;
    fs::rename(&temporary, path).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        format!("替换启动器记录失败：{error}")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::mpsc;

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(label: &str) -> PathBuf {
        let id = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "kotana-launcher-instance-{}-{}-{}",
            std::process::id(),
            id,
            label
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn stale_record_is_replaced() {
        let dir = temp_dir("stale");
        let path = instance_path(&dir);
        fs::create_dir_all(path.parent().unwrap()).unwrap();

        // 拿一个端口后立刻释放，模拟上次异常退出。
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        fs::write(&path, format!(r#"{{"pid":99999,"port":{port}}}"#)).unwrap();

        let guard = acquire(&dir, || {}).unwrap();
        assert!(path.is_file());
        drop(guard);
    }

    #[test]
    fn second_instance_focuses_first() {
        let dir = temp_dir("focus");
        let (sender, receiver) = mpsc::channel();

        let first = acquire(&dir, move || {
            let _ = sender.send(());
        })
        .unwrap();

        let error = acquire(&dir, || {}).unwrap_err();
        assert!(error.contains("已在运行"));
        receiver
            .recv_timeout(Duration::from_secs(2))
            .expect("第一个实例应收到聚焦请求");

        drop(first);
    }
}
