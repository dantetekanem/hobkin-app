//! Run fixed interactions in WebKit's client world. A site's scripts share the DOM, not the agent's globals or refs.
use super::{text, Browser, Ordering};
use block2::RcBlock;
use objc2::{
    msg_send,
    runtime::{AnyClass, AnyObject},
};
use objc2_foundation::{NSError, NSPoint, NSRect, NSString};
use std::{ptr, sync::mpsc, time::Duration};
use tauri::{Manager, Runtime, Webview};

/// Maximum PNG snapshot size copied out of AppKit memory (32 MiB).
const MAX_SNAPSHOT_BYTES: usize = 32 * 1024 * 1024;
/// Fixed read-only console collector expression evaluated in pageWorld (zero agent input).
const READ_CONSOLE_SCRIPT: &str = "(() => { const fn = window[Symbol.for('__hobkin_console_v1')]; return typeof fn === 'function' ? fn() : '[]'; })()";

fn ready<R: Runtime>(view: &Webview<R>) -> bool {
    let state = view.state::<Browser>();
    state.current().as_deref() == Some(view.label()) && state.visible.load(Ordering::Acquire)
}

fn eval_in_world<R: Runtime>(
    view: &Webview<R>,
    script: String,
    page_world: bool,
    timeout: Duration,
) -> Result<String, String> {
    let (tx, rx) = mpsc::channel();
    let held = view.clone();
    view.with_webview(move |platform| {
        if !ready(&held) {
            let _ = tx.send(Err("The visible canvas changed.".into()));
            return;
        }
        let Some(ns_string_cls) = AnyClass::get(c"NSString") else {
            let _ = tx.send(Err("AppKit NSString class unavailable.".into()));
            return;
        };
        let Some(world_cls) = AnyClass::get(c"WKContentWorld") else {
            let _ = tx.send(Err("WebKit WKContentWorld class unavailable.".into()));
            return;
        };
        let completion = RcBlock::new(move |value: *mut AnyObject, error: *mut NSError| {
            // SAFETY: WebKit supplies its result and NSError for the lifetime of this callback. Only NSString is read.
            let result = unsafe {
                if !error.is_null() {
                    Err((*error).localizedDescription().to_string())
                } else if value.is_null() {
                    Err("No result from WebKit.".into())
                } else {
                    let is_string: bool = msg_send![value, isKindOfClass: ns_string_cls];
                    if is_string {
                        Ok((&*value.cast::<NSString>()).to_string())
                    } else {
                        Err("WebKit did not return an interaction result.".into())
                    }
                }
            };
            let _ = tx.send(result);
        });
        // SAFETY: with_webview runs on the main thread; WebKit copies the completion block. No IPC capability is given to the site.
        unsafe {
            let wk = &*platform.inner().cast::<AnyObject>();
            let world: *mut AnyObject = if page_world {
                msg_send![world_cls, pageWorld]
            } else {
                msg_send![world_cls, defaultClientWorld]
            };
            let _: () = msg_send![
                wk,
                evaluateJavaScript: &*NSString::from_str(&script),
                inFrame: ptr::null_mut::<AnyObject>(),
                inContentWorld: world,
                completionHandler: &*completion
            ];
        }
    })
    .map_err(text)?;
    rx.recv_timeout(timeout).map_err(|_| {
        "WebKit did not confirm the action. Inspect the page before retrying.".to_owned()
    })?
}

pub fn interact<R: Runtime>(view: &Webview<R>, script: String) -> Result<String, String> {
    eval_in_world(view, script, false, Duration::from_secs(8))
}

/// Reads buffered console messages and uncaught page errors from the initialization script's ring buffer.
pub fn read_console<R: Runtime>(view: &Webview<R>) -> Result<String, String> {
    eval_in_world(view, READ_CONSOLE_SCRIPT.to_owned(), true, Duration::from_secs(5))
}

