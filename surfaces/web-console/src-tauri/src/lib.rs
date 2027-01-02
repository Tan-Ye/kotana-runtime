//! Kotana 主界面：展示壳。
//!
//! 这个进程只做三件事：显示窗口与托盘、把 WebView 的查询转给父进程 Kotana、
//! 在父进程退出或主动停止时结束自己。它不读数据文件，不启动 Node，
//! 也不调用 collector / butler / software-scanner。
//!
//! 边界：
//! - 数据由 Kotana 的 `WebConsoleService` 通过子进程 stdin/stdout 提供；
//! - `kotana_request` 只放行白名单方法；除对话发送 `chat.send`、会话切换
//!   `session.activate` 与审批答复 `approval.respond` 等显式写入外都是只读查询，
//!   其余请求在壳这一层直接拒绝；
//! - 工具自有状态只写 `<dataDir>/web-console/`。

use serde_json::{json, Value};
use std::collections::HashMap;
use std::env;
use std::fs::OpenOptions;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::utils::config::{AppDirectoriesOverride, AppDirectoryOverrides};
use tauri::{Emitter, Manager};

/// 托盘图标 id，用于日志与排障。
const TRAY_ID: &str = "kotana-console-tray";

/// 等待 Kotana 握手的上限。
const HANDSHAKE_TIMEOUT_MS: u64 = 10_000;

/// 桌面端允许的方法；不在表里的请求一律拒绝。
///
/// 与 Kotana 侧 `web-console-service.ts` 的白名单保持一致：
/// `chat.send` 复用 CLI / QQ 的消息处理，`session.activate` 切换全局活动会话，
/// `approval.respond` 批准或拒绝来自任意渠道的待审批请求；
/// `usage.pricing.update` 只写用量单价配置；其余都是只读查询。
const ALLOWED_METHODS: &[&str] = &[
    "metadata.get",
    "state.get",
    "session.list",
    "session.get",
    "session.activate",
    "memory.get",
    "memory.list",
    "memory.search",
    "memory.update",
    "memory.archive",
    "memory.delete",
    "memory.deleteConfirmed",
    "memory.conflicts.list",
    "memory.demote",
    "memory.summarizeArchive",
    "memory.resolveConflict",
    "memory.privacy.set",
    "memory.export",
    "persona.get",
    "persona.update",
    "persona.reset",
    "individual.get",
    "individual.audit.list",
    "individual.name.set",
    "individual.style.update",
    "individual.template.apply",
    "individual.personality.evolve",
    "individual.personality.rollback",
    "life.get",
    "life.activities.list",
    "life.goals.list",
    "life.home.list",
    "life.home.read",
    "life.settings.update",
    "life.tick",
    "life.books.list",
    "life.books.import",
    "life.books.update",
    "life.books.readNow",
    "life.explore.run",
    "life.sources.list",
    "life.sources.decide",
    "growth.get",
    "growth.interests.list",
    "growth.goals.list",
    "growth.works.list",
    "growth.skills.list",
    "growth.reflections.list",
    "growth.audit.list",
    "growth.sync",
    "growth.reflection.run",
    "growth.goal.create",
    "growth.work.advance",
    "relations.list",
    "relations.get",
    "relations.settings.get",
    "relations.audit.list",
    "relations.person.create",
    "relations.person.update",
    "relations.consent.set",
    "relations.stopChat.set",
    "relations.settings.update",
    "relations.outreach.preview",
    "relations.outreach.send",
    "relations.identity.bind",
    "environment.get",
    "environment.refresh",
    "environment.settings.get",
    "environment.settings.update",
    "environment.audit.list",
    "expression.status",
    "multimodal.get",
    "multimodal.observations.list",
    "multimodal.receipts.list",
    "multimodal.audit.list",
    "multimodal.settings.update",
    "multimodal.image.inspect",
    "multimodal.audio.inspect",
    "web.status",
    "web.config.get",
    "web.config.update",
    "web.inspect",
    "web.read",
    "web.links",
    "web.feed",
    "web.search",
    "body.root.add",
    "body.root.remove",
    "body.action.execute",
    "desktop.get",
    "desktop.windows.list",
    "desktop.observations.list",
    "desktop.audit.list",
    "desktop.settings.update",
    "desktop.binding.add",
    "desktop.binding.update",
    "desktop.binding.remove",
    "desktop.observe",
    "desktop.uia.inspect",
    "gui.get",
    "gui.settings.update",
    "gui.grant.add",
    "gui.grant.update",
    "gui.grant.remove",
    "gui.preflight",
    "gui.action.execute",
    "gui.receipts.list",
    "gui.audit.list",
    "qqwin.get",
    "qqwin.windows.list",
    "qqwin.settings.update",
    "qqwin.binding.set",
    "qqwin.binding.update",
    "qqwin.binding.clear",
    "qqwin.poll",
    "qqwin.send",
    "qqwin.exchanges.list",
    "qqwin.audit.list",
    "proactive.get",
    "proactive.update",
    "proactive.trigger",
    "pet.get",
    "pet.update",
    "pet.skins.refresh",
    "pet.action.play",
    "activity.digest",
    "activity.remember",
    "task.get",
    "task.list",
    "steward.history",
    "dispatch.list",
    "dispatch.get",
    "watch.get",
    "watch.update",
    "watch.records",
    "dispatch.cancel",
    "dispatch.retry",
    "control.get",
    "control.pause",
    "control.resume",
    "insight.daily",
    "insight.range",
    "logs.query",
    "collector.status",
    "software.list",
    "software.scan",
    "capabilities.get",
    "approval.list",
    "approval.respond",
    "onboarding.get",
    "onboarding.start",
    "onboarding.mark",
    "onboarding.dismiss",
    "onboarding.reset",
    "usage.summary",
    "usage.export",
    "usage.pricing.get",
    "usage.pricing.update",
    "budget.status",
    "budget.config.get",
    "budget.config.update",
    "cognition.routing.get",
    "cognition.routing.update",
    "backup.create",
    "backup.inspect",
    "backup.restore",
    "data.clear.preview",
    "data.clear",
    "storage.health.get",
    "storage.logs.clear",
    "audit.query",
    "audit.export",
    "doctor.selfcheck.get",
    "doctor.selfcheck.run",
    "doctor.diagnostics.preview",
    "doctor.diagnostics.export",
    "chat.send",
];

