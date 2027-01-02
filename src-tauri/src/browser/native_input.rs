//! Run fixed interactions in WebKit's client world (and fixed shell-owned page-world helpers for
//! DataTransfer file attach/drop/paste & HTML5 DnD). A site's scripts share the DOM, not the
//! agent's globals or refs, and no arbitrary agent code is ever executed.
use super::{text, Browser, Ordering};
use block2::RcBlock;
use objc2::{
    msg_send,
    rc::{Allocated, Retained},
    runtime::{AnyClass, AnyObject},
};
use objc2_foundation::{NSError, NSPoint, NSRect, NSSize, NSString};
use std::{ptr, sync::mpsc, time::Duration};
use tauri::{Manager, Runtime, Webview};

/// Maximum PNG snapshot size copied out of AppKit memory (32 MiB).
const MAX_SNAPSHOT_BYTES: usize = 32 * 1024 * 1024;
/// Maximum PDF export size copied out of AppKit memory (64 MiB).
const MAX_PDF_BYTES: usize = 64 * 1024 * 1024;
/// Maximum full-page capture height in CSS pixels (prevents OOM on infinite feeds).
pub const MAX_FULL_PAGE_HEIGHT: f64 = 12_000.0;
/// Zoom factor bounds matching standard desktop browsers.
pub const MIN_ZOOM: f64 = 0.25;
pub const MAX_ZOOM: f64 = 3.0;
/// Fixed read-only console collector expression evaluated in pageWorld (zero agent input).
const READ_CONSOLE_SCRIPT: &str = "(() => { const fn = window[Symbol.for('__hobkin_console_v1')]; return typeof fn === 'function' ? fn() : '[]'; })()";

fn ready<R: Runtime>(view: &Webview<R>) -> bool {
    let state = view.state::<Browser>();
    state.is_current(view.label()) && state.visible.load(Ordering::Acquire)
}

/// Resolves and retains the active `WKWebView` on the main thread (the main pane or the currently
/// focused popup) so it cannot be freed mid-operation if the popup closes synchronously.
///
/// # Safety
/// Must run on the AppKit main thread while `platform` is alive.
unsafe fn target_wk(
    label: &str,
    platform: &tauri::webview::PlatformWebview,
) -> Option<Retained<AnyObject>> {
    super::ui_delegate::active_wk_ptr(label, platform.inner().cast::<AnyObject>())
}

/// Returns macOS monotonic uptime for realistic `NSEvent` timestamps.
unsafe fn system_uptime() -> f64 {
    let Some(cls) = AnyClass::get(c"NSProcessInfo") else {
        return 0.0;
    };
    let info: *mut AnyObject = msg_send![cls, processInfo];
    if info.is_null() {
        0.0
    } else {
        msg_send![info, systemUptime]
    }
}

/// Formats a WebKit `WKJavaScriptExceptionMessage` for callers. Intentional `Error(...)` messages thrown by
/// `interact.js` are returned verbatim without the redundant `"Error: "` prefix; unexpected JS exceptions keep
/// their type and source location so failures are actionable instead of `"A JavaScript exception occurred"`.
fn format_js_exception(raw_message: &str, line: Option<i64>, column: Option<i64>) -> Option<String> {
    let trimmed = raw_message.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(clean) = trimmed.strip_prefix("Error: ") {
        let clean = clean.trim();
        if !clean.is_empty() {
            return Some(clean.to_owned());
        }
    }
    match (line.filter(|&n| n > 0), column.filter(|&n| n > 0)) {
        (Some(l), Some(c)) => Some(format!("{trimmed} (line {l}:{c})")),
        (Some(l), None) => Some(format!("{trimmed} (line {l})")),
        _ => Some(trimmed.to_owned()),
    }
}

/// Extracts the concrete JavaScript exception message from a WebKit `NSError` when present, falling back to
/// `localizedDescription` for non-JS WebKit errors.
///
/// # Safety
/// Must run on the main thread with a live `NSError` reference and `NSString` class pointer.
unsafe fn describe_webkit_error(error: &NSError, ns_string_cls: &AnyClass) -> String {
    let user_info: *mut AnyObject = msg_send![error, userInfo];
    if !user_info.is_null() {
        let msg_key = NSString::from_str("WKJavaScriptExceptionMessage");
        let msg_obj: *mut AnyObject = msg_send![user_info, objectForKey: &*msg_key];
        if !msg_obj.is_null() {
            let is_string: bool = msg_send![msg_obj, isKindOfClass: ns_string_cls];
            if is_string {
                let raw_msg = (&*msg_obj.cast::<NSString>()).to_string();
                let read_num = |key_name: &str| -> Option<i64> {
                    let ns_number_cls = AnyClass::get(c"NSNumber")?;
                    let key = NSString::from_str(key_name);
                    let obj: *mut AnyObject = msg_send![user_info, objectForKey: &*key];
                    if obj.is_null() {
                        return None;
                    }
                    let is_num: bool = msg_send![obj, isKindOfClass: ns_number_cls];
                    if !is_num {
                        return None;
                    }
                    let val: isize = msg_send![obj, integerValue];
                    Some(val as i64)
                };
                if let Some(formatted) = format_js_exception(
                    &raw_msg,
                    read_num("WKJavaScriptExceptionLineNumber"),
                    read_num("WKJavaScriptExceptionColumnNumber"),
                ) {
                    return formatted;
                }
            }
        }
    }
    error.localizedDescription().to_string()
}

const UNCONFIRMED: &str = "WebKit did not confirm the action. Inspect the page before retrying.";

fn eval_in_world_inner<R: Runtime, S: AsRef<str> + Send + 'static>(
    view: &Webview<R>,
    script: S,
    page_world: bool,
    timeout: Duration,
    require_foreground: bool,
) -> Result<String, String> {
    eval_with_deadline(view, script, page_world, timeout, require_foreground)?
        .ok_or_else(|| UNCONFIRMED.to_owned())
}

