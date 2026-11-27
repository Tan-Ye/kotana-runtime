use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::env;
use std::fs::OpenOptions;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Sender};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::utils::config::{AppDirectoriesOverride, AppDirectoryOverrides};
use tauri::{Emitter, Manager};

/// 托盘图标 id，用于日志与排障。
const TRAY_ID: &str = "kotana-tray";
/// 桌宠窗口 id。
const PET_WINDOW_ID: &str = "pet";
/// 开机自启在注册表里用的值名。
const AUTOSTART_VALUE_NAME: &str = "Kotana";
/// HKCU 下的开机自启注册表键（不需要管理员权限）。
const AUTOSTART_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";

/// Tauri 与 Node Runtime 之间的 JSONL 请求。
#[derive(Debug, Serialize)]
struct BackendRequest<'a> {
    id: String,
    method: &'a str,
    payload: Value,
}

/// Node Runtime 返回的普通响应。
#[derive(Debug, Deserialize)]
struct BackendResponse {
    id: String,
    ok: bool,
    result: Option<Value>,
    error: Option<String>,
}

/// 负责启动和复用 Node Runtime 后端的桌面状态。
struct Bridge {
    child: Child,
    stdin: ChildStdin,
    pending: Arc<Mutex<HashMap<String, Sender<Result<Value, String>>>>>,
    stderr: Arc<Mutex<Vec<String>>>,
    next_id: u64,
}

/// Tauri 管理的 Runtime 桥接状态。
type BridgeState = Arc<Mutex<Bridge>>;

/// 单实例守卫。
///
/// 第一个进程独占创建锁文件，并在本机回环地址上等待聚焦请求；
/// 后面的进程读到锁文件后把「请聚焦窗口」发给第一个进程，然后退出。
/// 这样两个进程不会同时创建 webview 去抢同一个 WebView2 user data folder。
struct InstanceGuard {
    lock_path: PathBuf,
    listener: TcpListener,
}

impl InstanceGuard {
    /// 尝试成为第一个实例。
    ///
    /// - `Ok(Some(_))`：拿到锁，可以继续启动；
    /// - `Ok(None)`：已有实例在运行，并且已经通知它聚焦窗口，当前进程应退出。
    fn acquire(data_dir: &Path) -> std::io::Result<Option<InstanceGuard>> {
        let lock_path = data_dir.join("runtime").join("instance.json");
        std::fs::create_dir_all(data_dir.join("runtime"))?;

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
                            return Ok(Some(InstanceGuard { lock_path, listener }))
                        }
                        Err(error) => {
                            let _ = std::fs::remove_file(&lock_path);
                            return Err(error);
                        }
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    if notify_existing_instance(&lock_path) {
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

/// 通知已有实例聚焦窗口；成功返回 true。
fn notify_existing_instance(lock_path: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(lock_path) else {
        return false;
    };
    let Some(port) = serde_json::from_str::<Value>(&text)
        .ok()
        .and_then(|value| value.get("port").and_then(Value::as_u64))
    else {
        return false;
    };
    let Ok(port) = u16::try_from(port) else {
        return false;
    };

    let address = SocketAddr::from(([127, 0, 0, 1], port));
    match TcpStream::connect_timeout(&address, Duration::from_millis(300)) {
        Ok(mut stream) => {
            let _ = stream.write_all(b"focus\n");
            true
        }
        Err(_) => false,
    }
}

/// 在新线程里处理后续实例发来的聚焦请求。
fn serve_focus_requests(listener: TcpListener, app: tauri::AppHandle) {
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut buffer = [0_u8; 16];
            let _ = (&stream).read(&mut buffer);
            focus_main_window(&app);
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
/// 应用有托盘常驻，关窗口只是收起来：主窗口隐藏、进程和 Runtime 继续跑，
/// 渠道消息还能进来。真正退出只能走托盘菜单里的「退出 Kotana」。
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

/// 把托盘创建结果追加到 `<dataDir>/runtime/tray.log`。
///
/// 托盘不可见时没有别的可观测线索：应用可能没有控制台，stderr 直接丢失，
/// 用户也只看到「任务栏上没有图标」。把结论落盘，重启后能直接确认。
fn append_tray_log(data_dir: &Path, message: &str) {
    let dir = data_dir.join("runtime");
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let Ok(mut file) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("tray.log"))
    else {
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
    let pet = MenuItem::with_id(app, "pet", "显示桌宠", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出 Kotana", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&show, &pet, &separator, &quit])?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Kotana · 大肥鱼")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => focus_main_window(app),
            "pet" => {
                if let Some(window) = app.get_webview_window(PET_WINDOW_ID) {
                    if window.is_visible().unwrap_or(false) {
                        let _ = window.hide();
                    } else {
                        let _ = window.show();
                    }
                } else if let Err(error) = create_pet_window(app) {
                    eprintln!("创建桌宠窗口失败：{error}");
                }
            }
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
        append_tray_log(
            data_dir,
            "托盘图标缺失：exe 内嵌图标与内置 PNG 都不可用，托盘将不可见",
        );
    }

    let tray = builder.build(app)?;
    // TrayIcon 是引用计数句柄，交给应用状态长期持有，
    // 避免句柄被回收后图标从任务栏消失。
    let visible = tray.set_visible(true).is_ok();
    app.manage(tray);
    append_tray_log(
        data_dir,
        &format!(
            "托盘已创建：id={TRAY_ID} 图标来源={icon_source} 强制可见={visible} pid={}",
            std::process::id()
        ),
    );
    Ok(())
}

/// 组装一条不弹黑框的命令行（Windows 上创建子进程会闪一个控制台窗口）。
#[cfg(windows)]
fn hidden_command(program: &str) -> Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut command = Command::new(program);
    command.creation_flags(CREATE_NO_WINDOW);
    command
}

/// 创建桌宠窗口。
///
/// 透明、无边框、置顶、不进任务栏；页面在 `web/public/pet/index.html`，
/// 构建后落在 `web-dist/pet/index.html`。窗口本身不做任何业务判断，
/// 只负责把形象和气泡显示出来，动作由前端通过命令驱动。
fn create_pet_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    if app.get_webview_window(PET_WINDOW_ID).is_some() {
        return Ok(());
    }
    let window = tauri::WebviewWindowBuilder::new(
        app,
        PET_WINDOW_ID,
        tauri::WebviewUrl::App("pet/index.html".into()),
    )
    .title("Kotana Pet")
    // 素材 640×360 里人物只占中间约 205×305：窗口按人物包围盒裁，
    // 320×440 逻辑像素 = 人物 242×360 + 左右留白 + 顶部气泡区。
    .inner_size(320.0, 440.0)
    .transparent(true)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .shadow(false)
    .visible(true)
    .build()?;
    // 位置交给前端 `pet.js` 的 placeWindow() 处理：窗口刚创建时这里拿到的
    // 尺寸/显示器信息不稳定，实测会把窗口放到屏幕中间，反而不如页面加载后自己算。
    let _ = window.show();
    Ok(())
}