/// 允许从 Kotana 主动推送给 WebView 的事件主题白名单。
const ALLOWED_EVENT_TOPICS: &[&str] = &[
    "approvals.changed",
    "execution-control.changed",
    "sessions.changed",
    "dispatches.changed",
    "watch.changed",
    "storage.warning",
    "chat.stream",
];

/// 判断推送事件主题是否在白名单内。
fn is_allowed_event_topic(topic: &str) -> bool {
    ALLOWED_EVENT_TOPICS.contains(&topic)
}

/// 校验并规范化来自 Kotana stdin 的主动推送事件帧。
fn parse_push_event(value: &Value) -> Option<Value> {
    if value.get("kind").and_then(Value::as_str) != Some("event") {
        return None;
    }
    if value.get("schemaVersion").and_then(Value::as_u64) != Some(1) {
        return None;
    }
    let topic = value.get("topic").and_then(Value::as_str)?;
    if !is_allowed_event_topic(topic) {
        return None;
    }
    let at = value.get("at").and_then(Value::as_str)?;
    let seq = value.get("seq").and_then(Value::as_u64).unwrap_or(0);
    let payload = value.get("payload").cloned().unwrap_or(Value::Null);
    Some(json!({
        "kind": "event",
        "schemaVersion": 1,
        "topic": topic,
        "seq": seq,
        "at": at,
        "payload": payload,
    }))
}

/// 判断一个方法是否属于桌面端白名单。
fn is_allowed_method(method: &str) -> bool {
    ALLOWED_METHODS.contains(&method)
}

/// 启动器控制面允许主界面调用的方法与路径。
///
/// 与启动器 `launcher_server.rs` 的端点保持一致；主界面只是转发，
/// 不直接读写 `config.json` 或 Windows 凭据。
const LAUNCHER_ENDPOINTS: &[(&str, &str)] = &[
    ("GET", "/status"),
    ("POST", "/settings"),
    ("POST", "/runtime/start"),
    ("POST", "/runtime/stop"),
    ("POST", "/runtime/restart"),
    ("POST", "/web/start"),
    ("POST", "/pet"),
    ("GET", "/collector/status"),
    ("POST", "/collector/start"),
    ("POST", "/collector/stop"),
    ("POST", "/collector/pause"),
    ("POST", "/collector/resume"),
    ("GET", "/agents/status"),
    ("POST", "/agents/test"),
    ("POST", "/agents/install"),
    ("POST", "/agents/path"),
    ("POST", "/quit"),
];

/// 判断启动器请求是否在白名单内。
fn is_allowed_launcher_request(method: &str, path: &str) -> bool {
    LAUNCHER_ENDPOINTS
        .iter()
        .any(|(allowed_method, allowed_path)| *allowed_method == method && *allowed_path == path)
}

/// 启动器控制接口的默认超时。
const LAUNCHER_TIMEOUT: Duration = Duration::from_secs(3);

/// 桌宠启动可能触发源码打包，启动器侧最长等 180 秒；这里留出余量。
const LAUNCHER_PET_TIMEOUT: Duration = Duration::from_secs(200);

/// 采集器控制要拉起进程或执行一次 exe，等待时间明显长于普通状态查询。
const LAUNCHER_COLLECTOR_TIMEOUT: Duration = Duration::from_secs(45);

/// Agents 扫描要执行版本探测，比普通状态查询慢。
const LAUNCHER_AGENTS_SCAN_TIMEOUT: Duration = Duration::from_secs(70);

/// Agents 真实测试会创建会话或请求模型。
const LAUNCHER_AGENTS_TEST_TIMEOUT: Duration = Duration::from_secs(210);

/// Agents 安装要下载 npm 包，之后还会自动测试。
const LAUNCHER_AGENTS_INSTALL_TIMEOUT: Duration = Duration::from_secs(320);

/// 按接口选择等待时间；连接超时仍使用默认值。
fn launcher_timeout(path: &str) -> Duration {
    if path == "/pet" {
        LAUNCHER_PET_TIMEOUT
    } else if path.starts_with("/collector/") {
        LAUNCHER_COLLECTOR_TIMEOUT
    } else if path == "/agents/test" {
        LAUNCHER_AGENTS_TEST_TIMEOUT
    } else if path == "/agents/install" {
        LAUNCHER_AGENTS_INSTALL_TIMEOUT
    } else if path.starts_with("/agents/") {
        LAUNCHER_AGENTS_SCAN_TIMEOUT
    } else {
        LAUNCHER_TIMEOUT
    }
}

/// 启动模式。
#[derive(Debug, PartialEq, Eq)]
enum LaunchMode {
    /// 创建窗口。
    Run,
    /// 输出运行状态后退出。
    Status,
    /// 请求已有实例退出。
    Quit,
}

/// 解析后的启动参数。
#[derive(Debug)]
struct LaunchOptions {
    /// Kotana 显式传入的数据目录；主界面只在其下的 `web-console/` 写自有状态。
    data_dir: PathBuf,
    /// 本次启动要执行的动作。
    mode: LaunchMode,
    /// 由启动器管理时不创建托盘，关闭主窗口只隐藏。
    no_tray: bool,
}

/// 解析命令行参数。
///
/// `--data-dir` 必须是绝对路径；缺失或非法时直接报错，不猜默认目录。
fn parse_launch_args(args: impl IntoIterator<Item = String>) -> Result<LaunchOptions, String> {
    let mut data_dir: Option<PathBuf> = None;
    let mut mode = LaunchMode::Run;
    let mut no_tray = false;
    let mut iter = args.into_iter();

    while let Some(argument) = iter.next() {
        match argument.as_str() {
            "--no-tray" => no_tray = true,
            "--data-dir" => {
                let value = iter
                    .next()
                    .ok_or_else(|| "参数 --data-dir 需要一个值".to_string())?;
                if value.trim().is_empty() {
                    return Err("参数 --data-dir 不能为空".to_string());
                }
                let path = PathBuf::from(&value);
                if !path.is_absolute() {
                    return Err(format!("参数 --data-dir 必须是绝对路径：{value}"));
                }
                data_dir = Some(path);
            }
            "--status" => {
                if mode == LaunchMode::Quit {
                    return Err("--status 与 --quit 不能同时使用".to_string());
                }
                mode = LaunchMode::Status;
            }
            "--quit" => {
                if mode == LaunchMode::Status {
                    return Err("--status 与 --quit 不能同时使用".to_string());
                }
                mode = LaunchMode::Quit;
            }
            other => return Err(format!("未知参数：{other}")),
        }
    }

    let data_dir = data_dir.ok_or_else(|| "缺少 --data-dir <绝对路径>".to_string())?;
    Ok(LaunchOptions {
        data_dir,
        mode,
        no_tray,
    })
}

