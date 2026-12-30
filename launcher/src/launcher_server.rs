//! 启动器本机控制 API。
//!
//! 只监听 `127.0.0.1` 的随机端口，要求 Bearer 令牌；端口和令牌写入
//! `<dataDir>/launcher/control.json`，供主界面的 `launcher_request` 读取。
//! 这里同时承载设置、Runtime 生命周期和 QQ 绑定的业务逻辑。

use crate::autostart;
use crate::control::{self, ControlClient, ControlFile};
use crate::layout::Layout;
use crate::runtime::{self, StartOptions};
use crate::secrets;
use crate::settings::{self, SaveSettingsInput, SettingsView};
use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// 读取请求的上限，避免异常客户端占满内存。
const MAX_REQUEST_BYTES: usize = 64 * 1024;

/// 单次连接读写超时。
const SOCKET_TIMEOUT: Duration = Duration::from_secs(10);

/// 启动器控制文件路径。
pub fn control_path(data_dir: &Path) -> PathBuf {
    data_dir.join("launcher").join("control.json")
}

/// 读取启动器控制文件；不存在时返回 None。
pub fn read_control_file(data_dir: &Path) -> Result<Option<ControlFile>, String> {
    control::read_file(&control_path(data_dir))
}

/// 主界面可见的 Runtime 状态。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeView {
    /// 是否运行中。
    pub running: bool,
    /// Runtime 进程号。
    pub pid: Option<u32>,
    /// Runtime 使用的 Provider。
    pub provider: Option<String>,
    /// Runtime 使用的模型。
    pub model: Option<String>,
    /// 主界面是否运行中。
    pub web_running: bool,
    /// QQ 是否已绑定。
    pub qq_bound: bool,
    /// QQ 连接状态。
    pub qq_state: String,
    /// 桌宠是否运行中。
    pub pet_running: bool,
}

/// `GET /status` 的响应。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusResponse {
    /// 仓库或便携包根目录。
    pub root: String,
    /// 数据目录。
    pub data_dir: String,
    /// development / production。
    pub environment: String,
    /// 是否已经具备可用的 Provider 配置。
    ///
    /// 仅用于决定首次启动是否打开设置中心，不阻止 Runtime 启动。
    pub configured: bool,
    /// Runtime 状态。
    pub runtime: RuntimeView,
    /// 设置视图（不含密钥）。
    pub settings: SettingsView,
    /// 最近的错误。
    pub last_error: Option<String>,
}

/// 启动器共享状态。
pub struct Launcher {
    layout: Layout,
    init_error: Option<String>,
    last_error: Mutex<Option<String>>,
    /// 串行化 Runtime 生命周期操作，避免并发 start/stop 交叉。
    lifecycle: Mutex<()>,
    /// 退出时唤醒主线程的钩子。
    quit_hook: Mutex<Option<Box<dyn Fn() + Send + Sync>>>,
}

impl Launcher {
    /// 创建启动器状态。
    pub fn new(layout: Layout, init_error: Option<String>) -> Self {
        Self {
            layout,
            init_error,
            last_error: Mutex::new(None),
            lifecycle: Mutex::new(()),
            quit_hook: Mutex::new(None),
        }
    }

    /// 布局信息。
    pub fn layout(&self) -> &Layout {
        &self.layout
    }

    /// 注册退出钩子；由 main 在托盘就绪后设置。
    pub fn set_quit_hook(&self, hook: impl Fn() + Send + Sync + 'static) {
        if let Ok(mut guard) = self.quit_hook.lock() {
            *guard = Some(Box::new(hook));
        }
    }

    /// 请求启动器退出。
    pub fn request_quit(&self) {
        if let Ok(guard) = self.quit_hook.lock() {
            if let Some(hook) = guard.as_ref() {
                hook();
            }
        }
    }

