//! 后台局部窗口截图：严格基于 PrintWindow(PW_RENDERFULLCONTENT) 与强绑定校验。
//! 严禁使用屏幕桌面 DC（BitBlt）抓取画面，避免遮挡窗口污染与隐私泄漏。

use std::ffi::c_void;
use std::fs::{self, File};
use std::io::{Cursor, Write};
use std::path::Path;
use std::time::Instant;

use image::{ImageFormat, RgbaImage};
use serde_json::json;
use sha2::{Digest, Sha256};
use windows::Win32::Foundation::{ERROR_ACCESS_DENIED, GetLastError};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC, SelectObject,
    BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
};
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};

use crate::protocol::{
    encode_base64, error_codes, CaptureOutput, CoordinateSpace, CropRectInput, FrameFingerprint,
    HelperError, ImageSize, PixelRect, WindowTarget, SCHEMA_VERSION,
};
use crate::window::{ensure_capturable, now_iso8601, verify_target_binding, VerifiedWindow};

/// PW_RENDERFULLCONTENT = 0x00000002（模块 0 实机验证对 Electron/QQNT 唯一有效的后台渲染标志）。
const PW_RENDERFULLCONTENT: PRINT_WINDOW_FLAGS = PRINT_WINDOW_FLAGS(2);

/// 内存中捕获的裁剪后图像及关联元数据。
pub struct CapturedFrame {
    pub image: RgbaImage,
    pub window_size: ImageSize,
    pub applied_crop: PixelRect,
    pub dpi: u32,
    pub scale_factor: f64,
    pub normalized_target: WindowTarget,
}

/// 纯函数：根据窗口/客户区基准与显式裁剪参数计算最终像素裁剪框，越界一律拒绝。
pub fn resolve_crop_rect(
    window_width: u32,
    window_height: u32,
    client_rect_in_window: PixelRect,
    coordinate_space: CoordinateSpace,
    crop: Option<&CropRectInput>,
) -> Result<PixelRect, HelperError> {
    let base = match coordinate_space {
        CoordinateSpace::Window => PixelRect {
            x: 0,
            y: 0,
            width: window_width as i32,
            height: window_height as i32,
        },
        CoordinateSpace::Client => {
            let bx = client_rect_in_window.x.max(0);
            let by = client_rect_in_window.y.max(0);
            let max_w = (window_width as i32 - bx).max(0);
            let max_h = (window_height as i32 - by).max(0);
            let bw = client_rect_in_window.width.min(max_w);
            let bh = client_rect_in_window.height.min(max_h);
            PixelRect {
                x: bx,
                y: by,
                width: bw,
                height: bh,
            }
        }
    };

    if base.width <= 0 || base.height <= 0 {
        return Err(HelperError::new(
            error_codes::WINDOW_EMPTY_BOUNDS,
            "目标坐标系尺寸为空，无法执行裁剪",
        ));
    }

    let Some(crop_spec) = crop else {
        return Ok(base);
    };

    let rel = match crop_spec {
        CropRectInput::Normalized {
            x,
            y,
            width,
            height,
        } => {
            if !x.is_finite()
                || !y.is_finite()
                || !width.is_finite()
                || !height.is_finite()
                || *x < 0.0
                || *y < 0.0
                || *width <= 0.0
                || *height <= 0.0
                || *x + *width > 1.000_001
                || *y + *height > 1.000_001
            {
                return Err(HelperError::with_details(
                    error_codes::INVALID_CROP_RECT,
                    "归一化裁剪矩形必须满足 0<=x,y 且 w,h>0 且 x+w<=1, y+h<=1",
                    json!({ "x": x, "y": y, "width": width, "height": height }),
                ));
            }
            let rx = (*x * base.width as f64).floor() as i32;
            let ry = (*y * base.height as f64).floor() as i32;
            let right = ((*x + *width).min(1.0) * base.width as f64).round() as i32;
            let bottom = ((*y + *height).min(1.0) * base.height as f64).round() as i32;
            PixelRect {
                x: rx.clamp(0, base.width - 1),
                y: ry.clamp(0, base.height - 1),
                width: (right - rx).max(1).min(base.width - rx.clamp(0, base.width - 1)),
                height: (bottom - ry).max(1).min(base.height - ry.clamp(0, base.height - 1)),
            }
        }
        CropRectInput::Pixels {
            x,
            y,
            width,
            height,
        } => {
            if *x < 0
                || *y < 0
                || *width <= 0
                || *height <= 0
                || *x + *width > base.width
                || *y + *height > base.height
            {
                return Err(HelperError::with_details(
                    error_codes::INVALID_CROP_RECT,
                    format!(
                        "像素裁剪矩形越界（基准 {}x{}，请求 x={x}, y={y}, w={width}, h={height}）",
                        base.width, base.height
                    ),
                    json!({
                        "baseWidth": base.width,
                        "baseHeight": base.height,
                        "x": x,
                        "y": y,
                        "width": width,
                        "height": height,
                    }),
                ));
            }
            PixelRect {
                x: *x,
                y: *y,
                width: *width,
                height: *height,
            }
        }
    };

    Ok(PixelRect {
        x: base.x + rel.x,
        y: base.y + rel.y,
        width: rel.width,
        height: rel.height,
    })
}

