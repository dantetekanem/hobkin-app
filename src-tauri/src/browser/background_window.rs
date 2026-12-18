//! Keeps offscreen background Canvas and Routine `WebviewWindow` instances unoccluded on macOS so WebKit
//! does not freeze `requestAnimationFrame`, CSS animations, CSS transitions, or Web Animations (`Element.animate`).
//!
//! When an `NSWindow` is ordered out (`.visible(false)`), macOS WindowServer clears `NSWindowOcclusionStateVisible`,
//! causing WebKit to report `document.visibilityState = "hidden"` and stall animated UI (such as Material 3 /
//! Angular Material dialogs) at `opacity: 0`. Anchoring a non-focusable, click-through, zero-alpha window
//! (`sharingType = None`, excluded from Window menu, Exposé, cycling, and tiling) so only a 1×1 pt corner pixel
//! overlaps the outermost display preserves `NSWindowOcclusionStateVisible` without painting anything on screen,
//! capturing in screen sharing, intercepting input, or stealing focus.

#[cfg(not(target_os = "macos"))]
use tauri::{Runtime, WebviewWindow};

/// `NSWindowOcclusionStateVisible` (`1UL << 1` in AppKit `NSWindow.h`).
pub(crate) const NS_WINDOW_OCCLUSION_STATE_VISIBLE: usize = 1 << 1;

#[cfg(any(target_os = "macos", test))]
const NS_WINDOW_SHARING_NONE: usize = 0;
#[cfg(any(target_os = "macos", test))]
const NS_WINDOW_SHARING_READ_ONLY: usize = 1;
#[cfg(any(target_os = "macos", test))]
const NS_WINDOW_ANIMATION_BEHAVIOR_DEFAULT: isize = 0;
#[cfg(any(target_os = "macos", test))]
const NS_WINDOW_ANIMATION_BEHAVIOR_NONE: isize = 2;
#[cfg(any(target_os = "macos", test))]
const NS_NORMAL_WINDOW_LEVEL: isize = 0;
#[cfg(any(target_os = "macos", test))]
const NS_STATUS_WINDOW_LEVEL: isize = 25;

// Strictly one flag from each mutually exclusive AppKit `NSWindowCollectionBehavior` group:
// - Spaces: CanJoinAllSpaces (1 << 0)
// - Exposé: Stationary (1 << 4)
// - Cycle: IgnoresCycle (1 << 6)
// - Fullscreen: FullScreenAuxiliary (1 << 8)
// - Tiling: FullScreenDisallowsTiling (1 << 12)
// - Application sets / Stage Manager: CanJoinAllApplications (1 << 18)
#[cfg(any(target_os = "macos", test))]
const BACKGROUND_COLLECTION_BEHAVIOR: usize =
    (1 << 0) | (1 << 4) | (1 << 6) | (1 << 8) | (1 << 12) | (1 << 18);

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct ScreenRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl ScreenRect {
    fn is_valid(self) -> bool {
        self.x.is_finite()
            && self.y.is_finite()
            && self.width.is_finite()
            && self.height.is_finite()
            && self.width > 0.0
            && self.height > 0.0
    }

    fn max_x(self) -> f64 {
        self.x + self.width
    }
}

/// Computes an AppKit bottom-left window origin so only a 1×1 pt corner of the window overlaps
/// the bottom-right corner of the rightmost display, avoiding dead space on multi-monitor layouts.
pub(crate) fn anchor_origin(screens: &[ScreenRect], width: f64, height: f64) -> (f64, f64) {
    let valid_height = if height.is_finite() && height > 0.0 {
        height
    } else {
        1.0
    };
    let _ = width;
    let best = screens
        .iter()
        .copied()
        .filter(|screen| screen.is_valid())
        .max_by(|a, b| {
            a.max_x()
                .total_cmp(&b.max_x())
                .then_with(|| b.y.total_cmp(&a.y))
        });
    match best {
        Some(screen) => (screen.max_x() - 1.0, screen.y - valid_height + 1.0),
        None => (0.0, 0.0),
    }
}

