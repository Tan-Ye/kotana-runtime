//! 统一媒体播放与 2D 变换渲染器（支持透明 WebP 精灵表、VP9-alpha WebM 与静态图片）。
//!
//! 内存与画质策略：
//! - 透明 WebP 精灵表（`hunmer/aboutme-pets`）：解码后逐帧按非透明像素做**紧致包围盒裁剪**并立即释放原大图，
//!   既保留 100% 原始 `640×360` 清晰度，又将常驻内存从 ~110 MB 大幅压低至 ~25–35 MB；
//! - `.webm`：仅在内存保留压缩后的 `Vec<WebmPacket>`，按时间戳流式实时解码；
//! - 常规无变换路径采用 8-bit 定点双线性插值 + BT.709 矩阵 + 全范围 Alpha，保证高 DPI 清晰度。

use crate::behaviors::VisualTransform;
use crate::skins::{MediaType, SpritesheetSpec};
use crate::webm::{parse_webm_packets, WebmPacket};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};
use vp9dec::{Decoder, Frame, PlaneData};

/// 预乘 BGRA 位图缓冲。
#[derive(Clone)]
pub struct BgraImage {
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<u8>,
}

/// 紧致裁剪后的单帧预乘 BGRA 图像（相对于原逻辑帧左上角偏移 `x, y`）。
struct CroppedFrame {
    x: usize,
    y: usize,
    image: BgraImage,
}

impl BgraImage {
    /// 加载静态图片（PNG / JPEG / WebP / GIF），转为预乘 BGRA；SVG 占位图生成几何徽章兜底。
    pub fn load(path: &Path, accent_hex: &str) -> Result<Self, String> {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();

        if ext == "svg" {
            return Ok(make_placeholder_badge(
                256,
                256,
                parse_css_color(accent_hex, (79, 140, 255, 255)),
            ));
        }

        let img = image::open(path)
            .map_err(|err| format!("解码图片 {} 失败：{err}", path.display()))?
            .to_rgba8();
        let (w, h) = img.dimensions();
        let mut pixels = vec![0u8; (w as usize) * (h as usize) * 4];
        for (i, rgba) in img.pixels().enumerate() {
            let [r, g, b, a] = rgba.0;
            let ai = a as i32;
            let out = i * 4;
            pixels[out] = ((b as i32 * ai + 127) / 255) as u8;
            pixels[out + 1] = ((g as i32 * ai + 127) / 255) as u8;
            pixels[out + 2] = ((r as i32 * ai + 127) / 255) as u8;
            pixels[out + 3] = a;
        }
        Ok(Self {
            width: w as usize,
            height: h as usize,
            pixels,
        })
    }
}

/// 解码整张 WebP 精灵表并逐帧紧致裁剪为预乘 BGRA 小块，随即释放整张大图以节省内存。
fn load_cropped_spritesheet(
    path: &Path,
    spec: SpritesheetSpec,
) -> Result<(Vec<CroppedFrame>, usize, usize), String> {
    let sheet = image::open(path)
        .map_err(|err| format!("解码精灵表 {} 失败：{err}", path.display()))?
        .to_rgba8();
    let (sheet_w, sheet_h) = sheet.dimensions();
    let fw = spec.frame_width as usize;
    let fh = spec.frame_height as usize;
    let cols = spec.columns as usize;
    let rows = spec.rows as usize;
    let count = (spec.frame_count as usize).min(cols * rows);
    let sheet_raw = sheet.as_raw();
    let sw = sheet_w as usize;
    let sh = sheet_h as usize;

    let mut frames = Vec::with_capacity(count);
    for idx in 0..count {
        let col = idx % cols;
        let row = idx / cols;
        let fx0 = col * fw;
        let fy0 = row * fh;
        if fx0 + fw > sw || fy0 + fh > sh {
            break;
        }

        // 扫描当前帧非透明像素紧致包围盒
        let (mut min_x, mut min_y, mut max_x, mut max_y) = (fw, fh, 0usize, 0usize);
        let mut has_opaque = false;
        for ly in 0..fh {
            let row_base = ((fy0 + ly) * sw + fx0) * 4;
            for lx in 0..fw {
                if sheet_raw[row_base + lx * 4 + 3] > 0 {
                    has_opaque = true;
                    if lx < min_x {
                        min_x = lx;
                    }
                    if lx > max_x {
                        max_x = lx;
                    }
                    if ly < min_y {
                        min_y = ly;
                    }
                    if ly > max_y {
                        max_y = ly;
                    }
                }
            }
        }

        if !has_opaque {
            frames.push(CroppedFrame {
                x: 0,
                y: 0,
                image: BgraImage {
                    width: 0,
                    height: 0,
                    pixels: Vec::new(),
                },
            });
            continue;
        }

        let cw = max_x - min_x + 1;
        let ch = max_y - min_y + 1;
        let mut pixels = vec![0u8; cw * ch * 4];
        for ly in 0..ch {
            let src_base = ((fy0 + min_y + ly) * sw + fx0 + min_x) * 4;
            let dst_base = ly * cw * 4;
            for lx in 0..cw {
                let si = src_base + lx * 4;
                let di = dst_base + lx * 4;
                let r = sheet_raw[si] as i32;
                let g = sheet_raw[si + 1] as i32;
                let b = sheet_raw[si + 2] as i32;
                let a = sheet_raw[si + 3] as i32;
                pixels[di] = ((b * a + 127) / 255) as u8;
                pixels[di + 1] = ((g * a + 127) / 255) as u8;
                pixels[di + 2] = ((r * a + 127) / 255) as u8;
                pixels[di + 3] = a as u8;
            }
        }

        frames.push(CroppedFrame {
            x: min_x,
            y: min_y,
            image: BgraImage {
                width: cw,
                height: ch,
                pixels,
            },
        });
    }

    drop(sheet);
    Ok((frames, fw, fh))
}

