//! Menu-bar usage text, plus the compact two-line macOS tray image.
//!
//! The compact style needs two different font sizes in one status item, which
//! `NSStatusItem.title` cannot express. We rasterise the icon and both lines
//! into a template PNG and hand that to Tauri as the tray image instead.
use serde_json::Value;

/// Collapse large counts into Chinese units so the capsule stays narrow.
///
/// The single-line style keeps the legacy `K/M/B` spelling; this one is only
/// used by the compact style.
pub(crate) fn format_tokens(tokens: f64) -> String {
    let tokens = if tokens.is_finite() {
        tokens.max(0.0)
    } else {
        0.0
    };
    let (mut value, mut unit) = if tokens >= 1e8 {
        (tokens / 1e8, "亿")
    } else if tokens >= 1e4 {
        (tokens / 1e4, "万")
    } else {
        return format!("{tokens:.0}");
    };
    // 99,999,999 must read as 1亿, not 10000万.
    value = round_one(value);
    if value >= 10000.0 {
        value = round_one(value / 10000.0);
        unit = if unit == "亿" { "万亿" } else { "亿" };
    }
    let number = if value >= 1000.0 {
        format!("{value:.0}")
    } else {
        format!("{value:.1}").trim_end_matches(".0").to_string()
    };
    format!("{number}{unit}")
}

fn round_one(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

pub(crate) fn format_cost(cost: f64) -> String {
    let cost = if cost.is_finite() { cost.max(0.0) } else { 0.0 };
    if cost > 0.0 && cost < 0.01 {
        "<$0.01".into()
    } else {
        format!("${cost:.2}")
    }
}

/// Number on top, unit below; cost joins the unit line in `both` mode.
pub(crate) fn usage_lines(body: &Value, mode: &str) -> (String, String) {
    let tokens = format_tokens(body["todayTokens"].as_f64().unwrap_or(0.0));
    let cost = format_cost(body["todayCostUsd"].as_f64().unwrap_or(0.0));
    match mode {
        "tokens" => (tokens, "Tokens".into()),
        "cost" => (cost, "费用".into()),
        _ => (tokens, format!("Tokens · {cost}")),
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use objc2::{rc::Retained, runtime::AnyObject, AnyThread};
    use objc2_app_kit::{
        NSAttributedStringNSStringDrawing, NSBitmapImageFileType, NSBitmapImageRep, NSColor,
        NSDeviceRGBColorSpace, NSFont, NSFontAttributeName, NSFontWeight, NSFontWeightMedium,
        NSFontWeightRegular, NSForegroundColorAttributeName, NSGraphicsContext, NSImage,
    };
    use objc2_foundation::{
        NSAttributedString, NSData, NSDictionary, NSPoint, NSRect, NSSize, NSString,
    };

    /// Rendered at 2x: Tauri scales the image to 18pt and keeps the aspect.
    const HEIGHT: f64 = 36.0;
    const ICON_HEIGHT: f64 = 36.0;
    const ICON_GAP: f64 = 4.0;
    const PRIMARY_SIZE: f64 = 19.0;
    const SECONDARY_SIZE: f64 = 13.0;

    struct Line {
        text: Retained<NSAttributedString>,
        width: f64,
        height: f64,
    }

    impl Line {
        fn new(text: &str, size: f64, weight: NSFontWeight) -> Self {
            let font = NSFont::monospacedDigitSystemFontOfSize_weight(size, weight);
            let color = NSColor::blackColor();
            let font: &AnyObject = &font;
            let color: &AnyObject = &color;
            // SAFETY: Both keys are AppKit's documented attribute names and the
            // values have the matching NSFont/NSColor types.
            let attributes = unsafe {
                NSDictionary::from_slices(
                    &[NSFontAttributeName, NSForegroundColorAttributeName],
                    &[font, color],
                )
            };
            let text = NSString::from_str(text);
            // SAFETY: The dictionary only contains the documented font and
            // foreground-colour keys with values of matching types.
            let text = unsafe { NSAttributedString::new_with_attributes(&text, &attributes) };
            let size = text.size();
            Self {
                text,
                width: size.width,
                height: size.height,
            }
        }

        fn draw(&self, x: f64, bottom: f64) {
            self.text.drawInRect(NSRect::new(
                NSPoint::new(x, bottom),
                NSSize::new(self.width, self.height),
            ));
        }
    }

    pub(crate) fn render_png(primary: &str, secondary: &str) -> Result<Vec<u8>, String> {
        // SAFETY: These are AppKit's predefined font weight constants.
        let primary = Line::new(primary, PRIMARY_SIZE, unsafe { NSFontWeightMedium });
        let secondary = Line::new(secondary, SECONDARY_SIZE, unsafe { NSFontWeightRegular });
        let column = primary.width.max(secondary.width);
        let width = (ICON_HEIGHT + ICON_GAP + column + 1.0).ceil();
        let width = width.max(ICON_HEIGHT + ICON_GAP);

        // SAFETY: Null planes ask AppKit to allocate the buffer; all other
        // arguments are the standard 8-bit RGBA configuration.
        let bitmap = unsafe {
            NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
                NSBitmapImageRep::alloc(),
                std::ptr::null_mut(),
                width as isize,
                HEIGHT as isize,
                8,
                4,
                true,
                false,
                NSDeviceRGBColorSpace,
                0,
                0,
            )
        }
        .ok_or("无法创建菜单栏位图")?;
        let stride = bitmap.bytesPerRow() as usize;
        let buffer = bitmap.bitmapData();
        if buffer.is_null() {
            return Err("菜单栏位图没有像素缓存".into());
        }
        // Templates only care about alpha, but stale RGB would still show
        // through at antialiased edges.
        unsafe { std::ptr::write_bytes(buffer, 0u8, stride * HEIGHT as usize) };

        let context = NSGraphicsContext::graphicsContextWithBitmapImageRep(&bitmap)
            .ok_or("无法创建菜单栏绘图上下文")?;
        NSGraphicsContext::saveGraphicsState_class();
        NSGraphicsContext::setCurrentContext(Some(&context));

        let icon = NSImage::initWithData(
            NSImage::alloc(),
            &NSData::with_bytes(include_bytes!("../icons/tray-template.png")),
        );
        if let Some(icon) = icon {
            icon.drawInRect(NSRect::new(
                NSPoint::new(0.0, 0.0),
                NSSize::new(ICON_HEIGHT, ICON_HEIGHT),
            ));
        }

        let text_x = ICON_HEIGHT + ICON_GAP;
        // In the unflipped bitmap context the first line's box starts at the
        // top; the smaller line's box sits on the bottom edge. Their leading
        // boxes may overlap by a few pixels, but the glyphs do not.
        primary.draw(
            text_x + (column - primary.width) / 2.0,
            HEIGHT - primary.height,
        );
        secondary.draw(text_x + (column - secondary.width) / 2.0, 0.0);

        NSGraphicsContext::setCurrentContext(None);
        NSGraphicsContext::restoreGraphicsState_class();

        let properties = NSDictionary::<NSString, AnyObject>::new();
        // SAFETY: `bitmap` is a live bitmap representation and the empty
        // properties dictionary is valid for PNG encoding.
        let data = unsafe {
            bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &properties)
        }
        .ok_or("菜单栏图像编码失败")?;
        Ok(data.to_vec())
    }
}

