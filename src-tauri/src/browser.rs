//! The canvas's browser (_specs/036-canvas-browser): one visible child webview, laid exactly over
//! the canvas panel's page area, so a site that refuses to be framed still loads. The window drives it with the
//! commands below and hears back what it shows (`canvas-browser:state`), an Escape pressed in its page
//! (`canvas-browser:key`, see `escape`), and the words the user comments on with the menu over a selection in its page
//! (`canvas-browser:comment`, see `selection`).
//!
//! A page in it is a stranger. No capability names its label, so it reaches none of Tauri's or the plugins' commands,
//! and every command here answers the main window's own webview only. It keeps its own cookies and storage, apart from
//! the app's. Only http and https pages load, with the canvas's rule, and never the app's own address.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{mpsc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::webview::{NewWindowResponse, PageLoadEvent, PermissionResponse, WebviewBuilder};
use tauri::{AppHandle, Emitter, EventTarget, LogicalPosition, LogicalSize, Manager, Rect, Runtime, Url, Webview, WebviewUrl};

/// What the browser's webviews are called, each with a number of its own. No capability names them.
const LABEL: &str = "canvas-browser";
/// The main window's webview: the only caller these commands answer.
pub const MAIN: &str = "main";
/// What the browser shows, sent to the main window's webview when it changes.
const SHOWN: &str = "canvas-browser:state";
/// The browser's own website data, apart from the app's (macOS 14 and later). Exactly 16 bytes.
pub(crate) const DATA_STORE: [u8; 16] = *b"hobkin.canvas.v1";
/// Safari-compatible user agent so OAuth/SSO providers do not reject the canvas as an embedded webview.
pub(crate) const SAFARI_USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15";
/// Captures console messages and uncaught errors in a bounded ring buffer exposed only via a hidden symbol.
pub(crate) const CONSOLE_CAPTURE_SCRIPT: &str = r#"(() => {
  const key = Symbol.for('__hobkin_console_v1');
  if (window[key]) return;
  const stringify = JSON.stringify;
  const entries = [];
  const format = (arg) => {
    if (typeof arg === 'string') return arg;
    if (arg instanceof Error) return arg.stack || arg.message || String(arg);
    try { return stringify(arg); } catch { return String(arg); }
  };
  const push = (type, args) => {
    const text = Array.prototype.map.call(args, format).join(' ').slice(0, 500);
    entries.push({ type, text });
    if (entries.length > 200) entries.shift();
  };
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    try {
      const orig = console[level];
      if (typeof orig === 'function') {
        console[level] = function(...args) {
          push(level, args);
          return orig.apply(this, args);
        };
      }
    } catch {}
  }
  window.addEventListener('error', (event) => {
    push('error', [event?.message || 'Uncaught error']);
  });
  window.addEventListener('unhandledrejection', (event) => {
    push('error', ['Unhandled rejection:', event?.reason]);
  });
  try {
    Object.defineProperty(window, key, {
      value: () => stringify(entries.slice(-100)),
      configurable: false,
      writable: false,
      enumerable: false,
    });
  } catch {}
})();"#;

/// Where the page area is, in the window's points from its top left.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// What the browser shows now.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Shown {
    url: String,
    title: String,
    loading: bool,
    back: bool,
    forward: bool,
}

/// Tracks an initiated navigation so `ready_canvas` never observes a stale pre-navigation document
/// before WebKit transitions `isLoading` to true.
#[derive(Debug, Clone)]
pub(crate) struct PendingNavigation {
    pub seq: u64,
    pub started_at: Instant,
    pub previous_url: Option<String>,
}

/// A webview survives an agent switch. Authority to drive it belongs only to the current mount.
#[derive(Clone, PartialEq)]
struct Mounted {
    label: String,
    scope: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct ScopedShown {
    #[serde(flatten)]
    shown: Shown,
    scope: Option<String>,
}

#[derive(Default)]
pub struct Browser {
    current: Mutex<Option<Mounted>>,
    made: AtomicU32,
    visible: AtomicBool,
    nav_seq: AtomicU64,
    page_finished_seq: AtomicU64,
    pending_nav: Mutex<Option<PendingNavigation>>,
}

impl Browser {
    fn current(&self) -> std::sync::MutexGuard<'_, Option<Mounted>> {
        self.current.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn is_current(&self, label: &str) -> bool {
        self.current().as_ref().is_some_and(|m| m.label == label)
    }

    fn controls(&self, label: &str, scope: &str) -> bool {
        self.current().as_ref().is_some_and(|m| m.label == label && m.scope.as_deref() == Some(scope))
    }

