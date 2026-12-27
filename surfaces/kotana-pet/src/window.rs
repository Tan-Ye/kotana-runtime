//! 纯 Win32 分层窗口主循环、渲染合成与全套桌宠交互。
//!
//! - 启动即启用 `Per-Monitor DPI V2`，按物理像素 1:1 清晰渲染；
//! - `WS_EX_LAYERED` + `UpdateLayeredWindow` 真透明 + `WM_NCHITTEST` 按 `hitBox` 与气泡精确穿透；
//! - 原生 `SetCapture` 拖拽（速度倾斜、按本体贴边、松手惯性滑行反弹、落地弹跳）；
//! - 原生 Win32 多级右键菜单（宿主菜单 + 切换形象 + 全量分类表演动作）；
//! - 支持定时自动睡眠/唤醒、桌面自主散步/镜像/撞边掉头、随机休闲动作与点戳连击。

use crate::behaviors::{
    compute_drag_tilt_deg, create_walk_plan, next_walk_idle_delay_ms, remaining_ms_until_sleep,
    resolve_walk_direction_after_step, sample_pulse_transform, should_start_throw_inertia,
    step_throw_inertia, BoundaryHits, PhysicsPulse, PokeComboTracker, Velocity2D, VisualTransform,
    WalkDirection,
};
use crate::bubble::{draw_bubble, GdiPlusGuard, PhysRect};
use crate::config::{PetLayerMode, PetPosition, PetSettings};
use crate::media::{ActionPlayer, BgraImage};
use crate::protocol::{emit_event, HostCommand, MenuItemSpec, PetEvent};
use crate::skins::{scan_skins_dir, HitBoxRatio, SkinCatalog, SkinCatalogItem};
use crate::state_machine::{decide_playback, ManualAction, StateSnapshot, TransientSlot, WorkState};
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::c_void;
use std::mem::size_of;
use std::path::PathBuf;
use std::ptr::{null, null_mut};
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use windows_sys::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, GetMonitorInfoW,
    MonitorFromPoint, MonitorFromWindow, ReleaseDC, ScreenToClient, SelectObject, AC_SRC_ALPHA,
    AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, BLENDFUNCTION, DIB_RGB_COLORS, HBITMAP,
    HDC, HMONITOR, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST, RGBQUAD,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::HiDpi::{
    GetDpiForWindow, SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{ReleaseCapture, SetCapture};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu, DestroyWindow,
    DispatchMessageW, GetCursorPos, GetMessageW, GetSystemMetrics, GetWindowRect, KillTimer,
    PostQuitMessage, RegisterClassW, SetForegroundWindow, SetTimer,
    SetWindowPos, ShowWindow, TrackPopupMenuEx, TranslateMessage, CS_DBLCLKS, HTCLIENT,
    HTTRANSPARENT, HWND_BOTTOM, HWND_NOTOPMOST, HWND_TOPMOST, MF_GRAYED, MF_POPUP, MF_SEPARATOR,
    MF_STRING, MSG, SM_CXSCREEN, SM_CYSCREEN, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    SWP_NOZORDER, SW_SHOW, TPM_LEFTALIGN, TPM_RETURNCMD, TPM_TOPALIGN, ULW_ALPHA, WINDOWPOS,
    WM_APP, WM_DESTROY, WM_DPICHANGED, WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_LBUTTONUP,
    WM_MOUSEMOVE, WM_NCHITTEST, WM_RBUTTONUP, WM_TIMER, WM_WINDOWPOSCHANGING, WNDCLASSW,
    WS_EX_LAYERED, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};

/// 后台 stdin 线程唤醒主线程处理命令的自定义消息。
pub const WM_APP_COMMAND: u32 = WM_APP + 1;
const TIMER_TICK_ID: usize = 1;
const TICK_INTERVAL_MS: u32 = 16;

/// 桌面窗口逻辑留白（保证气泡、物理挤压与旋转永不被裁剪）。
const WINDOW_MARGIN_X_LOGICAL: f64 = 140.0;
const WINDOW_BUBBLE_RESERVE_LOGICAL: f64 = 200.0;
const WINDOW_PAD_BOTTOM_LOGICAL: f64 = 10.0;

thread_local! {
    static APP_STATE: RefCell<Option<PetWindowApp>> = const { RefCell::new(None) };
}

/// 窗口移动后的物理坐标与撞边标志。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MoveWindowResult {
    pub x: i32,
    pub y: i32,
    pub monitor: Option<String>,
    pub hits: BoundaryHits,
}

/// 气泡运行时数据。
struct ActiveBubble {
    text: String,
    meme: Option<BgraImage>,
    expires_at: Instant,
}

/// 拖拽交互会话。
struct DragSession {
    active: bool,
    moved: bool,
    allow_move: bool,
    down_screen_x: i32,
    down_screen_y: i32,
    last_screen_x: i32,
    last_screen_y: i32,
    down_local_x: i32,
    vx: f64,
    vy: f64,
}

impl Default for DragSession {
    fn default() -> Self {
        Self {
            active: false,
            moved: false,
            allow_move: true,
            down_screen_x: 0,
            down_screen_y: 0,
            last_screen_x: 0,
            last_screen_y: 0,
            down_local_x: 0,
            vx: 0.0,
            vy: 0.0,
        }
    }
}

/// 散步运行时状态。
struct WalkRuntime {
    active: bool,
    direction: WalkDirection,
    step_px: i32,
    next_start_at: Instant,
    end_at: Instant,
    last_step_at: Instant,
}

/// 窗口物理布局度量。
#[derive(Debug, Clone, Copy)]
struct WindowLayout {
    dpi: u32,
    dpi_scale: f64,
    win_w: i32,
    win_h: i32,
    pet_x: i32,
    pet_y: i32,
    pet_w: i32,
    pet_h: i32,
}

impl WindowLayout {
    fn compute(base_w: u32, base_h: u32, pet_scale: f64, dpi: u32) -> Self {
        let dpi_scale = (dpi as f64 / 96.0).max(0.5);
        let logical_pet_w = (base_w as f64 * pet_scale).clamp(160.0, 960.0);
        let logical_pet_h = (base_h as f64 * pet_scale).clamp(120.0, 720.0);
        let logical_win_w = (logical_pet_w + WINDOW_MARGIN_X_LOGICAL).max(480.0);
        let logical_win_h = (logical_pet_h + WINDOW_BUBBLE_RESERVE_LOGICAL).max(420.0);

        let win_w = (logical_win_w * dpi_scale).round() as i32;
        let win_h = (logical_win_h * dpi_scale).round() as i32;
        let pet_w = (logical_pet_w * dpi_scale).round() as i32;
        let pet_h = (logical_pet_h * dpi_scale).round() as i32;
        let pet_x = (win_w - pet_w) / 2;
        let pad_bottom = (WINDOW_PAD_BOTTOM_LOGICAL * dpi_scale).round() as i32;
        let pet_y = (win_h - pet_h - pad_bottom).max(0);

        Self {
            dpi,
            dpi_scale,
            win_w,
            win_h,
            pet_x,
            pet_y,
            pet_w,
            pet_h,
        }
    }

    /// 计算角色可视本体 `hitBox` 在窗口内的物理像素矩形。
    fn pet_hit_rect(&self, hit_box: HitBoxRatio) -> PhysRect {
        PhysRect {
            x: self.pet_x + (self.pet_w as f64 * hit_box.x).round() as i32,
            y: self.pet_y + (self.pet_h as f64 * hit_box.y).round() as i32,
            width: (self.pet_w as f64 * hit_box.width).round().max(24.0) as i32,
            height: (self.pet_h as f64 * hit_box.height).round().max(24.0) as i32,
        }
    }
}

