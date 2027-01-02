//! Bounded interactions in the same native page the user sees. Only the main webview may call these commands.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, Url, Webview};

use super::download;
use super::files;
use super::onepassword::{self, LoginCandidate};
use super::ui_delegate::{self, DialogReply};
use super::{
    browser, from_main, page, read, read_active, step, text, Browser, Ordering, PendingNavigation,
    Shown,
};

static SHOT_SEQ: AtomicU64 = AtomicU64::new(1);
static XFER_SEQ: AtomicU64 = AtomicU64::new(1);
pub(crate) const MAX_BATCH_ACTIONS: usize = 50;
pub(crate) const MAX_WAIT_MS: u64 = 60_000;
/// Maximum serialized JSON payload for page-world file transfer helpers (48 MiB for 32 MiB base64).
const MAX_TRANSFER_SCRIPT_BYTES: usize = 48 * 1024 * 1024;
/// Grace window for WebKit to start provisional loading after `navigate`/`reload`/`back`/`forward`.
const PENDING_NAV_START_GRACE: Duration = Duration::from_millis(600);
/// Brief settle window when a loaded page still has an empty title (catches client-side JS redirects
/// such as Google Search's bootstrap page redirecting to `&sei=...` ~140ms after first `didFinish`).
const EMPTY_TITLE_SETTLE: Duration = Duration::from_millis(400);

#[derive(Deserialize, Serialize)]
#[serde(tag = "do", rename_all = "lowercase", deny_unknown_fields)]
pub enum Action {
    Read {
        what: Option<String>,
        within: Option<String>,
    },
    Click {
        on: Option<String>,
        x: Option<f64>,
        y: Option<f64>,
        button: Option<String>,
        clicks: Option<u8>,
        modifiers: Option<Vec<String>>,
    },
    Dblclick {
        on: Option<String>,
        x: Option<f64>,
        y: Option<f64>,
        modifiers: Option<Vec<String>>,
    },
    Rightclick {
        on: Option<String>,
        x: Option<f64>,
        y: Option<f64>,
        modifiers: Option<Vec<String>>,
    },
    Hover {
        on: Option<String>,
        x: Option<f64>,
        y: Option<f64>,
    },
    Upload {
        on: Option<String>,
        files: Option<Vec<String>>,
        directory: Option<bool>,
    },
    Drop {
        on: Option<String>,
        x: Option<f64>,
        y: Option<f64>,
        files: Vec<String>,
        directory: Option<bool>,
    },
    Paste {
        on: Option<String>,
        text: Option<String>,
        files: Option<Vec<String>>,
    },
    Check {
        on: String,
    },
    Uncheck {
        on: String,
    },
    Type {
        on: Option<String>,
        text: String,
    },
    Fill {
        on: String,
        text: String,
    },
    Select {
        on: String,
        option: Option<String>,
        options: Option<Vec<String>>,
    },
    Drag {
        on: Option<String>,
        to: Option<String>,
        x: Option<f64>,
        y: Option<f64>,
        #[serde(rename = "toX")]
        to_x: Option<f64>,
        #[serde(rename = "toY")]
        to_y: Option<f64>,
        dx: Option<f64>,
        dy: Option<f64>,
        position: Option<String>,
        #[serde(rename = "dragSteps")]
        drag_steps: Option<u8>,
        mode: Option<String>,
    },
    Scroll {
        by: Option<i64>,
        dx: Option<i64>,
        to: Option<String>,
        x: Option<f64>,
        y: Option<f64>,
    },
    Wait {
        on: Option<String>,
        text: Option<String>,
        url: Option<String>,
        ms: Option<u64>,
    },
    Press {
        key: String,
        repeat: Option<u8>,
        #[serde(rename = "delayMs")]
        delay_ms: Option<u64>,
        #[serde(rename = "holdMs")]
        hold_ms: Option<u64>,
    },
    Screenshot {
        annotate: Option<bool>,
        full: Option<bool>,
        on: Option<String>,
    },
    Pdf {
        path: Option<String>,
    },
    Console,
    Dialog {
        action: Option<String>,
        text: Option<String>,
    },
    Downloads {
        wait: Option<bool>,
        #[serde(rename = "timeoutMs")]
        timeout_ms: Option<u64>,
    },
    Zoom {
        action: Option<String>,
        level: Option<f64>,
    },
    Find {
        text: Option<String>,
        direction: Option<String>,
        #[serde(rename = "caseSensitive")]
        case_sensitive: Option<bool>,
        clear: Option<bool>,
    },
    Pages {
        action: Option<String>,
        id: Option<String>,
    },
    Signin {
        item: Option<String>,
        submit: Option<bool>,
    },
    Back,
    Forward,
    Reload,
}

impl Action {
    pub(crate) fn verb(&self) -> &'static str {
        match self {
            Self::Read { .. } => "read",
            Self::Click { .. } => "click",
            Self::Dblclick { .. } => "dblclick",
            Self::Rightclick { .. } => "rightclick",
            Self::Hover { .. } => "hover",
            Self::Upload { .. } => "upload",
            Self::Drop { .. } => "drop",
            Self::Paste { .. } => "paste",
            Self::Check { .. } => "check",
            Self::Uncheck { .. } => "uncheck",
            Self::Type { .. } => "type",
            Self::Fill { .. } => "fill",
            Self::Select { .. } => "select",
            Self::Drag { .. } => "drag",
            Self::Scroll { .. } => "scroll",
            Self::Wait { .. } => "wait",
            Self::Press { .. } => "press",
            Self::Screenshot { .. } => "screenshot",
            Self::Pdf { .. } => "pdf",
            Self::Console => "console",
            Self::Dialog { .. } => "dialog",
            Self::Downloads { .. } => "downloads",
            Self::Zoom { .. } => "zoom",
            Self::Find { .. } => "find",
            Self::Pages { .. } => "pages",
            Self::Signin { .. } => "signin",
            Self::Back => "back",
            Self::Forward => "forward",
            Self::Reload => "reload",
        }
    }
}

#[derive(Serialize)]
pub struct BatchStepResult {
    #[serde(rename = "do")]
    pub verb: &'static str,
    pub ok: bool,
    pub text: String,
}

pub(crate) fn destination(address: &str, own: Option<&Url>) -> Result<Url, String> {
    let url = page(address)?;
    if matches!(url.port(), Some(5187 | 4848)) || !super::may_visit(&url, own) {
        return Err("Canvas interaction cannot access the app or browser control service.".into());
    }
    Ok(url)
}

pub(crate) fn raw_script(payload: serde_json::Value, url: &str) -> Result<String, String> {
    let args = serde_json::to_string(&payload).map_err(text)?;
    if args.len() > 128 * 1024 {
        return Err("Canvas input is too long.".into());
    }
    Ok(format!(
        "({})({}, {})",
        include_str!("interact.js"),
        args,
        serde_json::to_string(url).map_err(text)?
    ))
}

#[cfg(target_os = "macos")]
fn raw_secret_script(
    mut payload: serde_json::Value,
    url: &str,
) -> Result<onepassword::ZeroizingString, String> {
    let mut args = serde_json::to_string(&payload).map_err(text)?;
    // Wipe credential string fields inside the JSON value before dropping it.
    if let Some(obj) = payload.as_object_mut() {
        for value in obj.values_mut() {
            if let serde_json::Value::String(s) = value {
                onepassword::zeroize_string(s);
            }
        }
    }
    if args.len() > 128 * 1024 {
        onepassword::zeroize_string(&mut args);
        return Err("Canvas input is too long.".into());
    }
    let url_json = match serde_json::to_string(url).map_err(text) {
        Ok(u) => u,
        Err(err) => {
            onepassword::zeroize_string(&mut args);
            return Err(err);
        }
    };
    let script = format!("({})({}, {})", include_str!("interact.js"), args, url_json);
    onepassword::zeroize_string(&mut args);
    Ok(onepassword::ZeroizingString::new(script))
}

pub(crate) fn page_transfer_script(payload: serde_json::Value, url: &str) -> Result<String, String> {
    let args = serde_json::to_string(&payload).map_err(text)?;
    if args.len() > MAX_TRANSFER_SCRIPT_BYTES {
        return Err("File transfer payload exceeds the in-page limit.".into());
    }
    Ok(format!(
        "({})({}, {})",
        include_str!("page_transfer.js"),
        args,
        serde_json::to_string(url).map_err(text)?
    ))
}

pub(crate) fn interaction_script(action: &Action, url: &str) -> Result<String, String> {
    let payload = serde_json::to_value(action).map_err(text)?;
    raw_script(payload, url)
}

pub(crate) fn next_transfer_token() -> String {
    let epoch = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = XFER_SEQ.fetch_add(1, AtomicOrdering::Relaxed);
    format!("hx-{epoch:x}-{seq:x}")
}

