//! 基于 Windows 原生 GDI+ 的抗锯齿圆角文字气泡绘制器（直接绘入 32bpp 预乘 BGRA DIB）。

use crate::media::{parse_css_color, BgraImage};
use crate::skins::BubbleTheme;
use std::ptr::null_mut;
use windows_sys::Win32::Graphics::GdiPlus::{
    CombineModeReplace, FontStyleRegular, GdipAddPathArc, GdipAddPathLine, GdipClosePathFigure,
    GdipCreateBitmapFromScan0, GdipCreateFont, GdipCreateFontFamilyFromName, GdipCreatePath,
    GdipCreatePen1, GdipCreateSolidFill, GdipCreateStringFormat, GdipDeleteBrush, GdipDeleteFont,
    GdipDeleteFontFamily, GdipDeleteGraphics, GdipDeletePath, GdipDeletePen,
    GdipDeleteStringFormat, GdipDisposeImage, GdipDrawImageRectI, GdipDrawPath, GdipDrawString,
    GdipFillPath, GdipGetImageGraphicsContext, GdipMeasureString, GdipSetPenLineJoin,
    GdipSetSmoothingMode, GdipSetStringFormatAlign, GdipSetTextRenderingHint, GdiplusShutdown,
    GdiplusStartup, GdiplusStartupInput, GpBitmap, GpBrush, GpFont, GpFontFamily, GpGraphics,
    GpImage, GpPath, GpPen, GpSolidFill, GpStringFormat, LineJoinRound, RectF,
    SmoothingModeAntiAlias, StringAlignmentCenter, TextRenderingHintAntiAliasGridFit, UnitPixel,
};

const PIXEL_FORMAT_32BPP_PARGB: i32 = 0x000E_200B;

/// 物理像素矩形。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PhysRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl PhysRect {
    pub fn contains(&self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.x + self.width && py >= self.y && py < self.y + self.height
    }
}

/// GDI+ 运行时生命周期守卫（在窗口启动时初始化一次）。
pub struct GdiPlusGuard {
    token: usize,
}

impl GdiPlusGuard {
    pub fn init() -> Option<Self> {
        let mut token = 0usize;
        let input = GdiplusStartupInput {
            GdiplusVersion: 1,
            DebugEventCallback: 0,
            SuppressBackgroundThread: 0,
            SuppressExternalCodecs: 0,
        };
        unsafe {
            if GdiplusStartup(&mut token, &input, null_mut()) == 0 {
                Some(Self { token })
            } else {
                None
            }
        }
    }
}

impl Drop for GdiPlusGuard {
    fn drop(&mut self) {
        unsafe {
            GdiplusShutdown(self.token);
        }
    }
}

fn to_argb(rgba: (u8, u8, u8, u8)) -> u32 {
    ((rgba.3 as u32) << 24) | ((rgba.0 as u32) << 16) | ((rgba.1 as u32) << 8) | rgba.2 as u32
}

fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// 构建单条连续闭合的气泡路径（圆角矩形 + 底部居中箭头），确保填充与边框完整一体包裹箭头。
unsafe fn add_speech_bubble_path(
    path: *mut GpPath,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    r: f32,
    tail_cx: f32,
    tail_half_w: f32,
    tail_h: f32,
) {
    let radius = r.min(w * 0.5 - tail_half_w - 2.0).min(h * 0.5).max(2.0);
    let d = radius * 2.0;
    let tail_left = (tail_cx - tail_half_w).max(x + radius + 1.0);
    let tail_right = (tail_cx + tail_half_w).min(x + w - radius - 1.0);
    let tip_x = (tail_left + tail_right) * 0.5;

    // 左上 → 右上 → 右下
    GdipAddPathArc(path, x, y, d, d, 180.0, 90.0);
    GdipAddPathArc(path, x + w - d, y, d, d, 270.0, 90.0);
    GdipAddPathArc(path, x + w - d, y + h - d, d, d, 0.0, 90.0);
    // 底边右段 → 箭头右斜边 → 箭头尖 → 箭头左斜边 → 底边左段
    GdipAddPathLine(path, x + w - radius, y + h, tail_right, y + h);
    GdipAddPathLine(path, tail_right, y + h, tip_x, y + h + tail_h);
    GdipAddPathLine(path, tip_x, y + h + tail_h, tail_left, y + h);
    GdipAddPathLine(path, tail_left, y + h, x + radius, y + h);
    // 左下闭合回左上
    GdipAddPathArc(path, x, y + h - d, d, d, 90.0, 90.0);
    GdipClosePathFigure(path);
}