    fn detach(&self, label: &str) -> bool {
        let mut current = self.current();
        if !current.as_ref().is_some_and(|m| m.label == label) {
            return false;
        }
        self.visible.store(false, Ordering::Release);
        *current = None;
        self.clear_pending_navigation(None);
        true
    }

    fn pending_nav(&self) -> std::sync::MutexGuard<'_, Option<PendingNavigation>> {
        self.pending_nav.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn begin_navigation(&self, previous_url: Option<String>) -> u64 {
        let seq = self.nav_seq.fetch_add(1, Ordering::AcqRel) + 1;
        *self.pending_nav() = Some(PendingNavigation {
            seq,
            started_at: Instant::now(),
            previous_url,
        });
        seq
    }

    pub(crate) fn clear_pending_navigation(&self, up_to_seq: Option<u64>) {
        let mut slot = self.pending_nav();
        match (slot.as_ref(), up_to_seq) {
            (_, None) => *slot = None,
            (Some(pending), Some(seq)) if pending.seq <= seq => *slot = None,
            _ => {}
        }
    }

    pub(crate) fn mark_page_finished(&self) {
        let finished = self.nav_seq.load(Ordering::Acquire);
        self.page_finished_seq.fetch_max(finished, Ordering::AcqRel);
        self.clear_pending_navigation(Some(finished));
    }

    pub(crate) fn navigation_snapshot(&self) -> (Option<PendingNavigation>, u64) {
        let pending = self.pending_nav().clone();
        let finished = self.page_finished_seq.load(Ordering::Acquire);
        (pending, finished)
    }
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// Only the main window's own webview may drive the browser: never the page inside it.
pub fn from_main<R: Runtime>(caller: &Webview<R>) -> Result<(), String> {
    if caller.label() == MAIN {
        Ok(())
    } else {
        Err("Only Hobkin's window can do that.".into())
    }
}

/// A page address, by the canvas's rule (`canvasUrl` in shared/protocol/canvas.ts): http or https, with a host, and no
/// sign-in in it.
fn page(address: &str) -> Result<Url, String> {
    let url = Url::parse(address).map_err(|_| "That is not a web address.".to_string())?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err("The canvas shows only http and https pages.".into());
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err("That address has no host.".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("The canvas does not take an address with a sign-in in it.".into());
    }
    Ok(url)
}

fn is_loopback_host(host: &str) -> bool {
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    if lower == "localhost" || lower.ends_with(".localhost") {
        return true;
    }
    if let Ok(v4) = lower.parse::<std::net::Ipv4Addr>() {
        return v4.is_loopback() || v4.is_unspecified();
    }
    if let Some(inner) = lower.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
        if let Ok(v6) = inner.parse::<std::net::Ipv6Addr>() {
            return v6.is_loopback()
                || v6.is_unspecified()
                || v6
                    .to_ipv4_mapped()
                    .is_some_and(|v4| v4.is_loopback() || v4.is_unspecified());
        }
    }
    false
}

fn is_own_or_app_port(url: &Url, own: Option<&Url>) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let loopback = is_loopback_host(host);
    if loopback && matches!(url.port(), Some(5187 | 4848)) {
        return true;
    }
    if let Some(own) = own {
        if own.origin() == url.origin() {
            return true;
        }
        if loopback
            && own.host_str().is_some_and(is_loopback_host)
            && own.port_or_known_default() == url.port_or_known_default()
        {
            return true;
        }
    }
    false
}

/// Whether the browser may go somewhere: a page by the canvas's rule that is not the app's own address
/// or loopback app/control ports (`5187`, `4848`), or what a page uses inside itself (a blank frame,
/// data and blob addresses). Anything else is refused: files, the app's schemes.
pub(crate) fn may_visit(url: &Url, own: Option<&Url>) -> bool {
    match url.scheme() {
        "about" | "data" | "blob" => true,
        "http" | "https" => page(url.as_str()).is_ok() && !is_own_or_app_port(url, own),
        _ => false,
    }
}

fn bounds(area: Area) -> Rect {
    Rect {
        position: LogicalPosition::new(area.x.max(0.0), area.y.max(0.0)).into(),
        size: LogicalSize::new(area.width.max(1.0), area.height.max(1.0)).into(),
    }
}

fn browser<R: Runtime>(app: &AppHandle<R>) -> Option<Webview<R>> {
    let mounted = app.state::<Browser>().current().clone()?;
    app.get_webview(&mounted.label)
}