/// 生成圆角徽章占位图（兼容仅包含 SVG 占位素材的皮肤包）。
fn make_placeholder_badge(width: usize, height: usize, rgba: (u8, u8, u8, u8)) -> BgraImage {
    let mut pixels = vec![0u8; width * height * 4];
    let cx = width as f32 / 2.0;
    let cy = height as f32 / 2.0;
    let radius = width.min(height) as f32 * 0.36;
    for y in 0..height {
        for x in 0..width {
            let dx = x as f32 - cx;
            let dy = y as f32 - cy;
            let dist = (dx * dx + dy * dy).sqrt();
            if dist <= radius + 1.5 {
                let edge = ((radius + 1.5 - dist) / 2.0).clamp(0.0, 1.0);
                let a = (edge * rgba.3 as f32).round() as u8;
                let ai = a as i32;
                let idx = (y * width + x) * 4;
                pixels[idx] = ((rgba.2 as i32 * ai + 127) / 255) as u8;
                pixels[idx + 1] = ((rgba.1 as i32 * ai + 127) / 255) as u8;
                pixels[idx + 2] = ((rgba.0 as i32 * ai + 127) / 255) as u8;
                pixels[idx + 3] = a;
            }
        }
    }
    BgraImage {
        width,
        height,
        pixels,
    }
}

/// 解析 CSS 颜色（支持 `#rrggbb` / `#rgb` / `rgba(r,g,b,a)` / `rgb(r,g,b)`）。
pub fn parse_css_color(raw: &str, fallback: (u8, u8, u8, u8)) -> (u8, u8, u8, u8) {
    let s = raw.trim();
    if let Some(hex) = s.strip_prefix('#') {
        if hex.len() == 6 {
            let r = u8::from_str_radix(&hex[0..2], 16).ok();
            let g = u8::from_str_radix(&hex[2..4], 16).ok();
            let b = u8::from_str_radix(&hex[4..6], 16).ok();
            if let (Some(r), Some(g), Some(b)) = (r, g, b) {
                return (r, g, b, 255);
            }
        } else if hex.len() == 3 {
            let r = u8::from_str_radix(&hex[0..1], 16).ok().map(|v| v * 17);
            let g = u8::from_str_radix(&hex[1..2], 16).ok().map(|v| v * 17);
            let b = u8::from_str_radix(&hex[2..3], 16).ok().map(|v| v * 17);
            if let (Some(r), Some(g), Some(b)) = (r, g, b) {
                return (r, g, b, 255);
            }
        }
    }
    if let Some(inner) = s
        .strip_prefix("rgba(")
        .or_else(|| s.strip_prefix("rgb("))
        .and_then(|rest| rest.strip_suffix(')'))
    {
        let parts: Vec<&str> = inner.split(',').map(str::trim).collect();
        if parts.len() >= 3 {
            let r = parts[0].parse::<f64>().ok();
            let g = parts[1].parse::<f64>().ok();
            let b = parts[2].parse::<f64>().ok();
            let a = parts
                .get(3)
                .and_then(|v| v.parse::<f64>().ok())
                .unwrap_or(1.0);
            if let (Some(r), Some(g), Some(b)) = (r, g, b) {
                return (
                    r.clamp(0.0, 255.0) as u8,
                    g.clamp(0.0, 255.0) as u8,
                    b.clamp(0.0, 255.0) as u8,
                    (a.clamp(0.0, 1.0) * 255.0).round() as u8,
                );
            }
        }
    }
    fallback
}