fn hobkin_browser_dir(subdir: &str) -> Result<PathBuf, String> {
    let home = std::env::var_os("HOBKIN_CLIENT_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".hobkin")))
        .ok_or_else(|| "Could not locate Hobkin data folder.".to_string())?;
    Ok(home.join("browser").join(subdir))
}

pub(crate) fn save_screenshot_png(bytes: &[u8]) -> Result<PathBuf, String> {
    let dir = hobkin_browser_dir("shots")?;
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create screenshots folder: {e}"))?;
    let epoch_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let seq = SHOT_SEQ.fetch_add(1, AtomicOrdering::Relaxed);
    let path = dir.join(format!("canvas-{epoch_ms}-{seq}.png"));
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts
        .open(&path)
        .map_err(|e| format!("Could not create screenshot file: {e}"))?;
    file.write_all(bytes)
        .map_err(|e| format!("Could not write screenshot file: {e}"))?;
    Ok(path)
}

fn save_pdf_bytes_in_dir(
    dir: &Path,
    bytes: &[u8],
    requested_path: Option<&str>,
) -> Result<PathBuf, String> {
    fs::create_dir_all(dir).map_err(|e| format!("Could not create PDFs folder: {e}"))?;
    let dir_meta = fs::symlink_metadata(dir)
        .map_err(|e| format!("Could not inspect PDFs folder: {e}"))?;
    if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
        return Err("PDFs folder cannot be a symlink.".into());
    }
    let canonical_dir =
        fs::canonicalize(dir).map_err(|e| format!("Could not resolve PDFs folder: {e}"))?;

    let path = match requested_path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            if raw.contains('\0') || raw.contains('\\') {
                return Err("Invalid PDF file path.".into());
            }
            let file_name = if raw.contains('/') || raw.starts_with('~') {
                let expanded = files::expand_user_path(raw)?;
                if expanded
                    .components()
                    .any(|c| matches!(c, Component::ParentDir))
                {
                    return Err("PDF path cannot traverse directories.".into());
                }
                let parent = expanded
                    .parent()
                    .ok_or_else(|| "PDF path must include a file name.".to_string())?;
                let parent_meta = fs::symlink_metadata(parent).map_err(|_| {
                    "PDFs can only be saved inside Hobkin's browser/pdfs folder.".to_string()
                })?;
                if parent_meta.file_type().is_symlink() || !parent_meta.is_dir() {
                    return Err(
                        "PDFs can only be saved inside Hobkin's browser/pdfs folder.".into(),
                    );
                }
                let canonical_parent = fs::canonicalize(parent).map_err(|_| {
                    "PDFs can only be saved inside Hobkin's browser/pdfs folder.".to_string()
                })?;
                if canonical_parent != canonical_dir {
                    return Err(
                        "PDFs can only be saved inside Hobkin's browser/pdfs folder.".into(),
                    );
                }
                expanded
                    .file_name()
                    .and_then(|n| n.to_str())
                    .ok_or_else(|| "Invalid PDF file name.".to_string())?
                    .to_owned()
            } else {
                raw.to_owned()
            };
            if file_name.is_empty()
                || file_name.starts_with('.')
                || file_name.contains("..")
                || file_name.contains('/')
            {
                return Err("Invalid PDF file name.".into());
            }
            let candidate = Path::new(&file_name);
            let final_name = match candidate.extension().and_then(|e| e.to_str()) {
                None => format!("{file_name}.pdf"),
                Some(ext) if ext.eq_ignore_ascii_case("pdf") => file_name,
                Some(_) => {
                    return Err("PDF output must use a .pdf extension.".into());
                }
            };
            canonical_dir.join(final_name)
        }
        None => {
            let epoch_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            let seq = SHOT_SEQ.fetch_add(1, AtomicOrdering::Relaxed);
            canonical_dir.join(format!("canvas-{epoch_ms}-{seq}.pdf"))
        }
    };

    if fs::symlink_metadata(&path).is_ok() {
        return Err(format!(
            "Refusing to overwrite existing file or symlink: {}",
            path.display()
        ));
    }

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts
        .open(&path)
        .map_err(|e| format!("Could not create PDF file {}: {e}", path.display()))?;
    file.write_all(bytes)
        .map_err(|e| format!("Could not write PDF file {}: {e}", path.display()))?;
    Ok(path)
}

pub(crate) fn save_pdf_bytes(bytes: &[u8], requested_path: Option<&str>) -> Result<PathBuf, String> {
    let dir = hobkin_browser_dir("pdfs")?;
    save_pdf_bytes_in_dir(&dir, bytes, requested_path)
}

#[derive(Deserialize)]
struct ConsoleEntry {
    #[serde(default, rename = "type")]
    kind: String,
    #[serde(default)]
    text: String,
}

pub(crate) fn format_console(raw: &str) -> String {
    let Ok(entries) = serde_json::from_str::<Vec<ConsoleEntry>>(raw) else {
        return "Console output was unreadable.".into();
    };
    if entries.is_empty() {
        return "No console messages or page errors.".into();
    }
    let shown: Vec<String> = entries
        .iter()
        .rev()
        .take(40)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .map(|entry| {
            let kind = if entry.kind.is_empty() { "log" } else { &entry.kind };
            let body: String = entry.text.chars().take(300).collect();
            format!("[{kind}] {body}")
        })
        .collect();
    let header = if entries.len() > 40 {
        format!("Console (last 40 of {} messages):", entries.len())
    } else {
        format!("Console ({} messages):", entries.len())
    };
    format!("{header}\n{}", shown.join("\n"))
}

fn active_canvas<R: Runtime>(app: &AppHandle<R>, scope: &str) -> Result<Webview<R>, String> {
    browser(app)
        .filter(|view| {
            app.state::<Browser>().controls(view.label(), scope)
                && app.state::<Browser>().visible.load(Ordering::Acquire)
                && view.window().is_visible().unwrap_or(false)
                && !view.window().is_minimized().unwrap_or(true)
        })
        .ok_or_else(|| "That canvas is no longer visible.".to_string())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ReadyDecision {
    Ready,
    Wait,
    /// Pending navigation did not transition within its start grace (e.g. same-URL or hash-only navigation);
    /// clear the pending marker and continue settling.
    ClearPendingAndProceed(u64),
}

/// Pure readiness state machine for `ready_canvas`: waits for active WebKit loads, newly initiated
/// navigations that have not yet flipped `isLoading`, and brief empty-title client-side redirect bootstraps.
pub(crate) fn evaluate_ready_state(
    wait_for_load: bool,
    shown: &Shown,
    pending: Option<&PendingNavigation>,
    finished_seq: u64,
    empty_title_since: &mut Option<(Instant, String)>,
    now: Instant,
) -> ReadyDecision {
    if !wait_for_load {
        return ReadyDecision::Ready;
    }
    if shown.loading || shown.url.is_empty() || shown.url == "about:blank" {
        *empty_title_since = None;
        return ReadyDecision::Wait;
    }
    if let Some(nav) = pending {
        if finished_seq < nav.seq {
            let still_on_previous = nav
                .previous_url
                .as_deref()
                .is_some_and(|prev| prev == shown.url);
            if still_on_previous && now.saturating_duration_since(nav.started_at) < PENDING_NAV_START_GRACE {
                *empty_title_since = None;
                return ReadyDecision::Wait;
            }
            return ReadyDecision::ClearPendingAndProceed(nav.seq);
        }
    }
    if shown.title.trim().is_empty() {
        let same_url_started = empty_title_since
            .as_ref()
            .filter(|(_, url)| url == &shown.url)
            .map(|(at, _)| *at);
        let first_seen = match same_url_started {
            Some(at) => at,
            None => {
                *empty_title_since = Some((now, shown.url.clone()));
                now
            }
        };
        if now.saturating_duration_since(first_seen) < EMPTY_TITLE_SETTLE {
            return ReadyDecision::Wait;
        }
    } else {
        *empty_title_since = None;
    }
    ReadyDecision::Ready
}

/// Whether an interaction error reflects a transient mid-navigation race where retrying a read-only `read` is safe.
pub(crate) fn is_transient_read_navigation_error(err: &str, had_within: bool) -> bool {
    let lower = err.to_ascii_lowercase();
    err.contains("The canvas page changed.")
        || (!had_within && err.contains("No such area on this page."))
        || lower.contains("frame load interrupted")
        || lower.contains("navigation")
        || err == "A JavaScript exception occurred"
}

fn is_navigation_key(key: &str) -> bool {
    let lower = key.trim().to_ascii_lowercase();
    matches!(lower.as_str(), "enter" | "return") || lower.ends_with("+enter") || lower.ends_with("+return")
}

/// Waits briefly for a newly opened or loading canvas view to become visible and settle.
async fn ready_canvas<R: Runtime>(
    app: &AppHandle<R>,
    scope: &str,
    wait_for_load: bool,
) -> Result<(Webview<R>, Shown, Url), String> {
    let app_owned = app.clone();
    let scope_owned = scope.to_owned();
    let own = app.config().build.dev_url.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let visible_deadline = Instant::now() + Duration::from_secs(5);
        let load_deadline = Instant::now() + Duration::from_secs(12);
        let mut empty_title_since: Option<(Instant, String)> = None;
        loop {
            let now = Instant::now();
            let view = match active_canvas(&app_owned, &scope_owned) {
                Ok(v) => v,
                Err(err) => {
                    if now >= visible_deadline {
                        return Err(err);
                    }
                    std::thread::sleep(Duration::from_millis(30));
                    continue;
                }
            };
            let shown = match read_active(&view) {
                Some(s) => s,
                None => {
                    if now >= visible_deadline {
                        return Err("The page is not ready.".into());
                    }
                    std::thread::sleep(Duration::from_millis(30));
                    continue;
                }
            };
            // Allow `about:blank` when focused on a freshly opened popup written via JS (`document.write`).
            let on_popup = !matches!(
                ui_delegate::active_target(view.label()),
                ui_delegate::TargetPage::Main
            );
            let effective_wait = wait_for_load && !(on_popup && shown.url == "about:blank");
            let (pending, finished_seq) = app_owned.state::<Browser>().navigation_snapshot();
            match evaluate_ready_state(
                effective_wait,
                &shown,
                pending.as_ref(),
                finished_seq,
                &mut empty_title_since,
                now,
            ) {
                ReadyDecision::Ready => {
                    let url = if on_popup && shown.url == "about:blank" {
                        Url::parse("about:blank").map_err(text)?
                    } else {
                        destination(&shown.url, own.as_ref())?
                    };
                    return Ok((view, shown, url));
                }
                ReadyDecision::ClearPendingAndProceed(seq) => {
                    app_owned.state::<Browser>().clear_pending_navigation(Some(seq));
                    if evaluate_ready_state(
                        effective_wait,
                        &shown,
                        None,
                        finished_seq,
                        &mut empty_title_since,
                        now,
                    ) == ReadyDecision::Ready
                    {
                        let url = if on_popup && shown.url == "about:blank" {
                            Url::parse("about:blank").map_err(text)?
                        } else {
                            destination(&shown.url, own.as_ref())?
                        };
                        return Ok((view, shown, url));
                    }
                }
                ReadyDecision::Wait => {}
            }
            if now >= load_deadline {
                return Err("The page is still loading.".into());
            }
            std::thread::sleep(Duration::from_millis(35));
        }
    })
    .await
    .map_err(text)?
}

