//! Windows 原生 WinRT OCR（默认 zh-Hans-CN + 2x 放大）。
//! 定位：零成本本地变化检测 / 粗筛能力，不替代云端 vision 精读。

use std::time::Instant;

use image::RgbaImage;
use serde_json::json;
use windows::core::HSTRING;
use windows::Globalization::Language;
use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::OcrEngine;
use windows::Storage::Streams::DataWriter;
use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

use crate::capture::{capture_window_frame, sha256_hex};
use crate::diff::load_png_rgba;
use crate::protocol::{
    error_codes, CoordinateSpace, CropRectInput, HelperError, ImageSize, OcrLineOutput, OcrOutput,
    OcrWordOutput, PixelRect, WindowTarget, SCHEMA_VERSION,
};

/// 幂等初始化当前线程的 COM/WinRT MTA 环境。
pub fn ensure_com_initialized() -> Result<(), HelperError> {
    let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    if hr.is_ok() || hr == RPC_E_CHANGED_MODE {
        Ok(())
    } else {
        Err(HelperError::new(
            error_codes::OCR_FAILED,
            format!("COM/WinRT 初始化失败: {hr:?}"),
        ))
    }
}

/// 列出系统当前已安装的 OCR 识别语言标签（用于错误诊断）。
fn available_ocr_languages() -> Vec<String> {
    let mut tags = Vec::new();
    if let Ok(langs) = OcrEngine::AvailableRecognizerLanguages() {
        if let Ok(size) = langs.Size() {
            for i in 0..size {
                if let Ok(lang) = langs.GetAt(i) {
                    if let Ok(tag) = lang.LanguageTag() {
                        tags.push(tag.to_string_lossy());
                    }
                }
            }
        }
    }
    tags
}

/// 校验并创建指定语言的 WinRT OcrEngine。
fn create_ocr_engine(language_tag: &str) -> Result<OcrEngine, HelperError> {
    let trimmed = language_tag.trim();
    if trimmed.is_empty() {
        return Err(HelperError::new(
            error_codes::INVALID_CONFIG,
            "OCR language 不能为空",
        ));
    }

    let lang = Language::CreateLanguage(&HSTRING::from(trimmed)).map_err(|err| {
        HelperError::with_details(
            error_codes::OCR_LANGUAGE_UNAVAILABLE,
            format!("无效的 OCR 语言标签 ({trimmed}): {err}"),
            json!({
                "language": trimmed,
                "availableLanguages": available_ocr_languages(),
            }),
        )
    })?;

    let supported = OcrEngine::IsLanguageSupported(&lang).unwrap_or(false);
    if !supported {
        return Err(HelperError::with_details(
            error_codes::OCR_LANGUAGE_UNAVAILABLE,
            format!("系统未安装 OCR 语言包: {trimmed}"),
            json!({
                "language": trimmed,
                "availableLanguages": available_ocr_languages(),
            }),
        ));
    }

    OcrEngine::TryCreateFromLanguage(&lang).map_err(|err| {
        HelperError::with_details(
            error_codes::OCR_LANGUAGE_UNAVAILABLE,
            format!("创建 OCR 引擎失败 ({trimmed}): {err}"),
            json!({
                "language": trimmed,
                "availableLanguages": available_ocr_languages(),
            }),
        )
    })
}