    /// 组装状态快照。
    pub fn status(&self) -> StatusResponse {
        let settings_result = settings::load_provider(&self.layout.data_dir);
        let settings_error = settings_result.as_ref().err().cloned();
        let provider_settings = settings_result.unwrap_or_default();

        let pet_enabled_result = settings::load_pet_autostart(&self.layout.data_dir);
        let pet_error = pet_enabled_result.as_ref().err().cloned();
        let pet_enabled = pet_enabled_result.unwrap_or(true);
        let autostart_supported = self.layout.environment == crate::layout::Environment::Production;
        let (autostart_status, autostart_error) = if autostart_supported {
            let result = autostart::status();
            let error = result.as_ref().err().cloned();
            (result.unwrap_or_default(), error)
        } else {
            (autostart::AutostartStatus::default(), None)
        };

        // fake Provider 不需要 API Key；其它 Provider 只读取凭据状态，不返回值。
        let has_api_key = match provider_settings.provider.as_deref() {
            Some("fake") | None => false,
            Some(provider) => secrets::read(provider)
                .ok()
                .flatten()
                .map(|key| !key.trim().is_empty())
                .unwrap_or(false),
        };

        let view = settings::view(
            &provider_settings,
            has_api_key,
            pet_enabled,
            autostart_status.configured,
            autostart_status.enabled,
            autostart_status.conflict,
            autostart_supported,
        );
        let configured = match provider_settings.provider.as_deref() {
            Some("fake") => true,
            Some(_) => has_api_key,
            None => false,
        };

        let runtime_status = runtime::current_status(&self.layout);
        let running = runtime_status.is_some();
        let pid = runtime_status.as_ref().and_then(|status| status.pid);
        let provider = runtime_status
            .as_ref()
            .and_then(|status| status.provider.as_ref())
            .map(|provider| provider.name.clone())
            .or_else(|| provider_settings.provider.clone());
        let model = runtime_status
            .as_ref()
            .and_then(|status| status.provider.as_ref())
            .and_then(|provider| provider.model.clone())
            .or_else(|| provider_settings.model.clone());
        let (web_running, qq_bound, qq_state) = match &runtime_status {
            Some(status) => (
                status.web_running(),
                status.qq_bound(),
                status.qq_state().to_string(),
            ),
            None => (false, false, "idle".to_string()),
        };
        let pet_running = runtime_status
            .as_ref()
            .map(|status| status.pet_running())
            .unwrap_or(false);

        let last_error = self
            .init_error
            .clone()
            .or_else(|| self.last_error.lock().ok().and_then(|guard| guard.clone()))
            .or(settings_error)
            .or(pet_error)
            .or(autostart_error);

        StatusResponse {
            root: self.layout.root.to_string_lossy().into_owned(),
            data_dir: self.layout.data_dir.to_string_lossy().into_owned(),
            environment: self.layout.environment.as_str().to_string(),
            configured,
            runtime: RuntimeView {
                running,
                pid,
                provider,
                model,
                web_running,
                qq_bound,
                qq_state,
                pet_running,
            },
            settings: view,
            last_error,
        }
    }

    /// 保存设置与 API Key；Runtime 正在运行时立即重启使新配置生效。
    ///
    /// Provider 配置只在 Runtime 启动时读取，无法热加载。保存后停在
    /// 「需要重启」的半程状态会打断首次使用引导，因此这里在保存完成后
    /// 直接重启；主界面会由重启流程重新拉起并回到未完成的引导。
    pub fn save_settings(&self, input: &SaveSettingsInput) -> Result<StatusResponse, String> {
        self.run_op(|| {
            let saved = settings::save(&self.layout.data_dir, input)?;

            if let Some(key) = input
                .api_key
                .as_deref()
                .map(str::trim)
                .filter(|key| !key.is_empty())
            {
                let provider = saved
                    .provider
                    .clone()
                    .ok_or_else(|| "保存 Provider 失败".to_string())?;
                secrets::write(&provider, key)?;
            }

            // Runtime 没在运行时只落盘，等用户从设置页或下次启动时生效。
            let _guard = self
                .lifecycle
                .lock()
                .map_err(|_| "启动器生命周期锁已损坏".to_string())?;

            if runtime::current_status(&self.layout).is_some() {
                self.restart_runtime_locked()?;
            }

            Ok(self.status())
        })
    }

    /// 本次进程内启停桌宠；不修改「随 Kotana 启动」偏好。
    pub fn set_pet_enabled(&self, enabled: bool) -> Result<StatusResponse, String> {
        self.run_op(|| {
            if runtime::current_status(&self.layout).is_some() {
                let client = self.require_client()?;
                if enabled {
                    client.pet_start()?;
                } else {
                    client.pet_stop()?;
                }
            }

            Ok(self.status())
        })
    }