fn scoped_shown<R: Runtime>(app: &AppHandle<R>) -> Option<ScopedShown> {
    let state = app.state::<Browser>();
    let mounted = state.current().clone()?;
    let shown = read(&app.get_webview(&mounted.label)?)?;
    if state.current().as_ref() != Some(&mounted) {
        return None;
    }
    Some(ScopedShown { shown, scope: mounted.scope })
}

/// What the browser shows, read from WebKit on the main thread (always the main pane webview).
fn read<R: Runtime>(webview: &Webview<R>) -> Option<Shown> {
    let (tx, rx) = mpsc::channel();
    webview
        .with_webview(move |platform| {
            let _ = tx.send(shown_of(&platform, None));
        })
        .ok()?;
    rx.recv_timeout(Duration::from_secs(2)).ok()
}

/// What the active interaction target shows (the main pane, or the focused managed popup when active).
pub(crate) fn read_active<R: Runtime>(webview: &Webview<R>) -> Option<Shown> {
    let label = webview.label().to_owned();
    let (tx, rx) = mpsc::channel();
    webview
        .with_webview(move |platform| {
            let _ = tx.send(shown_of(&platform, Some(&label)));
        })
        .ok()?;
    rx.recv_timeout(Duration::from_secs(2)).ok()
}

#[cfg(target_os = "macos")]
fn shown_of(platform: &tauri::webview::PlatformWebview, active_label: Option<&str>) -> Shown {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    use std::ffi::{c_char, CStr};

    unsafe fn string(object: *mut AnyObject) -> String {
        if object.is_null() {
            return String::new();
        }
        let utf8: *const c_char = msg_send![object, UTF8String];
        if utf8.is_null() {
            String::new()
        } else {
            CStr::from_ptr(utf8).to_string_lossy().into_owned()
        }
    }

    // SAFETY: `inner` is the live WKWebView of this webview, and this runs on the main thread, as WebKit wants.
    // `active_wk_ptr` / `Retained::retain` retains the WKWebView across message sends.
    unsafe {
        let main_wk = platform.inner() as *const AnyObject;
        let Some(wk) = (match active_label {
            Some(label) => ui_delegate::active_wk_ptr(label, main_wk),
            None => objc2::rc::Retained::retain(main_wk as *mut AnyObject),
        }) else {
            return Shown::default();
        };
        let url: *mut AnyObject = msg_send![&*wk, URL];
        let address: *mut AnyObject = if url.is_null() { std::ptr::null_mut() } else { msg_send![url, absoluteString] };
        let title: *mut AnyObject = msg_send![&*wk, title];
        let loading: bool = msg_send![&*wk, isLoading];
        let back: bool = msg_send![&*wk, canGoBack];
        let forward: bool = msg_send![&*wk, canGoForward];
        Shown { url: string(address), title: string(title), loading, back, forward }
    }
}

#[cfg(not(target_os = "macos"))]
fn shown_of(_platform: &tauri::webview::PlatformWebview, _active_label: Option<&str>) -> Shown {
    Shown::default()
}

/// Tells the main window what the browser shows. From a thread of its own, since WebKit's callbacks come on the main
/// thread, where waiting for an answer from it would never end.
fn report<R: Runtime>(app: AppHandle<R>) {
    tauri::async_runtime::spawn(async move {
        if let Some(shown) = scoped_shown(&app) {
            let _ = app.emit_to(EventTarget::webview(MAIN), SHOWN, shown);
        }
    });
}

/// Back or forward, the way WebKit itself goes, so the page cannot stand in the way.
fn step<R: Runtime>(webview: &Webview<R>, forward: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use objc2::msg_send;
        use objc2::runtime::AnyObject;
        webview
            .with_webview(move |platform| {
                // SAFETY: the live WKWebView, on the main thread. goBack and goForward return a navigation or nil.
                unsafe {
                    let wk = &*(platform.inner() as *mut AnyObject);
                    let _: *mut AnyObject = if forward { msg_send![wk, goForward] } else { msg_send![wk, goBack] };
                }
            })
            .map_err(text)
    }
    #[cfg(not(target_os = "macos"))]
    {
        webview.eval(if forward { "history.forward()" } else { "history.back()" }).map_err(text)
    }
}

/// Which of the shell's own commands this build has. The window asks once, and without an answer it frames pages and
/// tells nothing, as before.
#[tauri::command]
pub fn shell_features<R: Runtime>(webview: Webview<R>) -> Result<serde_json::Value, String> {
    from_main(&webview)?;
    Ok(serde_json::json!({ "notices": true, "browser": true, "browserSessions": true, "backdrop": true, "onepassword": true }))
}

