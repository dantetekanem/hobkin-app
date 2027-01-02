use std::ffi::OsString;
use std::fs::{self, File};
use std::io::Write;
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, RunEvent, Wry, WindowEvent};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

mod app_nap;
mod backdrop;
mod browser;
mod bun_runtime;
#[cfg(target_os = "macos")]
mod composer_shortcut;
mod host_file;
mod login_path;
mod microphone;
mod notices;
mod screen_capture;
mod speech_updates;
mod updates;

// Only an open agent page registers a receiver. The native monitor can then route a real
// Control+X past a focused child webview without trusting keyboard messages from its page.
static AGENT_END_KEY: Mutex<Option<tauri::ipc::Channel<()>>> = Mutex::new(None);
// Main window registers a receiver so Control+Command+E toggles Voice Mode even when a child browser webview has focus.
static VOICE_TOGGLE_KEY: Mutex<Option<tauri::ipc::Channel<()>>> = Mutex::new(None);
static AUDIO_NOTE_KEY: Mutex<Option<tauri::ipc::Channel<()>>> = Mutex::new(None);
// Payload carries whether Shift was held (true = Shift+Ctrl+Cmd+V with screen capture; false = Ctrl+Cmd+V).
static AGENT_VOICE_KEY: Mutex<Option<tauri::ipc::Channel<bool>>> = Mutex::new(None);

#[tauri::command]
fn agent_end_key(webview: tauri::Webview, receiver: Option<tauri::ipc::JavaScriptChannelId>) -> Result<(), String> {
    browser::from_main(&webview)?;
    *AGENT_END_KEY.lock().unwrap_or_else(|e| e.into_inner()) = receiver.map(|id| id.channel_on(webview));
    Ok(())
}

#[tauri::command]
fn agent_voice_key(webview: tauri::Webview, receiver: Option<tauri::ipc::JavaScriptChannelId>) -> Result<(), String> {
    browser::from_main(&webview)?;
    *AGENT_VOICE_KEY.lock().unwrap_or_else(|e| e.into_inner()) = receiver.map(|id| id.channel_on(webview));
    Ok(())
}

#[tauri::command]
fn audio_note_key(webview: tauri::Webview, receiver: Option<tauri::ipc::JavaScriptChannelId>) -> Result<(), String> {
    browser::from_main(&webview)?;
    *AUDIO_NOTE_KEY.lock().unwrap_or_else(|e| e.into_inner()) = receiver.map(|id| id.channel_on(webview));
    Ok(())
}

#[tauri::command]
fn voice_toggle_key(webview: tauri::Webview, receiver: Option<tauri::ipc::JavaScriptChannelId>) -> Result<(), String> {
    browser::from_main(&webview)?;
    *VOICE_TOGGLE_KEY.lock().unwrap_or_else(|e| e.into_inner()) = receiver.map(|id| id.channel_on(webview));
    Ok(())
}

/// The main app window only. No OS-input or arbitrary window label is accepted.
#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum NativeWindowOp {
    Status, Show, Hide, Focus, Fullscreen, Minimize, Maximize,
}

#[derive(serde::Serialize)]
struct NativeWindowState {
    visible: bool,
    focused: bool,
    fullscreen: bool,
    minimized: bool,
    maximized: bool,
}

