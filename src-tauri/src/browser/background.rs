//! Background Canvas and isolated Routine browser engine.
//!
//! Runs dedicated hidden `WebviewWindow` instances offscreen so:
//! - A conversation's Canvas browser (`canvas-bg-<owner>`, shared Canvas profile) continues working
//!   when the user switches chats, hides the Canvas pane, or minimizes Hobkin, without mutating any
//!   parked foreground `canvas-browser-*` webview (`BrowserSessions` invariant preserved).
//! - An opted-in unattended routine (`routine-browser-<lease>`, ephemeral `.incognito(true)` store)
//!   runs with zero shared cookies/logins, strict `https://` origin allowlisting, ref-only DOM
//!   interaction (zero OS input), and one-way visual `handoff` that retires the lease.
//!
//! No Tauri capability names these window labels, so pages inside them reach zero IPC commands.
//! Every command here answers only the main window's own webview (`from_main`).

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::webview::{NewWindowResponse, PageLoadEvent, PermissionResponse, WebviewWindowBuilder};
use tauri::{AppHandle, Manager, Runtime, Url, Webview, WebviewUrl, WebviewWindow};

use super::navigation::{
    destination, evaluate_ready_state, format_console, interaction_script,
    is_transient_read_navigation_error, raw_script, run_downloads, save_screenshot_png, sleep_ms,
    Action, BatchStepResult, ReadyDecision, MAX_BATCH_ACTIONS, MAX_WAIT_MS,
};
#[cfg(target_os = "macos")]
use super::navigation::{
    run_dialog, run_drag, run_find, run_pages, run_paste, run_screenshot,
};
use super::{
    download, from_main, may_visit, page, read, read_active, step as step_history, text,
    ui_delegate, valid_id, PendingNavigation, Shown, CONSOLE_CAPTURE_SCRIPT, DATA_STORE,
    SAFARI_USER_AGENT,
};

const BG_CANVAS_PREFIX: &str = "canvas-bg-";
const ROUTINE_PREFIX: &str = "routine-browser-";
const DEFAULT_WIDTH: f64 = 1280.0;
const DEFAULT_HEIGHT: f64 = 900.0;
const LOAD_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Default)]
struct NavTracker {
    nav_seq: AtomicU64,
    page_finished_seq: AtomicU64,
    pending_nav: Mutex<Option<PendingNavigation>>,
}

impl NavTracker {
    fn pending_nav(&self) -> std::sync::MutexGuard<'_, Option<PendingNavigation>> {
        self.pending_nav.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn begin_navigation(&self, previous_url: Option<String>) -> u64 {
        let seq = self.nav_seq.fetch_add(1, Ordering::AcqRel) + 1;
        *self.pending_nav() = Some(PendingNavigation {
            seq,
            started_at: Instant::now(),
            previous_url,
        });
        seq
    }

    fn clear_pending_navigation(&self, up_to_seq: Option<u64>) {
        let mut slot = self.pending_nav();
        match (slot.as_ref(), up_to_seq) {
            (_, None) => *slot = None,
            (Some(pending), Some(seq)) if pending.seq <= seq => *slot = None,
            _ => {}
        }
    }

    fn mark_page_finished(&self) {
        let finished = self.nav_seq.load(Ordering::Acquire);
        self.page_finished_seq.fetch_max(finished, Ordering::AcqRel);
        self.clear_pending_navigation(Some(finished));
    }

    fn snapshot(&self) -> (Option<PendingNavigation>, u64) {
        let pending = self.pending_nav().clone();
        let finished = self.page_finished_seq.load(Ordering::Acquire);
        (pending, finished)
    }
}

struct BackgroundCanvasEntry {
    label: String,
    revision: u64,
    nav: Arc<NavTracker>,
}

struct RoutineEntry {
    // Only a successfully issued navigation has a receipt. A confirmation never calls navigate.
    open_receipt: Option<(String, u64)>,
    controls: RoutineControls,
    label: String,
    origins: Vec<String>,
    nav: Arc<NavTracker>,
}

// The private WebKit world disappears on a full reload. Keep only the last
// read's control identities on the lease, never its text or any DOM objects.
#[derive(Default)]
struct RoutineControls {
    next: u64,
    issued: Option<IssuedControls>,
}

struct IssuedControls {
    read_id: String,
    origin: String,
    ids: HashSet<String>,
}

impl RoutineControls {
    fn first_ref(&self) -> u64 {
        self.next.max(1)
    }

    fn invalidate(&mut self) {
        // Keep the high-water mark: a new document cannot reuse old numbers.
        self.issued = None;
    }

    fn record(&mut self, id: &str, url: &Url, answer: &str) -> Result<String, String> {
        #[derive(Deserialize)]
        struct Read {
            text: String,
            ids: HashSet<String>,
            next: u64,
        }
        let invalid = "Invalid routine control read.";
        let read: Read = serde_json::from_str(answer).map_err(|_| invalid)?;
        if read.next < self.first_ref()
            || read.next > (1 << 53) - 1
            || read.ids.iter().any(|key| {
                !is_ref_id(key)
                    || !key[1..]
                        .parse::<u64>()
                        .is_ok_and(|n| (1..read.next).contains(&n))
            })
        {
            return Err(invalid.into());
        }
        self.next = read.next;
        self.issued = Some(IssuedControls {
            read_id: id.to_owned(),
            origin: url.origin().ascii_serialization(),
            ids: read.ids,
        });
        Ok(read.text)
    }

    fn click_id(&self, url: &Url, on: &str) -> Result<&str, String> {
        if !is_ref_id(on) {
            return Err("Routine click requires a control ref such as e1.".into());
        }
        self.issued
            .as_ref()
            .filter(|read| {
                read.origin == url.origin().ascii_serialization() && read.ids.contains(on)
            })
            .map(|read| read.read_id.as_str())
            .ok_or_else(|| "Read this canvas page before interacting with it.".into())
    }
}

#[derive(Default)]
pub struct BackgroundBrowsers {
    canvases: Mutex<HashMap<String, BackgroundCanvasEntry>>,
    routines: Mutex<HashMap<String, RoutineEntry>>,
}

impl BackgroundBrowsers {
    fn canvases(&self) -> std::sync::MutexGuard<'_, HashMap<String, BackgroundCanvasEntry>> {
        self.canvases.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn routines(&self) -> std::sync::MutexGuard<'_, HashMap<String, RoutineEntry>> {
        self.routines.lock().unwrap_or_else(PoisonError::into_inner)
    }

    // Recheck ownership on either side of WebKit. Never hold the lock across evaluation.
    fn with_controls<T>(
        &self,
        lease: &str,
        nav: &Arc<NavTracker>,
        f: impl FnOnce(&mut RoutineControls) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut routines = self.routines();
        let entry = routines
            .get_mut(lease)
            .filter(|entry| Arc::ptr_eq(nav, &entry.nav))
            .ok_or("The routine browser is no longer open.")?;
        f(&mut entry.controls)
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "do", rename_all = "lowercase", deny_unknown_fields)]
pub enum RoutineStep {
    Open {
        url: String,
    },
    ConfirmOpen {
        id: String,
        url: String,
    },
    Close {},
    Handoff {},
    Screenshot {},
    Click {
        on: String,
    },
    Read {
        what: Option<String>,
        within: Option<String>,
    },
    Scroll {
        by: Option<i64>,
        dx: Option<i64>,
        to: Option<String>,
        x: Option<f64>,
        y: Option<f64>,
    },
    Select {
        on: String,
        option: String,
    },
}