/// 与 Kotana 之间的桥接状态。
struct Bridge {
    /// 等待 Kotana 响应的请求表。
    pending: Mutex<HashMap<String, Sender<Result<Value, String>>>>,
    /// 发往 Kotana 的 stdout。
    output: Mutex<std::io::Stdout>,
    /// 请求编号。
    next_id: AtomicU64,
    /// 是否已经收到 Kotana 的握手。
    connected: Mutex<bool>,
}

impl Bridge {
    /// 创建桥接状态。
    fn new() -> Self {
        Self {
            pending: Mutex::new(HashMap::new()),
            output: Mutex::new(std::io::stdout()),
            next_id: AtomicU64::new(0),
            connected: Mutex::new(false),
        }
    }
}

/// Tauri 管理的桥接状态。
type BridgeState = Arc<Bridge>;

/// 单实例守卫。
///
/// 第一个进程独占创建锁文件，并在本机回环地址上等待聚焦/退出请求；
/// 后面的进程读到锁文件后把请求发给第一个进程，然后退出。
/// 这样两个进程不会同时创建 webview 去抢同一个 WebView2 user data folder。
struct InstanceGuard {
    /// 锁文件路径。
    lock_path: PathBuf,
    /// 接收后续实例请求的监听器。
    listener: TcpListener,
}

impl InstanceGuard {
    /// 尝试成为第一个实例。
    ///
    /// - `Ok(Some(_))`：拿到锁，可以继续启动；
    /// - `Ok(None)`：已有实例在运行，并且已经通知它聚焦窗口，当前进程应退出。
    fn acquire(instance_dir: &Path) -> std::io::Result<Option<InstanceGuard>> {
        std::fs::create_dir_all(instance_dir)?;
        let lock_path = instance_dir.join("instance.json");

        for attempt in 0..2 {
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&lock_path)
            {
                Ok(mut file) => {
                    // 监听端口或写锁文件失败时要把锁文件清掉，避免留下新的僵尸锁。
                    let bound = TcpListener::bind(("127.0.0.1", 0)).and_then(|listener| {
                        let port = listener.local_addr()?.port();
                        writeln!(
                            file,
                            "{}",
                            json!({ "pid": std::process::id(), "port": port })
                        )?;
                        Ok(listener)
                    });
                    match bound {
                        Ok(listener) => {
                            return Ok(Some(InstanceGuard {
                                lock_path,
                                listener,
                            }))
                        }
                        Err(error) => {
                            let _ = std::fs::remove_file(&lock_path);
                            return Err(error);
                        }
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    if notify_existing_instance(&lock_path, "focus") {
                        return Ok(None);
                    }
                    // 锁文件来自异常退出的进程（端口连不上），清掉后重试一次。
                    if attempt == 1 {
                        return Ok(None);
                    }
                    let _ = std::fs::remove_file(&lock_path);
                }
                Err(error) => return Err(error),
            }
        }

        Ok(None)
    }
}

impl Drop for InstanceGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.lock_path);
    }
}

/// 读取锁文件里的 pid 与端口。
fn read_lock(lock_path: &Path) -> Option<(u64, u16)> {
    let text = std::fs::read_to_string(lock_path).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    let pid = value.get("pid").and_then(Value::as_u64)?;
    let port = u16::try_from(value.get("port").and_then(Value::as_u64)?).ok()?;
    Some((pid, port))
}

/// 已有实例是否真的在运行：锁文件存在且端口可连接。
fn instance_running(lock_path: &Path) -> Option<(u64, u16)> {
    let (pid, port) = read_lock(lock_path)?;
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&address, Duration::from_millis(300)).ok()?;
    Some((pid, port))
}

/// 通知已有实例；成功返回 true。
fn notify_existing_instance(lock_path: &Path, message: &str) -> bool {
    let Some((_, port)) = read_lock(lock_path) else {
        return false;
    };

    let address = SocketAddr::from(([127, 0, 0, 1], port));
    match TcpStream::connect_timeout(&address, Duration::from_millis(300)) {
        Ok(mut stream) => stream.write_all(format!("{message}\n").as_bytes()).is_ok(),
        Err(_) => false,
    }
}

/// 在新线程里处理后续实例发来的聚焦/退出请求。
fn serve_instance_requests(listener: TcpListener, app: tauri::AppHandle) {
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
            let mut reader = BufReader::new(stream.take(1024));
            let mut line = String::new();
            if reader.read_line(&mut line).is_err() {
                continue;
            }
            match line.trim() {
                "focus" => focus_main_window(&app),
                "quit" => {
                    app.exit(0);
                    return;
                }
                _ => {}
            }
        }
    });
}

/// 把主窗口从最小化恢复并带到前台。
fn focus_main_window(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

/// 接管主窗口的关闭行为。
///
/// 应用有托盘常驻，关窗口只是收起来：主窗口隐藏、进程继续跑。
/// 真正退出只能走托盘菜单里的「退出主界面」或 Kotana 停止。
///
/// 托盘没建好时不拦截关闭：窗口一藏起来就没有任何入口能把它叫回来，
/// 这种状态下宁可直接退出。
fn track_main_window_close(app: &tauri::AppHandle, tray_ready: bool) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };

    let window_handle = window.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            if tray_ready {
                api.prevent_close();
                let _ = window_handle.hide();
            }
        }
    });
}

/// 托盘图标的内置副本。
///
/// 正常走 exe 内嵌图标资源（`default_window_icon()`），但那一步取不到值时
/// 托盘会以「无图标」方式创建，表现就是任务栏上什么都看不见。这里嵌入
/// 一份 PNG 兜底，保证图标至少有来源。
const FALLBACK_TRAY_ICON: &[u8] = include_bytes!("../icons/32x32.png");

