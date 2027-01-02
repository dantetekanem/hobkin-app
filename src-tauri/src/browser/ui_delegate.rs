//! Unified `WKUIDelegate` & popup lifecycle manager for Hobkin's Canvas browser.
//!
//! Replaces `wry`'s minimal `WryWebViewUIDelegate` on Canvas webviews (while forwarding media
//! permissions and standard `<a target="_blank">` link navigations back to `wry`'s delegate) so:
//! - JavaScript `alert()`, `confirm()`, and `prompt()` work cleanly for both humans (non-blocking
//!   macOS sheets) and agents (`dialog` status/accept/dismiss/pre-arm, without hanging `read`).
//! - File selection (`runOpenPanelWithParameters:`) supports instant native `NSURL` injection when
//!   an agent arms local file paths (zero base64 copy limit, `isTrusted: true` WebKit `FileList`),
//!   and uses a non-blocking `NSOpenPanel` sheet for human picks instead of freezing the app loop.
//! - Real popup windows (`window.open(..., 'width=...,height=...')` and `about:blank` opener popups,
//!   such as OAuth/SSO/Stripe flows) open in managed child windows with WebKit's shared
//!   `WKWebViewConfiguration` so `window.opener.postMessage` works and `window.close()` cleans up.
//!
//! Every WebKit completion handler is guarded by a single-shot atomic transition (`UiDelegateCore`,
//! modeled and proved in `_specs/tla/canvas/BrowserUIDelegate.tla`) so no handler is ever invoked
//! twice or dropped uncalled on webview close.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;

/// Maximum concurrent child popup windows per canvas webview.
pub const MAX_POPUPS: usize = 4;
/// How long an armed file-chooser selection stays active before expiring.
const ARMED_FILES_TTL: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DialogKind {
    Alert,
    Confirm,
    Prompt,
}