/// 合并空白字符，生成适合粗筛比对的归一化文本。
fn normalize_ocr_text(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 计算 OCR 缩放系数：正常图像按 scale_factor 放大，超大图像允许等比缩小至 max_dim 以内。
pub fn compute_effective_ocr_scale(
    orig_w: u32,
    orig_h: u32,
    scale_factor: f64,
    max_dim: u32,
) -> f64 {
    if orig_w == 0 || orig_h == 0 || max_dim == 0 {
        return 1.0;
    }
    scale_factor
        .min(max_dim as f64 / orig_w as f64)
        .min(max_dim as f64 / orig_h as f64)
}

/// 对 RGBA 图像执行 WinRT OCR 识别，并把坐标还原回原图坐标系。
pub fn run_ocr_on_rgba(
    rgba: &RgbaImage,
    language: &str,
    scale_factor: f64,
    started: Instant,
) -> Result<OcrOutput, HelperError> {
    if !scale_factor.is_finite() || !(1.0..=4.0).contains(&scale_factor) {
        return Err(HelperError::new(
            error_codes::INVALID_CONFIG,
            "scaleFactor 必须在 [1, 4] 范围内",
        ));
    }
    if rgba.width() == 0 || rgba.height() == 0 {
        return Err(HelperError::new(
            error_codes::IMAGE_READ_FAILED,
            "待识别图像尺寸为空",
        ));
    }

    ensure_com_initialized()?;
    let engine = create_ocr_engine(language)?;

    let orig_w = rgba.width();
    let orig_h = rgba.height();

    // 2x 放大在模块 0 实机测试中更快且识别率更稳；超大图像允许等比缩小以防超过 MaxImageDimension
    let max_dim = OcrEngine::MaxImageDimension().unwrap_or(8192);
    let eff_scale = compute_effective_ocr_scale(orig_w, orig_h, scale_factor, max_dim);

    let scaled_storage;
    let work_img = if (eff_scale - 1.0).abs() > 0.01 {
        let nw = ((orig_w as f64 * eff_scale).round() as u32).clamp(1, max_dim);
        let nh = ((orig_h as f64 * eff_scale).round() as u32).clamp(1, max_dim);
        scaled_storage =
            image::imageops::resize(rgba, nw, nh, image::imageops::FilterType::Triangle);
        &scaled_storage
    } else {
        rgba
    };

    let work_w = work_img.width();
    let work_h = work_img.height();

    // 转为 BGRA8 缓冲并通过 DataWriter 构造 SoftwareBitmap（避免 unsafe IMemoryBufferByteAccess）
    let src = work_img.as_raw();
    let mut bgra = Vec::with_capacity(src.len());
    for px in src.chunks_exact(4) {
        bgra.push(px[2]); // B
        bgra.push(px[1]); // G
        bgra.push(px[0]); // R
        bgra.push(255); // A
    }

    let writer = DataWriter::new()
        .map_err(|err| HelperError::new(error_codes::OCR_FAILED, format!("创建 DataWriter 失败: {err}")))?;
    writer
        .WriteBytes(&bgra)
        .map_err(|err| HelperError::new(error_codes::OCR_FAILED, format!("写入像素缓冲失败: {err}")))?;
    let buffer = writer
        .DetachBuffer()
        .map_err(|err| HelperError::new(error_codes::OCR_FAILED, format!("分离缓冲失败: {err}")))?;

    let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
        &buffer,
        BitmapPixelFormat::Bgra8,
        work_w as i32,
        work_h as i32,
    )
    .map_err(|err| {
        HelperError::new(
            error_codes::OCR_FAILED,
            format!("构造 SoftwareBitmap 失败: {err}"),
        )
    })?;

    let op = engine
        .RecognizeAsync(&bitmap)
        .map_err(|err| HelperError::new(error_codes::OCR_FAILED, format!("调用 RecognizeAsync 失败: {err}")))?;
    let ocr_result = op
        .get()
        .map_err(|err| HelperError::new(error_codes::OCR_FAILED, format!("等待 OCR 结果失败: {err}")))?;

    let scale_x = work_w as f64 / orig_w as f64;
    let scale_y = work_h as f64 / orig_h as f64;

    let mut lines = Vec::new();
    let mut line_texts = Vec::new();
    let ocr_lines = ocr_result
        .Lines()
        .map_err(|err| HelperError::new(error_codes::OCR_FAILED, format!("读取 OCR 行失败: {err}")))?;
    let line_count = ocr_lines.Size().unwrap_or(0);

    for i in 0..line_count {
        let Ok(line) = ocr_lines.GetAt(i) else {
            continue;
        };
        let text = line
            .Text()
            .map(|t| t.to_string_lossy())
            .unwrap_or_default();
        let mut words = Vec::new();
        let mut min_x = f64::MAX;
        let mut min_y = f64::MAX;
        let mut max_x = 0.0f64;
        let mut max_y = 0.0f64;

        if let Ok(ocr_words) = line.Words() {
            let word_count = ocr_words.Size().unwrap_or(0);
            for j in 0..word_count {
                let Ok(word) = ocr_words.GetAt(j) else {
                    continue;
                };
                let w_text = word
                    .Text()
                    .map(|t| t.to_string_lossy())
                    .unwrap_or_default();
                let rect = word.BoundingRect().unwrap_or_default();
                let x = (rect.X as f64 / scale_x).max(0.0);
                let y = (rect.Y as f64 / scale_y).max(0.0);
                let r = ((rect.X + rect.Width) as f64 / scale_x).min(orig_w as f64);
                let b = ((rect.Y + rect.Height) as f64 / scale_y).min(orig_h as f64);
                if x < min_x {
                    min_x = x;
                }
                if y < min_y {
                    min_y = y;
                }
                if r > max_x {
                    max_x = r;
                }
                if b > max_y {
                    max_y = b;
                }
                words.push(OcrWordOutput {
                    text: w_text,
                    bounds: PixelRect {
                        x: x.floor() as i32,
                        y: y.floor() as i32,
                        width: (r - x).round().max(0.0) as i32,
                        height: (b - y).round().max(0.0) as i32,
                    },
                });
            }
        }

        let line_bounds = if min_x < f64::MAX && min_y < f64::MAX {
            PixelRect {
                x: min_x.floor() as i32,
                y: min_y.floor() as i32,
                width: (max_x - min_x).round().max(0.0) as i32,
                height: (max_y - min_y).round().max(0.0) as i32,
            }
        } else {
            PixelRect {
                x: 0,
                y: 0,
                width: 0,
                height: 0,
            }
        };

        line_texts.push(text.clone());
        lines.push(OcrLineOutput {
            text,
            bounds: line_bounds,
            words,
        });
    }

    let full_text = line_texts.join("\n");
    let normalized_text = normalize_ocr_text(&full_text);
    let text_sha256 = sha256_hex(normalized_text.as_bytes());

    Ok(OcrOutput {
        schema_version: SCHEMA_VERSION,
        engine: "winrt-ocr".to_string(),
        language: language.trim().to_string(),
        scale_factor: (eff_scale * 100.0).round() / 100.0,
        image_size: ImageSize {
            width: orig_w,
            height: orig_h,
        },
        text: full_text,
        normalized_text,
        text_sha256,
        lines,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

/// 执行 `ocr_image` 命令。
pub fn ocr_image_file(
    image_path: &str,
    language: &str,
    scale_factor: f64,
) -> Result<OcrOutput, HelperError> {
    let started = Instant::now();
    let (_bytes, rgba) = load_png_rgba(image_path)?;
    run_ocr_on_rgba(&rgba, language, scale_factor, started)
}

/// 执行 `ocr_window` 命令（内存直连捕获 + OCR，不产生磁盘临时文件）。
pub fn ocr_bound_window(
    target: &WindowTarget,
    crop: Option<&CropRectInput>,
    coordinate_space: CoordinateSpace,
    language: &str,
    scale_factor: f64,
) -> Result<OcrOutput, HelperError> {
    let started = Instant::now();
    let frame = capture_window_frame(target, crop, coordinate_space)?;
    run_ocr_on_rgba(&frame.image, language, scale_factor, started)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compute_effective_ocr_scale_upscales_normal_and_downscales_oversized() {
        let normal = compute_effective_ocr_scale(840, 560, 2.0, 8192);
        assert!((normal - 2.0).abs() < 1e-9);

        let capped = compute_effective_ocr_scale(5000, 3000, 2.0, 8192);
        assert!((capped - 8192.0 / 5000.0).abs() < 1e-9);

        let oversized = compute_effective_ocr_scale(10000, 5000, 2.0, 8192);
        assert!(oversized < 1.0);
        assert!((oversized - 0.8192).abs() < 1e-9);
    }
}