/// 显示桌宠；窗口被关掉时重新创建。
#[tauri::command]
fn pet_show(app: tauri::AppHandle) -> Result<(), String> {
    match app.get_webview_window(PET_WINDOW_ID) {
        Some(window) => window.show().map_err(|error| error.to_string()),
        None => create_pet_window(&app).map_err(|error| error.to_string()),
    }
}

/// 隐藏桌宠（不销毁窗口，保留动画状态）。
#[tauri::command]
fn pet_hide(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(PET_WINDOW_ID) {
        window.hide().map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// 把主窗口叫到前面（桌宠右键菜单用）。
#[tauri::command]
fn kotana_focus_main(app: tauri::AppHandle) -> Result<(), String> {
    focus_main_window(&app);
    Ok(())
}

/// 桌宠页面加载完成：回一句启动状态。
#[tauri::command]
fn pet_ready(app: tauri::AppHandle) -> Result<(), String> {
    let _ = app.emit_to(
        PET_WINDOW_ID,
        "pet:say",
        json!({ "text": "我在呢，后台已经开着了。", "durationMs": 4000 }),
    );
    Ok(())
}

/// 让桌宠说一句话（气泡），供宿主或其他模块调用。
#[tauri::command]
fn pet_say(app: tauri::AppHandle, text: String, duration_ms: Option<u64>) -> Result<(), String> {
    if text.trim().is_empty() {
        return Ok(());
    }
    let _ = app.emit_to(
        PET_WINDOW_ID,
        "pet:say",
        json!({ "text": text, "durationMs": duration_ms.unwrap_or(6000) }),
    );
    Ok(())
}

/// 托盘创建失败时追加日志的路径辅助在下面；此处只保留窗口逻辑。

/// 设置窗口 id。
const PET_SETTINGS_WINDOW_ID: &str = "pet-settings";

/// 打开（或聚焦）桌宠设置窗口。
///
/// 独立窗口而不是塞进主界面：主界面是任务/采集/记忆的查看器，设置属于
/// 桌宠自己的事，两者生命周期不同（主界面可以关，设置随时打开）。
fn create_pet_settings_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(PET_SETTINGS_WINDOW_ID) {
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }
    let window = tauri::WebviewWindowBuilder::new(
        app,
        PET_SETTINGS_WINDOW_ID,
        tauri::WebviewUrl::App("pet/settings.html".into()),
    )
    .title("桌宠设置")
    .inner_size(780.0, 600.0)
    .decorations(true)
    .resizable(true)
    .center()
    .visible(true)
    .build()?;
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

/// 打开桌宠设置（桌宠右键菜单调用）。
///
/// 必须是 async 命令：同步命令在主线程里执行，而 `build()` 需要主线程继续
/// 处理窗口消息，同步调用会卡死——表现是窗口 frame 出来了但 webview 永远空白。
#[tauri::command]
async fn pet_settings_open(app: tauri::AppHandle) -> Result<(), String> {
    create_pet_settings_window(&app).map_err(|error| error.to_string())
}

/// 打开设置窗口的开发者工具（排查用，F12 调用）。
#[tauri::command]
fn pet_settings_devtools(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(PET_SETTINGS_WINDOW_ID) {
        window.open_devtools();
    }
    Ok(())
}

/// 关闭桌宠设置。
#[tauri::command]
fn pet_settings_close(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(PET_SETTINGS_WINDOW_ID) {
        window.close().map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// 设置保存后转发给桌宠窗口，让它即时应用（缩放、字号、行为间隔等）。
#[tauri::command]
fn pet_settings_changed(app: tauri::AppHandle, settings: serde_json::Value) -> Result<(), String> {
    app.emit_to(PET_WINDOW_ID, "pet:settings", settings)
        .map_err(|error| error.to_string())
}

/// 启动 Tauri 应用。
pub fn run() {
    let data_dir = resolve_data_dir();
    if let Err(error) = std::fs::create_dir_all(&data_dir) {
        panic!(
            "无法创建 Kotana 数据目录（{}）：{error}",
            data_dir.display()
        );
    }

    // 第二个实例如果继续创建 webview，会和第一个实例抢 WebView2 的
    // user data folder，得到 HRESULT 0x800700AA（请求的资源在使用中）。
    let guard = match InstanceGuard::acquire(&data_dir) {
        Ok(Some(guard)) => Some(guard),
        Ok(None) => return,
        Err(error) => {
            eprintln!("Kotana 单实例检查失败，按普通启动继续：{error}");
            None
        }
    };

    let mut context = tauri::generate_context!();
    // WebView2 默认把 webview 缓存写到 %LOCALAPPDATA%\<identifier>；
    // 按 ADR-0001「运行数据统一放在数据目录」的约定，把它下沉到 <dataDir>/webview。
    context.config_mut().app.app_directories_override =
        Some(AppDirectoriesOverride::Directories(AppDirectoryOverrides {
            local_data: Some(data_dir.join("webview")),
            ..Default::default()
        }));

    tauri::Builder::default()
        .setup(move |app| {
            if let Some(guard) = guard {
                let listener = guard.listener.try_clone()?;
                app.manage(guard);
                serve_focus_requests(listener, app.handle().clone());
            }
            // 后端崩溃后由重启线程改写同一份 BridgeState，所以先注册占位标记。
            app.manage(Arc::new(AtomicBool::new(false)));
            let bridge = spawn_backend(app.handle().clone(), data_dir.clone())?;
            app.manage(Arc::new(Mutex::new(bridge)));
            let tray_ready = match create_tray(app.handle(), &data_dir) {
                Ok(()) => true,
                Err(error) => {
                    eprintln!("创建托盘图标失败：{error}");
                    append_tray_log(&data_dir, &format!("创建托盘失败：{error}"));
                    false
                }
            };
            track_main_window_close(app.handle(), tray_ready);
            if let Err(error) = create_pet_window(app.handle()) {
                eprintln!("创建桌宠窗口失败：{error}");
            } else {
                // 等后台把采集器和通道拉起来再报一次状态。
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(5));
                    let _ = handle.emit_to(
                        PET_WINDOW_ID,
                        "pet:say",
                        json!({ "text": "采集和管家都起来了，有事叫我。", "durationMs": 5000 }),
                    );
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            kotana_request,
            kotana_chat_start,
            kotana_chat_cancel,
            kotana_command_decide,
            kotana_app_exit,
            kotana_autostart_get,
            kotana_autostart_set,
            kotana_focus_main,
            pet_show,
            pet_hide,
            pet_ready,
            pet_say,
            pet_settings_open,
            pet_settings_close,
            pet_settings_changed,
            pet_settings_devtools,
        ])
        .run(context)
        .expect("启动 Kotana Tauri 应用失败");
}

/// 读取开机自启是否已开启（只写 HKCU，不需要管理员权限）。
#[tauri::command]
fn kotana_autostart_get() -> Result<bool, String> {
    #[cfg(not(windows))]
    {
        Err("开机自启目前只支持 Windows".to_string())
    }
    #[cfg(windows)]
    {
        let output = hidden_command("reg")
            .args(["query", AUTOSTART_KEY, "/v", AUTOSTART_VALUE_NAME])
            .output()
            .map_err(|error| format!("读取开机自启状态失败：{error}"))?;
        Ok(output.status.success())
    }
}

/// 写入或删除开机自启项，返回最终状态。
#[tauri::command]
fn kotana_autostart_set(enabled: bool) -> Result<bool, String> {
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Err("开机自启目前只支持 Windows".to_string())
    }
    #[cfg(windows)]
    {
        if cfg!(debug_assertions) {
            return Err("开发构建不写开机自启，打包安装后再设置".to_string());
        }

        if enabled {
            let exe = std::env::current_exe()
                .map_err(|error| format!("定位可执行文件失败：{error}"))?;
            let value = format!("\"{}\"", exe.display());
            let output = hidden_command("reg")
                .args([
                    "add",
                    AUTOSTART_KEY,
                    "/v",
                    AUTOSTART_VALUE_NAME,
                    "/t",
                    "REG_SZ",
                    "/d",
                    &value,
                    "/f",
                ])
                .output()
                .map_err(|error| format!("写入开机自启失败：{error}"))?;
            if !output.status.success() {
                return Err(format!(
                    "写入开机自启失败：{}",
                    String::from_utf8_lossy(&output.stderr).trim()
                ));
            }
        } else {
            // 不存在这一项时 reg 会失败，按「已经是关闭状态」处理。
            let _ = hidden_command("reg")
                .args(["delete", AUTOSTART_KEY, "/v", AUTOSTART_VALUE_NAME, "/f"])
                .output();
        }

        kotana_autostart_get()
    }
}

/// 从悬浮窗把主窗口带到最前（最小化时先还原）。

/// 退出整个应用；悬浮窗的右键菜单用它做真正的退出。
#[tauri::command]
fn kotana_app_exit(app: tauri::AppHandle) {
    app.exit(0);
}

/// 运行环境，与 `src/runtime/config.ts` 的 `RuntimeEnvironment` 对应。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RuntimeEnvironment {
    Development,
    Production,
}

/// 解析运行环境：`KOTANA_ENV` 优先，未设置时按构建模式取舍。
///
/// 与 TypeScript 侧的差别只有一处：正式构建没有设置 `KOTANA_ENV` 时按 production 处理，
/// 避免发布版把数据写进当前工作目录。
fn resolve_environment(get: impl Fn(&str) -> Option<String>) -> RuntimeEnvironment {
    let value = get("KOTANA_ENV")
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    match value.as_deref() {
        Some("development") => RuntimeEnvironment::Development,
        Some("production") => RuntimeEnvironment::Production,
        Some(other) => panic!(
            "Invalid KOTANA_ENV value: {other}. Expected \"development\" or \"production\"."
        ),
        None if cfg!(debug_assertions) => RuntimeEnvironment::Development,
        None => RuntimeEnvironment::Production,
    }
}

/// 数据目录解析的纯函数版本：环境变量由 `get` 注入，便于单元测试。
///
/// 优先级与 `src/runtime/config.ts` 的 `resolveDataDirectory` 保持一致：
/// `KOTANA_DATA_DIR` > 开发环境 `<仓库根>/.kotana-dev` > 正式环境 `<安装目录>/data`。
fn resolve_data_dir_from(
    get: impl Fn(&str) -> Option<String>,
    cwd: &Path,
    development_root: &Path,
    install_fallback: &Path,
) -> PathBuf {
    if let Some(value) = get("KOTANA_DATA_DIR").filter(|value| !value.trim().is_empty()) {
        let path = PathBuf::from(value);
        return if path.is_absolute() {
            path
        } else {
            cwd.join(path)
        };
    }

    match resolve_environment(&get) {
        RuntimeEnvironment::Development => development_root.to_path_buf(),
        RuntimeEnvironment::Production => get("KOTANA_INSTALL_DIR")
            .filter(|value| !value.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| install_fallback.to_path_buf())
            .join("data"),
    }
}

/// 解析运行数据目录。
fn resolve_data_dir() -> PathBuf {
    let cwd = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let install_fallback = env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
        .unwrap_or_else(|| cwd.clone());
    // 开发环境固定使用仓库根目录，避免 `tauri dev` 的工作目录差异。
    let development_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join(".kotana-dev");

    resolve_data_dir_from(
        |name| env::var(name).ok(),
        &cwd,
        &development_root,
        &install_fallback,
    )
}

/// 转发一条普通 Runtime 请求。
#[tauri::command(rename_all = "camelCase")]
fn kotana_request(
    state: tauri::State<'_, BridgeState>,
    method: String,
    payload: Value,
) -> Result<Value, String> {
    request(&state, &method, payload)
}

/// 启动流式聊天；后续事件由 Rust 发给 WebView。
#[tauri::command(rename_all = "camelCase")]
fn kotana_chat_start(state: tauri::State<'_, BridgeState>, input: Value) -> Result<Value, String> {
    request(&state, "chat.start", input)
}

/// 取消指定流式聊天。
#[tauri::command(rename_all = "camelCase")]
fn kotana_chat_cancel(
    state: tauri::State<'_, BridgeState>,
    run_id: String,
    reason: Option<String>,
) -> Result<Value, String> {
    request(
        &state,
        "chat.cancel",
        json!({ "runId": run_id, "reason": reason }),
    )
}

/// 转发 UI 的命令审批决定。
#[tauri::command(rename_all = "camelCase")]
fn kotana_command_decide(
    state: tauri::State<'_, BridgeState>,
    command_id: String,
    status: String,
    reason: Option<String>,
) -> Result<Value, String> {
    request(
        &state,
        "command.decide",
        json!({ "commandId": command_id, "status": status, "reason": reason }),
    )
}

/// 通过 JSONL 向 Node Runtime 发送请求并同步等待响应。
fn request(state: &BridgeState, method: &str, payload: Value) -> Result<Value, String> {
    let (receiver, request_id) = {
        let mut bridge = state
            .lock()
            .map_err(|_| "Runtime 桥接状态锁已损坏".to_string())?;
        bridge.next_id += 1;
        let id = format!("tauri-{}", bridge.next_id);
        let (sender, receiver) = mpsc::channel();
        bridge
            .pending
            .lock()
            .map_err(|_| "Runtime 请求表锁已损坏".to_string())?
            .insert(id.clone(), sender);

        // Windows 在子进程已退出时通常只返回“管道正在被关闭”，
        // 这个检查可以把真正的退出原因带回 UI。
        if let Some(status) = bridge
            .child
            .try_wait()
            .map_err(|error| format!("检查 Runtime 后端状态失败：{error}"))?
        {
            bridge
                .pending
                .lock()
                .map_err(|_| "Runtime 请求表锁已损坏".to_string())?
                .remove(&id);
            return Err(format_backend_exit(status.code(), &bridge.stderr));
        }

        let line = serde_json::to_string(&BackendRequest {
            id: id.clone(),
            method,
            payload,
        })
        .map_err(|error| format!("编码 Runtime 请求失败：{error}"))?;
        if let Err(error) = writeln!(bridge.stdin, "{line}") {
            bridge
                .pending
                .lock()
                .map_err(|_| "Runtime 请求表锁已损坏".to_string())?
                .remove(&id);
            return Err(format!("写入 Runtime 后端失败：{error}"));
        }
        if let Err(error) = bridge.stdin.flush() {
            bridge
                .pending
                .lock()
                .map_err(|_| "Runtime 请求表锁已损坏".to_string())?
                .remove(&id);
            return Err(format!("刷新 Runtime 请求失败：{error}"));
        }
        (receiver, id)
    };

    receiver
        .recv()
        .map_err(|_| format!("Runtime 后端未返回请求结果：{request_id}"))?
}

/// 桌面宿主入口文件，相对 Runtime 根目录。
const BACKEND_ENTRY: &str = "dist/host/desktop.js";

/// 随安装包分发的外部桌宠目录名（用户自行下载解压后放进仓库根目录）。
const BUNDLED_PET_DIR: &str = "dsh-pet-0.4.9-win-x64";

/// 外部桌宠可执行文件名。
const BUNDLED_PET_EXE: &str = "dsh-pet.exe";

/// 创建 Node Runtime 子进程，并启动 JSONL 响应读取线程。
/// 后端退出后按退避策略最多重启三次；同一时间只允许一个重启线程。
fn schedule_backend_restart(app: tauri::AppHandle, data_dir: PathBuf) {
    thread::spawn(move || {
        let Some(flag_state) = app.try_state::<Arc<AtomicBool>>() else {
            return;
        };
        let flag = Arc::clone(&flag_state);

        // 已经有一个重启线程在跑，直接返回，避免连崩溃时叠加进程。
        if flag.swap(true, Ordering::SeqCst) {
            return;
        }

        for attempt in 0..3u64 {
            thread::sleep(Duration::from_millis(500 * (attempt + 1)));

            match spawn_backend(app.clone(), data_dir.clone()) {
                Ok(bridge) => {
                    if let Some(slot) = app.try_state::<BridgeState>() {
                        if let Ok(mut current) = slot.lock() {
                            *current = bridge;
                        }
                    }
                    flag.store(false, Ordering::SeqCst);
                    let _ = app.emit("kotana://runtime-restarted", ());
                    return;
                }
                Err(error) => {
                    eprintln!("Runtime 后端重启失败（第 {} 次）：{error}", attempt + 1);
                }
            }
        }

        flag.store(false, Ordering::SeqCst);
        let _ = app.emit(
            "kotana://runtime-failed",
            "Runtime 后端连续三次重启失败，请重启 Kotana。",
        );
    });
}

fn spawn_backend(
    app: tauri::AppHandle,
    data_dir: PathBuf,
) -> Result<Bridge, Box<dyn std::error::Error>> {
    let root = resolve_runtime_root(&app)?;
    let node = resolve_node_path(&app);
    let backend = root.join(BACKEND_ENTRY);

    if !backend.is_file() {
        return Err(format!("找不到 Runtime 后端文件：{}", backend.display()).into());
    }

    if node != "node" && !PathBuf::from(&node).is_file() {
        return Err(format!("找不到 Node.js Runtime：{node}").into());
    }

    let mut command = Command::new(node);
    command
        .arg(&backend)
        .current_dir(&root)
        // 显式传入已解析的数据目录，保证 Rust 与 Node Runtime 使用同一个根目录。
        .env("KOTANA_DATA_DIR", &data_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    if cfg!(debug_assertions) {
        command.env("KOTANA_ENV", "development");
    } else {
        command.env("KOTANA_ENV", "production");
        if let Ok(executable) = env::current_exe() {
            if let Some(install_dir) = executable.parent() {
                command.env("KOTANA_INSTALL_DIR", install_dir);
            }
        }
    }

    // 随包分发的桌宠：把解析好的绝对路径交给 Node，用户不必再手填。
    if let Some(pet_exe) = resolve_bundled_pet(&app) {
        command.env("KOTANA_PET_BUNDLED_EXE", pet_exe);
    }

    let data_dir_for_restart = data_dir.clone();
    let mut child = command.spawn()?;
    let stdin = child.stdin.take().ok_or("无法取得 Runtime 后端 stdin")?;
    let stdout = child.stdout.take().ok_or("无法取得 Runtime 后端 stdout")?;
    let stderr = child.stderr.take().ok_or("无法取得 Runtime 后端 stderr")?;
    let pending: Arc<Mutex<HashMap<String, Sender<Result<Value, String>>>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let pending_for_reader = Arc::clone(&pending);
    let stderr_lines: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let stderr_for_reader = Arc::clone(&stderr_lines);

    // 单独读取 stderr，避免子进程错误信息丢失，也避免 stderr 缓冲区阻塞后端。
    thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines().map_while(Result::ok) {
            if let Ok(mut lines) = stderr_for_reader.lock() {
                lines.push(line);
                if lines.len() > 20 {
                    lines.remove(0);
                }
            }
        }
    });

    thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            let Ok(line) = line else { break };
            if line.trim().is_empty() {
                continue;
            }
            handle_backend_line(&app, &pending_for_reader, &line);
        }

        if let Ok(mut requests) = pending_for_reader.lock() {
            for (_, sender) in requests.drain() {
                let _ = sender.send(Err("Runtime 后端进程已退出".to_string()));
            }
        }

        // 后端进程退出（崩溃或被系统杀掉）后自动拉起，避免托盘常驻时无人值守。
        schedule_backend_restart(app, data_dir_for_restart);
    });

    // 给 Node 一小段启动时间；如果它因缺少 DLL、脚本路径错误等原因立即退出，
    // 应该在 Tauri 启动阶段直接报告，而不是等到第一次 IPC 写入才报管道错误。
    thread::sleep(std::time::Duration::from_millis(80));
    if let Some(status) = child.try_wait()? {
        return Err(format_backend_exit(status.code(), &stderr_lines).into());
    }

    Ok(Bridge {
        child,
        stdin,
        pending,
        stderr: stderr_lines,
        next_id: 0,
    })
}