#[tauri::command]
async fn hobkin_window(webview: tauri::Webview, op: NativeWindowOp, enabled: Option<bool>) -> Result<NativeWindowState, String> {
    browser::from_main(&webview)?;
    if !cfg!(target_os = "macos") {
        return Err("Native macOS window controls are unavailable".into());
    }
    let window = webview.app_handle().get_window(browser::MAIN).ok_or("Main window unavailable")?;
    let error = |e: tauri::Error| e.to_string();
    match (op, enabled) {
        (NativeWindowOp::Status, None) => (),
        (NativeWindowOp::Hide, None) => window.hide().map_err(error)?,
        (NativeWindowOp::Show, None) => {
            window.unminimize().map_err(error)?;
            window.show().map_err(error)?;
        },
        (NativeWindowOp::Focus, None) => {
            window.unminimize().map_err(error)?;
            window.show().map_err(error)?;
            window.set_focus().map_err(error)?;
        },
        (NativeWindowOp::Fullscreen, Some(value)) => window.set_fullscreen(value).map_err(error)?,
        (NativeWindowOp::Minimize, None) => window.minimize().map_err(error)?,
        (NativeWindowOp::Maximize, None) => window.maximize().map_err(error)?,
        _ => return Err("Unsupported main window operation".into()),
    }
    Ok(NativeWindowState {
        visible: window.is_visible().map_err(error)?,
        focused: window.is_focused().map_err(error)?,
        fullscreen: window.is_fullscreen().map_err(error)?,
        minimized: window.is_minimized().map_err(error)?,
        maximized: window.is_maximized().map_err(error)?,
    })
}

/// The port a host started with `--dev` listens on. The development UI asks it for the host's address.
const DEV_PORT: u16 = 5188;
const DEV_UI_PORT: u16 = 5187;

/// The host this app started, if it started one. Hobkin runs inside it, with all its background work:
/// routines, checks, agents and memory, as in the terminal app.
struct Host(Mutex<Option<Child>>);