#[cfg(target_os = "macos")]
#[derive(Deserialize)]
struct FillReport {
    #[serde(default)]
    filled: Vec<String>,
    #[serde(default)]
    submitted: bool,
    #[serde(default, rename = "needsOtp")]
    needs_otp: bool,
}

#[cfg(target_os = "macos")]
async fn run_onepassword_signin<R: Runtime>(
    view: Webview<R>,
    shown_url: String,
    url: Url,
    item_hint: Option<String>,
    submit: bool,
) -> Result<String, String> {
    let host = onepassword::eligible_url(&url)?;
    let url_for_list = url.clone();
    let candidates = tauri::async_runtime::spawn_blocking(move || onepassword::list_matching(&url_for_list))
        .await
        .map_err(text)??;

    if candidates.is_empty() {
        return Err(format!("No 1Password login matched {host}."));
    }
    let matched = onepassword::select_candidate(&candidates, item_hint.as_deref());
    if matched.is_empty() {
        return Err(format!(
            "No 1Password login for {host} matched {:?}.\n{}",
            item_hint.unwrap_or_default(),
            onepassword::format_multiple_matches(&host, &candidates.iter().collect::<Vec<_>>())
        ));
    }
    if matched.len() > 1 {
        return Err(onepassword::format_multiple_matches(&host, &matched));
    }

    let chosen = matched[0].clone();
    let chosen_id = chosen.id.clone();
    let creds = tauri::async_runtime::spawn_blocking(move || onepassword::fetch_credentials(&chosen_id))
        .await
        .map_err(text)??;

    // Credentials are serialized directly into a zeroizing script buffer, evaluated in WebKit's
    // private WKContentWorld, and volatile-zeroed immediately on drop.
    let script = raw_secret_script(
        serde_json::json!({
            "do": "__fill_credentials",
            "username": creds.username,
            "password": creds.password,
            "totp": creds.totp,
            "submit": submit,
        }),
        &shown_url,
    )?;
    drop(creds);

    let answer = super::native_input::interact_zeroized(&view, script)?;
    let report: FillReport =
        serde_json::from_str(&answer).map_err(|e| format!("Unexpected sign-in response: {e}"))?;
    if report.filled.is_empty() {
        return Err(format!(
            "Matched 1Password login {:?} for {host}, but found no visible username, password, or OTP fields on this page.",
            chosen.title
        ));
    }
    let fields = report.filled.join(", ");
    let mut summary = format!(
        "Filled 1Password login {:?} on {host} ({fields}){}.",
        chosen.title,
        if report.submitted { " and submitted the form" } else { "" }
    );
    if report.needs_otp {
        summary.push_str(" The page has a one-time code field, but this 1Password item has no OTP configured.");
    }
    Ok(summary)
}

#[cfg(target_os = "macos")]
fn parse_mouse_button(raw: Option<&str>) -> Result<super::native_input::MouseButton, String> {
    use super::native_input::MouseButton;
    match raw.map(str::to_ascii_lowercase).as_deref() {
        None | Some("left") => Ok(MouseButton::Left),
        Some("right") => Ok(MouseButton::Right),
        Some("middle") => Ok(MouseButton::Middle),
        Some(other) => Err(format!("Unknown mouse button: {other}. Use left, right, or middle.")),
    }
}

#[cfg(target_os = "macos")]
#[derive(Deserialize)]
struct TypePreparePlan {
    instant: bool,
    point: Option<[f64; 2]>,
    #[serde(default)]
    nx: f64,
    #[serde(default)]
    ny: f64,
    #[serde(default, rename = "moveMs")]
    move_ms: u64,
}

#[cfg(target_os = "macos")]
#[derive(Deserialize)]
struct UploadResolvePlan {
    kind: String,
    #[serde(default)]
    directory: bool,
    point: Option<[f64; 2]>,
}

#[cfg(target_os = "macos")]
#[derive(Deserialize)]
struct DropPreparePlan {
    x: f64,
    y: f64,
    nx: f64,
    ny: f64,
    #[serde(default, rename = "hasToken")]
    has_token: bool,
}

#[cfg(target_os = "macos")]
#[derive(Deserialize)]
struct PastePreparePlan {
    nx: f64,
    ny: f64,
    #[serde(default, rename = "hasToken")]
    has_token: bool,
}

#[cfg(target_os = "macos")]
#[derive(Deserialize)]
struct DragPlan {
    mode: String,
    start: [f64; 2],
    end: [f64; 2],
    #[serde(rename = "startPx")]
    start_px: [f64; 2],
    #[serde(rename = "endPx")]
    end_px: [f64; 2],
    steps: usize,
}

#[cfg(target_os = "macos")]
#[derive(Deserialize)]
struct CheckPlan {
    already: bool,
    message: String,
    point: Option<[f64; 2]>,
}

#[cfg(target_os = "macos")]
#[derive(Deserialize)]
struct ElementRectPayload {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[cfg(target_os = "macos")]
#[derive(Deserialize)]
struct ScreenshotMetrics {
    vw: f64,
    vh: f64,
    #[serde(rename = "scrollHeight")]
    scroll_height: f64,
    #[serde(rename = "scrollX")]
    scroll_x: f64,
    #[serde(rename = "scrollY")]
    scroll_y: f64,
}

#[cfg(target_os = "macos")]
#[derive(Deserialize)]
struct TransferReport {
    #[serde(default)]
    attached: usize,
    #[serde(default)]
    dropped: usize,
    #[serde(default)]
    consumed: usize,
    #[serde(default, rename = "pastedText")]
    pasted_text: bool,
    #[serde(default, rename = "pastedFiles")]
    pasted_files: usize,
    #[serde(default)]
    names: Vec<String>,
}

pub(crate) async fn sleep_ms(ms: u64) -> Result<(), String> {
    if ms == 0 {
        return Ok(());
    }
    tauri::async_runtime::spawn_blocking(move || std::thread::sleep(Duration::from_millis(ms)))
        .await
        .map_err(text)
}

#[cfg(target_os = "macos")]
async fn glide_cursor_to_point<R: Runtime>(
    view: &Webview<R>,
    shown_url: &str,
    point_json: &str,
    fast: bool,
) -> Option<(f64, f64)> {
    let coords: [f64; 2] = serde_json::from_str(point_json).ok()?;
    let move_script = raw_script(
        serde_json::json!({ "do": "__visual", "mode": "move", "nx": coords[0], "ny": coords[1], "fast": fast }),
        shown_url,
    )
    .ok()?;
    let dur_str = super::native_input::interact(view, move_script).ok()?;
    let dur_ms = dur_str.trim().parse::<u64>().unwrap_or(140).min(300);
    let _ = sleep_ms(dur_ms).await;
    Some((coords[0], coords[1]))
}

#[cfg(target_os = "macos")]
fn show_click_ripple<R: Runtime>(view: &Webview<R>, shown_url: &str, nx: f64, ny: f64, right: bool) {
    if let Ok(script) = raw_script(
        serde_json::json!({ "do": "__visual", "mode": "click", "nx": nx, "ny": ny, "right": right }),
        shown_url,
    ) {
        let _ = super::native_input::interact(view, script);
    }
}

#[cfg(target_os = "macos")]
fn ensure_page_glow<R: Runtime>(view: &Webview<R>, shown_url: &str) {
    if let Ok(script) = raw_script(serde_json::json!({ "do": "__visual", "mode": "glow" }), shown_url) {
        let _ = super::native_input::interact(view, script);
    }
}

#[cfg(target_os = "macos")]
fn eval_client<R: Runtime>(view: &Webview<R>, script: String, background: bool) -> Result<String, String> {
    if background {
        super::native_input::interact_background(view, script)
    } else {
        super::native_input::interact(view, script)
    }
}

#[cfg(target_os = "macos")]
fn eval_page<R: Runtime>(view: &Webview<R>, script: String, background: bool) -> Result<String, String> {
    if background {
        super::native_input::eval_page_helper_background(view, script)
    } else {
        super::native_input::eval_page_helper(view, script)
    }
}

/// Shared upload-with-files execution for both foreground and background Canvas webviews.
#[cfg(target_os = "macos")]
pub(crate) async fn run_upload_with_files<R: Runtime>(
    view: &Webview<R>,
    shown_url: &str,
    on: Option<&str>,
    file_paths: &[String],
    directory: bool,
    background: bool,
) -> Result<String, String> {
    let token = next_transfer_token();
    let resolve_script = raw_script(
        serde_json::json!({ "do": "__upload_resolve", "on": on, "token": token }),
        shown_url,
    )?;
    let resolved_raw = eval_client(view, resolve_script, background)?;
    let plan: UploadResolvePlan =
        serde_json::from_str(&resolved_raw).map_err(|e| format!("Unexpected upload setup response: {e}"))?;
    let expand_dirs = directory || plan.directory;

    if plan.kind == "input" {
        let paths_owned = file_paths.to_vec();
        let prepared = tauri::async_runtime::spawn_blocking(move || {
            files::prepare_for_transfer(&paths_owned, expand_dirs)
        })
        .await
        .map_err(text)??;
        let attach_script = page_transfer_script(
            serde_json::json!({ "op": "attach_input", "token": token, "files": prepared }),
            shown_url,
        )?;
        let raw = eval_page(view, attach_script, background)?;
        let report: TransferReport =
            serde_json::from_str(&raw).map_err(|e| format!("Unexpected file attach result: {e}"))?;
        let names = report.names.join(", ");
        return Ok(format!(
            "Attached {} file(s): {names}.",
            report.attached
        ));
    }

    // Button / custom trigger: arm both native WKUIDelegate (handles arbitrarily large files and
    // cross-origin iframes) and page-world JS picker hook (handles detached inputs and showOpenFilePicker).
    let paths_for_native = file_paths.to_vec();
    let native_paths = tauri::async_runtime::spawn_blocking(move || {
        files::resolve_native_paths(&paths_for_native, expand_dirs)
    })
    .await
    .map_err(text)??;
    let paths_for_js = file_paths.to_vec();
    let js_prepared = tauri::async_runtime::spawn_blocking(move || {
        files::prepare_for_transfer(&paths_for_js, expand_dirs)
    })
    .await
    .map_err(text)?
    .ok();

    ui_delegate::arm_files(view.label(), native_paths.clone(), expand_dirs)?;
    let armed_js = if let Some(ref prepared) = js_prepared {
        let arm_script = page_transfer_script(
            serde_json::json!({ "op": "arm_picker", "files": prepared }),
            shown_url,
        )?;
        eval_page(view, arm_script, background).is_ok()
    } else {
        false
    };

    let click_res: Result<(), String> = if background {
        let click_script = raw_script(
            serde_json::json!({
                "do": "__bg_pointer",
                "kind": "click",
                "on": on,
                "button": "left",
                "clicks": 1,
                "modifiers": [],
            }),
            shown_url,
        )?;
        eval_client(view, click_script, true).map(|_| ())
    } else if let Some(point) = plan.point {
        use super::native_input::{Pointer, PointerOptions};
        let point_json = serde_json::to_string(&point).map_err(text)?;
        if let Some((nx, ny)) = glide_cursor_to_point(view, shown_url, &point_json, false).await {
            show_click_ripple(view, shown_url, nx, ny, false);
        }
        super::native_input::pointer(
            view,
            &point_json,
            shown_url.to_owned(),
            Pointer::Click(PointerOptions::default()),
        )
        .map(|_| ())
    } else {
        Err("Upload button coordinates were unavailable.".into())
    };

    if click_res.is_ok() {
        sleep_ms(180).await?;
    }

    let native_consumed = ui_delegate::disarm_files(view.label());
    let js_report = if armed_js {
        page_transfer_script(serde_json::json!({ "op": "disarm_picker" }), shown_url)
            .ok()
            .and_then(|s| eval_page(view, s, background).ok())
            .and_then(|raw| serde_json::from_str::<TransferReport>(&raw).ok())
    } else {
        None
    };

    click_res?;
    if let Some(report) = js_report.filter(|r| r.consumed > 0) {
        return Ok(format!(
            "Attached {} file(s): {}.",
            report.consumed,
            report.names.join(", ")
        ));
    }
    if native_consumed > 0 {
        let names: Vec<String> = native_paths
            .iter()
            .filter_map(|p| p.file_name().and_then(|n| n.to_str()).map(ToOwned::to_owned))
            .collect();
        return Ok(format!(
            "Selected {} file(s) via native file picker: {}.",
            native_consumed,
            names.join(", ")
        ));
    }
    Err("Clicked the control, but no file input or file picker was triggered. Target the `<input type=file>` directly or use `drop` on the dropzone.".into())
}

/// Options for dropping local files onto a page dropzone.
#[cfg(target_os = "macos")]
pub(crate) struct DropFilesArgs<'a> {
    pub on: Option<&'a str>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub files: &'a [String],
    pub directory: bool,
}