/// 把一条带时间戳的日志追加到文件。
fn append_log(path: &Path, message: &str) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) else {
        return;
    };
    let seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_secs())
        .unwrap_or_default();
    let _ = writeln!(file, "[{seconds}] {message}");
}

/// 创建托盘图标：常驻运行的入口。
///
/// 关掉主窗口以后用户需要一个地方把界面叫回来，托盘就是那个地方；
/// 没有它，后台进程只能靠任务管理器结束。
fn create_tray(app: &tauri::AppHandle, data_dir: &Path) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "打开主界面", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出主界面", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&show, &separator, &quit])?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Kotana 主界面")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => focus_main_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                focus_main_window(tray.app_handle());
            }
        });

    let default_icon = app.default_window_icon().cloned();
    let icon_source = if default_icon.is_some() {
        "exe"
    } else {
        "bundled"
    };
    let icon = default_icon.or_else(|| tauri::image::Image::from_bytes(FALLBACK_TRAY_ICON).ok());
    if let Some(icon) = icon {
        builder = builder.icon(icon);
    } else {
        append_log(
            &data_dir.join("web-console").join("tray.log"),
            "托盘图标缺失：exe 内嵌图标与内置 PNG 都不可用，托盘将不可见",
        );
    }

    let tray = builder.build(app)?;
    // TrayIcon 是引用计数句柄，交给应用状态长期持有，
    // 避免句柄被回收后图标从任务栏消失。
    let visible = tray.set_visible(true).is_ok();
    app.manage(tray);
    append_log(
        &data_dir.join("web-console").join("tray.log"),
        &format!(
            "托盘已创建：id={TRAY_ID} 图标来源={icon_source} 强制可见={visible} pid={}",
            std::process::id()
        ),
    );
    Ok(())
}

/// 启动主界面。
pub fn run() {
    let options = match parse_launch_args(env::args().skip(1)) {
        Ok(options) => options,
        Err(error) => {
            eprintln!("Kotana 主界面启动失败：{error}");
            process::exit(2);
        }
    };

    let instance_dir = options.data_dir.join("web-console");
    let lock_path = instance_dir.join("instance.json");

    match options.mode {
        LaunchMode::Status => {
            print_status(&options.data_dir, &lock_path);
            return;
        }
        LaunchMode::Quit => {
            quit_instance(&lock_path);
            return;
        }
        LaunchMode::Run => {}
    }

    if let Err(error) = std::fs::create_dir_all(&instance_dir) {
        eprintln!(
            "无法创建主界面数据目录（{}）：{error}",
            instance_dir.display()
        );
        process::exit(1);
    }

    let mut guard = match InstanceGuard::acquire(&instance_dir) {
        Ok(Some(guard)) => Some(guard),
        Ok(None) => return,
        Err(error) => {
            append_log(
                &instance_dir.join("startup.log"),
                &format!("单实例检查失败，按普通启动继续：{error}"),
            );
            None
        }
    };

    let data_dir = options.data_dir.clone();
    let no_tray = options.no_tray;
    let mut context = tauri::generate_context!();
    // WebView2 默认把 webview 缓存写到 %LOCALAPPDATA%\<identifier>；
    // 按「运行数据统一放在数据目录」的约定，把它下沉到 <dataDir>/web-console/webview。
    context.config_mut().app.app_directories_override =
        Some(AppDirectoriesOverride::Directories(AppDirectoryOverrides {
            local_data: Some(data_dir.join("web-console").join("webview")),
            ..Default::default()
        }));

    tauri::Builder::default()
        .setup(move |app| {
            if let Some(guard) = guard.take() {
                let listener = guard.listener.try_clone()?;
                app.manage(guard);
                serve_instance_requests(listener, app.handle().clone());
            }
            let bridge: BridgeState = Arc::new(Bridge::new());
            start_stdin_reader(app.handle().clone(), Arc::clone(&bridge));
            app.manage(bridge);
            // 设置中心通过这个状态定位启动器控制文件。
            app.manage(data_dir.clone());
            let tray_ready = if no_tray {
                false
            } else {
                match create_tray(app.handle(), &data_dir) {
                    Ok(()) => true,
                    Err(error) => {
                        eprintln!("创建托盘图标失败：{error}");
                        append_log(
                            &data_dir.join("web-console").join("tray.log"),
                            &format!("创建托盘失败：{error}"),
                        );
                        false
                    }
                }
            };
            // 启动器管理的主界面即使没有托盘，关闭窗口也只隐藏。
            track_main_window_close(app.handle(), tray_ready || no_tray);
            // 主窗口在 tauri.conf.json 里默认隐藏（避免首帧白屏），拉起后必须主动显示；
            // 否则 Runtime/启动器启动的主界面只在进程里存在，用户看不到窗口。
            focus_main_window(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            kotana_request,
            launcher_request,
            kotana_app_exit,
        ])
        .run(context)
        .expect("启动 Kotana 主界面失败");
}

/// 输出运行状态；不创建窗口，也不影响已有实例。
fn print_status(data_dir: &Path, lock_path: &Path) {
    let exe = env::current_exe()
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_default();
    let data_dir = data_dir.to_string_lossy().into_owned();
    let value = match instance_running(lock_path) {
        Some((pid, _port)) => json!({
            "schemaVersion": 1,
            "running": true,
            "dataDir": data_dir,
            "pid": pid,
            "exe": exe,
        }),
        None => json!({
            "schemaVersion": 1,
            "running": false,
            "dataDir": data_dir,
            "exe": exe,
        }),
    };
    println!("{value}");
}

/// 请求已有实例退出；未运行时清理僵尸锁。
fn quit_instance(lock_path: &Path) {
    if instance_running(lock_path).is_some() {
        let _ = notify_existing_instance(lock_path, "quit");
    } else {
        let _ = std::fs::remove_file(lock_path);
    }
}

/// 退出整个主界面；悬浮窗的右键菜单与页面按钮用它做真正的退出。
#[tauri::command]
fn kotana_app_exit(app: tauri::AppHandle) {
    app.exit(0);
}

/// 转发一条请求；不在白名单的方法在壳这一层直接拒绝。
#[tauri::command(rename_all = "camelCase")]
async fn kotana_request(
    state: tauri::State<'_, BridgeState>,
    method: String,
    payload: Value,
) -> Result<Value, String> {
    if !is_allowed_method(&method) {
        return Err(format!("主界面不支持请求：{method}"));
    }
    let bridge = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || request(&bridge, &method, payload))
        .await
        .map_err(|error| format!("主界面请求调度失败：{error}"))?
}