#[cfg(target_os = "macos")]
pub(crate) use macos::render_png;

#[cfg(test)]
mod tests {
    use super::{format_cost, format_tokens, usage_lines};

    #[test]
    fn folds_tokens_into_chinese_units() {
        assert_eq!(format_tokens(0.0), "0");
        assert_eq!(format_tokens(1_500.0), "1500");
        assert_eq!(format_tokens(12_345.0), "1.2万");
        assert_eq!(format_tokens(24_000.0), "2.4万");
        assert_eq!(format_tokens(99_999_999.0), "1亿");
        assert_eq!(format_tokens(200_000_000.0), "2亿");
        assert_eq!(format_tokens(234_000_000.0), "2.3亿");
        assert_eq!(format_tokens(1.2e12), "1.2万亿");
        assert_eq!(format_tokens(f64::NAN), "0");
        assert_eq!(format_tokens(-10.0), "0");
    }

    #[test]
    fn keeps_cost_micro_amounts_readable() {
        assert_eq!(format_cost(0.0), "$0.00");
        assert_eq!(format_cost(0.005), "<$0.01");
        assert_eq!(format_cost(1.2), "$1.20");
    }

    #[test]
    fn compact_lines_follow_the_display_mode() {
        let body = serde_json::json!({"todayTokens": 200_000_000, "todayCostUsd": 1.2});
        assert_eq!(
            usage_lines(&body, "tokens"),
            ("2亿".into(), "Tokens".into())
        );
        assert_eq!(usage_lines(&body, "cost"), ("$1.20".into(), "费用".into()));
        assert_eq!(
            usage_lines(&body, "both"),
            ("2亿".into(), "Tokens · $1.20".into())
        );
    }
}