pub(crate) fn valid_id(id: &str) -> bool {
    id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

fn attach<R: Runtime>(app: &AppHandle<R>, child: &Webview<R>, scope: Option<String>, fresh: bool) {
    escape::keep(child);
    focus_guard::keep(child);
    selection::keep(child, app, fresh);
    if fresh {
        ui_delegate::install(child, false, true, app.config().build.dev_url.clone());
    }
    let state = app.state::<Browser>();
    *state.current() = Some(Mounted { label: child.label().to_owned(), scope });
    state.visible.store(true, Ordering::Release);
    report(app.clone());
}

/// A session names a document, not an address. Returning to it must not navigate WebKit.
#[tauri::command]
pub async fn browser_open<R: Runtime>(
    app: AppHandle<R>, webview: Webview<R>, url: String, area: Area, scope: Option<String>, session: Option<String>,
) -> Result<(), String> {
    from_main(&webview)?;
    let url = page(&url)?;
    if scope.as_deref().is_some_and(|id| !valid_id(id))
        || session.as_deref().is_some_and(|id| !valid_id(id) || scope.is_none())
    {
        return Err("Invalid canvas view.".into());
    }
    let scoped = scope.is_some();
    if let Some(id) = &session {
        // The window's serialized queue must have detached the previous pane first.
        if app.state::<Browser>().current().is_some() {
            return Err("Another canvas is still open.".into());
        }
        if let Some(child) = app.get_webview(&format!("{LABEL}-{id}")) {
            child.set_bounds(bounds(area)).map_err(text)?;
            child.show().map_err(text)?;
            attach(&app, &child, scope, false);
            return Ok(());
        }
    } else if scoped {
        close(&app);
    }
    if let Some(open) = browser(&app) {
        let previous = read(&open).map(|s| s.url);
        let seq = app.state::<Browser>().begin_navigation(previous);
        if let Err(err) = open.navigate(url).map_err(text) {
            app.state::<Browser>().clear_pending_navigation(Some(seq));
            return Err(err);
        }
        open.set_bounds(bounds(area)).map_err(text)?;
        return open.show().map_err(text);
    }
    let own = app.config().build.dev_url.clone();
    let own_new = own.clone();
    let (on_load, on_title, on_new) = (app.clone(), app.clone(), app.clone());
    let label = match session.or_else(|| scope.clone()) {
        Some(id) => format!("{LABEL}-{id}"),
        None => format!("{LABEL}-{}", app.state::<Browser>().made.fetch_add(1, Ordering::Relaxed) + 1),
    };
    let source = label.clone();
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(url))
        .focused(false)
        .disable_drag_drop_handler()
        .user_agent(SAFARI_USER_AGENT)
        .initialization_script(CONSOLE_CAPTURE_SCRIPT)
        .profile_identifier(DATA_STORE)
        .on_navigation(move |next| may_visit(next, own.as_ref()))
        // A link that would open a window opens here instead, when it is a page the browser may show.
        .on_new_window(move |next, _features| {
            if may_visit(&next, own_new.as_ref()) {
                let app = on_new.clone();
                let source = source.clone();
                tauri::async_runtime::spawn(async move {
                    // A background page must never open its popup in the foreground agent.
                    if let Some(open) = browser(&app).filter(|v| v.label() == source) {
                        let previous = read(&open).map(|s| s.url);
                        if !app.state::<Browser>().is_current(&source) { return; }
                        let seq = app.state::<Browser>().begin_navigation(previous);
                        if open.navigate(next).is_err() {
                            app.state::<Browser>().clear_pending_navigation(Some(seq));
                        }
                    }
                });
            }
            NewWindowResponse::Deny
        })
        .on_page_load(move |view, payload| {
            if !on_load.state::<Browser>().is_current(view.label()) { return; }
            match payload.event() {
                // A new page has no menu over a selection, so Escape there is the window's again.
                PageLoadEvent::Started => selection::menu_gone(),
                PageLoadEvent::Finished => on_load.state::<Browser>().mark_page_finished(),
            }
            report(on_load.clone());
        })
        .on_document_title_changed(move |view, _| {
            if on_title.state::<Browser>().is_current(view.label()) {
                report(on_title.clone());
            }
        })
        // Device permissions stay off. A parked page cannot start a download for another conversation.
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .on_download(|view, event| {
            view.state::<Browser>().is_current(view.label()) && download::allow(&view, event)
        });
    let (x, y) = (area.x.max(0.0), area.y.max(0.0));
    let nav_seq = app.state::<Browser>().begin_navigation(None);
    let child = match webview
        .window()
        .add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(area.width.max(1.0), area.height.max(1.0)))
        .map_err(text)
    {
        Ok(child) => child,
        Err(err) => {
            app.state::<Browser>().clear_pending_navigation(Some(nav_seq));
            return Err(err);
        }
    };
    attach(&app, &child, scope, true);
    Ok(())
}

