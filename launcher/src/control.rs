//! 本机控制接口客户端。
//!
//! Runtime 无头模式把端口和 Bearer 令牌写到 `<dataDir>/control.json`；
//! 启动器自己的控制接口写到 `<dataDir>/launcher/control.json`，两者格式一致。
//! 这里不引入 HTTP 客户端依赖，直接用标准库完成最小的 HTTP/1.1 请求。

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// 默认连接与读取超时。
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(3);

/// 控制文件内容；Runtime 与启动器共用。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ControlFile {
    /// 固定为 1。
    #[serde(rename = "schemaVersion")]
    pub schema_version: u32,
    /// 进程号。
    pub pid: u32,
    /// 控制接口端口。
    pub port: u16,
    /// 访问令牌。
    pub token: String,
    /// 启动时间。
    #[serde(default, rename = "startedAt")]
    pub started_at: String,
}

/// `GET /status` 中启动器关心的部分。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    /// Runtime 进程号。
    #[serde(default)]
    pub pid: Option<u32>,
    /// Provider 信息。
    #[serde(default)]
    pub provider: Option<RuntimeProvider>,
    /// QQ 状态。
    #[serde(default)]
    pub qq: Option<RuntimeQq>,
    /// 主界面状态。
    #[serde(default)]
    pub web: Option<RuntimeWeb>,
    /// 桌宠状态。
    #[serde(default)]
    pub pet: Option<RuntimePet>,
}

/// 桌宠状态。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimePet {
    /// 桌宠进程是否在运行。
    #[serde(default)]
    pub running: bool,
}

/// Provider 信息。
#[derive(Debug, Clone, Default, Deserialize)]
pub struct RuntimeProvider {
    /// Provider 标识。
    #[serde(default)]
    pub name: String,
    /// 模型名称。
    #[serde(default)]
    pub model: Option<String>,
}

/// QQ 状态。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeQq {
    /// 是否已绑定。
    #[serde(default)]
    pub bound: bool,
    /// 连接状态。
    #[serde(default)]
    pub state: String,
}

/// 主界面状态。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeWeb {
    /// 是否运行中。
    #[serde(default)]
    pub running: bool,
}

impl RuntimeStatus {
    /// QQ 是否已绑定。
    pub fn qq_bound(&self) -> bool {
        self.qq.as_ref().map(|qq| qq.bound).unwrap_or(false)
    }

    /// QQ 连接状态文本。
    pub fn qq_state(&self) -> &str {
        self.qq
            .as_ref()
            .map(|qq| qq.state.as_str())
            .unwrap_or("idle")
    }

    /// 主界面是否运行中。
    pub fn web_running(&self) -> bool {
        self.web.as_ref().map(|web| web.running).unwrap_or(false)
    }

    /// 桌宠是否运行中。
    pub fn pet_running(&self) -> bool {
        self.pet.as_ref().map(|pet| pet.running).unwrap_or(false)
    }
}

/// Runtime 控制文件路径。
pub fn control_path(data_dir: &Path) -> PathBuf {
    data_dir.join("control.json")
}

/// 读取 Runtime 的 `control.json`；文件不存在时返回 None。
pub fn read_control_file(data_dir: &Path) -> Result<Option<ControlFile>, String> {
    read_file(&control_path(data_dir))
}

/// 读取任意控制文件；文件不存在时返回 None。
pub fn read_file(path: &Path) -> Result<Option<ControlFile>, String> {
    let content = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(format!("读取控制文件失败（{}）：{error}", path.display()));
        }
    };

    let file: ControlFile = serde_json::from_str(&content)
        .map_err(|error| format!("控制文件不是有效 JSON（{}）：{error}", path.display()))?;

    if file.schema_version != 1 {
        return Err(format!(
            "控制文件 schemaVersion 必须是 1（{}）",
            path.display()
        ));
    }

    if file.port == 0 || file.token.trim().is_empty() {
        return Err(format!("控制文件缺少端口或令牌（{}）", path.display()));
    }

    Ok(Some(file))
}