fn start_frame(focused: bool, id: &str, revision: &str) -> Result<String, String> {
    let uuid = |s: &str| {
        s.len() == 36 && s.bytes().enumerate().all(|(i, byte)| match i {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
    };
    if !focused || !uuid(id) || !uuid(revision) {
        return Err("Work confirmation is not current.".into());
    }
    Ok(format!("start:{id}:{revision}\n"))
}

/// Only the app's own focused webview can return a Start gesture to its child host.
/// The CLI shares the host's socket token, but not this pipe.
#[tauri::command]
fn approve_work_start(webview: tauri::Webview, id: String, revision: String) -> Result<(), String> {
    browser::from_main(&webview)?;
    let focused = webview.window().is_focused().map_err(|error| error.to_string())?;
    let frame = start_frame(focused, &id, &revision)?;
    write_host_frame(webview.app_handle(), &frame)
}

fn illustration_frame(focused: bool, id: &str, epoch: &str, submitted_at: u64, request: &str) -> Result<String, String> {
    // Reuse the native confirmation frame's strict identifier and focus check, but keep receipt kinds separate.
    start_frame(focused, id, epoch)?;
    if request.len() > 12_288 || !request.starts_with("/illustrate ") {
        return Err("Invalid blog illustration request.".into());
    }
    let body = serde_json::json!({ "id": id, "epoch": epoch, "submittedAt": submitted_at, "request": request });
    Ok(format!("illustrate:{body}\n"))
}

#[tauri::command]
fn launch_blog_illustration(webview: tauri::Webview, id: String, epoch: String, submitted_at: u64, request: String) -> Result<(), String> {
    browser::from_main(&webview)?;
    let url = webview.url().map_err(|error| error.to_string())?;
    let internal = matches!((url.scheme(), url.host_str(), url.port()), ("tauri", Some("localhost"), None));
    let development = cfg!(debug_assertions)
        && matches!((url.scheme(), url.host_str(), url.port()), ("http", Some("127.0.0.1"), Some(DEV_UI_PORT)));
    if !internal && !development {
        return Err("Only Hobkin’s own Chat can start an illustration.".into());
    }
    let focused = webview.window().is_focused().map_err(|error| error.to_string())?;
    let frame = illustration_frame(focused, &id, &epoch, submitted_at, &request)?;
    write_host_frame(webview.app_handle(), &frame)
}

fn write_host_frame<R: tauri::Runtime>(app: &AppHandle<R>, frame: &str) -> Result<(), String> {
    let host = app.state::<Host>();
    let mut child = host.0.lock().map_err(|_| "Hobkin host unavailable.")?;
    let pipe = child.as_mut().and_then(|child| child.stdin.as_mut()).ok_or("No app-owned Hobkin host.")?;
    pipe.write_all(frame.as_bytes()).map_err(|error| error.to_string())
}

/// The repository the app is built from. The host's code is there.
fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().map(PathBuf::from).unwrap_or_default()
}

/// A host already serves the UI: one started by hand, or by an earlier run of the app that did not stop it. In a
/// development build that is whatever listens on the development port, where the development UI looks. A release
/// build's host listens on a port of its own choosing, so there it is the one the home's `client/host.json` names,
/// while that process runs.
fn host_already_running() -> bool {
    if !cfg!(debug_assertions) {
        return home().is_some_and(|home| host_file::running(&home).is_some());
    }
    let address = SocketAddr::from(([127, 0, 0, 1], DEV_PORT));
    TcpStream::connect_timeout(&address, Duration::from_millis(300)).is_ok()
}

/// The host an earlier run of the app left behind, by its process id: the one its home's `client/host.json` names,
/// still running `host/src/main.ts`, with no parent any more. An app that is killed rather than quit never stops its
/// host, and the next start used to keep that host, with whatever code it had loaded when it began: hours of changes
/// to the host never took effect, however often the app was restarted. A host somebody runs by hand has its terminal
/// for a parent, and is not one of these.
fn leftover_host() -> Option<u32> {
    let pid = host_file::read(&home()?)?.pid;
    let (parent, command) = host_file::process(pid)?;
    (parent == 1 && command.contains("host/src/main.ts")).then_some(pid)
}

/// Stops a host this run did not start, as `stop_host` stops its own: SIGTERM, so Hobkin closes cleanly and frees its
/// home, and outright once it has had its time. It returns when no host serves the UI any more, or after a last short
/// wait.
fn stop_leftover(pid: u32) {
    let pid = pid.to_string();
    let gone = |within: Duration| {
        let deadline = Instant::now() + within;
        while Instant::now() < deadline {
            if !host_already_running() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        false
    };
    let _ = Command::new("/bin/kill").arg("-TERM").arg(&pid).status();
    if gone(Duration::from_secs(10)) {
        return;
    }
    let _ = Command::new("/bin/kill").arg("-KILL").arg(&pid).status();
    gone(Duration::from_secs(3));
}

/// A dev shell runs the worktree; the installed app runs only its own staged code and Bun.
fn host_place(app: &AppHandle) -> Option<(PathBuf, PathBuf)> {
    if cfg!(debug_assertions) {
        return Some((repo_root(), bun_runtime::development()?));
    }
    let resources = app.path().resource_dir().ok()?;
    Some((resources.join("app"), bun_runtime::bundled(&resources)?))
}

/// What the host is started with. A development build's host serves the development UI on its fixed port. A release
/// build's host never does: it listens on a port of its own, talks only to the app's own pages, and stops once the app
/// that started it (`parent`) has gone, so an app that is killed never leaves it holding the home.
fn host_arguments(release: bool, parent: u32, home: Option<&Path>) -> Vec<OsString> {
    let mut arguments: Vec<OsString> = vec!["host/src/main.ts".into()];
    if release {
        arguments.extend(["--live".into(), "--parent".into(), parent.to_string().into()]);
    } else {
        arguments.extend(["--dev".into(), "--live".into()]);
    }
    if let Some(home) = home {
        arguments.extend(["--home".into(), home.into()]);
    }
    arguments
}

/// The home the app opens: the user's own ~/.hobkin, the one the terminal app uses, so the app is Hobkin with all
/// its routines, work and memory. HOBKIN_CLIENT_HOME points it elsewhere, such as the repository's .dev-home.
/// Only one Hobkin holds a home at a time: while another process has it, the window says so and opens it once it is free.
fn home() -> Option<PathBuf> {
    std::env::var_os("HOBKIN_CLIENT_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".hobkin")))
}

/// Starts Hobkin's host for this app: live, so Hobkin answers with the user's own models through Pi.
/// What it prints goes to host.log in the app's log folder.
fn start_host(app: &AppHandle) -> Option<Child> {
    if host_already_running() {
        // A host an earlier run left behind is replaced, so starting the app always starts Hobkin's host anew.
        // One somebody runs by hand is used as it is.
        match leftover_host() {
            Some(pid) => stop_leftover(pid),
            None => return None,
        }
        if host_already_running() {
            return None;
        }
    }
    let mut log = app.path().app_log_dir().ok().and_then(|dir| {
        fs::create_dir_all(&dir).ok()?;
        File::create(dir.join("host.log")).ok()
    });
    let Some((code, bun)) = host_place(app) else {
        if let Some(file) = log.as_mut() {
            let _ = writeln!(file, "Hobkin cannot start: Bun {} is required.", bun_runtime::required());
        }
        return None;
    };
    let mut command = Command::new(&bun);
    command.stdin(Stdio::piped()).env("HOBKIN_WORK_START_PIPE", "1");
    command.current_dir(&code).args(host_arguments(!cfg!(debug_assertions), std::process::id(), home().as_deref()));
    if !cfg!(debug_assertions) {
        let host_path = login_path::for_host(bun.parent());
        if let Some(file) = log.as_mut() {
            let _ = writeln!(file, "{}", host_path.note());
        }
        command.env("PATH", host_path.path);
    }
    match log.as_ref().and_then(|file| Some((file.try_clone().ok()?, file.try_clone().ok()?))) {
        Some((out, err)) => {
            command.stdout(Stdio::from(out)).stderr(Stdio::from(err));
        }
        None => {
            command.stdout(Stdio::null()).stderr(Stdio::null());
        }
    }
    match command.spawn() {
        Ok(child) => Some(child),
        Err(error) => {
            if let Some(mut file) = log {
                let _ = writeln!(file, "Hobkin could not start {} in {}: {error}", bun.display(), code.display());
            }
            None
        }
    }
}

/// Starts the host again when the one this app started has ended by itself, as it does when the window asks it to
/// restart so it loads the code on disk (`host.restart`). The window stays open and connects to the new one. A host
/// the app stops when it quits has already been taken out of the state, so nothing is started then.
fn keep_host(app: tauri::AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(500));
        let state = app.state::<Host>();
        let mut host = state.0.lock().unwrap_or_else(|e| e.into_inner());
        let ended = match host.as_mut() {
            Some(child) => matches!(child.try_wait(), Ok(Some(_))),
            None => false,
        };
        if ended {
            *host = start_host(&app);
        }
    });
}