pub(crate) fn is_occlusion_visible(occlusion_state: usize) -> bool {
    (occlusion_state & NS_WINDOW_OCCLUSION_STATE_VISIBLE) != 0
}

#[cfg(target_os = "macos")]
mod macos {
    use super::{
        anchor_origin, is_occlusion_visible, ScreenRect, BACKGROUND_COLLECTION_BEHAVIOR,
        NS_NORMAL_WINDOW_LEVEL, NS_STATUS_WINDOW_LEVEL, NS_WINDOW_ANIMATION_BEHAVIOR_DEFAULT,
        NS_WINDOW_ANIMATION_BEHAVIOR_NONE, NS_WINDOW_SHARING_NONE, NS_WINDOW_SHARING_READ_ONLY,
    };
    use objc2::{
        msg_send,
        runtime::{AnyClass, AnyObject},
    };
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    use tauri::{Runtime, WebviewWindow};

    /// Reads all active macOS display frames in AppKit screen coordinates.
    ///
    /// # Safety
    /// Must run on the AppKit main thread.
    unsafe fn screen_rects() -> Vec<ScreenRect> {
        let Some(ns_screen_cls) = AnyClass::get(c"NSScreen") else {
            return Vec::new();
        };
        let screens: *mut AnyObject = msg_send![ns_screen_cls, screens];
        if screens.is_null() {
            return Vec::new();
        }
        let count: usize = msg_send![screens, count];
        let mut rects = Vec::with_capacity(count);
        for idx in 0..count {
            let screen: *mut AnyObject = msg_send![screens, objectAtIndex: idx];
            if screen.is_null() {
                continue;
            }
            let frame: NSRect = msg_send![screen, frame];
            rects.push(ScreenRect {
                x: frame.origin.x,
                y: frame.origin.y,
                width: frame.size.width,
                height: frame.size.height,
            });
        }
        rects
    }

    /// Configures `ns_window` as an invisible, click-through, non-capturable window anchored to a
    /// 1×1 pt corner pixel so WebKit keeps rendering and animations active without showing UI.
    ///
    /// # Safety
    /// Must run on the AppKit main thread with a live `NSWindow` reference.
    unsafe fn apply_background_attributes(
        ns_window: &AnyObject,
        default_width: f64,
        default_height: f64,
    ) {
        let current: NSRect = msg_send![ns_window, frame];
        let width = if current.size.width.is_finite() && current.size.width > 0.0 {
            current.size.width
        } else {
            default_width
        };
        let height = if current.size.height.is_finite() && current.size.height > 0.0 {
            current.size.height
        } else {
            default_height
        };
        let screens = screen_rects();
        let (origin_x, origin_y) = anchor_origin(&screens, width, height);
        let target = NSRect::new(NSPoint::new(origin_x, origin_y), NSSize::new(width, height));

        let _: () = msg_send![ns_window, setHasShadow: false];
        let _: () = msg_send![ns_window, setAlphaValue: 0.0_f64];
        let _: () = msg_send![ns_window, setIgnoresMouseEvents: true];
        let _: () = msg_send![ns_window, setExcludedFromWindowsMenu: true];
        let _: () = msg_send![ns_window, setHidesOnDeactivate: false];
        let _: () = msg_send![ns_window, setAnimationBehavior: NS_WINDOW_ANIMATION_BEHAVIOR_NONE];
        let _: () = msg_send![ns_window, setSharingType: NS_WINDOW_SHARING_NONE];
        let _: () = msg_send![ns_window, setLevel: NS_STATUS_WINDOW_LEVEL];
        let _: () = msg_send![ns_window, setCollectionBehavior: BACKGROUND_COLLECTION_BEHAVIOR];
        let _: () = msg_send![ns_window, setFrame: target, display: false];
        let _: () = msg_send![ns_window, orderFrontRegardless];
    }