impl DialogKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Alert => "alert",
            Self::Confirm => "confirm",
            Self::Prompt => "prompt",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DialogReply {
    Accept(Option<String>),
    Dismiss,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingDialogInfo {
    pub id: u64,
    pub kind: DialogKind,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_text: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandledDialogRecord {
    pub kind: DialogKind,
    pub message: String,
    pub accepted: bool,
    pub response_text: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArmedFiles {
    pub paths: Vec<PathBuf>,
    pub allow_dirs: bool,
    pub armed_at: Instant,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PopupInfo {
    pub id: String,
    pub url: String,
    pub title: String,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum TargetPage {
    #[default]
    Main,
    Popup(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DialogArrival {
    /// Resolve the WebKit completion handler immediately (closed view or consumed pre-armed reply).
    ResolveNow(DialogReply),
    /// Hold the completion handler pending under `id` (optionally superseding an older pending dialog).
    Hold {
        id: u64,
        superseded_id: Option<u64>,
    },
}

/// Pure per-canvas UI-delegate state machine.
#[derive(Debug, Default)]
pub struct UiDelegateCore {
    pub closed: bool,
    next_dialog_id: u64,
    next_popup_num: u32,
    pub pending_dialog: Option<PendingDialogInfo>,
    pub armed_dialog: Option<DialogReply>,
    pub last_handled: Option<HandledDialogRecord>,
    pub armed_files: Option<ArmedFiles>,
    pub last_file_pick_count: usize,
    pub popups: Vec<String>,
    pub active_target: TargetPage,
}

impl UiDelegateCore {
    /// Transitions on a newly opened JS dialog (`alert`/`confirm`/`prompt`).
    pub fn on_dialog_open(
        &mut self,
        kind: DialogKind,
        message: String,
        default_text: Option<String>,
    ) -> DialogArrival {
        if self.closed {
            return DialogArrival::ResolveNow(DialogReply::Dismiss);
        }
        if let Some(reply) = self.armed_dialog.take() {
            let (accepted, response_text) = match &reply {
                DialogReply::Accept(text) => (true, text.clone().or_else(|| default_text.clone())),
                DialogReply::Dismiss => (false, None),
            };
            self.last_handled = Some(HandledDialogRecord {
                kind,
                message,
                accepted,
                response_text,
            });
            return DialogArrival::ResolveNow(reply);
        }
        let superseded_id = self.pending_dialog.take().map(|old| old.id);
        self.next_dialog_id += 1;
        let id = self.next_dialog_id;
        self.pending_dialog = Some(PendingDialogInfo {
            id,
            kind,
            message,
            default_text,
        });
        DialogArrival::Hold { id, superseded_id }
    }

    /// Resolves the currently pending dialog (if matching `expected_id`, or any pending dialog when `None`).
    /// Returns the resolved dialog info at most once.
    pub fn resolve_pending(
        &mut self,
        expected_id: Option<u64>,
        reply: DialogReply,
    ) -> Option<(PendingDialogInfo, DialogReply)> {
        let matches = match (&self.pending_dialog, expected_id) {
            (Some(cur), Some(id)) => cur.id == id,
            (Some(_), None) => true,
            (None, _) => false,
        };
        if !matches {
            return None;
        }
        let info = self.pending_dialog.take()?;
        let (accepted, response_text) = match &reply {
            DialogReply::Accept(text) => (true, text.clone().or_else(|| info.default_text.clone())),
            DialogReply::Dismiss => (false, None),
        };
        self.last_handled = Some(HandledDialogRecord {
            kind: info.kind,
            message: info.message.clone(),
            accepted,
            response_text,
        });
        Some((info, reply))
    }

    /// Pre-arms the reply for the next JS dialog when no dialog is currently pending.
    pub fn arm_dialog(&mut self, reply: DialogReply) -> Result<(), String> {
        if self.closed {
            return Err("Canvas is closed.".into());
        }
        self.armed_dialog = Some(reply);
        Ok(())
    }

    /// Arms local file paths for the next `runOpenPanelWithParameters:` callback.
    pub fn arm_files(&mut self, paths: Vec<PathBuf>, allow_dirs: bool, now: Instant) -> Result<(), String> {
        if self.closed {
            return Err("Canvas is closed.".into());
        }
        self.last_file_pick_count = 0;
        self.armed_files = Some(ArmedFiles {
            paths,
            allow_dirs,
            armed_at: now,
        });
        Ok(())
    }

    /// Consumes armed file paths if present and still within TTL (single-shot).
    pub fn take_armed_files(&mut self, now: Instant) -> Option<ArmedFiles> {
        if self.closed {
            self.armed_files = None;
            return None;
        }
        let armed = self.armed_files.take()?;
        if now.saturating_duration_since(armed.armed_at) > ARMED_FILES_TTL {
            return None;
        }
        self.last_file_pick_count = armed.paths.len();
        Some(armed)
    }

    /// Clears any unconsumed armed file selection.
    pub fn disarm_files(&mut self) -> usize {
        self.armed_files = None;
        self.last_file_pick_count
    }

    /// Allocates and registers a new popup id if open and under `MAX_POPUPS`.
    pub fn register_popup(&mut self) -> Option<String> {
        if self.closed || self.popups.len() >= MAX_POPUPS {
            return None;
        }
        self.next_popup_num += 1;
        let id = format!("p{}", self.next_popup_num);
        self.popups.push(id.clone());
        Some(id)
    }

    /// Switches the active interaction target between `"main"` and an open popup id.
    pub fn focus_target(&mut self, id: &str) -> Result<(), String> {
        if self.closed {
            return Err("Canvas is closed.".into());
        }
        if id.eq_ignore_ascii_case("main") {
            self.active_target = TargetPage::Main;
            return Ok(());
        }
        if self.popups.iter().any(|p| p == id) {
            self.active_target = TargetPage::Popup(id.to_owned());
            return Ok(());
        }
        Err(format!("No open popup matches {id:?}. Run `pages` to list open pages."))
    }

    /// Unregisters a closed popup and resets `active_target` to `Main` if that popup was active.
    pub fn unregister_popup(&mut self, id: &str) -> bool {
        let before = self.popups.len();
        self.popups.retain(|p| p != id);
        if matches!(&self.active_target, TargetPage::Popup(cur) if cur == id) {
            self.active_target = TargetPage::Main;
        }
        self.popups.len() != before
    }

    /// Marks the canvas closed, returning any pending dialog id and open popup ids to drain.
    pub fn close(&mut self) -> (Option<PendingDialogInfo>, Vec<String>) {
        self.closed = true;
        self.armed_dialog = None;
        self.armed_files = None;
        self.active_target = TargetPage::Main;
        let pending = self.pending_dialog.take();
        let popups = std::mem::take(&mut self.popups);
        (pending, popups)
    }
}

#[derive(Default)]
struct Registry {
    by_label: HashMap<String, UiDelegateCore>,
}

fn registry() -> &'static Mutex<Registry> {
    static REG: OnceLock<Mutex<Registry>> = OnceLock::new();
    REG.get_or_init(|| Mutex::new(Registry::default()))
}

/// Returns the currently open JS dialog on `label`, if any.
pub fn pending_dialog(label: &str) -> Option<PendingDialogInfo> {
    let reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
    reg.by_label
        .get(label)
        .and_then(|core| core.pending_dialog.clone())
}

/// Formats a clear non-hanging message when a JS dialog blocks normal page interaction.
pub fn pending_dialog_notice(info: &PendingDialogInfo) -> String {
    let kind = info.kind.as_str();
    let msg = info.message.trim();
    match &info.default_text {
        Some(default) if !default.is_empty() => format!(
            "JavaScript {kind} dialog is open: {msg:?} (default: {default:?}). Use `dialog accept` (with optional `text`) or `dialog dismiss`."
        ),
        _ => format!(
            "JavaScript {kind} dialog is open: {msg:?}. Use `dialog accept` or `dialog dismiss`."
        ),
    }
}

/// Returns a formatted status summary of pending/armed/recent JS dialogs for `label`.
pub fn dialog_status(label: &str) -> String {
    let reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
    let Some(core) = reg.by_label.get(label) else {
        return "No JavaScript dialog is open.".into();
    };
    if let Some(info) = &core.pending_dialog {
        return pending_dialog_notice(info);
    }
    let mut parts = Vec::new();
    parts.push("No JavaScript dialog is currently open.".to_owned());
    if let Some(armed) = &core.armed_dialog {
        let desc = match armed {
            DialogReply::Accept(Some(t)) => format!("accept with {t:?}"),
            DialogReply::Accept(None) => "accept".to_owned(),
            DialogReply::Dismiss => "dismiss".to_owned(),
        };
        parts.push(format!("Next dialog is pre-armed to {desc}."));
    }
    if let Some(last) = &core.last_handled {
        parts.push(format!(
            "Last handled: {} {:?} ({}).",
            last.kind.as_str(),
            last.message,
            if last.accepted { "accepted" } else { "dismissed" }
        ));
    }
    parts.join(" ")
}

/// Arms native file paths for `runOpenPanelWithParameters:` on `label`.
pub fn arm_files(label: &str, paths: Vec<PathBuf>, allow_dirs: bool) -> Result<(), String> {
    let mut reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
    let core = reg.by_label.entry(label.to_owned()).or_default();
    core.arm_files(paths, allow_dirs, Instant::now())
}

/// Disarms any unconsumed native file selection and returns how many files were consumed by WebKit.
pub fn disarm_files(label: &str) -> usize {
    let mut reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
    reg.by_label
        .get_mut(label)
        .map(UiDelegateCore::disarm_files)
        .unwrap_or(0)
}

/// Returns the active target page (`Main` or `Popup(id)`) for `label`.
pub fn active_target(label: &str) -> TargetPage {
    let reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
    reg.by_label
        .get(label)
        .map(|core| core.active_target.clone())
        .unwrap_or(TargetPage::Main)
}

/// Switches the active target between `"main"` and a popup id (`"p1"`, etc.).
pub fn focus_page(label: &str, id: &str) -> Result<String, String> {
    let mut reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
    let core = reg.by_label.entry(label.to_owned()).or_default();
    core.focus_target(id)?;
    Ok(if id.eq_ignore_ascii_case("main") {
        "Switched active page back to main.".into()
    } else {
        format!("Switched active page to popup {id}.")
    })
}

/// Pure classifier deciding whether a `window.open` request should spawn a real popup window
/// (preserving `window.opener`) vs. navigating in the current Canvas pane.
pub(crate) fn should_spawn_popup(
    url: &str,
    has_popup_dimensions: bool,
    allow_popups: bool,
) -> bool {
    if !allow_popups {
        return false;
    }
    if url.is_empty() || url.eq_ignore_ascii_case("about:blank") {
        return true;
    }
    has_popup_dimensions
}

/// Composite key isolating managed popup windows per parent canvas label so two canvases
/// (e.g. a parked canvas and an active canvas) that both mint `"p1"` never collide.
type PopupKey = (String, String);

/// Pure per-canvas popup table keyed by `(parent_label, popup_id)` with reverse indices for
/// window and webview pointers. Tested directly without AppKit.
#[derive(Debug)]
struct PopupTable<T> {
    entries: HashMap<PopupKey, T>,
    window_to_popup: HashMap<usize, PopupKey>,
    webview_to_popup: HashMap<usize, PopupKey>,
}

impl<T> Default for PopupTable<T> {
    fn default() -> Self {
        Self {
            entries: HashMap::new(),
            window_to_popup: HashMap::new(),
            webview_to_popup: HashMap::new(),
        }
    }
}

impl<T> PopupTable<T> {
    fn insert(
        &mut self,
        parent_label: &str,
        popup_id: &str,
        window_ptr: usize,
        webview_ptr: usize,
        entry: T,
    ) -> Option<T> {
        let key = (parent_label.to_owned(), popup_id.to_owned());
        self.window_to_popup.insert(window_ptr, key.clone());
        self.webview_to_popup.insert(webview_ptr, key.clone());
        self.entries.insert(key, entry)
    }

    fn get(&self, parent_label: &str, popup_id: &str) -> Option<&T> {
        self.entries
            .get(&(parent_label.to_owned(), popup_id.to_owned()))
    }

    fn key_for_window(&self, window_ptr: usize) -> Option<PopupKey> {
        self.window_to_popup.get(&window_ptr).cloned()
    }

    fn key_for_webview(&self, webview_ptr: usize) -> Option<PopupKey> {
        self.webview_to_popup.get(&webview_ptr).cloned()
    }

    fn remove(
        &mut self,
        parent_label: &str,
        popup_id: &str,
        pointers: impl FnOnce(&T) -> (usize, usize),
    ) -> Option<T> {
        let key = (parent_label.to_owned(), popup_id.to_owned());
        let entry = self.entries.remove(&key)?;
        let (window_ptr, webview_ptr) = pointers(&entry);
        self.window_to_popup.remove(&window_ptr);
        self.webview_to_popup.remove(&webview_ptr);
        Some(entry)
    }

    fn popup_ids_for_parent(&self, parent_label: &str) -> Vec<String> {
        self.entries
            .keys()
            .filter(|(label, _)| label == parent_label)
            .map(|(_, id)| id.clone())
            .collect()
    }
}

/// Returns whether a pending native JS dialog belongs to the popup being torn down.
fn dialog_belongs_to_popup(
    owner_wk_ptr: usize,
    sheet_parent_ptr: Option<usize>,
    popup_wk_ptr: usize,
    popup_window_ptr: usize,
) -> bool {
    (popup_wk_ptr != 0 && owner_wk_ptr == popup_wk_ptr)
        || sheet_parent_ptr.is_some_and(|win| popup_window_ptr != 0 && win == popup_window_ptr)
}

#[cfg(target_os = "macos")]
mod platform {
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::ffi::{c_char, CStr};
    use std::path::PathBuf;
    use std::ptr;
    use std::sync::{mpsc, OnceLock, PoisonError};
    use std::time::{Duration, Instant};

    use block2::{Block, RcBlock};
    use objc2::rc::{Allocated, Retained};
    use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, Bool, ClassBuilder, Sel};
    use objc2::{msg_send, sel};
    use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
    use tauri::{Runtime, Url, Webview};

    use super::{
        dialog_belongs_to_popup, registry, should_spawn_popup, DialogArrival, DialogKind,
        DialogReply, PopupInfo, PopupTable, TargetPage, UiDelegateCore,
    };
    use crate::browser::{may_visit, CONSOLE_CAPTURE_SCRIPT, SAFARI_USER_AGENT};

    enum PendingCallback {
        Alert(RcBlock<dyn Fn()>),
        Confirm(RcBlock<dyn Fn(Bool)>),
        Prompt(RcBlock<dyn Fn(*const NSString)>),
    }

    impl PendingCallback {
        unsafe fn invoke(self, reply: &DialogReply, default_text: Option<&str>) {
            match self {
                Self::Alert(block) => block.call(()),
                Self::Confirm(block) => {
                    let yes = matches!(reply, DialogReply::Accept(_));
                    block.call((Bool::new(yes),));
                }
                Self::Prompt(block) => match reply {
                    DialogReply::Accept(text) => {
                        let chosen = text.as_deref().or(default_text).unwrap_or("");
                        let ns = NSString::from_str(chosen);
                        block.call((&*ns as *const NSString,));
                    }
                    DialogReply::Dismiss => block.call((ptr::null(),)),
                },
            }
        }
    }

    struct PendingNativeDialog {
        id: u64,
        /// Raw pointer identity of the `WKWebView` (main or popup) that opened this dialog.
        owner_wk_ptr: usize,
        default_text: Option<String>,
        callback: PendingCallback,
        /// Retained so `endSheet:returnCode:` never dereferences a freed popup `NSWindow`.
        sheet_parent: Option<Retained<AnyObject>>,
        sheet_alert: Option<Retained<AnyObject>>,
        /// Kept alive while the prompt sheet is displayed so AppKit's accessory view stays valid.
        _prompt_field: Option<Retained<AnyObject>>,
    }

    struct PopupWindowEntry {
        id: String,
        parent_label: String,
        window: Retained<AnyObject>,
        webview: Retained<AnyObject>,
        /// Retained because `WKWebView.navigationDelegate` is weak.
        _nav_delegate: Retained<AnyObject>,
        /// Retained because `NSWindow.delegate` is weak.
        _win_delegate: Retained<AnyObject>,
        ui_delegate: Retained<AnyObject>,
    }

    struct DelegateHost {
        parent_label: String,
        is_background: bool,
        allow_popups: bool,
        own_origin: Option<Url>,
        previous_delegate: Option<Retained<AnyObject>>,
        /// Retained because `WKWebView.UIDelegate` is weak.
        _self_retained: Retained<AnyObject>,
    }

    #[derive(Default)]
    struct MainThreadStore {
        /// Keyed by raw delegate ObjC pointer (`delegate as usize`).
        delegates: HashMap<usize, DelegateHost>,
        /// Keyed by canvas label -> delegate ptr.
        label_to_delegate: HashMap<String, usize>,
        /// Active pending JS dialog callback per canvas label.
        pending_dialogs: HashMap<String, PendingNativeDialog>,
        /// Open managed popup windows keyed by `(parent_label, popup_id)` plus reverse ptr maps.
        popups: PopupTable<PopupWindowEntry>,
    }

    thread_local! {
        static STORE: RefCell<MainThreadStore> = RefCell::new(MainThreadStore::default());
    }

    unsafe fn ns_string_to_rust(obj: *const AnyObject) -> String {
        let Some(obj) = obj.as_ref() else {
            return String::new();
        };
        let utf8: *const c_char = msg_send![obj, UTF8String];
        if utf8.is_null() {
            String::new()
        } else {
            CStr::from_ptr(utf8).to_string_lossy().into_owned()
        }
    }

    unsafe fn answers(object: &AnyObject, selector: Sel) -> bool {
        msg_send![object, respondsToSelector: selector]
    }

    struct HostMeta {
        parent_label: String,
        is_background: bool,
        allow_popups: bool,
        own_origin: Option<Url>,
        previous_delegate: Option<Retained<AnyObject>>,
    }

    struct DialogSheetHandles {
        window: Retained<AnyObject>,
        alert: Retained<AnyObject>,
        prompt_field: Option<Retained<AnyObject>>,
    }

    unsafe fn dismiss_pending_dialog_sheet(pending: &PendingNativeDialog) {
        if let (Some(alert), Some(parent)) =
            (pending.sheet_alert.as_ref(), pending.sheet_parent.as_ref())
        {
            let alert_win: *mut AnyObject = msg_send![&**alert, window];
            if !alert_win.is_null() {
                let _: () = msg_send![&**parent, endSheet: alert_win, returnCode: 1001isize];
            }
        }
    }

    /// Dismisses and resolves any pending JS dialog owned by a popup before releasing its window.
    unsafe fn drain_popup_dialog_on_main(
        parent_label: &str,
        popup_wk_ptr: usize,
        popup_window_ptr: usize,
    ) {
        let pending = STORE.with(|s| {
            let mut store = s.borrow_mut();
            let belongs = store.pending_dialogs.get(parent_label).is_some_and(|p| {
                dialog_belongs_to_popup(
                    p.owner_wk_ptr,
                    p.sheet_parent.as_ref().map(|w| Retained::as_ptr(w) as usize),
                    popup_wk_ptr,
                    popup_window_ptr,
                )
            });
            if belongs {
                store.pending_dialogs.remove(parent_label)
            } else {
                None
            }
        });
        if let Some(pending) = pending {
            {
                let mut reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
                if let Some(core) = reg.by_label.get_mut(parent_label) {
                    let _ = core.resolve_pending(Some(pending.id), DialogReply::Dismiss);
                }
            }
            dismiss_pending_dialog_sheet(&pending);
            pending
                .callback
                .invoke(&DialogReply::Dismiss, pending.default_text.as_deref());
        }
    }

    fn host_meta(delegate_ptr: usize) -> Option<HostMeta> {
        STORE.with(|s| {
            let store = s.borrow();
            store.delegates.get(&delegate_ptr).map(|d| HostMeta {
                parent_label: d.parent_label.clone(),
                is_background: d.is_background,
                allow_popups: d.allow_popups,
                own_origin: d.own_origin.clone(),
                previous_delegate: d.previous_delegate.clone(),
            })
        })
    }

    /// Resolves and invokes a pending dialog callback on the main thread, dismissing any open sheet.
    unsafe fn finish_pending_dialog_on_main(
        label: &str,
        expected_id: Option<u64>,
        reply: DialogReply,
        from_sheet: bool,
    ) -> Option<String> {
        let resolved = {
            let mut reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
            reg.by_label
                .get_mut(label)
                .and_then(|core| core.resolve_pending(expected_id, reply.clone()))
        };
        let (info, final_reply) = resolved?;

        let native = STORE.with(|s| {
            let mut store = s.borrow_mut();
            let matches = store
                .pending_dialogs
                .get(label)
                .is_some_and(|p| p.id == info.id);
            if matches {
                store.pending_dialogs.remove(label)
            } else {
                None
            }
        });

        if let Some(pending) = native {
            if !from_sheet {
                dismiss_pending_dialog_sheet(&pending);
            }
            pending
                .callback
                .invoke(&final_reply, pending.default_text.as_deref());
        }

        let verb = match &final_reply {
            DialogReply::Accept(Some(t)) => format!("Accepted {} dialog with {t:?}.", info.kind.as_str()),
            DialogReply::Accept(None) => format!("Accepted {} dialog.", info.kind.as_str()),
            DialogReply::Dismiss => format!("Dismissed {} dialog.", info.kind.as_str()),
        };
        Some(verb)
    }

    /// Presents a non-blocking macOS sheet (`NSAlert`) for a pending foreground dialog while still
    /// allowing programmatic resolution via `dialog accept`/`dismiss`.
    unsafe fn show_dialog_sheet(
        webview: *mut AnyObject,
        label: String,
        dialog_id: u64,
        kind: DialogKind,
        message: &str,
        default_text: Option<&str>,
    ) -> Option<DialogSheetHandles> {
        let window_ptr: *mut AnyObject = msg_send![webview, window];
        let window = Retained::retain(window_ptr)?;
        let visible: bool = msg_send![&*window, isVisible];
        if !visible {
            return None;
        }
        let alert_cls = AnyClass::get(c"NSAlert")?;
        let alert: Option<Retained<AnyObject>> = msg_send![alert_cls, new];
        let alert = alert?;
        let heading = match kind {
            DialogKind::Alert => "Page message",
            DialogKind::Confirm => "Confirm",
            DialogKind::Prompt => "Prompt",
        };
        let _: () = msg_send![&*alert, setMessageText: &*NSString::from_str(heading)];
        let _: () = msg_send![&*alert, setInformativeText: &*NSString::from_str(message)];
        let _: *mut AnyObject = msg_send![&*alert, addButtonWithTitle: &*NSString::from_str("OK")];
        if kind != DialogKind::Alert {
            let _: *mut AnyObject =
                msg_send![&*alert, addButtonWithTitle: &*NSString::from_str("Cancel")];
        }
        let mut prompt_field: Option<Retained<AnyObject>> = None;
        if kind == DialogKind::Prompt {
            if let Some(tf_cls) = AnyClass::get(c"NSTextField") {
                let alloc: Allocated<AnyObject> = msg_send![tf_cls, alloc];
                let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(280.0, 24.0));
                let tf: Option<Retained<AnyObject>> = msg_send![alloc, initWithFrame: frame];
                if let Some(tf) = tf {
                    if let Some(def) = default_text {
                        let _: () = msg_send![&*tf, setStringValue: &*NSString::from_str(def)];
                    }
                    let _: () = msg_send![&*alert, setAccessoryView: &*tf];
                    prompt_field = Some(tf);
                }
            }
        }
        let label_for_cb = label;
        let tf_for_cb = prompt_field.clone();
        let sheet_cb = RcBlock::new(move |response: isize| {
            // NSAlertFirstButtonReturn == 1000
            let reply = if response == 1000 {
                let text = tf_for_cb.as_ref().map(|tf| {
                    let s: *const AnyObject = msg_send![&**tf, stringValue];
                    ns_string_to_rust(s)
                });
                DialogReply::Accept(text)
            } else {
                DialogReply::Dismiss
            };
            let _ = finish_pending_dialog_on_main(&label_for_cb, Some(dialog_id), reply, true);
        });
        let _: () = msg_send![
            &*alert,
            beginSheetModalForWindow: &*window,
            completionHandler: &*sheet_cb
        ];
        Some(DialogSheetHandles {
            window,
            alert,
            prompt_field,
        })
    }

    unsafe fn handle_js_dialog(
        this: *mut AnyObject,
        webview: *mut AnyObject,
        kind: DialogKind,
        message: String,
        default_text: Option<String>,
        callback: PendingCallback,
    ) {
        let Some(meta) = host_meta(this as usize) else {
            callback.invoke(&DialogReply::Dismiss, default_text.as_deref());
            return;
        };
        let label = meta.parent_label;
        let is_background = meta.is_background;
        let arrival = {
            let mut reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
            let core = reg.by_label.entry(label.clone()).or_default();
            core.on_dialog_open(kind, message.clone(), default_text.clone())
        };
        match arrival {
            DialogArrival::ResolveNow(reply) => {
                callback.invoke(&reply, default_text.as_deref());
            }
            DialogArrival::Hold { id, superseded_id } => {
                if let Some(old_id) = superseded_id {
                    let old = STORE.with(|s| {
                        let mut store = s.borrow_mut();
                        if store
                            .pending_dialogs
                            .get(&label)
                            .is_some_and(|p| p.id == old_id)
                        {
                            store.pending_dialogs.remove(&label)
                        } else {
                            None
                        }
                    });
                    if let Some(old_pending) = old {
                        dismiss_pending_dialog_sheet(&old_pending);
                        old_pending
                            .callback
                            .invoke(&DialogReply::Dismiss, old_pending.default_text.as_deref());
                    }
                }
                let (sheet_parent, sheet_alert, prompt_field) = if !is_background && !webview.is_null() {
                    match show_dialog_sheet(
                        webview,
                        label.clone(),
                        id,
                        kind,
                        &message,
                        default_text.as_deref(),
                    ) {
                        Some(sheet) => (Some(sheet.window), Some(sheet.alert), sheet.prompt_field),
                        None => (None, None, None),
                    }
                } else {
                    (None, None, None)
                };
                STORE.with(|s| {
                    s.borrow_mut().pending_dialogs.insert(
                        label,
                        PendingNativeDialog {
                            id,
                            owner_wk_ptr: webview as usize,
                            default_text,
                            callback,
                            sheet_parent,
                            sheet_alert,
                            _prompt_field: prompt_field,
                        },
                    );
                });
            }
        }
    }

    unsafe extern "C-unwind" fn run_alert_panel(
        this: *mut AnyObject,
        _cmd: Sel,
        webview: *mut AnyObject,
        message: *mut AnyObject,
        _frame: *mut AnyObject,
        completion: *mut Block<dyn Fn()>,
    ) {
        let Some(block) = RcBlock::copy(completion) else {
            return;
        };
        let msg = ns_string_to_rust(message);
        handle_js_dialog(
            this,
            webview,
            DialogKind::Alert,
            msg,
            None,
            PendingCallback::Alert(block),
        );
    }

    unsafe extern "C-unwind" fn run_confirm_panel(
        this: *mut AnyObject,
        _cmd: Sel,
        webview: *mut AnyObject,
        message: *mut AnyObject,
        _frame: *mut AnyObject,
        completion: *mut Block<dyn Fn(Bool)>,
    ) {
        let Some(block) = RcBlock::copy(completion) else {
            return;
        };
        let msg = ns_string_to_rust(message);
        handle_js_dialog(
            this,
            webview,
            DialogKind::Confirm,
            msg,
            None,
            PendingCallback::Confirm(block),
        );
    }

    unsafe extern "C-unwind" fn run_prompt_panel(
        this: *mut AnyObject,
        _cmd: Sel,
        webview: *mut AnyObject,
        prompt: *mut AnyObject,
        default_text: *mut AnyObject,
        _frame: *mut AnyObject,
        completion: *mut Block<dyn Fn(*const NSString)>,
    ) {
        let Some(block) = RcBlock::copy(completion) else {
            return;
        };
        let msg = ns_string_to_rust(prompt);
        let def = if default_text.is_null() {
            None
        } else {
            Some(ns_string_to_rust(default_text))
        };
        handle_js_dialog(
            this,
            webview,
            DialogKind::Prompt,
            msg,
            def,
            PendingCallback::Prompt(block),
        );
    }

    unsafe fn build_file_url_array(paths: &[PathBuf]) -> Option<Retained<AnyObject>> {
        let array_cls = AnyClass::get(c"NSMutableArray")?;
        let url_cls = AnyClass::get(c"NSURL")?;
        let arr: Option<Retained<AnyObject>> = msg_send![array_cls, arrayWithCapacity: paths.len()];
        let arr = arr?;
        for path in paths {
            let s = path.to_string_lossy();
            let ns = NSString::from_str(&s);
            let url: *mut AnyObject = msg_send![url_cls, fileURLWithPath: &*ns];
            if !url.is_null() {
                let _: () = msg_send![&*arr, addObject: url];
            }
        }
        Some(arr)
    }

    unsafe extern "C-unwind" fn run_open_panel(
        this: *mut AnyObject,
        _cmd: Sel,
        webview: *mut AnyObject,
        params: *mut AnyObject,
        _frame: *mut AnyObject,
        completion: *mut Block<dyn Fn(*const AnyObject)>,
    ) {
        let Some(block) = RcBlock::copy(completion) else {
            return;
        };
        let Some(meta) = host_meta(this as usize) else {
            block.call((ptr::null(),));
            return;
        };
        let label = meta.parent_label;
        let is_background = meta.is_background;
        let allow_multi: bool = if !params.is_null() {
            msg_send![params, allowsMultipleSelection]
        } else {
            false
        };
        let allow_dirs: bool = if !params.is_null() {
            msg_send![params, allowsDirectories]
        } else {
            false
        };

        let armed = {
            let mut reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
            reg.by_label
                .get_mut(&label)
                .and_then(|core| core.take_armed_files(Instant::now()))
        };
        if let Some(armed) = armed {
            let selected: &[PathBuf] = if !allow_multi && armed.paths.len() > 1 {
                &armed.paths[..1]
            } else {
                &armed.paths
            };
            if let Some(urls) = build_file_url_array(selected) {
                block.call((Retained::as_ptr(&urls),));
            } else {
                block.call((ptr::null(),));
            }
            return;
        }

        if is_background {
            block.call((ptr::null(),));
            return;
        }

        let Some(panel_cls) = AnyClass::get(c"NSOpenPanel") else {
            block.call((ptr::null(),));
            return;
        };
        let panel: Option<Retained<AnyObject>> = msg_send![panel_cls, openPanel];
        let Some(panel) = panel else {
            block.call((ptr::null(),));
            return;
        };
        let _: () = msg_send![&*panel, setCanChooseFiles: true];
        let _: () = msg_send![&*panel, setAllowsMultipleSelection: allow_multi];
        let _: () = msg_send![&*panel, setCanChooseDirectories: allow_dirs];

        let panel_for_cb = panel.clone();
        let cb = RcBlock::new(move |response: isize| {
            // NSModalResponseOK == 1
            if response == 1 {
                let urls: *const AnyObject = msg_send![&*panel_for_cb, URLs];
                block.call((urls,));
            } else {
                block.call((ptr::null(),));
            }
        });
        let window: *mut AnyObject = if !webview.is_null() {
            msg_send![webview, window]
        } else {
            ptr::null_mut()
        };
        let visible: bool = if !window.is_null() {
            msg_send![window, isVisible]
        } else {
            false
        };
        if visible {
            let _: () = msg_send![&*panel, beginSheetModalForWindow: window, completionHandler: &*cb];
        } else {
            let _: () = msg_send![&*panel, beginWithCompletionHandler: &*cb];
        }
    }

    unsafe extern "C-unwind" fn request_media_permission(
        this: *mut AnyObject,
        _cmd: Sel,
        webview: *mut AnyObject,
        origin: *mut AnyObject,
        frame: *mut AnyObject,
        capture_type: isize,
        decision_handler: *mut Block<dyn Fn(isize)>,
    ) {
        let prev = host_meta(this as usize).and_then(|m| m.previous_delegate);
        let sel = sel!(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:);
        if let Some(prev) = prev {
            if answers(&prev, sel) {
                let _: () = msg_send![
                    &*prev,
                    webView: webview,
                    requestMediaCapturePermissionForOrigin: origin,
                    initiatedByFrame: frame,
                    type: capture_type,
                    decisionHandler: decision_handler
                ];
                return;
            }
        }
        if let Some(block) = RcBlock::copy(decision_handler) {
            // WKPermissionDecisionDeny == 2
            block.call((2isize,));
        }
    }

    unsafe extern "C-unwind" fn popup_decide_navigation(
        _this: *mut AnyObject,
        _cmd: Sel,
        webview: *mut AnyObject,
        nav_action: *mut AnyObject,
        decision_handler: *mut Block<dyn Fn(isize)>,
    ) {
        let Some(block) = RcBlock::copy(decision_handler) else {
            return;
        };
        let url_str = if !nav_action.is_null() {
            let req: *mut AnyObject = msg_send![nav_action, request];
            let url_obj: *mut AnyObject = if !req.is_null() { msg_send![req, URL] } else { ptr::null_mut() };
            let abs: *mut AnyObject = if !url_obj.is_null() { msg_send![url_obj, absoluteString] } else { ptr::null_mut() };
            ns_string_to_rust(abs)
        } else {
            String::new()
        };
        let own = STORE.with(|s| {
            let store = s.borrow();
            let (parent_label, popup_id) = store.popups.key_for_webview(webview as usize)?;
            store
                .popups
                .get(&parent_label, &popup_id)
                .filter(|entry| entry.parent_label == parent_label)
                .and_then(|entry| store.label_to_delegate.get(&entry.parent_label))
                .and_then(|dptr| store.delegates.get(dptr))
                .and_then(|d| d.own_origin.clone())
        });
        let allow = url_str.is_empty()
            || Url::parse(&url_str)
                .ok()
                .is_some_and(|u| may_visit(&u, own.as_ref()) && !matches!(u.port(), Some(5187 | 4848)));
        // WKNavigationActionPolicyAllow == 1, Cancel == 0
        block.call((if allow { 1isize } else { 0isize },));
    }

    fn popup_nav_delegate_class() -> Option<&'static AnyClass> {
        static CLASS: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
        *CLASS.get_or_init(|| {
            let mut class = ClassBuilder::new(c"HobkinPopupNavDelegate", AnyClass::get(c"NSObject")?)?;
            let method: unsafe extern "C-unwind" fn(
                *mut AnyObject,
                Sel,
                *mut AnyObject,
                *mut AnyObject,
                *mut Block<dyn Fn(isize)>,
            ) = popup_decide_navigation;
            unsafe {
                class.add_method(
                    sel!(webView:decidePolicyForNavigationAction:decisionHandler:),
                    method,
                );
            }
            if let Some(proto) = AnyProtocol::get(c"WKNavigationDelegate") {
                class.add_protocol(proto);
            }
            Some(class.register())
        })
    }

    unsafe fn teardown_popup_by_id(parent_label: &str, popup_id: &str, close_window: bool) {
        let entry = STORE.with(|s| {
            let mut store = s.borrow_mut();
            let entry = store.popups.remove(parent_label, popup_id, |e| {
                (
                    Retained::as_ptr(&e.window) as usize,
                    Retained::as_ptr(&e.webview) as usize,
                )
            })?;
            store
                .delegates
                .remove(&(Retained::as_ptr(&entry.ui_delegate) as usize));
            Some(entry)
        });
        let Some(entry) = entry else {
            return;
        };
        if entry.parent_label != parent_label {
            return;
        }
        // Drain any JS alert/confirm/prompt sheet owned by this popup BEFORE detaching delegates
        // or releasing the popup window, preventing ObjC UAF and WebKit uncalled-handler traps.
        let popup_wk_ptr = Retained::as_ptr(&entry.webview) as usize;
        let popup_win_ptr = Retained::as_ptr(&entry.window) as usize;
        drain_popup_dialog_on_main(&entry.parent_label, popup_wk_ptr, popup_win_ptr);
        {
            let mut reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
            if let Some(core) = reg.by_label.get_mut(&entry.parent_label) {
                core.unregister_popup(&entry.id);
            }
        }
        let _: () = msg_send![&*entry.webview, setUIDelegate: ptr::null_mut::<AnyObject>()];
        let _: () = msg_send![&*entry.webview, setNavigationDelegate: ptr::null_mut::<AnyObject>()];
        let _: () = msg_send![&*entry.window, setDelegate: ptr::null_mut::<AnyObject>()];
        if close_window {
            let _: () = msg_send![&*entry.window, orderOut: ptr::null_mut::<AnyObject>()];
            let _: () = msg_send![&*entry.window, close];
        }
    }

    unsafe extern "C-unwind" fn popup_window_will_close(
        _this: *mut AnyObject,
        _cmd: Sel,
        notification: *mut AnyObject,
    ) {
        if notification.is_null() {
            return;
        }
        let win: *mut AnyObject = msg_send![notification, object];
        if win.is_null() {
            return;
        }
        let popup_key = STORE.with(|s| s.borrow().popups.key_for_window(win as usize));
        if let Some((parent_label, id)) = popup_key {
            teardown_popup_by_id(&parent_label, &id, false);
        }
    }

    fn popup_window_delegate_class() -> Option<&'static AnyClass> {
        static CLASS: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
        *CLASS.get_or_init(|| {
            let mut class =
                ClassBuilder::new(c"HobkinPopupWindowDelegate", AnyClass::get(c"NSObject")?)?;
            let method: unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) =
                popup_window_will_close;
            unsafe {
                class.add_method(sel!(windowWillClose:), method);
            }
            if let Some(proto) = AnyProtocol::get(c"NSWindowDelegate") {
                class.add_protocol(proto);
            }
            Some(class.register())
        })
    }

    unsafe extern "C-unwind" fn webview_did_close(
        _this: *mut AnyObject,
        _cmd: Sel,
        webview: *mut AnyObject,
    ) {
        if webview.is_null() {
            return;
        }
        let popup_key = STORE.with(|s| s.borrow().popups.key_for_webview(webview as usize));
        if let Some((parent_label, id)) = popup_key {
            teardown_popup_by_id(&parent_label, &id, true);
        }
    }

    unsafe extern "C-unwind" fn create_webview_for_navigation(
        this: *mut AnyObject,
        _cmd: Sel,
        webview: *mut AnyObject,
        configuration: *mut AnyObject,
        nav_action: *mut AnyObject,
        window_features: *mut AnyObject,
    ) -> *mut AnyObject {
        let Some(HostMeta {
            parent_label,
            is_background,
            allow_popups,
            own_origin,
            previous_delegate: prev,
        }) = host_meta(this as usize)
        else {
            return ptr::null_mut();
        };

        let url_str = if !nav_action.is_null() {
            let req: *mut AnyObject = msg_send![nav_action, request];
            let url_obj: *mut AnyObject = if !req.is_null() { msg_send![req, URL] } else { ptr::null_mut() };
            let abs: *mut AnyObject = if !url_obj.is_null() { msg_send![url_obj, absoluteString] } else { ptr::null_mut() };
            ns_string_to_rust(abs)
        } else {
            String::new()
        };

        let (feat_w, feat_h) = if !window_features.is_null() {
            let w_num: *mut AnyObject = msg_send![window_features, width];
            let h_num: *mut AnyObject = msg_send![window_features, height];
            let w = if !w_num.is_null() {
                let v: f64 = msg_send![w_num, doubleValue];
                Some(v)
            } else {
                None
            };
            let h = if !h_num.is_null() {
                let v: f64 = msg_send![h_num, doubleValue];
                Some(v)
            } else {
                None
            };
            (w, h)
        } else {
            (None, None)
        };

        let url_allowed = url_str.is_empty()
            || url_str.eq_ignore_ascii_case("about:blank")
            || Url::parse(&url_str)
                .ok()
                .is_some_and(|u| may_visit(&u, own_origin.as_ref()) && !matches!(u.port(), Some(5187 | 4848)));

        let want_popup = url_allowed
            && should_spawn_popup(
                &url_str,
                feat_w.is_some() || feat_h.is_some(),
                allow_popups,
            );

        if want_popup && !configuration.is_null() {
            let popup_id = {
                let mut reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
                let core = reg.by_label.entry(parent_label.clone()).or_default();
                core.register_popup()
            };
            if let Some(popup_id) = popup_id {
                if let Some(wk) = spawn_popup_window(
                    &parent_label,
                    &popup_id,
                    webview,
                    configuration,
                    feat_w,
                    feat_h,
                    is_background,
                    own_origin,
                ) {
                    return Retained::autorelease_return(wk);
                } else {
                    let mut reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
                    if let Some(core) = reg.by_label.get_mut(&parent_label) {
                        core.unregister_popup(&popup_id);
                    }
                }
            }
        }

        // Standard `<a target="_blank">` link: forward to wry's delegate (navigates in same pane).
        if let Some(prev) = prev {
            let sel = sel!(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:);
            if answers(&prev, sel) {
                let res: *mut AnyObject = msg_send![
                    &*prev,
                    webView: webview,
                    createWebViewWithConfiguration: configuration,
                    forNavigationAction: nav_action,
                    windowFeatures: window_features
                ];
                return res;
            }
        }
        ptr::null_mut()
    }

    #[allow(clippy::too_many_arguments)]
    unsafe fn spawn_popup_window(
        parent_label: &str,
        popup_id: &str,
        parent_webview: *mut AnyObject,
        configuration: *mut AnyObject,
        feat_w: Option<f64>,
        feat_h: Option<f64>,
        is_background: bool,
        own_origin: Option<Url>,
    ) -> Option<Retained<AnyObject>> {
        let win_cls = AnyClass::get(c"NSWindow")?;
        let wk_cls = AnyClass::get(c"WKWebView")?;
        let nav_cls = popup_nav_delegate_class()?;
        let win_del_cls = popup_window_delegate_class()?;
        let ui_cls = delegate_class()?;

        let width = feat_w.unwrap_or(540.0).clamp(320.0, 1280.0);
        let height = feat_h.unwrap_or(680.0).clamp(240.0, 960.0);
        let origin = if !parent_webview.is_null() {
            let parent_win: *mut AnyObject = msg_send![parent_webview, window];
            if !parent_win.is_null() {
                let pf: NSRect = msg_send![parent_win, frame];
                NSPoint::new(
                    pf.origin.x + (pf.size.width - width).max(0.0) * 0.5,
                    pf.origin.y + (pf.size.height - height).max(0.0) * 0.5,
                )
            } else {
                NSPoint::new(160.0, 160.0)
            }
        } else {
            NSPoint::new(160.0, 160.0)
        };
        let rect = NSRect::new(origin, NSSize::new(width, height));
        // Titled (1) | Closable (2) | Miniaturizable (4) | Resizable (8) = 15
        let style_mask: usize = 15;
        let alloc_win: Allocated<AnyObject> = msg_send![win_cls, alloc];
        let window: Option<Retained<AnyObject>> = msg_send![
            alloc_win,
            initWithContentRect: rect,
            styleMask: style_mask,
            backing: 2usize, // NSBackingStoreBuffered
            defer: false
        ];
        let window = window?;
        let _: () = msg_send![&*window, setReleasedWhenClosed: false];
        let _: () = msg_send![&*window, setTitle: &*NSString::from_str(&format!("Hobkin Popup ({popup_id})"))];

        // Install console capture script on popup configuration's userContentController.
        let ucc: *mut AnyObject = msg_send![configuration, userContentController];
        if !ucc.is_null() {
            if let Some(script_cls) = AnyClass::get(c"WKUserScript") {
                let s_alloc: Allocated<AnyObject> = msg_send![script_cls, alloc];
                let script: Option<Retained<AnyObject>> = msg_send![
                    s_alloc,
                    initWithSource: &*NSString::from_str(CONSOLE_CAPTURE_SCRIPT),
                    injectionTime: 0isize, // AtDocumentStart
                    forMainFrameOnly: true
                ];
                if let Some(script) = script {
                    let _: () = msg_send![ucc, addUserScript: &*script];
                }
            }
        }

        let content_rect = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(width, height));
        let alloc_wk: Allocated<AnyObject> = msg_send![wk_cls, alloc];
        let wk: Option<Retained<AnyObject>> = msg_send![
            alloc_wk,
            initWithFrame: content_rect,
            configuration: configuration
        ];
        let wk = wk?;
        let _: () = msg_send![&*wk, setCustomUserAgent: &*NSString::from_str(SAFARI_USER_AGENT)];

        let nav_delegate: Option<Retained<AnyObject>> = msg_send![nav_cls, new];
        let nav_delegate = nav_delegate?;
        let _: () = msg_send![&*wk, setNavigationDelegate: &*nav_delegate];

        let ui_delegate: Option<Retained<AnyObject>> = msg_send![ui_cls, new];
        let ui_delegate = ui_delegate?;
        let _: () = msg_send![&*wk, setUIDelegate: &*ui_delegate];

        let win_delegate: Option<Retained<AnyObject>> = msg_send![win_del_cls, new];
        let win_delegate = win_delegate?;
        let _: () = msg_send![&*window, setDelegate: &*win_delegate];
        let _: () = msg_send![&*window, setContentView: &*wk];

        if !is_background {
            let _: () = msg_send![&*window, makeKeyAndOrderFront: ptr::null_mut::<AnyObject>()];
        } else {
            let _: () = msg_send![&*window, orderOut: ptr::null_mut::<AnyObject>()];
        }

        let wk_ret = wk.clone();
        let dptr = Retained::as_ptr(&ui_delegate) as usize;
        let wptr = Retained::as_ptr(&window) as usize;
        let vptr = Retained::as_ptr(&wk) as usize;
        STORE.with(|s| {
            let mut store = s.borrow_mut();
            store.delegates.insert(
                dptr,
                DelegateHost {
                    parent_label: parent_label.to_owned(),
                    is_background,
                    allow_popups: false,
                    own_origin,
                    previous_delegate: None,
                    _self_retained: ui_delegate.clone(),
                },
            );
            store.popups.insert(
                parent_label,
                popup_id,
                wptr,
                vptr,
                PopupWindowEntry {
                    id: popup_id.to_owned(),
                    parent_label: parent_label.to_owned(),
                    window,
                    webview: wk,
                    _nav_delegate: nav_delegate,
                    _win_delegate: win_delegate,
                    ui_delegate,
                },
            );
        });
        Some(wk_ret)
    }

    fn delegate_class() -> Option<&'static AnyClass> {
        static CLASS: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
        *CLASS.get_or_init(|| {
            let mut class =
                ClassBuilder::new(c"HobkinBrowserUIDelegate", AnyClass::get(c"NSObject")?)?;
            unsafe {
                class.add_method(
                    sel!(webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:),
                    run_alert_panel as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject, *mut AnyObject, *mut Block<dyn Fn()>),
                );
                class.add_method(
                    sel!(webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:),
                    run_confirm_panel as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject, *mut AnyObject, *mut Block<dyn Fn(Bool)>),
                );
                class.add_method(
                    sel!(webView:runJavaScriptTextInputPanelWithPrompt:defaultText:initiatedByFrame:completionHandler:),
                    run_prompt_panel as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject, *mut AnyObject, *mut AnyObject, *mut Block<dyn Fn(*const NSString)>),
                );
                class.add_method(
                    sel!(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:),
                    run_open_panel as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject, *mut AnyObject, *mut Block<dyn Fn(*const AnyObject)>),
                );
                class.add_method(
                    sel!(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:),
                    request_media_permission as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject, *mut AnyObject, isize, *mut Block<dyn Fn(isize)>),
                );
                class.add_method(
                    sel!(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:),
                    create_webview_for_navigation as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject, *mut AnyObject, *mut AnyObject) -> *mut AnyObject,
                );
                class.add_method(
                    sel!(webViewDidClose:),
                    webview_did_close as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject),
                );
            }
            if let Some(proto) = AnyProtocol::get(c"WKUIDelegate") {
                class.add_protocol(proto);
            }
            Some(class.register())
        })
    }

    /// Installs `HobkinBrowserUIDelegate` on a Canvas `WKWebView` (foreground or background).
    pub fn install<R: Runtime>(
        webview: &Webview<R>,
        is_background: bool,
        allow_popups: bool,
        own_origin: Option<Url>,
    ) {
        let label = webview.label().to_owned();
        {
            let mut reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
            reg.by_label.insert(label.clone(), UiDelegateCore::default());
        }
        let _ = webview.with_webview(move |platform| {
            // SAFETY: executes on the AppKit main thread with a live WKWebView.
            unsafe {
                let Some(cls) = delegate_class() else { return };
                let wk = &*(platform.inner() as *const AnyObject);
                let prev_ptr: *mut AnyObject = msg_send![wk, UIDelegate];
                let previous_delegate = if !prev_ptr.is_null() {
                    Retained::retain(prev_ptr)
                } else {
                    None
                };
                let delegate: Option<Retained<AnyObject>> = msg_send![cls, new];
                let Some(delegate) = delegate else { return };
                let dptr = Retained::as_ptr(&delegate) as usize;
                let _: () = msg_send![wk, setUIDelegate: &*delegate];
                STORE.with(|s| {
                    let mut store = s.borrow_mut();
                    if let Some(old_ptr) = store.label_to_delegate.insert(label.clone(), dptr) {
                        store.delegates.remove(&old_ptr);
                    }
                    store.delegates.insert(
                        dptr,
                        DelegateHost {
                            parent_label: label,
                            is_background,
                            allow_popups,
                            own_origin,
                            previous_delegate,
                            _self_retained: delegate,
                        },
                    );
                });
            }
        });
    }

    /// Uninstalls the delegate on close, draining any pending dialog completion handler and closing
    /// every popup owned by this canvas so WebKit never sees a leaked handler or orphan window.
    pub fn uninstall<R: Runtime>(webview: &Webview<R>) {
        let label = webview.label().to_owned();
        let (pending_info, popup_ids) = {
            let mut reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
            reg.by_label
                .remove(&label)
                .map(|mut core| core.close())
                .unwrap_or_default()
        };
        let _ = webview.with_webview(move |platform| {
            unsafe {
                for pid in &popup_ids {
                    teardown_popup_by_id(&label, pid, true);
                }
                let leftover_popups = STORE.with(|s| s.borrow().popups.popup_ids_for_parent(&label));
                for pid in &leftover_popups {
                    teardown_popup_by_id(&label, pid, true);
                }
                let pending = STORE.with(|s| s.borrow_mut().pending_dialogs.remove(&label));
                if let Some(p) = pending {
                    dismiss_pending_dialog_sheet(&p);
                    p.callback.invoke(
                        &DialogReply::Dismiss,
                        pending_info
                            .as_ref()
                            .and_then(|i| i.default_text.as_deref())
                            .or(p.default_text.as_deref()),
                    );
                }
                let old_host = STORE.with(|s| {
                    let mut store = s.borrow_mut();
                    store
                        .label_to_delegate
                        .remove(&label)
                        .and_then(|ptr| store.delegates.remove(&ptr))
                });
                let wk = &*(platform.inner() as *const AnyObject);
                if let Some(host) = old_host {
                    let prev_ptr = host
                        .previous_delegate
                        .as_ref()
                        .map(|p| Retained::as_ptr(p) as *mut AnyObject)
                        .unwrap_or(ptr::null_mut());
                    let _: () = msg_send![wk, setUIDelegate: prev_ptr];
                }
            }
        });
    }

    /// Resolves a currently pending dialog on `webview`, or pre-arms the next dialog when none is open.
    pub fn respond_dialog<R: Runtime>(
        webview: &Webview<R>,
        reply: DialogReply,
    ) -> Result<String, String> {
        let label = webview.label().to_owned();
        let has_pending = super::pending_dialog(&label).is_some();
        if !has_pending {
            let mut reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
            let core = reg.by_label.entry(label).or_default();
            core.arm_dialog(reply.clone())?;
            return Ok(match reply {
                DialogReply::Accept(Some(t)) => {
                    format!("Armed next JavaScript dialog to accept with {t:?}.")
                }
                DialogReply::Accept(None) => "Armed next JavaScript dialog to accept.".into(),
                DialogReply::Dismiss => "Armed next JavaScript dialog to dismiss.".into(),
            });
        }
        let (tx, rx) = mpsc::channel();
        webview
            .with_webview(move |_| {
                // SAFETY: executes on the AppKit main thread.
                let outcome = unsafe { finish_pending_dialog_on_main(&label, None, reply, false) };
                let _ = tx.send(outcome);
            })
            .map_err(|e| e.to_string())?;
        match rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Some(msg)) => Ok(msg),
            Ok(None) => Ok("No JavaScript dialog was open.".into()),
            Err(_) => Err("Timed out resolving the JavaScript dialog.".into()),
        }
    }

    /// Returns a retained handle to the currently targeted `WKWebView` on the main thread (either
    /// `main_wk` or the focused managed popup `WKWebView` when `pages focus <id>` is active).
    /// Retaining ensures the `WKWebView` cannot be deallocated mid-dispatch if the popup closes.
    ///
    /// # Safety
    /// Must run on the AppKit main thread while `main_wk` is alive (or null).
    pub unsafe fn active_wk_ptr(label: &str, main_wk: *const AnyObject) -> Option<Retained<AnyObject>> {
        match super::active_target(label) {
            TargetPage::Main => Retained::retain(main_wk as *mut AnyObject),
            TargetPage::Popup(id) => {
                let popup_wk = STORE.with(|s| {
                    let store = s.borrow();
                    store
                        .popups
                        .get(label, &id)
                        .filter(|p| p.parent_label == label)
                        .map(|p| p.webview.clone())
                });
                popup_wk.or_else(|| Retained::retain(main_wk as *mut AnyObject))
            }
        }
    }

    /// Lists the main page plus any open managed popup windows for `webview`.
    pub fn list_pages<R: Runtime>(webview: &Webview<R>) -> Result<Vec<PopupInfo>, String> {
        let label = webview.label().to_owned();
        let active = super::active_target(&label);
        let (tx, rx) = mpsc::channel();
        webview
            .with_webview(move |platform| {
                // SAFETY: executes on the AppKit main thread.
                let list = unsafe {
                    let read_meta = |wk: *const AnyObject| -> (String, String) {
                        if wk.is_null() {
                            return (String::new(), String::new());
                        }
                        let url_obj: *const AnyObject = msg_send![wk, URL];
                        let abs: *const AnyObject = if !url_obj.is_null() {
                            msg_send![url_obj, absoluteString]
                        } else {
                            ptr::null()
                        };
                        let title_obj: *const AnyObject = msg_send![wk, title];
                        (ns_string_to_rust(abs), ns_string_to_rust(title_obj))
                    };
                    let (main_url, main_title) = read_meta(platform.inner() as *const AnyObject);
                    let mut items = vec![PopupInfo {
                        id: "main".to_owned(),
                        url: main_url,
                        title: main_title,
                        active: active == TargetPage::Main,
                    }];
                    let popup_ids: Vec<String> = {
                        let reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
                        reg.by_label
                            .get(&label)
                            .map(|c| c.popups.clone())
                            .unwrap_or_default()
                    };
                    STORE.with(|s| {
                        let store = s.borrow();
                        for pid in popup_ids {
                            if let Some(entry) = store
                                .popups
                                .get(&label, &pid)
                                .filter(|e| e.parent_label == label)
                            {
                                let (url, title) = read_meta(Retained::as_ptr(&entry.webview));
                                items.push(PopupInfo {
                                    id: pid.clone(),
                                    url,
                                    title,
                                    active: matches!(&active, TargetPage::Popup(cur) if cur == &pid),
                                });
                            }
                        }
                    });
                    items
                };
                let _ = tx.send(list);
            })
            .map_err(|e| e.to_string())?;
        rx.recv_timeout(Duration::from_secs(3))
            .map_err(|_| "Timed out reading open canvas pages.".to_string())
    }

    /// Closes an open popup window owned by `webview`.
    pub fn close_popup<R: Runtime>(webview: &Webview<R>, popup_id: &str) -> Result<String, String> {
        let label = webview.label().to_owned();
        if popup_id.eq_ignore_ascii_case("main") {
            return Err("Use `close` to close the main canvas page; `pages close <id>` closes a popup.".into());
        }
        let exists = {
            let reg = registry().lock().unwrap_or_else(PoisonError::into_inner);
            reg.by_label
                .get(&label)
                .is_some_and(|c| c.popups.iter().any(|p| p == popup_id))
        };
        if !exists {
            return Err(format!("No open popup matches {popup_id:?}."));
        }
        let pid = popup_id.to_owned();
        let (tx, rx) = mpsc::channel();
        webview
            .with_webview(move |_| {
                unsafe { teardown_popup_by_id(&label, &pid, true) };
                let _ = tx.send(());
            })
            .map_err(|e| e.to_string())?;
        let _ = rx.recv_timeout(Duration::from_secs(3));
        Ok(format!("Closed popup {popup_id}."))
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::{DialogReply, PopupInfo};
    use tauri::{Runtime, Url, Webview};

    pub fn install<R: Runtime>(_: &Webview<R>, _: bool, _: bool, _: Option<Url>) {}
    pub fn uninstall<R: Runtime>(_: &Webview<R>) {}
    pub fn respond_dialog<R: Runtime>(_: &Webview<R>, _: DialogReply) -> Result<String, String> {
        Err("JavaScript dialogs require the Mac window.".into())
    }
    pub fn list_pages<R: Runtime>(_: &Webview<R>) -> Result<Vec<PopupInfo>, String> {
        Ok(vec![])
    }
    pub fn close_popup<R: Runtime>(_: &Webview<R>, _: &str) -> Result<String, String> {
        Err("Popups require the Mac window.".into())
    }
}