/// None means the native clock expired, not an exception or a disconnected channel.
fn eval_with_deadline<R: Runtime, S: AsRef<str> + Send + 'static>(
    view: &Webview<R>,
    script: S,
    page_world: bool,
    timeout: Duration,
    require_foreground: bool,
) -> Result<Option<String>, String> {
    let (tx, rx) = mpsc::channel();
    let held = view.clone();
    view.with_webview(move |platform| {
        if require_foreground && !ready(&held) {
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
        // SAFETY: with_webview runs on the main thread; retaining `wk` keeps it alive until eval finishes.
        let Some(wk) = (unsafe { target_wk(held.label(), &platform) }) else {
            let _ = tx.send(Err("The canvas is closed.".into()));
            return;
        };
        let completion = RcBlock::new(move |value: *mut AnyObject, error: *mut NSError| {
            // SAFETY: WebKit supplies its result and NSError for the lifetime of this callback. Only NSString/NSNumber are read.
            let result = unsafe {
                if !error.is_null() {
                    Err(describe_webkit_error(&*error, ns_string_cls))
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
            let world: *mut AnyObject = if page_world {
                msg_send![world_cls, pageWorld]
            } else {
                msg_send![world_cls, defaultClientWorld]
            };
            let _: () = msg_send![
                &*wk,
                evaluateJavaScript: &*NSString::from_str(script.as_ref()),
                inFrame: ptr::null_mut::<AnyObject>(),
                inContentWorld: world,
                completionHandler: &*completion
            ];
            drop(script);
        }
    })
    .map_err(text)?;
    receive_eval(rx, timeout)
}

fn receive_eval(
    rx: mpsc::Receiver<Result<String, String>>,
    timeout: Duration,
) -> Result<Option<String>, String> {
    match rx.recv_timeout(timeout) {
        Ok(result) => result.map(Some),
        Err(mpsc::RecvTimeoutError::Timeout) => Ok(None),
        Err(mpsc::RecvTimeoutError::Disconnected) => Err(UNCONFIRMED.to_owned()),
    }
}

fn eval_in_world<R: Runtime>(
    view: &Webview<R>,
    script: String,
    page_world: bool,
    timeout: Duration,
) -> Result<String, String> {
    eval_in_world_inner(view, script, page_world, timeout, true)
}

pub fn interact<R: Runtime>(view: &Webview<R>, script: String) -> Result<String, String> {
    eval_in_world(view, script, false, Duration::from_secs(8))
}

/// Evaluates a sensitive client-world script (such as 1Password credential injection) whose buffer
/// is zeroized via its `Drop` guard immediately after `evaluateJavaScript:` or on any early return.
pub fn interact_zeroized<R: Runtime>(
    view: &Webview<R>,
    script: super::onepassword::ZeroizingString,
) -> Result<String, String> {
    eval_in_world_inner(view, script, false, Duration::from_secs(8), true)
}

/// Evaluates an interaction script inside a dedicated background or routine WKWebView's private client world.
pub(crate) fn interact_background<R: Runtime>(view: &Webview<R>, script: String) -> Result<String, String> {
    eval_in_world_inner(view, script, false, Duration::from_secs(12), false)
}

/// Only the isolated read path may distinguish a timeout from an unconfirmed write.
pub(crate) fn read_routine<R: Runtime>(
    view: &Webview<R>,
    script: String,
) -> Result<Option<String>, String> {
    eval_with_deadline(view, script, false, Duration::from_secs(12), false)
}

/// Evaluates a fixed, shell-owned script in `pageWorld` (used only for real `DataTransfer` file
/// attach/drop/paste, `showOpenFilePicker` interception, and page-world HTML5 DnD—never agent code).
pub fn eval_page_helper<R: Runtime>(view: &Webview<R>, script: String) -> Result<String, String> {
    eval_in_world(view, script, true, Duration::from_secs(20))
}

/// Background counterpart of `eval_page_helper` for dedicated background Canvas webviews.
pub(crate) fn eval_page_helper_background<R: Runtime>(view: &Webview<R>, script: String) -> Result<String, String> {
    eval_in_world_inner(view, script, true, Duration::from_secs(20), false)
}

/// Reads buffered console messages and uncaught page errors from the initialization script's ring buffer.
pub fn read_console<R: Runtime>(view: &Webview<R>) -> Result<String, String> {
    eval_in_world(view, READ_CONSOLE_SCRIPT.to_owned(), true, Duration::from_secs(5))
}

/// Reads buffered console messages and uncaught page errors from a dedicated background WKWebView.
pub(crate) fn read_console_background<R: Runtime>(view: &Webview<R>) -> Result<String, String> {
    eval_in_world_inner(view, READ_CONSOLE_SCRIPT.to_owned(), true, Duration::from_secs(5), false)
}

unsafe fn encode_nsimage_png(image: *mut AnyObject) -> Result<Vec<u8>, String> {
    let Some(bitmap_cls) = AnyClass::get(c"NSBitmapImageRep") else {
        return Err("AppKit NSBitmapImageRep class unavailable.".into());
    };
    let Some(dict_cls) = AnyClass::get(c"NSDictionary") else {
        return Err("Foundation NSDictionary class unavailable.".into());
    };
    let tiff: *mut AnyObject = msg_send![image, TIFFRepresentation];
    if tiff.is_null() {
        return Err("Could not encode screenshot image.".into());
    }
    let rep: *mut AnyObject = msg_send![bitmap_cls, imageRepWithData: tiff];
    if rep.is_null() {
        return Err("Could not create bitmap representation for screenshot.".into());
    }
    encode_bitmap_rep_png(rep, dict_cls)
}

unsafe fn encode_bitmap_rep_png(rep: *mut AnyObject, dict_cls: &AnyClass) -> Result<Vec<u8>, String> {
    let empty: *mut AnyObject = msg_send![dict_cls, dictionary];
    // NSBitmapImageFileTypePNG == 4
    let png: *mut AnyObject = msg_send![rep, representationUsingType: 4usize, properties: empty];
    if png.is_null() {
        return Err("Could not encode PNG screenshot.".into());
    }
    let len: usize = msg_send![png, length];
    let bytes: *const u8 = msg_send![png, bytes];
    if bytes.is_null() || len == 0 || len > MAX_SNAPSHOT_BYTES {
        return Err("Screenshot PNG size is invalid.".into());
    }
    Ok(std::slice::from_raw_parts(bytes, len).to_vec())
}

#[derive(Debug, Clone, Copy)]
pub struct SnapshotRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

fn snapshot_png_inner<R: Runtime>(
    view: &Webview<R>,
    expected: String,
    rect: Option<SnapshotRect>,
    require_foreground: bool,
) -> Result<Vec<u8>, String> {
    let (tx, rx) = mpsc::channel();
    let held = view.clone();
    view.with_webview(move |platform| {
        // SAFETY: with_webview executes on the main AppKit thread while `wk` is retained.
        unsafe {
            let Some(wk) = target_wk(held.label(), &platform) else {
                let _ = tx.send(Err("The canvas is closed.".into()));
                return;
            };
            if (require_foreground && !ready(&held)) || !at_url(&wk, &expected) {
                let _ = tx.send(Err("The canvas page changed.".into()));
                return;
            }
            let config: Option<Retained<AnyObject>> = rect.and_then(|r| {
                let cls = AnyClass::get(c"WKSnapshotConfiguration")?;
                let cfg: Option<Retained<AnyObject>> = msg_send![cls, new];
                let cfg = cfg?;
                let zoom: f64 = msg_send![&*wk, pageZoom];
                let scale = if zoom.is_finite() && zoom > 0.0 { zoom } else { 1.0 };
                let ns_rect = NSRect::new(
                    NSPoint::new((r.x * scale).max(0.0), (r.y * scale).max(0.0)),
                    NSSize::new((r.width * scale).max(1.0), (r.height * scale).max(1.0)),
                );
                let _: () = msg_send![&*cfg, setRect: ns_rect];
                Some(cfg)
            });
            let completion = RcBlock::new(move |image: *mut AnyObject, error: *mut NSError| {
                let outcome = if !error.is_null() {
                    Err((*error).localizedDescription().to_string())
                } else if image.is_null() {
                    Err("WebKit returned no screenshot image.".into())
                } else {
                    encode_nsimage_png(image)
                };
                let _ = tx.send(outcome);
            });
            let cfg_ptr = config
                .as_ref()
                .map(|c| Retained::as_ptr(c) as *mut AnyObject)
                .unwrap_or(ptr::null_mut());
            let _: () = msg_send![
                &*wk,
                takeSnapshotWithConfiguration: cfg_ptr,
                completionHandler: &*completion
            ];
        }
    })
    .map_err(text)?;
    rx.recv_timeout(Duration::from_secs(10))
        .map_err(|_| "WebKit did not finish capturing the screenshot.".to_owned())?
}

/// Captures a PNG screenshot of the live WKWebView (full viewport or element rect) via Apple's native snapshot API.
pub fn snapshot_png<R: Runtime>(view: &Webview<R>, expected: String) -> Result<Vec<u8>, String> {
    snapshot_png_inner(view, expected, None, true)
}

/// Captures an element-clipped PNG screenshot of the visible WKWebView.
pub fn snapshot_png_rect<R: Runtime>(
    view: &Webview<R>,
    expected: String,
    rect: SnapshotRect,
) -> Result<Vec<u8>, String> {
    snapshot_png_inner(view, expected, Some(rect), true)
}

/// Captures a PNG screenshot of a dedicated background or routine WKWebView via Apple's native snapshot API.
pub(crate) fn snapshot_png_background<R: Runtime>(view: &Webview<R>, expected: String) -> Result<Vec<u8>, String> {
    snapshot_png_inner(view, expected, None, false)
}

/// Captures an element-clipped PNG screenshot of a dedicated background WKWebView.
pub(crate) fn snapshot_png_rect_background<R: Runtime>(
    view: &Webview<R>,
    expected: String,
    rect: SnapshotRect,
) -> Result<Vec<u8>, String> {
    snapshot_png_inner(view, expected, Some(rect), false)
}

/// Stitches vertically scrolled viewport PNG tiles (`(scroll_y, tile_png_bytes)`) into one seamless PNG.
pub fn stitch_vertical_pngs<R: Runtime>(
    view: &Webview<R>,
    viewport_width: f64,
    viewport_height: f64,
    total_height: f64,
    tiles: Vec<(f64, Vec<u8>)>,
) -> Result<Vec<u8>, String> {
    if tiles.is_empty() {
        return Err("No screenshot tiles to stitch.".into());
    }
    if tiles.len() == 1 {
        return tiles
            .into_iter()
            .next()
            .map(|(_, only)| only)
            .ok_or_else(|| "No screenshot tiles to stitch.".to_owned());
    }
    let (tx, rx) = mpsc::channel();
    view.with_webview(move |_| {
        let outcome = (|| unsafe {
            let ns_data_cls = AnyClass::get(c"NSData").ok_or("NSData unavailable.")?;
            let ns_image_cls = AnyClass::get(c"NSImage").ok_or("NSImage unavailable.")?;
            let bitmap_cls = AnyClass::get(c"NSBitmapImageRep").ok_or("NSBitmapImageRep unavailable.")?;
            let ctx_cls = AnyClass::get(c"NSGraphicsContext").ok_or("NSGraphicsContext unavailable.")?;
            let dict_cls = AnyClass::get(c"NSDictionary").ok_or("NSDictionary unavailable.")?;

            // Measure backing pixel scale from the first tile.
            let first_bytes = &tiles[0].1;
            let first_data: *mut AnyObject = msg_send![
                ns_data_cls,
                dataWithBytes: first_bytes.as_ptr(),
                length: first_bytes.len()
            ];
            let first_rep: *mut AnyObject = msg_send![bitmap_cls, imageRepWithData: first_data];
            if first_rep.is_null() {
                return Err("Could not decode first screenshot tile.".into());
            }
            let tile_px_w: isize = msg_send![first_rep, pixelsWide];
            let tile_px_h: isize = msg_send![first_rep, pixelsHigh];
            if tile_px_w <= 0 || tile_px_h <= 0 {
                return Err("Invalid tile pixel dimensions.".into());
            }
            let scale = (tile_px_w as f64 / viewport_width.max(1.0)).clamp(1.0, 3.0);
            let clamped_h = total_height.clamp(viewport_height, MAX_FULL_PAGE_HEIGHT);
            let out_px_w = tile_px_w;
            let out_px_h = ((clamped_h * scale).round() as isize).max(tile_px_h);

            let color_space = NSString::from_str("NSCalibratedRGBColorSpace");
            let alloc_rep: Allocated<AnyObject> = msg_send![bitmap_cls, alloc];
            let out_rep: Option<Retained<AnyObject>> = msg_send![
                alloc_rep,
                initWithBitmapDataPlanes: ptr::null_mut::<*mut u8>(),
                pixelsWide: out_px_w,
                pixelsHigh: out_px_h,
                bitsPerSample: 8isize,
                samplesPerPixel: 4isize,
                hasAlpha: true,
                isPlanar: false,
                colorSpaceName: &*color_space,
                bytesPerRow: 0isize,
                bitsPerPixel: 0isize
            ];
            let out_rep = out_rep.ok_or("Could not allocate full-page bitmap.")?;
            let logical_w = viewport_width.max(1.0);
            let _: () = msg_send![&*out_rep, setSize: NSSize::new(logical_w, clamped_h)];

            let ctx: *mut AnyObject = msg_send![ctx_cls, graphicsContextWithBitmapImageRep: &*out_rep];
            if ctx.is_null() {
                return Err("Could not create graphics context for full-page screenshot.".into());
            }
            let _: () = msg_send![ctx_cls, saveGraphicsState];
            let _: () = msg_send![ctx_cls, setCurrentContext: ctx];

            for (scroll_y, bytes) in &tiles {
                let data: *mut AnyObject = msg_send![
                    ns_data_cls,
                    dataWithBytes: bytes.as_ptr(),
                    length: bytes.len()
                ];
                let alloc_img: Allocated<AnyObject> = msg_send![ns_image_cls, alloc];
                let img: Option<Retained<AnyObject>> = msg_send![alloc_img, initWithData: data];
                if let Some(img) = img {
                    let _: () = msg_send![&*img, setSize: NSSize::new(logical_w, viewport_height)];
                    let dest_y = (clamped_h - (*scroll_y + viewport_height)).max(0.0);
                    let dest_rect = NSRect::new(
                        NSPoint::new(0.0, dest_y),
                        NSSize::new(logical_w, viewport_height),
                    );
                    let src_rect = NSRect::new(
                        NSPoint::new(0.0, 0.0),
                        NSSize::new(logical_w, viewport_height),
                    );
                    // NSCompositingOperationCopy == 1
                    let _: () = msg_send![
                        &*img,
                        drawInRect: dest_rect,
                        fromRect: src_rect,
                        operation: 1usize,
                        fraction: 1.0f64
                    ];
                }
            }

            let _: () = msg_send![ctx_cls, restoreGraphicsState];
            encode_bitmap_rep_png(Retained::as_ptr(&out_rep) as *mut AnyObject, dict_cls)
        })();
        let _ = tx.send(outcome);
    })
    .map_err(text)?;
    rx.recv_timeout(Duration::from_secs(15))
        .map_err(|_| "Timed out stitching full-page screenshot.".to_owned())?
}

/// Exports the active page as a multi-page PDF via WebKit's native `createPDFWithConfiguration:`.
fn create_pdf_inner<R: Runtime>(
    view: &Webview<R>,
    expected: String,
    require_foreground: bool,
) -> Result<Vec<u8>, String> {
    let (tx, rx) = mpsc::channel();
    let held = view.clone();
    view.with_webview(move |platform| {
        unsafe {
            let Some(wk) = target_wk(held.label(), &platform) else {
                let _ = tx.send(Err("The canvas is closed.".into()));
                return;
            };
            if (require_foreground && !ready(&held)) || !at_url(&wk, &expected) {
                let _ = tx.send(Err("The canvas page changed.".into()));
                return;
            }
            let completion = RcBlock::new(move |data: *mut AnyObject, error: *mut NSError| {
                let outcome = if !error.is_null() {
                    Err((*error).localizedDescription().to_string())
                } else if data.is_null() {
                    Err("WebKit returned no PDF data.".into())
                } else {
                    let len: usize = msg_send![data, length];
                    let bytes: *const u8 = msg_send![data, bytes];
                    if bytes.is_null() || len == 0 || len > MAX_PDF_BYTES {
                        Err("Exported PDF size is invalid.".into())
                    } else {
                        Ok(std::slice::from_raw_parts(bytes, len).to_vec())
                    }
                };
                let _ = tx.send(outcome);
            });
            let _: () = msg_send![
                &*wk,
                createPDFWithConfiguration: ptr::null_mut::<AnyObject>(),
                completionHandler: &*completion
            ];
        }
    })
    .map_err(text)?;
    rx.recv_timeout(Duration::from_secs(20))
        .map_err(|_| "WebKit did not finish exporting the PDF.".to_owned())?
}

pub fn create_pdf<R: Runtime>(view: &Webview<R>, expected: String) -> Result<Vec<u8>, String> {
    create_pdf_inner(view, expected, true)
}

pub(crate) fn create_pdf_background<R: Runtime>(view: &Webview<R>, expected: String) -> Result<Vec<u8>, String> {
    create_pdf_inner(view, expected, false)
}

/// Computes the next zoom factor from an optional action (`in`/`out`/`reset`/`status`) or explicit level.
pub fn compute_zoom(current: f64, action: Option<&str>, level: Option<f64>) -> Result<f64, String> {
    let base = if current.is_finite() && current > 0.0 {
        current
    } else {
        1.0
    };
    if let Some(target) = level {
        if !target.is_finite() || !(MIN_ZOOM..=MAX_ZOOM).contains(&target) {
            return Err(format!("Zoom level must be between {MIN_ZOOM} and {MAX_ZOOM}."));
        }
        return Ok((target * 100.0).round() / 100.0);
    }
    match action.map(str::to_ascii_lowercase).as_deref() {
        None | Some("status") => Ok((base * 100.0).round() / 100.0),
        Some("reset") => Ok(1.0),
        Some("in") => Ok((((base + 0.1).min(MAX_ZOOM)) * 100.0).round() / 100.0),
        Some("out") => Ok((((base - 0.1).max(MIN_ZOOM)) * 100.0).round() / 100.0),
        Some(other) => Err(format!(
            "Unknown zoom action {other:?}. Use in, out, reset, status, or a level ({MIN_ZOOM}..{MAX_ZOOM})."
        )),
    }
}

fn page_zoom_inner<R: Runtime>(
    view: &Webview<R>,
    action: Option<String>,
    level: Option<f64>,
    require_foreground: bool,
) -> Result<f64, String> {
    let (tx, rx) = mpsc::channel();
    let held = view.clone();
    view.with_webview(move |platform| {
        let outcome = (|| unsafe {
            if require_foreground && !ready(&held) {
                return Err("The visible canvas changed.".into());
            }
            let Some(wk) = target_wk(held.label(), &platform) else {
                return Err("The canvas is closed.".into());
            };
            let current: f64 = msg_send![&*wk, pageZoom];
            let next = compute_zoom(current, action.as_deref(), level)?;
            if action.as_deref() != Some("status") && (action.is_some() || level.is_some()) {
                let _: () = msg_send![&*wk, setPageZoom: next];
            }
            Ok(next)
        })();
        let _ = tx.send(outcome);
    })
    .map_err(text)?;
    rx.recv_timeout(Duration::from_secs(3))
        .map_err(|_| "WebKit did not confirm page zoom.".to_owned())?
}

pub fn page_zoom<R: Runtime>(
    view: &Webview<R>,
    action: Option<String>,
    level: Option<f64>,
) -> Result<f64, String> {
    page_zoom_inner(view, action, level, true)
}

pub(crate) fn page_zoom_background<R: Runtime>(
    view: &Webview<R>,
    action: Option<String>,
    level: Option<f64>,
) -> Result<f64, String> {
    page_zoom_inner(view, action, level, false)
}

/// Runs WebKit's native `findString:withConfiguration:completionHandler:` to highlight and scroll to a match.
fn find_native_inner<R: Runtime>(
    view: &Webview<R>,
    query: String,
    backwards: bool,
    case_sensitive: bool,
    require_foreground: bool,
) -> Result<bool, String> {
    let (tx, rx) = mpsc::channel();
    let held = view.clone();
    view.with_webview(move |platform| {
        unsafe {
            if require_foreground && !ready(&held) {
                let _ = tx.send(Err("The visible canvas changed.".into()));
                return;
            }
            let Some(wk) = target_wk(held.label(), &platform) else {
                let _ = tx.send(Err("The canvas is closed.".into()));
                return;
            };
            let Some(cfg_cls) = AnyClass::get(c"WKFindConfiguration") else {
                let _ = tx.send(Ok(false));
                return;
            };
            let cfg: Option<Retained<AnyObject>> = msg_send![cfg_cls, new];
            let Some(cfg) = cfg else {
                let _ = tx.send(Ok(false));
                return;
            };
            let _: () = msg_send![&*cfg, setBackwards: backwards];
            let _: () = msg_send![&*cfg, setCaseSensitive: case_sensitive];
            let _: () = msg_send![&*cfg, setWraps: true];
            let completion = RcBlock::new(move |result: *mut AnyObject| {
                let found = if result.is_null() {
                    false
                } else {
                    msg_send![result, matchFound]
                };
                let _ = tx.send(Ok(found));
            });
            let _: () = msg_send![
                &*wk,
                findString: &*NSString::from_str(&query),
                withConfiguration: &*cfg,
                completionHandler: &*completion
            ];
        }
    })
    .map_err(text)?;
    rx.recv_timeout(Duration::from_secs(5))
        .map_err(|_| "WebKit did not confirm find-in-page.".to_owned())?
}

pub fn find_native<R: Runtime>(
    view: &Webview<R>,
    query: String,
    backwards: bool,
    case_sensitive: bool,
) -> Result<bool, String> {
    find_native_inner(view, query, backwards, case_sensitive, true)
}

pub(crate) fn find_native_background<R: Runtime>(
    view: &Webview<R>,
    query: String,
    backwards: bool,
    case_sensitive: bool,
) -> Result<bool, String> {
    find_native_inner(view, query, backwards, case_sensitive, false)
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
) -> Result<(NSPoint, Retained<AnyObject>), String> {
    let bounds: NSRect = msg_send![wk, bounds];
    let flipped: bool = msg_send![wk, isFlipped];
    let point = NSPoint::new(
        bounds.origin.x + x * bounds.size.width,
        bounds.origin.y + (if flipped { y } else { 1.0 - y }) * bounds.size.height,
    );
    let location: NSPoint = msg_send![wk, convertPoint: point, toView: ptr::null_mut::<AnyObject>()];
    let parent: *mut AnyObject = msg_send![wk, superview];
    let local: NSPoint = msg_send![wk, convertPoint: point, toView: parent];
    let hit_ptr: *mut AnyObject = msg_send![wk, hitTest: local];
    let Some(hit) = Retained::retain(hit_ptr) else {
        return Err("The control cannot be hit.".into());
    };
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
    hit: &AnyObject,
    spec: MouseEventSpec,
) -> Result<(), String> {
    let timestamp = system_uptime();
    let event: *mut AnyObject = msg_send![
        ns_event_cls,
        mouseEventWithType: spec.kind,
        location: spec.location,
        modifierFlags: spec.modifiers,
        timestamp: timestamp,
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
        let _synthetic = super::focus_guard::SyntheticInputGuard::new();
        // SAFETY: WKWebView is the child on its AppKit thread; hitTest is restricted to descendants of that view.
        let result = (|| unsafe {
            let Some(ns_event_cls) = AnyClass::get(c"NSEvent") else {
                return Err("AppKit NSEvent class unavailable.".into());
            };
            let Some(wk) = target_wk(held.label(), &platform) else {
                return Err("The canvas is closed.".into());
            };
            if !ready(&held) || !at_url(&wk, &expected) {
                return Err("The canvas page changed.".into());
            }
            let win_ptr: *mut AnyObject = msg_send![&*wk, window];
            let Some(win) = Retained::retain(win_ptr) else {
                return Err("The canvas is closed.".into());
            };
            let (location, hit) = normalized_to_window_and_hit(&wk, x, y)?;
            let number: isize = msg_send![&*win, windowNumber];
            match action {
                Pointer::Hover => {
                    send_mouse(ns_event_cls, &hit, MouseEventSpec { kind: 5, location, modifiers: 0, window_number: number, click_count: 0, pressure: 0.0 })?;
                    Ok("Hovered over the control.".into())
                }
                Pointer::Upload => {
                    send_mouse(ns_event_cls, &hit, MouseEventSpec { kind: 5, location, modifiers: 0, window_number: number, click_count: 0, pressure: 0.0 })?;
                    send_mouse(ns_event_cls, &hit, MouseEventSpec { kind: 1, location, modifiers: 0, window_number: number, click_count: 1, pressure: 1.0 })?;
                    let hit_win: *mut AnyObject = msg_send![&*hit, window];
                    if !hit_win.is_null() {
                        send_mouse(ns_event_cls, &hit, MouseEventSpec { kind: 2, location, modifiers: 0, window_number: number, click_count: 1, pressure: 0.0 })?;
                    }
                    Ok("Activated the file picker. Verify the selected count before submitting.".into())
                }
                Pointer::Click(opts) => {
                    let (down_kind, up_kind) = match opts.button {
                        MouseButton::Left => (1usize, 2usize),
                        MouseButton::Right => (3usize, 4usize),
                        MouseButton::Middle => (25usize, 26usize),
                    };
                    let clicks = opts.clicks.clamp(1, 3);
                    send_mouse(ns_event_cls, &hit, MouseEventSpec { kind: 5, location, modifiers: opts.modifiers, window_number: number, click_count: 0, pressure: 0.0 })?;
                    for count in 1..=clicks {
                        let hit_win: *mut AnyObject = msg_send![&*hit, window];
                        if hit_win.is_null() {
                            break;
                        }
                        send_mouse(ns_event_cls, &hit, MouseEventSpec { kind: down_kind, location, modifiers: opts.modifiers, window_number: number, click_count: isize::from(count), pressure: 1.0 })?;
                        let hit_win: *mut AnyObject = msg_send![&*hit, window];
                        if hit_win.is_null() {
                            break;
                        }
                        send_mouse(ns_event_cls, &hit, MouseEventSpec { kind: up_kind, location, modifiers: opts.modifiers, window_number: number, click_count: isize::from(count), pressure: 0.0 })?;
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

fn dispatch_drag_phase<R: Runtime>(
    view: &Webview<R>,
    nx: f64,
    ny: f64,
    expected: &str,
    phase: u8,
) -> Result<(), String> {
    let held = view.clone();
    let expected = expected.to_owned();
    let (tx, rx) = mpsc::channel();
    view.with_webview(move |platform| {
        let _synthetic = super::focus_guard::SyntheticInputGuard::new();
        let result = (|| unsafe {
            let Some(ns_event_cls) = AnyClass::get(c"NSEvent") else {
                return Err("AppKit NSEvent class unavailable.".into());
            };
            let Some(wk) = target_wk(held.label(), &platform) else {
                return Err("The canvas is closed.".into());
            };
            if phase == 0 && (!ready(&held) || !at_url(&wk, &expected)) {
                return Err("The canvas page changed.".into());
            }
            let win_ptr: *mut AnyObject = msg_send![&*wk, window];
            let Some(win) = Retained::retain(win_ptr) else {
                return Err("The canvas is closed.".into());
            };
            let number: isize = msg_send![&*win, windowNumber];
            let (loc, hit) = normalized_to_window_and_hit(&wk, nx, ny)?;
            match phase {
                0 => {
                    send_mouse(ns_event_cls, &hit, MouseEventSpec { kind: 5, location: loc, modifiers: 0, window_number: number, click_count: 0, pressure: 0.0 })?;
                    let hit_win: *mut AnyObject = msg_send![&*hit, window];
                    if !hit_win.is_null() {
                        send_mouse(ns_event_cls, &hit, MouseEventSpec { kind: 1, location: loc, modifiers: 0, window_number: number, click_count: 1, pressure: 1.0 })?;
                    }
                }
                1 => {
                    send_mouse(ns_event_cls, &hit, MouseEventSpec { kind: 6, location: loc, modifiers: 0, window_number: number, click_count: 0, pressure: 1.0 })?;
                }
                _ => {
                    send_mouse(ns_event_cls, &hit, MouseEventSpec { kind: 2, location: loc, modifiers: 0, window_number: number, click_count: 1, pressure: 0.0 })?;
                }
            }
            Ok(())
        })();
        let _ = tx.send(result);
    })
    .map_err(text)?;
    rx.recv_timeout(Duration::from_secs(5))
        .map_err(|_| "The canvas did not confirm the drag step.".to_string())?
}

/// Paced native macOS mouse drag inside WKWebView: dispatches `mouseMoved` -> `mouseDown` ->
/// `steps` interpolated `mouseDragged` events with advancing timestamps and real ~16ms frame
/// intervals between steps so rAF, gesture thresholds, sliders, canvas editors, and sortable lists
/// process every drag frame -> `mouseUp` (always released once `mouseDown` fired).
pub fn drag_native<R: Runtime>(
    view: &Webview<R>,
    start: [f64; 2],
    end: [f64; 2],
    expected: String,
    steps: usize,
) -> Result<String, String> {
    if ![start[0], start[1], end[0], end[1]]
        .iter()
        .all(|v| (0.0..=1.0).contains(v))
    {
        return Err("Drag coordinates are outside the canvas.".into());
    }
    let step_count = steps.clamp(2, 60);
    let step_delay = Duration::from_millis(if step_count <= 20 { 16 } else { 10 });

    dispatch_drag_phase(view, start[0], start[1], &expected, 0)?;
    std::thread::sleep(Duration::from_millis(24));

    let mut step_err: Option<String> = None;
    for step in 1..=step_count {
        let t = step as f64 / step_count as f64;
        let nx = start[0] + (end[0] - start[0]) * t;
        let ny = start[1] + (end[1] - start[1]) * t;
        if let Err(err) = dispatch_drag_phase(view, nx, ny, &expected, 1) {
            step_err = Some(err);
            break;
        }
        std::thread::sleep(step_delay);
    }

    // Always send mouseUp once mouseDown succeeded so WebKit never stays stuck in a pressed state.
    let up_res = dispatch_drag_phase(view, end[0], end[1], &expected, 2);
    if let Some(err) = step_err {
        return Err(err);
    }
    up_res?;
    Ok("Dragged in the canvas. Read the page to verify the result.".into())
}

#[derive(Clone)]
struct Key {
    chars: String,
    base: String,
    code: u16,
    flags: usize,
}

fn modifier_bit(token: &str) -> Option<usize> {
    match token.to_ascii_lowercase().as_str() {
        "shift" => Some(1 << 17),
        "ctrl" | "control" => Some(1 << 18),
        "alt" | "option" => Some(1 << 19),
        "meta" | "cmd" | "command" => Some(1 << 20),
        _ => None,
    }
}

fn single_key(token: &str, flags: usize) -> Result<Key, String> {
    let (chars, code) = match token {
        "Enter" | "Return" => ("\r", 36),
        "Tab" => ("\t", 48),
        "Space" => (" ", 49),
        "Backspace" => ("\u{7f}", 51),
        "Escape" | "Esc" => ("\u{1b}", 53),
        "Shift" => ("", 56),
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
        _ => return Err(format!("Unsupported key {token:?}. Use a character, navigation key, function key, or chord.")),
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

/// Parses a single key, modifier chord (`Command+a`), or simultaneous multi-key hold (`ArrowLeft+Space`).
fn parse_keys(description: &str) -> Result<(Vec<Key>, bool), String> {
    let parts: Vec<&str> = description.split('+').map(str::trim).filter(|s| !s.is_empty()).collect();
    if parts.is_empty() {
        return Err("Key description is empty.".into());
    }
    let mut flags = 0usize;
    let mut non_mod = Vec::new();
    for part in &parts {
        if let Some(bit) = modifier_bit(part) {
            flags |= bit;
        } else {
            non_mod.push(*part);
        }
    }
    if non_mod.is_empty() {
        if parts.len() == 1 && parts[0].eq_ignore_ascii_case("shift") {
            return Ok((vec![single_key("Shift", flags)?], false));
        }
        return Err("Key chord needs a non-modifier key.".into());
    }
    if non_mod.len() > 4 {
        return Err("Press at most 4 simultaneous keys at once.".into());
    }
    let has_shortcut_mod = flags & ((1 << 18) | (1 << 19) | (1 << 20)) != 0;
    let mut keys = Vec::with_capacity(non_mod.len());
    for token in non_mod {
        keys.push(single_key(token, flags)?);
    }
    Ok((keys, has_shortcut_mod))
}

#[cfg(test)]
fn parse_key(description: &str) -> Result<Key, String> {
    let (mut keys, _) = parse_keys(description)?;
    if keys.len() != 1 {
        return Err("Expected a single key.".into());
    }
    Ok(keys.remove(0))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum KeyPhaseOutcome {
    Dispatched,
    /// `keyDown` already succeeded and triggered a page navigation or canvas state change before `keyUp` ran.
    Navigated,
}

fn key_phase_transition(down: bool, is_ready: bool, same_url: bool) -> Result<Option<KeyPhaseOutcome>, String> {
    if is_ready && same_url {
        return Ok(None);
    }
    if down {
        Err("The canvas page changed.".into())
    } else {
        // Key-down already fired on the expected page (e.g. pressing Enter to submit Google search);
        // skip dispatching key-up to the new page and complete the press cleanly.
        Ok(Some(KeyPhaseOutcome::Navigated))
    }
}

fn dispatch_keys_phase<R: Runtime>(
    view: &Webview<R>,
    keys: &[Key],
    expected_url: &str,
    down: bool,
) -> Result<KeyPhaseOutcome, String> {
    let held = view.clone();
    let batch: Vec<Key> = if down {
        keys.to_vec()
    } else {
        keys.iter().rev().cloned().collect()
    };
    let expected = expected_url.to_owned();
    let kind: usize = if down { 10 } else { 11 };
    let (tx, rx) = mpsc::channel::<Result<KeyPhaseOutcome, String>>();
    view.with_webview(move |platform| {
        let _synthetic = super::focus_guard::SyntheticInputGuard::new();
        // SAFETY: target only this WKWebView (or its focused descendant), on its main thread; never the OS event queue.
        let result = (|| unsafe {
            let Some(ns_event_cls) = AnyClass::get(c"NSEvent") else {
                return Err("AppKit NSEvent class unavailable.".into());
            };
            let Some(wk) = target_wk(held.label(), &platform) else {
                return Err("The canvas is closed.".into());
            };
            if let Some(early) = key_phase_transition(down, ready(&held), at_url(&wk, &expected))? {
                return Ok(early);
            }
            let win_ptr: *mut AnyObject = msg_send![&*wk, window];
            let Some(win) = Retained::retain(win_ptr) else {
                return Err("The canvas is closed.".into());
            };
            let mut target: Retained<AnyObject> = wk.clone();
            let responder: *mut AnyObject = msg_send![&*win, firstResponder];
            if let (Some(resp), Some(view_cls)) = (responder.as_ref(), AnyClass::get(c"NSView")) {
                let is_view: bool = msg_send![resp, isKindOfClass: view_cls];
                if is_view {
                    let inside: bool = msg_send![resp, isDescendantOf: &*wk];
                    if inside {
                        if let Some(retained_resp) = Retained::retain(responder) {
                            target = retained_resp;
                        }
                    }
                }
            }
            let number: isize = msg_send![&*win, windowNumber];
            let timestamp = system_uptime();
            for key in &batch {
                let target_win: *mut AnyObject = msg_send![&*target, window];
                if target_win.is_null() {
                    break;
                }
                let event: *mut AnyObject = msg_send![
                    ns_event_cls,
                    keyEventWithType: kind,
                    location: NSPoint::new(0., 0.),
                    modifierFlags: key.flags,
                    timestamp: timestamp,
                    windowNumber: number,
                    context: ptr::null_mut::<AnyObject>(),
                    characters: &*NSString::from_str(&key.chars),
                    charactersIgnoringModifiers: &*NSString::from_str(&key.base),
                    isARepeat: false,
                    keyCode: key.code
                ];
                if event.is_null() {
                    return Err("The key event could not be created.".into());
                }
                if down {
                    super::focus_guard::mark_canvas_key(&*event);
                    let _: () = msg_send![&*target, keyDown: event];
                } else {
                    let _: () = msg_send![&*target, keyUp: event];
                }
            }
            Ok(KeyPhaseOutcome::Dispatched)
        })();
        let _ = tx.send(result);
    })
    .map_err(text)?;
    rx.recv_timeout(Duration::from_secs(5))
        .map_err(|_| "No confirmation of the key press.".to_string())?
}

pub fn press<R: Runtime>(
    view: &Webview<R>,
    description: &str,
    expected: String,
    repeat: u8,
    delay_ms: u64,
    hold_ms: Option<u64>,
) -> Result<String, String> {
    let (keys, has_shortcut_mod) = parse_keys(description)?;
    let count = repeat.clamp(1, 30);
    let pause = Duration::from_millis(delay_ms.min(500));
    // Default to 40ms (~2.5 frames at 60fps) for normal keys so rAF games/apps actually register held state;
    // keep Command/Ctrl/Alt shortcuts crisp (10ms) unless an explicit hold duration is requested.
    let hold = Duration::from_millis(
        hold_ms
            .unwrap_or(if has_shortcut_mod { 10 } else { 40 })
            .min(2000),
    );
    let mut sent = 0u8;
    for i in 0..count {
        if i > 0 && !pause.is_zero() {
            std::thread::sleep(pause);
        }
        dispatch_keys_phase(view, &keys, &expected, true)?;
        sent += 1;
        if !hold.is_zero() {
            std::thread::sleep(hold);
        }
        if dispatch_keys_phase(view, &keys, &expected, false)? == KeyPhaseOutcome::Navigated {
            break;
        }
    }
    Ok(if sent > 1 {
        format!("Sent {description} ×{sent} to the canvas.")
    } else {
        "Sent the key to the canvas.".into()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routine_deadline_ignores_late_callbacks_and_never_tags_disconnects_or_errors() {
        let (late, first) = mpsc::channel();
        assert_eq!(receive_eval(first, Duration::ZERO), Ok(None));
        let (current, second) = mpsc::channel();
        assert!(late.send(Ok("late".to_owned())).is_err());
        current.send(Ok("current".to_owned())).unwrap();
        assert_eq!(
            receive_eval(second, Duration::ZERO),
            Ok(Some("current".to_owned()))
        );

        let (gone, lost) = mpsc::channel();
        drop(gone);
        assert_eq!(
            receive_eval(lost, Duration::ZERO),
            Err(UNCONFIRMED.to_owned())
        );
        let (failed, error) = mpsc::channel();
        failed
            .send(Err("WebKit read timed out.".to_owned()))
            .unwrap();
        assert_eq!(
            receive_eval(error, Duration::ZERO),
            Err("WebKit read timed out.".to_owned())
        );
    }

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

        let (combo, shortcut) = parse_keys("ArrowLeft+Space").expect("multi-key hold should parse");
        assert!(!shortcut);
        assert_eq!(combo.len(), 2);
        assert_eq!(combo[0].code, 123);
        assert_eq!(combo[1].code, 49);

        let (boost, _) = parse_keys("Shift+ArrowRight+Space").expect("shift + multi-key should parse");
        assert_eq!(boost.len(), 2);
        assert_eq!(boost[0].flags, 1 << 17);

        assert!(parse_key("Hyper+a").is_err());
        assert!(parse_key("NotAKey").is_err());
    }

    #[test]
    fn format_js_exception_unwraps_interact_errors_and_preserves_runtime_locations() {
        assert_eq!(
            format_js_exception("Error: Read this canvas page before interacting with it.", Some(1), Some(20)),
            Some("Read this canvas page before interacting with it.".into())
        );
        assert_eq!(
            format_js_exception("TypeError: null is not an object", Some(42), Some(10)),
            Some("TypeError: null is not an object (line 42:10)".into())
        );
        assert_eq!(
            format_js_exception("SyntaxError: Unexpected token", Some(7), None),
            Some("SyntaxError: Unexpected token (line 7)".into())
        );
        assert_eq!(format_js_exception("   ", Some(1), Some(1)), None);
    }

    #[test]
    fn key_phase_transition_treats_navigation_after_keydown_as_clean_completion() {
        assert_eq!(key_phase_transition(true, true, true), Ok(None));
        assert_eq!(key_phase_transition(false, true, true), Ok(None));
        assert!(key_phase_transition(true, true, false).is_err());
        assert!(key_phase_transition(true, false, true).is_err());
        // Pressing Enter submits Google search during keyDown before the 40ms keyUp runs.
        assert_eq!(
            key_phase_transition(false, true, false),
            Ok(Some(KeyPhaseOutcome::Navigated))
        );
        assert_eq!(
            key_phase_transition(false, false, true),
            Ok(Some(KeyPhaseOutcome::Navigated))
        );
    }

    #[test]
    fn zoom_computation_clamps_bounds_and_supports_steps() {
        assert_eq!(compute_zoom(1.0, Some("in"), None).unwrap(), 1.1);
        assert_eq!(compute_zoom(1.0, Some("out"), None).unwrap(), 0.9);
        assert_eq!(compute_zoom(1.5, Some("reset"), None).unwrap(), 1.0);
        assert_eq!(compute_zoom(1.25, Some("status"), None).unwrap(), 1.25);
        assert_eq!(compute_zoom(1.0, None, Some(2.0)).unwrap(), 2.0);
        assert_eq!(compute_zoom(3.0, Some("in"), None).unwrap(), MAX_ZOOM);
        assert_eq!(compute_zoom(0.25, Some("out"), None).unwrap(), MIN_ZOOM);
        assert!(compute_zoom(1.0, None, Some(5.0)).is_err());
        assert!(compute_zoom(1.0, Some("bogus"), None).is_err());
    }
}