/// 原子写入控制文件。
pub fn write_file(path: &Path, file: &ControlFile) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("创建控制文件目录失败（{}）：{error}", parent.display()))?;
    }

    let text = format!(
        "{}\n",
        serde_json::to_string_pretty(file)
            .map_err(|error| format!("序列化控制文件失败：{error}"))?
    );
    let temporary = path.with_extension(format!("json.{}.tmp", std::process::id()));

    fs::write(&temporary, text)
        .map_err(|error| format!("写入临时控制文件失败（{}）：{error}", temporary.display()))?;
    fs::rename(&temporary, path).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        format!("替换控制文件失败（{}）：{error}", path.display())
    })?;

    Ok(())
}

/// 控制接口客户端。
#[derive(Debug, Clone)]
pub struct ControlClient {
    port: u16,
    token: String,
    timeout: Duration,
}

impl ControlClient {
    /// 使用默认超时创建客户端。
    pub fn new(port: u16, token: impl Into<String>) -> Self {
        Self {
            port,
            token: token.into(),
            timeout: DEFAULT_TIMEOUT,
        }
    }

    /// 从控制文件创建客户端。
    pub fn from_file(file: &ControlFile) -> Self {
        Self::new(file.port, file.token.clone())
    }

    /// 使用自定义超时创建客户端；测试用它避免长时间等待。
    #[cfg(test)]
    pub fn with_timeout(port: u16, token: impl Into<String>, timeout: Duration) -> Self {
        Self {
            port,
            token: token.into(),
            timeout,
        }
    }

    /// 读取 Runtime 状态。
    pub fn status(&self) -> Result<RuntimeStatus, String> {
        let data = self.request("GET", "/status")?;
        serde_json::from_value(data).map_err(|error| format!("解析 Runtime 状态失败：{error}"))
    }

    /// 启动主界面。
    pub fn web_start(&self) -> Result<(), String> {
        self.request("POST", "/web/start").map(|_| ())
    }

    /// 发起 QQ 扫码绑定。
    pub fn qq_bind(&self) -> Result<Value, String> {
        self.request("POST", "/qq/bind")
    }

    /// 读取 QQ 扫码绑定阶段，原样返回 Runtime 的数据。
    pub fn qq_bind_status(&self) -> Result<Value, String> {
        self.request("GET", "/qq/bind")
    }

    /// 立即启动桌宠。
    pub fn pet_start(&self) -> Result<Value, String> {
        // 首次启动可能要解包甚至构建桌宠，给足时间；超时只影响控制请求，不影响 Runtime。
        self.request_with_timeout("POST", "/pet/start", Duration::from_secs(180))
    }

    /// 立即停止桌宠。
    pub fn pet_stop(&self) -> Result<Value, String> {
        self.request_with_timeout("POST", "/pet/stop", Duration::from_secs(30))
    }

    /// 读取采集器状态。
    pub fn collector_status(&self) -> Result<Value, String> {
        self.request_with_timeout("GET", "/collector/status", Duration::from_secs(30))
    }

    /// 启动采集器。
    pub fn collector_start(&self) -> Result<Value, String> {
        self.request_with_timeout("POST", "/collector/start", Duration::from_secs(30))
    }

    /// 停止采集器。
    pub fn collector_stop(&self) -> Result<Value, String> {
        self.request_with_timeout("POST", "/collector/stop", Duration::from_secs(30))
    }

    /// 暂停采集。
    pub fn collector_pause(&self) -> Result<Value, String> {
        self.request_with_timeout("POST", "/collector/pause", Duration::from_secs(30))
    }

    /// 继续采集。
    pub fn collector_resume(&self) -> Result<Value, String> {
        self.request_with_timeout("POST", "/collector/resume", Duration::from_secs(30))
    }

    /// 读取 agent 卡片状态；扫描 PATH 与版本需要比普通状态查询更久。
    pub fn agents_status(&self) -> Result<Value, String> {
        self.request_with_timeout("GET", "/agents/status", Duration::from_secs(60))
    }

    /// 真实调用一次 agent；模型可能在登录或网络请求上停留。
    pub fn agents_test(&self, id: &str) -> Result<Value, String> {
        let body = serde_json::to_vec(&serde_json::json!({ "id": id }))
            .map_err(|error| format!("序列化 agent 测试请求失败：{error}"))?;
        self.request_json_with_timeout("POST", "/agents/test", &body, Duration::from_secs(180))
    }