#[derive(Debug, Serialize)]
pub struct RoutineStepResult {
    pub text: String,
    #[serde(rename = "handedOff")]
    pub handed_off: bool,
}

/// Only clock expirations, never arbitrary WebKit errors or page text, carry a retry tag.
/// Ordinary Canvas callers still receive the original string.
#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum BackgroundError {
    Message(String),
    DeclinedClick {
        #[serde(rename = "routineClick")]
        outcome: &'static str,
        text: &'static str,
    },
    Timeout {
        #[serde(rename = "routineTimeout")]
        phase: &'static str,
        text: &'static str,
    },
}

impl BackgroundError {
    fn load_timeout(text: &'static str) -> Self {
        Self::Timeout {
            phase: "load",
            text,
        }
    }

    fn read_timeout() -> Self {
        Self::Timeout {
            phase: "read",
            text: "WebKit read timed out.",
        }
    }
}

impl From<String> for BackgroundError {
    fn from(text: String) -> Self {
        Self::Message(text)
    }
}

impl From<&str> for BackgroundError {
    fn from(text: &str) -> Self {
        Self::Message(text.to_owned())
    }
}

impl From<BackgroundError> for String {
    fn from(error: BackgroundError) -> Self {
        match error {
            BackgroundError::Message(text) => text,
            BackgroundError::Timeout { text, .. } | BackgroundError::DeclinedClick { text, .. } => {
                text.to_owned()
            }
        }
    }
}

// Only a successful return from the fixed, private click program certifies
// no input. A WebKit exception, even with identical wording, is ambiguous.
#[cfg(any(target_os = "macos", test))]
fn routine_click_result(answer: Result<String, String>) -> Result<String, BackgroundError> {
    let value = answer?;
    if value == "routine:stale-click" {
        return Err(BackgroundError::DeclinedClick {
            outcome: "stale",
            text: "Page changed before clicking. Read --all separately and check the new controls. Do not replay the batch.",
        });
    }
    Ok(value)
}

fn confirm_open(
    id: &str,
    issued: Option<&(String, u64)>,
    expected: &Url,
    actual: &Url,
    nav: &NavTracker,
) -> Result<(), BackgroundError> {
    let matches = issued.is_some_and(|(request, seq)| {
        request == id
            && nav.nav_seq.load(Ordering::Acquire) == *seq
            && nav.page_finished_seq.load(Ordering::Acquire) == *seq
    });
    if !matches || expected != actual {
        return Err("Could not confirm the original navigation. Do not retry.".into());
    }
    Ok(())
}

/// Validates a Canvas owner id (`main`, durable 8-hex id, or `session-...` slug) before using it in a window label.
pub(crate) fn valid_owner(owner: &str) -> bool {
    !owner.is_empty()
        && owner.len() <= 72
        && owner
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Validates a ref identifier (`e1`, `e42`) for routine click/select actions.
pub(crate) fn is_ref_id(on: &str) -> bool {
    let Some(digits) = on.strip_prefix('e') else {
        return false;
    };
    !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())
}

/// Validates an approved routine origin list: 1..=8 exact `https://` origins without path/query/userinfo or Hobkin ports.
pub(crate) fn validate_routine_origins(origins: &[String], own: Option<&Url>) -> Result<Vec<String>, String> {
    if origins.is_empty() || origins.len() > 8 {
        return Err("Routine browser requires 1 to 8 approved https origins.".into());
    }
    let mut normalized = Vec::with_capacity(origins.len());
    for raw in origins {
        let parsed = Url::parse(raw).map_err(|_| format!("Invalid routine origin: {raw}"))?;
        if parsed.scheme() != "https" {
            return Err("Routine browser origins must use https.".into());
        }
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return Err("Routine browser origins must not contain credentials.".into());
        }
        if parsed.host_str().is_none_or(str::is_empty)
            || parsed.query().is_some()
            || parsed.fragment().is_some()
            || !matches!(parsed.path(), "" | "/")
        {
            return Err(format!("Routine origin must be a bare origin without path or query: {raw}"));
        }
        if matches!(parsed.port(), Some(5187 | 4848))
            || own.is_some_and(|own_url| own_url.origin() == parsed.origin())
        {
            return Err("Routine browser cannot target Hobkin's own address.".into());
        }
        let origin = parsed.origin().ascii_serialization();
        if raw.trim_end_matches('/') != origin {
            return Err(format!("Routine origin must be canonical: {raw}"));
        }
        if !normalized.contains(&origin) {
            normalized.push(origin);
        }
    }
    Ok(normalized)
}

/// Whether an ephemeral routine browser may visit `url`: internal subresources (`about:`, `data:`, `blob:`)
/// or an exact `https://` match in `allowed_origins` (never Hobkin's own origin or ports).
pub(crate) fn routine_may_visit(url: &Url, allowed_origins: &[String], own: Option<&Url>) -> bool {
    match url.scheme() {
        "about" | "data" | "blob" => true,
        "https" => {
            page(url.as_str()).is_ok()
                && !matches!(url.port(), Some(5187 | 4848))
                && own.is_none_or(|own_url| own_url.origin() != url.origin())
                && allowed_origins
                    .iter()
                    .any(|allowed| allowed == &url.origin().ascii_serialization())
        }
        _ => false,
    }
}

/// Validates that a routine browser destination (on open or before acting) is an `https://` URL on an approved origin.
pub(crate) fn routine_destination(
    address: &str,
    allowed_origins: &[String],
    own: Option<&Url>,
) -> Result<Url, String> {
    let url = destination(address, own)?;
    if url.scheme() != "https" || !routine_may_visit(&url, allowed_origins, own) {
        return Err("This site is not in the routine’s approved browserOrigins.".into());
    }
    Ok(url)
}

fn validate_mouse_button(raw: Option<&str>) -> Result<&'static str, String> {
    match raw.map(str::to_ascii_lowercase).as_deref() {
        None | Some("left") => Ok("left"),
        Some("right") => Ok("right"),
        Some("middle") => Ok("middle"),
        Some(other) => Err(format!(
            "Unknown mouse button: {other}. Use left, right, or middle."
        )),
    }
}