    pub(crate) fn activate<R: Runtime>(
        win: &WebviewWindow<R>,
        default_width: f64,
        default_height: f64,
    ) {
        let _ = win.with_webview(move |platform| {
            // SAFETY: `with_webview` runs on the AppKit main thread with a live `NSWindow` pointer.
            unsafe {
                if let Some(ns_window) = platform.ns_window().cast::<AnyObject>().as_ref() {
                    apply_background_attributes(ns_window, default_width, default_height);
                }
            }
        });
    }

    pub(crate) fn ensure_active<R: Runtime>(
        win: &WebviewWindow<R>,
        default_width: f64,
        default_height: f64,
    ) {
        let _ = win.with_webview(move |platform| {
            // SAFETY: `with_webview` runs on the AppKit main thread with a live `NSWindow` pointer.
            unsafe {
                if let Some(ns_window) = platform.ns_window().cast::<AnyObject>().as_ref() {
                    let occlusion: usize = msg_send![ns_window, occlusionState];
                    if !is_occlusion_visible(occlusion) {
                        apply_background_attributes(ns_window, default_width, default_height);
                    }
                }
            }
        });
    }

    /// Restores normal interactive window attributes and centers on screen before `RoutineStep::Handoff` shows it.
    pub(crate) fn restore_for_handoff<R: Runtime>(win: &WebviewWindow<R>) {
        let _ = win.with_webview(|platform| {
            // SAFETY: `with_webview` runs on the AppKit main thread with a live `NSWindow` pointer.
            unsafe {
                if let Some(ns_window) = platform.ns_window().cast::<AnyObject>().as_ref() {
                    let _: () = msg_send![ns_window, setCollectionBehavior: 0_usize];
                    let _: () = msg_send![ns_window, setLevel: NS_NORMAL_WINDOW_LEVEL];
                    let _: () = msg_send![ns_window, setSharingType: NS_WINDOW_SHARING_READ_ONLY];
                    let _: () =
                        msg_send![ns_window, setAnimationBehavior: NS_WINDOW_ANIMATION_BEHAVIOR_DEFAULT];
                    let _: () = msg_send![ns_window, setExcludedFromWindowsMenu: false];
                    let _: () = msg_send![ns_window, setIgnoresMouseEvents: false];
                    let _: () = msg_send![ns_window, setHasShadow: true];
                    let _: () = msg_send![ns_window, center];
                    let _: () = msg_send![ns_window, setAlphaValue: 1.0_f64];
                }
            }
        });
    }
}

#[cfg(target_os = "macos")]
pub(crate) use macos::{activate, ensure_active, restore_for_handoff};