/// Lays the browser over the area, or hides it with none: a native view draws over everything in the window.
#[tauri::command]
pub async fn browser_place<R: Runtime>(app: AppHandle<R>, webview: Webview<R>, area: Option<Area>) -> Result<(), String> {
    from_main(&webview)?;
    let Some(open) = browser(&app) else { return Ok(()) };
    app.state::<Browser>().visible.store(area.is_some(), Ordering::Release);
    match area {
        Some(area) => {
            open.set_bounds(bounds(area)).map_err(text)?;
            open.show().map_err(text)
        }
        None => open.hide().map_err(text),
    }
}

#[tauri::command]
pub async fn browser_navigate<R: Runtime>(app: AppHandle<R>, webview: Webview<R>, url: String) -> Result<(), String> {
    from_main(&webview)?;
    let url = page(&url)?;
    match browser(&app) {
        Some(open) => {
            let previous = read(&open).map(|s| s.url);
            let seq = app.state::<Browser>().begin_navigation(previous);
            if let Err(err) = open.navigate(url).map_err(text) {
                app.state::<Browser>().clear_pending_navigation(Some(seq));
                return Err(err);
            }
            Ok(())
        }
        None => Ok(()),
    }
}

#[tauri::command]
pub async fn browser_back<R: Runtime>(app: AppHandle<R>, webview: Webview<R>) -> Result<(), String> {
    from_main(&webview)?;
    if let Some(open) = browser(&app) {
        let previous = read(&open).map(|s| s.url);
        let seq = app.state::<Browser>().begin_navigation(previous);
        if let Err(err) = step(&open, false) {
            app.state::<Browser>().clear_pending_navigation(Some(seq));
            return Err(err);
        }
        report(app);
    }
    Ok(())
}

#[tauri::command]
pub async fn browser_forward<R: Runtime>(app: AppHandle<R>, webview: Webview<R>) -> Result<(), String> {
    from_main(&webview)?;
    if let Some(open) = browser(&app) {
        let previous = read(&open).map(|s| s.url);
        let seq = app.state::<Browser>().begin_navigation(previous);
        if let Err(err) = step(&open, true) {
            app.state::<Browser>().clear_pending_navigation(Some(seq));
            return Err(err);
        }
        report(app);
    }
    Ok(())
}

#[tauri::command]
pub async fn browser_reload<R: Runtime>(app: AppHandle<R>, webview: Webview<R>) -> Result<(), String> {
    from_main(&webview)?;
    match browser(&app) {
        Some(open) => {
            let previous = read(&open).map(|s| s.url);
            let seq = app.state::<Browser>().begin_navigation(previous);
            if let Err(err) = open.reload().map_err(text) {
                app.state::<Browser>().clear_pending_navigation(Some(seq));
                return Err(err);
            }
            Ok(())
        }
        None => Ok(()),
    }
}

/// What the browser shows now, or nothing when it is not open.
#[tauri::command]
pub async fn browser_shown<R: Runtime>(app: AppHandle<R>, webview: Webview<R>) -> Result<Option<ScopedShown>, String> {
    from_main(&webview)?;
    Ok(scoped_shown(&app))
}

#[tauri::command]
pub async fn browser_close<R: Runtime>(
    app: AppHandle<R>, webview: Webview<R>, session: Option<String>, park: Option<bool>,
) -> Result<(), String> {
    from_main(&webview)?;
    let Some(id) = session else {
        close(&app);
        return Ok(());
    };
    if !valid_id(&id) { return Err("Invalid canvas view.".into()); }
    release(&app, &format!("{LABEL}-{id}"), park.unwrap_or(false))
}

#[tauri::command]
pub async fn browser_zoom<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    action: Option<String>,
    level: Option<f64>,
) -> Result<f64, String> {
    from_main(&webview)?;
    #[cfg(target_os = "macos")]
    {
        let Some(open) = browser(&app) else {
            return Err("No canvas browser is open.".into());
        };
        native_input::page_zoom(&open, action, level)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, action, level);
        Err("Browser zoom requires the Mac window.".into())
    }
}