/// 在 32bpp 预乘 BGRA 画布上方绘制圆角气泡（含可选表情包 PNG 与尾标），返回气泡物理矩形。
pub fn draw_bubble(
    pixels: *mut u8,
    canvas_w: i32,
    canvas_h: i32,
    dpi_scale: f64,
    anchor_bottom_y: i32,
    text: &str,
    meme: Option<&BgraImage>,
    theme: &BubbleTheme,
) -> Option<PhysRect> {
    if pixels.is_null() || canvas_w <= 0 || canvas_h <= 0 || text.trim().is_empty() && meme.is_none()
    {
        return None;
    }

    let s = dpi_scale as f32;
    let pad_x = (14.0 * s).round();
    let pad_y = (10.0 * s).round();
    let max_text_w = (260.0 * s).min((canvas_w as f32 - 36.0 * s).max(120.0));
    let tail_h = (8.0 * s).round();
    let tail_half_w = (7.0 * s).round();
    let gap_y = (6.0 * s).round();
    let radius = (12.0 * s).round();
    let font_size = 13.5 * s;

    let bg_argb = to_argb(parse_css_color(&theme.background, (255, 255, 255, 242)));
    let accent_argb = to_argb(parse_css_color(&theme.accent, (79, 140, 255, 255)));
    let text_argb = to_argb(parse_css_color(&theme.text, (31, 41, 55, 255)));

    unsafe {
        let mut target_bmp: *mut GpBitmap = null_mut();
        if GdipCreateBitmapFromScan0(
            canvas_w,
            canvas_h,
            canvas_w * 4,
            PIXEL_FORMAT_32BPP_PARGB,
            pixels,
            &mut target_bmp,
        ) != 0
            || target_bmp.is_null()
        {
            return None;
        }

        let mut g: *mut GpGraphics = null_mut();
        if GdipGetImageGraphicsContext(target_bmp as *mut GpImage, &mut g) != 0 || g.is_null() {
            GdipDisposeImage(target_bmp as *mut GpImage);
            return None;
        }

        GdipSetSmoothingMode(g, SmoothingModeAntiAlias);
        GdipSetTextRenderingHint(g, TextRenderingHintAntiAliasGridFit);

        // 字体回退：Microsoft YaHei UI → Segoe UI
        let mut family: *mut GpFontFamily = null_mut();
        let font_name = to_wide("Microsoft YaHei UI");
        if GdipCreateFontFamilyFromName(font_name.as_ptr(), null_mut(), &mut family) != 0
            || family.is_null()
        {
            let fallback_name = to_wide("Segoe UI");
            let _ = GdipCreateFontFamilyFromName(fallback_name.as_ptr(), null_mut(), &mut family);
        }

        let mut font: *mut GpFont = null_mut();
        let mut fmt: *mut GpStringFormat = null_mut();
        if !family.is_null() {
            let _ = GdipCreateFont(family, font_size, FontStyleRegular as i32, UnitPixel as i32, &mut font);
        }
        let _ = GdipCreateStringFormat(0, 0, &mut fmt);
        if !fmt.is_null() {
            let _ = GdipSetStringFormatAlign(fmt, StringAlignmentCenter);
        }

        // 测量文字宽高
        let wide_text = to_wide(text);
        let text_len = (wide_text.len() - 1) as i32;
        let mut text_w = 0.0f32;
        let mut text_h = 0.0f32;
        if !text.trim().is_empty() && !font.is_null() && !fmt.is_null() {
            let layout = RectF {
                X: 0.0,
                Y: 0.0,
                Width: max_text_w,
                Height: 220.0 * s,
            };
            let mut bound = RectF {
                X: 0.0,
                Y: 0.0,
                Width: 0.0,
                Height: 0.0,
            };
            let _ = GdipMeasureString(
                g,
                wide_text.as_ptr(),
                text_len,
                font,
                &layout,
                fmt,
                &mut bound,
                null_mut(),
                null_mut(),
            );
            text_w = bound.Width.ceil() + 6.0 * s;
            text_h = bound.Height.ceil() + 4.0 * s;
        }

        // 计算表情包尺寸（最大 92x92 逻辑像素）
        let (meme_w, meme_h) = if let Some(m) = meme {
            let max_m = 92.0 * s;
            let scale = (max_m / m.width as f32)
                .min(max_m / m.height as f32)
                .min(1.0);
            ((m.width as f32 * scale).round(), (m.height as f32 * scale).round())
        } else {
            (0.0, 0.0)
        };

        let inner_w = text_w.max(meme_w).max(60.0 * s);
        let mut inner_h = text_h;
        if meme_h > 0.0 {
            inner_h += meme_h + if text_h > 0.0 { gap_y } else { 0.0 };
        }

        let box_w = (inner_w + pad_x * 2.0).min(canvas_w as f32 - 12.0 * s);
        let box_h = (inner_h + pad_y * 2.0).min((anchor_bottom_y as f32 - tail_h - 6.0 * s).max(40.0));
        let box_x = ((canvas_w as f32 - box_w) / 2.0).max(6.0);
        let box_y = (anchor_bottom_y as f32 - tail_h - box_h).max(4.0);

        // 柔和半透明投影（向下偏移 2.5px）
        let tail_cx = canvas_w as f32 / 2.0;
        let shadow_argb = to_argb((15, 23, 42, 36));
        let mut shadow_path: *mut GpPath = null_mut();
        if GdipCreatePath(0, &mut shadow_path) == 0 && !shadow_path.is_null() {
            add_speech_bubble_path(
                shadow_path,
                box_x,
                box_y + (2.5 * s),
                box_w,
                box_h,
                radius,
                tail_cx,
                tail_half_w,
                tail_h,
            );
            let mut shadow_brush: *mut GpSolidFill = null_mut();
            if GdipCreateSolidFill(shadow_argb, &mut shadow_brush) == 0 && !shadow_brush.is_null()
            {
                let _ = GdipFillPath(g, shadow_brush as *mut GpBrush, shadow_path);
                let _ = GdipDeleteBrush(shadow_brush as *mut GpBrush);
            }
            let _ = GdipDeletePath(shadow_path);
        }

        // 一体化圆角气泡 + 底部箭头主体（同一闭合路径填充与描边）
        let mut path: *mut GpPath = null_mut();
        if GdipCreatePath(0, &mut path) == 0 && !path.is_null() {
            add_speech_bubble_path(
                path,
                box_x,
                box_y,
                box_w,
                box_h,
                radius,
                tail_cx,
                tail_half_w,
                tail_h,
            );
            let mut bg_brush: *mut GpSolidFill = null_mut();
            if GdipCreateSolidFill(bg_argb, &mut bg_brush) == 0 && !bg_brush.is_null() {
                let _ = GdipFillPath(g, bg_brush as *mut GpBrush, path);
                let _ = GdipDeleteBrush(bg_brush as *mut GpBrush);
            }

            let mut border_pen: *mut GpPen = null_mut();
            if GdipCreatePen1(accent_argb, (1.6 * s).max(1.0), UnitPixel, &mut border_pen) == 0
                && !border_pen.is_null()
            {
                let _ = GdipSetPenLineJoin(border_pen, LineJoinRound);
                let _ = GdipDrawPath(g, border_pen, path);
                let _ = GdipDeletePen(border_pen);
            }
            let _ = GdipDeletePath(path);
        }

        // 绘制表情包图片
        let mut cur_y = box_y + pad_y;
        if let Some(m) = meme {
            if meme_w > 0.0 && meme_h > 0.0 {
                let mut meme_bmp: *mut GpBitmap = null_mut();
                if GdipCreateBitmapFromScan0(
                    m.width as i32,
                    m.height as i32,
                    (m.width * 4) as i32,
                    PIXEL_FORMAT_32BPP_PARGB,
                    m.pixels.as_ptr() as *mut u8,
                    &mut meme_bmp,
                ) == 0
                    && !meme_bmp.is_null()
                {
                    let mx = (box_x + (box_w - meme_w) / 2.0).round() as i32;
                    let my = cur_y.round() as i32;
                    let _ = GdipDrawImageRectI(
                        g,
                        meme_bmp as *mut GpImage,
                        mx,
                        my,
                        meme_w.round() as i32,
                        meme_h.round() as i32,
                    );
                    let _ = GdipDisposeImage(meme_bmp as *mut GpImage);
                }
                cur_y += meme_h + gap_y;
            }
        }

        // 绘制气泡正文
        if !text.trim().is_empty() && !font.is_null() && !fmt.is_null() {
            let mut text_brush: *mut GpSolidFill = null_mut();
            if GdipCreateSolidFill(text_argb, &mut text_brush) == 0 && !text_brush.is_null() {
                let text_rect = RectF {
                    X: box_x + pad_x,
                    Y: cur_y,
                    Width: (box_w - pad_x * 2.0).max(1.0),
                    Height: (box_y + box_h - cur_y - pad_y * 0.5).max(1.0),
                };
                let _ = GdipDrawString(
                    g,
                    wide_text.as_ptr(),
                    text_len,
                    font,
                    &text_rect,
                    fmt,
                    text_brush as *mut GpBrush,
                );
                let _ = GdipDeleteBrush(text_brush as *mut GpBrush);
            }
        }

        if !fmt.is_null() {
            let _ = GdipDeleteStringFormat(fmt);
        }
        if !font.is_null() {
            let _ = GdipDeleteFont(font);
        }
        if !family.is_null() {
            let _ = GdipDeleteFontFamily(family);
        }
        let _ = GdipDeleteGraphics(g);
        let _ = GdipDisposeImage(target_bmp as *mut GpImage);

        let _ = CombineModeReplace;
        Some(PhysRect {
            x: box_x.floor() as i32,
            y: box_y.floor() as i32,
            width: box_w.ceil() as i32,
            height: (box_h + tail_h).ceil() as i32,
        })
    }
}