enum PlayerSource {
    Spritesheet {
        frames: Vec<CroppedFrame>,
        frame_w: usize,
        frame_h: usize,
        fps: f32,
        current_index: usize,
        started_at: Instant,
    },
    Webm {
        packets: Vec<WebmPacket>,
        color_dec: Decoder,
        alpha_dec: Decoder,
        last_alpha: Option<Frame>,
        next_index: usize,
        loop_start: Instant,
    },
    Image {
        started_at: Instant,
        duration_ms: u64,
    },
    Empty,
}

type SheetDecodeResult = Result<(Vec<CroppedFrame>, usize, usize, f32), String>;

/// 统一动作播放器。
pub struct ActionPlayer {
    current_key: String,
    loop_play: bool,
    source: PlayerSource,
    frame_bgra: Option<BgraImage>,
    dirty: bool,
    /// 递增代号：用于丢弃已过期的后台精灵表解码结果。
    load_generation: u64,
    pending_sheet_rx: Option<Receiver<(u64, SheetDecodeResult)>>,
    /// 后台解码失败原因，交给窗口层发 error 事件，不静默吞掉。
    pending_error: Option<String>,
}

impl Default for ActionPlayer {
    fn default() -> Self {
        Self {
            current_key: String::new(),
            loop_play: true,
            source: PlayerSource::Empty,
            frame_bgra: None,
            dirty: false,
            load_generation: 0,
            pending_sheet_rx: None,
            pending_error: None,
        }
    }
}

impl ActionPlayer {
    /// 切换播放动作；若路径与当前一致则仅更新循环标志。
    pub fn load(
        &mut self,
        key: &str,
        file_path: &Path,
        media_type: &MediaType,
        sheet_spec: Option<SpritesheetSpec>,
        loop_play: bool,
        accent_hex: &str,
    ) -> Result<(), String> {
        if self.current_key == key {
            self.loop_play = loop_play;
            return Ok(());
        }

        self.current_key = key.to_string();
        self.loop_play = loop_play;
        self.load_generation = self.load_generation.wrapping_add(1);
        self.pending_sheet_rx = None;

        match media_type {
            MediaType::Spritesheet => {
                let spec = sheet_spec
                    .ok_or_else(|| format!("精灵表动作 {} 缺少 spritesheet 网格参数", key))?;
                let gen = self.load_generation;
                let path_owned: PathBuf = file_path.to_path_buf();
                let (tx, rx) = mpsc::channel();
                self.pending_sheet_rx = Some(rx);
                // 后台线程完成 WebP 精灵表解码与逐帧紧致裁剪，避免切动作时阻塞 Win32 UI 线程
                std::thread::spawn(move || {
                    let result = load_cropped_spritesheet(&path_owned, spec)
                        .map(|(frames, fw, fh)| (frames, fw, fh, spec.fps.max(1.0)));
                    let _ = tx.send((gen, result));
                });
                Ok(())
            }
            MediaType::Webm => {
                self.dirty = true;
                let raw = fs::read(file_path)
                    .map_err(|err| format!("读取 WebM {} 失败：{err}", file_path.display()))?;
                let packets = parse_webm_packets(&raw)?;
                self.source = PlayerSource::Webm {
                    packets,
                    color_dec: Decoder::new(),
                    alpha_dec: Decoder::new(),
                    last_alpha: None,
                    next_index: 0,
                    loop_start: Instant::now(),
                };
                let _ = self.decode_next_webm_frame();
                Ok(())
            }
            MediaType::Image => {
                self.dirty = true;
                let img = BgraImage::load(file_path, accent_hex)?;
                self.frame_bgra = Some(img);
                self.source = PlayerSource::Image {
                    started_at: Instant::now(),
                    duration_ms: 2_600,
                };
                Ok(())
            }
        }
    }

