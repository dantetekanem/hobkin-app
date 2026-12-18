//! What is behind the window's page (_specs/052-ten-times-lighter, A20). The window starts transparent with the desktop
//! blurred behind it, so a background opacity below 1 lets the desktop show. Keep that blur independent of the page's
//! animations where possible. At opacity 1, remove the effect and make the window opaque in the theme's color so
//! WindowServer can treat windows behind it as covered.

#[cfg(target_os = "macos")]
mod layer;

#[cfg(target_os = "macos")]
use objc2::msg_send;
#[cfg(target_os = "macos")]
use objc2::runtime::AnyObject;
use tauri::window::Color;
use tauri::{Runtime, Webview};

use crate::browser::from_main;

/// How far the desktop behind the transparent window is blurred by default, like Ghostty's background-blur.
const BACKGROUND_BLUR_RADIUS: i32 = 20;
const MIN_BLUR_RADIUS: i32 = 0;

/// Whether `opacity` produces a solid (opaque) window. Non-finite values default to solid.
fn is_solid(opacity: f64) -> bool {
    !opacity.is_finite() || opacity >= 1.0
}

/// Whether the native macOS window keeps a dynamic drop shadow.
/// Solid windows keep their shadow; translucent windows disable it so WindowServer does not
/// re-rasterize an alpha-channel shadow mask over the whole window on every compositor commit.
fn window_has_shadow(opacity: f64) -> bool {
    is_solid(opacity)
}

/// Computes the native macOS backdrop blur radius in points.
/// Opaque windows (opacity >= 1.0 or non-finite) always disable blur (0); translucent windows clamp the requested
/// radius into `0..=20` and fall back to the default (20) when omitted.
fn effective_blur_radius(opacity: f64, blur: Option<i32>) -> i32 {
    if is_solid(opacity) {
        return MIN_BLUR_RADIUS;
    }
    blur.unwrap_or(BACKGROUND_BLUR_RADIUS)
        .clamp(MIN_BLUR_RADIUS, BACKGROUND_BLUR_RADIUS)
}

#[cfg(target_os = "macos")]
extern "C" {
    // Undocumented CoreGraphics/SkyLight calls (32-bit CGSConnectionID and CGSWindowID),
    // the ones Ghostty and Terminal.app use for a blurred translucent window.
    fn CGSDefaultConnectionForThread() -> std::ffi::c_int;
    fn CGSSetWindowBackgroundBlurRadius(
        connection: std::ffi::c_int,
        window: std::ffi::c_int,
        radius: std::ffi::c_int,
    ) -> std::ffi::c_int;
}

/// Blurs what is behind the window by `radius` points, or not at all with 0.
#[cfg(target_os = "macos")]
fn blur(ns_window: &AnyObject, radius: i32) {
    // Keep exactly one blur. Clear the legacy window-wide effect when the independent layer
    // handles the desktop, and also clear it when the page asks for no blur.
    let window_radius = if layer::replace(ns_window, radius).is_some() {
        0
    } else {
        radius
    };
    // SAFETY: ns_window is the live NSWindow of this window; windowNumber takes no arguments and returns an NSInteger.
    unsafe {
        let number: isize = msg_send![ns_window, windowNumber];
        let Ok(window_id) = std::ffi::c_int::try_from(number) else {
            return;
        };
        let _ = CGSSetWindowBackgroundBlurRadius(
            CGSDefaultConnectionForThread(),
            window_id,
            window_radius,
        );
    }
}

/// Blurs what is behind the window as it opens. The window stays transparent without a dynamic drop shadow, so the
/// app's own background opacity decides how much shows, until the page says otherwise with `window_backdrop`.
#[cfg(target_os = "macos")]
pub fn blur_behind(window: &tauri::WebviewWindow) {
    let Ok(ns_window) = window.ns_window() else { return };
    // SAFETY: Tauri hands the live NSWindow of this window on the main thread during setup.
    let ns_window = unsafe { &*(ns_window as *const AnyObject) };
    unsafe {
        let _: () = msg_send![ns_window, setHasShadow: false];
    }
    blur(ns_window, BACKGROUND_BLUR_RADIUS);
}

/// How much of the page's own background shows, from 0 to 1, its color, and optional blur radius (0..=20 pt).
/// At 1 the window is opaque in that color with its native shadow on and blur always disabled (0). Below 1 it is
/// transparent with its dynamic shadow disabled and the desktop blurred behind it at `blur` (defaulting to 20 pt).
#[tauri::command]
pub fn window_backdrop<R: Runtime>(
    webview: Webview<R>,
    opacity: f64,
    color: [u8; 3],
    blur: Option<i32>,
) -> Result<(), String> {
    from_main(&webview)?;
    let solid = is_solid(opacity);
    let shadow = window_has_shadow(opacity);
    let [red, green, blue] = color;
    // The webview draws no background of its own, so this is what shows wherever the page has not drawn yet, as in a
    // resize: the theme's color, or nothing at all.
    let under = if solid { Color(red, green, blue, 255) } else { Color(0, 0, 0, 0) };
    let window = webview.window();
    window.set_background_color(Some(under)).map_err(|error| error.to_string())?;
    #[cfg(target_os = "macos")]
    if let Ok(ns_window) = window.ns_window() {
        // SAFETY: Tauri hands the live NSWindow of this window, and a command that is not async runs on the main
        // thread, where AppKit takes these. setOpaque: and setHasShadow: take a BOOL, invalidateShadow nothing.
        let ns_window = unsafe { &*(ns_window as *const AnyObject) };
        unsafe {
            let _: () = msg_send![ns_window, setOpaque: solid];
            let _: () = msg_send![ns_window, setHasShadow: shadow];
            if shadow {
                let _: () = msg_send![ns_window, invalidateShadow];
            }
        }
        self::blur(ns_window, effective_blur_radius(opacity, blur));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{effective_blur_radius, window_has_shadow, BACKGROUND_BLUR_RADIUS};

    #[test]
    fn opaque_always_disables_blur() {
        assert_eq!(effective_blur_radius(1.0, None), 0);
        assert_eq!(effective_blur_radius(1.0, Some(20)), 0);
        assert_eq!(effective_blur_radius(1.0, Some(12)), 0);
        assert_eq!(effective_blur_radius(1.5, Some(20)), 0);
        assert_eq!(effective_blur_radius(f64::NAN, Some(20)), 0);
        assert_eq!(effective_blur_radius(f64::INFINITY, Some(20)), 0);
    }

    #[test]
    fn translucent_preserves_default_and_clamps_blur_levels() {
        assert_eq!(effective_blur_radius(0.7, None), BACKGROUND_BLUR_RADIUS);
        assert_eq!(effective_blur_radius(0.7, Some(0)), 0);
        assert_eq!(effective_blur_radius(0.7, Some(6)), 6);
        assert_eq!(effective_blur_radius(0.7, Some(12)), 12);
        assert_eq!(effective_blur_radius(0.7, Some(20)), 20);
        assert_eq!(effective_blur_radius(0.7, Some(-4)), 0);
        assert_eq!(effective_blur_radius(0.7, Some(48)), BACKGROUND_BLUR_RADIUS);
    }

    #[test]
    fn translucent_disables_native_shadow_for_compositor() {
        assert!(window_has_shadow(1.0));
        assert!(window_has_shadow(1.5));
        assert!(window_has_shadow(f64::NAN));
        assert!(window_has_shadow(f64::INFINITY));
        assert!(!window_has_shadow(0.95));
        assert!(!window_has_shadow(0.7));
        assert!(!window_has_shadow(0.1));
    }
}