    /// 保存「随 Kotana 启动」偏好；Runtime 正在运行且开启时立即拉起桌宠。
    pub fn set_pet_autostart(&self, enabled: bool) -> Result<StatusResponse, String> {
        self.run_op(|| {
            if enabled && runtime::current_status(&self.layout).is_some() {
                let client = self.require_client()?;
                client.pet_start()?;
            }

            settings::save_pet_autostart(&self.layout.data_dir, enabled)?;
            Ok(self.status())
        })
    }

    /// 修改 Kotana 当前用户的开机自启。
    pub fn set_autostart(&self, enabled: bool) -> Result<StatusResponse, String> {
        self.run_op(|| {
            if self.layout.environment != crate::layout::Environment::Production {
                return Err("开发环境不修改 Windows 用户自启项；请使用便携包启动器。".to_string());
            }
            autostart::set_enabled(enabled)?;
            Ok(self.status())
        })
    }
    /// 读取采集器状态。
    pub fn collector_status(&self) -> Result<Value, String> {
        self.run_op(|| self.require_client()?.collector_status())
    }

    /// 启动采集器。
    pub fn collector_start(&self) -> Result<Value, String> {
        self.run_op(|| self.require_client()?.collector_start())
    }

    /// 停止采集器。
    pub fn collector_stop(&self) -> Result<Value, String> {
        self.run_op(|| self.require_client()?.collector_stop())
    }

    /// 暂停采集。
    pub fn collector_pause(&self) -> Result<Value, String> {
        self.run_op(|| self.require_client()?.collector_pause())
    }

    /// 继续采集。
    pub fn collector_resume(&self) -> Result<Value, String> {
        self.run_op(|| self.require_client()?.collector_resume())
    }

    /// 读取设置中心 Agents 页的卡片状态。
    pub fn agents_status(&self) -> Result<Value, String> {
        self.run_op(|| self.require_client()?.agents_status())
    }

    /// 真实调用一次 agent。
    pub fn agents_test(&self, id: &str) -> Result<Value, String> {
        self.run_op(|| self.require_client()?.agents_test(id))
    }

    /// 安装 agent。
    pub fn agents_install(&self, id: &str, scope: &str) -> Result<Value, String> {
        self.run_op(|| self.require_client()?.agents_install(id, scope))
    }

    /// 保存或清除用户指定的安装路径。
    pub fn agents_set_path(&self, id: &str, path: &str) -> Result<Value, String> {
        self.run_op(|| self.require_client()?.agents_set_path(id, path))
    }

    /// 启动 Runtime；没有 API Key 也允许启动。
    pub fn start_runtime(&self) -> Result<StatusResponse, String> {
        self.run_op(|| {
            let _guard = self
                .lifecycle
                .lock()
                .map_err(|_| "启动器生命周期锁已损坏".to_string())?;
            self.start_runtime_locked()?;
            Ok(self.status())
        })
    }

    /// 停止 Runtime。
    pub fn stop_runtime(&self) -> Result<StatusResponse, String> {
        self.run_op(|| {
            let _guard = self
                .lifecycle
                .lock()
                .map_err(|_| "启动器生命周期锁已损坏".to_string())?;
            runtime::stop(&self.layout)?;
            Ok(self.status())
        })
    }

    /// 重启 Runtime：先停止，再按当前设置启动；原来打开的主界面会重新拉起。
    pub fn restart_runtime(&self) -> Result<StatusResponse, String> {
        self.run_op(|| {
            let _guard = self
                .lifecycle
                .lock()
                .map_err(|_| "启动器生命周期锁已损坏".to_string())?;
            self.restart_runtime_locked()?;
            Ok(self.status())
        })
    }

    /// 重启 Runtime 的实际逻辑，调用方需持有生命周期锁。
    fn restart_runtime_locked(&self) -> Result<(), String> {
        let web_was_running = runtime::current_status(&self.layout)
            .map(|status| status.web_running())
            .unwrap_or(false);

        runtime::stop(&self.layout)?;
        self.start_runtime_locked()?;

        if web_was_running {
            // 主界面原本由 Runtime 拉起；重启后尽力恢复，失败不改变重启结论。
            if let Ok(client) = self.require_client() {
                let _ = client.web_start();
            }
        }

        Ok(())
    }

