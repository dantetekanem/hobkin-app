//! Bounded interactions in the same native page the user sees. Only the main webview may call these commands.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, Url, Webview};

use super::onepassword::{self, LoginCandidate};
use super::{browser, from_main, page, read, step, text, Browser, Ordering, Shown, LABEL};

static SHOT_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_BATCH_ACTIONS: usize = 50;
const MAX_WAIT_MS: u64 = 60_000;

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
    fn verb(&self) -> &'static str {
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

fn destination(address: &str, own: Option<&Url>) -> Result<Url, String> {
    let url = page(address)?;
    if matches!(url.port(), Some(5187 | 4848))
        || own.is_some_and(|own| own.origin() == url.origin())
    {
        return Err("Canvas interaction cannot access the app or browser control service.".into());
    }
    Ok(url)
}

fn raw_script(payload: serde_json::Value, url: &str) -> Result<String, String> {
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

fn interaction_script(action: &Action, url: &str) -> Result<String, String> {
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

fn save_screenshot_png(bytes: &[u8]) -> Result<PathBuf, String> {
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

fn format_console(raw: &str) -> String {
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
    let label = format!("{LABEL}-{scope}");
    browser(app)
        .filter(|view| {
            view.label() == label
                && app.state::<Browser>().visible.load(Ordering::Acquire)
                && view.window().is_visible().unwrap_or(false)
                && !view.window().is_minimized().unwrap_or(true)
        })
        .ok_or_else(|| "That canvas is no longer visible.".to_string())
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
        loop {
            let view = match active_canvas(&app_owned, &scope_owned) {
                Ok(v) => v,
                Err(err) => {
                    if Instant::now() >= visible_deadline {
                        return Err(err);
                    }
                    std::thread::sleep(Duration::from_millis(30));
                    continue;
                }
            };
            let shown = match read(&view) {
                Some(s) => s,
                None => {
                    if Instant::now() >= visible_deadline {
                        return Err("The page is not ready.".into());
                    }
                    std::thread::sleep(Duration::from_millis(30));
                    continue;
                }
            };
            let waiting = wait_for_load
                && (shown.loading || shown.url.is_empty() || shown.url == "about:blank");
            if !waiting {
                let url = destination(&shown.url, own.as_ref())?;
                return Ok((view, shown, url));
            }
            if Instant::now() >= load_deadline {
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
        tauri::async_runtime::spawn_blocking(move || std::thread::sleep(Duration::from_millis(clamped)))
            .await
            .map_err(text)?;
        return Ok("Wait ended.".into());
    }

    // Fast path for repeated key presses inside a batch when we already verified the active page.
    #[cfg(target_os = "macos")]
    if batch_mode {
        if let Action::Press { key, repeat, delay_ms } = action {
            if let Some(expected_url) = fast_url.clone() {
                if let Ok(view) = active_canvas(app, scope) {
                    return super::native_input::press(
                        &view,
                        key,
                        expected_url,
                        repeat.unwrap_or(1),
                        delay_ms.unwrap_or(25),
                    );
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
                tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(80)))
                    .await
                    .map_err(text)?;
            }
        }
    }

    let wait_for_load = !matches!(action, Action::Back | Action::Forward | Action::Reload | Action::Wait { .. });
    let (view, shown, url) = ready_canvas(app, scope, wait_for_load).await?;
    *fast_url = Some(shown.url.clone());

    match action {
        Action::Back | Action::Forward => {
            *fast_url = None;
            let forward = matches!(action, Action::Forward);
            if !(if forward { shown.forward } else { shown.back }) {
                return Err("No page in that direction.".into());
            }
            step(&view, forward)?;
            Ok("Navigated in the canvas.".into())
        }
        Action::Reload => {
            *fast_url = None;
            view.reload().map_err(text)?;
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
            use super::native_input::{modifier_flags, Pointer, PointerOptions};
            let opts = PointerOptions {
                button: parse_mouse_button(button.as_deref())?,
                clicks: clicks.unwrap_or(1),
                modifiers: modifier_flags(modifiers.as_deref().unwrap_or(&[]))?,
            };
            let point = super::native_input::interact(&view, interaction_script(action, &shown.url)?)?;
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
            super::native_input::pointer(&view, &point, shown.url, Pointer::Click(opts))
        }
        #[cfg(target_os = "macos")]
        Action::Hover { .. } => {
            use super::native_input::Pointer;
            let point = super::native_input::interact(&view, interaction_script(action, &shown.url)?)?;
            super::native_input::pointer(&view, &point, shown.url, Pointer::Hover)
        }
        #[cfg(target_os = "macos")]
        Action::Upload { .. } => {
            use super::native_input::Pointer;
            let point = super::native_input::interact(&view, interaction_script(action, &shown.url)?)?;
            super::native_input::pointer(&view, &point, shown.url, Pointer::Upload)
        }
        #[cfg(target_os = "macos")]
        Action::Drag { .. } => {
            let answer = super::native_input::interact(&view, interaction_script(action, &shown.url)?)?;
            if let Ok(plan) = serde_json::from_str::<NativeDragPlan>(&answer) {
                if plan.native {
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
        } => {
            super::native_input::interact(&view, interaction_script(action, &shown.url)?)?;
            super::native_input::press(
                &view,
                key,
                shown.url,
                repeat.unwrap_or(1),
                delay_ms.unwrap_or(25),
            )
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
            r#"{"do":"press","key":"Space","repeat":5,"delayMs":40}"#,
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
}