#[tauri::command]
pub async fn browser_find<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    text: Option<String>,
    backwards: Option<bool>,
    case_sensitive: Option<bool>,
    clear: Option<bool>,
) -> Result<serde_json::Value, String> {
    from_main(&webview)?;
    #[cfg(target_os = "macos")]
    {
        let Some(open) = browser(&app) else {
            return Err("No canvas browser is open.".into());
        };
        let shown = read_active(&open).ok_or_else(|| "The page is not ready.".to_string())?;
        if clear.unwrap_or(false) {
            let script = navigation::raw_script(
                serde_json::json!({ "do": "__find_count", "clear": true }),
                &shown.url,
            )?;
            let _ = native_input::interact(&open, script);
            return Ok(serde_json::json!({ "found": false, "count": 0 }));
        }
        let query = text.unwrap_or_default();
        if query.is_empty() {
            return Err("Enter text to find.".into());
        }
        let found = native_input::find_native(
            &open,
            query.clone(),
            backwards.unwrap_or(false),
            case_sensitive.unwrap_or(false),
        )?;
        let count_script = navigation::raw_script(
            serde_json::json!({
                "do": "__find_count",
                "text": query,
                "caseSensitive": case_sensitive.unwrap_or(false),
            }),
            &shown.url,
        )?;
        let count_json = native_input::interact(&open, count_script).unwrap_or_else(|_| "{}".into());
        let parsed: serde_json::Value = serde_json::from_str(&count_json).unwrap_or_default();
        Ok(serde_json::json!({
            "found": found,
            "count": parsed.get("count").and_then(|v| v.as_u64()).unwrap_or(0),
            "snippet": parsed.get("snippet").and_then(|v| v.as_str()).unwrap_or(""),
        }))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, text, backwards, case_sensitive, clear);
        Err("Find in page requires the Mac window.".into())
    }
}

pub mod background;
mod background_window;
pub mod download;
pub mod files;
pub mod focus_guard;
pub mod navigation;
pub mod onepassword;
#[cfg(target_os = "macos")]
mod native_input;
pub mod selection;
pub mod ui_delegate;
/// Disconnect keyboard, selection and automation before hiding a live page. Closing a parked
/// page must not change the foreground agent's focus, menu or pending navigation.
fn release<R: Runtime>(app: &AppHandle<R>, label: &str, park: bool) -> Result<(), String> {
    let active = app.state::<Browser>().detach(label);
    let Some(open) = app.get_webview(label) else { return Ok(()) };
    if active {
        escape::let_go(&open);
        focus_guard::let_go(&open);
        selection::let_go(&open, park);
    }
    if park && open.hide().is_ok() { return Ok(()); }
    ui_delegate::uninstall(&open);
    download::clear(label);
    open.close().map_err(text)
}

/// A reload of the main webview ends every session, including the ones without a pane.
pub fn close<R: Runtime>(app: &AppHandle<R>) {
    for label in app.webviews().keys().filter(|name| name.starts_with("canvas-browser-")) {
        let _ = release(app, label, false);
    }
    background::close_all(app);
}

/// Escape in a page in the browser (_specs/040-canvas-board). While a page has the keyboard its keys go to WebKit, and
/// the window never hears them. So the shell watches each key that comes down in the app, and tells the main window's
/// webview when Escape comes while the browser's view has the keyboard. The page still gets the key: the shell only
/// looks at it. What it looks at is AppKit's own (the key, the key window, the view with the keyboard), never the page.
#[cfg(target_os = "macos")]
pub mod escape {
    use std::cell::Cell;
    use std::ptr;

    use objc2::msg_send;
    use objc2::rc::{Retained, Weak};
    use objc2::runtime::{AnyClass, AnyObject};
    use tauri::{AppHandle, Emitter, EventTarget, Runtime, Webview};

    use super::MAIN;

    /// Escape pressed in the browser's page, for the main window's webview.
    const KEY: &str = "canvas-browser:key";
    /// NSEventTypeKeyDown. The monitor's mask is its bit.
    const KEY_DOWN: usize = 10;
    /// The Escape key's code (kVK_Escape), the same on every keyboard layout.
    const ESCAPE: u16 = 53;

    /// The browser's view while it is open, and the window it opened in.
    struct Kept {
        /// Weak: it never keeps a closed view alive, and it reads as nothing once WebKit has freed the view, so the
        /// monitor never reaches a view that is gone.
        view: Weak<AnyObject>,
        /// Only compared with the key window, never sent anything, so it needs no hold on the window.
        window: *const AnyObject,
    }

    thread_local! {
        /// Only the main thread uses it: WebKit hands the view over there, AppKit calls the monitor there, and WebKit
        /// frees the view there, so it needs no lock. A Cell rather than a RefCell, so nothing here can panic inside
        /// AppKit's calls.
        static KEPT: Cell<Option<Kept>> = const { Cell::new(None) };
    }