/// Grace window after SIGTERM before SIGKILL so the Bun host can cleanly reap all detached
/// agent process groups and release its home lock.
const STOP_HOST_GRACE: Duration = Duration::from_secs(12);

/// Stops the host the way it expects, with SIGTERM, so Hobkin closes cleanly and frees its home.
/// One that has not stopped after the grace window is stopped outright.
fn stop_host(child: &mut Child) {
    let _ = Command::new("/bin/kill").arg("-TERM").arg(child.id().to_string()).status();
    let deadline = Instant::now() + STOP_HOST_GRACE;
    while Instant::now() < deadline {
        if let Ok(Some(_)) = child.try_wait() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// The menu bar: the standard Mac menus as Tauri's default gives them, with an About item that says what Hobkin is,
/// who made it and where it lives, and carries the app's icon. The Mac's panel shows the name, version, copyright,
/// credits and icon; the other fields are for platforms that show them.
#[cfg(target_os = "macos")]
fn app_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let description = "Your next level Harness.";
    let about = AboutMetadata {
        name: Some("Hobkin".into()),
        version: Some(app.package_info().version.to_string()),
        authors: Some(vec!["Leonardo Pereira".into()]),
        comments: Some(description.into()),
        copyright: Some("© 2026 Leonardo Pereira".into()),
        website: Some("https://hobkin.dev".into()),
        website_label: Some("hobkin.dev".into()),
        credits: Some(format!("{description}\n\nhttps://hobkin.dev")),
        icon: Some(tauri::include_image!("icons/icon.png")),
        ..Default::default()
    };
    // Tauri's predefined Close item always binds ⌘W. Keep explicit menu commands without that shortcut.
    let file_close = MenuItem::with_id(app, "file-close-window", "Close", true, None::<&str>)?;
    let window_close = MenuItem::with_id(app, "window-close-window", "Close", true, None::<&str>)?;
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                "Hobkin",
                true,
                &[
                    &PredefinedMenuItem::about(app, None, Some(about))?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::services(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::hide(app, None)?,
                    &PredefinedMenuItem::hide_others(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::quit(app, None)?,
                ],
            )?,
            &Submenu::with_items(app, "File", true, &[&file_close])?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &PredefinedMenuItem::undo(app, None)?,
                    &PredefinedMenuItem::redo(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::cut(app, None)?,
                    &PredefinedMenuItem::copy(app, None)?,
                    &PredefinedMenuItem::paste(app, None)?,
                    &PredefinedMenuItem::select_all(app, None)?,
                ],
            )?,
            &Submenu::with_items(app, "View", true, &[&PredefinedMenuItem::fullscreen(app, None)?])?,
            &Submenu::with_items(
                app,
                "Window",
                true,
                &[
                    &PredefinedMenuItem::minimize(app, None)?,
                    &PredefinedMenuItem::maximize(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &window_close,
                ],
            )?,
            &Submenu::with_items(app, "Help", true, &[])?,
        ],
    )
}