#[cfg(target_os = "macos")]
pub use platform::active_wk_ptr;
pub use platform::{close_popup, install, list_pages, respond_dialog, uninstall};

/// Formats open pages (main + popups) cleanly for CLI and model consumption.
pub fn format_pages(pages: &[PopupInfo]) -> String {
    if pages.is_empty() {
        return "No pages open.".into();
    }
    let mut lines = Vec::with_capacity(pages.len());
    for page in pages {
        let marker = if page.active { "* " } else { "  " };
        let title = if page.title.trim().is_empty() {
            String::new()
        } else {
            format!(" {:?}", page.title.trim())
        };
        lines.push(format!("{marker}{}{title} ({})", page.id, page.url));
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dialog_lifecycle_resolves_once_handles_prearm_and_drains_on_close() {
        let mut core = UiDelegateCore::default();

        // Pre-armed reply resolves immediately and is consumed once.
        core.arm_dialog(DialogReply::Accept(Some("yes".into()))).unwrap();
        assert_eq!(
            core.on_dialog_open(DialogKind::Prompt, "Name?".into(), Some("def".into())),
            DialogArrival::ResolveNow(DialogReply::Accept(Some("yes".into())))
        );
        assert!(core.pending_dialog.is_none());
        assert!(core.armed_dialog.is_none());
        assert_eq!(core.last_handled.as_ref().unwrap().response_text.as_deref(), Some("yes"));

        // Second dialog holds pending and resolves at most once.
        let arrival = core.on_dialog_open(DialogKind::Confirm, "Delete?".into(), None);
        let DialogArrival::Hold { id, superseded_id } = arrival else {
            panic!("expected Hold");
        };
        assert_eq!(superseded_id, None);
        assert!(core.resolve_pending(Some(id), DialogReply::Accept(None)).is_some());
        assert!(core.resolve_pending(Some(id), DialogReply::Dismiss).is_none());

        // Closing drains any open dialog and refuses future holds.
        let _ = core.on_dialog_open(DialogKind::Alert, "Hi".into(), None);
        let (drained, _) = core.close();
        assert!(drained.is_some());
        assert_eq!(
            core.on_dialog_open(DialogKind::Alert, "Late".into(), None),
            DialogArrival::ResolveNow(DialogReply::Dismiss)
        );
    }

    #[test]
    fn armed_files_consume_once_expire_and_clear_on_close() {
        let mut core = UiDelegateCore::default();
        let t0 = Instant::now();
        core.arm_files(vec![PathBuf::from("/tmp/a.txt")], false, t0).unwrap();
        let taken = core.take_armed_files(t0 + Duration::from_secs(1)).unwrap();
        assert_eq!(taken.paths.len(), 1);
        assert!(core.take_armed_files(t0 + Duration::from_secs(2)).is_none());

        core.arm_files(vec![PathBuf::from("/tmp/b.txt")], false, t0).unwrap();
        assert!(core.take_armed_files(t0 + ARMED_FILES_TTL + Duration::from_secs(1)).is_none());
    }

    #[test]
    fn popup_lifecycle_enforces_limit_and_resets_focus_on_close() {
        let mut core = UiDelegateCore::default();
        let mut ids = Vec::new();
        for _ in 0..MAX_POPUPS {
            ids.push(core.register_popup().unwrap());
        }
        assert!(core.register_popup().is_none());
        core.focus_target(&ids[0]).unwrap();
        assert_eq!(core.active_target, TargetPage::Popup(ids[0].clone()));
        assert!(core.unregister_popup(&ids[0]));
        assert_eq!(core.active_target, TargetPage::Main);

        let (_, remaining) = core.close();
        assert_eq!(remaining.len(), MAX_POPUPS - 1);
        assert!(core.register_popup().is_none());
    }

    #[test]
    fn popup_classifier_spawns_only_for_popup_features_or_blank_opener() {
        assert!(!should_spawn_popup("https://example.org/docs", false, true));
        assert!(should_spawn_popup("https://accounts.google.com/o/oauth2", true, true));
        assert!(should_spawn_popup("about:blank", false, true));
        assert!(should_spawn_popup("", false, true));
        assert!(!should_spawn_popup("https://accounts.google.com/o/oauth2", true, false));
    }

    #[test]
    fn popup_table_isolates_same_popup_ids_across_canvases() {
        let mut table = PopupTable::<(&'static str, usize, usize)>::default();
        assert!(table.insert("canvas-a", "p1", 0x1000, 0x2000, ("a-entry", 0x1000, 0x2000)).is_none());
        // Second canvas also mints "p1" — must NOT overwrite or drop canvas-a's popup entry.
        assert!(table.insert("canvas-b", "p1", 0x3000, 0x4000, ("b-entry", 0x3000, 0x4000)).is_none());

        assert_eq!(table.get("canvas-a", "p1").map(|e| e.0), Some("a-entry"));
        assert_eq!(table.get("canvas-b", "p1").map(|e| e.0), Some("b-entry"));
        assert_eq!(table.key_for_window(0x1000), Some(("canvas-a".into(), "p1".into())));
        assert_eq!(table.key_for_webview(0x4000), Some(("canvas-b".into(), "p1".into())));

        // Tearing down canvas-a's "p1" must not disturb canvas-b's "p1".
        let removed = table.remove("canvas-a", "p1", |e| (e.1, e.2));
        assert_eq!(removed.map(|e| e.0), Some("a-entry"));
        assert!(table.get("canvas-a", "p1").is_none());
        assert!(table.key_for_window(0x1000).is_none());
        assert!(table.key_for_webview(0x2000).is_none());
        assert_eq!(table.get("canvas-b", "p1").map(|e| e.0), Some("b-entry"));
        assert_eq!(table.popup_ids_for_parent("canvas-b"), vec!["p1"]);
    }

    #[test]
    fn popup_dialog_ownership_matches_popup_webview_or_sheet_window_only() {
        assert!(dialog_belongs_to_popup(0x2000, None, 0x2000, 0x1000));
        assert!(dialog_belongs_to_popup(0x9999, Some(0x1000), 0x2000, 0x1000));
        // Main webview dialog must not be matched when closing a child popup.
        assert!(!dialog_belongs_to_popup(0x5000, Some(0x6000), 0x2000, 0x1000));
        assert!(!dialog_belongs_to_popup(0, None, 0, 0));
    }
}