    /// 更新循环设置。
    pub fn set_loop(&mut self, loop_play: bool) {
        self.loop_play = loop_play;
    }

    /// 取出并清空最近一次后台解码错误。
    pub fn take_error(&mut self) -> Option<String> {
        self.pending_error.take()
    }

    /// 推进播放器时间轴；返回 `(是否有新帧, 一次性动作是否已播放结束)`。
    pub fn tick(&mut self) -> (bool, bool) {
        let mut ended = false;
        let mut updated = self.dirty;
        self.dirty = false;

        // 非阻塞接收后台精灵表解码结果；丢弃过期代号
        if let Some(rx) = &self.pending_sheet_rx {
            match rx.try_recv() {
                Ok((gen, result)) => {
                    self.pending_sheet_rx = None;
                    if gen == self.load_generation {
                        match result {
                            Ok((frames, frame_w, frame_h, fps)) => {
                                self.frame_bgra = None;
                                self.source = PlayerSource::Spritesheet {
                                    frames,
                                    frame_w,
                                    frame_h,
                                    fps,
                                    current_index: 0,
                                    started_at: Instant::now(),
                                };
                                updated = true;
                            }
                            Err(err) => {
                                self.pending_error = Some(err);
                            }
                        }
                    }
                }
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.pending_sheet_rx = None;
                    self.pending_error = Some("精灵表后台解码线程异常退出".to_string());
                }
                Err(mpsc::TryRecvError::Empty) => {}
            }
        }

        match &mut self.source {
            PlayerSource::Spritesheet {
                frames,
                fps,
                current_index,
                started_at,
                ..
            } => {
                if frames.is_empty() {
                    return (updated, false);
                }
                let raw_idx = (started_at.elapsed().as_secs_f64() * (*fps as f64)).floor() as usize;
                let next_idx = if self.loop_play {
                    raw_idx % frames.len()
                } else if raw_idx >= frames.len() {
                    ended = true;
                    frames.len() - 1
                } else {
                    raw_idx
                };
                if next_idx != *current_index {
                    *current_index = next_idx;
                    updated = true;
                }
            }
            PlayerSource::Webm {
                packets,
                next_index,
                loop_start,
                color_dec,
                alpha_dec,
                last_alpha,
            } => {
                if packets.is_empty() {
                    return (updated, false);
                }
                let elapsed = loop_start.elapsed();
                let mut decoded_any = false;
                while *next_index < packets.len() {
                    let target = Duration::from_millis(packets[*next_index].timestamp_ms);
                    if elapsed < target && *next_index > 0 {
                        break;
                    }
                    let pkt = &packets[*next_index];
                    if let Ok(Some(color_frame)) = decode_next_shown(color_dec, &pkt.color) {
                        if let Some(alpha_bytes) = &pkt.alpha {
                            if let Ok(Some(af)) = decode_next_shown(alpha_dec, alpha_bytes) {
                                *last_alpha = Some(af);
                            }
                        }
                        self.frame_bgra = Some(yuv_to_premultiplied_bgra(
                            &color_frame,
                            last_alpha.as_ref(),
                        ));
                        decoded_any = true;
                    }
                    *next_index += 1;
                    if *next_index >= packets.len() {
                        if self.loop_play {
                            *next_index = 0;
                            *loop_start = Instant::now();
                            *color_dec = Decoder::new();
                            *alpha_dec = Decoder::new();
                            *last_alpha = None;
                        } else {
                            ended = true;
                        }
                        break;
                    }
                    if decoded_any && loop_start.elapsed() < target + Duration::from_millis(20) {
                        break;
                    }
                }
                if decoded_any {
                    updated = true;
                }
            }
            PlayerSource::Image {
                started_at,
                duration_ms,
            } => {
                if !self.loop_play && started_at.elapsed() >= Duration::from_millis(*duration_ms) {
                    ended = true;
                }
            }
            PlayerSource::Empty => {}
        }