/// 32bpp Top-Down 预乘 BGRA 分层画布。
struct LayeredSurface {
    mem_dc: HDC,
    bitmap: HBITMAP,
    old_obj: *mut c_void,
    pixels: *mut u8,
    width: i32,
    height: i32,
}

impl LayeredSurface {
    unsafe fn new(width: i32, height: i32) -> Result<Self, String> {
        let screen_dc = GetDC(null_mut());
        let mem_dc = CreateCompatibleDC(screen_dc);
        ReleaseDC(null_mut(), screen_dc);
        if mem_dc.is_null() {
            return Err("CreateCompatibleDC 失败".into());
        }

        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                biSizeImage: 0,
                biXPelsPerMeter: 0,
                biYPelsPerMeter: 0,
                biClrUsed: 0,
                biClrImportant: 0,
            },
            bmiColors: [RGBQUAD {
                rgbBlue: 0,
                rgbGreen: 0,
                rgbRed: 0,
                rgbReserved: 0,
            }],
        };

        let mut bits: *mut c_void = null_mut();
        let bitmap = CreateDIBSection(mem_dc, &bmi, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        if bitmap.is_null() || bits.is_null() {
            DeleteDC(mem_dc);
            return Err("CreateDIBSection 失败".into());
        }
        let old_obj = SelectObject(mem_dc, bitmap);
        Ok(Self {
            mem_dc,
            bitmap,
            old_obj,
            pixels: bits as *mut u8,
            width,
            height,
        })
    }

    unsafe fn clear(&mut self) {
        let len = (self.width * self.height * 4) as usize;
        std::ptr::write_bytes(self.pixels, 0, len);
    }

    unsafe fn slice_mut(&mut self) -> &mut [u8] {
        std::slice::from_raw_parts_mut(self.pixels, (self.width * self.height * 4) as usize)
    }

    unsafe fn present(&self, hwnd: HWND) {
        let pt_src = POINT { x: 0, y: 0 };
        let size = SIZE {
            cx: self.width,
            cy: self.height,
        };
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 255,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        windows_sys::Win32::UI::WindowsAndMessaging::UpdateLayeredWindow(
            hwnd,
            null_mut(),
            null(),
            &size,
            self.mem_dc,
            &pt_src,
            0 as COLORREF,
            &blend,
            ULW_ALPHA,
        );
    }
}

impl Drop for LayeredSurface {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.mem_dc, self.old_obj);
            DeleteObject(self.bitmap);
            DeleteDC(self.mem_dc);
        }
    }
}

/// 窗口主应用状态（仅在 Win32 UI 线程访问）。
struct PetWindowApp {
    hwnd: HWND,
    skins_dir: PathBuf,
    catalog: SkinCatalog,
    settings: PetSettings,
    host_menu_items: Vec<MenuItemSpec>,
    layout: WindowLayout,
    surface: LayeredSurface,
    player: ActionPlayer,
    cmd_rx: Option<Receiver<HostCommand>>,

    work_state: WorkState,
    auto_sleeping: bool,
    manual_action: Option<ManualAction>,
    transient_slot: Option<TransientSlot>,
    last_action_id: Option<String>,
    current_action_no_mirror: bool,
    current_loop: bool,

    bubble: Option<ActiveBubble>,
    bubble_rect: Option<PhysRect>,
    drag: DragSession,
    drag_tilt_deg: f64,
    inertia_velocity: Option<Velocity2D>,
    inertia_last_step: Instant,
    pulse: PhysicsPulse,
    pulse_started_at: Instant,
    poke_tilt_deg: f64,
    poke_tracker: PokeComboTracker,
    walk: WalkRuntime,

    last_activity_ms: u64,
    next_casual_at: Instant,
    needs_redraw: bool,
    rng_state: u64,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// 根据图层优先级计算 `move_window_to` 应传入的 Win32 Z 序参数。
pub fn resolve_move_z_order(mode: PetLayerMode) -> (HWND, u32) {
    match mode {
        PetLayerMode::Topmost => (HWND_TOPMOST, 0),
        PetLayerMode::Normal => (null_mut(), SWP_NOZORDER),
        PetLayerMode::Bottom => (HWND_BOTTOM, 0),
    }
}

/// 构造内置「图层优先级」右键子菜单。
fn build_layer_menu_item(current: PetLayerMode) -> MenuItemSpec {
    let children = PetLayerMode::ALL
        .iter()
        .map(|mode| MenuItemSpec {
            id: format!("__layer_{}", mode.as_wire()),
            label: if *mode == current {
                format!("✓ {}", mode.label())
            } else {
                mode.label().to_string()
            },
            enabled: true,
            separator: false,
            children: Vec::new(),
            event: None,
            payload: None,
            local_action: Some(crate::protocol::LocalMenuAction {
                cmd: "settings.apply".to_string(),
                payload: serde_json::json!({ "layerMode": mode.as_wire() }),
            }),
        })
        .collect();
    MenuItemSpec {
        id: "__builtin_layer".to_string(),
        label: "图层优先级".to_string(),
        enabled: true,
        separator: false,
        children,
        event: None,
        payload: None,
        local_action: None,
    }
}

/// 按桌宠可视本体（而非整张透明窗口）计算钳制后的窗口坐标与四边碰撞标志。
pub fn clamp_position_for_pet(
    target_x: i32,
    target_y: i32,
    monitor_pos: (i32, i32),
    monitor_size: (i32, i32),
    window_size: (i32, i32),
    pet_phys_rect: Option<(i32, i32, i32, i32)>,
) -> (i32, i32, BoundaryHits) {
    let (min_x, max_x, min_y, max_y) = match pet_phys_rect {
        Some((pad_left, pad_top, pet_w, pet_h)) if pet_w > 0 && pet_h > 0 => {
            let min_x = monitor_pos.0 - pad_left;
            let max_x = (monitor_pos.0 + monitor_size.0 - pad_left - pet_w).max(min_x);
            let min_y = monitor_pos.1 - pad_top;
            let max_y = (monitor_pos.1 + monitor_size.1 - pad_top - pet_h).max(min_y);
            (min_x, max_x, min_y, max_y)
        }
        _ => {
            let min_x = monitor_pos.0;
            let min_y = monitor_pos.1;
            let max_x = (monitor_pos.0 + monitor_size.0 - window_size.0).max(min_x);
            let max_y = (monitor_pos.1 + monitor_size.1 - window_size.1).max(min_y);
            (min_x, max_x, min_y, max_y)
        }
    };

    let mut x = target_x;
    let mut y = target_y;
    let mut hits = BoundaryHits::default();

    if x <= min_x {
        x = min_x;
        hits.hit_left = true;
    } else if x >= max_x {
        x = max_x;
        hits.hit_right = true;
    }
    if y <= min_y {
        y = min_y;
        hits.hit_top = true;
    } else if y >= max_y {
        y = max_y;
        hits.hit_bottom = true;
    }
    (x, y, hits)
}

unsafe fn query_monitor_info_from_handle(
    hmon: HMONITOR,
) -> Option<(String, (i32, i32), (i32, i32))> {
    if hmon.is_null() {
        return None;
    }
    let mut info: MONITORINFOEXW = std::mem::zeroed();
    info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
    if GetMonitorInfoW(hmon, &mut info as *mut MONITORINFOEXW as *mut _) == 0 {
        return None;
    }
    let rc = info.monitorInfo.rcMonitor;
    let name_len = info
        .szDevice
        .iter()
        .position(|&c| c == 0)
        .unwrap_or(info.szDevice.len());
    let name = String::from_utf16_lossy(&info.szDevice[..name_len]);
    Some((
        name,
        (rc.left, rc.top),
        (rc.right - rc.left, rc.bottom - rc.top),
    ))
}

unsafe fn query_monitor_info(hwnd: HWND) -> Option<(String, (i32, i32), (i32, i32))> {
    query_monitor_info_from_handle(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST))
}