fn validate_modifiers(modifiers: Option<&[String]>) -> Result<Vec<String>, String> {
    let Some(list) = modifiers else {
        return Ok(Vec::new());
    };
    let mut out = Vec::with_capacity(list.len());
    for modifier in list {
        let lower = modifier.to_ascii_lowercase();
        match lower.as_str() {
            "shift" | "ctrl" | "control" | "alt" | "option" | "meta" | "cmd" | "command" => {
                out.push(lower)
            }
            _ => return Err(format!("Unknown modifier: {modifier}.")),
        }
    }
    Ok(out)
}

fn create_canvas_window<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    url: Url,
    nav: Arc<NavTracker>,
) -> Result<WebviewWindow<R>, String> {
    let own = app.config().build.dev_url.clone();
    let own_nav = own.clone();
    let own_new = own;
    let app_new = app.clone();
    let label_new = label.to_owned();
    let nav_new = nav.clone();
    let nav_load = nav.clone();

    let seq = nav.begin_navigation(None);
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .visible(false)
        .focused(false)
        .focusable(false)
        .skip_taskbar(true)
        .decorations(false)
        .shadow(false)
        .inner_size(DEFAULT_WIDTH, DEFAULT_HEIGHT)
        .disable_drag_drop_handler()
        .user_agent(SAFARI_USER_AGENT)
        .initialization_script(CONSOLE_CAPTURE_SCRIPT)
        .profile_identifier(DATA_STORE)
        .on_navigation(move |next| {
            may_visit(next, own_nav.as_ref()) && !matches!(next.port(), Some(5187 | 4848))
        })
        .on_new_window(move |next, _features| {
            if may_visit(&next, own_new.as_ref()) && !matches!(next.port(), Some(5187 | 4848)) {
                let app = app_new.clone();
                let label = label_new.clone();
                let nav = nav_new.clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(win) = app.get_webview_window(&label) {
                        let prev = read(win.as_ref()).map(|s| s.url);
                        let seq = nav.begin_navigation(prev);
                        if win.navigate(next).is_err() {
                            nav.clear_pending_navigation(Some(seq));
                        }
                    }
                });
            }
            NewWindowResponse::Deny
        })
        .on_page_load(move |_win, payload| {
            if payload.event() == PageLoadEvent::Finished {
                nav_load.mark_page_finished();
            }
        })
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .on_download(|view, event| super::download::allow(&view, event));

    match builder.build().map_err(text) {
        Ok(win) => {
            super::background_window::activate(&win, DEFAULT_WIDTH, DEFAULT_HEIGHT);
            ui_delegate::install(
                win.as_ref(),
                true,
                ROUTINE_ALLOW_POPUPS,
                app.config().build.dev_url.clone(),
            );
            Ok(win)
        }
        Err(err) => {
            nav.clear_pending_navigation(Some(seq));
            Err(err)
        }
    }
}

/// Unattended routine browsers stay inside their approved HTTPS origins via wry's
/// `on_new_window` handler and never spawn unmanaged popup windows.
const ROUTINE_ALLOW_POPUPS: bool = false;

fn create_routine_window<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    url: Url,
    origins: Vec<String>,
    nav: Arc<NavTracker>,
) -> Result<(WebviewWindow<R>, u64), String> {
    let own = app.config().build.dev_url.clone();
    let own_nav = own.clone();
    let own_new = own;
    let origins_nav = origins.clone();
    let origins_new = origins;
    let app_new = app.clone();
    let label_new = label.to_owned();
    let nav_new = nav.clone();
    let nav_load = nav.clone();

    let seq = nav.begin_navigation(None);
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .visible(false)
        .focused(false)
        .focusable(false)
        .skip_taskbar(true)
        .decorations(false)
        .shadow(false)
        .inner_size(DEFAULT_WIDTH, DEFAULT_HEIGHT)
        .disable_drag_drop_handler()
        .user_agent(SAFARI_USER_AGENT)
        .initialization_script(CONSOLE_CAPTURE_SCRIPT)
        .incognito(true)
        .on_navigation(move |next| routine_may_visit(next, &origins_nav, own_nav.as_ref()))
        .on_new_window(move |next, _features| {
            if routine_may_visit(&next, &origins_new, own_new.as_ref()) {
                let app = app_new.clone();
                let label = label_new.clone();
                let nav = nav_new.clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(win) = app.get_webview_window(&label) {
                        let prev = read(win.as_ref()).map(|s| s.url);
                        let seq = nav.begin_navigation(prev);
                        if win.navigate(next).is_err() {
                            nav.clear_pending_navigation(Some(seq));
                        }
                    }
                });
            }
            NewWindowResponse::Deny
        })
        .on_page_load(move |_win, payload| {
            if payload.event() == PageLoadEvent::Finished {
                nav_load.mark_page_finished();
            }
        })
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .on_download(|_, _| false);

    match builder.build().map_err(text) {
        Ok(win) => {
            super::background_window::activate(&win, DEFAULT_WIDTH, DEFAULT_HEIGHT);
            ui_delegate::install(
                win.as_ref(),
                true,
                ROUTINE_ALLOW_POPUPS,
                app.config().build.dev_url.clone(),
            );
            Ok((win, seq))
        }
        Err(err) => {
            nav.clear_pending_navigation(Some(seq));
            Err(err)
        }
    }
}

fn ensure_canvas_window<R: Runtime>(
    app: &AppHandle<R>,
    owner: &str,
    url: &str,
    revision: u64,
) -> Result<(WebviewWindow<R>, Arc<NavTracker>), String> {
    if !valid_owner(owner) {
        return Err("Invalid canvas owner.".into());
    }
    let own = app.config().build.dev_url.clone();
    let parsed = destination(url, own.as_ref())?;
    let label = format!("{BG_CANVAS_PREFIX}{owner}");

    let existing = {
        let state = app.state::<BackgroundBrowsers>();
        let canvases = state.canvases();
        canvases
            .get(owner)
            .map(|entry| (entry.label.clone(), entry.revision, entry.nav.clone()))
    };

    if let Some((stored_label, stored_rev, nav)) = existing {
        if let Some(win) = app.get_webview_window(&stored_label) {
            if stored_rev != revision {
                let previous = read(win.as_ref()).map(|s| s.url);
                let seq = nav.begin_navigation(previous);
                if let Err(err) = win.navigate(parsed).map_err(text) {
                    nav.clear_pending_navigation(Some(seq));
                    return Err(err);
                }
                let state = app.state::<BackgroundBrowsers>();
                let mut canvases = state.canvases();
                if let Some(entry) = canvases.get_mut(owner) {
                    entry.revision = revision;
                }
            }
            return Ok((win, nav));
        }
        // Window disappeared outside our close path; drop stale metadata and recreate below.
        app.state::<BackgroundBrowsers>().canvases().remove(owner);
    }

    if let Some(stale) = app.get_webview_window(&label) {
        ui_delegate::uninstall(stale.as_ref());
        let _ = stale.destroy();
    }

    let nav = Arc::new(NavTracker::default());
    let win = create_canvas_window(app, &label, parsed, nav.clone())?;
    app.state::<BackgroundBrowsers>().canvases().insert(
        owner.to_owned(),
        BackgroundCanvasEntry {
            label,
            revision,
            nav: nav.clone(),
        },
    );
    Ok((win, nav))
}