/// Captures a PNG screenshot of the live WKWebView via Apple's native snapshot API.
pub fn snapshot_png<R: Runtime>(view: &Webview<R>, expected: String) -> Result<Vec<u8>, String> {
    let (tx, rx) = mpsc::channel();
    let held = view.clone();
    view.with_webview(move |platform| {
        let Some(bitmap_cls) = AnyClass::get(c"NSBitmapImageRep") else {
            let _ = tx.send(Err("AppKit NSBitmapImageRep class unavailable.".into()));
            return;
        };
        let Some(dict_cls) = AnyClass::get(c"NSDictionary") else {
            let _ = tx.send(Err("Foundation NSDictionary class unavailable.".into()));
            return;
        };
        // SAFETY: with_webview executes on the main AppKit thread while `wk` is alive.
        unsafe {
            let wk = &*platform.inner().cast::<AnyObject>();
            if !ready(&held) || !at_url(wk, &expected) {
                let _ = tx.send(Err("The canvas page changed.".into()));
                return;
            }
            let completion = RcBlock::new(move |image: *mut AnyObject, error: *mut NSError| {
                // SAFETY: `image` and `error` are valid for this completion block on the main thread.
                let outcome = if !error.is_null() {
                    Err((*error).localizedDescription().to_string())
                } else if image.is_null() {
                    Err("WebKit returned no screenshot image.".into())
                } else {
                    let tiff: *mut AnyObject = msg_send![image, TIFFRepresentation];
                    if tiff.is_null() {
                        Err("Could not encode screenshot image.".into())
                    } else {
                        let rep: *mut AnyObject = msg_send![bitmap_cls, imageRepWithData: tiff];
                        if rep.is_null() {
                            Err("Could not create bitmap representation for screenshot.".into())
                        } else {
                            let empty: *mut AnyObject = msg_send![dict_cls, dictionary];
                            // NSBitmapImageFileTypePNG == 4
                            let png: *mut AnyObject = msg_send![rep, representationUsingType: 4usize, properties: empty];
                            if png.is_null() {
                                Err("Could not encode PNG screenshot.".into())
                            } else {
                                let len: usize = msg_send![png, length];
                                let bytes: *const u8 = msg_send![png, bytes];
                                if bytes.is_null() || len == 0 || len > MAX_SNAPSHOT_BYTES {
                                    Err("Screenshot PNG size is invalid.".into())
                                } else {
                                    Ok(std::slice::from_raw_parts(bytes, len).to_vec())
                                }
                            }
                        }
                    }
                };
                let _ = tx.send(outcome);
            });
            let _: () = msg_send![
                wk,
                takeSnapshotWithConfiguration: ptr::null_mut::<AnyObject>(),
                completionHandler: &*completion
            ];
        }
    })
    .map_err(text)?;
    rx.recv_timeout(Duration::from_secs(10))
        .map_err(|_| "WebKit did not finish capturing the screenshot.".to_owned())?
}