unsafe fn query_monitor_info_at_point(
    x: i32,
    y: i32,
) -> Option<(String, (i32, i32), (i32, i32))> {
    query_monitor_info_from_handle(MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST))
}

unsafe fn window_pos(hwnd: HWND) -> (i32, i32, i32, i32) {
    let mut rc = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    GetWindowRect(hwnd, &mut rc);
    (rc.left, rc.top, rc.right - rc.left, rc.bottom - rc.top)
}

impl PetWindowApp {
    fn next_rand(&mut self) -> f64 {
        // 轻量 xorshift64，无额外 rand 依赖
        let mut x = self.rng_state;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.rng_state = x;
        ((x & 0xFFFF_FFFF) as f64) / (u32::MAX as f64 + 1.0)
    }

    fn active_skin(&self) -> Option<&SkinCatalogItem> {
        self.catalog.resolve_skin(&self.settings.skin_id)
    }

    fn active_hit_rect(&self) -> PhysRect {
        let hit_box = self
            .active_skin()
            .map(|s| s.hit_box)
            .unwrap_or_default();
        self.layout.pet_hit_rect(hit_box)
    }

    fn move_window_to(&self, target_x: i32, target_y: i32, confine: bool) -> MoveWindowResult {
        unsafe {
            let mut x = target_x;
            let mut y = target_y;
            let mut monitor_name = None;
            let mut hits = BoundaryHits::default();

            // 按目标窗口中心点查找最近可见显示器，确保副屏断开后旧坐标也能回拉到主屏内。
            let center_x = target_x + self.layout.win_w / 2;
            let center_y = target_y + self.layout.win_h / 2;
            if let Some((name, m_pos, m_size)) = query_monitor_info_at_point(center_x, center_y)
                .or_else(|| query_monitor_info(self.hwnd))
            {
                monitor_name = Some(name);
                if confine {
                    let hit_rect = self.active_hit_rect();
                    let clamped = clamp_position_for_pet(
                        x,
                        y,
                        m_pos,
                        m_size,
                        (self.layout.win_w, self.layout.win_h),
                        Some((hit_rect.x, hit_rect.y, hit_rect.width, hit_rect.height)),
                    );
                    x = clamped.0;
                    y = clamped.1;
                    hits = clamped.2;
                }
            }

            let (z_order, z_flags) = resolve_move_z_order(self.settings.layer_mode);
            SetWindowPos(
                self.hwnd,
                z_order,
                x,
                y,
                0,
                0,
                SWP_NOSIZE | SWP_NOACTIVATE | z_flags,
            );

            MoveWindowResult {
                x,
                y,
                monitor: monitor_name,
                hits,
            }
        }
    }

    /// 热生效当前图层优先级（Bottom 模式先解除 TOPMOST 再沉底，避免滞留在置顶层底部）。
    fn apply_layer_mode(&self) {
        unsafe {
            let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
            match self.settings.layer_mode {
                PetLayerMode::Topmost => {
                    SetWindowPos(self.hwnd, HWND_TOPMOST, 0, 0, 0, 0, flags);
                }
                PetLayerMode::Normal => {
                    SetWindowPos(self.hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, flags);
                }
                PetLayerMode::Bottom => {
                    SetWindowPos(self.hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, flags);
                    SetWindowPos(self.hwnd, HWND_BOTTOM, 0, 0, 0, 0, flags);
                }
            }
        }
    }

    fn report_position(&self) {
        unsafe {
            let (x, y, _, _) = window_pos(self.hwnd);
            let monitor = query_monitor_info(self.hwnd).map(|(n, _, _)| n);
            emit_event(&PetEvent::PositionChanged { x, y, monitor });
        }
    }

    fn mark_activity(&mut self, emit_wake: bool) {
        self.last_activity_ms = now_epoch_ms();
        if self.auto_sleeping {
            self.auto_sleeping = false;
            if emit_wake {
                emit_event(&PetEvent::Interaction {
                    kind: "wake_up".to_string(),
                });
            }
            self.sync_playback();
        }
    }

    fn trigger_pulse(&mut self, pulse: PhysicsPulse, tilt_deg: f64) {
        self.pulse = pulse;
        self.poke_tilt_deg = tilt_deg;
        self.pulse_started_at = Instant::now();
        self.needs_redraw = true;
    }

    fn schedule_next_casual(&mut self) {
        let r = self.next_rand();
        let delay = 22_000 + (r * 20_000.0) as u64;
        self.next_casual_at = Instant::now() + Duration::from_millis(delay);
    }

    fn schedule_next_walk(&mut self) {
        let r = self.next_rand();
        self.walk.next_start_at = Instant::now() + Duration::from_millis(next_walk_idle_delay_ms(r));
    }

    fn stop_walk(&mut self, report_pos: bool) {
        if self.walk.active {
            self.walk.active = false;
            self.schedule_next_walk();
            emit_event(&PetEvent::Interaction {
                kind: "walk_end".to_string(),
            });
            if report_pos {
                self.report_position();
            }
            self.sync_playback();
        }
    }

    fn rebuild_layout_and_surface(&mut self, dpi: u32) {
        let (bw, bh) = self
            .active_skin()
            .map(|s| (s.base_size.width, s.base_size.height))
            .unwrap_or((462, 260));
        let next_layout = WindowLayout::compute(bw, bh, self.settings.scale, dpi);
        if next_layout.win_w == self.layout.win_w
            && next_layout.win_h == self.layout.win_h
            && next_layout.dpi == self.layout.dpi
        {
            self.layout = next_layout;
            return;
        }
        unsafe {
            if let Ok(next_surface) = LayeredSurface::new(next_layout.win_w, next_layout.win_h) {
                self.layout = next_layout;
                self.surface = next_surface;
                SetWindowPos(
                    self.hwnd,
                    null_mut(),
                    0,
                    0,
                    next_layout.win_w,
                    next_layout.win_h,
                    SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
                );
                self.needs_redraw = true;
            }
        }
    }

    fn sync_playback(&mut self) {
        let rng = self.next_rand();
        let Some(skin) = self.active_skin().cloned() else {
            return;
        };
        let snapshot = StateSnapshot {
            skin: &skin,
            dragging: self.drag.active && self.drag.moved,
            work_state: self.work_state,
            walking: self.walk.active,
            auto_sleeping: self.auto_sleeping,
            manual_action: self.manual_action.as_ref(),
            transient_slot: self.transient_slot,
            last_action_id: self.last_action_id.as_deref(),
        };
        let Some(choice) = decide_playback(&snapshot, rng) else {
            return;
        };
        let key = format!("{}/{}", skin.id, choice.action.file);
        let full_path = skin.dir.join(&choice.action.file);
        self.last_action_id = Some(choice.action.id.clone());
        self.current_action_no_mirror = choice.action.no_mirror;
        self.current_loop = choice.loop_play;
        if let Err(err) = self.player.load(
            &key,
            &full_path,
            &choice.action.media_type,
            choice.action.sheet,
            choice.loop_play,
            &skin.bubble_theme.accent,
        ) {
            emit_event(&PetEvent::Error {
                code: "MEDIA_LOAD_FAILED".to_string(),
                message: err,
                fatal: false,
            });
        } else {
            self.player.set_loop(choice.loop_play);
            self.needs_redraw = true;
        }
    }