    /// 确保 Runtime 运行并拉起主界面；已隐藏的主界面会被重新唤起。
    pub fn web_start(&self) -> Result<StatusResponse, String> {
        self.run_op(|| {
            let _guard = self
                .lifecycle
                .lock()
                .map_err(|_| "启动器生命周期锁已损坏".to_string())?;

            if runtime::current_status(&self.layout).is_none() {
                self.start_runtime_locked()?;
            }

            let client = self.require_client()?;
            let status = client.status()?;

            if status.web_running() {
                // 主界面以 --no-tray 运行，关闭窗口只是隐藏；再启动一次会通过
                // 主界面自己的单实例通道把已有窗口带到前台。
                self.focus_web_console();
            } else {
                client.web_start()?;
            }

            Ok(self.status())
        })
    }

    /// 启动一个短暂的第二个主界面进程，用来聚焦已有窗口。
    fn focus_web_console(&self) {
        let Some(exe) = &self.layout.web_console_exe else {
            return;
        };

        let mut command = std::process::Command::new(exe);
        command
            .arg("--data-dir")
            .arg(&self.layout.data_dir)
            .arg("--no-tray")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }

        let _ = command.spawn();
    }

    /// 发起 QQ 扫码绑定。
    pub fn qq_bind(&self) -> Result<Value, String> {
        self.run_op(|| self.require_client()?.qq_bind())
    }

    /// 读取 QQ 扫码绑定进度。
    pub fn qq_status(&self) -> Result<Value, String> {
        self.run_op(|| self.require_client()?.qq_bind_status())
    }

    /// 启动 Runtime 的实际逻辑，调用方需持有生命周期锁。
    fn start_runtime_locked(&self) -> Result<(), String> {
        let provider_settings = settings::load_provider(&self.layout.data_dir)?;
        let provider = provider_settings
            .provider
            .clone()
            .unwrap_or_else(|| "deepseek".to_string());
        let model = provider_settings
            .model
            .clone()
            .unwrap_or_else(|| settings::default_model(&provider).to_string());
        let base_url = provider_settings
            .base_url
            .clone()
            .unwrap_or_else(|| settings::default_base_url(&provider).to_string());

        // API Key 是可选的：缺失时 Runtime 仍启动，模型调用时才报配置错误。
        let api_key = if provider == "fake" {
            None
        } else {
            secrets::read(&provider)
                .ok()
                .flatten()
                .filter(|key| !key.trim().is_empty())
        };

        runtime::start(
            &self.layout,
            &StartOptions {
                provider: &provider,
                model: &model,
                base_url: &base_url,
                api_key: api_key.as_deref(),
            },
        )?;

        Ok(())
    }

    /// 获取可达的 Runtime 控制接口客户端。
    fn require_client(&self) -> Result<ControlClient, String> {
        let file = control::read_control_file(&self.layout.data_dir)?
            .ok_or_else(|| "Runtime 未运行，请先启动 Runtime。".to_string())?;
        let client = ControlClient::from_file(&file);
        client
            .status()
            .map_err(|_| "Runtime 未运行或控制接口不可达。".to_string())?;
        Ok(client)
    }

    /// 执行操作并统一记录/清除最近的错误。
    fn run_op<T>(&self, action: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
        match action() {
            Ok(value) => {
                self.set_error(None);
                Ok(value)
            }
            Err(error) => {
                self.set_error(Some(error.clone()));
                Err(error)
            }
        }
    }

    fn set_error(&self, message: Option<String>) {
        if let Ok(mut guard) = self.last_error.lock() {
            *guard = message;
        }
    }
}

/// 控制 API 的守卫；释放时停止监听并删除控制文件。
pub struct ServerGuard {
    path: PathBuf,
    #[cfg(test)]
    port: u16,
    #[cfg(test)]
    token: String,
    stopped: Arc<AtomicBool>,
}

impl ServerGuard {
    /// 监听端口，供测试使用。
    #[cfg(test)]
    pub fn port(&self) -> u16 {
        self.port
    }

    /// 访问令牌，供测试使用。
    #[cfg(test)]
    pub fn token(&self) -> &str {
        &self.token
    }
}

impl Drop for ServerGuard {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Relaxed);
        let _ = fs::remove_file(&self.path);
    }
}

