//! Below full opacity the page paints its own tint over a clear window. At full opacity
//! WindowServer can treat the windows behind it as covered (_specs/052-ten-times-lighter, A20).

#[cfg(target_os = "macos")]
use objc2::msg_send;
#[cfg(target_os = "macos")]
use objc2::runtime::AnyObject;
use tauri::window::Color;
use tauri::{Runtime, Webview};

use crate::browser::from_main;

/// Whether `opacity` produces a solid (opaque) window. Non-finite values default to solid.
fn is_solid(opacity: f64) -> bool {
    !opacity.is_finite() || opacity >= 1.0
}

/// A translucent window has no shadow: avoid rebuilding a window-sized alpha mask as the page changes.
#[tauri::command]
pub fn window_backdrop<R: Runtime>(
    webview: Webview<R>,
    opacity: f64,
    color: [u8; 3],
) -> Result<(), String> {
    from_main(&webview)?;
    let solid = is_solid(opacity);
    let [red, green, blue] = color;
    // The webview draws no background of its own, so this is what shows wherever the page has not drawn yet, as in a
    // resize: the theme's color, or nothing at all.
    let under = if solid {
        Color(red, green, blue, 255)
    } else {
        Color(0, 0, 0, 0)
    };
    let window = webview.window();
    window
        .set_background_color(Some(under))
        .map_err(|error| error.to_string())?;
    #[cfg(target_os = "macos")]
    if let Ok(ns_window) = window.ns_window() {
        // SAFETY: Tauri hands the live NSWindow of this window, and a command that is not async runs on the main
        // thread, where AppKit takes these. setOpaque: and setHasShadow: take a BOOL, invalidateShadow nothing.
        let ns_window = unsafe { &*(ns_window as *const AnyObject) };
        unsafe {
            let _: () = msg_send![ns_window, setOpaque: solid];
            let _: () = msg_send![ns_window, setHasShadow: solid];
            if solid {
                let _: () = msg_send![ns_window, invalidateShadow];
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::is_solid;

    #[test]
    fn only_solid_windows_are_opaque_and_cast_a_shadow() {
        assert!(is_solid(1.0));
        assert!(is_solid(1.5));
        assert!(is_solid(f64::NAN));
        assert!(is_solid(f64::INFINITY));
        assert!(!is_solid(0.95));
        assert!(!is_solid(0.7));
        assert!(!is_solid(0.1));
    }
}