    fn resolve_meme_image(&self, meme_ref: &str) -> Option<BgraImage> {
        let skin = self.active_skin()?;
        let matched = skin
            .memes
            .iter()
            .find(|m| m.id == meme_ref || m.label == meme_ref || m.file == meme_ref)?;
        let path = skin.dir.join(&matched.file);
        BgraImage::load(&path, &skin.bubble_theme.accent).ok()
    }

    fn handle_host_command(&mut self, cmd: HostCommand) {
        match cmd {
            HostCommand::Shutdown {} => unsafe {
                DestroyWindow(self.hwnd);
            },
            HostCommand::BubbleShow {
                text,
                meme,
                duration_ms,
                ..
            } => {
                self.mark_activity(true);
                self.stop_walk(false);
                let dur = duration_ms.unwrap_or(6_000).clamp(1_500, 30_000);
                let meme_img = meme.as_deref().and_then(|m| self.resolve_meme_image(m));
                self.bubble = Some(ActiveBubble {
                    text,
                    meme: meme_img,
                    expires_at: Instant::now() + Duration::from_millis(dur),
                });
                self.transient_slot = Some(TransientSlot::Notify);
                self.sync_playback();
                self.needs_redraw = true;
            }
            HostCommand::StateSet { state, .. } => {
                let next = WorkState::from_wire(&state);
                self.mark_activity(next != WorkState::Sleep);
                self.stop_walk(false);
                self.manual_action = None;
                self.transient_slot = None;
                self.work_state = next;
                self.sync_playback();
            }
            HostCommand::ActionPlay {
                action_id,
                loop_play,
                ..
            } => {
                self.mark_activity(true);
                self.stop_walk(false);
                self.transient_slot = None;
                self.manual_action = Some(ManualAction {
                    action_id,
                    loop_play,
                });
                self.sync_playback();
            }
            HostCommand::MenuSet { items } => {
                self.host_menu_items = items;
            }
            HostCommand::SkinsRefresh {} => match scan_skins_dir(&self.skins_dir) {
                Ok(next) => {
                    let snapshot = next.skins.clone();
                    self.catalog = next;
                    emit_event(&PetEvent::SkinsUpdated { skins: snapshot });
                    self.sync_playback();
                }
                Err(err) => {
                    emit_event(&PetEvent::Error {
                        code: err.code.to_string(),
                        message: err.message,
                        fatal: false,
                    });
                }
            },
            HostCommand::SettingsApply(patch) => {
                let prev_skin = self.settings.skin_id.clone();
                let prev_scale = self.settings.scale;
                let prev_layer = self.settings.layer_mode;
                let has_pos_patch = patch.position.is_some();
                self.settings.apply_patch(patch);

                if self.settings.layer_mode != prev_layer {
                    self.apply_layer_mode();
                }

                if let Some(skin) = self.catalog.resolve_skin(&self.settings.skin_id) {
                    let next_id = skin.id.clone();
                    let provider = skin.provider.clone();
                    let actions = skin.actions.clone();
                    self.settings.skin_id = next_id.clone();
                    if next_id != prev_skin {
                        emit_event(&PetEvent::SkinChanged {
                            skin_id: next_id,
                            provider,
                            actions,
                        });
                        self.rebuild_layout_and_surface(self.layout.dpi);
                        self.sync_playback();
                    } else if (self.settings.scale - prev_scale).abs() > 0.001 {
                        self.rebuild_layout_and_surface(self.layout.dpi);
                    }
                }

                if !self.settings.walk_enabled || self.settings.locked {
                    self.stop_walk(false);
                }
                if self.settings.sleep_after_minutes == 0 && self.auto_sleeping {
                    self.auto_sleeping = false;
                    emit_event(&PetEvent::Interaction {
                        kind: "wake_up".to_string(),
                    });
                    self.sync_playback();
                }

                if has_pos_patch {
                    if let PetPosition {
                        x: Some(px),
                        y: Some(py),
                        ..
                    } = self.settings.position
                    {
                        let moved = self.move_window_to(px, py, self.settings.confine_to_screen);
                        if moved.x != px || moved.y != py {
                            self.report_position();
                        }
                    }
                }
                self.needs_redraw = true;
            }
        }
    }

    fn drain_commands(&mut self) {
        let mut pending = Vec::new();
        if let Some(rx) = &self.cmd_rx {
            while let Ok(cmd) = rx.try_recv() {
                pending.push(cmd);
            }
        }
        for cmd in pending {
            self.handle_host_command(cmd);
        }
    }

    fn build_merged_menu_items(&self) -> Vec<MenuItemSpec> {
        let mut items = self.host_menu_items.clone();

        if self.catalog.skins.len() > 1 {
            if !items.is_empty() {
                items.push(MenuItemSpec {
                    id: "__sep_skins".to_string(),
                    label: String::new(),
                    enabled: true,
                    separator: true,
                    children: Vec::new(),
                    event: None,
                    payload: None,
                    local_action: None,
                });
            }
            let active_id = self.active_skin().map(|s| s.id.as_str()).unwrap_or("");
            let children = self
                .catalog
                .skins
                .iter()
                .map(|skin| MenuItemSpec {
                    id: format!("__skin_{}", skin.id),
                    label: if skin.id == active_id {
                        format!("✓ {}", skin.name)
                    } else {
                        skin.name.clone()
                    },
                    enabled: true,
                    separator: false,
                    children: Vec::new(),
                    event: None,
                    payload: None,
                    local_action: Some(crate::protocol::LocalMenuAction {
                        cmd: "settings.apply".to_string(),
                        payload: serde_json::json!({ "skinId": skin.id }),
                    }),
                })
                .collect();
            items.push(MenuItemSpec {
                id: "__builtin_skins".to_string(),
                label: "切换形象".to_string(),
                enabled: true,
                separator: false,
                children,
                event: None,
                payload: None,
                local_action: None,
            });
        }

        if let Some(skin) = self.active_skin() {
            if skin.actions.len() > 1 {
                let category_children = if skin.actions.len() > 16 && !skin.categories.is_empty() {
                    let by_id: HashMap<&str, &crate::skins::ActionItem> =
                        skin.actions.iter().map(|a| (a.id.as_str(), a)).collect();
                    let by_label: HashMap<&str, &crate::skins::ActionItem> =
                        skin.actions.iter().map(|a| (a.label.as_str(), a)).collect();
                    let mut grouped = HashSet::new();
                    let mut groups: Vec<MenuItemSpec> = Vec::new();
                    let sorted_cats: BTreeMap<_, _> = skin.categories.iter().collect();

                    for (cat_name, refs) in sorted_cats {
                        let mut children = Vec::new();
                        for r in refs {
                            let Some(act) = by_id
                                .get(r.as_str())
                                .or_else(|| by_label.get(r.as_str()))
                                .copied()
                            else {
                                continue;
                            };
                            if !grouped.insert(act.id.as_str()) {
                                continue;
                            }
                            children.push(MenuItemSpec {
                                id: format!("__act_{}", act.id),
                                label: act.label.clone(),
                                enabled: true,
                                separator: false,
                                children: Vec::new(),
                                event: None,
                                payload: None,
                                local_action: Some(crate::protocol::LocalMenuAction {
                                    cmd: "action.play".to_string(),
                                    payload: serde_json::json!({ "actionId": act.id, "loop": false }),
                                }),
                            });
                        }
                        if !children.is_empty() {
                            groups.push(MenuItemSpec {
                                id: format!("__cat_{cat_name}"),
                                label: format!("{cat_name} ({})", children.len()),
                                enabled: true,
                                separator: false,
                                children,
                                event: None,
                                payload: None,
                                local_action: None,
                            });
                        }
                    }

                    let others: Vec<MenuItemSpec> = skin
                        .actions
                        .iter()
                        .filter(|a| !grouped.contains(a.id.as_str()))
                        .map(|act| MenuItemSpec {
                            id: format!("__act_{}", act.id),
                            label: act.label.clone(),
                            enabled: true,
                            separator: false,
                            children: Vec::new(),
                            event: None,
                            payload: None,
                            local_action: Some(crate::protocol::LocalMenuAction {
                                cmd: "action.play".to_string(),
                                payload: serde_json::json!({ "actionId": act.id, "loop": false }),
                            }),
                        })
                        .collect();
                    if !others.is_empty() {
                        groups.push(MenuItemSpec {
                            id: "__cat_other".to_string(),
                            label: format!("其他 ({})", others.len()),
                            enabled: true,
                            separator: false,
                            children: others,
                            event: None,
                            payload: None,
                            local_action: None,
                        });
                    }
                    groups
                } else {
                    skin.actions
                        .iter()
                        .map(|act| MenuItemSpec {
                            id: format!("__act_{}", act.id),
                            label: act.label.clone(),
                            enabled: true,
                            separator: false,
                            children: Vec::new(),
                            event: None,
                            payload: None,
                            local_action: Some(crate::protocol::LocalMenuAction {
                                cmd: "action.play".to_string(),
                                payload: serde_json::json!({ "actionId": act.id, "loop": false }),
                            }),
                        })
                        .collect()
                };

                items.push(MenuItemSpec {
                    id: "__builtin_actions".to_string(),
                    label: format!("表演动作 ({})", skin.actions.len()),
                    enabled: true,
                    separator: false,
                    children: category_children,
                    event: None,
                    payload: None,
                    local_action: None,
                });
            }
        }

        if !items.is_empty() {
            items.push(MenuItemSpec {
                id: "__sep_layer".to_string(),
                label: String::new(),
                enabled: true,
                separator: true,
                children: Vec::new(),
                event: None,
                payload: None,
                local_action: None,
            });
        }
        items.push(build_layer_menu_item(self.settings.layer_mode));

        items
    }