/// 启动本机控制 API。
pub fn start(launcher: Arc<Launcher>) -> Result<ServerGuard, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|error| format!("创建启动器控制端口失败：{error}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|error| format!("设置启动器控制端口失败：{error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("读取启动器控制端口失败：{error}"))?
        .port();
    let token = generate_token();
    let path = control_path(launcher.layout().data_dir.as_path());

    control::write_file(
        &path,
        &ControlFile {
            schema_version: 1,
            pid: std::process::id(),
            port,
            token: token.clone(),
            started_at: unix_millis().to_string(),
        },
    )?;

    let stopped = Arc::new(AtomicBool::new(false));
    let thread_stopped = Arc::clone(&stopped);
    let expected_token = token.clone();

    thread::spawn(move || {
        while !thread_stopped.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _)) => {
                    let launcher = Arc::clone(&launcher);
                    let token = expected_token.clone();
                    thread::spawn(move || {
                        let _ = handle_connection(stream, launcher, &token);
                    });
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(50));
                }
                Err(_) => break,
            }
        }
    });

    Ok(ServerGuard {
        path,
        #[cfg(test)]
        port,
        #[cfg(test)]
        token,
        stopped,
    })
}

/// 一次 HTTP 请求。
struct Request {
    method: String,
    path: String,
    authorization: Option<String>,
    body: Vec<u8>,
}

/// API 错误。
struct ApiError {
    status: u16,
    message: String,
}

impl ApiError {
    fn unauthorized() -> Self {
        Self {
            status: 401,
            message: "未授权：缺少或错误的访问令牌".to_string(),
        }
    }

    fn not_found() -> Self {
        Self {
            status: 404,
            message: "未知的启动器接口".to_string(),
        }
    }

    fn method_not_allowed() -> Self {
        Self {
            status: 405,
            message: "请求方法不被允许".to_string(),
        }
    }

    fn bad_request(message: impl Into<String>) -> Self {
        Self {
            status: 400,
            message: message.into(),
        }
    }

    fn internal(message: impl Into<String>) -> Self {
        Self {
            status: 500,
            message: message.into(),
        }
    }
}

/// 处理单条连接。
fn handle_connection(
    mut stream: TcpStream,
    launcher: Arc<Launcher>,
    token: &str,
) -> Result<(), String> {
    let _ = stream.set_read_timeout(Some(SOCKET_TIMEOUT));
    let _ = stream.set_write_timeout(Some(SOCKET_TIMEOUT));

    let request = match read_request(&mut stream) {
        Ok(request) => request,
        Err(error) => {
            let body = error_body(&ApiError::bad_request(error).message);
            let _ = write_response(&mut stream, 400, &body);
            return Ok(());
        }
    };

    let expected = format!("Bearer {token}");
    if !request
        .authorization
        .as_deref()
        .map(|actual| constant_time_eq(actual.as_bytes(), expected.as_bytes()))
        .unwrap_or(false)
    {
        let error = ApiError::unauthorized();
        let _ = write_response(&mut stream, error.status, &error_body(&error.message));
        return Ok(());
    }

    let (data, quit) = match dispatch(&request, &launcher) {
        Ok(result) => result,
        Err(error) => {
            let _ = write_response(&mut stream, error.status, &error_body(&error.message));
            return Ok(());
        }
    };

    let body = serde_json::to_string(&json!({ "ok": true, "data": data }))
        .map_err(|error| format!("序列化响应失败：{error}"))?;
    let _ = write_response(&mut stream, 200, &body);

    if quit {
        // 先把响应写回客户端，再让主线程退出。
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(100));
            launcher.request_quit();
        });
    }

    Ok(())
}