/// 转发一条启动器控制请求；仅设置中心使用，路径由白名单限定。
#[tauri::command(rename_all = "camelCase")]
async fn launcher_request(
    data_dir: tauri::State<'_, PathBuf>,
    method: String,
    path: String,
    payload: Option<Value>,
) -> Result<Value, String> {
    if !is_allowed_launcher_request(&method, &path) {
        return Err(format!("启动器接口不在白名单：{method} {path}"));
    }

    let data_dir = data_dir.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        launcher_request_inner(&data_dir, &method, &path, payload)
    })
    .await
    .map_err(|error| format!("启动器请求调度失败：{error}"))?
}

/// 启动器控制文件（与启动器 `control.rs` 的 `ControlFile` 一致）。
#[derive(serde::Deserialize)]
struct LauncherControlFile {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    port: u16,
    token: String,
}

/// 读取 `<dataDir>/launcher/control.json`。
fn read_launcher_control(data_dir: &Path) -> Result<LauncherControlFile, String> {
    let path = data_dir.join("launcher").join("control.json");
    let content = match std::fs::read_to_string(&path) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err("Kotana 启动器未运行，请先启动 kotana-launcher.exe。".to_string());
        }
        Err(error) => {
            return Err(format!(
                "读取启动器控制文件失败（{}）：{error}",
                path.display()
            ));
        }
    };

    let file: LauncherControlFile = serde_json::from_str(&content)
        .map_err(|error| format!("启动器控制文件不是有效 JSON（{}）：{error}", path.display()))?;

    if file.schema_version != 1 || file.port == 0 || file.token.trim().is_empty() {
        return Err(format!("启动器控制文件内容不完整（{}）", path.display()));
    }

    Ok(file)
}

/// 发送启动器请求并解包 `{ok,data|error}` 信封。
fn launcher_request_inner(
    data_dir: &Path,
    method: &str,
    path: &str,
    payload: Option<Value>,
) -> Result<Value, String> {
    let file = read_launcher_control(data_dir)?;
    let body = match payload {
        Some(value) => {
            serde_json::to_vec(&value).map_err(|error| format!("编码启动器请求失败：{error}"))?
        }
        None => Vec::new(),
    };

    let (status, raw) = launcher_exchange(&file, method, path, &body)?;
    let envelope: Value = serde_json::from_slice(&raw)
        .map_err(|error| format!("启动器返回的不是有效 JSON：{error}"))?;

    if (200..300).contains(&status) && envelope.get("ok").and_then(Value::as_bool) == Some(true) {
        return Ok(envelope.get("data").cloned().unwrap_or(Value::Null));
    }

    let message = envelope
        .get("error")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("启动器返回未知错误");

    Err(message.to_string())
}

/// 完成一次本机 HTTP 往返。
fn launcher_exchange(
    file: &LauncherControlFile,
    method: &str,
    path: &str,
    body: &[u8],
) -> Result<(u16, Vec<u8>), String> {
    let address = SocketAddr::from(([127, 0, 0, 1], file.port));
    let mut stream = TcpStream::connect_timeout(&address, LAUNCHER_TIMEOUT).map_err(|error| {
        format!(
            "无法连接 Kotana 启动器（端口 {}）：{error}。请确认启动器正在运行。",
            file.port
        )
    })?;
    let timeout = launcher_timeout(path);
    stream
        .set_read_timeout(Some(timeout))
        .map_err(|error| format!("设置启动器读取超时失败：{error}"))?;
    stream
        .set_write_timeout(Some(timeout))
        .map_err(|error| format!("设置启动器写入超时失败：{error}"))?;

    let request = format!(
        "{method} {path} HTTP/1.1\r\n\
         Host: 127.0.0.1:{port}\r\n\
         Authorization: Bearer {token}\r\n\
         Accept: application/json\r\n\
         Content-Type: application/json\r\n\
         Connection: close\r\n\
         Content-Length: {length}\r\n\
         \r\n",
        port = file.port,
        token = file.token,
        length = body.len(),
    );

    stream
        .write_all(request.as_bytes())
        .and_then(|_| stream.write_all(body))
        .map_err(|error| format!("写入启动器请求失败：{error}"))?;

    const MAX_LAUNCHER_RESPONSE_BYTES: u64 = 8 * 1024 * 1024;
    let mut raw = Vec::new();
    stream
        .take(MAX_LAUNCHER_RESPONSE_BYTES + 1)
        .read_to_end(&mut raw)
        .map_err(|error| format!("读取启动器响应失败：{error}"))?;
    if raw.len() as u64 > MAX_LAUNCHER_RESPONSE_BYTES {
        return Err("启动器响应超过 8 MiB 上限".to_string());
    }

    parse_http_response(&raw)
}

/// 解析 HTTP 响应，返回状态码与响应体。
fn parse_http_response(raw: &[u8]) -> Result<(u16, Vec<u8>), String> {
    let header_end = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or_else(|| "启动器响应缺少 HTTP 头结束标记".to_string())?;

    let header = String::from_utf8_lossy(&raw[..header_end]);
    let mut lines = header.split("\r\n");
    let status_line = lines
        .next()
        .ok_or_else(|| "启动器响应缺少状态行".to_string())?;
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|value| value.parse::<u16>().ok())
        .ok_or_else(|| format!("无法解析启动器状态行：{status_line}"))?;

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
        Some(length) if body.len() < length => Err("启动器响应不完整".to_string()),
        Some(length) => Ok((status, body[..length].to_vec())),
        None => Ok((status, body)),
    }
}

/// 默认 JSONL 请求等待超时。
const KOTANA_DEFAULT_TIMEOUT: Duration = Duration::from_secs(120);

/// 受控 GUI 操作最长需等待审批（MAX_GUI_APPROVAL_TIMEOUT_MS = 300s）+ 执行余量。
const KOTANA_GUI_EXECUTE_TIMEOUT: Duration = Duration::from_secs(330);

/// 按方法选择 JSONL 请求超时时间。
fn kotana_request_timeout(method: &str) -> Duration {
    if method == "gui.action.execute" {
        KOTANA_GUI_EXECUTE_TIMEOUT
    } else {
        KOTANA_DEFAULT_TIMEOUT
    }
}