        (updated, ended)
    }

    /// 将当前帧按指定区域与 2D 变换绘制到预乘 BGRA 窗口画布（假定目标画布已清零）。
    pub fn blit_to_surface(
        &self,
        dst: &mut [u8],
        dst_w: usize,
        dst_h: usize,
        pet_x: i32,
        pet_y: i32,
        pet_w: usize,
        pet_h: usize,
        transform: VisualTransform,
    ) {
        if pet_w == 0 || pet_h == 0 {
            return;
        }

        if let PlayerSource::Spritesheet {
            frames,
            frame_w,
            frame_h,
            current_index,
            ..
        } = &self.source
        {
            let Some(cropped) = frames.get(*current_index) else {
                return;
            };
            if cropped.image.width == 0 || cropped.image.height == 0 {
                return;
            }
            if transform.is_identity() {
                let sx = pet_w as f64 / *frame_w as f64;
                let sy = pet_h as f64 / *frame_h as f64;
                let sub_x = pet_x + (cropped.x as f64 * sx).round() as i32;
                let sub_y = pet_y + (cropped.y as f64 * sy).round() as i32;
                let sub_w = (cropped.image.width as f64 * sx).round().max(1.0) as usize;
                let sub_h = (cropped.image.height as f64 * sy).round().max(1.0) as usize;
                blit_bilinear_fast(&cropped.image, dst, dst_w, dst_h, sub_x, sub_y, sub_w, sub_h);
            } else {
                blit_bilinear_affine_cropped(
                    &cropped.image,
                    cropped.x,
                    cropped.y,
                    *frame_w,
                    *frame_h,
                    dst,
                    dst_w,
                    dst_h,
                    pet_x,
                    pet_y,
                    pet_w,
                    pet_h,
                    transform,
                );
            }
            return;
        }

        let Some(src) = &self.frame_bgra else {
            return;
        };
        if src.width == 0 || src.height == 0 {
            return;
        }

        if transform.is_identity() {
            blit_bilinear_fast(src, dst, dst_w, dst_h, pet_x, pet_y, pet_w, pet_h);
        } else {
            blit_bilinear_affine_cropped(
                src,
                0,
                0,
                src.width,
                src.height,
                dst,
                dst_w,
                dst_h,
                pet_x,
                pet_y,
                pet_w,
                pet_h,
                transform,
            );
        }
    }

    fn decode_next_webm_frame(&mut self) -> bool {
        let PlayerSource::Webm {
            packets,
            color_dec,
            alpha_dec,
            last_alpha,
            next_index,
            ..
        } = &mut self.source
        else {
            return false;
        };
        if *next_index >= packets.len() {
            return false;
        }
        let pkt = &packets[*next_index];
        *next_index += 1;
        if let Ok(Some(color_frame)) = decode_next_shown(color_dec, &pkt.color) {
            if let Some(alpha_bytes) = &pkt.alpha {
                if let Ok(Some(af)) = decode_next_shown(alpha_dec, alpha_bytes) {
                    *last_alpha = Some(af);
                }
            }
            self.frame_bgra = Some(yuv_to_premultiplied_bgra(&color_frame, last_alpha.as_ref()));
            return true;
        }
        false
    }
}

fn decode_next_shown(dec: &mut Decoder, payload: &[u8]) -> Result<Option<Frame>, String> {
    let decoded = dec
        .decode_frame(payload)
        .map_err(|e| format!("VP9 解码失败：{e:?}"))?;
    Ok(decoded.into_iter().rev().find_map(|d| d.frame))
}

#[inline]
fn sample_plane_u8(plane: &PlaneData, idx: usize) -> i32 {
    match plane {
        PlaneData::U8(buf) => buf.get(idx).copied().unwrap_or(0) as i32,
        PlaneData::U16(buf) => (buf.get(idx).copied().unwrap_or(0) >> 2) as i32,
    }
}