    /// Whether a key that came down is one the window hears of: Escape, once a press. A held key's repeats are the same
    /// press. While the menu over a selection in the page shows, Escape is the menu's: the page hides it, and the window
    /// hears the next one (`selection`).
    pub(super) fn tells_window(code: u16, repeat: bool, menu_shown: bool) -> bool {
        code == ESCAPE && !repeat && !menu_shown
    }

    /// Watches each key that comes down in the app, from setup on. AppKit keeps the monitor, and the block in it, until
    /// it is removed, which it never is.
    pub fn watch<R: Runtime>(app: &AppHandle<R>) {
        let Some(events) = AnyClass::get(c"NSEvent") else { return };
        let app = app.clone();
        let handle = move |event: *mut AnyObject| {
            // SAFETY: AppKit calls the monitor on the main thread, with the key-down event it is about to send.
            if unsafe { escape_in_page(event) } {
                // From a task of its own, as `report` is, so none of Tauri's work runs inside AppKit's sending of a key.
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = app.emit_to(EventTarget::webview(MAIN), KEY, serde_json::json!({ "key": "Escape" }));
                });
            }
            // The same event, untouched, so the page still gets its Escape.
            event
        };
        let mask: u64 = 1 << KEY_DOWN;
        // SAFETY: setup runs on the main thread. The method takes an NSEventMask and a block from an event to an event,
        // and copies the block to keep it.
        unsafe {
            let monitor = super::focus_guard::user_input_monitor(handle);
            let _: *mut AnyObject = msg_send![events, addLocalMonitorForEventsMatchingMask: mask, handler: &*monitor];
        }
    }

    /// Whether the event is an Escape pressed while a page in the browser has the keyboard.
    ///
    /// # Safety
    ///
    /// On the main thread, with `event` a live event or null.
    unsafe fn escape_in_page(event: *mut AnyObject) -> bool {
        // Each answer is looked at before it is asked anything: a debug build stops on a message to nil, and a message a
        // class does not have raises.
        let Some(event) = event.as_ref() else { return false };
        // The mask lets only key-down events through. The kind is asked anyway, since another kind has no key code.
        let kind: usize = msg_send![event, type];
        if kind != KEY_DOWN {
            return false;
        }
        let code: u16 = msg_send![event, keyCode];
        let repeat: bool = msg_send![event, isARepeat];
        if !tells_window(code, repeat, super::selection::menu_shown()) {
            return false;
        }
        let Some((view, opened_in)) = kept() else { return false };
        let (Some(app_class), Some(view_class)) = (AnyClass::get(c"NSApplication"), AnyClass::get(c"NSView")) else {
            return false;
        };
        let app: *mut AnyObject = msg_send![app_class, sharedApplication];
        let Some(app) = app.as_ref() else { return false };
        let window: *mut AnyObject = msg_send![app, keyWindow];
        // Only in the window the browser opened in. A page's fullscreen, a video's, is a window of WebKit's own, and
        // there Escape is how the page leaves it.
        if !ptr::eq(window, opened_in) {
            return false;
        }
        let Some(window) = window.as_ref() else { return false };
        let responder: *mut AnyObject = msg_send![window, firstResponder];
        let Some(responder) = responder.as_ref() else { return false };
        // The window itself can have the keyboard, and only a view has a place among views.
        let is_view: bool = msg_send![responder, isKindOfClass: view_class];
        if !is_view {
            return false;
        }
        // The browser's view itself counts as inside it.
        msg_send![responder, isDescendantOf: &*view]
    }

    /// The browser's view, held for as long as it is looked at, and the window it opened in. None when no browser is
    /// open.
    fn kept() -> Option<(Retained<AnyObject>, *const AnyObject)> {
        KEPT.try_with(|kept| {
            let held = kept.take();
            let found = held.as_ref().and_then(|held| Some((held.view.load()?, held.window)));
            kept.set(held);
            found
        })
        .ok()
        .flatten()
    }

    /// Keeps the browser's view and its window. Tauri runs this on the main thread, and the view is already there:
    /// `add_child` returns once it is made.
    pub fn keep<R: Runtime>(webview: &Webview<R>) {
        let _ = webview.with_webview(|platform| {
            let window = platform.ns_window() as *const AnyObject;
            // SAFETY: `inner` is this webview's live WKWebView, handed over on the main thread.
            let Some(view) = (unsafe { (platform.inner() as *const AnyObject).as_ref() }) else { return };
            let _ = KEPT.try_with(|kept| kept.set(Some(Kept { view: Weak::new(view), window })));
        });
    }

    /// Lets the browser's view go as the browser closes. Tauri runs this on the main thread before the close, which is
    /// sent after it. A newer browser's view stays.
    pub fn let_go<R: Runtime>(webview: &Webview<R>) {
        let _ = webview.with_webview(|platform| {
            let closing = platform.inner() as *const AnyObject;
            let _ = KEPT.try_with(|kept| {
                let held = kept.take();
                if held.as_ref().and_then(|held| held.view.load()).is_some_and(|view| !ptr::eq(&*view, closing)) {
                    kept.set(held);
                }
            });
        });
    }
}