/// Shared file drag-and-drop onto a dropzone for foreground & background Canvas webviews.
#[cfg(target_os = "macos")]
pub(crate) async fn run_drop_files<R: Runtime>(
    view: &Webview<R>,
    shown_url: &str,
    args: DropFilesArgs<'_>,
    background: bool,
) -> Result<String, String> {
    let paths_owned = args.files.to_vec();
    let directory = args.directory;
    let prepared = tauri::async_runtime::spawn_blocking(move || {
        files::prepare_for_transfer(&paths_owned, directory)
    })
    .await
    .map_err(text)??;

    let token = next_transfer_token();
    let prep_script = raw_script(
        serde_json::json!({
            "do": "__drop_prepare",
            "on": args.on,
            "x": args.x,
            "y": args.y,
            "token": token,
        }),
        shown_url,
    )?;
    let prep_raw = eval_client(view, prep_script, background)?;
    let plan: DropPreparePlan =
        serde_json::from_str(&prep_raw).map_err(|e| format!("Unexpected drop setup response: {e}"))?;

    if !background {
        let pt_json = serde_json::to_string(&[plan.nx, plan.ny]).unwrap_or_default();
        if let Some((nx, ny)) = glide_cursor_to_point(view, shown_url, &pt_json, false).await {
            show_click_ripple(view, shown_url, nx, ny, false);
        }
    }

    let drop_script = page_transfer_script(
        serde_json::json!({
            "op": "drop_files",
            "token": if plan.has_token { Some(token) } else { None },
            "x": plan.x,
            "y": plan.y,
            "files": prepared,
        }),
        shown_url,
    )?;
    let raw = eval_page(view, drop_script, background)?;
    let report: TransferReport =
        serde_json::from_str(&raw).map_err(|e| format!("Unexpected file drop result: {e}"))?;
    Ok(format!(
        "Dropped {} file(s): {}.",
        report.dropped,
        report.names.join(", ")
    ))
}

/// Shared clipboard paste (text and/or local files/images) for foreground & background Canvas webviews.
#[cfg(target_os = "macos")]
pub(crate) async fn run_paste<R: Runtime>(
    view: &Webview<R>,
    shown_url: &str,
    on: Option<&str>,
    text_value: Option<&str>,
    file_paths: Option<&[String]>,
    background: bool,
) -> Result<String, String> {
    let prepared = match file_paths {
        Some(paths) if !paths.is_empty() => {
            let owned = paths.to_vec();
            tauri::async_runtime::spawn_blocking(move || files::prepare_for_transfer(&owned, false))
                .await
                .map_err(text)??
        }
        _ => Vec::new(),
    };
    if text_value.is_none_or(str::is_empty) && prepared.is_empty() {
        return Err("paste needs `text` or `files`.".into());
    }

    let token = next_transfer_token();
    let prep_script = raw_script(
        serde_json::json!({ "do": "__paste_prepare", "on": on, "token": token }),
        shown_url,
    )?;
    let prep_raw = eval_client(view, prep_script, background)?;
    let plan: PastePreparePlan =
        serde_json::from_str(&prep_raw).map_err(|e| format!("Unexpected paste setup response: {e}"))?;

    if !background {
        let pt_json = serde_json::to_string(&[plan.nx, plan.ny]).unwrap_or_default();
        if let Some((nx, ny)) = glide_cursor_to_point(view, shown_url, &pt_json, false).await {
            show_click_ripple(view, shown_url, nx, ny, false);
        }
    }

    let paste_script = page_transfer_script(
        serde_json::json!({
            "op": "paste",
            "token": if plan.has_token { Some(token) } else { None },
            "text": text_value,
            "files": prepared,
        }),
        shown_url,
    )?;
    let raw = eval_page(view, paste_script, background)?;
    let report: TransferReport =
        serde_json::from_str(&raw).map_err(|e| format!("Unexpected paste result: {e}"))?;
    match (report.pasted_text, report.pasted_files) {
        (true, n) if n > 0 => Ok(format!(
            "Pasted text and {} file(s): {}.",
            n,
            report.names.join(", ")
        )),
        (false, n) if n > 0 => Ok(format!("Pasted {} file(s): {}.", n, report.names.join(", "))),
        _ => Ok("Pasted text into the canvas.".into()),
    }
}

/// Shared upgraded drag-and-drop (paced native pointer drag + page-world HTML5 DnD).
#[cfg(target_os = "macos")]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn run_drag<R: Runtime>(
    view: &Webview<R>,
    shown_url: &str,
    on: Option<&str>,
    to: Option<&str>,
    x: Option<f64>,
    y: Option<f64>,
    to_x: Option<f64>,
    to_y: Option<f64>,
    dx: Option<f64>,
    dy: Option<f64>,
    position: Option<&str>,
    steps: Option<u8>,
    mode: Option<&str>,
    background: bool,
) -> Result<String, String> {
    let from_token = next_transfer_token();
    let to_token = next_transfer_token();
    let plan_script = raw_script(
        serde_json::json!({
            "do": "__drag_plan",
            "on": on,
            "to": to,
            "x": x,
            "y": y,
            "toX": to_x,
            "toY": to_y,
            "dx": dx,
            "dy": dy,
            "position": position,
            "steps": steps,
            "mode": mode,
            "fromToken": from_token,
            "toToken": to_token,
        }),
        shown_url,
    )?;
    let plan_raw = eval_client(view, plan_script, background)?;
    let plan: DragPlan =
        serde_json::from_str(&plan_raw).map_err(|e| format!("Unexpected drag plan: {e}"))?;

    if !background {
        let start_json = serde_json::to_string(&plan.start).unwrap_or_default();
        let _ = glide_cursor_to_point(view, shown_url, &start_json, false).await;
        show_click_ripple(view, shown_url, plan.start[0], plan.start[1], false);
    }

    if plan.mode == "html5" {
        if !background {
            let end_json = serde_json::to_string(&plan.end).unwrap_or_default();
            let _ = glide_cursor_to_point(view, shown_url, &end_json, false).await;
        }
        let html5_script = page_transfer_script(
            serde_json::json!({
                "op": "html5_drag",
                "fromToken": from_token,
                "toToken": if to.is_some() { Some(to_token) } else { None },
                "startX": plan.start_px[0],
                "startY": plan.start_px[1],
                "endX": plan.end_px[0],
                "endY": plan.end_px[1],
                "steps": plan.steps,
            }),
            shown_url,
        )?;
        return eval_page(view, html5_script, background);
    }

    if background {
        let bg_script = raw_script(
            serde_json::json!({
                "do": "__bg_drag",
                "x": plan.start_px[0],
                "y": plan.start_px[1],
                "toX": plan.end_px[0],
                "toY": plan.end_px[1],
            }),
            shown_url,
        )?;
        return eval_client(view, bg_script, true);
    }

    let view_owned = view.clone();
    let expected = shown_url.to_owned();
    let drag_steps = plan.steps;
    let res = tauri::async_runtime::spawn_blocking(move || {
        super::native_input::drag_native(&view_owned, plan.start, plan.end, expected, drag_steps)
    })
    .await
    .map_err(text)??;
    let end_json = serde_json::to_string(&plan.end).unwrap_or_default();
    let _ = glide_cursor_to_point(view, shown_url, &end_json, true).await;
    Ok(res)
}

