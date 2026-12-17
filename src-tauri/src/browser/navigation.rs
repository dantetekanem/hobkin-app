//! Bounded interactions in the same native page the user sees. Only the main webview may call these commands.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, Url, Webview};

use super::onepassword::{self, LoginCandidate};
use super::{browser, from_main, page, read, step, text, Browser, Ordering, PendingNavigation, Shown};

static SHOT_SEQ: AtomicU64 = AtomicU64::new(1);
pub(crate) const MAX_BATCH_ACTIONS: usize = 50;
pub(crate) const MAX_WAIT_MS: u64 = 60_000;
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
        option: String,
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
    },
    Console,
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
            Self::Type { .. } => "type",
            Self::Fill { .. } => "fill",
            Self::Select { .. } => "select",
            Self::Drag { .. } => "drag",
            Self::Scroll { .. } => "scroll",
            Self::Wait { .. } => "wait",
            Self::Press { .. } => "press",
            Self::Screenshot { .. } => "screenshot",
            Self::Console => "console",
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
    if matches!(url.port(), Some(5187 | 4848))
        || own.is_some_and(|own| own.origin() == url.origin())
    {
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

pub(crate) fn interaction_script(action: &Action, url: &str) -> Result<String, String> {
    let payload = serde_json::to_value(action).map_err(text)?;
    raw_script(payload, url)
}

fn shots_dir() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOBKIN_CLIENT_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".hobkin")))
        .ok_or_else(|| "Could not locate Hobkin data folder for screenshots.".to_string())?;
    Ok(home.join("browser").join("shots"))
}

pub(crate) fn save_screenshot_png(bytes: &[u8]) -> Result<PathBuf, String> {
    let dir = shots_dir()?;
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
            let shown = match read(&view) {
                Some(s) => s,
                None => {
                    if now >= visible_deadline {
                        return Err("The page is not ready.".into());
                    }
                    std::thread::sleep(Duration::from_millis(30));
                    continue;
                }
            };
            let (pending, finished_seq) = app_owned.state::<Browser>().navigation_snapshot();
            match evaluate_ready_state(
                wait_for_load,
                &shown,
                pending.as_ref(),
                finished_seq,
                &mut empty_title_since,
                now,
            ) {
                ReadyDecision::Ready => {
                    let url = destination(&shown.url, own.as_ref())?;
                    return Ok((view, shown, url));
                }
                ReadyDecision::ClearPendingAndProceed(seq) => {
                    app_owned.state::<Browser>().clear_pending_navigation(Some(seq));
                    // Re-evaluate immediately so an empty-title page at the new URL still gets its settle check.
                    if evaluate_ready_state(
                        wait_for_load,
                        &shown,
                        None,
                        finished_seq,
                        &mut empty_title_since,
                        now,
                    ) == ReadyDecision::Ready
                    {
                        let url = destination(&shown.url, own.as_ref())?;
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

    // Credentials are serialized directly into the private WKContentWorld script and dropped right after.
    let script = raw_script(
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

    let answer = super::native_input::interact(&view, script)?;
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
struct NativeDragPlan {
    native: bool,
    start: [f64; 2],
    end: [f64; 2],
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
    if !matches!(action, Action::Back | Action::Forward | Action::Reload | Action::Screenshot { .. } | Action::Console) {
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
        Action::Screenshot { annotate, .. } => {
            let want_annotate = annotate.unwrap_or(false);
            if let Ok(hide_visual) = raw_script(serde_json::json!({ "do": "__visual", "mode": "hide" }), &shown.url) {
                let _ = super::native_input::interact(&view, hide_visual);
            }
            let legend = if want_annotate {
                let show_script = raw_script(serde_json::json!({ "do": "__annotate", "show": true }), &shown.url)?;
                Some(super::native_input::interact(&view, show_script)?)
            } else {
                None
            };
            let captured = super::native_input::snapshot_png(&view, shown.url.clone());
            if want_annotate {
                if let Ok(hide_script) = raw_script(serde_json::json!({ "do": "__annotate", "show": false }), &shown.url) {
                    let _ = super::native_input::interact(&view, hide_script);
                }
            }
            if let Ok(show_visual) = raw_script(serde_json::json!({ "do": "__visual", "mode": "show" }), &shown.url) {
                let _ = super::native_input::interact(&view, show_visual);
            }
            let bytes = captured?;
            let path = save_screenshot_png(&bytes)?;
            let display = path.display();
            match legend {
                Some(text) if !text.is_empty() => Ok(format!("Saved annotated screenshot: {display}\n{text}")),
                _ => Ok(format!("Saved screenshot: {display}")),
            }
        }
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
        Action::Upload { .. } => {
            use super::native_input::Pointer;
            let point = super::native_input::interact(&view, interaction_script(action, &shown.url)?)?;
            if let Some((nx, ny)) = glide_cursor_to_point(&view, &shown.url, &point, false).await {
                show_click_ripple(&view, &shown.url, nx, ny, false);
            }
            super::native_input::pointer(&view, &point, shown.url, Pointer::Upload)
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
        Action::Drag { .. } => {
            let answer = super::native_input::interact(&view, interaction_script(action, &shown.url)?)?;
            if let Ok(plan) = serde_json::from_str::<NativeDragPlan>(&answer) {
                if plan.native {
                    let start_json = serde_json::to_string(&plan.start).unwrap_or_default();
                    let _ = glide_cursor_to_point(&view, &shown.url, &start_json, false).await;
                    show_click_ripple(&view, &shown.url, plan.start[0], plan.start[1], false);
                    let end_json = serde_json::to_string(&plan.end).unwrap_or_default();
                    let _ = glide_cursor_to_point(&view, &shown.url, &end_json, false).await;
                    return super::native_input::drag_native(&view, plan.start, plan.end, shown.url);
                }
            }
            Ok(answer)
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
    fn interaction_checks_the_page_and_does_not_accept_filesystem_paths_or_agent_code() {
        for args in [
            r#"{"do":"upload","on":"Attachments","path":"/private/file"}"#,
            r#"{"do":"eval","code":"1"}"#,
            r#"{"do":"__fill_credentials","username":"a","password":"b"}"#,
            r#"{"do":"screenshot","path":"/tmp/x.png"}"#,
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
            r#"{"do":"drag","x":10,"y":20,"toX":200,"toY":250}"#,
            r#"{"do":"scroll","x":100,"y":200,"by":300,"dx":0}"#,
            r#"{"do":"press","key":"Space","repeat":5,"delayMs":40,"holdMs":120}"#,
            r#"{"do":"wait","ms":250}"#,
            r#"{"do":"screenshot","annotate":true}"#,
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
}