/// 通过 JSONL 向父进程 Kotana 发送请求并同步等待响应。
fn request(bridge: &BridgeState, method: &str, payload: Value) -> Result<Value, String> {
    if !wait_connected(bridge, Duration::from_millis(HANDSHAKE_TIMEOUT_MS)) {
        return Err("未连接到 Kotana，请通过 CLI /web start 启动".to_string());
    }

    let request_id = format!("web-{}", bridge.next_id.fetch_add(1, Ordering::SeqCst) + 1);
    let line = serde_json::to_string(&json!({
        "kind": "request",
        "id": request_id,
        "method": method,
        "payload": payload,
    }))
    .map_err(|error| format!("编码请求失败：{error}"))?;

    let (sender, receiver) = mpsc::channel();
    bridge
        .pending
        .lock()
        .map_err(|_| "请求表锁已损坏".to_string())?
        .insert(request_id.clone(), sender);

    {
        let mut output = match bridge.output.lock() {
            Ok(guard) => guard,
            Err(_) => {
                if let Ok(mut pending) = bridge.pending.lock() {
                    pending.remove(&request_id);
                }
                return Err("输出锁已损坏".to_string());
            }
        };
        if let Err(error) = writeln!(output, "{line}").and_then(|_| output.flush()) {
            if let Ok(mut pending) = bridge.pending.lock() {
                pending.remove(&request_id);
            }
            return Err(format!("写入 Kotana 失败：{error}"));
        }
    }

    match receiver.recv_timeout(kotana_request_timeout(method)) {
        Ok(result) => result,
        Err(mpsc::RecvTimeoutError::Timeout) => {
            if let Ok(mut pending) = bridge.pending.lock() {
                pending.remove(&request_id);
            }
            Err("等待 Kotana 响应超时".to_string())
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            if let Ok(mut pending) = bridge.pending.lock() {
                pending.remove(&request_id);
            }
            Err("Kotana 未返回请求结果".to_string())
        }
    }
}

/// 等待 Kotana 握手；超时返回 false。
fn wait_connected(bridge: &BridgeState, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if bridge.connected.lock().map(|value| *value).unwrap_or(false) {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(Duration::from_millis(20));
    }
}

/// 读取 Kotana 写入 stdin 的 JSONL，处理握手、响应与主动推送事件。
fn start_stdin_reader(app: tauri::AppHandle, bridge: BridgeState) {
    thread::spawn(move || {
        let stdin = std::io::stdin();
        for line in stdin.lock().lines() {
            let Ok(line) = line else {
                break;
            };
            if line.trim().is_empty() {
                continue;
            }
            handle_console_line_with_emitter(&bridge, &line, |event_name, payload| {
                let _ = app.emit(event_name, payload);
            });
        }

        // 父进程关闭 stdin 表示 Kotana 已退出；主界面跟随退出。
        if let Ok(mut connected) = bridge.connected.lock() {
            *connected = false;
        }
        fail_pending(&bridge.pending, "Kotana 已退出");
        app.exit(0);
    });
}

/// 处理一行来自 Kotana 的消息，并通过回调转发受控的推送事件。
fn handle_console_line_with_emitter(
    bridge: &Bridge,
    line: &str,
    mut emit: impl FnMut(&str, Value),
) {
    let Ok(value) = serde_json::from_str::<Value>(line) else {
        return;
    };

    match value.get("kind").and_then(Value::as_str) {
        Some("hello") => {
            if let Ok(mut connected) = bridge.connected.lock() {
                *connected = true;
            }
            emit("kotana:connected", json!({ "connected": true }));
        }
        Some("response") => resolve_response(&bridge.pending, &value),
        Some("event") => {
            if let Some(event) = parse_push_event(&value) {
                emit("kotana:event", event);
            }
        }
        _ => {}
    }
}

/// 解析一行响应，唤醒对应的等待方。
fn resolve_response(
    pending: &Mutex<HashMap<String, Sender<Result<Value, String>>>>,
    value: &Value,
) {
    let Some(request_id) = value.get("id").and_then(Value::as_str) else {
        return;
    };
    let Ok(mut requests) = pending.lock() else {
        return;
    };
    let Some(sender) = requests.remove(request_id) else {
        return;
    };

    if value.get("ok").and_then(Value::as_bool).unwrap_or(false) {
        let _ = sender.send(Ok(value.get("result").cloned().unwrap_or(Value::Null)));
    } else {
        let message = value
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Kotana 请求失败")
            .to_string();
        let _ = sender.send(Err(message));
    }
}

