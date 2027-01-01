//! Native macOS mouse-tracked 16:9 screen capture for local Hex dictation.
//!
//! Captures individual still WebP frames (never video) into `$TMPDIR/hobkin-screen-dictation/<id>/screenshots/`,
//! writes plain-text LLM-first `metadata.txt` beside `screenshots/`, and enforces configurable auto-cleanup
//! (default 60 minutes) without ever storing screenshots inside `~/.hobkin`.

use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{Runtime, State, Webview};

use crate::browser::from_main;

pub const CAPTURE_ROOT_DIR: &str = "hobkin-screen-dictation";
pub const MIN_FPS: f64 = 0.5;
pub const MAX_FPS: f64 = 2.0;
pub const MIN_CLEANUP_MINUTES: u32 = 15;
pub const MAX_CLEANUP_MINUTES: u32 = 240;
pub const DEFAULT_CLEANUP_MINUTES: u32 = 60;
const MAX_CAPTURE_DURATION_MS: u64 = 15 * 60 * 1000;
const SWEEP_INTERVAL: Duration = Duration::from_secs(10 * 60);
const WEBP_QUALITY: f32 = 78.0;
const WEBP_METHOD: i32 = 2;
const STATIC_MOUSE_TOLERANCE_PX: u32 = 4;
const STATIC_CROP_TOLERANCE_PT: f64 = 2.0;
const STATIC_DIFF_CHANNEL_THRESHOLD: u8 = 12;
const STATIC_CHANGED_FRACTION_LIMIT: f64 = 0.0005;
const STATIC_PIXEL_STRIDE: usize = 16;

static NEXT_ID_SEQ: AtomicU64 = AtomicU64::new(1);

#[cfg(target_os = "macos")]
#[repr(C)]
struct HobkinDisplayQuery {
    display_id: u32,
    display_x: f64,
    display_y: f64,
    display_w: f64,
    display_h: f64,
    mouse_x: f64,
    mouse_y: f64,
    backing_scale: f64,
    frontmost_app: [std::ffi::c_char; 128],
}

#[cfg(target_os = "macos")]
extern "C" {
    fn hobkin_sc_preflight_access() -> bool;
    fn hobkin_sc_asked() -> bool;
    fn hobkin_sc_request_access() -> bool;
    fn hobkin_sc_query_pointer_display(out: *mut HobkinDisplayQuery) -> bool;
    fn hobkin_sc_reset_cache();
    fn hobkin_sc_capture_rgba(
        display_id: u32,
        src_x: f64,
        src_y: f64,
        src_w: f64,
        src_h: f64,
        out_w: u32,
        out_h: u32,
        out_rgba: *mut *mut u8,
        out_actual_w: *mut u32,
        out_actual_h: *mut u32,
    ) -> i32;
    fn hobkin_sc_free(ptr: *mut std::ffi::c_void);
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CropPlan {
    pub src_x: f64,
    pub src_y: f64,
    pub src_w: f64,
    pub src_h: f64,
    pub out_w: u32,
    pub out_h: u32,
    pub mouse_img_x: u32,
    pub mouse_img_y: u32,
}

/// Computes a display-local 16:9 mouse-centered crop (full display height on ultrawides,
/// full display on standard/taller monitors), clamped inside the display bounds and scaled
/// down to fit within 1920x1080 with even pixel dimensions.
pub fn compute_crop_rect(
    display_x: f64,
    display_y: f64,
    display_w: f64,
    display_h: f64,
    mouse_x: f64,
    mouse_y: f64,
    backing_scale: f64,
) -> Option<CropPlan> {
    if !display_w.is_finite()
        || !display_h.is_finite()
        || display_w <= 0.0
        || display_h <= 0.0
        || !backing_scale.is_finite()
        || backing_scale <= 0.0
    {
        return None;
    }
    let scale = backing_scale.clamp(1.0, 4.0);
    let local_mx = (mouse_x - display_x).clamp(0.0, display_w);
    let local_my = (mouse_y - display_y).clamp(0.0, display_h);

    let aspect = display_w / display_h;
    let target_aspect = 16.0 / 9.0;
    let (src_x, src_y, src_w, src_h) = if aspect > target_aspect + 0.02 {
        // Ultrawide: keep full display height in a 16:9 slice horizontally centered on the mouse.
        let crop_h = display_h;
        let crop_w = (crop_h * target_aspect).min(display_w);
        let max_x = (display_w - crop_w).max(0.0);
        let crop_x = (local_mx - crop_w / 2.0).clamp(0.0, max_x);
        (crop_x, 0.0, crop_w, crop_h)
    } else {
        (0.0, 0.0, display_w, display_h)
    };

    let native_w = src_w * scale;
    let native_h = src_h * scale;
    let downscale = (1920.0 / native_w).min(1080.0 / native_h).min(1.0);
    let raw_w = (native_w * downscale).round().clamp(2.0, 1920.0) as u32;
    let raw_h = (native_h * downscale).round().clamp(2.0, 1080.0) as u32;
    let out_w = (raw_w & !1).max(2);
    let out_h = (raw_h & !1).max(2);

    let rel_x = ((local_mx - src_x) / src_w).clamp(0.0, 1.0);
    let rel_y = ((local_my - src_y) / src_h).clamp(0.0, 1.0);
    let mouse_img_x = (rel_x * f64::from(out_w.saturating_sub(1))).round() as u32;
    let mouse_img_y = (rel_y * f64::from(out_h.saturating_sub(1))).round() as u32;

    Some(CropPlan {
        src_x,
        src_y,
        src_w,
        src_h,
        out_w,
        out_h,
        mouse_img_x,
        mouse_img_y,
    })
}

/// Fast strided pixel comparison for static-frame deduplication.
pub fn frames_visually_similar(prev_rgba: &[u8], curr_rgba: &[u8]) -> bool {
    if prev_rgba.len() != curr_rgba.len() || prev_rgba.len() < 4 || prev_rgba.len() % 4 != 0 {
        return false;
    }
    let total_pixels = prev_rgba.len() / 4;
    let mut sampled = 0usize;
    let mut changed = 0usize;
    let mut px = 0usize;
    while px < total_pixels {
        let off = px * 4;
        let dr = prev_rgba[off].abs_diff(curr_rgba[off]);
        let dg = prev_rgba[off + 1].abs_diff(curr_rgba[off + 1]);
        let db = prev_rgba[off + 2].abs_diff(curr_rgba[off + 2]);
        if dr > STATIC_DIFF_CHANNEL_THRESHOLD
            || dg > STATIC_DIFF_CHANNEL_THRESHOLD
            || db > STATIC_DIFF_CHANNEL_THRESHOLD
        {
            changed += 1;
        }
        sampled += 1;
        px += STATIC_PIXEL_STRIDE;
    }
    if sampled == 0 {
        return false;
    }
    (changed as f64) / (sampled as f64) < STATIC_CHANGED_FRACTION_LIMIT
}

struct WebpPictureGuard(libwebp_sys::WebPPicture);
impl Drop for WebpPictureGuard {
    fn drop(&mut self) {
        // SAFETY: `self.0` was initialized via `WebPPictureInitInternal`.
        unsafe { libwebp_sys::WebPPictureFree(&mut self.0) };
    }
}

struct WebpWriterGuard(libwebp_sys::WebPMemoryWriter);
impl Drop for WebpWriterGuard {
    fn drop(&mut self) {
        // SAFETY: `self.0` was initialized via `WebPMemoryWriterInit`.
        unsafe { libwebp_sys::WebPMemoryWriterClear(&mut self.0) };
    }
}

/// Encodes an RGBA8 image buffer to lossy WebP using statically linked libwebp.
pub fn encode_rgba_to_webp(rgba: &[u8], width: u32, height: u32, quality: f32) -> Result<Vec<u8>, String> {
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| "Image dimensions overflow.".to_string())?;
    if width == 0 || height == 0 || rgba.len() != expected {
        return Err("Invalid RGBA buffer dimensions.".to_string());
    }
    let width_i = i32::try_from(width).map_err(|_| "Width out of range.".to_string())?;
    let height_i = i32::try_from(height).map_err(|_| "Height out of range.".to_string())?;
    let stride = width_i
        .checked_mul(4)
        .ok_or_else(|| "Stride overflow.".to_string())?;

    // SAFETY: All libwebp structs are properly initialized via their ABI-checked init functions,
    // pointers remain valid for the duration of encoding, and drop guards free C allocations.
    unsafe {
        let mut config = std::mem::MaybeUninit::<libwebp_sys::WebPConfig>::uninit();
        if libwebp_sys::WebPConfigInitInternal(
            config.as_mut_ptr(),
            libwebp_sys::WebPPreset::WEBP_PRESET_DEFAULT,
            quality.clamp(10.0, 100.0),
            libwebp_sys::WEBP_ENCODER_ABI_VERSION as i32,
        ) == 0
        {
            return Err("Failed to initialize WebP encoder configuration.".to_string());
        }
        let mut config = config.assume_init();
        config.method = WEBP_METHOD;
        config.thread_level = 1;
        config.pass = 1;
        config.preprocessing = 0;

        let mut raw_pic = std::mem::MaybeUninit::<libwebp_sys::WebPPicture>::uninit();
        if libwebp_sys::WebPPictureInitInternal(
            raw_pic.as_mut_ptr(),
            libwebp_sys::WEBP_ENCODER_ABI_VERSION as i32,
        ) == 0
        {
            return Err("Failed to initialize WebP picture.".to_string());
        }
        let mut pic = WebpPictureGuard(raw_pic.assume_init());
        pic.0.use_argb = 0;
        pic.0.width = width_i;
        pic.0.height = height_i;

        if libwebp_sys::WebPPictureImportRGBA(&mut pic.0, rgba.as_ptr(), stride) == 0 {
            return Err("Failed to import RGBA pixels into WebP picture.".to_string());
        }

        let mut raw_writer = std::mem::MaybeUninit::<libwebp_sys::WebPMemoryWriter>::uninit();
        libwebp_sys::WebPMemoryWriterInit(raw_writer.as_mut_ptr());
        let mut writer = WebpWriterGuard(raw_writer.assume_init());
        pic.0.writer = Some(libwebp_sys::WebPMemoryWrite);
        pic.0.custom_ptr = (&mut writer.0 as *mut libwebp_sys::WebPMemoryWriter).cast();

        if libwebp_sys::WebPEncode(&config, &mut pic.0) == 0 {
            return Err("WebP encoding failed.".to_string());
        }
        if writer.0.mem.is_null() || writer.0.size == 0 {
            return Err("WebP encoder produced empty output.".to_string());
        }
        Ok(std::slice::from_raw_parts(writer.0.mem, writer.0.size).to_vec())
    }
}