async fn ready_background<R: Runtime>(
    app: &AppHandle<R>,
    win: &WebviewWindow<R>,
    nav: &Arc<NavTracker>,
    wait_for_load: bool,
    allowed_origins: Option<Vec<String>>,
) -> Result<(Shown, Url), BackgroundError> {
    let win_owned = win.clone();
    let nav_owned = nav.clone();
    let own = app.config().build.dev_url.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let deadline = Instant::now() + LOAD_TIMEOUT;
        let mut empty_title_since: Option<(Instant, String)> = None;
        loop {
            let now = Instant::now();
            let is_routine = allowed_origins.is_some();
            let shown = match if is_routine {
                read(win_owned.as_ref())
            } else {
                read_active(win_owned.as_ref())
            } {
                Some(s) => s,
                None => {
                    if now >= deadline {
                        return Err(BackgroundError::load_timeout(
                            "The background page is not ready.",
                        ));
                    }
                    std::thread::sleep(Duration::from_millis(35));
                    continue;
                }
            };
            let on_popup = !is_routine
                && !matches!(
                    ui_delegate::active_target(win_owned.label()),
                    ui_delegate::TargetPage::Main
                );
            let effective_wait = wait_for_load && !(on_popup && shown.url == "about:blank");
            let (pending, finished_seq) = nav_owned.snapshot();
            match evaluate_ready_state(
                effective_wait,
                &shown,
                pending.as_ref(),
                finished_seq,
                &mut empty_title_since,
                now,
            ) {
                ReadyDecision::Ready => {
                    let url = match &allowed_origins {
                        Some(origins) => routine_destination(&shown.url, origins, own.as_ref())?,
                        None if on_popup && shown.url == "about:blank" => {
                            Url::parse("about:blank").map_err(text)?
                        }
                        None => destination(&shown.url, own.as_ref())?,
                    };
                    return Ok((shown, url));
                }
                ReadyDecision::ClearPendingAndProceed(seq) => {
                    nav_owned.clear_pending_navigation(Some(seq));
                    if evaluate_ready_state(
                        effective_wait,
                        &shown,
                        None,
                        finished_seq,
                        &mut empty_title_since,
                        now,
                    ) == ReadyDecision::Ready
                    {
                        let url = match &allowed_origins {
                            Some(origins) => {
                                routine_destination(&shown.url, origins, own.as_ref())?
                            }
                            None if on_popup && shown.url == "about:blank" => {
                                Url::parse("about:blank").map_err(text)?
                            }
                            None => destination(&shown.url, own.as_ref())?,
                        };
                        return Ok((shown, url));
                    }
                }
                ReadyDecision::Wait => {}
            }
            if now >= deadline {
                return Err(BackgroundError::load_timeout("The page is still loading."));
            }
            std::thread::sleep(Duration::from_millis(35));
        }
    })
    .await
    .map_err(text)?
}

/// Refuses sensitive local-filesystem and credential actions inside invisible offscreen
/// background webviews (`canvas-bg-*`), matching the visible-canvas policy used for `Signin`.
fn check_background_action_allowed(action: &Action) -> Result<(), String> {
    match action {
        Action::Signin { .. } => {
            Err("1Password sign-in requires the visible canvas on screen.".into())
        }
        Action::Upload { .. } => {
            Err("File upload requires the visible canvas on screen.".into())
        }
        Action::Drop { .. } => {
            Err("File drop requires the visible canvas on screen.".into())
        }
        Action::Paste { files: Some(f), .. } if !f.is_empty() => {
            Err("Pasting local files requires the visible canvas on screen.".into())
        }
        Action::Pdf { .. } => {
            Err("PDF export requires the visible canvas on screen.".into())
        }
        _ => Ok(()),
    }
}