/// 将解码后的 YUV420 + 可选 Alpha 平面转换为源分辨率预乘 BGRA（BT.709 + 全范围 Alpha）。
fn yuv_to_premultiplied_bgra(color: &Frame, alpha: Option<&Frame>) -> BgraImage {
    let sw = color.width as usize;
    let sh = color.height as usize;
    let uv_w = if color.subsampling_x > 0 {
        (sw + 1) / 2
    } else {
        sw
    };
    let uv_h = if color.subsampling_y > 0 {
        (sh + 1) / 2
    } else {
        sh
    };
    let aw = alpha.map(|f| f.width as usize).unwrap_or(0);
    let ah = alpha.map(|f| f.height as usize).unwrap_or(0);

    let mut pixels = vec![0u8; sw * sh * 4];
    for y in 0..sh {
        let uv_y = if color.subsampling_y > 0 { y / 2 } else { y }.min(uv_h - 1);
        let ay = if ah > 0 { (y * ah) / sh } else { 0 };
        let row_out = y * sw * 4;
        for x in 0..sw {
            let uv_x = if color.subsampling_x > 0 { x / 2 } else { x }.min(uv_w - 1);
            let y_val = sample_plane_u8(&color.y, y * sw + x);
            let u_val = sample_plane_u8(&color.u, uv_y * uv_w + uv_x);
            let v_val = sample_plane_u8(&color.v, uv_y * uv_w + uv_x);

            // BT.709 limited range -> RGB
            let c = (y_val - 16).max(0);
            let d = u_val - 128;
            let e = v_val - 128;
            let r = ((298 * c + 459 * e + 128) >> 8).clamp(0, 255);
            let g = ((298 * c - 55 * d - 136 * e + 128) >> 8).clamp(0, 255);
            let b = ((298 * c + 541 * d + 128) >> 8).clamp(0, 255);

            let a = if let Some(af) = alpha {
                if aw > 0 && ah > 0 {
                    let ax = (x * aw) / sw;
                    sample_plane_u8(&af.y, ay * aw + ax).clamp(0, 255)
                } else {
                    255
                }
            } else {
                255
            };

            let out = row_out + x * 4;
            pixels[out] = ((b * a + 127) / 255) as u8;
            pixels[out + 1] = ((g * a + 127) / 255) as u8;
            pixels[out + 2] = ((r * a + 127) / 255) as u8;
            pixels[out + 3] = a as u8;
        }
    }

    BgraImage {
        width: sw,
        height: sh,
        pixels,
    }
}

#[derive(Clone, Copy)]
struct Tap {
    i0: usize,
    i1: usize,
    w: i32,
}

fn build_taps(src_len: usize, dst_len: usize) -> Vec<Tap> {
    if src_len == 0 || dst_len == 0 {
        return Vec::new();
    }
    let max_coord = (src_len.saturating_sub(1) as i64) * 256;
    let denom = (dst_len as i64) * 2;
    let mut taps = Vec::with_capacity(dst_len);
    for d in 0..dst_len {
        let mut f = ((d as i64 * 2 + 1) * src_len as i64 * 256) / denom - 128;
        if f < 0 {
            f = 0;
        } else if f > max_coord {
            f = max_coord;
        }
        let i0 = (f >> 8) as usize;
        let i1 = (i0 + 1).min(src_len - 1);
        let w = (f & 0xFF) as i32;
        taps.push(Tap { i0, i1, w });
    }
    taps
}

/// 快速无旋转双线性缩放拷贝。
fn blit_bilinear_fast(
    src: &BgraImage,
    dst: &mut [u8],
    dst_w: usize,
    dst_h: usize,
    pet_x: i32,
    pet_y: i32,
    pet_w: usize,
    pet_h: usize,
) {
    let x_taps = build_taps(src.width, pet_w);
    let y_taps = build_taps(src.height, pet_h);

    for dy in 0..pet_h {
        let out_y = pet_y + dy as i32;
        if out_y < 0 || out_y >= dst_h as i32 {
            continue;
        }
        let ty = y_taps[dy];
        let inv_y = 256 - ty.w;
        let row0 = ty.i0 * src.width * 4;
        let row1 = ty.i1 * src.width * 4;
        let dst_row = out_y as usize * dst_w * 4;

        for dx in 0..pet_w {
            let out_x = pet_x + dx as i32;
            if out_x < 0 || out_x >= dst_w as i32 {
                continue;
            }
            let tx = x_taps[dx];
            let inv_x = 256 - tx.w;
            let i00 = row0 + tx.i0 * 4;
            let i10 = row0 + tx.i1 * 4;
            let i01 = row1 + tx.i0 * 4;
            let i11 = row1 + tx.i1 * 4;
            let out = dst_row + out_x as usize * 4;

            for c in 0..4 {
                let top = src.pixels[i00 + c] as i32 * inv_x + src.pixels[i10 + c] as i32 * tx.w;
                let bot = src.pixels[i01 + c] as i32 * inv_x + src.pixels[i11 + c] as i32 * tx.w;
                dst[out + c] = ((top * inv_y + bot * ty.w + 32768) >> 16) as u8;
            }
        }
    }
}