    fn popup_context_menu_prepare(&self) -> (Vec<MenuItemSpec>, HWND) {
        (self.build_merged_menu_items(), self.hwnd)
    }

    fn execute_menu_item(&mut self, item: MenuItemSpec) {
        self.mark_activity(true);

        if let Some(local) = &item.local_action {
            match local.cmd.as_str() {
                "action.play" => {
                    if let Some(action_id) = local.payload.get("actionId").and_then(|v| v.as_str())
                    {
                        self.stop_walk(false);
                        self.transient_slot = None;
                        self.manual_action = Some(ManualAction {
                            action_id: action_id.to_string(),
                            loop_play: local.payload.get("loop").and_then(|v| v.as_bool()),
                        });
                        self.sync_playback();
                    }
                }
                "settings.apply" => {
                    if let Some(raw_mode) =
                        local.payload.get("layerMode").and_then(|v| v.as_str())
                    {
                        if let Some(next_mode) = PetLayerMode::from_wire(raw_mode) {
                            if next_mode != self.settings.layer_mode {
                                self.settings.layer_mode = next_mode;
                                self.apply_layer_mode();
                                emit_event(&PetEvent::SettingsChanged {
                                    layer_mode: Some(next_mode),
                                });
                            }
                        }
                    }
                    if let Some(skin_id) = local.payload.get("skinId").and_then(|v| v.as_str()) {
                        let prev = self.settings.skin_id.clone();
                        if let Some(skin) = self.catalog.resolve_skin(skin_id) {
                            let next_id = skin.id.clone();
                            let provider = skin.provider.clone();
                            let actions = skin.actions.clone();
                            self.settings.skin_id = next_id.clone();
                            if next_id != prev {
                                emit_event(&PetEvent::SkinChanged {
                                    skin_id: next_id,
                                    provider,
                                    actions,
                                });
                                self.rebuild_layout_and_surface(self.layout.dpi);
                                self.sync_playback();
                            }
                        }
                    }
                }
                _ => {}
            }
        }

        if let Some(event_name) = &item.event {
            emit_event(&PetEvent::Custom {
                name: event_name.clone(),
                source: "menu".to_string(),
                item_id: Some(item.id),
                payload: item.payload,
            });
        } else if !item.id.starts_with("__") {
            emit_event(&PetEvent::MenuClick {
                item_id: item.id,
                label: item.label,
                payload: item.payload,
            });
        }
    }

    fn current_transform(&self) -> (VisualTransform, bool) {
        let mut animating = false;
        let mut scale_x = 1.0;
        let mut scale_y = 1.0;
        let mut tilt_deg = 0.0;
        let mut offset_y_px = 0.0;

        if self.drag.active && self.drag.moved {
            scale_x = 1.03;
            scale_y = 1.03;
            tilt_deg = self.drag_tilt_deg;
            animating = true;
        } else if self.pulse != PhysicsPulse::None {
            let dur_ms = match self.pulse {
                PhysicsPulse::Poke => 280.0,
                PhysicsPulse::Combo => 360.0,
                PhysicsPulse::Land => 320.0,
                PhysicsPulse::None => 1.0,
            };
            let t = self.pulse_started_at.elapsed().as_secs_f64() * 1000.0 / dur_ms;
            if t < 1.0 {
                let sampled = sample_pulse_transform(self.pulse, t, self.poke_tilt_deg);
                scale_x = sampled.0;
                scale_y = sampled.1;
                tilt_deg = sampled.2;
                offset_y_px = sampled.3 * self.layout.dpi_scale;
                animating = true;
            }
        }

        let flip_x = self.walk.active
            && self.walk.direction == WalkDirection::Left
            && !self.current_action_no_mirror;

        (
            VisualTransform {
                flip_x,
                scale_x,
                scale_y,
                tilt_deg,
                offset_y_px,
            },
            animating,
        )
    }