/// 路由请求；返回响应数据以及是否需要退出。
fn dispatch(request: &Request, launcher: &Launcher) -> Result<(Value, bool), ApiError> {
    let path = request.path.split('?').next().unwrap_or("");
    let method = request.method.as_str();

    match (method, path) {
        ("GET", "/status") => {
            let status = launcher.status();
            let value = serde_json::to_value(status)
                .map_err(|error| ApiError::internal(format!("序列化状态失败：{error}")))?;
            Ok((value, false))
        }
        ("POST", "/settings") => {
            let input: SaveSettingsInput =
                serde_json::from_slice(&request.body).map_err(|error| {
                    ApiError::bad_request(format!("设置请求不是有效 JSON：{error}"))
                })?;
            let status = launcher
                .save_settings(&input)
                .map_err(|error| ApiError::bad_request(error))?;
            let value = serde_json::to_value(status)
                .map_err(|error| ApiError::internal(format!("序列化状态失败：{error}")))?;
            Ok((value, false))
        }
        ("POST", "/pet") => {
            let input: PetToggleInput = serde_json::from_slice(&request.body).map_err(|error| {
                ApiError::bad_request(format!("桌宠设置不是有效 JSON：{error}"))
            })?;
            status_data(launcher.set_pet_enabled(input.enabled))
        }
        ("POST", "/autostart") => {
            let input: PetToggleInput = serde_json::from_slice(&request.body).map_err(|error| {
                ApiError::bad_request(format!("启动器自启设置不是有效 JSON：{error}"))
            })?;
            status_data(launcher.set_autostart(input.enabled))
        }
        ("POST", "/pet/autostart") => {
            let input: PetToggleInput = serde_json::from_slice(&request.body).map_err(|error| {
                ApiError::bad_request(format!("桌宠设置不是有效 JSON：{error}"))
            })?;
            status_data(launcher.set_pet_autostart(input.enabled))
        }
        ("GET", "/collector/status") => value_data(launcher.collector_status()),
        ("POST", "/collector/start") => value_data(launcher.collector_start()),
        ("POST", "/collector/stop") => value_data(launcher.collector_stop()),
        ("POST", "/collector/pause") => value_data(launcher.collector_pause()),
        ("POST", "/collector/resume") => value_data(launcher.collector_resume()),
        ("GET", "/agents/status") => value_data(launcher.agents_status()),
        ("POST", "/agents/test") => {
            let input: AgentIdInput = parse_json_input(&request.body, "agent 测试请求")?;
            value_data(launcher.agents_test(&input.id))
        }
        ("POST", "/agents/install") => {
            let input: AgentInstallInput = parse_json_input(&request.body, "agent 安装请求")?;
            value_data(launcher.agents_install(&input.id, &input.scope))
        }
        ("POST", "/agents/path") => {
            let input: AgentPathInput = parse_json_input(&request.body, "agent 路径请求")?;
            value_data(launcher.agents_set_path(&input.id, &input.path))
        }
        ("POST", "/runtime/start") => status_data(launcher.start_runtime()),
        ("POST", "/runtime/stop") => status_data(launcher.stop_runtime()),
        ("POST", "/runtime/restart") => status_data(launcher.restart_runtime()),
        ("POST", "/web/start") => status_data(launcher.web_start()),
        ("POST", "/qq/bind") => launcher
            .qq_bind()
            .map(|value| (value, false))
            .map_err(|error| ApiError::internal(error)),
        ("GET", "/qq/status") => launcher
            .qq_status()
            .map(|value| (value, false))
            .map_err(|error| ApiError::internal(error)),
        ("POST", "/quit") => Ok((Value::Null, true)),
        _ if is_known_path(path) => Err(ApiError::method_not_allowed()),
        _ => Err(ApiError::not_found()),
    }
}

/// 把操作结果转换为响应。
fn status_data(result: Result<StatusResponse, String>) -> Result<(Value, bool), ApiError> {
    let status = result.map_err(|error| ApiError::internal(error))?;
    let value = serde_json::to_value(status)
        .map_err(|error| ApiError::internal(format!("序列化状态失败：{error}")))?;
    Ok((value, false))
}

/// 把通用 JSON 操作结果转换为响应。
fn value_data(result: Result<Value, String>) -> Result<(Value, bool), ApiError> {
    result
        .map(|value| (value, false))
        .map_err(ApiError::internal)
}

/// 桌宠开关请求。
#[derive(Debug, Clone, serde::Deserialize)]
struct PetToggleInput {
    enabled: bool,
}

/// agent 测试请求。
#[derive(Debug, Clone, serde::Deserialize)]
struct AgentIdInput {
    id: String,
}

/// agent 安装请求。
#[derive(Debug, Clone, serde::Deserialize)]
struct AgentInstallInput {
    id: String,
    scope: String,
}

/// agent 路径请求。
#[derive(Debug, Clone, serde::Deserialize)]
struct AgentPathInput {
    id: String,
    path: String,
}

/// 把请求体解析成指定类型；失败时返回 400。
fn parse_json_input<T: serde::de::DeserializeOwned>(
    body: &[u8],
    label: &str,
) -> Result<T, ApiError> {
    serde_json::from_slice(body)
        .map_err(|error| ApiError::bad_request(format!("{label}不是有效 JSON：{error}")))
}

/// 已注册的路径，用于区分 404 与 405。
fn is_known_path(path: &str) -> bool {
    matches!(
        path,
        "/status"
            | "/settings"
            | "/pet"
            | "/pet/autostart"
            | "/autostart"
            | "/runtime/start"
            | "/runtime/stop"
            | "/runtime/restart"
            | "/web/start"
            | "/qq/bind"
            | "/qq/status"
            | "/collector/status"
            | "/collector/start"
            | "/collector/stop"
            | "/collector/pause"
            | "/collector/resume"
            | "/agents/status"
            | "/agents/test"
            | "/agents/install"
            | "/agents/path"
            | "/quit"
    )
}