/// 通知所有等待中的请求：Kotana 已经断开。
fn fail_pending(pending: &Mutex<HashMap<String, Sender<Result<Value, String>>>>, message: &str) {
    let Ok(mut requests) = pending.lock() else {
        return;
    };
    for (_, sender) in requests.drain() {
        let _ = sender.send(Err(message.to_string()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 每个用例使用独立的临时目录，避免并发测试互相干扰。
    fn temp_instance_dir(name: &str) -> PathBuf {
        let dir = env::temp_dir().join(format!("kotana-console-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn second_instance_is_rejected_and_lock_released_on_drop() {
        let dir = temp_instance_dir("second");

        let first = InstanceGuard::acquire(&dir)
            .expect("首次获取单实例锁失败")
            .expect("第一个实例应当拿到锁");
        assert!(
            InstanceGuard::acquire(&dir)
                .expect("第二个实例检查失败")
                .is_none(),
            "已有实例运行时不应再拿到锁"
        );

        drop(first);
        assert!(
            InstanceGuard::acquire(&dir)
                .expect("释放后重新获取失败")
                .is_some(),
            "锁释放后应当可以重新启动"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn stale_lock_file_is_taken_over() {
        let dir = temp_instance_dir("stale");
        std::fs::create_dir_all(&dir).expect("创建实例目录失败");
        // 写一个连不上的端口，模拟上次异常退出遗留的僵尸锁。
        std::fs::write(dir.join("instance.json"), "{\"pid\":1,\"port\":1}")
            .expect("写入僵尸锁失败");

        let guard = InstanceGuard::acquire(&dir)
            .expect("检查僵尸锁失败")
            .expect("应当接管僵尸锁");

        drop(guard);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn data_dir_is_required_and_must_be_absolute() {
        let missing = parse_launch_args(Vec::<String>::new()).unwrap_err();
        assert!(missing.contains("--data-dir"), "{missing}");

        let relative =
            parse_launch_args(vec!["--data-dir".to_string(), "data".to_string()]).unwrap_err();
        assert!(relative.contains("绝对路径"), "{relative}");

        let options =
            parse_launch_args(vec!["--data-dir".to_string(), "D:/kotana/data".to_string()])
                .expect("解析绝对路径失败");
        assert_eq!(options.mode, LaunchMode::Run);
        assert_eq!(options.data_dir, PathBuf::from("D:/kotana/data"));
    }

    #[test]
    fn status_and_quit_are_mutually_exclusive() {
        let result = parse_launch_args(vec![
            "--data-dir".to_string(),
            "D:/kotana/data".to_string(),
            "--status".to_string(),
            "--quit".to_string(),
        ]);
        assert!(result.is_err());
    }

    #[test]
    fn hello_marks_bridge_connected() {
        let bridge = Bridge::new();
        let mut emitted = Vec::new();
        handle_console_line_with_emitter(
            &bridge,
            r#"{"kind":"hello","schemaVersion":1}"#,
            |name, payload| emitted.push((name.to_string(), payload)),
        );
        assert!(*bridge.connected.lock().unwrap());
        assert_eq!(emitted.len(), 1);
        assert_eq!(emitted[0].0, "kotana:connected");
        assert_eq!(emitted[0].1["connected"], true);
    }

    #[test]
    fn event_line_forwards_whitelisted_topic() {
        let bridge = Bridge::new();
        let mut emitted = Vec::new();
        handle_console_line_with_emitter(
            &bridge,
            r#"{"kind":"event","schemaVersion":1,"topic":"approvals.changed","seq":7,"at":"2026-12-27T08:00:00.000Z","payload":{"items":[]}}"#,
            |name, payload| emitted.push((name.to_string(), payload)),
        );
        assert_eq!(emitted.len(), 1);
        assert_eq!(emitted[0].0, "kotana:event");
        assert_eq!(emitted[0].1["topic"], "approvals.changed");
        assert_eq!(emitted[0].1["seq"], 7);
        assert_eq!(emitted[0].1["payload"]["items"], json!([]));
    }

    #[test]
    fn event_line_drops_unknown_topic_or_invalid_schema() {
        let bridge = Bridge::new();
        let mut emitted = Vec::new();
        for bad in [
            r#"{"kind":"event","schemaVersion":1,"topic":"unknown.topic","seq":1,"at":"2026-12-27T08:00:00.000Z"}"#,
            r#"{"kind":"event","schemaVersion":2,"topic":"approvals.changed","seq":1,"at":"2026-12-27T08:00:00.000Z"}"#,
            r#"{"kind":"event","schemaVersion":1,"topic":"approvals.changed","seq":1}"#,
        ] {
            handle_console_line_with_emitter(&bridge, bad, |name, payload| {
                emitted.push((name.to_string(), payload))
            });
        }
        assert!(emitted.is_empty());
    }

    #[test]
    fn response_line_resolves_pending_request() {
        let pending: Mutex<HashMap<String, Sender<Result<Value, String>>>> =
            Mutex::new(HashMap::new());
        let (sender, receiver) = mpsc::channel();
        pending.lock().unwrap().insert("web-1".to_string(), sender);

        resolve_response(
            &pending,
            &json!({
                "kind": "response",
                "id": "web-1",
                "ok": true,
                "result": { "tasks": [] },
            }),
        );

        let result = receiver.recv().unwrap().unwrap();
        assert_eq!(result["tasks"], json!([]));
    }

    #[test]
    fn error_response_is_returned_as_error() {
        let pending: Mutex<HashMap<String, Sender<Result<Value, String>>>> =
            Mutex::new(HashMap::new());
        let (sender, receiver) = mpsc::channel();
        pending.lock().unwrap().insert("web-2".to_string(), sender);

        resolve_response(
            &pending,
            &json!({
                "kind": "response",
                "id": "web-2",
                "ok": false,
                "error": "任务不存在",
            }),
        );

        let error = receiver.recv().unwrap().unwrap_err();
        assert_eq!(error, "任务不存在");
    }

    #[test]
    fn request_whitelist_blocks_unlisted_methods() {
        for method in [
            "metadata.get",
            "state.get",
            "session.list",
            "memory.list",
            "memory.update",
            "memory.archive",
            "memory.delete",
            "memory.export",
            "persona.get",
            "persona.update",
            "proactive.get",
            "proactive.update",
            "activity.digest",
            "task.list",
            "task.get",
            "steward.history",
            "dispatch.list",
            "dispatch.get",
            "watch.get",
            "watch.update",
            "watch.records",
            "dispatch.cancel",
            "dispatch.retry",
            "insight.daily",
            "insight.range",
            "logs.query",
            "collector.status",
            "software.list",
            "software.scan",
            "capabilities.get",
            "approval.list",
            "approval.respond",
            "onboarding.get",
            "onboarding.start",
            "onboarding.mark",
            "onboarding.dismiss",
            "onboarding.reset",
            "chat.send",
            "backup.create",
            "backup.inspect",
            "backup.restore",
            "data.clear.preview",
            "data.clear",
            "storage.health.get",
            "storage.logs.clear",
            "audit.query",
            "audit.export",
            "doctor.selfcheck.get",
            "doctor.selfcheck.run",
            "doctor.diagnostics.preview",
            "doctor.diagnostics.export",
            "memory.update",
            "memory.archive",
            "memory.delete",
            "memory.export",
            "persona.get",
            "persona.update",
            "persona.reset",
            "proactive.get",
            "proactive.update",
            "proactive.trigger",
            "pet.get",
            "pet.update",
            "pet.skins.refresh",
            "pet.action.play",
            "activity.digest",
            "activity.remember",
            "individual.get",
            "individual.audit.list",
            "individual.name.set",
            "individual.style.update",
            "individual.template.apply",
            "individual.personality.evolve",
            "individual.personality.rollback",
            "memory.conflicts.list",
            "memory.demote",
            "memory.summarizeArchive",
            "memory.resolveConflict",
            "memory.privacy.set",
            "memory.deleteConfirmed",
            "budget.status",
            "budget.config.get",
            "budget.config.update",
            "cognition.routing.get",
            "cognition.routing.update",
            "life.get",
            "life.activities.list",
            "life.goals.list",
            "life.home.list",
            "life.home.read",
            "life.settings.update",
            "life.tick",
            "life.books.list",
            "life.books.import",
            "life.books.update",
            "life.books.readNow",
            "life.explore.run",
            "life.sources.list",
            "life.sources.decide",
            "growth.get",
            "growth.interests.list",
            "growth.goals.list",
            "growth.works.list",
            "growth.skills.list",
            "growth.reflections.list",
            "growth.audit.list",
            "growth.sync",
            "growth.reflection.run",
            "growth.goal.create",
            "growth.work.advance",
            "relations.list",
            "relations.get",
            "relations.settings.get",
            "relations.audit.list",
            "relations.person.create",
            "relations.person.update",
            "relations.consent.set",
            "relations.stopChat.set",
            "relations.settings.update",
            "relations.outreach.preview",
            "relations.outreach.send",
            "relations.identity.bind",
            "environment.get",
            "environment.refresh",
            "environment.settings.get",
            "environment.settings.update",
            "environment.audit.list",
            "web.status",
            "web.config.get",
            "web.config.update",
            "web.inspect",
            "web.read",
            "web.links",
            "web.feed",
            "web.search",
            "gui.get",
            "gui.settings.update",
            "gui.grant.add",
            "gui.grant.update",
            "gui.grant.remove",
            "gui.preflight",
            "gui.action.execute",
            "gui.receipts.list",
            "gui.audit.list",
        ] {
            assert!(is_allowed_method(method), "{method} 应当被放行");
        }

        for method in [
            "chat.start",
            "chat.cancel",
            "chat.complete",
            "provider.update",
            "memory.create",
            "memory.purge",
            "task.create",
            "task.start",
            "steward.dispatch",
            "command.execute",
            "collector.start",
            "qq.bind.start",
        ] {
            assert!(!is_allowed_method(method), "{method} 不应当被放行");
        }
    }

    #[test]
    fn no_tray_flag_is_parsed() {
        let options = parse_launch_args(vec![
            "--data-dir".to_string(),
            "D:/kotana/data".to_string(),
            "--no-tray".to_string(),
        ])
        .expect("解析 --no-tray 失败");

        assert!(options.no_tray);
    }

    #[test]
    fn launcher_whitelist_rejects_unknown_requests() {
        assert!(is_allowed_launcher_request("GET", "/status"));
        assert!(is_allowed_launcher_request("POST", "/settings"));
        assert!(is_allowed_launcher_request("POST", "/runtime/restart"));
        assert!(is_allowed_launcher_request("POST", "/pet"));
        assert!(is_allowed_launcher_request("GET", "/collector/status"));
        assert!(is_allowed_launcher_request("POST", "/collector/pause"));
        assert!(!is_allowed_launcher_request("POST", "/status"));
        assert!(!is_allowed_launcher_request("GET", "/settings"));
        assert!(!is_allowed_launcher_request("POST", "/runtime/delete"));
        assert!(!is_allowed_launcher_request("POST", "/quit/all"));
    }

    #[test]
    fn launcher_timeout_covers_long_operations() {
        assert_eq!(launcher_timeout("/status"), LAUNCHER_TIMEOUT);
        assert_eq!(launcher_timeout("/pet"), LAUNCHER_PET_TIMEOUT);
        assert_eq!(launcher_timeout("/collector/start"), LAUNCHER_COLLECTOR_TIMEOUT);
    }

    #[test]
    fn kotana_request_timeout_covers_gui_approval_wait() {
        assert_eq!(kotana_request_timeout("gui.get"), KOTANA_DEFAULT_TIMEOUT);
        assert_eq!(
            kotana_request_timeout("gui.action.execute"),
            KOTANA_GUI_EXECUTE_TIMEOUT
        );
        assert!(KOTANA_GUI_EXECUTE_TIMEOUT >= Duration::from_secs(300));
        assert!(is_allowed_method("qqwin.get"));
        assert!(is_allowed_method("qqwin.binding.set"));
        assert!(is_allowed_method("qqwin.poll"));
        assert!(is_allowed_method("qqwin.send"));
    }

    #[test]
    fn launcher_request_reports_missing_launcher() {
        let dir = temp_instance_dir("launcher-missing");

        let error = launcher_request_inner(&dir, "GET", "/status", None).unwrap_err();

        assert!(error.contains("启动器未运行"), "{error}");
    }

    #[test]
    fn launcher_request_unwraps_success_envelope() {
        let dir = temp_instance_dir("launcher-success");
        std::fs::create_dir_all(dir.join("launcher")).unwrap();
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        std::fs::write(
            dir.join("launcher").join("control.json"),
            format!(
                r#"{{"schemaVersion":1,"pid":1,"port":{port},"token":"secret","startedAt":"now"}}"#
            ),
        )
        .unwrap();

        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0u8; 4096];
            let _ = stream.read(&mut buffer);
            let body = r#"{"ok":true,"data":{"configured":true}}"#;
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            stream.write_all(response.as_bytes()).unwrap();
        });

        let data = launcher_request_inner(&dir, "GET", "/status", None).unwrap();
        handle.join().unwrap();

        assert_eq!(data["configured"], true);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn launcher_request_surfaces_error_envelope() {
        let dir = temp_instance_dir("launcher-error");
        std::fs::create_dir_all(dir.join("launcher")).unwrap();
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        std::fs::write(
            dir.join("launcher").join("control.json"),
            format!(
                r#"{{"schemaVersion":1,"pid":1,"port":{port},"token":"secret","startedAt":"now"}}"#
            ),
        )
        .unwrap();

        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0u8; 4096];
            let _ = stream.read(&mut buffer);
            let body = r#"{"ok":false,"error":"未配置 API Key"}"#;
            let response = format!(
                "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            stream.write_all(response.as_bytes()).unwrap();
        });

        let error = launcher_request_inner(&dir, "POST", "/runtime/start", None).unwrap_err();
        handle.join().unwrap();

        assert_eq!(error, "未配置 API Key");
    }

    #[test]
    fn http_response_requires_header_terminator() {
        assert!(parse_http_response(b"not http").is_err());
    }
}