    fn on_tick(&mut self) {
        let now = Instant::now();
        let now_ms = now_epoch_ms();

        // 1. 气泡定时消失
        if let Some(b) = &self.bubble {
            if now >= b.expires_at {
                self.bubble = None;
                self.bubble_rect = None;
                self.needs_redraw = true;
            }
        }

        // 2. 物理脉冲到期清理
        if self.pulse != PhysicsPulse::None {
            let dur_ms = match self.pulse {
                PhysicsPulse::Poke => 280,
                PhysicsPulse::Combo => 360,
                PhysicsPulse::Land => 320,
                PhysicsPulse::None => 0,
            };
            if self.pulse_started_at.elapsed() >= Duration::from_millis(dur_ms) {
                self.pulse = PhysicsPulse::None;
                self.needs_redraw = true;
            } else {
                self.needs_redraw = true;
            }
        }

        // 3. 松手惯性滑行与撞边反弹
        if let Some(vel) = self.inertia_velocity {
            if now.duration_since(self.inertia_last_step) >= Duration::from_millis(16) {
                self.inertia_last_step = now;
                let (cx, cy, _, _) = unsafe { window_pos(self.hwnd) };
                let dx = vel.vx.round() as i32;
                let dy = vel.vy.round() as i32;
                let moved = self.move_window_to(cx + dx, cy + dy, self.settings.confine_to_screen);
                let stepped = step_throw_inertia(vel, moved.hits);
                if stepped.bounced {
                    self.trigger_pulse(PhysicsPulse::Poke, if stepped.next.vx >= 0.0 { 6.0 } else { -6.0 });
                }
                if stepped.active {
                    self.inertia_velocity = Some(stepped.next);
                } else {
                    self.inertia_velocity = None;
                    self.trigger_pulse(PhysicsPulse::Land, 0.0);
                    self.report_position();
                }
            }
        }

        // 4. 定时自动睡眠
        let is_dragging = self.drag.active && self.drag.moved;
        if self.settings.sleep_after_minutes > 0
            && self.work_state == WorkState::Idle
            && !is_dragging
            && self.manual_action.is_none()
            && !self.auto_sleeping
        {
            if let Some(0) = remaining_ms_until_sleep(
                self.settings.sleep_after_minutes,
                self.last_activity_ms,
                now_ms,
            ) {
                self.stop_walk(false);
                self.transient_slot = None;
                self.auto_sleeping = true;
                emit_event(&PetEvent::Interaction {
                    kind: "sleep_start".to_string(),
                });
                self.sync_playback();
            }
        }

        // 5. 桌面自主散步
        let can_walk = self.settings.walk_enabled
            && !self.settings.locked
            && self.work_state == WorkState::Idle
            && !is_dragging
            && !self.auto_sleeping
            && self.manual_action.is_none()
            && self.transient_slot.is_none()
            && self.inertia_velocity.is_none();
        if self.walk.active {
            if !can_walk {
                self.stop_walk(false);
            } else if now >= self.walk.end_at {
                self.stop_walk(true);
            } else if now.duration_since(self.walk.last_step_at) >= Duration::from_millis(50) {
                self.walk.last_step_at = now;
                let (cx, cy, _, _) = unsafe { window_pos(self.hwnd) };
                let step = (self.walk.step_px as f64 * self.layout.dpi_scale).round() as i32;
                let dx = self.walk.direction.sign() * step.max(1);
                let moved = self.move_window_to(cx + dx, cy, self.settings.confine_to_screen);
                let (next_dir, turned) =
                    resolve_walk_direction_after_step(self.walk.direction, moved.hits);
                if turned {
                    self.walk.direction = next_dir;
                    if self
                        .active_skin()
                        .and_then(|s| s.slots.get("turn"))
                        .map_or(false, |v| !v.is_empty())
                    {
                        self.transient_slot = Some(TransientSlot::Turn);
                        self.sync_playback();
                    } else {
                        self.needs_redraw = true;
                    }
                }
            }
        } else if can_walk && now >= self.walk.next_start_at {
            let r = self.next_rand();
            let plan = create_walk_plan(None, r);
            self.walk.active = true;
            self.walk.direction = plan.direction;
            self.walk.step_px = plan.step_px;
            self.walk.end_at = now + Duration::from_millis(plan.duration_ms);
            self.walk.last_step_at = now;
            emit_event(&PetEvent::Interaction {
                kind: "walk_start".to_string(),
            });
            self.sync_playback();
        }

        // 6. 空闲随机休闲动作
        if self.settings.casual_enabled
            && self.work_state == WorkState::Idle
            && !is_dragging
            && !self.walk.active
            && !self.auto_sleeping
            && self.manual_action.is_none()
            && self.transient_slot.is_none()
            && now >= self.next_casual_at
        {
            self.schedule_next_casual();
            if self
                .active_skin()
                .and_then(|s| s.slots.get("casual"))
                .map_or(false, |v| !v.is_empty())
            {
                self.transient_slot = Some(TransientSlot::Casual);
                self.sync_playback();
            }
        }

        // 7. 推进媒体帧解码
        let (frame_updated, ended) = self.player.tick();
        if let Some(err) = self.player.take_error() {
            emit_event(&PetEvent::Error {
                code: "MEDIA_LOAD_FAILED".to_string(),
                message: err,
                fatal: false,
            });
        }
        if ended {
            if self.manual_action.is_some() && !self.current_loop {
                self.manual_action = None;
            }
            if self.transient_slot.is_some() {
                self.transient_slot = None;
            }
            if self.work_state == WorkState::Error {
                self.work_state = WorkState::Idle;
            }
            self.sync_playback();
        }

        if frame_updated || self.needs_redraw {
            self.render();
        }
    }

    fn render(&mut self) {
        let (transform, animating) = self.current_transform();
        self.needs_redraw = animating;

        unsafe {
            self.surface.clear();
            let dst_w = self.layout.win_w as usize;
            let dst_h = self.layout.win_h as usize;

            self.player.blit_to_surface(
                self.surface.slice_mut(),
                dst_w,
                dst_h,
                self.layout.pet_x,
                self.layout.pet_y,
                self.layout.pet_w as usize,
                self.layout.pet_h as usize,
                transform,
            );

            self.bubble_rect = if let (Some(bubble), Some(skin)) = (&self.bubble, self.active_skin())
            {
                let anchor_y = (self.active_hit_rect().y
                    - (6.0 * self.layout.dpi_scale).round() as i32)
                    .max(60);
                draw_bubble(
                    self.surface.pixels,
                    self.layout.win_w,
                    self.layout.win_h,
                    self.layout.dpi_scale,
                    anchor_y,
                    &bubble.text,
                    bubble.meme.as_ref(),
                    &skin.bubble_theme,
                )
            } else {
                None
            };

            self.surface.present(self.hwnd);
        }
    }
}

