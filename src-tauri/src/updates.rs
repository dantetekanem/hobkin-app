//! Installed builds share one updater worker between Settings and the release timer.
//! QA has no timer. Only the main webview may ask; it gets no plugin capabilities.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime};

use tauri::async_runtime::{channel, Receiver, Sender};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, Webview};
use tauri_plugin_updater::UpdaterExt;

use crate::browser::{from_main, MAIN};

const FIRST_LOOK: Duration = Duration::from_secs(15);
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);
const DISABLED: &str = "This build does not use release updates.";
type Answer = Result<Option<String>, String>;

fn scheduled_delay(delay: Duration) -> Option<Duration> {
    (!cfg!(feature = "qa-manual-updates")).then_some(delay)
}

#[derive(Default)]
enum Phase {
    #[default]
    Disabled,
    Waiting,
    // Each manual caller gets the result of this attempt, even if the next one starts immediately.
    Checking(Vec<Sender<Answer>>),
    Ready(String),
}

#[derive(Default)]
pub struct Updates(Mutex<Phase>, Condvar);

impl Updates {
    fn phase(&self) -> MutexGuard<'_, Phase> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn enable(&self) {
        *self.phase() = Phase::Waiting;
    }

    fn status(&self) -> Answer {
        match &*self.phase() {
            Phase::Disabled => Err(DISABLED.into()),
            Phase::Ready(version) => Ok(Some(version.clone())),
            _ => Ok(None),
        }
    }

    fn request(&self) -> Result<Receiver<Answer>, String> {
        let (reply, receive) = channel(1);
        let mut phase = self.phase();
        match &mut *phase {
            Phase::Disabled => return Err(DISABLED.into()),
            Phase::Ready(version) => {
                let _ = reply.try_send(Ok(Some(version.clone())));
            }
            Phase::Waiting => {
                *phase = Phase::Checking(vec![reply]);
                self.1.notify_one();
            }
            Phase::Checking(callers) => {
                callers.retain(|sender| !sender.is_closed());
                if callers.len() >= 8 {
                    return Err("An update check is already in progress.".into());
                }
                callers.push(reply);
            }
        }
        Ok(receive)
    }

    /// Only the worker calls this. A click can arrive before, during or after the wait.
    fn begin(&self, delay: Option<Duration>) -> bool {
        let deadline = delay.map(|delay| SystemTime::now() + delay);
        let mut phase = self.phase();
        while matches!(*phase, Phase::Waiting) {
            let Some(deadline) = deadline else {
                // QA waits for a request, even across sleep or a spurious wakeup.
                phase = self.1.wait(phase).unwrap_or_else(PoisonError::into_inner);
                continue;
            };
            let Ok(left) = deadline.duration_since(SystemTime::now()) else {
                *phase = Phase::Checking(Vec::new());
                break;
            };
            // Revisit wall time after sleep: a Mac asleep for six hours should check soon after wake.
            (phase, _) = self
                .1
                .wait_timeout(phase, left.min(Duration::from_secs(60)))
                .unwrap_or_else(PoisonError::into_inner);
        }
        matches!(*phase, Phase::Checking(_))
    }

    fn finish(&self, result: &Answer) {
        let next = match result {
            Ok(Some(version)) => Phase::Ready(version.clone()),
            _ => Phase::Waiting,
        };
        let previous = std::mem::replace(&mut *self.phase(), next);
        if let Phase::Checking(callers) = previous {
            for reply in callers {
                let _ = reply.try_send(result.clone());
            }
        }
    }
}

pub fn start(app: &AppHandle) {
    // A development or unconfigured build cannot request a release.
    if cfg!(debug_assertions) || !app.config().plugins.0.contains_key("updater") {
        return;
    }
    if let Err(error) = app.plugin(tauri_plugin_updater::Builder::new().build()) {
        note(app, &format!("The updater could not start: {error}"));
        return;
    }
    app.state::<Updates>().enable();
    let app = app.clone();
    std::thread::spawn(move || {
        let updates = app.state::<Updates>();
        let mut delay = FIRST_LOOK;
        while updates.begin(scheduled_delay(delay)) {
            let result = tauri::async_runtime::block_on(look(&app));
            updates.finish(&result);
            match result {
                Ok(Some(version)) => {
                    note(
                        &app,
                        &format!("Version {version} is installed and opens with the next restart."),
                    );
                    let _ = app.emit_to(
                        EventTarget::webview(MAIN),
                        "update-ready",
                        serde_json::json!({ "version": version }),
                    );
                    return;
                }
                Ok(None) => {}
                Err(message) => note(&app, &message),
            }
            delay = EVERY;
        }
    });
}

/// A missing feed or bad signature is never reported as "up to date". Keep URLs and
/// provider error text out of the window and the log.
fn check_error(error: tauri_plugin_updater::Error) -> &'static str {
    match error {
        tauri_plugin_updater::Error::ReleaseNotFound => {
            "The update feed is unavailable. Try again later."
        }
        _ => "Hobkin couldn’t check for updates. Try again later.",
    }
}