/// 带水平镜像、旋转倾斜、挤压缩放与位移的 2D 逆仿射双线性采样（兼容紧致裁剪帧）。
#[allow(clippy::too_many_arguments)]
fn blit_bilinear_affine_cropped(
    src: &BgraImage,
    crop_x: usize,
    crop_y: usize,
    full_w: usize,
    full_h: usize,
    dst: &mut [u8],
    dst_w: usize,
    dst_h: usize,
    pet_x: i32,
    pet_y: i32,
    pet_w: usize,
    pet_h: usize,
    transform: VisualTransform,
) {
    let pivot_x = pet_x as f64 + pet_w as f64 * 0.5;
    let pivot_y = pet_y as f64 + pet_h as f64 * 0.85;
    let rad = transform.tilt_deg.to_radians();
    let cos_r = rad.cos();
    let sin_r = rad.sin();
    let sx_inv = 1.0 / transform.scale_x.max(0.2);
    let sy_inv = 1.0 / transform.scale_y.max(0.2);
    let u_scale = full_w as f64 / pet_w as f64;
    let v_scale = full_h as f64 / pet_h as f64;

    let pad = (pet_w.max(pet_h) as f64 * 0.25) as i32;
    let x_start = (pet_x - pad).max(0);
    let x_end = (pet_x + pet_w as i32 + pad).min(dst_w as i32);
    let y_start = (pet_y - pad).max(0);
    let y_end = (pet_y + pet_h as i32 + pad).min(dst_h as i32);

    let full_max_x = full_w as f64 - 1.0;
    let crop_x0 = crop_x as f64;
    let crop_y0 = crop_y as f64;
    let max_sx = src.width as f64 - 1.0;
    let max_sy = src.height as f64 - 1.0;

    for dy in y_start..y_end {
        let py = dy as f64 + 0.5 - pivot_y - transform.offset_y_px;
        let dst_row = dy as usize * dst_w * 4;

        for dx in x_start..x_end {
            let px = dx as f64 + 0.5 - pivot_x;

            let rx = px * cos_r + py * sin_r;
            let ry = -px * sin_r + py * cos_r;
            let lx = rx * sx_inv + pet_w as f64 * 0.5;
            let ly = ry * sy_inv + pet_h as f64 * 0.85;

            let mut fu = lx * u_scale - 0.5;
            let fv = ly * v_scale - 0.5;
            if transform.flip_x {
                fu = full_max_x - fu;
            }
            let su = fu - crop_x0;
            let sv = fv - crop_y0;
            if su < -0.5 || su > max_sx + 0.5 || sv < -0.5 || sv > max_sy + 0.5 {
                continue;
            }

            let su_c = su.clamp(0.0, max_sx);
            let sv_c = sv.clamp(0.0, max_sy);
            let x0 = su_c.floor() as usize;
            let y0 = sv_c.floor() as usize;
            let x1 = (x0 + 1).min(src.width - 1);
            let y1 = (y0 + 1).min(src.height - 1);
            let fx = su_c - x0 as f64;
            let fy = sv_c - y0 as f64;
            let wx = (fx * 256.0).round() as i32;
            let wy = (fy * 256.0).round() as i32;
            let inv_x = 256 - wx;
            let inv_y = 256 - wy;

            let i00 = (y0 * src.width + x0) * 4;
            let i10 = (y0 * src.width + x1) * 4;
            let i01 = (y1 * src.width + x0) * 4;
            let i11 = (y1 * src.width + x1) * 4;
            let out = dst_row + dx as usize * 4;

            for c in 0..4 {
                let top = src.pixels[i00 + c] as i32 * inv_x + src.pixels[i10 + c] as i32 * wx;
                let bot = src.pixels[i01 + c] as i32 * inv_x + src.pixels[i11 + c] as i32 * wx;
                dst[out + c] = ((top * inv_y + bot * wy + 32768) >> 16) as u8;
            }
        }
    }
}