/// Shared screenshot execution supporting viewport, annotated, element (`on`), and full-page (`full`) capture.
#[cfg(target_os = "macos")]
pub(crate) async fn run_screenshot<R: Runtime>(
    view: &Webview<R>,
    shown_url: &str,
    annotate: bool,
    full: bool,
    on: Option<&str>,
    background: bool,
) -> Result<String, String> {
    if !background {
        if let Ok(hide_visual) = raw_script(serde_json::json!({ "do": "__visual", "mode": "hide" }), shown_url) {
            let _ = super::native_input::interact(view, hide_visual);
        }
    }

    let outcome = async {
        if let Some(target) = on {
            let rect_script = raw_script(serde_json::json!({ "do": "__element_rect", "on": target }), shown_url)?;
            let rect_raw = eval_client(view, rect_script, background)?;
            let r: ElementRectPayload =
                serde_json::from_str(&rect_raw).map_err(|e| format!("Unexpected element rect: {e}"))?;
            let snap_rect = super::native_input::SnapshotRect {
                x: r.x,
                y: r.y,
                width: r.width,
                height: r.height,
            };
            let bytes = if background {
                super::native_input::snapshot_png_rect_background(view, shown_url.to_owned(), snap_rect)?
            } else {
                super::native_input::snapshot_png_rect(view, shown_url.to_owned(), snap_rect)?
            };
            let path = save_screenshot_png(&bytes)?;
            return Ok(format!("Saved element screenshot: {}", path.display()));
        }

        if full {
            let metrics_script = raw_script(serde_json::json!({ "do": "__screenshot_metrics" }), shown_url)?;
            let metrics_raw = eval_client(view, metrics_script, background)?;
            let m: ScreenshotMetrics =
                serde_json::from_str(&metrics_raw).map_err(|e| format!("Unexpected page metrics: {e}"))?;
            let target_h = m.scroll_height.min(super::native_input::MAX_FULL_PAGE_HEIGHT);
            if target_h <= m.vh + 2.0 {
                let bytes = if background {
                    super::native_input::snapshot_png_background(view, shown_url.to_owned())?
                } else {
                    super::native_input::snapshot_png(view, shown_url.to_owned())?
                };
                let path = save_screenshot_png(&bytes)?;
                return Ok(format!("Saved full-page screenshot: {}", path.display()));
            }
            let mut offsets = Vec::new();
            let mut y = 0.0;
            while y + m.vh < target_h {
                offsets.push(y);
                y += m.vh;
            }
            offsets.push((target_h - m.vh).max(0.0));

            let mut tiles = Vec::with_capacity(offsets.len());
            for scroll_y in offsets {
                let scroll_script = raw_script(
                    serde_json::json!({ "do": "__screenshot_scroll", "x": m.scroll_x, "y": scroll_y }),
                    shown_url,
                )?;
                let _ = eval_client(view, scroll_script, background);
                sleep_ms(45).await?;
                let bytes = if background {
                    super::native_input::snapshot_png_background(view, shown_url.to_owned())?
                } else {
                    super::native_input::snapshot_png(view, shown_url.to_owned())?
                };
                tiles.push((scroll_y, bytes));
            }
            // Restore original scroll position.
            if let Ok(restore) = raw_script(
                serde_json::json!({ "do": "__screenshot_scroll", "x": m.scroll_x, "y": m.scroll_y }),
                shown_url,
            ) {
                let _ = eval_client(view, restore, background);
            }
            let stitched = super::native_input::stitch_vertical_pngs(view, m.vw, m.vh, target_h, tiles)?;
            let path = save_screenshot_png(&stitched)?;
            return Ok(format!("Saved full-page screenshot: {}", path.display()));
        }

        let legend = if annotate {
            let show_script = raw_script(serde_json::json!({ "do": "__annotate", "show": true }), shown_url)?;
            Some(eval_client(view, show_script, background)?)
        } else {
            None
        };
        let captured = if background {
            super::native_input::snapshot_png_background(view, shown_url.to_owned())
        } else {
            super::native_input::snapshot_png(view, shown_url.to_owned())
        };
        if annotate {
            if let Ok(hide_script) = raw_script(serde_json::json!({ "do": "__annotate", "show": false }), shown_url) {
                let _ = eval_client(view, hide_script, background);
            }
        }
        let bytes = captured?;
        let path = save_screenshot_png(&bytes)?;
        let display = path.display();
        match legend {
            Some(text) if !text.is_empty() => Ok(format!("Saved annotated screenshot: {display}\n{text}")),
            _ => Ok(format!("Saved screenshot: {display}")),
        }
    }
    .await;

    if !background {
        if let Ok(show_visual) = raw_script(serde_json::json!({ "do": "__visual", "mode": "show" }), shown_url) {
            let _ = super::native_input::interact(view, show_visual);
        }
    }
    outcome
}

/// Shared PDF export for foreground & background Canvas webviews.
#[cfg(target_os = "macos")]
pub(crate) async fn run_pdf<R: Runtime>(
    view: &Webview<R>,
    shown_url: &str,
    requested_path: Option<&str>,
    background: bool,
) -> Result<String, String> {
    if !background {
        if let Ok(hide_visual) = raw_script(serde_json::json!({ "do": "__visual", "mode": "hide" }), shown_url) {
            let _ = super::native_input::interact(view, hide_visual);
        }
    }
    let pdf_res = if background {
        super::native_input::create_pdf_background(view, shown_url.to_owned())
    } else {
        super::native_input::create_pdf(view, shown_url.to_owned())
    };
    if !background {
        if let Ok(show_visual) = raw_script(serde_json::json!({ "do": "__visual", "mode": "show" }), shown_url) {
            let _ = super::native_input::interact(view, show_visual);
        }
    }
    let bytes = pdf_res?;
    let path = save_pdf_bytes(&bytes, requested_path)?;
    Ok(format!("Saved PDF: {} ({} bytes)", path.display(), bytes.len()))
}

/// Shared JS dialog status/accept/dismiss/pre-arm handler.
#[cfg(target_os = "macos")]
pub(crate) fn run_dialog<R: Runtime>(
    view: &Webview<R>,
    action: Option<&str>,
    text_value: Option<String>,
) -> Result<String, String> {
    match action.map(str::to_ascii_lowercase).as_deref() {
        None | Some("status") => Ok(ui_delegate::dialog_status(view.label())),
        Some("accept" | "ok") => ui_delegate::respond_dialog(view, DialogReply::Accept(text_value)),
        Some("dismiss" | "cancel") => ui_delegate::respond_dialog(view, DialogReply::Dismiss),
        Some(other) => Err(format!(
            "Unknown dialog action {other:?}. Use status, accept, or dismiss."
        )),
    }
}

/// Shared downloads listing & optional wait-for-completion.
pub(crate) async fn run_downloads(
    label: &str,
    wait: bool,
    timeout_ms: Option<u64>,
) -> Result<String, String> {
    if wait {
        let label_owned = label.to_owned();
        let timeout = Duration::from_millis(timeout_ms.unwrap_or(15_000).clamp(100, 60_000));
        let records =
            tauri::async_runtime::spawn_blocking(move || download::wait_for_downloads(&label_owned, timeout))
                .await
                .map_err(text)?;
        Ok(download::format_downloads(&records))
    } else {
        Ok(download::format_downloads(&download::list(label)))
    }
}

/// Shared find-in-page execution for foreground & background Canvas webviews.
#[cfg(target_os = "macos")]
pub(crate) fn run_find<R: Runtime>(
    view: &Webview<R>,
    shown_url: &str,
    query: Option<&str>,
    direction: Option<&str>,
    case_sensitive: bool,
    clear: bool,
    background: bool,
) -> Result<String, String> {
    if clear {
        let script = raw_script(serde_json::json!({ "do": "__find_count", "clear": true }), shown_url)?;
        let _ = eval_client(view, script, background);
        return Ok("Cleared find highlight.".into());
    }
    let needle = query.map(str::trim).filter(|s| !s.is_empty()).ok_or_else(|| {
        "find needs `text` (or `clear: true`).".to_string()
    })?;
    let backwards = matches!(direction.map(str::to_ascii_lowercase).as_deref(), Some("prev" | "previous" | "back" | "up"));
    let found = if background {
        super::native_input::find_native_background(view, needle.to_owned(), backwards, case_sensitive)?
    } else {
        super::native_input::find_native(view, needle.to_owned(), backwards, case_sensitive)?
    };
    let count_script = raw_script(
        serde_json::json!({ "do": "__find_count", "text": needle, "caseSensitive": case_sensitive }),
        shown_url,
    )?;
    let parsed: serde_json::Value = eval_client(view, count_script, background)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    let count = parsed.get("count").and_then(|v| v.as_u64()).unwrap_or(if found { 1 } else { 0 });
    let snippet = parsed.get("snippet").and_then(|v| v.as_str()).unwrap_or("");
    if count == 0 && !found {
        return Ok(format!("No matches found for {needle:?}."));
    }
    if snippet.is_empty() {
        Ok(format!("Found {count} match(es) for {needle:?}."))
    } else {
        Ok(format!("Found {count} match(es) for {needle:?} (e.g. {snippet:?})."))
    }
}

/// Shared open-pages (main + popups) management.
#[cfg(target_os = "macos")]
pub(crate) fn run_pages<R: Runtime>(
    view: &Webview<R>,
    action: Option<&str>,
    id: Option<&str>,
) -> Result<String, String> {
    match action.map(str::to_ascii_lowercase).as_deref() {
        None | Some("list") => {
            let pages = ui_delegate::list_pages(view)?;
            Ok(ui_delegate::format_pages(&pages))
        }
        Some("focus" | "switch") => {
            let target = id.ok_or_else(|| "pages focus requires `id` (e.g. \"main\" or \"p1\").".to_string())?;
            ui_delegate::focus_page(view.label(), target)
        }
        Some("close") => {
            let target = id.ok_or_else(|| "pages close requires popup `id` (e.g. \"p1\").".to_string())?;
            ui_delegate::close_popup(view, target)
        }
        Some(other) => Err(format!(
            "Unknown pages action {other:?}. Use list, focus, or close."
        )),
    }
}