/// 解析 Node.js 可执行文件：优先使用显式路径，再使用随包 Node，最后回退系统 Node。
fn resolve_node_path(app: &tauri::AppHandle) -> String {
    if let Ok(path) = env::var("KOTANA_NODE_PATH") {
        return path;
    }

    // 开发模式直接使用系统 Node；当前环境的 Node 可能来自 Windows AppX，
    // 将它复制成资源后并不一定仍能在任意目录启动。
    if !cfg!(debug_assertions) {
        if let Ok(resource_dir) = app.path().resource_dir() {
            let bundled_name = if cfg!(windows) { "node.exe" } else { "node" };
            let bundled_node = resource_dir.join("node").join(bundled_name);
            if is_runnable_node(&bundled_node) {
                return bundled_node.to_string_lossy().into_owned();
            }
        }
    }

    // Tauri GUI 进程继承的 PATH 可能不包含 Node.js 安装目录；逐个检查 PATH
    // 中的 node，跳过损坏的 shim，避免再次出现匿名的管道关闭错误。
    if cfg!(windows) {
        for candidate in [
            PathBuf::from(r"C:\Program Files\nodejs\node.exe"),
            PathBuf::from(r"C:\Program Files (x86)\nodejs\node.exe"),
        ] {
            if is_runnable_node(&candidate) {
                return candidate.to_string_lossy().into_owned();
            }
        }

        if let Ok(output) = Command::new("where.exe").arg("node").output() {
            for line in String::from_utf8_lossy(&output.stdout).lines() {
                let candidate = PathBuf::from(line.trim());
                if is_runnable_node(&candidate) {
                    return candidate.to_string_lossy().into_owned();
                }
            }
        }
    }

    "node".to_string()
}