/// 读取完整 HTTP 请求。
fn read_request(stream: &mut TcpStream) -> Result<Request, String> {
    let mut raw = Vec::new();
    let mut buffer = [0u8; 4096];
    let header_end;

    loop {
        let read = stream
            .read(&mut buffer)
            .map_err(|error| format!("读取请求失败：{error}"))?;
        if read == 0 {
            return Err("连接在请求完成前关闭".to_string());
        }
        raw.extend_from_slice(&buffer[..read]);

        if raw.len() > MAX_REQUEST_BYTES {
            return Err("请求过大".to_string());
        }

        if let Some(index) = raw.windows(4).position(|window| window == b"\r\n\r\n") {
            header_end = index;
            break;
        }
    }

    let header = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let mut lines = header.split("\r\n");
    let request_line = lines.next().ok_or_else(|| "请求缺少请求行".to_string())?;
    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .ok_or_else(|| "请求缺少方法".to_string())?
        .to_ascii_uppercase();
    let path = parts
        .next()
        .ok_or_else(|| "请求缺少路径".to_string())?
        .to_string();

    let mut content_length = 0usize;
    let mut saw_content_length = false;
    let mut authorization = None;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };

        if name.eq_ignore_ascii_case("content-length") {
            if saw_content_length {
                return Err("重复的 Content-Length 请求头".to_string());
            }
            saw_content_length = true;
            content_length = value
                .trim()
                .parse::<usize>()
                .map_err(|_| "Content-Length 无效".to_string())?;
        } else if name.eq_ignore_ascii_case("authorization") {
            authorization = Some(value.trim().to_string());
        }
    }

    if content_length > MAX_REQUEST_BYTES {
        return Err("请求体过大".to_string());
    }

    let mut body = raw[header_end + 4..].to_vec();
    while body.len() < content_length {
        let read = stream
            .read(&mut buffer)
            .map_err(|error| format!("读取请求体失败：{error}"))?;
        if read == 0 {
            return Err("请求体在完成前关闭".to_string());
        }
        body.extend_from_slice(&buffer[..read]);
    }
    body.truncate(content_length);

    Ok(Request {
        method,
        path,
        authorization,
        body,
    })
}

/// 写出 HTTP 响应。
fn write_response(stream: &mut TcpStream, status: u16, body: &str) -> Result<(), String> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        405 => "Method Not Allowed",
        _ => "Internal Server Error",
    };

    let response = format!(
        "HTTP/1.1 {status} {reason}\r\n\
         Content-Type: application/json; charset=utf-8\r\n\
         Content-Length: {length}\r\n\
         Connection: close\r\n\
         \r\n{body}",
        length = body.as_bytes().len(),
    );

    stream
        .write_all(response.as_bytes())
        .map_err(|error| format!("写入响应失败：{error}"))
}

/// 错误信封。
fn error_body(message: &str) -> String {
    serde_json::to_string(&json!({ "ok": false, "error": message }))
        .unwrap_or_else(|_| r#"{"ok":false,"error":"序列化错误失败"}"#.to_string())
}

/// 常数时间字节比较，避免 Bearer 令牌时间侧信道泄露。
fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

/// 生成 32 字节令牌（64 位十六进制）。
fn generate_token() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};

    let millis = unix_millis();
    let mut bytes = Vec::with_capacity(32);

    for round in 0u64..4 {
        let mut hasher = RandomState::new().build_hasher();
        hasher.write_u64(millis as u64);
        hasher.write_u32(std::process::id());
        hasher.write_u64(round);
        hasher.write_usize(&bytes as *const _ as usize);
        bytes.extend_from_slice(&hasher.finish().to_le_bytes());
    }

    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// 当前 Unix 毫秒。
fn unix_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

/// 用控制文件里的端口和令牌发起一次请求。
///
/// `--stop` 等命令行模式在进程外使用。
pub fn request_from_file(file: &ControlFile, method: &str, path: &str) -> Result<Value, String> {
    ControlClient::from_file(file).request(method, path)
}