#[cfg(target_os = "macos")]
async fn type_realistically<R: Runtime>(
    view: &Webview<R>,
    shown_url: &str,
    on: Option<&str>,
    text_value: &str,
    replace: bool,
    fallback_action: &Action,
) -> Result<String, String> {
    let prep_script = raw_script(
        serde_json::json!({
            "do": "__type_prepare",
            "on": on,
            "replace": replace,
        }),
        shown_url,
    )?;
    let prep_raw = super::native_input::interact(view, prep_script)?;
    let plan: TypePreparePlan =
        serde_json::from_str(&prep_raw).map_err(|e| format!("Unexpected typing setup response: {e}"))?;
    if plan.instant {
        return super::native_input::interact(view, interaction_script(fallback_action, shown_url)?);
    }
    if replace {
        if plan.move_ms > 0 {
            let _ = sleep_ms(plan.move_ms.min(280)).await;
        }
        show_click_ripple(view, shown_url, plan.nx, plan.ny, false);
    } else if let Some(point) = plan.point {
        use super::native_input::{Pointer, PointerOptions};
        let point_json = serde_json::to_string(&point).map_err(text)?;
        if let Some((nx, ny)) = glide_cursor_to_point(view, shown_url, &point_json, false).await {
            show_click_ripple(view, shown_url, nx, ny, false);
        }
        super::native_input::pointer(view, &point_json, shown_url.to_owned(), Pointer::Click(PointerOptions::default()))?;
    }
    if !replace {
        let clicked_target = plan.point.is_some();
        let focus_deadline = Instant::now() + Duration::from_millis(if clicked_target { 250 } else { 0 });
        loop {
            let start_script = raw_script(serde_json::json!({ "do": "__type_start" }), shown_url)?;
            match super::native_input::interact(view, start_script) {
                Ok(_) => break,
                Err(err)
                    if clicked_target
                        && err.contains("lost focus")
                        && Instant::now() < focus_deadline =>
                {
                    sleep_ms(25).await?;
                }
                Err(err) => return Err(err),
            }
        }
    }

    let chars: Vec<char> = text_value.chars().collect();
    let (chunk_size, step_ms) = if chars.len() <= 60 {
        (1usize, 24u64)
    } else if chars.len() <= 200 {
        (3usize, 18u64)
    } else {
        (10usize, 14u64)
    };
    for (idx, group) in chars.chunks(chunk_size).enumerate() {
        if idx > 0 {
            sleep_ms(step_ms).await?;
        }
        let chunk: String = group.iter().collect();
        let chunk_script = raw_script(
            serde_json::json!({ "do": "__type_chunk", "text": chunk }),
            shown_url,
        )?;
        super::native_input::interact(view, chunk_script)?;
    }

    if !replace {
        let finish_script = raw_script(serde_json::json!({ "do": "__type_finish" }), shown_url)?;
        super::native_input::interact(view, finish_script)?;
    }

    Ok(if replace {
        "Replaced the field contents.".into()
    } else if on.is_some() {
        "Typed into the field.".into()
    } else {
        "Typed into the focused field.".into()
    })
}

/// Runs one validated action against the visible canvas. When `batch_mode` is true, wait conditions poll
/// directly inside Rust and fast key/coordinate steps skip redundant JS/IPC round trips.
async fn execute_one<R: Runtime>(
    app: &AppHandle<R>,
    scope: &str,
    action: &Action,
    batch_mode: bool,
    fast_url: &mut Option<String>,
) -> Result<String, String> {
    if let Action::Wait { ms: Some(ms), .. } = action {
        let clamped = (*ms).min(MAX_WAIT_MS);
        sleep_ms(clamped).await?;
        return Ok("Wait ended.".into());
    }

    // Actions that must succeed immediately even while a blocking JS dialog (`alert`/`confirm`/`prompt`) is open.
    match action {
        #[cfg(target_os = "macos")]
        Action::Dialog { action: sub, text } => {
            let view = active_canvas(app, scope)?;
            *fast_url = None;
            return run_dialog(&view, sub.as_deref(), text.clone());
        }
        Action::Downloads { wait, timeout_ms } => {
            let view = active_canvas(app, scope)?;
            return run_downloads(view.label(), wait.unwrap_or(false), *timeout_ms).await;
        }
        #[cfg(target_os = "macos")]
        Action::Pages { action: sub, id } => {
            let view = active_canvas(app, scope)?;
            *fast_url = None;
            return run_pages(&view, sub.as_deref(), id.as_deref());
        }
        #[cfg(target_os = "macos")]
        Action::Zoom { action: sub, level } => {
            let view = active_canvas(app, scope)?;
            let next = super::native_input::page_zoom(&view, sub.clone(), *level)?;
            return Ok(format!("Canvas zoom: {}% ({:.2}x).", (next * 100.0).round() as u32, next));
        }
        _ => {}
    }

    // Fast-fail cleanly when a JS dialog is blocking page JS so we never wait 8 seconds for an eval timeout.
    if let Ok(view) = active_canvas(app, scope) {
        if let Some(dialog) = ui_delegate::pending_dialog(view.label()) {
            let notice = ui_delegate::pending_dialog_notice(&dialog);
            return if matches!(action, Action::Read { .. }) {
                Ok(notice)
            } else {
                Err(notice)
            };
        }
    }

    // Fast path for repeated/held key presses inside a batch when we already verified the active page.
    #[cfg(target_os = "macos")]
    if batch_mode {
        if let Action::Press {
            key,
            repeat,
            delay_ms,
            hold_ms,
        } = action
        {
            if let Some(expected_url) = fast_url.clone() {
                if let Ok(view) = active_canvas(app, scope) {
                    let key_owned = key.clone();
                    let rep = repeat.unwrap_or(1);
                    let delay = delay_ms.unwrap_or(25);
                    let hold = *hold_ms;
                    let nav_key = is_navigation_key(key);
                    let res = tauri::async_runtime::spawn_blocking(move || {
                        super::native_input::press(&view, &key_owned, expected_url, rep, delay, hold)
                    })
                    .await
                    .map_err(text)?;
                    if nav_key {
                        *fast_url = None;
                    }
                    return res;
                }
            }
        }
    }

    // Condition wait inside a batch polls directly inside Rust instead of round-tripping per 150ms tick.
    #[cfg(target_os = "macos")]
    if batch_mode {
        if let Action::Wait { ms: None, .. } = action {
            let deadline = Instant::now() + Duration::from_secs(25);
            loop {
                let (view, shown, _) = ready_canvas(app, scope, false).await?;
                if let Some(dialog) = ui_delegate::pending_dialog(view.label()) {
                    return Err(ui_delegate::pending_dialog_notice(&dialog));
                }
                if let Ok(ans) = super::native_input::interact(&view, interaction_script(action, &shown.url)?) {
                    if ans == "found" {
                        *fast_url = Some(shown.url);
                        return Ok("The wait condition is true in the visible canvas.".into());
                    }
                }
                if Instant::now() >= deadline {
                    return Err("The canvas wait condition did not become true.".into());
                }
                sleep_ms(80).await?;
            }
        }
    }

    let wait_for_load = !matches!(action, Action::Back | Action::Forward | Action::Reload | Action::Wait { .. });
    let (view, shown, url) = ready_canvas(app, scope, wait_for_load).await?;
    *fast_url = Some(shown.url.clone());

    #[cfg(target_os = "macos")]
    if !matches!(
        action,
        Action::Back | Action::Forward | Action::Reload | Action::Screenshot { .. } | Action::Pdf { .. } | Action::Console
    ) {
        ensure_page_glow(&view, &shown.url);
    }

    match action {
        Action::Back | Action::Forward => {
            *fast_url = None;
            let forward = matches!(action, Action::Forward);
            if !(if forward { shown.forward } else { shown.back }) {
                return Err("No page in that direction.".into());
            }
            let seq = app.state::<Browser>().begin_navigation(Some(shown.url));
            if let Err(err) = step(&view, forward) {
                app.state::<Browser>().clear_pending_navigation(Some(seq));
                return Err(err);
            }
            Ok("Navigated in the canvas.".into())
        }
        Action::Reload => {
            *fast_url = None;
            let seq = app.state::<Browser>().begin_navigation(Some(shown.url));
            if let Err(err) = view.reload().map_err(text) {
                app.state::<Browser>().clear_pending_navigation(Some(seq));
                return Err(err);
            }
            Ok("Reloading the canvas.".into())
        }
        #[cfg(target_os = "macos")]
        Action::Console => {
            let raw = super::native_input::read_console(&view)?;
            Ok(format_console(&raw))
        }
        #[cfg(target_os = "macos")]
        Action::Screenshot { annotate, full, on } => {
            run_screenshot(
                &view,
                &shown.url,
                annotate.unwrap_or(false),
                full.unwrap_or(false),
                on.as_deref(),
                false,
            )
            .await
        }
        #[cfg(target_os = "macos")]
        Action::Pdf { path } => run_pdf(&view, &shown.url, path.as_deref(), false).await,
        #[cfg(target_os = "macos")]
        Action::Find {
            text,
            direction,
            case_sensitive,
            clear,
        } => run_find(
            &view,
            &shown.url,
            text.as_deref(),
            direction.as_deref(),
            case_sensitive.unwrap_or(false),
            clear.unwrap_or(false),
            false,
        ),
        #[cfg(target_os = "macos")]
        Action::Signin { item, submit } => {
            *fast_url = None;
            run_onepassword_signin(view, shown.url, url, item.clone(), submit.unwrap_or(false)).await
        }
        #[cfg(target_os = "macos")]
        Action::Click {
            ref on,
            ref button,
            clicks,
            ref modifiers,
            ..
        } => {
            use super::native_input::{modifier_flags, MouseButton, Pointer, PointerOptions};
            let parsed_btn = parse_mouse_button(button.as_deref())?;
            let is_right = matches!(parsed_btn, MouseButton::Right);
            let opts = PointerOptions {
                button: parsed_btn,
                clicks: clicks.unwrap_or(1),
                modifiers: modifier_flags(modifiers.as_deref().unwrap_or(&[]))?,
            };
            let point = super::native_input::interact(&view, interaction_script(action, &shown.url)?)?;
            if let Some((nx, ny)) = glide_cursor_to_point(&view, &shown.url, &point, batch_mode).await {
                show_click_ripple(&view, &shown.url, nx, ny, is_right);
            }
            let out = super::native_input::pointer(&view, &point, shown.url, Pointer::Click(opts))?;
            if on.is_some() {
                *fast_url = None;
            }
            Ok(out)
        }
        #[cfg(target_os = "macos")]
        Action::Dblclick { ref modifiers, .. } => {
            use super::native_input::{modifier_flags, MouseButton, Pointer, PointerOptions};
            let opts = PointerOptions {
                button: MouseButton::Left,
                clicks: 2,
                modifiers: modifier_flags(modifiers.as_deref().unwrap_or(&[]))?,
            };
            let point = super::native_input::interact(&view, interaction_script(action, &shown.url)?)?;
            if let Some((nx, ny)) = glide_cursor_to_point(&view, &shown.url, &point, batch_mode).await {
                show_click_ripple(&view, &shown.url, nx, ny, false);
            }
            super::native_input::pointer(&view, &point, shown.url, Pointer::Click(opts))
        }
        #[cfg(target_os = "macos")]
        Action::Rightclick { ref modifiers, .. } => {
            use super::native_input::{modifier_flags, MouseButton, Pointer, PointerOptions};
            let opts = PointerOptions {
                button: MouseButton::Right,
                clicks: 1,
                modifiers: modifier_flags(modifiers.as_deref().unwrap_or(&[]))?,
            };
            let point = super::native_input::interact(&view, interaction_script(action, &shown.url)?)?;
            if let Some((nx, ny)) = glide_cursor_to_point(&view, &shown.url, &point, batch_mode).await {
                show_click_ripple(&view, &shown.url, nx, ny, true);
            }
            super::native_input::pointer(&view, &point, shown.url, Pointer::Click(opts))
        }
        #[cfg(target_os = "macos")]
        Action::Hover { .. } => {
            use super::native_input::Pointer;
            let point = super::native_input::interact(&view, interaction_script(action, &shown.url)?)?;
            let _ = glide_cursor_to_point(&view, &shown.url, &point, batch_mode).await;
            super::native_input::pointer(&view, &point, shown.url, Pointer::Hover)
        }
        #[cfg(target_os = "macos")]
        Action::Upload {
            on,
            files: file_paths,
            directory,
        } => {
            *fast_url = None;
            if let Some(paths) = file_paths.as_deref().filter(|p| !p.is_empty()) {
                return run_upload_with_files(
                    &view,
                    &shown.url,
                    on.as_deref(),
                    paths,
                    directory.unwrap_or(false),
                    false,
                )
                .await;
            }
            // Human interactive picker mode (no paths supplied).
            let target = on.as_deref().ok_or_else(|| {
                "upload needs `on` (target file input) or `files` (local file paths).".to_string()
            })?;
            use super::native_input::Pointer;
            let point = super::native_input::interact(
                &view,
                raw_script(serde_json::json!({ "do": "upload", "on": target }), &shown.url)?,
            )?;
            if let Some((nx, ny)) = glide_cursor_to_point(&view, &shown.url, &point, false).await {
                show_click_ripple(&view, &shown.url, nx, ny, false);
            }
            super::native_input::pointer(&view, &point, shown.url, Pointer::Upload)
        }
        #[cfg(target_os = "macos")]
        Action::Drop {
            on,
            x,
            y,
            files: file_paths,
            directory,
        } => {
            *fast_url = None;
            run_drop_files(
                &view,
                &shown.url,
                DropFilesArgs {
                    on: on.as_deref(),
                    x: *x,
                    y: *y,
                    files: file_paths,
                    directory: directory.unwrap_or(false),
                },
                false,
            )
            .await
        }
        #[cfg(target_os = "macos")]
        Action::Paste {
            on,
            text: text_val,
            files: file_paths,
        } => {
            run_paste(
                &view,
                &shown.url,
                on.as_deref(),
                text_val.as_deref(),
                file_paths.as_deref(),
                false,
            )
            .await
        }
        #[cfg(target_os = "macos")]
        Action::Check { .. } | Action::Uncheck { .. } => {
            use super::native_input::{Pointer, PointerOptions};
            let raw = super::native_input::interact(&view, interaction_script(action, &shown.url)?)?;
            let plan: CheckPlan =
                serde_json::from_str(&raw).map_err(|e| format!("Unexpected check response: {e}"))?;
            if plan.already {
                return Ok(plan.message);
            }
            if let Some(point) = plan.point {
                let point_json = serde_json::to_string(&point).map_err(text)?;
                if let Some((nx, ny)) = glide_cursor_to_point(&view, &shown.url, &point_json, batch_mode).await {
                    show_click_ripple(&view, &shown.url, nx, ny, false);
                }
                super::native_input::pointer(
                    &view,
                    &point_json,
                    shown.url,
                    Pointer::Click(PointerOptions::default()),
                )?;
            }
            Ok(plan.message)
        }
        #[cfg(target_os = "macos")]
        Action::Fill { ref on, ref text } => {
            type_realistically(&view, &shown.url, Some(on.as_str()), text, true, action).await
        }
        #[cfg(target_os = "macos")]
        Action::Type { ref on, ref text } => {
            type_realistically(&view, &shown.url, on.as_deref(), text, false, action).await
        }
        #[cfg(target_os = "macos")]
        Action::Drag {
            on,
            to,
            x,
            y,
            to_x,
            to_y,
            dx,
            dy,
            position,
            drag_steps,
            mode,
        } => {
            *fast_url = None;
            run_drag(
                &view,
                &shown.url,
                on.as_deref(),
                to.as_deref(),
                *x,
                *y,
                *to_x,
                *to_y,
                *dx,
                *dy,
                position.as_deref(),
                *drag_steps,
                mode.as_deref(),
                false,
            )
            .await
        }
        #[cfg(target_os = "macos")]
        Action::Press {
            ref key,
            repeat,
            delay_ms,
            hold_ms,
        } => {
            super::native_input::interact(&view, interaction_script(action, &shown.url)?)?;
            let key_owned = key.clone();
            let rep = repeat.unwrap_or(1);
            let delay = delay_ms.unwrap_or(25);
            let hold = *hold_ms;
            let expected_url = shown.url.clone();
            let view_owned = view.clone();
            let nav_key = is_navigation_key(key);
            let res = tauri::async_runtime::spawn_blocking(move || {
                super::native_input::press(&view_owned, &key_owned, expected_url, rep, delay, hold)
            })
            .await
            .map_err(text)?;
            if nav_key {
                *fast_url = None;
            }
            res
        }
        #[cfg(target_os = "macos")]
        Action::Read { ref within, .. } => {
            match super::native_input::interact(&view, interaction_script(action, &shown.url)?) {
                Ok(out) => Ok(out),
                Err(err) if is_transient_read_navigation_error(&err, within.is_some()) => {
                    // A client-side redirect (e.g. Google Search bootstrap) navigated mid-read; wait once and re-read.
                    *fast_url = None;
                    let (retry_view, retry_shown, _) = ready_canvas(app, scope, true).await?;
                    *fast_url = Some(retry_shown.url.clone());
                    super::native_input::interact(&retry_view, interaction_script(action, &retry_shown.url)?)
                }
                Err(err) => Err(err),
            }
        }
        #[cfg(target_os = "macos")]
        _ => super::native_input::interact(&view, interaction_script(action, &shown.url)?),
        #[cfg(not(target_os = "macos"))]
        _ => Err("Canvas interactions require the Mac window.".into()),
    }
}