/// 解析随安装包分发的 dsh-pet 桌宠程序，找到就返回绝对路径。
///
/// 开发环境直接用仓库根目录下的解压包；正式环境从资源目录找——Tauri 会把
/// `../dsh-pet-…` 这类上游资源放在 `resource_dir/_up_/` 下。
fn resolve_bundled_pet(app: &tauri::AppHandle) -> Option<PathBuf> {
    let resource_dirs: Vec<PathBuf> = app.path().resource_dir().ok().into_iter().collect();
    let exe_dir = env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(Path::to_path_buf));
    let development_root = if cfg!(debug_assertions) {
        Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(".."))
    } else {
        None
    };

    bundled_pet_candidates(&resource_dirs, exe_dir.as_deref(), development_root.as_deref())
        .into_iter()
        .find(|candidate| candidate.is_file())
}

/// 按优先级列出随包桌宠的可能位置（开发仓库根 → 资源目录 → 可执行文件旁）。
fn bundled_pet_candidates(
    resource_dirs: &[PathBuf],
    exe_dir: Option<&Path>,
    development_root: Option<&Path>,
) -> Vec<PathBuf> {
    let relative = Path::new(BUNDLED_PET_DIR).join(BUNDLED_PET_EXE);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(root) = development_root {
        candidates.push(root.join(&relative));
    }

    for resource_dir in resource_dirs {
        candidates.push(resource_dir.join("_up_").join(&relative));
        candidates.push(resource_dir.join(&relative));
    }

    if let Some(dir) = exe_dir {
        candidates.push(dir.join("_up_").join(&relative));
        candidates.push(dir.join("resources").join("_up_").join(&relative));
    }

    candidates
}