/// 发送原始请求（测试辅助）。
#[cfg(test)]
fn send(port: u16, request: &str) -> Result<String, String> {
    let address = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2))
        .map_err(|error| error.to_string())?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    stream
        .write_all(request.as_bytes())
        .map_err(|error| error.to_string())?;

    let mut raw = Vec::new();
    stream
        .read_to_end(&mut raw)
        .map_err(|error| error.to_string())?;

    Ok(String::from_utf8_lossy(&raw).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::{Environment, Layout};
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_layout(label: &str) -> Layout {
        let id = COUNTER.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "kotana-launcher-server-{}-{}-{}",
            std::process::id(),
            id,
            label
        ));
        let _ = fs::remove_dir_all(&root);
        let data_dir = root.join("data");
        fs::create_dir_all(&data_dir).unwrap();

        Layout {
            root,
            environment: Environment::Production,
            data_dir,
            node_exe: None,
            runtime_entry: PathBuf::new(),
            pet_dir: None,
            web_console_exe: None,
        }
    }

    fn start_server(label: &str) -> (Arc<Launcher>, ServerGuard) {
        let layout = temp_layout(label);
        let launcher = Arc::new(Launcher::new(layout, None));
        let guard = start(Arc::clone(&launcher)).unwrap();
        (launcher, guard)
    }

    /// 拆出 HTTP 响应体。
    fn body_of(raw: &str) -> String {
        raw.split_once("\r\n\r\n")
            .map(|(_, body)| body.to_string())
            .unwrap_or_default()
    }

    #[test]
    fn status_requires_bearer_token() {
        let (_launcher, guard) = start_server("auth");
        let raw = send(
            guard.port(),
            "GET /status HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n",
        )
        .unwrap();

        assert!(raw.starts_with("HTTP/1.1 401"));
        let body: Value = serde_json::from_str(&body_of(&raw)).unwrap();
        assert_eq!(body["ok"], false);
    }

    #[test]
    fn status_reports_unconfigured() {
        let (launcher, guard) = start_server("status");
        let raw = send(
            guard.port(),
            &format!(
                "GET /status HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {}\r\nConnection: close\r\n\r\n",
                guard.token()
            ),
        )
        .unwrap();

        assert!(raw.starts_with("HTTP/1.1 200"));
        let body: Value = serde_json::from_str(&body_of(&raw)).unwrap();
        assert_eq!(body["ok"], true);
        assert_eq!(body["data"]["configured"], false);
        assert_eq!(body["data"]["runtime"]["running"], false);
        assert_eq!(body["data"]["settings"]["provider"], "deepseek");

        // 控制文件已写入。
        let file = read_control_file(&launcher.layout().data_dir)
            .unwrap()
            .unwrap();
        assert_eq!(file.port, guard.port());
    }

    #[test]
    fn settings_with_fake_provider_is_configured() {
        let (_launcher, guard) = start_server("settings");
        let payload = r#"{"provider":"fake","model":"","baseUrl":"","apiKey":""}"#;
        let request = format!(
            "POST /settings HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            guard.token(),
            payload.len(),
            payload
        );
        let raw = send(guard.port(), &request).unwrap();

        assert!(raw.starts_with("HTTP/1.1 200"));
        let body: Value = serde_json::from_str(&body_of(&raw)).unwrap();
        assert_eq!(body["data"]["configured"], true);
        assert_eq!(body["data"]["settings"]["provider"], "fake");
        assert_eq!(body["data"]["settings"]["hasApiKey"], false);
    }

    #[test]
    fn unknown_path_returns_404_and_wrong_method_405() {
        let (_launcher, guard) = start_server("routes");
        let auth = format!("Authorization: Bearer {}", guard.token());

        let raw = send(
            guard.port(),
            &format!(
                "GET /nope HTTP/1.1\r\nHost: 127.0.0.1\r\n{auth}\r\nConnection: close\r\n\r\n"
            ),
        )
        .unwrap();
        assert!(raw.starts_with("HTTP/1.1 404"));

        let raw = send(
            guard.port(),
            &format!(
                "GET /settings HTTP/1.1\r\nHost: 127.0.0.1\r\n{auth}\r\nConnection: close\r\n\r\n"
            ),
        )
        .unwrap();
        assert!(raw.starts_with("HTTP/1.1 405"));
    }

    #[test]
    fn token_is_long_and_hex() {
        let token = generate_token();
        assert_eq!(token.len(), 64);
        assert!(token.chars().all(|value| value.is_ascii_hexdigit()));
    }
}