#[tauri::command]
pub async fn browser_canvas_action<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    scope: String,
    action: Action,
) -> Result<String, String> {
    from_main(&webview)?;
    let mut fast_url = None;
    execute_one(&app, &scope, &action, false, &mut fast_url).await
}

/// Runs a whole sequence of Canvas actions in one native IPC call, stopping at the first error.
#[tauri::command]
pub async fn browser_canvas_batch<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    scope: String,
    actions: Vec<Action>,
) -> Result<Vec<BatchStepResult>, String> {
    from_main(&webview)?;
    if actions.is_empty() || actions.len() > MAX_BATCH_ACTIONS {
        return Err(format!("Canvas batch takes between 1 and {MAX_BATCH_ACTIONS} actions."));
    }
    let mut results = Vec::with_capacity(actions.len());
    let mut fast_url = None;
    for action in &actions {
        let verb = action.verb();
        match execute_one(&app, &scope, action, true, &mut fast_url).await {
            Ok(text) => results.push(BatchStepResult { verb, ok: true, text }),
            Err(err) => {
                results.push(BatchStepResult { verb, ok: false, text: err });
                break;
            }
        }
    }
    Ok(results)
}

/// Clears Hobkin's in-page pointer cursor and top-edge glow when the control session ends.
#[tauri::command]
pub async fn browser_canvas_clear_visual<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    scope: String,
) -> Result<(), String> {
    from_main(&webview)?;
    #[cfg(target_os = "macos")]
    {
        if let Ok(view) = active_canvas(&app, &scope) {
            if let Some(shown) = read(&view) {
                if let Ok(script) = raw_script(serde_json::json!({ "do": "__visual", "mode": "clear" }), &shown.url) {
                    let _ = super::native_input::interact(&view, script);
                }
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, scope);
    Ok(())
}

/// Lists matching 1Password logins for the current Canvas page (non-secret metadata only, for the toolbar UI).
#[tauri::command]
pub async fn browser_onepassword_list<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    scope: String,
) -> Result<Vec<LoginCandidate>, String> {
    from_main(&webview)?;
    let (_view, _shown, url) = ready_canvas(&app, &scope, false).await?;
    tauri::async_runtime::spawn_blocking(move || onepassword::list_matching(&url))
        .await
        .map_err(text)?
}

/// Fills a matching 1Password login straight into the current Canvas page (for the toolbar UI).
#[tauri::command]
pub async fn browser_onepassword_fill<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    scope: String,
    item: Option<String>,
    submit: Option<bool>,
) -> Result<String, String> {
    from_main(&webview)?;
    #[cfg(target_os = "macos")]
    {
        let (view, shown, url) = ready_canvas(&app, &scope, true).await?;
        run_onepassword_signin(view, shown.url, url, item, submit.unwrap_or(false)).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, scope, item, submit);
        Err("1Password canvas fill requires the Mac window.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interaction_rejects_agent_code_internal_ops_and_unsafe_destinations() {
        for args in [
            r#"{"do":"eval","code":"1"}"#,
            r#"{"do":"__fill_credentials","username":"a","password":"b"}"#,
            r#"{"do":"screenshot","path":"/tmp/x.png"}"#,
            r#"{"do":"upload","on":"Attachments","path":"/private/file"}"#,
        ] {
            assert!(serde_json::from_str::<Action>(args).is_err(), "{args}");
        }
        for address in [
            "javascript:void(0)",
            "file:///a",
            "http://localhost:4848",
            "http://127.1:5187",
            "https://a:b@example.com",
        ] {
            assert!(destination(address, None).is_err(), "{address}");
        }
    }

    #[test]
    fn new_canvas_actions_deserialize_cleanly() {
        for args in [
            r#"{"do":"click","x":120,"y":240,"button":"right","clicks":2,"modifiers":["meta"]}"#,
            r#"{"do":"dblclick","on":"e4"}"#,
            r#"{"do":"rightclick","x":50,"y":60}"#,
            r#"{"do":"drag","x":10,"y":20,"toX":200,"toY":250,"dragSteps":20}"#,
            r#"{"do":"drag","on":"e1","to":"e2","position":"bottom","mode":"html5"}"#,
            r#"{"do":"drag","on":"e3","dx":120,"dy":0,"mode":"native"}"#,
            r#"{"do":"upload","on":"e5","files":["/tmp/a.pdf","/tmp/b.png"]}"#,
            r#"{"do":"upload","files":["/tmp/folder"],"directory":true}"#,
            r#"{"do":"drop","on":"e6","files":["/tmp/photo.png"]}"#,
            r#"{"do":"drop","x":100,"y":200,"files":["/tmp/doc.pdf"]}"#,
            r#"{"do":"paste","on":"e2","text":"hello"}"#,
            r#"{"do":"paste","files":["/tmp/shot.png"]}"#,
            r#"{"do":"check","on":"e7"}"#,
            r#"{"do":"uncheck","on":"e7"}"#,
            r#"{"do":"select","on":"e8","options":["A","B"]}"#,
            r#"{"do":"dialog","action":"accept","text":"confirmed"}"#,
            r#"{"do":"downloads","wait":true,"timeoutMs":10000}"#,
            r#"{"do":"screenshot","annotate":true}"#,
            r#"{"do":"screenshot","full":true}"#,
            r#"{"do":"screenshot","on":"e1"}"#,
            r#"{"do":"pdf","path":"/tmp/out.pdf"}"#,
            r#"{"do":"zoom","action":"in"}"#,
            r#"{"do":"zoom","level":1.25}"#,
            r#"{"do":"find","text":"hello","direction":"next","caseSensitive":true}"#,
            r#"{"do":"find","clear":true}"#,
            r#"{"do":"pages","action":"focus","id":"p1"}"#,
            r#"{"do":"scroll","x":100,"y":200,"by":300,"dx":0}"#,
            r#"{"do":"press","key":"Space","repeat":5,"delayMs":40,"holdMs":120}"#,
            r#"{"do":"wait","ms":250}"#,
            r#"{"do":"console"}"#,
            r#"{"do":"signin","item":"GitHub","submit":true}"#,
        ] {
            assert!(serde_json::from_str::<Action>(args).is_ok(), "{args}");
        }
    }

    #[test]
    fn format_console_bounds_entries_and_formats_cleanly() {
        assert_eq!(format_console("[]"), "No console messages or page errors.");
        let formatted = format_console(r#"[{"type":"warn","text":"careful"},{"type":"error","text":"boom"}]"#);
        assert!(formatted.contains("[warn] careful"));
        assert!(formatted.contains("[error] boom"));
    }

    #[test]
    fn ready_state_waits_for_pending_navigation_and_empty_title_bootstrap_redirect() {
        let t0 = Instant::now();
        let mut empty_since = None;
        let pending = PendingNavigation {
            seq: 2,
            started_at: t0,
            previous_url: Some("https://www.google.com/".into()),
        };

        // Immediately after navigate(), WebKit may still report the old page with loading=false.
        let stale_old = Shown {
            url: "https://www.google.com/".into(),
            title: "Google".into(),
            loading: false,
            back: false,
            forward: false,
        };
        assert_eq!(
            evaluate_ready_state(true, &stale_old, Some(&pending), 1, &mut empty_since, t0 + Duration::from_millis(50)),
            ReadyDecision::Wait
        );
        // Once start grace passes on a same-URL/no-op navigation, clear pending and proceed.
        assert_eq!(
            evaluate_ready_state(
                true,
                &stale_old,
                Some(&pending),
                1,
                &mut empty_since,
                t0 + PENDING_NAV_START_GRACE + Duration::from_millis(1)
            ),
            ReadyDecision::ClearPendingAndProceed(2)
        );

        // First Google Search finish: empty title bootstrap that JS-redirects ~140ms later.
        let bootstrap = Shown {
            url: "https://www.google.com/search?q=hobkin".into(),
            title: String::new(),
            loading: false,
            back: true,
            forward: false,
        };
        assert_eq!(
            evaluate_ready_state(true, &bootstrap, None, 2, &mut empty_since, t0),
            ReadyDecision::Wait
        );
        assert_eq!(
            evaluate_ready_state(true, &bootstrap, None, 2, &mut empty_since, t0 + Duration::from_millis(150)),
            ReadyDecision::Wait
        );

        // Redirect kicks in: loading becomes true and clears empty_since.
        let redirecting = Shown {
            url: "https://www.google.com/search?q=hobkin&sei=abc".into(),
            title: String::new(),
            loading: true,
            back: true,
            forward: false,
        };
        assert_eq!(
            evaluate_ready_state(true, &redirecting, None, 2, &mut empty_since, t0 + Duration::from_millis(160)),
            ReadyDecision::Wait
        );
        assert!(empty_since.is_none());

        // Real results page finishes with title: immediately ready.
        let results = Shown {
            url: "https://www.google.com/search?q=hobkin&sei=abc".into(),
            title: "hobkin - Google Search".into(),
            loading: false,
            back: true,
            forward: false,
        };
        assert_eq!(
            evaluate_ready_state(true, &results, None, 2, &mut empty_since, t0 + Duration::from_millis(300)),
            ReadyDecision::Ready
        );

        // A genuinely titleless page proceeds once the brief empty-title settle window passes.
        let titleless = Shown {
            url: "http://127.0.0.1:3000/".into(),
            title: String::new(),
            loading: false,
            back: false,
            forward: false,
        };
        assert_eq!(
            evaluate_ready_state(true, &titleless, None, 2, &mut empty_since, t0),
            ReadyDecision::Wait
        );
        assert_eq!(
            evaluate_ready_state(
                true,
                &titleless,
                None,
                2,
                &mut empty_since,
                t0 + EMPTY_TITLE_SETTLE + Duration::from_millis(1)
            ),
            ReadyDecision::Ready
        );
    }

    #[test]
    fn transient_read_error_and_navigation_key_classifiers_are_narrow() {
        assert!(is_transient_read_navigation_error("The canvas page changed. Read it again.", false));
        assert!(is_transient_read_navigation_error("No such area on this page.", false));
        assert!(!is_transient_read_navigation_error("No such area on this page.", true));
        assert!(!is_transient_read_navigation_error("No visible control matches \"Search\".", false));

        assert!(is_navigation_key("Enter"));
        assert!(is_navigation_key("Return"));
        assert!(is_navigation_key("Command+Enter"));
        assert!(!is_navigation_key("Space"));
        assert!(!is_navigation_key("ArrowDown"));
    }

    #[test]
    fn save_pdf_stays_inside_pdfs_dir_refuses_non_pdf_overwrite_and_symlinks() {
        let dir = std::env::temp_dir().join(format!("hobkin-pdf-sec-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);

        // Default None generates a fresh .pdf inside `dir`.
        let generated = save_pdf_bytes_in_dir(&dir, b"%PDF-1.4", None).unwrap();
        assert!(generated.starts_with(fs::canonicalize(&dir).unwrap()));
        assert_eq!(generated.extension().and_then(|e| e.to_str()), Some("pdf"));

        // Safe bare filename gets `.pdf` appended and never overwrites an existing file.
        let named = save_pdf_bytes_in_dir(&dir, b"%PDF-1.4", Some("invoice")).unwrap();
        assert_eq!(named.file_name().and_then(|n| n.to_str()), Some("invoice.pdf"));
        assert!(
            save_pdf_bytes_in_dir(&dir, b"%PDF-1.4-2", Some("invoice.pdf")).is_err(),
            "must not overwrite existing PDF"
        );
        assert_eq!(fs::read(&named).unwrap(), b"%PDF-1.4");

        // External paths, traversal, dotfiles, and non-PDF extensions must all be rejected.
        for bad in [
            "/tmp/escape.pdf",
            "~/escape.pdf",
            "../escape.pdf",
            ".hidden.pdf",
            "launch.plist",
            "evil.sh",
            "host.json",
        ] {
            assert!(
                save_pdf_bytes_in_dir(&dir, b"%PDF-1.4", Some(bad)).is_err(),
                "expected PDF refusal for {bad}"
            );
        }

        // Symlink inside `dir` must never be followed or overwritten.
        #[cfg(unix)]
        {
            let outside = dir.with_extension("outside.pdf");
            let _ = fs::remove_file(&outside);
            let link = dir.join("symlink.pdf");
            std::os::unix::fs::symlink(&outside, &link).unwrap();
            assert!(save_pdf_bytes_in_dir(&dir, b"%PDF-1.4", Some("symlink.pdf")).is_err());
            assert!(!outside.exists());

            // Symlinked `pdfs` directory itself must be rejected.
            let link_dir = dir.with_extension("linkdir");
            let _ = fs::remove_file(&link_dir);
            std::os::unix::fs::symlink(&dir, &link_dir).unwrap();
            assert!(save_pdf_bytes_in_dir(&link_dir, b"%PDF-1.4", None).is_err());
            let _ = fs::remove_file(&link_dir);
        }

        let _ = fs::remove_dir_all(&dir);
    }
}