// Only send input to this webview, never to the OS event queue, a file picker, or an unrelated window.
unsafe fn at_url(wk: &AnyObject, expected: &str) -> bool {
    let url: *mut AnyObject = msg_send![wk, URL];
    if url.is_null() {
        return false;
    }
    let address: *mut NSString = msg_send![url, absoluteString];
    !address.is_null() && (*address).to_string() == expected
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum MouseButton {
    Left,
    Right,
    Middle,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct PointerOptions {
    pub button: MouseButton,
    pub clicks: u8,
    pub modifiers: usize,
}

impl Default for PointerOptions {
    fn default() -> Self {
        Self {
            button: MouseButton::Left,
            clicks: 1,
            modifiers: 0,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Pointer {
    Hover,
    Click(PointerOptions),
    Upload,
}

/// Converts modifier names ("shift", "ctrl", "alt", "meta"/"cmd") to AppKit NSEventModifierFlags.
pub fn modifier_flags(modifiers: &[String]) -> Result<usize, String> {
    let mut flags = 0usize;
    for modifier in modifiers {
        flags |= match modifier.to_ascii_lowercase().as_str() {
            "shift" => 1 << 17,
            "control" | "ctrl" => 1 << 18,
            "alt" | "option" => 1 << 19,
            "meta" | "command" | "cmd" => 1 << 20,
            _ => return Err(format!("Unknown modifier: {modifier}.")),
        };
    }
    Ok(flags)
}

unsafe fn normalized_to_window_and_hit(
    wk: &AnyObject,
    x: f64,
    y: f64,
) -> Result<(NSPoint, *mut AnyObject), String> {
    let bounds: NSRect = msg_send![wk, bounds];
    let flipped: bool = msg_send![wk, isFlipped];
    let point = NSPoint::new(
        bounds.origin.x + x * bounds.size.width,
        bounds.origin.y + (if flipped { y } else { 1.0 - y }) * bounds.size.height,
    );
    let location: NSPoint = msg_send![wk, convertPoint: point, toView: ptr::null_mut::<AnyObject>()];
    let parent: *mut AnyObject = msg_send![wk, superview];
    let local: NSPoint = msg_send![wk, convertPoint: point, toView: parent];
    let hit: *mut AnyObject = msg_send![wk, hitTest: local];
    if hit.is_null() {
        return Err("The control cannot be hit.".into());
    }
    Ok((location, hit))
}

struct MouseEventSpec {
    kind: usize,
    location: NSPoint,
    modifiers: usize,
    window_number: isize,
    click_count: isize,
    pressure: f32,
}

unsafe fn send_mouse(
    ns_event_cls: &AnyClass,
    hit: *mut AnyObject,
    spec: MouseEventSpec,
) -> Result<(), String> {
    let event: *mut AnyObject = msg_send![
        ns_event_cls,
        mouseEventWithType: spec.kind,
        location: spec.location,
        modifierFlags: spec.modifiers,
        timestamp: 0.0f64,
        windowNumber: spec.window_number,
        context: ptr::null_mut::<AnyObject>(),
        eventNumber: 0isize,
        clickCount: spec.click_count,
        pressure: spec.pressure
    ];
    if event.is_null() {
        return Err("Cannot create a pointer event.".into());
    }
    match spec.kind {
        1 => {
            let _: () = msg_send![hit, mouseDown: event];
        }
        2 => {
            let _: () = msg_send![hit, mouseUp: event];
        }
        3 => {
            let _: () = msg_send![hit, rightMouseDown: event];
        }
        4 => {
            let _: () = msg_send![hit, rightMouseUp: event];
        }
        6 => {
            let _: () = msg_send![hit, mouseDragged: event];
        }
        25 => {
            let _: () = msg_send![hit, otherMouseDown: event];
        }
        26 => {
            let _: () = msg_send![hit, otherMouseUp: event];
        }
        _ => {
            let _: () = msg_send![hit, mouseMoved: event];
        }
    }
    Ok(())
}

pub fn pointer<R: Runtime>(
    view: &Webview<R>,
    point: &str,
    expected: String,
    action: Pointer,
) -> Result<String, String> {
    let [x, y]: [f64; 2] = serde_json::from_str(point).map_err(text)?;
    if ![x, y].iter().all(|v| (0.0..=1.0).contains(v)) {
        return Err("Control is outside the canvas.".into());
    }
    let held = view.clone();
    let (tx, rx) = mpsc::channel();
    view.with_webview(move |platform| {
        // SAFETY: WKWebView is the child on its AppKit thread; hitTest is restricted to descendants of that view.
        let result = (|| unsafe {
            let Some(ns_event_cls) = AnyClass::get(c"NSEvent") else {
                return Err("AppKit NSEvent class unavailable.".into());
            };
            let wk = &*platform.inner().cast::<AnyObject>();
            if !ready(&held) || !at_url(wk, &expected) {
                return Err("The canvas page changed.".into());
            }
            let win: *mut AnyObject = msg_send![wk, window];
            if win.is_null() {
                return Err("The canvas is closed.".into());
            }
            let (location, hit) = normalized_to_window_and_hit(wk, x, y)?;
            let number: isize = msg_send![win, windowNumber];
            match action {
                Pointer::Hover => {
                    send_mouse(ns_event_cls, hit, MouseEventSpec { kind: 5, location, modifiers: 0, window_number: number, click_count: 0, pressure: 0.0 })?;
                    Ok("Hovered over the control.".into())
                }
                Pointer::Upload => {
                    send_mouse(ns_event_cls, hit, MouseEventSpec { kind: 5, location, modifiers: 0, window_number: number, click_count: 0, pressure: 0.0 })?;
                    send_mouse(ns_event_cls, hit, MouseEventSpec { kind: 1, location, modifiers: 0, window_number: number, click_count: 1, pressure: 1.0 })?;
                    send_mouse(ns_event_cls, hit, MouseEventSpec { kind: 2, location, modifiers: 0, window_number: number, click_count: 1, pressure: 0.0 })?;
                    Ok("Activated the file picker. Verify the selected count before submitting.".into())
                }
                Pointer::Click(opts) => {
                    let (down_kind, up_kind) = match opts.button {
                        MouseButton::Left => (1usize, 2usize),
                        MouseButton::Right => (3usize, 4usize),
                        MouseButton::Middle => (25usize, 26usize),
                    };
                    let clicks = opts.clicks.clamp(1, 3);
                    send_mouse(ns_event_cls, hit, MouseEventSpec { kind: 5, location, modifiers: opts.modifiers, window_number: number, click_count: 0, pressure: 0.0 })?;
                    for count in 1..=clicks {
                        send_mouse(ns_event_cls, hit, MouseEventSpec { kind: down_kind, location, modifiers: opts.modifiers, window_number: number, click_count: isize::from(count), pressure: 1.0 })?;
                        send_mouse(ns_event_cls, hit, MouseEventSpec { kind: up_kind, location, modifiers: opts.modifiers, window_number: number, click_count: isize::from(count), pressure: 0.0 })?;
                    }
                    Ok(match (opts.button, clicks) {
                        (MouseButton::Right, _) => "Right-clicked the canvas.",
                        (MouseButton::Middle, _) => "Middle-clicked the canvas.",
                        (MouseButton::Left, 2) => "Double-clicked the canvas.",
                        (MouseButton::Left, 3) => "Triple-clicked the canvas.",
                        _ => "Clicked the canvas control.",
                    }
                    .into())
                }
            }
        })();
        let _ = tx.send(result);
    })
    .map_err(text)?;
    rx.recv_timeout(Duration::from_secs(if action == Pointer::Upload { 240 } else { 8 }))
        .map_err(|_| "The canvas did not confirm the pointer event.".to_string())?
}

/// Native macOS mouse drag inside WKWebView: mouseMoved -> mouseDown -> mouseDragged steps -> mouseUp.
pub fn drag_native<R: Runtime>(
    view: &Webview<R>,
    start: [f64; 2],
    end: [f64; 2],
    expected: String,
) -> Result<String, String> {
    if ![start[0], start[1], end[0], end[1]]
        .iter()
        .all(|v| (0.0..=1.0).contains(v))
    {
        return Err("Drag coordinates are outside the canvas.".into());
    }
    let held = view.clone();
    let (tx, rx) = mpsc::channel();
    view.with_webview(move |platform| {
        // SAFETY: Runs on the main AppKit thread; targets only this WKWebView and its descendants.
        let result = (|| unsafe {
            let Some(ns_event_cls) = AnyClass::get(c"NSEvent") else {
                return Err("AppKit NSEvent class unavailable.".into());
            };
            let wk = &*platform.inner().cast::<AnyObject>();
            if !ready(&held) || !at_url(wk, &expected) {
                return Err("The canvas page changed.".into());
            }
            let win: *mut AnyObject = msg_send![wk, window];
            if win.is_null() {
                return Err("The canvas is closed.".into());
            }
            let number: isize = msg_send![win, windowNumber];
            let (start_loc, hit) = normalized_to_window_and_hit(wk, start[0], start[1])?;
            send_mouse(ns_event_cls, hit, MouseEventSpec { kind: 5, location: start_loc, modifiers: 0, window_number: number, click_count: 0, pressure: 0.0 })?;
            send_mouse(ns_event_cls, hit, MouseEventSpec { kind: 1, location: start_loc, modifiers: 0, window_number: number, click_count: 1, pressure: 1.0 })?;
            const STEPS: usize = 10;
            for step in 1..=STEPS {
                let t = step as f64 / STEPS as f64;
                let nx = start[0] + (end[0] - start[0]) * t;
                let ny = start[1] + (end[1] - start[1]) * t;
                if let Ok((loc, _)) = normalized_to_window_and_hit(wk, nx, ny) {
                    send_mouse(ns_event_cls, hit, MouseEventSpec { kind: 6, location: loc, modifiers: 0, window_number: number, click_count: 0, pressure: 1.0 })?;
                }
            }
            let (end_loc, _) = normalized_to_window_and_hit(wk, end[0], end[1])?;
            send_mouse(ns_event_cls, hit, MouseEventSpec { kind: 2, location: end_loc, modifiers: 0, window_number: number, click_count: 1, pressure: 0.0 })?;
            Ok("Dragged in the canvas. Read the page to verify the result.".into())
        })();
        let _ = tx.send(result);
    })
    .map_err(text)?;
    rx.recv_timeout(Duration::from_secs(8))
        .map_err(|_| "The canvas did not confirm the drag.".to_string())?
}

struct Key {
    chars: String,
    base: String,
    code: u16,
    flags: usize,
}

fn parse_key(description: &str) -> Result<Key, String> {
    let mut parts: Vec<_> = description.split('+').collect();
    let last = parts.pop().unwrap_or("");
    let mod_strings: Vec<String> = parts.into_iter().map(str::to_owned).collect();
    let flags = modifier_flags(&mod_strings)?;

    let (chars, code) = match last {
        "Enter" | "Return" => ("\r", 36),
        "Tab" => ("\t", 48),
        "Space" => (" ", 49),
        "Backspace" => ("\u{7f}", 51),
        "Escape" | "Esc" => ("\u{1b}", 53),
        "ArrowLeft" | "Left" => ("\u{f702}", 123),
        "ArrowRight" | "Right" => ("\u{f703}", 124),
        "ArrowDown" | "Down" => ("\u{f701}", 125),
        "ArrowUp" | "Up" => ("\u{f700}", 126),
        "Delete" => ("\u{f728}", 117),
        "Home" => ("\u{f729}", 115),
        "End" => ("\u{f72b}", 119),
        "PageUp" => ("\u{f72c}", 116),
        "PageDown" => ("\u{f72d}", 121),
        "F1" => ("\u{f704}", 122),
        "F2" => ("\u{f705}", 120),
        "F3" => ("\u{f706}", 99),
        "F4" => ("\u{f707}", 118),
        "F5" => ("\u{f708}", 96),
        "F6" => ("\u{f709}", 97),
        "F7" => ("\u{f70a}", 98),
        "F8" => ("\u{f70b}", 100),
        "F9" => ("\u{f70c}", 101),
        "F10" => ("\u{f70d}", 109),
        "F11" => ("\u{f70e}", 103),
        "F12" => ("\u{f70f}", 111),
        c if c.chars().count() == 1 => (
            c,
            "asdfhgzxcv§bqweryt123465=97-80]ou[ip\rlj'k;\\,/nm.`"
                .chars()
                .position(|key| Some(key) == c.chars().next().map(|ch| ch.to_ascii_lowercase()))
                .unwrap_or(0) as u16,
        ),
        _ => return Err("Use a character, navigation key, function key, or modifier chord.".into()),
    };
    let rendered = if flags & (1 << 17) != 0 {
        chars.to_uppercase()
    } else {
        chars.into()
    };
    Ok(Key {
        chars: rendered,
        base: chars.into(),
        code,
        flags,
    })
}

pub fn press<R: Runtime>(
    view: &Webview<R>,
    description: &str,
    expected: String,
    repeat: u8,
    delay_ms: u64,
) -> Result<String, String> {
    let key = parse_key(description)?;
    let count = repeat.clamp(1, 30);
    let pause = Duration::from_millis(delay_ms.min(500));
    for i in 0..count {
        if i > 0 && !pause.is_zero() {
            std::thread::sleep(pause);
        }
        let held = view.clone();
        let chars = key.chars.clone();
        let base = key.base.clone();
        let code = key.code;
        let flags = key.flags;
        let expected_url = expected.clone();
        let (tx, rx) = mpsc::channel::<Result<(), String>>();
        view.with_webview(move |platform| {
            // SAFETY: target only this WKWebView (or its focused descendant), on its main thread; never the OS event queue.
            let result = (|| unsafe {
                let Some(ns_event_cls) = AnyClass::get(c"NSEvent") else {
                    return Err("AppKit NSEvent class unavailable.".into());
                };
                let wk = &*platform.inner().cast::<AnyObject>();
                if !ready(&held) || !at_url(wk, &expected_url) {
                    return Err("The canvas page changed.".into());
                }
                let win: *mut AnyObject = msg_send![wk, window];
                if win.is_null() {
                    return Err("The canvas is closed.".into());
                }
                // Prefer the focused view inside WKWebView when present so inputs and editors receive key events.
                let mut target: *const AnyObject = wk;
                let responder: *mut AnyObject = msg_send![win, firstResponder];
                if let (Some(resp), Some(view_cls)) = (responder.as_ref(), AnyClass::get(c"NSView")) {
                    let is_view: bool = msg_send![resp, isKindOfClass: view_cls];
                    if is_view {
                        let inside: bool = msg_send![resp, isDescendantOf: wk];
                        if inside {
                            target = responder;
                        }
                    }
                }
                let number: isize = msg_send![win, windowNumber];
                for kind in [10usize, 11] {
                    let event: *mut AnyObject = msg_send![
                        ns_event_cls,
                        keyEventWithType: kind,
                        location: NSPoint::new(0., 0.),
                        modifierFlags: flags,
                        timestamp: 0.0f64,
                        windowNumber: number,
                        context: ptr::null_mut::<AnyObject>(),
                        characters: &*NSString::from_str(&chars),
                        charactersIgnoringModifiers: &*NSString::from_str(&base),
                        isARepeat: false,
                        keyCode: code
                    ];
                    if event.is_null() {
                        return Err("The key event could not be created.".into());
                    }
                    if kind == 10 {
                        let _: () = msg_send![target, keyDown: event];
                    } else {
                        let _: () = msg_send![target, keyUp: event];
                    }
                }
                Ok(())
            })();
            let _ = tx.send(result);
        })
        .map_err(text)?;
        rx.recv_timeout(Duration::from_secs(5))
            .map_err(|_| "No confirmation of the key press.".to_string())??;
    }
    Ok(if count > 1 {
        format!("Sent {description} ×{count} to the canvas.")
    } else {
        "Sent the key to the canvas.".into()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_parser_supports_chords_navigation_and_function_keys() {
        let cmd_a = parse_key("Command+a").expect("Command+a should parse");
        assert_eq!(cmd_a.flags, 1 << 20);
        assert_eq!(cmd_a.chars, "a");

        let shift_tab = parse_key("Shift+Tab").expect("Shift+Tab should parse");
        assert_eq!(shift_tab.flags, 1 << 17);
        assert_eq!(shift_tab.code, 48);

        let f5 = parse_key("F5").expect("F5 should parse");
        assert_eq!(f5.code, 96);

        assert!(parse_key("Hyper+a").is_err());
        assert!(parse_key("NotAKey").is_err());
    }
}