/// Validates `<YYYYMMDD-HHMMSS>-<8-hex>` capture IDs.
pub fn is_valid_capture_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.len() != 24 {
        return false;
    }
    bytes.iter().enumerate().all(|(i, b)| match i {
        8 | 15 => *b == b'-',
        0..=7 | 9..=14 => b.is_ascii_digit(),
        16..=23 => b.is_ascii_hexdigit() && !b.is_ascii_uppercase(),
        _ => false,
    })
}

fn generate_capture_id(now: SystemTime) -> String {
    let secs = now
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let (year, month, day, hour, minute, second) = utc_ymd_hms(secs);
    let nanos = now
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .subsec_nanos();
    let seq = NEXT_ID_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = u64::from(std::process::id());
    let mixed = ((u64::from(nanos) << 16) ^ (seq.wrapping_mul(0x9e37_79b9_7f4a_7c15)) ^ (pid << 8)) as u32;
    format!("{year:04}{month:02}{day:02}-{hour:02}{minute:02}{second:02}-{mixed:08x}")
}

fn utc_ymd_hms(unix_secs: u64) -> (i64, u32, u32, u32, u32, u32) {
    let days = (unix_secs / 86_400) as i64;
    let rem = unix_secs % 86_400;
    let hour = (rem / 3_600) as u32;
    let minute = ((rem % 3_600) / 60) as u32;
    let second = (rem % 60) as u32;
    // Howard Hinnant civil-from-days algorithm.
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(m <= 2);
    (year, m as u32, d as u32, hour, minute, second)
}