    /// 安装 agent；npm 安装后还会自动测试一次。
    pub fn agents_install(&self, id: &str, scope: &str) -> Result<Value, String> {
        let body = serde_json::to_vec(&serde_json::json!({ "id": id, "scope": scope }))
            .map_err(|error| format!("序列化 agent 安装请求失败：{error}"))?;
        self.request_json_with_timeout("POST", "/agents/install", &body, Duration::from_secs(300))
    }

    /// 保存或清除用户指定的安装路径。
    pub fn agents_set_path(&self, id: &str, path: &str) -> Result<Value, String> {
        let body = serde_json::to_vec(&serde_json::json!({ "id": id, "path": path }))
            .map_err(|error| format!("序列化 agent 路径请求失败：{error}"))?;
        self.request_json_with_timeout("POST", "/agents/path", &body, Duration::from_secs(60))
    }

    /// 请求 Runtime 退出。
    pub fn shutdown(&self) -> Result<(), String> {
        self.request("POST", "/shutdown").map(|_| ())
    }

    /// 发送一次请求并解出 `{ok,data|error}` 信封里的 data。
    ///
    /// 启动器控制接口与 Runtime 使用同一信封格式，所以这个入口也公开给
    /// 启动器自己的控制 API 使用。
    pub fn request(&self, method: &str, path: &str) -> Result<Value, String> {
        self.request_with_timeout(method, path, self.timeout)
    }

    /// 使用自定义超时发送请求；长任务（启动桌宠、采集器）使用。
    pub fn request_with_timeout(
        &self,
        method: &str,
        path: &str,
        timeout: Duration,
    ) -> Result<Value, String> {
        self.request_json_with_timeout(method, path, &[], timeout)
    }

    /// 带 JSON 请求体发送请求；解包 `{ok,data|error}` 信封。
    pub fn request_json_with_timeout(
        &self,
        method: &str,
        path: &str,
        body: &[u8],
        timeout: Duration,
    ) -> Result<Value, String> {
        let (status, raw) = self.exchange_with_timeout(method, path, body, timeout)?;
        decode_envelope(status, &raw)
    }

    /// 使用指定超时完成一次 HTTP 往返。
    fn exchange_with_timeout(
        &self,
        method: &str,
        path: &str,
        body: &[u8],
        timeout: Duration,
    ) -> Result<(u16, Vec<u8>), String> {
        let address = SocketAddr::from(([127, 0, 0, 1], self.port));
        let mut stream = TcpStream::connect_timeout(&address, timeout)
            .map_err(|error| format!("无法连接 Kotana 控制接口（端口 {}）：{error}", self.port))?;
        stream
            .set_read_timeout(Some(timeout))
            .map_err(|error| format!("设置控制接口读取超时失败：{error}"))?;
        stream
            .set_write_timeout(Some(timeout))
            .map_err(|error| format!("设置控制接口写入超时失败：{error}"))?;

        let request = format!(
            "{method} {path} HTTP/1.1\r\n\
             Host: 127.0.0.1:{port}\r\n\
             Authorization: Bearer {token}\r\n\
             Accept: application/json\r\n\
             Connection: close\r\n\
             Content-Length: {length}\r\n\
             \r\n",
            port = self.port,
            token = self.token,
            length = body.len(),
        );

        stream
            .write_all(request.as_bytes())
            .and_then(|_| stream.write_all(body))
            .map_err(|error| format!("写入控制接口请求失败：{error}"))?;

        let mut raw = Vec::new();
        stream
            .read_to_end(&mut raw)
            .map_err(|error| format!("读取控制接口响应失败：{error}"))?;

        parse_response(&raw)
    }
}