async fn look(app: &AppHandle) -> Answer {
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| "Hobkin couldn’t start the updater.")?;
    let Some(mut update) = updater.check().await.map_err(check_error)? else {
        return Ok(None);
    };
    update.timeout = Some(Duration::from_secs(15 * 60));
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|_| "Hobkin couldn’t download or verify the update.")?;
    app.state::<crate::speech_updates::SpeechUpdates>()
        .install(|| update.install(bytes))
        .map_err(|_| "Hobkin couldn’t install the update. Make sure it’s in Applications.")?;
    Ok(Some(update.version))
}

fn note(app: &AppHandle, line: &str) {
    let Ok(dir) = app.path().app_log_dir() else {
        return;
    };
    let _ = fs::create_dir_all(&dir);
    if let Ok(mut file) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("updates.log"))
    {
        let _ = writeln!(file, "{line}");
    }
}

/// Read-only, including when a window loads after the ready event.
#[tauri::command]
pub fn update_status<R: Runtime>(app: AppHandle<R>, webview: Webview<R>) -> Answer {
    from_main(&webview)?;
    app.state::<Updates>().status()
}

#[tauri::command]
pub async fn update_check<R: Runtime>(app: AppHandle<R>, webview: Webview<R>) -> Answer {
    from_main(&webview)?;
    let mut reply = app.state::<Updates>().request()?;
    reply.recv().await.ok_or("The update check stopped.")?
}

#[tauri::command]
pub fn update_restart<R: Runtime>(app: AppHandle<R>, webview: Webview<R>) -> Result<(), String> {
    from_main(&webview)?;
    app.state::<Updates>()
        .status()?
        .ok_or("No update is ready.")?;
    app.state::<crate::speech_updates::SpeechUpdates>()
        .reserve_restart()?;
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_feed_is_reported_separately_from_a_successful_check() {
        use tauri_plugin_updater::Error;
        assert!(check_error(Error::ReleaseNotFound).contains("update feed"));
        assert!(!check_error(Error::Network("private details".into())).contains("private"));
    }

    #[test]
    fn unconfigured_builds_cannot_check_or_restart() {
        let updates = Updates::default();
        assert!(updates.status().is_err());
        assert!(updates.request().is_err());
        assert!(!updates.begin(Some(Duration::ZERO)));
    }

    #[test]
    fn release_checks_are_timed_but_qa_has_no_startup_or_retry_deadline() {
        for delay in [FIRST_LOOK, EVERY] {
            #[cfg(feature = "qa-manual-updates")]
            assert_eq!(scheduled_delay(delay), None);
            #[cfg(not(feature = "qa-manual-updates"))]
            assert_eq!(scheduled_delay(delay), Some(delay));
        }
    }

    #[test]
    fn manual_only_accepts_a_click_before_waiting_and_needs_another_after_failure() {
        let updates = Updates::default();
        updates.enable();
        assert_eq!(updates.status(), Ok(None));
        let mut first = updates.request().unwrap();
        assert!(updates.begin(None));
        let mut joined = updates.request().unwrap();
        let error = Err("offline".to_string());
        updates.finish(&error);
        assert_eq!(first.try_recv(), Ok(error.clone()));
        assert_eq!(joined.try_recv(), Ok(error));
        assert!(matches!(*updates.phase(), Phase::Waiting));

        let mut retry = updates.request().unwrap();
        assert!(updates.begin(None));
        let installed = Ok(Some("0.8.0".to_string()));
        updates.finish(&installed);
        assert_eq!(retry.try_recv(), Ok(installed.clone()));
        assert_eq!(updates.status(), installed);
        assert!(!updates.begin(None));
    }

    #[test]
    fn manual_requests_wake_the_worker_and_share_one_result_with_the_timer() {
        let updates = Updates::default();
        updates.enable();
        let mut early = updates.request().unwrap();
        assert!(updates.begin(Some(Duration::from_secs(1)))); // the click preceded the worker's wait
        let mut also = updates.request().unwrap();
        assert_eq!(updates.status(), Ok(None));
        updates.finish(&Ok(None));
        assert_eq!(early.try_recv(), Ok(Ok(None)));
        assert_eq!(also.try_recv(), Ok(Ok(None)));

        assert!(updates.begin(Some(Duration::ZERO))); // a scheduled check already started
        let mut joined = updates.request().unwrap();
        let failure = Err("offline".to_string());
        updates.finish(&failure);
        assert_eq!(joined.try_recv(), Ok(failure));
        assert_eq!(updates.status(), Ok(None));

        let mut retry = updates.request().unwrap();
        assert!(updates.begin(Some(Duration::from_secs(1))));
        let installed = Ok(Some("1.2.3".to_string()));
        updates.finish(&installed);
        assert_eq!(retry.try_recv(), Ok(installed.clone()));
        assert_eq!(updates.status(), installed);
        assert_eq!(updates.request().unwrap().try_recv(), Ok(installed));
        assert!(!updates.begin(Some(Duration::ZERO)));
    }

    #[test]
    fn a_dropped_window_never_holds_up_the_install_or_the_next_check() {
        let updates = Updates::default();
        updates.enable();
        assert!(updates.begin(Some(Duration::ZERO)));
        for _ in 0..32 {
            drop(updates.request().unwrap());
        }
        let mut current = updates.request().unwrap();
        updates.finish(&Ok(None));
        assert_eq!(current.try_recv(), Ok(Ok(None)));
    }
}
