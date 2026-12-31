//! 零成本本地帧变化检测：SHA-256 短路 + 像素最大通道差 + 外接变化框 + 64-bit dHash 汉明距离。

use std::fs;
use std::path::Path;
use std::time::Instant;

use image::RgbaImage;
use serde_json::json;

use crate::capture::{compute_dhash_u64, sha256_hex};
use crate::protocol::{
    error_codes, DiffOutput, DiffThresholds, HelperError, ImageSize, PixelRect, SCHEMA_VERSION,
};

/// 纯函数：比较两幅同或异尺寸 RGBA 图像的像素与 dHash 差异。
pub fn diff_rgba_buffers(
    before: &RgbaImage,
    after: &RgbaImage,
    thresholds: DiffThresholds,
) -> DiffOutput {
    let before_size = ImageSize {
        width: before.width(),
        height: before.height(),
    };
    let after_size = ImageSize {
        width: after.width(),
        height: after.height(),
    };

    if before_size != after_size {
        return DiffOutput {
            schema_version: SCHEMA_VERSION,
            changed: true,
            exact_match: false,
            dimensions_match: false,
            reason: "dimensions_changed".to_string(),
            before_size,
            after_size,
            changed_pixel_count: 0,
            total_pixel_count: (after_size.width as u64) * (after_size.height as u64),
            changed_pixel_ratio: 1.0,
            mean_abs_diff: 1.0,
            d_hash_distance: (compute_dhash_u64(before) ^ compute_dhash_u64(after)).count_ones(),
            changed_bounds: Some(PixelRect {
                x: 0,
                y: 0,
                width: after_size.width as i32,
                height: after_size.height as i32,
            }),
            thresholds,
            duration_ms: 0,
        };
    }

    let width = before.width();
    let height = before.height();
    let total_pixels = (width as u64) * (height as u64);
    let mut changed_pixels = 0u64;
    let mut sum_abs_diff = 0u64;

    let mut min_x = u32::MAX;
    let mut min_y = u32::MAX;
    let mut max_x = 0u32;
    let mut max_y = 0u32;

    let delta_threshold = thresholds.pixel_delta_threshold;
    let before_raw = before.as_raw();
    let after_raw = after.as_raw();

    for y in 0..height {
        let row_offset = (y as usize) * (width as usize) * 4;
        for x in 0..width {
            let idx = row_offset + (x as usize) * 4;
            let dr = before_raw[idx].abs_diff(after_raw[idx]);
            let dg = before_raw[idx + 1].abs_diff(after_raw[idx + 1]);
            let db = before_raw[idx + 2].abs_diff(after_raw[idx + 2]);
            let max_delta = dr.max(dg).max(db);
            sum_abs_diff += (dr as u64) + (dg as u64) + (db as u64);

            if max_delta > delta_threshold {
                changed_pixels += 1;
                if x < min_x {
                    min_x = x;
                }
                if y < min_y {
                    min_y = y;
                }
                if x > max_x {
                    max_x = x;
                }
                if y > max_y {
                    max_y = y;
                }
            }
        }
    }

    let changed_ratio = if total_pixels == 0 {
        0.0
    } else {
        changed_pixels as f64 / total_pixels as f64
    };
    let mean_abs_diff = if total_pixels == 0 {
        0.0
    } else {
        sum_abs_diff as f64 / (total_pixels as f64 * 3.0 * 255.0)
    };
    let dhash_distance = (compute_dhash_u64(before) ^ compute_dhash_u64(after)).count_ones();

    let changed_bounds = if changed_pixels > 0 {
        Some(PixelRect {
            x: min_x as i32,
            y: min_y as i32,
            width: (max_x - min_x + 1) as i32,
            height: (max_y - min_y + 1) as i32,
        })
    } else {
        None
    };

    let ratio_exceeded = changed_ratio >= thresholds.min_changed_pixel_ratio;
    let dhash_exceeded = dhash_distance >= thresholds.min_d_hash_distance;
    let changed = ratio_exceeded || dhash_exceeded;

    let reason = if ratio_exceeded && dhash_exceeded {
        "both_exceeded"
    } else if ratio_exceeded {
        "pixel_ratio_exceeded"
    } else if dhash_exceeded {
        "dhash_exceeded"
    } else {
        "below_threshold"
    };

    DiffOutput {
        schema_version: SCHEMA_VERSION,
        changed,
        exact_match: changed_pixels == 0 && mean_abs_diff == 0.0,
        dimensions_match: true,
        reason: reason.to_string(),
        before_size,
        after_size,
        changed_pixel_count: changed_pixels,
        total_pixel_count: total_pixels,
        changed_pixel_ratio: (changed_ratio * 1_000_000.0).round() / 1_000_000.0,
        mean_abs_diff: (mean_abs_diff * 1_000_000.0).round() / 1_000_000.0,
        d_hash_distance: dhash_distance,
        changed_bounds,
        thresholds,
        duration_ms: 0,
    }
}