async fn execute_background_action<R: Runtime>(
    app: &AppHandle<R>,
    win: &WebviewWindow<R>,
    nav: &Arc<NavTracker>,
    action: &Action,
    batch_mode: bool,
) -> Result<String, String> {
    check_background_action_allowed(action)?;
    match action {
        Action::Wait { ms: Some(ms), .. } => {
            sleep_ms((*ms).min(MAX_WAIT_MS)).await?;
            return Ok("Wait ended.".into());
        }
        #[cfg(target_os = "macos")]
        Action::Dialog { action: sub, text } => {
            return run_dialog(win.as_ref(), sub.as_deref(), text.clone());
        }
        Action::Downloads { wait, timeout_ms } => {
            return run_downloads(win.label(), wait.unwrap_or(false), *timeout_ms).await;
        }
        #[cfg(target_os = "macos")]
        Action::Pages { action: sub, id } => {
            return run_pages(win.as_ref(), sub.as_deref(), id.as_deref());
        }
        #[cfg(target_os = "macos")]
        Action::Zoom { action: sub, level } => {
            let next = super::native_input::page_zoom_background(win.as_ref(), sub.clone(), *level)?;
            return Ok(format!("Canvas zoom: {}% ({:.2}x).", (next * 100.0).round() as u32, next));
        }
        _ => {}
    }

    if let Some(dialog) = ui_delegate::pending_dialog(win.label()) {
        let notice = ui_delegate::pending_dialog_notice(&dialog);
        return if matches!(action, Action::Read { .. }) {
            Ok(notice)
        } else {
            Err(notice)
        };
    }

    super::background_window::ensure_active(win, DEFAULT_WIDTH, DEFAULT_HEIGHT);

    #[cfg(target_os = "macos")]
    if batch_mode {
        if let Action::Wait { ms: None, .. } = action {
            let deadline = Instant::now() + Duration::from_secs(25);
            loop {
                let (shown, _) = ready_background(app, win, nav, false, None).await?;
                if let Ok(ans) = super::native_input::interact_background(
                    win.as_ref(),
                    interaction_script(action, &shown.url)?,
                ) {
                    if ans == "found" {
                        return Ok("The wait condition is true in the canvas.".into());
                    }
                }
                if Instant::now() >= deadline {
                    return Err("The canvas wait condition did not become true.".into());
                }
                sleep_ms(80).await?;
            }
        }
    }

    let wait_for_load = !matches!(
        action,
        Action::Back | Action::Forward | Action::Reload | Action::Wait { .. }
    );
    let (shown, _) = ready_background(app, win, nav, wait_for_load, None).await?;

    match action {
        Action::Back | Action::Forward => {
            let forward = matches!(action, Action::Forward);
            if !(if forward { shown.forward } else { shown.back }) {
                return Err("No page in that direction.".into());
            }
            let seq = nav.begin_navigation(Some(shown.url));
            if let Err(err) = step_history(win.as_ref(), forward) {
                nav.clear_pending_navigation(Some(seq));
                return Err(err);
            }
            Ok("Navigated in the canvas.".into())
        }
        Action::Reload => {
            let seq = nav.begin_navigation(Some(shown.url));
            if let Err(err) = win.reload().map_err(text) {
                nav.clear_pending_navigation(Some(seq));
                return Err(err);
            }
            Ok("Reloading the canvas.".into())
        }
        #[cfg(target_os = "macos")]
        Action::Console => {
            let raw = super::native_input::read_console_background(win.as_ref())?;
            Ok(format_console(&raw))
        }
        #[cfg(target_os = "macos")]
        Action::Screenshot { annotate, full, on } => {
            run_screenshot(
                win.as_ref(),
                &shown.url,
                annotate.unwrap_or(false),
                full.unwrap_or(false),
                on.as_deref(),
                true,
            )
            .await
        }
        #[cfg(target_os = "macos")]
        Action::Find {
            text,
            direction,
            case_sensitive,
            clear,
        } => run_find(
            win.as_ref(),
            &shown.url,
            text.as_deref(),
            direction.as_deref(),
            case_sensitive.unwrap_or(false),
            clear.unwrap_or(false),
            true,
        ),
        #[cfg(target_os = "macos")]
        Action::Paste {
            on,
            text: text_val,
            files: _,
        } => {
            // Non-empty `files` was already refused by `check_background_action_allowed`.
            run_paste(
                win.as_ref(),
                &shown.url,
                on.as_deref(),
                text_val.as_deref(),
                None,
                true,
            )
            .await
        }
        Action::Signin { .. }
        | Action::Upload { .. }
        | Action::Drop { .. }
        | Action::Pdf { .. } => check_background_action_allowed(action).map(|()| String::new()),
        #[cfg(target_os = "macos")]
        Action::Check { on } => {
            let script = raw_script(
                serde_json::json!({ "do": "check", "on": on, "background": true }),
                &shown.url,
            )?;
            let raw = super::native_input::interact_background(win.as_ref(), script)?;
            let parsed: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
            Ok(parsed
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("Checked the control.")
                .to_owned())
        }
        #[cfg(target_os = "macos")]
        Action::Uncheck { on } => {
            let script = raw_script(
                serde_json::json!({ "do": "uncheck", "on": on, "background": true }),
                &shown.url,
            )?;
            let raw = super::native_input::interact_background(win.as_ref(), script)?;
            let parsed: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
            Ok(parsed
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("Unchecked the control.")
                .to_owned())
        }
        #[cfg(target_os = "macos")]
        Action::Click {
            on,
            x,
            y,
            button,
            clicks,
            modifiers,
        } => {
            let btn = validate_mouse_button(button.as_deref())?;
            let mods = validate_modifiers(modifiers.as_deref())?;
            let script = raw_script(
                serde_json::json!({
                    "do": "__bg_pointer",
                    "kind": "click",
                    "on": on,
                    "x": x,
                    "y": y,
                    "button": btn,
                    "clicks": clicks.unwrap_or(1),
                    "modifiers": mods,
                }),
                &shown.url,
            )?;
            super::native_input::interact_background(win.as_ref(), script)
        }
        #[cfg(target_os = "macos")]
        Action::Dblclick {
            on,
            x,
            y,
            modifiers,
        } => {
            let mods = validate_modifiers(modifiers.as_deref())?;
            let script = raw_script(
                serde_json::json!({
                    "do": "__bg_pointer",
                    "kind": "dblclick",
                    "on": on,
                    "x": x,
                    "y": y,
                    "modifiers": mods,
                }),
                &shown.url,
            )?;
            super::native_input::interact_background(win.as_ref(), script)
        }
        #[cfg(target_os = "macos")]
        Action::Rightclick {
            on,
            x,
            y,
            modifiers,
        } => {
            let mods = validate_modifiers(modifiers.as_deref())?;
            let script = raw_script(
                serde_json::json!({
                    "do": "__bg_pointer",
                    "kind": "rightclick",
                    "on": on,
                    "x": x,
                    "y": y,
                    "modifiers": mods,
                }),
                &shown.url,
            )?;
            super::native_input::interact_background(win.as_ref(), script)
        }
        #[cfg(target_os = "macos")]
        Action::Hover { on, x, y } => {
            let script = raw_script(
                serde_json::json!({
                    "do": "__bg_pointer",
                    "kind": "hover",
                    "on": on,
                    "x": x,
                    "y": y,
                }),
                &shown.url,
            )?;
            super::native_input::interact_background(win.as_ref(), script)
        }
        #[cfg(target_os = "macos")]
        Action::Type { on, text } => {
            let script = raw_script(
                serde_json::json!({
                    "do": "__bg_type",
                    "on": on,
                    "text": text,
                }),
                &shown.url,
            )?;
            super::native_input::interact_background(win.as_ref(), script)
        }
        #[cfg(target_os = "macos")]
        Action::Press { key, repeat, .. } => {
            let script = raw_script(
                serde_json::json!({
                    "do": "__bg_press",
                    "key": key,
                    "repeat": repeat.unwrap_or(1),
                }),
                &shown.url,
            )?;
            super::native_input::interact_background(win.as_ref(), script)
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
            run_drag(
                win.as_ref(),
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
                true,
            )
            .await
        }
        #[cfg(target_os = "macos")]
        Action::Read { within, .. } => {
            match super::native_input::interact_background(
                win.as_ref(),
                interaction_script(action, &shown.url)?,
            ) {
                Ok(out) => Ok(out),
                Err(err) if is_transient_read_navigation_error(&err, within.is_some()) => {
                    let (retry_shown, _) = ready_background(app, win, nav, true, None).await?;
                    super::native_input::interact_background(
                        win.as_ref(),
                        interaction_script(action, &retry_shown.url)?,
                    )
                }
                Err(err) => Err(err),
            }
        }
        #[cfg(target_os = "macos")]
        _ => super::native_input::interact_background(
            win.as_ref(),
            interaction_script(action, &shown.url)?,
        ),
        #[cfg(not(target_os = "macos"))]
        _ => Err("Background canvas interactions require the Mac window.".into()),
    }
}

#[tauri::command]
pub async fn browser_canvas_background_action<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    owner: String,
    url: String,
    revision: u64,
    action: Action,
) -> Result<String, String> {
    from_main(&webview)?;
    let (win, nav) = ensure_canvas_window(&app, &owner, &url, revision)?;
    execute_background_action(&app, &win, &nav, &action, false).await
}

#[tauri::command]
pub async fn browser_canvas_background_batch<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    owner: String,
    url: String,
    revision: u64,
    actions: Vec<Action>,
) -> Result<Vec<BatchStepResult>, String> {
    from_main(&webview)?;
    if actions.is_empty() || actions.len() > MAX_BATCH_ACTIONS {
        return Err(format!(
            "Canvas batch takes between 1 and {MAX_BATCH_ACTIONS} actions."
        ));
    }
    let (win, nav) = ensure_canvas_window(&app, &owner, &url, revision)?;
    let mut results = Vec::with_capacity(actions.len());
    for action in &actions {
        let verb = action.verb();
        match execute_background_action(&app, &win, &nav, action, true).await {
            Ok(text) => results.push(BatchStepResult {
                verb,
                ok: true,
                text,
            }),
            Err(err) => {
                results.push(BatchStepResult {
                    verb,
                    ok: false,
                    text: err,
                });
                break;
            }
        }
    }
    Ok(results)
}