/// 计算 64-bit 差异哈希（dHash）：缩放到 9×8 灰度，横向比较相邻像素。
pub fn compute_dhash_u64(image: &RgbaImage) -> u64 {
    let resized = image::imageops::resize(image, 9, 8, image::imageops::FilterType::Triangle);
    let mut hash: u64 = 0;
    let mut bit = 0u32;
    for y in 0..8u32 {
        for x in 0..8u32 {
            let left = pixel_luma(resized.get_pixel(x, y));
            let right = pixel_luma(resized.get_pixel(x + 1, y));
            if left > right {
                hash |= 1u64 << bit;
            }
            bit += 1;
        }
    }
    hash
}

fn pixel_luma(p: &image::Rgba<u8>) -> f64 {
    0.299 * (p[0] as f64) + 0.587 * (p[1] as f64) + 0.114 * (p[2] as f64)
}

/// 计算 SHA-256 十六进制字符串。
pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for b in digest {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// 纯函数：计算帧指纹（PNG SHA-256、dHash、亮度均值/标准差与空白帧诊断标记）。
pub fn compute_frame_fingerprint(image: &RgbaImage, png_bytes: &[u8]) -> FrameFingerprint {
    let dhash_u64 = compute_dhash_u64(image);
    let total_pixels = (image.width() as u64) * (image.height() as u64);

    let (mean_luma, luma_std_dev) = if total_pixels == 0 {
        (0.0, 0.0)
    } else {
        // 抽样不超过 ~65536 像素以保持大图统计性能
        let step = ((total_pixels / 65_536) as f64).sqrt().ceil() as usize;
        let step = step.max(1);
        let mut count = 0f64;
        let mut mean = 0f64;
        let mut m2 = 0f64;
        let width = image.width() as usize;
        let height = image.height() as usize;
        for y in (0..height).step_by(step) {
            for x in (0..width).step_by(step) {
                let l = pixel_luma(image.get_pixel(x as u32, y as u32));
                count += 1.0;
                let delta = l - mean;
                mean += delta / count;
                let delta2 = l - mean;
                m2 += delta * delta2;
            }
        }
        let variance = if count > 1.0 { m2 / count } else { 0.0 };
        (mean, variance.max(0.0).sqrt())
    };

    FrameFingerprint {
        sha256: sha256_hex(png_bytes),
        d_hash: format!("{dhash_u64:016x}"),
        mean_luma: (mean_luma * 100.0).round() / 100.0,
        luma_std_dev: (luma_std_dev * 100.0).round() / 100.0,
        is_likely_blank: luma_std_dev < 1.0,
    }
}

/// 将 RGBA 图像编码为 PNG 字节数组。
pub fn encode_png(image: &RgbaImage) -> Result<Vec<u8>, HelperError> {
    let mut cursor = Cursor::new(Vec::new());
    image
        .write_to(&mut cursor, ImageFormat::Png)
        .map_err(|err| HelperError::new(error_codes::CAPTURE_FAILED, format!("PNG 编码失败: {err}")))?;
    Ok(cursor.into_inner())
}

/// 使用 PrintWindow(PW_RENDERFULLCONTENT) 捕获强绑定窗口并执行 TOCTOU 二次复核与裁剪。
pub fn capture_window_frame(
    target: &WindowTarget,
    crop: Option<&CropRectInput>,
    coordinate_space: CoordinateSpace,
) -> Result<CapturedFrame, HelperError> {
    let verified: VerifiedWindow = verify_target_binding(target)?;
    ensure_capturable(&verified)?;

    let win_width = verified.info.bounds.width as u32;
    let win_height = verified.info.bounds.height as u32;
    let client_in_win = PixelRect {
        x: verified.client_offset_x,
        y: verified.client_offset_y,
        width: verified.info.client_bounds.width,
        height: verified.info.client_bounds.height,
    };

    // 在调用 PrintWindow 前先校验裁剪合法性，避免非法参数引发无谓截图开销
    let applied_crop =
        resolve_crop_rect(win_width, win_height, client_in_win, coordinate_space, crop)?;

    let full_rgba = print_window_to_rgba(verified.hwnd, win_width, win_height)?;

    // TOCTOU 二次复核：确认截图期间窗口句柄/进程身份未发生切换或复用
    let _post_check = verify_target_binding(target)?;

    let cropped = if applied_crop.x == 0
        && applied_crop.y == 0
        && applied_crop.width as u32 == win_width
        && applied_crop.height as u32 == win_height
    {
        full_rgba
    } else {
        image::imageops::crop_imm(
            &full_rgba,
            applied_crop.x as u32,
            applied_crop.y as u32,
            applied_crop.width as u32,
            applied_crop.height as u32,
        )
        .to_image()
    };

    Ok(CapturedFrame {
        image: cropped,
        window_size: ImageSize {
            width: win_width,
            height: win_height,
        },
        applied_crop,
        dpi: verified.info.dpi,
        scale_factor: verified.info.scale_factor,
        normalized_target: WindowTarget {
            hwnd: verified.info.hwnd,
            pid: verified.info.pid,
            process_start_time: verified.info.process_start_time,
        },
    })
}

/// 底层 Win32 PrintWindow(PW_RENDERFULLCONTENT) -> top-down 32-bit DIB -> RGBA。
fn print_window_to_rgba(
    hwnd: windows::Win32::Foundation::HWND,
    width: u32,
    height: u32,
) -> Result<RgbaImage, HelperError> {
    if width == 0 || height == 0 {
        return Err(HelperError::new(
            error_codes::WINDOW_EMPTY_BOUNDS,
            "窗口宽高为 0，无法截图",
        ));
    }

    unsafe {
        let screen_dc = GetDC(None);
        if screen_dc.is_invalid() {
            return Err(HelperError::new(
                error_codes::CAPTURE_FAILED,
                "获取兼容设备上下文失败",
            ));
        }

        let mem_dc = CreateCompatibleDC(Some(screen_dc));
        let _ = ReleaseDC(None, screen_dc);
        if mem_dc.is_invalid() {
            return Err(HelperError::new(
                error_codes::CAPTURE_FAILED,
                "创建内存兼容 DC 失败",
            ));
        }

        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width as i32,
                // 负值表示 top-down 扫描行顺序，便于直接与 image::RgbaImage 对齐
                biHeight: -(height as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut bits_ptr: *mut c_void = std::ptr::null_mut();
        let bitmap = match CreateDIBSection(Some(mem_dc), &bmi, DIB_RGB_COLORS, &mut bits_ptr, None, 0)
        {
            Ok(bm) => bm,
            Err(err) => {
                let _ = DeleteDC(mem_dc);
                return Err(HelperError::new(
                    error_codes::CAPTURE_FAILED,
                    format!("创建 DIB 位图失败: {err}"),
                ));
            }
        };

        if bitmap.is_invalid() || bits_ptr.is_null() {
            let _ = DeleteDC(mem_dc);
            return Err(HelperError::new(
                error_codes::CAPTURE_FAILED,
                "DIB 位图句柄或像素缓冲无效",
            ));
        }

        let prev_obj = SelectObject(mem_dc, bitmap.into());
        let ok = PrintWindow(hwnd, mem_dc, PW_RENDERFULLCONTENT).as_bool();
        let last_err = if ok { 0 } else { GetLastError().0 };

        let result = if !ok {
            if last_err == ERROR_ACCESS_DENIED.0 {
                Err(HelperError::with_details(
                    error_codes::ACCESS_DENIED,
                    format!(
                        "PrintWindow 被系统权限隔离（UIPI/完整性级别不足）拦截，目标窗口可能以管理员运行或辅助程序位于 Low Integrity 目录 (lastError={last_err})"
                    ),
                    json!({ "win32LastError": last_err, "width": width, "height": height }),
                ))
            } else {
                Err(HelperError::with_details(
                    error_codes::CAPTURE_FAILED,
                    format!("PrintWindow(PW_RENDERFULLCONTENT) 返回失败 (lastError={last_err})"),
                    json!({ "win32LastError": last_err, "width": width, "height": height }),
                ))
            }
        } else {
            let byte_len = (width as usize)
                .checked_mul(height as usize)
                .and_then(|n| n.checked_mul(4))
                .ok_or_else(|| {
                    HelperError::new(error_codes::CAPTURE_FAILED, "图像缓冲区尺寸溢出")
                })?;
            let src = std::slice::from_raw_parts(bits_ptr as *const u8, byte_len);
            let mut rgba = Vec::with_capacity(byte_len);
            for bgra in src.chunks_exact(4) {
                rgba.push(bgra[2]); // R
                rgba.push(bgra[1]); // G
                rgba.push(bgra[0]); // B
                rgba.push(255); // GDI PrintWindow alpha 常为 0，统一设为不透明
            }
            RgbaImage::from_raw(width, height, rgba).ok_or_else(|| {
                HelperError::new(error_codes::CAPTURE_FAILED, "构造 RGBA 图像失败")
            })
        };

        let _ = SelectObject(mem_dc, prev_obj);
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(mem_dc);

        result
    }
}

/// 原子写入文件（先写同目录临时文件再 rename，避免宿主读取到半截 PNG）。
fn write_file_atomic(dest_path: &Path, bytes: &[u8]) -> Result<(), HelperError> {
    let parent = dest_path.parent().ok_or_else(|| {
        HelperError::with_details(
            error_codes::INVALID_CONFIG,
            format!("输出路径缺少父目录: {}", dest_path.display()),
            json!({ "outputPath": dest_path.display().to_string() }),
        )
    })?;
    fs::create_dir_all(parent).map_err(|err| {
        HelperError::new(
            error_codes::CAPTURE_FAILED,
            format!("创建输出目录失败: {err}"),
        )
    })?;

    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_name = format!(
        ".{}.tmp-{}-{}",
        dest_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("capture.png"),
        std::process::id(),
        nonce
    );
    let tmp_path = parent.join(tmp_name);

    {
        let mut f = File::create(&tmp_path).map_err(|err| {
            HelperError::new(
                error_codes::CAPTURE_FAILED,
                format!("创建临时截图文件失败: {err}"),
            )
        })?;
        f.write_all(bytes).map_err(|err| {
            HelperError::new(
                error_codes::CAPTURE_FAILED,
                format!("写入临时截图文件失败: {err}"),
            )
        })?;
        f.sync_all().map_err(|err| {
            HelperError::new(
                error_codes::CAPTURE_FAILED,
                format!("刷新临时截图文件失败: {err}"),
            )
        })?;
    }

    // Windows 上 rename 覆盖已存在文件前需先移除旧文件
    if dest_path.exists() {
        let _ = fs::remove_file(dest_path);
    }
    fs::rename(&tmp_path, dest_path).map_err(|err| {
        let _ = fs::remove_file(&tmp_path);
        HelperError::new(
            error_codes::CAPTURE_FAILED,
            format!("原子替换截图文件失败: {err}"),
        )
    })?;
    Ok(())
}

/// 执行 `capture` 命令。
pub fn execute_capture(
    target: &WindowTarget,
    crop: Option<&CropRectInput>,
    coordinate_space: CoordinateSpace,
    output_path: Option<&str>,
    include_base64: bool,
) -> Result<CaptureOutput, HelperError> {
    let started = Instant::now();
    if output_path.is_none() && !include_base64 {
        return Err(HelperError::new(
            error_codes::INVALID_CONFIG,
            "capture 必须至少指定 outputPath 或 includeBase64=true",
        ));
    }

    let frame = capture_window_frame(target, crop, coordinate_space)?;
    let png_bytes = encode_png(&frame.image)?;
    let fingerprint = compute_frame_fingerprint(&frame.image, &png_bytes);
    let byte_length = png_bytes.len();

    let saved_path = if let Some(out) = output_path {
        let dest = Path::new(out);
        if !dest.is_absolute() {
            return Err(HelperError::with_details(
                error_codes::INVALID_CONFIG,
                format!("outputPath 必须是绝对路径: {out}"),
                json!({ "outputPath": out }),
            ));
        }
        write_file_atomic(dest, &png_bytes)?;
        Some(out.to_string())
    } else {
        None
    };

    let image_base64 = if include_base64 {
        Some(encode_base64(&png_bytes))
    } else {
        None
    };

    Ok(CaptureOutput {
        schema_version: SCHEMA_VERSION,
        target: frame.normalized_target,
        window_size: frame.window_size,
        coordinate_space,
        applied_crop: frame.applied_crop,
        image_size: ImageSize {
            width: frame.image.width(),
            height: frame.image.height(),
        },
        dpi: frame.dpi,
        scale_factor: frame.scale_factor,
        output_path: saved_path,
        image_base64,
        byte_length,
        fingerprint,
        captured_at: now_iso8601(),
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn resolve_crop_rect_handles_normalized_and_client_space() {
        let client = PixelRect {
            x: 8,
            y: 32,
            width: 984,
            height: 560,
        };
        let norm = CropRectInput::Normalized {
            x: 0.33,
            y: 0.0,
            width: 0.67,
            height: 1.0,
        };
        let rect = resolve_crop_rect(1000, 600, client, CoordinateSpace::Window, Some(&norm))
            .expect("normalized crop");
        assert_eq!(rect.x, 330);
        assert_eq!(rect.y, 0);
        assert_eq!(rect.width, 670);
        assert_eq!(rect.height, 600);

        let full_client =
            resolve_crop_rect(1000, 600, client, CoordinateSpace::Client, None).expect("client");
        assert_eq!(full_client, client);
    }

    #[test]
    fn resolve_crop_rect_rejects_out_of_bounds() {
        let client = PixelRect {
            x: 0,
            y: 0,
            width: 200,
            height: 100,
        };
        let bad_norm = CropRectInput::Normalized {
            x: 0.5,
            y: 0.0,
            width: 0.6,
            height: 1.0,
        };
        assert_eq!(
            resolve_crop_rect(200, 100, client, CoordinateSpace::Window, Some(&bad_norm))
                .unwrap_err()
                .code,
            error_codes::INVALID_CROP_RECT
        );

        let bad_px = CropRectInput::Pixels {
            x: 150,
            y: 0,
            width: 80,
            height: 50,
        };
        assert_eq!(
            resolve_crop_rect(200, 100, client, CoordinateSpace::Window, Some(&bad_px))
                .unwrap_err()
                .code,
            error_codes::INVALID_CROP_RECT
        );
    }

    #[test]
    fn fingerprint_detects_blank_black_frame() {
        let black = RgbaImage::from_pixel(32, 32, Rgba([0, 0, 0, 255]));
        let png = encode_png(&black).expect("encode");
        let fp = compute_frame_fingerprint(&black, &png);
        assert!(fp.is_likely_blank);
        assert_eq!(fp.d_hash.len(), 16);
        assert_eq!(fp.sha256.len(), 64);

        let mut textured = RgbaImage::from_pixel(32, 32, Rgba([20, 20, 20, 255]));
        for x in 16..32 {
            for y in 0..32 {
                textured.put_pixel(x, y, Rgba([240, 240, 240, 255]));
            }
        }
        let png2 = encode_png(&textured).expect("encode2");
        let fp2 = compute_frame_fingerprint(&textured, &png2);
        assert!(!fp2.is_likely_blank);
        assert_ne!(fp.sha256, fp2.sha256);
    }
}