/// 判断一个 Node.js 可执行文件是否能在当前 Windows 环境中启动。
fn is_runnable_node(path: &std::path::Path) -> bool {
    if !path.is_file() {
        return false;
    }

    Command::new(path)
        .arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

/// 把子进程退出状态和 stderr 组合成可定位的错误消息。
fn format_backend_exit(code: Option<i32>, stderr: &Arc<Mutex<Vec<String>>>) -> String {
    let detail = stderr
        .lock()
        .ok()
        .map(|lines| lines.join(" | "))
        .filter(|value| !value.trim().is_empty());
    match (code, detail) {
        (Some(code), Some(detail)) => format!("Runtime 后端已退出（退出码 {code}）：{detail}"),
        (Some(code), None) => format!("Runtime 后端已退出（退出码 {code}）"),
        (None, Some(detail)) => format!("Runtime 后端已退出：{detail}"),
        (None, None) => "Runtime 后端已退出".to_string(),
    }
}
/// 解析 Runtime 根目录：该目录下应当存在 `dist/host/desktop.js`。
///
/// 返回值是「Runtime 根目录」而不是 `dist/` 本身，Node 子进程也以它作为工作目录。
fn resolve_runtime_root(app: &tauri::AppHandle) -> Result<PathBuf, Box<dyn std::error::Error>> {
    if let Ok(root) = env::var("KOTANA_RUNTIME_ROOT") {
        if !root.trim().is_empty() {
            return Ok(PathBuf::from(root));
        }
    }

    let candidates = runtime_root_candidates(app);
    if let Some(root) = first_runtime_root(candidates.iter().cloned()) {
        return Ok(root);
    }

    Err(format!(
        "找不到 Runtime 后端（{BACKEND_ENTRY}），已尝试：{}",
        candidates
            .iter()
            .map(|path| path.display().to_string())
            .collect::<Vec<_>>()
            .join("、")
    )
    .into())
}

/// 按「开发 → 打包」的顺序收集可能的 Runtime 根目录。
fn runtime_root_candidates(app: &tauri::AppHandle) -> Vec<PathBuf> {
    let mut candidates = Vec::new();

    // 开发构建优先使用源码仓库根目录：`target/debug/_up_` 里是编译期复制的资源，可能已过期。
    if cfg!(debug_assertions) {
        candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(".."));
    }

    if let Ok(resource_dir) = app.path().resource_dir() {
        // `../dist` 这类上游资源在 Tauri 里会放到资源目录的 `_up_/` 下。
        candidates.push(resource_dir.join("_up_"));
        candidates.push(resource_dir);
    }

    if let Ok(executable) = env::current_exe() {
        if let Some(dir) = executable.parent() {
            candidates.push(dir.join("_up_"));
            candidates.push(dir.to_path_buf());
        }
    }

    candidates
}