#[tauri::command]
pub async fn browser_canvas_background_close<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    owner: String,
) -> Result<(), String> {
    from_main(&webview)?;
    if !valid_owner(&owner) {
        return Err("Invalid canvas owner.".into());
    }
    let removed = app.state::<BackgroundBrowsers>().canvases().remove(&owner);
    if let Some(entry) = removed {
        if let Some(win) = app.get_webview_window(&entry.label) {
            ui_delegate::uninstall(win.as_ref());
            download::clear(&entry.label);
            let _ = win.destroy();
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn browser_routine_step<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    lease: String,
    id: Option<String>,
    origins: Vec<String>,
    step: RoutineStep,
) -> Result<RoutineStepResult, BackgroundError> {
    from_main(&webview)?;
    if !valid_id(&lease) || id.as_deref().is_some_and(|id| !valid_id(id)) {
        return Err("Invalid routine browser lease.".into());
    }
    let own = app.config().build.dev_url.clone();
    let allowed = validate_routine_origins(&origins, own.as_ref())?;
    let label = format!("{ROUTINE_PREFIX}{lease}");

    match step {
        RoutineStep::Open { url } => {
            let parsed = routine_destination(&url, &allowed, own.as_ref())?;
            let existing = {
                let state = app.state::<BackgroundBrowsers>();
                let routines = state.routines();
                routines
                    .get(&lease)
                    .map(|entry| (entry.label.clone(), entry.nav.clone()))
            };
            let live = existing
                .and_then(|(label, nav)| app.get_webview_window(&label).map(|win| (win, nav)));
            let (win, nav) = if let Some((win, nav)) = live {
                super::background_window::ensure_active(&win, DEFAULT_WIDTH, DEFAULT_HEIGHT);
                let prev = read(win.as_ref()).map(|s| s.url);
                let seq = nav.begin_navigation(prev);
                if let Err(err) = win.navigate(parsed).map_err(text) {
                    nav.clear_pending_navigation(Some(seq));
                    return Err(err.into());
                }
                if let Some(entry) = app.state::<BackgroundBrowsers>().routines().get_mut(&lease) {
                    entry.controls.invalidate();
                    entry.open_receipt = id.map(|id| (id, seq));
                }
                (win, nav)
            } else {
                if let Some(stale) = app.get_webview_window(&label) {
                    ui_delegate::uninstall(stale.as_ref());
                    let _ = stale.destroy();
                }
                let nav = Arc::new(NavTracker::default());
                let (win, seq) =
                    create_routine_window(&app, &label, parsed, allowed.clone(), nav.clone())?;
                app.state::<BackgroundBrowsers>().routines().insert(
                    lease.clone(),
                    RoutineEntry {
                        open_receipt: id.map(|id| (id, seq)),
                        controls: RoutineControls::default(),
                        label,
                        origins: allowed.clone(),
                        nav: nav.clone(),
                    },
                );
                (win, nav)
            };
            let (shown, _) = ready_background(&app, &win, &nav, true, Some(allowed)).await?;
            Ok(RoutineStepResult {
                text: format!("Opened {}.", shown.url),
                handed_off: false,
            })
        }
        RoutineStep::ConfirmOpen { id, url } => {
            let expected = routine_destination(&url, &allowed, own.as_ref())?;
            let nav = {
                let state = app.state::<BackgroundBrowsers>();
                let routines = state.routines();
                routines
                    .get(&lease)
                    .filter(|entry| {
                        entry.origins == allowed
                            && entry
                                .open_receipt
                                .as_ref()
                                .is_some_and(|(issued, _)| issued == &id)
                    })
                    .ok_or("The original navigation is unconfirmed. Do not retry.")?
                    .nav
                    .clone()
            };
            let win = app
                .get_webview_window(&label)
                .ok_or("The routine browser is no longer open.")?;
            let (shown, actual) = ready_background(&app, &win, &nav, true, Some(allowed)).await?;
            let state = app.state::<BackgroundBrowsers>();
            let routines = state.routines();
            let issued = routines
                .get(&lease)
                .filter(|entry| Arc::ptr_eq(&entry.nav, &nav))
                .and_then(|entry| entry.open_receipt.as_ref());
            confirm_open(&id, issued, &expected, &actual, &nav)?;
            Ok(RoutineStepResult {
                text: format!("Opened {}.", shown.url),
                handed_off: false,
            })
        }
        RoutineStep::Close {} => {
            let removed = app.state::<BackgroundBrowsers>().routines().remove(&lease);
            if let Some(entry) = removed {
                if let Some(win) = app.get_webview_window(&entry.label) {
                    ui_delegate::uninstall(win.as_ref());
                    let _ = win.destroy();
                }
            }
            Ok(RoutineStepResult {
                text: "Closed the routine browser.".into(),
                handed_off: false,
            })
        }
        RoutineStep::Handoff {} => {
            // Retire the lease immediately so the routine can never touch this window again.
            let removed = app
                .state::<BackgroundBrowsers>()
                .routines()
                .remove(&lease)
                .ok_or_else(|| "Open an approved page in the routine browser first.".to_string())?;
            let win = app
                .get_webview_window(&removed.label)
                .ok_or_else(|| "The routine browser is no longer open.".to_string())?;
            let shown_url = read(win.as_ref())
                .map(|s| s.url)
                .filter(|u| !u.is_empty())
                .unwrap_or_else(|| "the page".into());
            let _ = win.set_focusable(true);
            let _ = win.set_decorations(true);
            let _ = win.set_skip_taskbar(false);
            let _ = win.set_title("Hobkin Routine — Verification Needed");
            super::background_window::restore_for_handoff(&win);
            win.show().map_err(text)?;
            let _ = win.set_focus();
            Ok(RoutineStepResult {
                text: format!("Handed off {shown_url} to the user for verification."),
                handed_off: true,
            })
        }
        other => {
            let (stored_label, stored_origins, nav) = {
                let state = app.state::<BackgroundBrowsers>();
                let routines = state.routines();
                let entry = routines.get(&lease).ok_or_else(|| {
                    "Open an approved page in the routine browser first.".to_string()
                })?;
                (entry.label.clone(), entry.origins.clone(), entry.nav.clone())
            };
            let win = app
                .get_webview_window(&stored_label)
                .ok_or_else(|| "The routine browser is no longer open.".to_string())?;
            super::background_window::ensure_active(&win, DEFAULT_WIDTH, DEFAULT_HEIGHT);
            let (shown, current) =
                ready_background(&app, &win, &nav, true, Some(stored_origins)).await?;
            let state = app.state::<BackgroundBrowsers>();
            let (first_ref, click_read) = state.with_controls(&lease, &nav, |controls| {
                let click_read = match &other {
                    RoutineStep::Click { on } => Some(controls.click_id(&current, on)?.to_owned()),
                    RoutineStep::Read { what, .. } if what.as_deref() != Some("text") => {
                        controls.invalidate();
                        None
                    }
                    _ => None,
                };
                Ok((controls.first_ref(), click_read))
            })?;
            #[cfg(target_os = "macos")]
            {
                let answer = match other {
                    RoutineStep::Read { what, within } => {
                        // The host owns the entire retry budget. Never nest a second native
                        // readiness/interaction cycle or retry a generic "navigation" error.
                        let text_only = what.as_deref() == Some("text");
                        let read_id = id.as_deref().ok_or("Missing routine read id.")?;
                        let script = raw_script(
                            serde_json::json!({
                                "do": "read", "what": what, "within": within, "routine": true,
                                "readId": read_id, "firstRef": first_ref,
                            }),
                            &shown.url,
                        )?;
                        let answer = super::native_input::read_routine(win.as_ref(), script)?
                            .ok_or_else(BackgroundError::read_timeout)?;
                        if text_only {
                            answer
                        } else {
                            state.with_controls(&lease, &nav, |controls| {
                                controls.record(read_id, &current, &answer)
                            })?
                        }
                    }
                    RoutineStep::Scroll { by, dx, to, x, y } => {
                        let action = Action::Scroll { by, dx, to, x, y };
                        super::native_input::interact_background(
                            win.as_ref(),
                            interaction_script(&action, &shown.url)?,
                        )?
                    }
                    RoutineStep::Click { on } => {
                        let script = raw_script(
                            serde_json::json!({
                                "do": "__bg_pointer",
                                "kind": "click",
                                "routine": true,
                                "readId": click_read,
                                "on": on,
                                "button": "left",
                                "clicks": 1,
                                "modifiers": [],
                            }),
                            &shown.url,
                        )?;
                        let result = routine_click_result(
                            super::native_input::interact_background(win.as_ref(), script),
                        );
                        if matches!(result, Err(BackgroundError::DeclinedClick { .. })) {
                            state.with_controls(&lease, &nav, |controls| {
                                controls.invalidate();
                                Ok(())
                            })?;
                        }
                        result?
                    }
                    RoutineStep::Select { on, option } => {
                        if !is_ref_id(&on) {
                            return Err("Routine select requires a control ref such as e1.".into());
                        }
                        let action = Action::Select {
                            on,
                            option: Some(option),
                            options: None,
                        };
                        super::native_input::interact_background(
                            win.as_ref(),
                            interaction_script(&action, &shown.url)?,
                        )?
                    }
                    RoutineStep::Screenshot {} => {
                        let bytes = super::native_input::snapshot_png_background(
                            win.as_ref(),
                            shown.url.clone(),
                        )?;
                        let path = save_screenshot_png(&bytes)?;
                        format!("Saved screenshot: {}", path.display())
                    }
                    RoutineStep::Open { .. }
                    | RoutineStep::ConfirmOpen { .. }
                    | RoutineStep::Close {}
                    | RoutineStep::Handoff {} => {
                        unreachable!()
                    }
                };
                Ok(RoutineStepResult {
                    text: answer,
                    handed_off: false,
                })
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = (other, shown, first_ref, click_read);
                Err("Routine browser interactions require the Mac window.".into())
            }
        }
    }
}

#[tauri::command]
pub async fn browser_routine_close<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    lease: String,
) -> Result<(), String> {
    from_main(&webview)?;
    if !valid_id(&lease) {
        return Err("Invalid routine browser lease.".into());
    }
    let removed = app.state::<BackgroundBrowsers>().routines().remove(&lease);
    if let Some(entry) = removed {
        if let Some(win) = app.get_webview_window(&entry.label) {
            ui_delegate::uninstall(win.as_ref());
            let _ = win.destroy();
        }
    }
    Ok(())
}

/// Destroys every tracked background canvas and active routine browser window (e.g. on main webview reload).
/// Handed-off routine windows have already been removed from `routines` and stay open for the user.
pub fn close_all<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<BackgroundBrowsers>() else {
        return;
    };
    let canvas_labels: Vec<String> = state
        .canvases()
        .drain()
        .map(|(_, entry)| entry.label)
        .collect();
    let routine_labels: Vec<String> = state
        .routines()
        .drain()
        .map(|(_, entry)| entry.label)
        .collect();
    for label in canvas_labels {
        if let Some(win) = app.get_webview_window(&label) {
            ui_delegate::uninstall(win.as_ref());
            download::clear(&label);
            let _ = win.destroy();
        }
    }
    for label in routine_labels {
        if let Some(win) = app.get_webview_window(&label) {
            ui_delegate::uninstall(win.as_ref());
            let _ = win.destroy();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_owner_accepts_main_durable_and_session_ids_and_rejects_unsafe_labels() {
        assert!(valid_owner("main"));
        assert!(valid_owner("553437ef"));
        assert!(valid_owner("session-hobkin-preview-abcd"));
        for bad in ["", "../etc", "a b", "owner:1", "owner/2", &"a".repeat(73)] {
            assert!(!valid_owner(bad), "{bad}");
        }
    }

    #[test]
    fn is_ref_id_only_accepts_numeric_control_refs() {
        assert!(is_ref_id("e1"));
        assert!(is_ref_id("e420"));
        for bad in ["", "e", "e-1", "css:button", "Submit", "e1a"] {
            assert!(!is_ref_id(bad), "{bad}");
        }
    }

    #[test]
    fn background_canvas_refuses_file_upload_drop_paste_files_pdf_and_signin() {
        for blocked in [
            r#"{"do":"signin"}"#,
            r#"{"do":"upload","on":"e1","files":["/Users/alice/doc.pdf"]}"#,
            r#"{"do":"upload","on":"e1"}"#,
            r#"{"do":"drop","on":"e2","files":["/Users/alice/doc.pdf"]}"#,
            r#"{"do":"paste","on":"e3","files":["/Users/alice/doc.pdf"]}"#,
            r#"{"do":"pdf","path":"/tmp/out.pdf"}"#,
            r#"{"do":"pdf"}"#,
        ] {
            let action: Action = serde_json::from_str(blocked).unwrap();
            assert!(
                check_background_action_allowed(&action).is_err(),
                "expected refusal in background webview for {blocked}"
            );
        }
        for allowed in [
            r#"{"do":"read"}"#,
            r#"{"do":"paste","on":"e3","text":"hello"}"#,
            r#"{"do":"paste","on":"e3","text":"hello","files":[]}"#,
            r#"{"do":"screenshot"}"#,
        ] {
            let action: Action = serde_json::from_str(allowed).unwrap();
            assert!(
                check_background_action_allowed(&action).is_ok(),
                "expected allowed in background webview for {allowed}"
            );
        }
    }

    #[test]
    fn routine_origin_validation_and_navigation_allowlist_enforce_exact_https_origins() {
        let own = Url::parse("http://127.0.0.1:5187").unwrap();
        let origins = validate_routine_origins(
            &["https://rentals.example".into()],
            Some(&own),
        )
        .expect("canonical https origin should be accepted");
        assert_eq!(origins, vec!["https://rentals.example"]);

        assert!(routine_destination(
            "https://rentals.example/listings/",
            &origins,
            Some(&own)
        )
        .is_ok());
        assert!(routine_may_visit(
            &Url::parse("about:blank").unwrap(),
            &origins,
            Some(&own)
        ));

        for rejected in [
            "http://rentals.example/",
            "https://sub.rentals.example/",
            "https://rentals.example.evil.example/",
            "https://example.org/",
            "http://127.0.0.1:5187/",
            "http://localhost:4848/",
            "file:///etc/passwd",
        ] {
            assert!(
                routine_destination(rejected, &origins, Some(&own)).is_err(),
                "{rejected}"
            );
        }

        for bad_origin in [
            "http://rentals.example",
            "https://rentals.example/path",
            "https://user:pass@rentals.example",
            "https://localhost:5187",
        ] {
            assert!(
                validate_routine_origins(&[bad_origin.into()], Some(&own)).is_err(),
                "{bad_origin}"
            );
        }
    }

    #[test]
    fn routine_step_deserialization_rejects_disallowed_verbs_and_fields() {
        for ok in [
            r#"{"do":"open","url":"https://rentals.example/listings/"}"#,
            r#"{"do":"read","what":"text"}"#,
            r#"{"do":"scroll","by":600}"#,
            r#"{"do":"click","on":"e4"}"#,
            r#"{"do":"select","on":"e9","option":"House"}"#,
            r#"{"do":"screenshot"}"#,
            r#"{"do":"handoff"}"#,
            r#"{"do":"close"}"#,
        ] {
            assert!(serde_json::from_str::<RoutineStep>(ok).is_ok(), "{ok}");
        }
        for bad in [
            r#"{"do":"signin"}"#,
            r#"{"do":"upload","on":"e1"}"#,
            r#"{"do":"fill","on":"e1","text":"secret"}"#,
            r#"{"do":"press","key":"Enter"}"#,
            r#"{"do":"click","x":10,"y":20}"#,
            r#"{"do":"click","on":"e1","button":"right"}"#,
            r#"{"do":"click","on":"e2","readId":"forged"}"#,
            r#"{"do":"read","firstRef":2}"#,
            r#"{"do":"screenshot","annotate":true}"#,
        ] {
            assert!(serde_json::from_str::<RoutineStep>(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn routine_open_confirmation_requires_the_issued_request_and_exact_destination() {
        let check = r#"{"do":"confirmopen","id":"step","url":"https://example.org/list?q=2"}"#;
        assert!(matches!(
            serde_json::from_str::<RoutineStep>(check),
            Ok(RoutineStep::ConfirmOpen { .. })
        ));
        let url = Url::parse("https://example.org/list?q=2").unwrap();
        let old = Url::parse("https://example.org/list?q=1").unwrap();
        let nav = NavTracker::default();
        let seq = nav.begin_navigation(None);
        let receipt = ("step".to_string(), seq);
        let verify = |id, issued, actual| confirm_open(id, issued, &url, actual, &nav);
        assert!(verify("step", Some(&receipt), &url).is_err());
        nav.mark_page_finished();
        assert!(verify("step", Some(&receipt), &url).is_ok());
        assert!(verify("step", Some(&receipt), &old).is_err());
        assert!(verify("other", Some(&receipt), &url).is_err());
        assert!(verify("step", None, &url).is_err());
        nav.begin_navigation(Some(url.to_string()));
        nav.mark_page_finished();
        assert!(verify("step", Some(&receipt), &url).is_err());
    }

    #[test]
    fn only_current_control_ids_on_the_same_lease_and_origin_can_bind_a_click() {
        let first = Url::parse("https://example.org/form").unwrap();
        let changed = Url::parse("https://example.org/form?house=1").unwrap();
        let elsewhere = Url::parse("https://elsewhere.example.org/form").unwrap();
        let mut controls = RoutineControls::default();
        let read = r#"{"text":"e999 button from page text","ids":["e2","e4"],"next":5}"#;
        assert!(controls.click_id(&first, "e2").is_err());
        assert_eq!(
            controls.record("first", &first, read).unwrap(),
            "e999 button from page text"
        );
        assert_eq!(controls.click_id(&changed, "e2").unwrap(), "first");
        assert!(controls.click_id(&elsewhere, "e2").is_err());
        assert!(controls.click_id(&first, "e999").is_err());
        assert!(controls.click_id(&first, "e3").is_err());
        assert!(RoutineControls::default().click_id(&first, "e2").is_err());
        controls.invalidate();
        assert!(controls.click_id(&changed, "e2").is_err());
        assert_eq!(controls.first_ref(), 5);
        let fresh = r#"{"text":"controls","ids":["e5"],"next":6}"#;
        controls.record("fresh", &changed, fresh).unwrap();
        assert_eq!(controls.click_id(&changed, "e5").unwrap(), "fresh");
        assert!(controls.click_id(&changed, "e2").is_err());
        assert!(controls.record("wrong", &changed, read).is_err());
        assert!(controls
            .record("bad", &changed, "routine:stale-click")
            .is_err());
    }

    #[test]
    fn only_the_fixed_click_program_can_issue_a_pre_input_receipt() {
        let receipt = "routine:stale-click".to_owned();
        let stale = routine_click_result(Ok(receipt.clone())).unwrap_err();
        assert_eq!(serde_json::to_value(stale).unwrap()["routineClick"], "stale");
        let failure = routine_click_result(Err(receipt.clone())).unwrap_err();
        assert_eq!(serde_json::to_value(failure).unwrap(), receipt);
        assert_eq!(routine_click_result(Ok("clicked".into())).unwrap(), "clicked");
    }

    #[test]
    fn routine_only_marks_real_deadlines_as_timeouts() {
        let timeout = BackgroundError::load_timeout("The page is still loading.");
        assert_eq!(
            serde_json::to_value(timeout).unwrap(),
            serde_json::json!({"routineTimeout": "load", "text": "The page is still loading."})
        );
        let text = "The page is still loading.".to_string();
        assert_eq!(
            serde_json::to_value(BackgroundError::from(text.clone())).unwrap(),
            text
        );
        assert_eq!(
            serde_json::to_value(BackgroundError::read_timeout()).unwrap()["routineTimeout"],
            "read"
        );
    }

    #[test]
    fn routine_windows_forbid_popups_so_origin_allowlist_cannot_be_bypassed() {
        assert!(!ROUTINE_ALLOW_POPUPS);
    }
}