/// 读取并解码本地 PNG 文件（只读）。
pub fn load_png_rgba(path_str: &str) -> Result<(Vec<u8>, RgbaImage), HelperError> {
    let path = Path::new(path_str);
    if !path.is_absolute() {
        return Err(HelperError::with_details(
            error_codes::INVALID_CONFIG,
            format!("图像路径必须是绝对路径: {path_str}"),
            json!({ "path": path_str }),
        ));
    }
    let bytes = fs::read(path).map_err(|err| {
        HelperError::with_details(
            error_codes::IMAGE_READ_FAILED,
            format!("读取图像文件失败 ({path_str}): {err}"),
            json!({ "path": path_str }),
        )
    })?;
    let image = image::load_from_memory(&bytes)
        .map_err(|err| {
            HelperError::with_details(
                error_codes::IMAGE_READ_FAILED,
                format!("解码图像文件失败 ({path_str}): {err}"),
                json!({ "path": path_str }),
            )
        })?
        .to_rgba8();
    Ok((bytes, image))
}

/// 执行 `diff` 命令。
pub fn diff_png_files(
    before_path: &str,
    after_path: &str,
    thresholds: DiffThresholds,
) -> Result<DiffOutput, HelperError> {
    let started = Instant::now();
    if !thresholds.min_changed_pixel_ratio.is_finite()
        || thresholds.min_changed_pixel_ratio < 0.0
        || thresholds.min_changed_pixel_ratio > 1.0
    {
        return Err(HelperError::new(
            error_codes::INVALID_CONFIG,
            "minChangedPixelRatio 必须在 [0, 1] 范围内",
        ));
    }

    let (before_bytes, before_img) = load_png_rgba(before_path)?;
    let (after_bytes, after_img) = load_png_rgba(after_path)?;

    if sha256_hex(&before_bytes) == sha256_hex(&after_bytes) {
        let size = ImageSize {
            width: before_img.width(),
            height: before_img.height(),
        };
        return Ok(DiffOutput {
            schema_version: SCHEMA_VERSION,
            changed: false,
            exact_match: true,
            dimensions_match: true,
            reason: "exact_match".to_string(),
            before_size: size,
            after_size: size,
            changed_pixel_count: 0,
            total_pixel_count: (size.width as u64) * (size.height as u64),
            changed_pixel_ratio: 0.0,
            mean_abs_diff: 0.0,
            d_hash_distance: 0,
            changed_bounds: None,
            thresholds,
            duration_ms: started.elapsed().as_millis() as u64,
        });
    }

    let mut result = diff_rgba_buffers(&before_img, &after_img, thresholds);
    result.duration_ms = started.elapsed().as_millis() as u64;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    fn default_thresholds() -> DiffThresholds {
        DiffThresholds {
            pixel_delta_threshold: 12,
            min_changed_pixel_ratio: 0.002,
            min_d_hash_distance: 2,
        }
    }

    #[test]
    fn identical_and_subtle_noise_are_not_changed() {
        let base = RgbaImage::from_pixel(100, 100, Rgba([50, 60, 70, 255]));
        let eq = diff_rgba_buffers(&base, &base, default_thresholds());
        assert!(!eq.changed);
        assert!(eq.exact_match);
        assert_eq!(eq.changed_pixel_count, 0);

        let mut noisy = base.clone();
        for x in 0..100 {
            for y in 0..100 {
                noisy.put_pixel(x, y, Rgba([55, 65, 74, 255]));
            }
        }
        let noise_res = diff_rgba_buffers(&base, &noisy, default_thresholds());
        assert!(!noise_res.changed);
        assert_eq!(noise_res.reason, "below_threshold");
        assert_eq!(noise_res.changed_pixel_count, 0);
    }

    #[test]
    fn local_region_change_reports_accurate_bounds() {
        let base = RgbaImage::from_pixel(100, 100, Rgba([255, 255, 255, 255]));
        let mut after = base.clone();
        for y in 20..35 {
            for x in 40..60 {
                after.put_pixel(x, y, Rgba([10, 10, 10, 255]));
            }
        }
        let res = diff_rgba_buffers(&base, &after, default_thresholds());
        assert!(res.changed);
        assert_eq!(res.changed_pixel_count, 20 * 15);
        assert_eq!(
            res.changed_bounds,
            Some(PixelRect {
                x: 40,
                y: 20,
                width: 20,
                height: 15,
            })
        );
    }

    #[test]
    fn different_dimensions_report_changed() {
        let a = RgbaImage::from_pixel(80, 60, Rgba([0, 0, 0, 255]));
        let b = RgbaImage::from_pixel(100, 60, Rgba([0, 0, 0, 255]));
        let res = diff_rgba_buffers(&a, &b, default_thresholds());
        assert!(res.changed);
        assert!(!res.dimensions_match);
        assert_eq!(res.reason, "dimensions_changed");
    }
}