/// 在候选目录中挑出第一个真正包含 `dist/host/desktop.js` 的目录。
fn first_runtime_root(candidates: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
    candidates
        .into_iter()
        .find(|candidate| candidate.join(BACKEND_ENTRY).is_file())
}
/// 将 Node 输出的事件转发到对应 Tauri 事件频道。
fn handle_backend_line(
    app: &tauri::AppHandle,
    pending: &Arc<Mutex<HashMap<String, Sender<Result<Value, String>>>>>,
    line: &str,
) {
    let Ok(value) = serde_json::from_str::<Value>(line) else {
        return;
    };
    let kind = value
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or_default();

    if kind == "event" {
        let _ = app.emit(
            "kotana://chat-event",
            json!({
                "runId": value.get("runId"),
                "event": value.get("event"),
            }),
        );
        return;
    }

    if kind == "approval" {
        let _ = app.emit(
            "kotana://approval-event",
            json!({
                "command": value.get("command"),
                "requestedAt": value.get("requestedAt"),
            }),
        );
        return;
    }

    let Ok(response) = serde_json::from_value::<BackendResponse>(value) else {
        return;
    };
    let Ok(mut requests) = pending.lock() else {
        return;
    };
    let Some(sender) = requests.remove(&response.id) else {
        return;
    };
    if response.ok {
        let _ = sender.send(Ok(response.result.unwrap_or(Value::Null)));
    } else {
        let _ = sender.send(Err(response
            .error
            .unwrap_or_else(|| "Runtime 请求失败".to_string())));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_pet_candidates_prefer_development_root() {
        let development_root = PathBuf::from("D:/repo");
        let candidates = bundled_pet_candidates(
            &[PathBuf::from("D:/install/resources")],
            Some(Path::new("D:/install")),
            Some(&development_root),
        );
        let expected_tail = Path::new(BUNDLED_PET_DIR).join(BUNDLED_PET_EXE);

        assert_eq!(candidates[0], development_root.join(&expected_tail));
        // 资源目录里的上游资源统一放在 `_up_` 下，这条必须出现。
        assert!(candidates
            .iter()
            .any(|candidate| candidate.ends_with(Path::new("_up_").join(&expected_tail))));
        // 正式环境没有开发根目录时，第一条退化成资源目录候选。
        let packaged = bundled_pet_candidates(
            &[PathBuf::from("D:/install/resources")],
            Some(Path::new("D:/install")),
            None,
        );
        assert_eq!(
            packaged[0],
            PathBuf::from("D:/install/resources")
                .join("_up_")
                .join(&expected_tail)
        );
    }

    /// 每个用例使用独立的临时目录，避免并发测试互相干扰。
    fn temp_data_dir(name: &str) -> PathBuf {
        let dir = env::temp_dir().join(format!("kotana-instance-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn second_instance_is_rejected_and_lock_released_on_drop() {
        let dir = temp_data_dir("second");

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
        let dir = temp_data_dir("stale");
        std::fs::create_dir_all(dir.join("runtime")).expect("创建 runtime 目录失败");
        // 写一个连不上的端口，模拟上次异常退出遗留的僵尸锁。
        std::fs::write(
            dir.join("runtime").join("instance.json"),
            "{\"pid\":1,\"port\":1}",
        )
        .expect("写入僵尸锁失败");

        let guard = InstanceGuard::acquire(&dir)
            .expect("检查僵尸锁失败")
            .expect("应当接管僵尸锁");

        drop(guard);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 构造一个包含 `dist/host/desktop.js` 的假 Runtime 根目录。
    fn fake_runtime_root(name: &str) -> PathBuf {
        let root = temp_data_dir(name);
        let dir = root.join("dist").join("host");
        std::fs::create_dir_all(&dir).expect("创建假 Runtime 目录失败");
        std::fs::write(dir.join("desktop.js"), "").expect("写入假后端失败");
        root
    }

    #[test]
    fn dist_directory_is_not_accepted_as_runtime_root() {
        let root = fake_runtime_root("root-layout");
        // 回归：曾把 `dist/` 当成根目录，拼出 `dist/dist/host/desktop.js`。
        assert_eq!(
            first_runtime_root([root.join("dist"), root.clone()]),
            Some(root.clone())
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn runtime_root_candidates_skip_dirs_without_backend() {
        let empty = temp_data_dir("empty-root");
        std::fs::create_dir_all(&empty).expect("创建空目录失败");
        assert_eq!(first_runtime_root([empty.clone()]), None);
        let _ = std::fs::remove_dir_all(&empty);
    }

    /// 用固定的键值对模拟环境变量。
    fn env_of<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        move |name| {
            pairs
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_string())
        }
    }

    /// 解析数据目录时使用的测试基准路径。
    fn resolve_for(pairs: &[(&str, &str)]) -> PathBuf {
        resolve_data_dir_from(
            env_of(pairs),
            Path::new("D:/work"),
            Path::new("D:/repo/.kotana-dev"),
            Path::new("D:/install"),
        )
    }

    #[test]
    fn explicit_data_dir_wins_over_environment() {
        assert_eq!(
            resolve_for(&[
                ("KOTANA_DATA_DIR", "custom-data"),
                ("KOTANA_ENV", "production"),
                ("KOTANA_INSTALL_DIR", "D:/Kotana"),
            ]),
            Path::new("D:/work").join("custom-data"),
            "相对路径应当基于当前工作目录解析"
        );
        assert_eq!(
            resolve_for(&[("KOTANA_DATA_DIR", "D:/Kotana/data")]),
            Path::new("D:/Kotana/data"),
            "绝对路径应当原样使用"
        );
    }

    #[test]
    fn development_environment_uses_repo_dev_dir() {
        assert_eq!(
            resolve_for(&[
                ("KOTANA_ENV", "development"),
                ("KOTANA_INSTALL_DIR", "D:/Kotana"),
            ]),
            Path::new("D:/repo/.kotana-dev")
        );
    }

    #[test]
    fn production_environment_uses_install_data_dir() {
        assert_eq!(
            resolve_for(&[
                ("KOTANA_ENV", "production"),
                ("KOTANA_INSTALL_DIR", "D:/Kotana"),
            ]),
            Path::new("D:/Kotana").join("data")
        );
        // 没有显式安装目录时回退到可执行文件所在目录。
        assert_eq!(
            resolve_for(&[("KOTANA_ENV", "production")]),
            Path::new("D:/install").join("data")
        );
    }

    #[test]
    #[should_panic(expected = "Invalid KOTANA_ENV")]
    fn invalid_environment_panics() {
        resolve_for(&[("KOTANA_ENV", "staging")]);
    }
}
