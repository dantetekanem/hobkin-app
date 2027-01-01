//! The Mac's notifications for what needs the user (_specs/037-notifications). The window decides what to tell and
//! when (ui/src/features/notifications); this sends what it says through tauri-plugin-notification, asks the Mac for
//! permission, and, on a click, brings the window to the front and hands the window back the notification's key.
//! Nothing in a notification is run or opened here: the window maps the key to one of its own places.

use tauri::plugin::PermissionState;
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, Webview};
use tauri_plugin_notification::{Action, ActionType, NotificationExt};

use crate::browser::{from_main, MAIN};

/// A click on one of Hobkin's notifications, with its key, for the main window's webview.
const OPEN: &str = "notice:open";
const FOCUS_CHECK: &str = "focus-check";
const FOCUS_ACTIONS: [(&str, &str); 3] = [
    ("still-on-task", "Still on task"),
    ("snooze", "Snooze 30 min"),
    ("end", "End focus block"),
];
const LONGEST_TITLE: usize = 80;
const LONGEST_BODY: usize = 240;
const LONGEST_KEY: usize = 1024;

fn clip(text: &str, most: usize) -> String {
    text.chars().filter(|c| !c.is_control()).take(most).collect()
}

/// The Mac's own permission, through UNUserNotificationCenter, which needs an app bundle: `tauri dev` runs a bare
/// binary, where it would end the app, so there it is not asked and the plugin's answer stands.
#[cfg(target_os = "macos")]
mod mac {
    use std::ptr::NonNull;
    use std::sync::mpsc;
    use std::time::Duration;

    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSBundle, NSError};
    use objc2_user_notifications::{UNAuthorizationOptions, UNAuthorizationStatus, UNNotificationSettings, UNUserNotificationCenter};

    pub(crate) fn bundled() -> bool {
        NSBundle::mainBundle().bundlePath().to_string().ends_with(".app")
    }

    /// What the Mac allows now, or None outside an app bundle or without an answer.
    pub fn status() -> Option<UNAuthorizationStatus> {
        if !bundled() {
            return None;
        }
        let (tx, rx) = mpsc::channel();
        let answer = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
            // SAFETY: UserNotifications hands a valid settings object for the length of the call.
            let _ = tx.send(unsafe { settings.as_ref() }.authorizationStatus());
        });
        UNUserNotificationCenter::currentNotificationCenter().getNotificationSettingsWithCompletionHandler(&answer);
        rx.recv_timeout(Duration::from_secs(5)).ok()
    }

    /// Shows the Mac's prompt, when Hobkin has not asked before. Some(true) when allowed.
    pub fn ask() -> Option<bool> {
        if !bundled() {
            return None;
        }
        let (tx, rx) = mpsc::channel();
        let answer = RcBlock::new(move |granted: Bool, error: *mut NSError| {
            let _ = tx.send(error.is_null().then_some(granted.as_bool()));
        });
        UNUserNotificationCenter::currentNotificationCenter()
            .requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound, &answer);
        // The user may take a while to answer the prompt.
        rx.recv_timeout(Duration::from_secs(120)).ok().flatten()
    }
}

#[cfg(target_os = "macos")]
pub(crate) use mac::bundled;

/// What the Mac allows Hobkin's notifications: `granted`, `denied`, `prompt` (not asked yet) or `unknown`. With `ask`,
/// a Mac that was never asked shows its own prompt now.
#[tauri::command]
pub async fn notice_permission<R: Runtime>(app: AppHandle<R>, webview: Webview<R>, ask: bool) -> Result<&'static str, String> {
    from_main(&webview)?;
    #[cfg(target_os = "macos")]
    {
        use objc2_user_notifications::UNAuthorizationStatus;
        match mac::status() {
            Some(UNAuthorizationStatus::NotDetermined) if ask && webview.window().is_focused().unwrap_or(false) => {
                return Ok(match mac::ask() {
                    Some(true) => "granted",
                    Some(false) => "denied",
                    None => "unknown",
                })
            }
            Some(UNAuthorizationStatus::NotDetermined) => return Ok("prompt"),
            Some(UNAuthorizationStatus::Denied) => return Ok("denied"),
            Some(_) => return Ok("granted"),
            // A bundled app must not mistake a missing native answer for the desktop plugin’s default grant.
            None if mac::bundled() => return Ok("unknown"),
            None => {}
        }
    }
    let _ = ask;
    Ok(match app.notification().permission_state() {
        Ok(PermissionState::Granted) => "granted",
        Ok(PermissionState::Denied) => "denied",
        Ok(_) => "prompt",
        Err(_) => "unknown",
    })
}

/// Shows one notification with the window's words. `key` comes back to the window when it is clicked.
#[tauri::command]
pub fn notice_send<R: Runtime>(app: AppHandle<R>, webview: Webview<R>, key: String, title: String, body: String, chime: Option<bool>, focus_check: Option<bool>) -> Result<(), String> {
    from_main(&webview)?;
    if key.is_empty() || key.len() > LONGEST_KEY {
        return Err("A notification needs a short key.".into());
    }
    let notice = app.notification()
        .builder()
        .title(clip(&title, LONGEST_TITLE))
        .body(clip(&body, LONGEST_BODY))
        .extra("key", key);
    // Let Notification Center play (or suppress) the sound with the notice, including during Focus.
    let notice = if chime == Some(true) { notice.sound("Pop") } else { notice };
    let notice = if focus_check == Some(true) { notice.action_type_id(FOCUS_CHECK) } else { notice };
    notice.show()
        .map_err(|error| error.to_string())
}

/// Takes Hobkin's notifications out of Notification Center once the window is in front, since you are there. Each one
/// left there keeps a thread waiting for its click and asks Notification Center for every delivered notification twice a
/// second, so a pile of them kept the shell busy. In `tauri dev` they are posted as Terminal, so Terminal's go too.
#[cfg(target_os = "macos")]
pub fn clear_delivered() {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject};

    let Some(class) = AnyClass::get(c"NSUserNotificationCenter") else {
        return;
    };
    // SAFETY: both are Foundation methods without arguments, sent on the main thread, and a missing center is checked.
    unsafe {
        let center: *mut AnyObject = msg_send![class, defaultUserNotificationCenter];
        if !center.is_null() {
            let _: () = msg_send![center, removeAllDeliveredNotifications];
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub fn clear_delivered() {}

/// A click on a notification brings the window to the front, shown and focused, and tells the window which one it was.
pub fn open_on_click<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    let actions = FOCUS_ACTIONS.map(|(id, title)| Action::builder(id, title).build()).to_vec();
    let _ = app.notification().register_action_types(vec![ActionType::builder(FOCUS_CHECK).actions(actions).build()]);
    let _ = app.notification().on_action(move |performed| {
        let key = performed.notification().and_then(|shown| shown.extra().get("key")).and_then(|value| value.as_str());
        let action = performed.action_id();
        if action != "tap" {
            if let Some(key) = key.filter(|key| key.len() <= LONGEST_KEY && key.starts_with("routine-alert:")) {
                if FOCUS_ACTIONS.iter().any(|(id, _)| *id == action) {
                    let _ = handle.emit_to(EventTarget::webview(MAIN), OPEN, serde_json::json!({ "key": key, "action": action }));
                }
            }
            return;
        }
        if let Some(window) = handle.get_window(MAIN) {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
        if let Some(key) = key.filter(|key| key.len() <= LONGEST_KEY) {
            let _ = handle.emit_to(EventTarget::webview(MAIN), OPEN, key);
        }
    });
}