fn format_iso_utc(now: SystemTime) -> String {
    let secs = now.duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    let (year, month, day, hour, minute, second) = utc_ymd_hms(secs);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

fn format_ts(ms: u64) -> String {
    let total_tenths = (ms + 50) / 100;
    let tenths = total_tenths % 10;
    let total_secs = total_tenths / 10;
    let secs = total_secs % 60;
    let mins = total_secs / 60;
    format!("{mins:02}:{secs:02}.{tenths}")
}

#[derive(Debug, Clone)]
pub struct CapturedFrame {
    pub start_ms: u64,
    pub end_ms: u64,
    pub mouse_x: u32,
    pub mouse_y: u32,
    pub width: u32,
    pub height: u32,
    pub app: String,
    pub path: PathBuf,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptSegment {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
}

fn format_frame_line(frame: &CapturedFrame) -> String {
    let ts = if frame.end_ms > frame.start_ms + 250 {
        format!("{}-{}", format_ts(frame.start_ms), format_ts(frame.end_ms))
    } else {
        format_ts(frame.start_ms)
    };
    let clean_app = frame
        .app
        .replace(['\r', '\n', '"'], " ")
        .trim()
        .to_string();
    if clean_app.is_empty() {
        format!(
            "  {} | mouse=({}, {}) | {}",
            ts,
            frame.mouse_x,
            frame.mouse_y,
            frame.path.display()
        )
    } else {
        format!(
            "  {} | mouse=({}, {}) | app=\"{}\" | {}",
            ts,
            frame.mouse_x,
            frame.mouse_y,
            clean_app,
            frame.path.display()
        )
    }
}

/// Builds the plain-text LLM-first `metadata.txt` file pairing spoken phrases with captured frames.
pub fn format_metadata_txt(
    capture_id: &str,
    started_at_iso: &str,
    fps: f64,
    duration_ms: u64,
    frames: &[CapturedFrame],
    segments: &[TranscriptSegment],
) -> String {
    let mut out = String::new();
    let image_size = frames
        .first()
        .map(|f| format!("{}x{}", f.width, f.height))
        .unwrap_or_else(|| "1920x1080".to_string());
    let effective_duration = duration_ms.max(
        frames
            .last()
            .map(|f| f.end_ms)
            .unwrap_or(0)
            .max(segments.iter().map(|s| s.end_ms).max().unwrap_or(0)),
    );

    out.push_str(&format!("capture_id: {capture_id}\n"));
    out.push_str(&format!("started_at: {started_at_iso}\n"));
    out.push_str(&format!("fps: {fps:.1}\n"));
    out.push_str(&format!(
        "image_size: {image_size} (16:9 mouse-tracked, cursor visible)\n"
    ));
    out.push_str(&format!("frames: {}\n", frames.len()));
    out.push_str(&format!(
        "duration: {:.1}s\n",
        (effective_duration as f64) / 1000.0
    ));

    let mut clean_segments: Vec<TranscriptSegment> = segments
        .iter()
        .filter_map(|seg| {
            let trimmed = seg.text.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(TranscriptSegment {
                    start_ms: seg.start_ms,
                    end_ms: seg.end_ms.max(seg.start_ms),
                    text: trimmed.replace(['\r', '\n'], " "),
                })
            }
        })
        .collect();
    clean_segments.sort_by_key(|s| (s.start_ms, s.end_ms));

    if clean_segments.is_empty() {
        if !frames.is_empty() {
            let t0 = frames.first().map(|f| f.start_ms).unwrap_or(0);
            let t1 = frames.last().map(|f| f.end_ms).unwrap_or(effective_duration);
            out.push_str(&format!(
                "\n[{} - {}] (no speech transcribed)\n",
                format_ts(t0),
                format_ts(t1)
            ));
            for frame in frames {
                out.push_str(&format_frame_line(frame));
                out.push('\n');
            }
        }
        return out;
    }

    // Assign every frame to overlapping speech segments or to chronological silence buckets between them.
    let mut seg_frames: Vec<Vec<&CapturedFrame>> = vec![Vec::new(); clean_segments.len()];
    let mut silence_frames: Vec<Vec<&CapturedFrame>> = vec![Vec::new(); clean_segments.len() + 1];

    for frame in frames {
        let mut matched_any = false;
        for (idx, seg) in clean_segments.iter().enumerate() {
            // Overlap check with 250ms boundary margin so frames right on a speech edge pair naturally.
            let seg_lo = seg.start_ms.saturating_sub(250);
            let seg_hi = seg.end_ms.saturating_add(250);
            if frame.end_ms >= seg_lo && frame.start_ms <= seg_hi {
                seg_frames[idx].push(frame);
                matched_any = true;
            }
        }
        if !matched_any {
            // Place frame in the gap bucket before the first segment that starts after frame.start_ms.
            let bucket = clean_segments
                .iter()
                .position(|seg| seg.start_ms > frame.start_ms)
                .unwrap_or(clean_segments.len());
            silence_frames[bucket].push(frame);
        }
    }

    for (idx, seg) in clean_segments.iter().enumerate() {
        if !silence_frames[idx].is_empty() {
            let t0 = silence_frames[idx].first().map(|f| f.start_ms).unwrap_or(0);
            let t1 = silence_frames[idx].last().map(|f| f.end_ms).unwrap_or(t0);
            out.push_str(&format!(
                "\n[{} - {}] (silence)\n",
                format_ts(t0),
                format_ts(t1)
            ));
            for frame in &silence_frames[idx] {
                out.push_str(&format_frame_line(frame));
                out.push('\n');
            }
        }

        out.push_str(&format!(
            "\n[{} - {}] \"{}\"\n",
            format_ts(seg.start_ms),
            format_ts(seg.end_ms),
            seg.text
        ));
        for frame in &seg_frames[idx] {
            out.push_str(&format_frame_line(frame));
            out.push('\n');
        }
    }

    if let Some(tail) = silence_frames.last() {
        if !tail.is_empty() {
            let t0 = tail.first().map(|f| f.start_ms).unwrap_or(0);
            let t1 = tail.last().map(|f| f.end_ms).unwrap_or(t0);
            out.push_str(&format!(
                "\n[{} - {}] (silence)\n",
                format_ts(t0),
                format_ts(t1)
            ));
            for frame in tail {
                out.push_str(&format_frame_line(frame));
                out.push('\n');
            }
        }
    }

    out
}

pub fn capture_root_dir() -> PathBuf {
    std::env::temp_dir().join(CAPTURE_ROOT_DIR)
}

#[cfg(unix)]
fn set_mode(path: &Path, mode: u32) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
fn set_mode(_path: &Path, _mode: u32) -> std::io::Result<()> {
    Ok(())
}

fn ensure_private_dir(path: &Path) -> Result<(), String> {
    fs::create_dir_all(path).map_err(|e| format!("Could not create capture directory: {e}"))?;
    let meta = fs::symlink_metadata(path)
        .map_err(|e| format!("Could not inspect capture directory: {e}"))?;
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err("Capture root is not a real directory.".to_string());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // SAFETY: `getuid()` has no preconditions and never fails.
        let uid = unsafe { libc_getuid() };
        if meta.uid() != uid {
            return Err("Capture directory is not owned by the current user.".to_string());
        }
    }
    let _ = set_mode(path, 0o700);
    Ok(())
}

#[cfg(unix)]
extern "C" {
    #[link_name = "getuid"]
    fn libc_getuid() -> u32;
}

fn write_private_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut opts = OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts
        .open(path)
        .map_err(|e| format!("Could not write capture file: {e}"))?;
    file.write_all(bytes)
        .map_err(|e| format!("Could not flush capture file: {e}"))?;
    let _ = set_mode(path, 0o600);
    Ok(())
}