unsafe fn append_menu_items(
    parent: *mut c_void,
    items: &[MenuItemSpec],
    next_id: &mut usize,
    index: &mut HashMap<usize, MenuItemSpec>,
) {
    for item in items {
        if item.separator {
            AppendMenuW(parent, MF_SEPARATOR, 0, null());
        } else if !item.children.is_empty() {
            let sub = CreatePopupMenu();
            if !sub.is_null() {
                append_menu_items(sub, &item.children, next_id, index);
                let label = to_wide(&item.label);
                AppendMenuW(parent, MF_POPUP, sub as usize, label.as_ptr());
            }
        } else {
            let id = *next_id;
            *next_id += 1;
            let flags = MF_STRING | if item.enabled { 0 } else { MF_GRAYED };
            let label = to_wide(&item.label);
            AppendMenuW(parent, flags, id, label.as_ptr());
            index.insert(id, item.clone());
        }
    }
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_NCHITTEST => {
            let sx = (lparam & 0xFFFF) as i16 as i32;
            let sy = ((lparam >> 16) & 0xFFFF) as i16 as i32;
            let mut pt = POINT { x: sx, y: sy };
            ScreenToClient(hwnd, &mut pt);
            let inside = APP_STATE.with(|cell| {
                let Ok(borrow) = cell.try_borrow() else {
                    return false;
                };
                let Some(app) = borrow.as_ref() else {
                    return false;
                };
                if app.drag.active {
                    return true;
                }
                if app
                    .bubble_rect
                    .map_or(false, |r| r.contains(pt.x, pt.y))
                {
                    return true;
                }
                app.active_hit_rect().contains(pt.x, pt.y)
            });
            return if inside { HTCLIENT as isize } else { HTTRANSPARENT as isize };
        }
        WM_LBUTTONDOWN => {
            let mut pt_screen = POINT { x: 0, y: 0 };
            GetCursorPos(&mut pt_screen);
            let local_x = (lparam & 0xFFFF) as i16 as i32;
            APP_STATE.with(|cell| {
                if let Ok(mut borrow) = cell.try_borrow_mut() {
                    if let Some(app) = borrow.as_mut() {
                        app.mark_activity(true);
                        app.inertia_velocity = None;
                        app.drag = DragSession {
                            active: true,
                            moved: false,
                            allow_move: !app.settings.locked,
                            down_screen_x: pt_screen.x,
                            down_screen_y: pt_screen.y,
                            last_screen_x: pt_screen.x,
                            last_screen_y: pt_screen.y,
                            down_local_x: local_x,
                            vx: 0.0,
                            vy: 0.0,
                        };
                    }
                }
            });
            SetCapture(hwnd);
            0
        }
        WM_MOUSEMOVE => {
            let mut pt = POINT { x: 0, y: 0 };
            GetCursorPos(&mut pt);
            APP_STATE.with(|cell| {
                if let Ok(mut borrow) = cell.try_borrow_mut() {
                    if let Some(app) = borrow.as_mut() {
                        if !app.drag.active || !app.drag.allow_move {
                            return;
                        }
                        let dx = pt.x - app.drag.last_screen_x;
                        let dy = pt.y - app.drag.last_screen_y;
                        if dx == 0 && dy == 0 {
                            return;
                        }
                        if !app.drag.moved {
                            let total_dist = (pt.x - app.drag.down_screen_x)
                                .abs()
                                .max((pt.y - app.drag.down_screen_y).abs());
                            if total_dist < 3 {
                                return;
                            }
                            app.drag.moved = true;
                            app.stop_walk(false);
                            emit_event(&PetEvent::Interaction {
                                kind: "drag_start".to_string(),
                            });
                            app.sync_playback();
                        }
                        app.drag.last_screen_x = pt.x;
                        app.drag.last_screen_y = pt.y;
                        app.drag.vx = app.drag.vx * 0.55 + dx as f64 * 0.45;
                        app.drag.vy = app.drag.vy * 0.55 + dy as f64 * 0.45;
                        app.drag_tilt_deg = compute_drag_tilt_deg(app.drag.vx);

                        let (cx, cy, _, _) = window_pos(hwnd);
                        app.move_window_to(cx + dx, cy + dy, app.settings.confine_to_screen);
                        app.needs_redraw = true;
                    }
                }
            });
            0
        }
        WM_LBUTTONUP => {
            ReleaseCapture();
            let local_x = (lparam & 0xFFFF) as i16 as i32;
            let local_y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
            APP_STATE.with(|cell| {
                if let Ok(mut borrow) = cell.try_borrow_mut() {
                    if let Some(app) = borrow.as_mut() {
                        if !app.drag.active {
                            return;
                        }
                        let was_moved = app.drag.moved;
                        let vel = Velocity2D {
                            vx: app.drag.vx,
                            vy: app.drag.vy,
                        };
                        let down_local_x = app.drag.down_local_x;
                        app.drag = DragSession::default();
                        app.drag_tilt_deg = 0.0;

                        if was_moved {
                            emit_event(&PetEvent::Interaction {
                                kind: "drag_end".to_string(),
                            });
                            app.sync_playback();
                            if should_start_throw_inertia(vel) {
                                app.inertia_velocity = Some(vel);
                                app.inertia_last_step = Instant::now();
                            } else {
                                app.trigger_pulse(PhysicsPulse::Land, 0.0);
                                app.report_position();
                            }
                        } else if app
                            .bubble_rect
                            .map_or(false, |r| r.contains(local_x, local_y))
                        {
                            app.bubble = None;
                            app.bubble_rect = None;
                            app.needs_redraw = true;
                        } else {
                            let hit = app.active_hit_rect();
                            let norm_x = if hit.width > 0 {
                                ((down_local_x - hit.x) as f64 / hit.width as f64) * 2.0 - 1.0
                            } else {
                                0.0
                            };
                            let poke = app.poke_tracker.record(now_epoch_ms(), norm_x);
                            app.trigger_pulse(
                                if poke.is_combo {
                                    PhysicsPulse::Combo
                                } else {
                                    PhysicsPulse::Poke
                                },
                                poke.tilt_deg,
                            );
                            app.stop_walk(false);
                            app.transient_slot = Some(TransientSlot::Click);
                            emit_event(&PetEvent::Interaction {
                                kind: if poke.is_combo {
                                    "poke_combo".to_string()
                                } else {
                                    "click".to_string()
                                },
                            });
                            app.sync_playback();
                        }
                    }
                }
            });
            0
        }
        WM_LBUTTONDBLCLK => {
            APP_STATE.with(|cell| {
                if let Ok(mut borrow) = cell.try_borrow_mut() {
                    if let Some(app) = borrow.as_mut() {
                        app.mark_activity(true);
                        app.trigger_pulse(PhysicsPulse::Combo, 8.0);
                        emit_event(&PetEvent::Interaction {
                            kind: "double_click".to_string(),
                        });
                    }
                }
            });
            0
        }
        WM_RBUTTONUP => {
            // 先取出菜单快照并立即释放 RefCell 借用，再进入 TrackPopupMenuEx 模态循环，
            // 防止嵌套派发的 WM_TIMER / WM_NCHITTEST 触发重入借用 panic。
            let prepared = APP_STATE.with(|cell| {
                let Ok(mut borrow) = cell.try_borrow_mut() else {
                    return None;
                };
                let app = borrow.as_mut()?;
                app.mark_activity(true);
                Some(app.popup_context_menu_prepare())
            });
            if let Some((items, menu_hwnd)) = prepared {
                if !items.is_empty() {
                    let mut index: HashMap<usize, MenuItemSpec> = HashMap::new();
                    let mut next_id = 100usize;
                    let menu = CreatePopupMenu();
                    if !menu.is_null() {
                        append_menu_items(menu, &items, &mut next_id, &mut index);
                        let mut pt = POINT { x: 0, y: 0 };
                        GetCursorPos(&mut pt);
                        SetForegroundWindow(menu_hwnd);
                        let cmd = TrackPopupMenuEx(
                            menu,
                            TPM_LEFTALIGN | TPM_TOPALIGN | TPM_RETURNCMD,
                            pt.x,
                            pt.y,
                            menu_hwnd,
                            null(),
                        );
                        DestroyMenu(menu);

                        if cmd > 0 {
                            if let Some(selected) = index.get(&(cmd as usize)).cloned() {
                                APP_STATE.with(|cell| {
                                    if let Ok(mut borrow) = cell.try_borrow_mut() {
                                        if let Some(app) = borrow.as_mut() {
                                            app.execute_menu_item(selected);
                                        }
                                    }
                                });
                            }
                        }
                        // 右键菜单聚焦后兜底保持底层模式沉底
                        APP_STATE.with(|cell| {
                            if let Ok(borrow) = cell.try_borrow() {
                                if let Some(app) = borrow.as_ref() {
                                    if app.settings.layer_mode == PetLayerMode::Bottom {
                                        app.apply_layer_mode();
                                    }
                                }
                            }
                        });
                    }
                }
            }
            0
        }
        WM_WINDOWPOSCHANGING => {
            if lparam != 0 {
                let keep_bottom = APP_STATE.with(|cell| {
                    let Ok(borrow) = cell.try_borrow() else {
                        return false;
                    };
                    borrow
                        .as_ref()
                        .map_or(false, |app| app.settings.layer_mode == PetLayerMode::Bottom)
                });
                if keep_bottom {
                    let wp = lparam as *mut WINDOWPOS;
                    (*wp).hwndInsertAfter = HWND_BOTTOM;
                    (*wp).flags &= !SWP_NOZORDER;
                }
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        WM_DPICHANGED => {
            let new_dpi = (wparam & 0xFFFF) as u32;
            APP_STATE.with(|cell| {
                if let Ok(mut borrow) = cell.try_borrow_mut() {
                    if let Some(app) = borrow.as_mut() {
                        app.rebuild_layout_and_surface(new_dpi.max(48));
                    }
                }
            });
            0
        }
        WM_APP_COMMAND => {
            APP_STATE.with(|cell| {
                if let Ok(mut borrow) = cell.try_borrow_mut() {
                    if let Some(app) = borrow.as_mut() {
                        app.drain_commands();
                    }
                }
            });
            0
        }
        WM_TIMER => {
            if wparam == TIMER_TICK_ID {
                APP_STATE.with(|cell| {
                    if let Ok(mut borrow) = cell.try_borrow_mut() {
                        if let Some(app) = borrow.as_mut() {
                            app.on_tick();
                        }
                    }
                });
            }
            0
        }
        WM_DESTROY => {
            KillTimer(hwnd, TIMER_TICK_ID);
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

/// 启动纯 Win32 原生桌宠主循环，返回进程退出码。
pub fn run_win32_window(
    skins_dir: PathBuf,
    catalog: SkinCatalog,
    settings: PetSettings,
    ready_event: PetEvent,
    cmd_rx: Option<Receiver<HostCommand>>,
    on_hwnd_ready: impl FnOnce(HWND),
) -> i32 {
    let _gdiplus = GdiPlusGuard::init();

    unsafe {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

        let hinst = GetModuleHandleW(null());
        let class_name = to_wide("KotanaPetNativeWin32");
        let wc = WNDCLASSW {
            style: CS_DBLCLKS,
            lpfnWndProc: Some(wnd_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: hinst,
            hIcon: null_mut(),
            hCursor: null_mut(),
            hbrBackground: null_mut(),
            lpszMenuName: null(),
            lpszClassName: class_name.as_ptr(),
        };
        RegisterClassW(&wc);

        let ex_style = WS_EX_LAYERED
            | WS_EX_TOOLWINDOW
            | if settings.layer_mode == PetLayerMode::Topmost {
                WS_EX_TOPMOST
            } else {
                0
            };
        let hwnd = CreateWindowExW(
            ex_style,
            class_name.as_ptr(),
            to_wide("Kotana Pet").as_ptr(),
            WS_POPUP,
            0,
            0,
            480,
            420,
            null_mut(),
            null_mut(),
            hinst,
            null(),
        );
        if hwnd.is_null() {
            emit_event(&PetEvent::Error {
                code: "WIN32_WINDOW_CREATE_FAILED".to_string(),
                message: "创建桌宠 Win32 窗口失败".to_string(),
                fatal: true,
            });
            return 1;
        }

        let dpi = GetDpiForWindow(hwnd).max(48);
        let (bw, bh) = catalog
            .resolve_skin(&settings.skin_id)
            .map(|s| (s.base_size.width, s.base_size.height))
            .unwrap_or((462, 260));
        let layout = WindowLayout::compute(bw, bh, settings.scale, dpi);
        let surface = match LayeredSurface::new(layout.win_w, layout.win_h) {
            Ok(s) => s,
            Err(err) => {
                DestroyWindow(hwnd);
                emit_event(&PetEvent::Error {
                    code: "WIN32_SURFACE_FAILED".to_string(),
                    message: err,
                    fatal: true,
                });
                return 1;
            }
        };

        // 默认定位在主屏幕右下角舒适位置
        let screen_w = GetSystemMetrics(SM_CXSCREEN);
        let screen_h = GetSystemMetrics(SM_CYSCREEN);
        let init_x = (screen_w - layout.win_w - 24).max(0);
        let init_y = (screen_h - layout.win_h - 48).max(0);
        let (init_z, init_z_flags) = resolve_move_z_order(settings.layer_mode);
        SetWindowPos(
            hwnd,
            init_z,
            init_x,
            init_y,
            layout.win_w,
            layout.win_h,
            SWP_NOACTIVATE | init_z_flags,
        );

        let now = Instant::now();
        let seed = now_epoch_ms() ^ (std::process::id() as u64).wrapping_mul(0x9E37_79B9);
        let mut app = PetWindowApp {
            hwnd,
            skins_dir,
            catalog,
            settings,
            host_menu_items: Vec::new(),
            layout,
            surface,
            player: ActionPlayer::default(),
            cmd_rx,
            work_state: WorkState::Idle,
            auto_sleeping: false,
            manual_action: None,
            transient_slot: None,
            last_action_id: None,
            current_action_no_mirror: false,
            current_loop: true,
            bubble: None,
            bubble_rect: None,
            drag: DragSession::default(),
            drag_tilt_deg: 0.0,
            inertia_velocity: None,
            inertia_last_step: now,
            pulse: PhysicsPulse::None,
            pulse_started_at: now,
            poke_tilt_deg: 0.0,
            poke_tracker: PokeComboTracker::new(2_500, 5),
            walk: WalkRuntime {
                active: false,
                direction: WalkDirection::Right,
                step_px: 4,
                next_start_at: now + Duration::from_millis(16_000),
                end_at: now,
                last_step_at: now,
            },
            last_activity_ms: now_epoch_ms(),
            next_casual_at: now + Duration::from_millis(24_000),
            needs_redraw: true,
            rng_state: seed.max(1),
        };
        app.schedule_next_casual();
        app.schedule_next_walk();
        app.sync_playback();
        app.render();
        app.apply_layer_mode();

        APP_STATE.with(|cell| {
            *cell.borrow_mut() = Some(app);
        });

        ShowWindow(hwnd, SW_SHOW);
        SetTimer(hwnd, TIMER_TICK_ID, TICK_INTERVAL_MS, None);
        on_hwnd_ready(hwnd);
        emit_event(&ready_event);

        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        APP_STATE.with(|cell| {
            *cell.borrow_mut() = None;
        });
    }

    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_window_by_pet_bounds_allowing_transparent_padding_overflow() {
        let (min_x, min_y, hits1) = clamp_position_for_pet(
            -500,
            -500,
            (0, 0),
            (1920, 1080),
            (600, 460),
            Some((70, 190, 460, 260)),
        );
        assert_eq!((min_x, min_y), (-70, -190));
        assert!(hits1.hit_left && hits1.hit_top && !hits1.hit_right && !hits1.hit_bottom);

        let (max_x, max_y, hits2) = clamp_position_for_pet(
            5000,
            5000,
            (0, 0),
            (1920, 1080),
            (600, 460),
            Some((70, 190, 460, 260)),
        );
        assert_eq!((max_x, max_y), (1390, 630));
        assert!(!hits2.hit_left && hits2.hit_right && !hits2.hit_top && hits2.hit_bottom);
    }

    #[test]
    fn resolves_move_z_order_for_all_layer_modes() {
        assert_eq!(resolve_move_z_order(PetLayerMode::Topmost), (HWND_TOPMOST, 0));
        assert_eq!(
            resolve_move_z_order(PetLayerMode::Normal),
            (null_mut(), SWP_NOZORDER)
        );
        assert_eq!(resolve_move_z_order(PetLayerMode::Bottom), (HWND_BOTTOM, 0));
    }

    #[test]
    fn builds_layer_menu_with_active_checkmark() {
        let menu = build_layer_menu_item(PetLayerMode::Bottom);
        assert_eq!(menu.id, "__builtin_layer");
        assert_eq!(menu.children.len(), 3);
        assert_eq!(menu.children[0].label, "始终置顶");
        assert_eq!(menu.children[1].label, "普通窗口");
        assert_eq!(menu.children[2].label, "✓ 贴近桌面底层");
        assert_eq!(
            menu.children[2].local_action.as_ref().unwrap().payload,
            serde_json::json!({ "layerMode": "bottom" })
        );
    }
}