#[cfg(not(target_os = "macos"))]
fn app_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    Menu::default(app)
}

/// Goes up with every move or resize of the window, so a drag is written once, when it rests.
static WINDOW_CHANGES: AtomicU64 = AtomicU64::new(0);
/// Whether a write of the window's place is already waiting for it to rest.
static WINDOW_SAVING: AtomicBool = AtomicBool::new(false);

/// Writes the window's size, position and maximized state once it has rested for a moment. The window-state plugin
/// writes them only when the app quits by itself, so a window that is killed (a development rebuild, Control+C in the
/// terminal, a crash) opened at its first size every time.
fn keep_window_place(app: &AppHandle) {
    WINDOW_CHANGES.fetch_add(1, Ordering::SeqCst);
    if WINDOW_SAVING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        loop {
            let seen = WINDOW_CHANGES.load(Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(400));
            if WINDOW_CHANGES.load(Ordering::SeqCst) == seen {
                break;
            }
        }
        // Cleared first: a change that lands now starts a write of its own, and this one reads the window as it is.
        WINDOW_SAVING.store(false, Ordering::SeqCst);
        let _ = app.save_window_state(StateFlags::all());
    });
}

pub fn run() {
    let app = tauri::Builder::default()
        .menu(|app| app_menu(app))
        .on_menu_event(|_app, _event| {
            #[cfg(target_os = "macos")]
            if matches!(_event.id().as_ref(), "file-close-window" | "window-close-window") {
                if let Some(window) = _app.get_focused_window() {
                    let _ = window.close();
                }
            }
        })
        // Reopens the main window at the size, position and maximized state it was last left in.
        // Background canvas and routine browser windows stay unmanaged so they never pop visible on create.
        .plugin(tauri_plugin_window_state::Builder::default().with_filter(|label| label == browser::MAIN).build())
        // The Mac's notifications for what needs the user (037-notifications).
        .plugin(tauri_plugin_notification::init())
        .manage(Host(Mutex::new(None)))
        .manage(app_nap::AppNapGuard::begin(
            "Hobkin background Canvas and routine browser dispatch",
        ))
        .manage(browser::Browser::default())
        .manage(browser::background::BackgroundBrowsers::default())
        .manage(updates::Updates::default())
        .manage(speech_updates::SpeechUpdates::default())
        .manage(Arc::new(screen_capture::ScreenCaptures::default()))
        // The window's own commands: what this shell offers, what is behind the page (052), notifications, the canvas's
        // browser (036-canvas-browser), where the host is, and updates. Each answers the main window's webview only.
        .invoke_handler(tauri::generate_handler![
            agent_end_key,
            agent_voice_key,
            voice_toggle_key,
            audio_note_key,
            hobkin_window,
            approve_work_start,
            launch_blog_illustration,
            browser::shell_features,
            backdrop::window_backdrop,
            browser::browser_open,
            browser::navigation::browser_canvas_action,
            browser::navigation::browser_canvas_batch,
            browser::navigation::browser_canvas_clear_visual,
            browser::navigation::browser_onepassword_list,
            browser::navigation::browser_onepassword_fill,
            browser::background::browser_canvas_background_action,
            browser::background::browser_canvas_background_batch,
            browser::background::browser_canvas_background_close,
            browser::background::browser_routine_step,
            browser::background::browser_routine_close,
            browser::browser_place,
            browser::browser_navigate,
            browser::browser_back,
            browser::browser_forward,
            browser::browser_reload,
            browser::browser_shown,
            browser::browser_close,
            browser::browser_zoom,
            browser::browser_find,
            microphone::microphone_permission,
            notices::notice_permission,
            notices::notice_send,
            host_file::host_address,
            screen_capture::screen_capture_permission,
            screen_capture::screen_capture_request_permission,
            screen_capture::screen_capture_start,
            screen_capture::screen_capture_pause,
            screen_capture::screen_capture_resume,
            screen_capture::screen_capture_status,
            screen_capture::screen_capture_finalize,
            screen_capture::screen_capture_release_draft,
            screen_capture::screen_capture_set_cleanup,
            screen_capture::screen_capture_cleanup_now,
            speech_updates::speech_capture,
            updates::update_status,
            updates::update_check,
            updates::update_choose,
            updates::update_restart,
        ])
        // A window that loads its page again no longer drives the browser it opened, so that browser goes.
        .on_page_load(|webview, payload| {
            if webview.label() == browser::MAIN && payload.event() == PageLoadEvent::Started {
                *AGENT_END_KEY.lock().unwrap_or_else(|e| e.into_inner()) = None;
                *AGENT_VOICE_KEY.lock().unwrap_or_else(|e| e.into_inner()) = None;
                *VOICE_TOGGLE_KEY.lock().unwrap_or_else(|e| e.into_inner()) = None;
                *AUDIO_NOTE_KEY.lock().unwrap_or_else(|e| e.into_inner()) = None;
                webview.state::<Arc<screen_capture::ScreenCaptures>>().page_changed();
                let app = webview.app_handle().clone();
                for id in webview.state::<speech_updates::SpeechUpdates>().page_changed() {
                    let _ = write_host_frame(&app, &format!("speech:end:{id}\n"));
                }
                tauri::async_runtime::spawn(async move { browser::close(&app) });
            }
        })
        .setup(|app| {
            // Opening the app starts Hobkin and its background work, as opening the terminal app does.
            let child = start_host(app.handle());
            *app.state::<Host>().0.lock().unwrap_or_else(|e| e.into_inner()) = child;
            keep_host(app.handle().clone());
            app.state::<Arc<screen_capture::ScreenCaptures>>().start_sweeper();
            notices::open_on_click(app.handle());
            updates::start(app.handle());
            // Escape in a page in the canvas's browser closes the canvas, though the page has the keys (040-canvas-board).
            browser::escape::watch(app.handle());
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                // The window starts transparent until the page reports its opacity.
                let _ = window.set_shadow(false);
                browser::focus_guard::install(&window);
                let _ = window.with_webview(|platform| {
                    // Tauri supplies the main WKWebView on the AppKit thread.
                    if let Some(view) = unsafe { platform.inner().cast::<objc2::runtime::AnyObject>().as_ref() } {
                        unsafe { composer_shortcut::install(view) };
                    }
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            // Closing the main window keeps Hobkin working in the background; secondary/handed-off windows close normally.
            WindowEvent::CloseRequested { api, .. } if window.label() == browser::MAIN => {
                let _ = window.hide();
                api.prevent_close();
            }
            // Where the main window is and how big is written as it changes, not only when the app quits.
            WindowEvent::Moved(_) | WindowEvent::Resized(_) if window.label() == browser::MAIN => keep_window_place(window.app_handle()),
            // The window in front means you are here: Hobkin's notifications leave Notification Center (037-notifications).
            WindowEvent::Focused(true) if window.label() == browser::MAIN => notices::clear_delivered(),
            _ => {}
        })
        .build(tauri::generate_context!());
    let app = match app {
        Ok(app) => app,
        Err(error) => {
            eprintln!("Hobkin could not start: {error}");
            return;
        }
    };

    app.run(|app, event| match event {
        // The Dock icon brings the window back. It is a window, not a webview window, while the canvas's browser is open in it.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            if let Some(window) = app.get_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
        RunEvent::Exit => {
            app.state::<Arc<screen_capture::ScreenCaptures>>().shutdown();
            app.state::<app_nap::AppNapGuard>().end();
            if let Some(mut child) = app.state::<Host>().0.lock().unwrap_or_else(|e| e.into_inner()).take() {
                stop_host(&mut child);
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(arguments: Vec<OsString>) -> Vec<String> {
        arguments.into_iter().map(|argument| argument.to_string_lossy().into_owned()).collect()
    }

    #[test]
    fn work_start_requires_focus_and_one_exact_frame() {
        let id = "1beaa132-1833-48ce-a655-0b66fd65cf82";
        let revision = "a0744bb7-504e-4a0d-94fe-c8804e5260d9";
        assert!(start_frame(false, id, revision).is_err());
        assert!(start_frame(true, id, "").is_err());
        assert!(start_frame(true, &id.replace('-', "\n"), revision).is_err());
        assert_eq!(start_frame(true, id, revision).unwrap(), format!("start:{id}:{revision}\n"));
    }

    #[test]
    fn native_illustration_requires_focus_and_keeps_multiline_brief_in_one_frame() {
        let id = "1beaa132-1833-48ce-a655-0b66fd65cf82";
        let epoch = "a0744bb7-504e-4a0d-94fe-c8804e5260d9";
        let request = "/illustrate /blog :: cover\nstart:a:b";
        assert!(illustration_frame(false, id, epoch, 42, request).is_err());
        assert!(illustration_frame(true, id, "other owner", 42, request).is_err());
        assert!(illustration_frame(true, id, epoch, 42, "start Antigravity").is_err());
        let framed = illustration_frame(true, id, epoch, 42, request).unwrap();
        assert_eq!(framed.lines().count(), 1);
        let body: serde_json::Value = serde_json::from_str(framed.strip_prefix("illustrate:").unwrap()).unwrap();
        assert_eq!(body["request"], request);
        assert_eq!(body["epoch"], epoch);
    }

    #[test]
    fn a_development_host_serves_the_development_ui_as_before() {
        let home = Path::new("/Users/someone/.hobkin");
        assert_eq!(words(host_arguments(false, 99, Some(home))), ["host/src/main.ts", "--dev", "--live", "--home", "/Users/someone/.hobkin"]);
    }

    #[test]
    fn a_release_host_never_serves_the_development_ui_and_follows_the_app() {
        let home = Path::new("/Users/someone/.hobkin");
        let release = words(host_arguments(true, 4242, Some(home)));
        assert_eq!(release, ["host/src/main.ts", "--live", "--parent", "4242", "--home", "/Users/someone/.hobkin"]);
        assert!(!release.iter().any(|word| word == "--dev"));
        assert_eq!(words(host_arguments(true, 4242, None)), ["host/src/main.ts", "--live", "--parent", "4242"]);
    }

    #[test]
    fn stop_host_grace_allows_bun_host_to_reap_children_before_sigkill() {
        assert_eq!(STOP_HOST_GRACE, Duration::from_secs(12));
    }
}