/// 解包控制接口的统一信封。
fn decode_envelope(status: u16, raw: &[u8]) -> Result<Value, String> {
    let envelope: Value = match serde_json::from_slice(raw) {
        Ok(envelope) => envelope,
        Err(error) => {
            if !(200..300).contains(&status) {
                let detail = String::from_utf8_lossy(raw);
                return Err(format!("控制接口返回 HTTP {status}：{}", detail.trim()));
            }

            return Err(format!("Runtime 控制接口返回的不是有效 JSON：{error}"));
        }
    };

    if envelope.get("ok").and_then(Value::as_bool) == Some(true) && (200..300).contains(&status) {
        return Ok(envelope.get("data").cloned().unwrap_or(Value::Null));
    }

    let message = envelope
        .get("error")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("Runtime 控制接口返回未知错误");

    Err(message.to_string())
}

/// 解析 HTTP 响应，返回状态码与响应体。
fn parse_response(raw: &[u8]) -> Result<(u16, Vec<u8>), String> {
    let header_end = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or_else(|| "控制接口响应缺少 HTTP 头结束标记".to_string())?;

    let header = String::from_utf8_lossy(&raw[..header_end]);
    let mut lines = header.split("\r\n");

    let status_line = lines
        .next()
        .ok_or_else(|| "控制接口响应缺少状态行".to_string())?;
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|value| value.parse::<u16>().ok())
        .ok_or_else(|| format!("无法解析控制接口状态行：{status_line}"))?;

    let mut content_length: Option<usize> = None;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                content_length = value.trim().parse::<usize>().ok();
            }
        }
    }

    let body = raw[header_end + 4..].to_vec();
    match content_length {
        Some(length) if body.len() < length => Err(format!(
            "控制接口响应不完整：期望 {length} 字节，实际 {} 字节",
            body.len()
        )),
        Some(length) => Ok((status, body[..length].to_vec())),
        None => Ok((status, body)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::thread;

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    /// 启动只响应一次的假 HTTP 服务。
    fn serve_once(response: String) -> (u16, thread::JoinHandle<()>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();

        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0u8; 4096];
            let _ = stream.read(&mut buffer);
            stream.write_all(response.as_bytes()).unwrap();
        });

        (port, handle)
    }

    /// 构造带 Content-Length 的响应。
    fn response(status: u16, body: &str) -> String {
        format!(
            "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    #[test]
    fn request_returns_data_from_envelope() {
        let (port, handle) = serve_once(response(
            200,
            r#"{"ok":true,"data":{"running":true,"pid":4321}}"#,
        ));
        let client = ControlClient::with_timeout(port, "token", Duration::from_secs(1));

        let data = client.request("GET", "/status").unwrap();
        handle.join().unwrap();

        assert_eq!(data["running"], true);
        assert_eq!(data["pid"], 4321);
    }

    #[test]
    fn request_surfaces_error_envelope() {
        let (port, handle) = serve_once(response(401, r#"{"ok":false,"error":"未授权"}"#));
        let client = ControlClient::with_timeout(port, "token", Duration::from_secs(1));

        let error = client.request("GET", "/status").unwrap_err();
        handle.join().unwrap();

        assert_eq!(error, "未授权");
    }

    #[test]
    fn request_times_out_when_server_is_silent() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let (_stream, _) = listener.accept().unwrap();
            thread::sleep(Duration::from_millis(600));
        });

        let client = ControlClient::with_timeout(port, "token", Duration::from_millis(120));
        let error = client.request("GET", "/status").unwrap_err();

        handle.join().unwrap();
        assert!(error.contains("读取控制接口响应失败"));
    }

    #[test]
    fn parses_control_file() {
        let id = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "kotana-launcher-control-{}-{}",
            std::process::id(),
            id
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            control_path(&dir),
            r#"{"schemaVersion":1,"pid":1,"port":1234,"token":"abc","startedAt":"now"}"#,
        )
        .unwrap();

        let file = read_control_file(&dir).unwrap().unwrap();
        assert_eq!(file.port, 1234);
        assert_eq!(file.token, "abc");

        fs::write(
            control_path(&dir),
            r#"{"schemaVersion":2,"pid":1,"port":1,"token":"x"}"#,
        )
        .unwrap();
        assert!(read_control_file(&dir).is_err());
    }

    #[test]
    fn missing_control_file_is_none() {
        let dir = std::env::temp_dir().join(format!(
            "kotana-launcher-control-missing-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);

        assert!(read_control_file(&dir).unwrap().is_none());
    }
}