/// Elsewhere a page's keys stay its own.
#[cfg(not(target_os = "macos"))]
pub mod escape {
    use tauri::{AppHandle, Runtime, Webview};

    pub fn watch<R: Runtime>(_app: &AppHandle<R>) {}
    pub fn keep<R: Runtime>(_webview: &Webview<R>) {}
    pub fn let_go<R: Runtime>(_webview: &Webview<R>) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_parked_document_has_no_authority_and_resuming_requires_the_new_scope() {
        let state = Browser::default();
        let mount = |name: &str, scope: &str| Mounted { label: name.into(), scope: Some(scope.into()) };
        *state.current() = Some(mount("a", "first"));
        assert!(state.controls("a", "first"));
        assert!(state.detach("a"));
        assert!(!state.controls("a", "first"));

        *state.current() = Some(mount("b", "second"));
        assert!(!state.detach("a"));
        assert!(!state.controls("a", "second"));
        assert!(state.controls("b", "second"));

        assert!(state.detach("b"));
        *state.current() = Some(mount("a", "third"));
        assert!(!state.controls("a", "first"));
        assert!(state.controls("a", "third"));
    }

    #[test]
    fn only_web_pages_by_the_canvas_rule_open() {
        assert!(page("https://example.com/a").is_ok());
        assert!(page("http://localhost:5173/").is_ok());
        for refused in ["file:///etc/passwd", "javascript:alert(1)", "tauri://localhost", "https://user:pw@example.com/", "not an address"] {
            assert!(page(refused).is_err(), "{refused}");
        }
    }

    #[test]
    fn the_browser_goes_to_pages_and_what_they_use_but_never_the_app_itself() {
        let own = Url::parse("http://127.0.0.1:5187").unwrap();
        let visit = |address: &str| may_visit(&Url::parse(address).unwrap(), Some(&own));
        assert!(visit("https://example.com/"));
        assert!(visit("http://127.0.0.1:3000/"));
        assert!(visit("http://localhost:3000/"));
        assert!(visit("about:blank"));
        assert!(visit("data:text/html,hi"));
        for blocked in [
            "http://127.0.0.1:5187/",
            "http://localhost:5187/",
            "http://localhost.:5187/",
            "http://0.0.0.0:5187/",
            "http://[::1]:5187/",
            "http://[::]:5187/",
            "http://[::ffff:127.0.0.1]:5187/",
            "http://[::ffff:0.0.0.0]:5187/",
            "http://127.0.0.1:4848/",
            "http://localhost:4848/",
            "http://0.0.0.0:4848/",
            "http://[::1]:4848/",
            "http://[::]:4848/",
            "http://[::ffff:127.0.0.1]:4848/",
            "file:///etc/passwd",
            "tauri://localhost/",
        ] {
            assert!(!visit(blocked), "{blocked} must be refused");
            // Loopback app/control ports 5187 and 4848 must be blocked even when `own` is None.
            assert!(
                !may_visit(&Url::parse(blocked).unwrap(), None),
                "{blocked} must be refused without own"
            );
        }

        // Loopback/unspecified aliases on a custom `own` port are also refused.
        let custom_own = Url::parse("http://127.0.0.1:9999").unwrap();
        for alias in [
            "http://localhost:9999/",
            "http://0.0.0.0:9999/",
            "http://[::1]:9999/",
            "http://[::]:9999/",
            "http://[::ffff:127.0.0.1]:9999/",
        ] {
            assert!(
                !may_visit(&Url::parse(alias).unwrap(), Some(&custom_own)),
                "{alias} must be refused for custom own"
            );
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_window_hears_of_escape_once_a_press_and_of_no_other_key() {
        use super::escape::tells_window;
        assert!(tells_window(53, false, false));
        assert!(!tells_window(53, true, false), "a held Escape's repeats");
        // Return, Tab, Space and A.
        for other in [36, 48, 49, 0] {
            assert!(!tells_window(other, false, false), "{other}");
        }
    }
}