fn latest_mtime(dir: &Path) -> Option<SystemTime> {
    let mut latest = fs::symlink_metadata(dir).ok()?.modified().ok()?;
    let metadata_file = dir.join("metadata.txt");
    if let Ok(m) = fs::symlink_metadata(&metadata_file).and_then(|s| s.modified()) {
        if m > latest {
            latest = m;
        }
    }
    let screenshots = dir.join("screenshots");
    if let Ok(m) = fs::symlink_metadata(&screenshots).and_then(|s| s.modified()) {
        if m > latest {
            latest = m;
        }
    }
    Some(latest)
}

/// Safely removes expired capture directories older than `max_age` directly under `root`,
/// skipping any IDs in `protected` and refusing symlinks or foreign-owned directories.
pub fn sweep_expired_captures(
    root: &Path,
    protected: &HashSet<String>,
    sent_times: &HashMap<String, SystemTime>,
    now: SystemTime,
    max_age: Duration,
) -> usize {
    let Ok(root_meta) = fs::symlink_metadata(root) else {
        return 0;
    };
    if !root_meta.is_dir() || root_meta.file_type().is_symlink() {
        return 0;
    }
    #[cfg(unix)]
    let uid = {
        use std::os::unix::fs::MetadataExt;
        // SAFETY: `getuid()` has no preconditions.
        let current = unsafe { libc_getuid() };
        if root_meta.uid() != current {
            return 0;
        }
        current
    };

    let Ok(entries) = fs::read_dir(root) else {
        return 0;
    };
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(id) = name.to_str() else { continue };
        if !is_valid_capture_id(id) || protected.contains(id) {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_dir() || meta.file_type().is_symlink() {
            continue;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if meta.uid() != uid {
                continue;
            }
        }
        let reference_time = sent_times
            .get(id)
            .copied()
            .or_else(|| latest_mtime(&path))
            .unwrap_or(UNIX_EPOCH);
        let age = now.duration_since(reference_time).unwrap_or_default();
        if age >= max_age && fs::remove_dir_all(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

fn delete_capture_dir_safely(root: &Path, id: &str) -> bool {
    if !is_valid_capture_id(id) {
        return false;
    }
    let path = root.join(id);
    let Ok(meta) = fs::symlink_metadata(&path) else {
        return false;
    };
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // SAFETY: `getuid()` has no preconditions.
        let uid = unsafe { libc_getuid() };
        if meta.uid() != uid {
            return false;
        }
    }
    fs::remove_dir_all(&path).is_ok()
}

struct SessionShared {
    id: String,
    dir: PathBuf,
    frames_dir: PathBuf,
    started_at_iso: String,
    origin: Instant,
    fps_bits: AtomicU64,
    paused: AtomicBool,
    stop: AtomicBool,
    limit_reached: AtomicBool,
    wake: (Mutex<()>, Condvar),
    state: Mutex<SessionFramesState>,
}

struct SessionFramesState {
    frames: Vec<CapturedFrame>,
    next_index: u32,
    last_rgba: Option<Vec<u8>>,
    last_display_id: u32,
    last_crop: Option<CropPlan>,
    last_error: Option<String>,
}

struct ActiveSession {
    shared: Arc<SessionShared>,
    worker: Option<JoinHandle<()>>,
}

impl ActiveSession {
    fn stop_and_join(&mut self) {
        self.shared.stop.store(true, Ordering::SeqCst);
        let (_guard, cv) = &self.shared.wake;
        cv.notify_all();
        if let Some(handle) = self.worker.take() {
            let _ = handle.join();
        }
        #[cfg(target_os = "macos")]
        // SAFETY: Resets Objective-C ScreenCaptureKit filter cache cleanly after worker stops.
        unsafe {
            hobkin_sc_reset_cache();
        }
    }
}

struct ManagerState {
    active: Option<ActiveSession>,
    draft_ids: HashSet<String>,
    sent_times: HashMap<String, SystemTime>,
}

pub struct ScreenCaptures {
    root: PathBuf,
    cleanup_minutes: AtomicU32,
    state: Mutex<ManagerState>,
    sweeper_stop: Arc<(AtomicBool, Mutex<()>, Condvar)>,
    sweeper: Mutex<Option<JoinHandle<()>>>,
}

impl Default for ScreenCaptures {
    fn default() -> Self {
        Self::with_root(capture_root_dir())
    }
}

impl ScreenCaptures {
    pub fn with_root(root: PathBuf) -> Self {
        Self {
            root,
            cleanup_minutes: AtomicU32::new(DEFAULT_CLEANUP_MINUTES),
            state: Mutex::new(ManagerState {
                active: None,
                draft_ids: HashSet::new(),
                sent_times: HashMap::new(),
            }),
            sweeper_stop: Arc::new((AtomicBool::new(false), Mutex::new(()), Condvar::new())),
            sweeper: Mutex::new(None),
        }
    }

    pub fn start_sweeper(self: &Arc<Self>) {
        let mut slot = self.sweeper.lock().unwrap_or_else(PoisonError::into_inner);
        if slot.is_some() {
            return;
        }
        let manager = Arc::clone(self);
        let stop = Arc::clone(&self.sweeper_stop);
        *slot = Some(thread::spawn(move || {
            // Sweep leftover captures from crashes/restarts right away.
            let _ = manager.sweep_now();
            loop {
                let guard = stop.1.lock().unwrap_or_else(PoisonError::into_inner);
                if stop.0.load(Ordering::SeqCst) {
                    break;
                }
                let _ = stop.2.wait_timeout(guard, SWEEP_INTERVAL);
                if stop.0.load(Ordering::SeqCst) {
                    break;
                }
                let _ = manager.sweep_now();
            }
        }));
    }

    pub fn shutdown(&self) {
        self.stop_active_and_delete();
        self.sweeper_stop.0.store(true, Ordering::SeqCst);
        self.sweeper_stop.2.notify_all();
        if let Some(handle) = self
            .sweeper
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
        {
            let _ = handle.join();
        }
    }

    pub fn page_changed(&self) {
        self.stop_active_and_delete();
    }

    fn stop_active_and_delete(&self) {
        let mut active = {
            let mut st = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            st.active.take()
        };
        if let Some(mut session) = active.take() {
            let id = session.shared.id.clone();
            session.stop_and_join();
            let _ = delete_capture_dir_safely(&self.root, &id);
        }
    }

    pub fn sweep_now(&self) -> usize {
        let minutes = self.cleanup_minutes.load(Ordering::SeqCst);
        let max_age = Duration::from_secs(u64::from(minutes) * 60);
        let (protected, sent_times) = {
            let st = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            let mut protected = st.draft_ids.clone();
            if let Some(active) = &st.active {
                protected.insert(active.shared.id.clone());
            }
            (protected, st.sent_times.clone())
        };
        let removed = sweep_expired_captures(&self.root, &protected, &sent_times, SystemTime::now(), max_age);
        if removed > 0 {
            let mut st = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            st.sent_times
                .retain(|id, _| self.root.join(id).exists());
        }
        removed
    }

    pub fn set_cleanup_minutes(&self, minutes: u32) -> Result<CleanupResult, String> {
        if !(MIN_CLEANUP_MINUTES..=MAX_CLEANUP_MINUTES).contains(&minutes) {
            return Err(format!(
                "Cleanup retention must be between {MIN_CLEANUP_MINUTES} and {MAX_CLEANUP_MINUTES} minutes."
            ));
        }
        self.cleanup_minutes.store(minutes, Ordering::SeqCst);
        let removed = self.sweep_now();
        Ok(CleanupResult {
            cleanup_minutes: minutes,
            removed,
        })
    }

    pub fn start_capture(&self, fps: f64, offset_ms: u64) -> Result<CaptureStartResult, String> {
        if !fps.is_finite() || !(MIN_FPS..=MAX_FPS).contains(&fps) {
            return Err(format!("Capture rate must be between {MIN_FPS} and {MAX_FPS} fps."));
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = offset_ms;
            return Err("Screen capture is only available on macOS.".to_string());
        }

        #[cfg(target_os = "macos")]
        {
            // SAFETY: CoreGraphics preflight check is thread-safe and read-only.
            if !unsafe { hobkin_sc_preflight_access() } {
                // SAFETY: Triggers macOS Screen Recording permission prompt once when unavailable.
                let _ = unsafe { hobkin_sc_request_access() };
                return Err(
                    "PERMISSION_DENIED: Screen Recording permission is required in System Settings > Privacy & Security > Screen & System Audio Recording."
                        .to_string(),
                );
            }

            ensure_private_dir(&self.root)?;
            let now = SystemTime::now();
            let id = generate_capture_id(now);
            let dir = self.root.join(&id);
            let frames_dir = dir.join("screenshots");
            ensure_private_dir(&dir)?;
            ensure_private_dir(&frames_dir)?;

            // Stop any lingering previous active capture cleanly.
            let mut previous = {
                let mut st = self.state.lock().unwrap_or_else(PoisonError::into_inner);
                st.active.take()
            };
            if let Some(mut prev) = previous.take() {
                let prev_id = prev.shared.id.clone();
                prev.stop_and_join();
                let _ = delete_capture_dir_safely(&self.root, &prev_id);
            }

            let origin = Instant::now()
                .checked_sub(Duration::from_millis(offset_ms))
                .unwrap_or_else(Instant::now);
            let started_at_iso = format_iso_utc(now);

            let shared = Arc::new(SessionShared {
                id: id.clone(),
                dir: dir.clone(),
                frames_dir: frames_dir.clone(),
                started_at_iso,
                origin,
                fps_bits: AtomicU64::new(fps.to_bits()),
                paused: AtomicBool::new(false),
                stop: AtomicBool::new(false),
                limit_reached: AtomicBool::new(false),
                wake: (Mutex::new(()), Condvar::new()),
                state: Mutex::new(SessionFramesState {
                    frames: Vec::new(),
                    next_index: 1,
                    last_rgba: None,
                    last_display_id: 0,
                    last_crop: None,
                    last_error: None,
                }),
            });

            let worker_shared = Arc::clone(&shared);
            let worker = thread::Builder::new()
                .name("hobkin-screen-capture".to_string())
                .spawn(move || capture_worker_loop(worker_shared))
                .map_err(|e| format!("Could not start capture worker: {e}"))?;

            {
                let mut st = self.state.lock().unwrap_or_else(PoisonError::into_inner);
                st.active = Some(ActiveSession {
                    shared,
                    worker: Some(worker),
                });
            }

            Ok(CaptureStartResult {
                id,
                dir: dir.to_string_lossy().into_owned(),
                frames_dir: frames_dir.to_string_lossy().into_owned(),
                fps,
            })
        }
    }

    pub fn pause_capture(&self, id: &str) -> Result<CaptureStatus, String> {
        if !is_valid_capture_id(id) {
            return Err("Invalid capture ID.".to_string());
        }
        let shared = self.active_shared(id)?;
        shared.paused.store(true, Ordering::SeqCst);
        shared.wake.1.notify_all();
        Ok(status_of(&shared))
    }

    pub fn resume_capture(&self, id: &str, fps: Option<f64>) -> Result<CaptureStatus, String> {
        if !is_valid_capture_id(id) {
            return Err("Invalid capture ID.".to_string());
        }
        if let Some(rate) = fps {
            if !rate.is_finite() || !(MIN_FPS..=MAX_FPS).contains(&rate) {
                return Err(format!("Capture rate must be between {MIN_FPS} and {MAX_FPS} fps."));
            }
        }
        let shared = self.active_shared(id)?;
        if shared.limit_reached.load(Ordering::SeqCst) {
            return Ok(status_of(&shared));
        }
        if let Some(rate) = fps {
            shared.fps_bits.store(rate.to_bits(), Ordering::SeqCst);
        }
        shared.paused.store(false, Ordering::SeqCst);
        shared.wake.1.notify_all();
        Ok(status_of(&shared))
    }

    pub fn capture_status(&self, id: &str) -> Result<CaptureStatus, String> {
        if !is_valid_capture_id(id) {
            return Err("Invalid capture ID.".to_string());
        }
        let shared = self.active_shared(id)?;
        Ok(status_of(&shared))
    }

    pub fn finalize_capture(
        &self,
        id: &str,
        segments: Vec<TranscriptSegment>,
        duration_ms: u64,
    ) -> Result<CaptureSummary, String> {
        if !is_valid_capture_id(id) {
            return Err("Invalid capture ID.".to_string());
        }
        let mut session = {
            let mut st = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            match &st.active {
                Some(active) if active.shared.id == id => st.active.take().unwrap(),
                _ => return Err("No active screen capture with that ID.".to_string()),
            }
        };

        // Wait cleanly for any in-flight screenshot encode before writing metadata.txt.
        session.stop_and_join();

        let shared = &session.shared;
        let frames = {
            let fs = shared.state.lock().unwrap_or_else(PoisonError::into_inner);
            fs.frames.clone()
        };
        if frames.is_empty() {
            let _ = delete_capture_dir_safely(&self.root, id);
            return Ok(CaptureSummary {
                id: id.to_string(),
                metadata_path: String::new(),
                frames_dir: String::new(),
                frame_count: 0,
                duration_ms,
                limit_reached: shared.limit_reached.load(Ordering::SeqCst),
            });
        }

        let fps = f64::from_bits(shared.fps_bits.load(Ordering::SeqCst));
        let metadata_text = format_metadata_txt(
            &shared.id,
            &shared.started_at_iso,
            fps,
            duration_ms,
            &frames,
            &segments,
        );
        let metadata_path = shared.dir.join("metadata.txt");
        let tmp_path = shared.dir.join("metadata.txt.tmp");
        write_private_file(&tmp_path, metadata_text.as_bytes())?;
        fs::rename(&tmp_path, &metadata_path)
            .map_err(|e| format!("Could not finalize metadata.txt: {e}"))?;
        let _ = set_mode(&metadata_path, 0o600);

        {
            let mut st = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            st.draft_ids.insert(id.to_string());
        }

        Ok(CaptureSummary {
            id: id.to_string(),
            metadata_path: metadata_path.to_string_lossy().into_owned(),
            frames_dir: shared.frames_dir.to_string_lossy().into_owned(),
            frame_count: frames.len() as u32,
            duration_ms: duration_ms.max(frames.last().map(|f| f.end_ms).unwrap_or(0)),
            limit_reached: shared.limit_reached.load(Ordering::SeqCst),
        })
    }

    pub fn release_draft(&self, id: &str, delete_now: bool) -> Result<(), String> {
        if !is_valid_capture_id(id) {
            return Err("Invalid capture ID.".to_string());
        }
        // If still active (e.g. discarded mid-recording), stop its worker first.
        let mut active_match = {
            let mut st = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            st.draft_ids.remove(id);
            match &st.active {
                Some(active) if active.shared.id == id => st.active.take(),
                _ => None,
            }
        };
        if let Some(mut session) = active_match.take() {
            session.stop_and_join();
        }

        if delete_now {
            let _ = delete_capture_dir_safely(&self.root, id);
            let mut st = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            st.sent_times.remove(id);
        } else {
            let mut st = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            st.sent_times.insert(id.to_string(), SystemTime::now());
        }
        Ok(())
    }

    fn active_shared(&self, id: &str) -> Result<Arc<SessionShared>, String> {
        let st = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        match &st.active {
            Some(active) if active.shared.id == id => Ok(Arc::clone(&active.shared)),
            _ => Err("No active screen capture with that ID.".to_string()),
        }
    }
}

fn status_of(shared: &SessionShared) -> CaptureStatus {
    let st = shared.state.lock().unwrap_or_else(PoisonError::into_inner);
    CaptureStatus {
        id: shared.id.clone(),
        active: !shared.stop.load(Ordering::SeqCst),
        paused: shared.paused.load(Ordering::SeqCst),
        frame_count: st.frames.len() as u32,
        limit_reached: shared.limit_reached.load(Ordering::SeqCst),
        last_error: st.last_error.clone(),
    }
}

#[cfg(target_os = "macos")]
fn capture_worker_loop(shared: Arc<SessionShared>) {
    while !shared.stop.load(Ordering::SeqCst) {
        if shared.paused.load(Ordering::SeqCst) {
            let guard = shared.wake.0.lock().unwrap_or_else(PoisonError::into_inner);
            if shared.stop.load(Ordering::SeqCst) {
                break;
            }
            let _ = shared.wake.1.wait_timeout(guard, Duration::from_millis(200));
            continue;
        }

        let elapsed_ms = shared.origin.elapsed().as_millis() as u64;
        if elapsed_ms >= MAX_CAPTURE_DURATION_MS {
            shared.limit_reached.store(true, Ordering::SeqCst);
            shared.paused.store(true, Ordering::SeqCst);
            continue;
        }

        let tick_start = Instant::now();
        capture_single_tick(&shared, elapsed_ms);

        let fps = f64::from_bits(shared.fps_bits.load(Ordering::SeqCst)).clamp(MIN_FPS, MAX_FPS);
        let interval = Duration::from_millis((1000.0 / fps).round() as u64);
        let spent = tick_start.elapsed();
        if spent < interval {
            let wait = interval - spent;
            let guard = shared.wake.0.lock().unwrap_or_else(PoisonError::into_inner);
            if shared.stop.load(Ordering::SeqCst) {
                break;
            }
            let _ = shared.wake.1.wait_timeout(guard, wait);
        }
    }
}

#[cfg(target_os = "macos")]
fn capture_single_tick(shared: &SessionShared, elapsed_ms: u64) {
    let mut query = HobkinDisplayQuery {
        display_id: 0,
        display_x: 0.0,
        display_y: 0.0,
        display_w: 0.0,
        display_h: 0.0,
        mouse_x: 0.0,
        mouse_y: 0.0,
        backing_scale: 1.0,
        frontmost_app: [0; 128],
    };

    // SAFETY: `query` is a valid aligned pointer to `HobkinDisplayQuery`.
    let queried = unsafe { hobkin_sc_query_pointer_display(&mut query) };
    if !queried {
        return;
    }

    let Some(plan) = compute_crop_rect(
        query.display_x,
        query.display_y,
        query.display_w,
        query.display_h,
        query.mouse_x,
        query.mouse_y,
        query.backing_scale,
    ) else {
        return;
    };

    let mut raw_ptr: *mut u8 = std::ptr::null_mut();
    let mut actual_w: u32 = 0;
    let mut actual_h: u32 = 0;
    // SAFETY: All out-pointers are valid and `raw_ptr` is freed via `hobkin_sc_free`.
    let rc = unsafe {
        hobkin_sc_capture_rgba(
            query.display_id,
            plan.src_x,
            plan.src_y,
            plan.src_w,
            plan.src_h,
            plan.out_w,
            plan.out_h,
            &mut raw_ptr,
            &mut actual_w,
            &mut actual_h,
        )
    };
    if rc != 0 || raw_ptr.is_null() || actual_w == 0 || actual_h == 0 {
        if !raw_ptr.is_null() {
            // SAFETY: Allocated by `hobkin_sc_capture_rgba`.
            unsafe { hobkin_sc_free(raw_ptr.cast()) };
        }
        let mut st = shared.state.lock().unwrap_or_else(PoisonError::into_inner);
        st.last_error = Some(if rc == -2 {
            "Screen Recording permission was revoked or display unavailable.".to_string()
        } else {
            format!("Screen capture frame failed (code {rc}).")
        });
        return;
    }

    let byte_len = (actual_w as usize).saturating_mul(actual_h as usize).saturating_mul(4);
    // SAFETY: `hobkin_sc_capture_rgba` allocated `actual_w * actual_h * 4` bytes on success.
    let rgba = unsafe { std::slice::from_raw_parts(raw_ptr, byte_len).to_vec() };
    // SAFETY: Free immediately after copying to Rust-owned `Vec<u8>`.
    unsafe { hobkin_sc_free(raw_ptr.cast()) };

    // Extract frontmost app name cleanly from the NUL-terminated C buffer.
    let app = unsafe { std::ffi::CStr::from_ptr(query.frontmost_app.as_ptr()) }
        .to_string_lossy()
        .trim()
        .to_string();

    // Check static-frame deduplication before encoding WebP so unchanged frames cost zero disk or encode time.
    let index_to_write = {
        let mut st = shared.state.lock().unwrap_or_else(PoisonError::into_inner);
        st.last_error = None;
        let same_geometry = st.last_display_id == query.display_id
            && st.last_crop.is_some_and(|prev| {
                prev.out_w == actual_w
                    && prev.out_h == actual_h
                    && (prev.src_x - plan.src_x).abs() <= STATIC_CROP_TOLERANCE_PT
                    && (prev.src_y - plan.src_y).abs() <= STATIC_CROP_TOLERANCE_PT
                    && prev.mouse_img_x.abs_diff(plan.mouse_img_x) <= STATIC_MOUSE_TOLERANCE_PX
                    && prev.mouse_img_y.abs_diff(plan.mouse_img_y) <= STATIC_MOUSE_TOLERANCE_PX
            });

        if same_geometry
            && st
                .last_rgba
                .as_deref()
                .is_some_and(|prev| frames_visually_similar(prev, &rgba))
        {
            if let Some(last) = st.frames.last_mut() {
                last.end_ms = elapsed_ms.max(last.end_ms);
            }
            return;
        }
        st.next_index
    };

    let Ok(webp_bytes) = encode_rgba_to_webp(&rgba, actual_w, actual_h, WEBP_QUALITY) else {
        return;
    };

    let file_path = shared
        .frames_dir
        .join(format!("{index_to_write:04}.webp"));
    if write_private_file(&file_path, &webp_bytes).is_err() {
        return;
    }

    let mut st = shared.state.lock().unwrap_or_else(PoisonError::into_inner);
    st.frames.push(CapturedFrame {
        start_ms: elapsed_ms,
        end_ms: elapsed_ms,
        mouse_x: plan.mouse_img_x,
        mouse_y: plan.mouse_img_y,
        width: actual_w,
        height: actual_h,
        app,
        path: file_path,
    });
    st.next_index = index_to_write.saturating_add(1);
    st.last_rgba = Some(rgba);
    st.last_display_id = query.display_id;
    st.last_crop = Some(plan);
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionResult {
    pub granted: bool,
    pub asked: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureStartResult {
    pub id: String,
    pub dir: String,
    pub frames_dir: String,
    pub fps: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureStatus {
    pub id: String,
    pub active: bool,
    pub paused: bool,
    pub frame_count: u32,
    pub limit_reached: bool,
    pub last_error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSummary {
    pub id: String,
    pub metadata_path: String,
    pub frames_dir: String,
    pub frame_count: u32,
    pub duration_ms: u64,
    pub limit_reached: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupResult {
    pub cleanup_minutes: u32,
    pub removed: usize,
}

fn permission_result() -> PermissionResult {
    #[cfg(target_os = "macos")]
    // SAFETY: Both functions take no arguments and only read app-local and system status.
    unsafe {
        PermissionResult { granted: hobkin_sc_preflight_access(), asked: hobkin_sc_asked() }
    }
    #[cfg(not(target_os = "macos"))]
    PermissionResult { granted: false, asked: false }
}

#[tauri::command]
pub fn screen_capture_permission<R: Runtime>(webview: Webview<R>) -> Result<PermissionResult, String> {
    from_main(&webview)?;
    Ok(permission_result())
}

#[tauri::command]
pub fn screen_capture_request_permission<R: Runtime>(
    webview: Webview<R>,
) -> Result<PermissionResult, String> {
    from_main(&webview)?;
    #[cfg(target_os = "macos")]
    if webview.window().is_focused().unwrap_or(false) {
        // SAFETY: Only the main view may request; the bridge skips prior decisions.
        let _ = unsafe { hobkin_sc_request_access() };
    }
    Ok(permission_result())
}

#[tauri::command]
pub fn screen_capture_start<R: Runtime>(
    webview: Webview<R>,
    captures: State<'_, Arc<ScreenCaptures>>,
    fps: f64,
    offset_ms: Option<u64>,
) -> Result<CaptureStartResult, String> {
    from_main(&webview)?;
    captures.start_capture(fps, offset_ms.unwrap_or(0))
}

#[tauri::command]
pub fn screen_capture_pause<R: Runtime>(
    webview: Webview<R>,
    captures: State<'_, Arc<ScreenCaptures>>,
    id: String,
) -> Result<CaptureStatus, String> {
    from_main(&webview)?;
    captures.pause_capture(&id)
}

#[tauri::command]
pub fn screen_capture_resume<R: Runtime>(
    webview: Webview<R>,
    captures: State<'_, Arc<ScreenCaptures>>,
    id: String,
    fps: Option<f64>,
) -> Result<CaptureStatus, String> {
    from_main(&webview)?;
    captures.resume_capture(&id, fps)
}

#[tauri::command]
pub fn screen_capture_status<R: Runtime>(
    webview: Webview<R>,
    captures: State<'_, Arc<ScreenCaptures>>,
    id: String,
) -> Result<CaptureStatus, String> {
    from_main(&webview)?;
    captures.capture_status(&id)
}

#[tauri::command]
pub fn screen_capture_finalize<R: Runtime>(
    webview: Webview<R>,
    captures: State<'_, Arc<ScreenCaptures>>,
    id: String,
    segments: Vec<TranscriptSegment>,
    duration_ms: u64,
) -> Result<CaptureSummary, String> {
    from_main(&webview)?;
    captures.finalize_capture(&id, segments, duration_ms)
}

#[tauri::command]
pub fn screen_capture_release_draft<R: Runtime>(
    webview: Webview<R>,
    captures: State<'_, Arc<ScreenCaptures>>,
    id: String,
    delete_now: bool,
) -> Result<(), String> {
    from_main(&webview)?;
    captures.release_draft(&id, delete_now)
}

#[tauri::command]
pub fn screen_capture_set_cleanup<R: Runtime>(
    webview: Webview<R>,
    captures: State<'_, Arc<ScreenCaptures>>,
    minutes: u32,
) -> Result<CleanupResult, String> {
    from_main(&webview)?;
    captures.set_cleanup_minutes(minutes)
}

#[tauri::command]
pub fn screen_capture_cleanup_now<R: Runtime>(
    webview: Webview<R>,
    captures: State<'_, Arc<ScreenCaptures>>,
) -> Result<CleanupResult, String> {
    from_main(&webview)?;
    let removed = captures.sweep_now();
    Ok(CleanupResult {
        cleanup_minutes: captures.cleanup_minutes.load(Ordering::SeqCst),
        removed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ultrawide_crop_centers_horizontally_on_mouse_and_scales_to_1080p() {
        let plan = compute_crop_rect(0.0, 0.0, 3440.0, 1440.0, 1720.0, 720.0, 1.0).unwrap();
        assert_eq!(plan.src_y, 0.0);
        assert_eq!(plan.src_h, 1440.0);
        assert!((plan.src_w - 2560.0).abs() < 0.01);
        assert!((plan.src_x - 440.0).abs() < 0.01);
        assert_eq!((plan.out_w, plan.out_h), (1920, 1080));
        assert!((plan.mouse_img_x as i32 - 960).abs() <= 1);
        assert!((plan.mouse_img_y as i32 - 540).abs() <= 1);
    }

    #[test]
    fn ultrawide_crop_clamps_to_left_and_right_edges_without_padding() {
        let left = compute_crop_rect(0.0, 0.0, 5120.0, 1440.0, 120.0, 360.0, 1.0).unwrap();
        assert_eq!(left.src_x, 0.0);
        assert_eq!((left.out_w, left.out_h), (1920, 1080));
        assert!(left.mouse_img_x < 120);

        let right = compute_crop_rect(0.0, 0.0, 5120.0, 1440.0, 5050.0, 720.0, 1.0).unwrap();
        assert!((right.src_x - (5120.0 - 2560.0)).abs() < 0.01);
        assert!(right.mouse_img_x > 1800);
    }

    #[test]
    fn retina_macbook_display_preserves_aspect_within_1080p() {
        let plan = compute_crop_rect(-1512.0, 0.0, 1512.0, 982.0, -756.0, 491.0, 2.0).unwrap();
        assert_eq!(plan.src_x, 0.0);
        assert_eq!(plan.src_w, 1512.0);
        assert!(plan.out_w <= 1920 && plan.out_h <= 1080);
        assert_eq!(plan.out_h, 1080);
        assert_eq!(plan.out_w % 2, 0);
    }

    #[test]
    fn static_frame_similarity_detects_identical_and_changed_frames() {
        let a = vec![120u8; 64 * 64 * 4];
        let mut b = a.clone();
        assert!(frames_visually_similar(&a, &b));
        // Mutate 10% of pixels significantly.
        for px in 0..(64 * 64 / 10) {
            b[px * 4] = 250;
        }
        assert!(!frames_visually_similar(&a, &b));
    }

    #[test]
    fn encodes_rgba_to_valid_webp_header() {
        let mut rgba = vec![0u8; 64 * 64 * 4];
        for y in 0..64 {
            for x in 0..64 {
                let off = (y * 64 + x) * 4;
                rgba[off] = (x * 4) as u8;
                rgba[off + 1] = (y * 4) as u8;
                rgba[off + 2] = 180;
                rgba[off + 3] = 255;
            }
        }
        let webp = encode_rgba_to_webp(&rgba, 64, 64, WEBP_QUALITY).unwrap();
        assert!(webp.len() > 24);
        assert_eq!(&webp[0..4], b"RIFF");
        assert_eq!(&webp[8..12], b"WEBP");
    }

    #[test]
    fn metadata_pairs_segments_unchanged_spans_and_silence() {
        let frames = vec![
            CapturedFrame {
                start_ms: 0,
                end_ms: 0,
                mouse_x: 960,
                mouse_y: 540,
                width: 1920,
                height: 1080,
                app: "Arc".into(),
                path: PathBuf::from("/tmp/cap/screenshots/0001.webp"),
            },
            CapturedFrame {
                start_ms: 1_000,
                end_ms: 3_000,
                mouse_x: 980,
                mouse_y: 550,
                width: 1920,
                height: 1080,
                app: "Arc".into(),
                path: PathBuf::from("/tmp/cap/screenshots/0002.webp"),
            },
            CapturedFrame {
                start_ms: 6_000,
                end_ms: 6_000,
                mouse_x: 400,
                mouse_y: 300,
                width: 1920,
                height: 1080,
                app: "Hobkin".into(),
                path: PathBuf::from("/tmp/cap/screenshots/0003.webp"),
            },
        ];
        let segments = vec![TranscriptSegment {
            start_ms: 400,
            end_ms: 3_500,
            text: "Look at this button right here.".into(),
        }];
        let txt = format_metadata_txt(
            "20261217-091022-a3f8c201",
            "2026-12-17T14:10:22Z",
            1.0,
            6_500,
            &frames,
            &segments,
        );
        assert!(txt.contains("capture_id: 20261217-091022-a3f8c201"));
        assert!(txt.contains("[00:00.4 - 00:03.5] \"Look at this button right here.\""));
        assert!(txt.contains("00:01.0-00:03.0 | mouse=(980, 550) | app=\"Arc\" | /tmp/cap/screenshots/0002.webp"));
        assert!(txt.contains("[00:06.0 - 00:06.0] (silence)"));
        assert!(txt.contains("/tmp/cap/screenshots/0003.webp"));
    }

    #[test]
    fn sweeper_removes_only_expired_unprotected_valid_captures() {
        let base = std::env::temp_dir().join(format!(
            "hobkin-sc-sweep-test-{}",
            NEXT_ID_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let expired_id = "20261217-080000-deadbeef";
        let fresh_id = "20261217-090000-cafebabe";
        let protected_id = "20261217-070000-12345678";
        let stray_name = "not-a-capture-dir";
        for name in [expired_id, fresh_id, protected_id, stray_name] {
            fs::create_dir_all(base.join(name)).unwrap();
        }

        let now = SystemTime::now();
        let mut protected = HashSet::new();
        protected.insert(protected_id.to_string());

        let mut sent_times = HashMap::new();
        sent_times.insert(expired_id.to_string(), now - Duration::from_secs(70 * 60));
        sent_times.insert(fresh_id.to_string(), now - Duration::from_secs(10 * 60));
        sent_times.insert(protected_id.to_string(), now - Duration::from_secs(120 * 60));

        let removed = sweep_expired_captures(&base, &protected, &sent_times, now, Duration::from_secs(60 * 60));
        assert_eq!(removed, 1);
        assert!(!base.join(expired_id).exists());
        assert!(base.join(fresh_id).exists());
        assert!(base.join(protected_id).exists());
        assert!(base.join(stray_name).exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn capture_id_validation_rejects_traversal_and_bad_shapes() {
        assert!(is_valid_capture_id("20261217-091022-a3f8c201"));
        assert!(!is_valid_capture_id("../20261217-091022-a3f8c201"));
        assert!(!is_valid_capture_id("20261217-091022-A3F8C201"));
        assert!(!is_valid_capture_id("short"));
    }
}