#[cfg(not(target_os = "macos"))]
pub(crate) fn activate<R: Runtime>(
    _win: &WebviewWindow<R>,
    _default_width: f64,
    _default_height: f64,
) {
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn ensure_active<R: Runtime>(
    _win: &WebviewWindow<R>,
    _default_width: f64,
    _default_height: f64,
) {
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn restore_for_handoff<R: Runtime>(_win: &WebviewWindow<R>) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn anchor_origin_places_one_pixel_corner_on_single_display() {
        let screens = [ScreenRect {
            x: 0.0,
            y: 0.0,
            width: 1440.0,
            height: 900.0,
        }];
        let (x, y) = anchor_origin(&screens, 1280.0, 900.0);
        assert_eq!((x, y), (1439.0, -899.0));
        // Window spans [1439, 2719] x [-899, 1], overlapping [1439, 1440] x [0, 1] (1x1 pt).
        assert_eq!(x + 1.0, 1440.0);
        assert_eq!(y + 900.0, 1.0);
    }

    #[test]
    fn anchor_origin_avoids_dead_space_on_offset_multi_monitor_layouts() {
        let screens = [
            ScreenRect {
                x: 0.0,
                y: 0.0,
                width: 1728.0,
                height: 1117.0,
            },
            ScreenRect {
                x: 1728.0,
                y: 500.0,
                width: 2560.0,
                height: 1440.0,
            },
        ];
        let (x, y) = anchor_origin(&screens, 1280.0, 900.0);
        assert_eq!((x, y), (4287.0, -399.0));
        // Corner pixel (4287, 500) lies strictly inside the rightmost screen [1728, 4288] x [500, 1940].
        assert!((1728.0..4288.0).contains(&x));
        let top_pixel_y = y + 900.0 - 1.0;
        assert!((500.0..1940.0).contains(&top_pixel_y));
    }

    #[test]
    fn anchor_origin_prefers_lowest_display_on_equal_right_edge_and_handles_empty_or_invalid() {
        let stacked = [
            ScreenRect {
                x: 0.0,
                y: 1080.0,
                width: 1920.0,
                height: 1080.0,
            },
            ScreenRect {
                x: 0.0,
                y: 0.0,
                width: 1920.0,
                height: 1080.0,
            },
        ];
        assert_eq!(anchor_origin(&stacked, 1280.0, 900.0), (1919.0, -899.0));

        let with_left_negative = [
            ScreenRect {
                x: -1920.0,
                y: -200.0,
                width: 1920.0,
                height: 1080.0,
            },
            ScreenRect {
                x: 0.0,
                y: 0.0,
                width: 1440.0,
                height: 900.0,
            },
        ];
        assert_eq!(
            anchor_origin(&with_left_negative, 1280.0, 900.0),
            (1439.0, -899.0)
        );

        assert_eq!(anchor_origin(&[], 1280.0, 900.0), (0.0, 0.0));
        assert_eq!(
            anchor_origin(
                &[ScreenRect {
                    x: 0.0,
                    y: 0.0,
                    width: 0.0,
                    height: 900.0
                }],
                1280.0,
                900.0
            ),
            (0.0, 0.0)
        );
    }

    #[test]
    fn occlusion_and_collection_behavior_invariants_match_appkit_rules() {
        assert!(!is_occlusion_visible(0));
        assert!(is_occlusion_visible(NS_WINDOW_OCCLUSION_STATE_VISIBLE));
        assert!(is_occlusion_visible(0b111));

        // Mutually exclusive AppKit collection behavior groups must each have at most one bit set.
        let groups: [usize; 6] = [
            (1 << 0) | (1 << 1),               // CanJoinAllSpaces vs MoveToActiveSpace
            (1 << 2) | (1 << 3) | (1 << 4),    // Managed vs Transient vs Stationary
            (1 << 5) | (1 << 6),               // ParticipatesInCycle vs IgnoresCycle
            (1 << 7) | (1 << 8) | (1 << 9),    // FullScreenPrimary / Auxiliary / None
            (1 << 11) | (1 << 12),             // FullScreenAllowsTiling vs DisallowsTiling
            (1 << 16) | (1 << 17) | (1 << 18), // Primary / Auxiliary / CanJoinAllApplications
        ];
        for group in groups {
            assert!(
                (BACKGROUND_COLLECTION_BEHAVIOR & group).count_ones() <= 1,
                "collection behavior group {group:#x} has conflicting bits set"
            );
        }
        assert_eq!(NS_WINDOW_SHARING_NONE, 0);
        assert_eq!(NS_WINDOW_SHARING_READ_ONLY, 1);
        assert_eq!(NS_WINDOW_ANIMATION_BEHAVIOR_DEFAULT, 0);
        assert_eq!(NS_WINDOW_ANIMATION_BEHAVIOR_NONE, 2);
        assert_eq!(NS_NORMAL_WINDOW_LEVEL, 0);
        assert_eq!(NS_STATUS_WINDOW_LEVEL, 25);
    }
}
