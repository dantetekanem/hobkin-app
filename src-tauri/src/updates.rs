//! Installed QA and release builds use one worker for both the timer and Settings.
//! Only the main webview may ask; it gets no plugin capabilities.

#[cfg(target_os = "macos")]
mod wake;

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime};

use tauri::async_runtime::{channel, Receiver, Sender};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, Webview};
use tauri_plugin_updater::UpdaterExt;

use crate::browser::{from_main, MAIN};

const FIRST_LOOK: Duration = Duration::from_secs(15);
const EVERY: Duration = Duration::from_secs(2 * 60 * 60);
const DISABLED: &str = "This build does not use release updates.";
type Answer = Result<Option<String>, String>;

#[derive(Default)]
enum Phase {
    #[default]
    Disabled,
    Waiting(SystemTime),
    // Each manual caller gets the result of this attempt, even if the next one starts immediately.
    Checking(Vec<Sender<Answer>>),
    Ready(String),
}

impl Phase {
    /// Only the worker takes a due deadline. A wake alone never starts a check.
    fn next_wait(&mut self, now: SystemTime) -> Option<Duration> {
        let Self::Waiting(deadline) = *self else {
            return None;
        };
        let remaining = deadline.duration_since(now).unwrap_or_default();
        if remaining.is_zero() {
            *self = Self::Checking(Vec::new());
            None
        } else {
            Some(remaining)
        }
    }
}

#[derive(Default)]
pub struct Updates(Mutex<Phase>, Condvar);

impl Updates {
    fn phase(&self) -> MutexGuard<'_, Phase> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn enable(&self, now: SystemTime) {
        *self.phase() = Phase::Waiting(now + FIRST_LOOK);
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
            Phase::Waiting(_) => {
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
    fn begin(&self) -> bool {
        let mut phase = self.phase();
        while let Some(remaining) = phase.next_wait(SystemTime::now()) {
            (phase, _) = self
                .1
                .wait_timeout(phase, remaining)
                .unwrap_or_else(PoisonError::into_inner);
        }
        matches!(*phase, Phase::Checking(_))
    }

    fn finish(&self, result: &Answer, now: SystemTime) {
        let next = match result {
            Ok(Some(version)) => Phase::Ready(version.clone()),
            _ => Phase::Waiting(now + EVERY),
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
    app.state::<Updates>().enable(SystemTime::now());
    let app = app.clone();
    std::thread::spawn(move || {
        let updates = app.state::<Updates>();
        // The relative wait may pause during sleep. Recheck the same wall deadline
        // on a Mac wake instead of cutting a two-hour wait into minute-long polls.
        #[cfg(target_os = "macos")]
        let _wake = wake::observe(app.clone());
        while updates.begin() {
            let result = tauri::async_runtime::block_on(look(&app));
            updates.finish(&result, SystemTime::now());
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
        assert!(!updates.begin());
    }

    fn at(seconds: u64) -> SystemTime {
        SystemTime::UNIX_EPOCH + Duration::from_secs(seconds)
    }

    #[test]
    fn startup_runs_once_then_each_completed_attempt_sleeps_two_hours() {
        let updates = Updates::default();
        updates.enable(at(0));
        let wait = |seconds| updates.phase().next_wait(at(seconds));
        assert_eq!(wait(0), Some(Duration::from_secs(15)));
        assert_eq!(wait(14), Some(Duration::from_secs(1)));
        assert_eq!(wait(15), None);
        assert!(updates.begin());

        for (end, result) in [(20, Ok(None)), (7240, Err("offline".to_string()))] {
            updates.finish(&result, at(end));
            assert_eq!(wait(end), Some(Duration::from_secs(7200)));
            assert_eq!(wait(end + 15), Some(Duration::from_secs(7185)));
            assert_eq!(wait(end + 7199), Some(Duration::from_secs(1)));
            assert_eq!(wait(end + 7200), None);
            assert!(updates.begin());
        }
        updates.finish(&Ok(Some("1.2.3".into())), at(14500));
        assert!(!updates.begin());
    }

    #[test]
    fn a_click_before_launch_check_replaces_it_and_sleep_skips_missed_intervals() {
        let updates = Updates::default();
        updates.enable(at(0));
        let mut manual = updates.request().unwrap();
        assert!(updates.begin());
        updates.finish(&Ok(None), at(1));
        assert_eq!(manual.try_recv(), Ok(Ok(None)));
        let wait = |seconds| updates.phase().next_wait(at(seconds));
        assert_eq!(wait(15), Some(Duration::from_secs(7186)));
        assert_eq!(wait(86400), None);
        assert!(updates.begin());
        let mut joined = updates.request().unwrap();
        updates.finish(&Ok(None), at(86401));
        assert_eq!(joined.try_recv(), Ok(Ok(None)));
        assert_eq!(wait(86401), Some(Duration::from_secs(7200)));
    }

    #[test]
    fn a_day_without_updates_has_twelve_checks_and_no_intermediate_timer_ticks() {
        let updates = Updates::default();
        updates.enable(at(0));
        let (mut elapsed, mut checks, mut timers) = (0, 0, 0);
        while elapsed < 86400 {
            let next = updates.phase().next_wait(at(elapsed));
            if let Some(delay) = next {
                assert!(delay.as_secs() > 0);
                elapsed += delay.as_secs();
                timers += 1;
            } else {
                assert!(updates.begin());
                checks += 1;
                updates.finish(&Ok(None), at(elapsed));
            }
        }
        assert_eq!((checks, timers), (12, 13)); // the last timer extends into day two
    }

    #[test]
    fn manual_requests_wake_the_worker_and_share_one_result_with_the_timer() {
        let updates = Updates::default();
        updates.enable(SystemTime::UNIX_EPOCH);
        let mut early = updates.request().unwrap();
        assert!(updates.begin()); // the click preceded the worker's wait
        let mut also = updates.request().unwrap();
        assert_eq!(updates.status(), Ok(None));
        updates.finish(&Ok(None), SystemTime::UNIX_EPOCH);
        assert_eq!(early.try_recv(), Ok(Ok(None)));
        assert_eq!(also.try_recv(), Ok(Ok(None)));

        assert!(updates.begin()); // a scheduled check already started
        let mut joined = updates.request().unwrap();
        let failure = Err("offline".to_string());
        updates.finish(&failure, SystemTime::now());
        assert_eq!(joined.try_recv(), Ok(failure));
        assert_eq!(updates.status(), Ok(None));

        let mut retry = updates.request().unwrap();
        assert!(updates.begin());
        let installed = Ok(Some("1.2.3".to_string()));
        updates.finish(&installed, SystemTime::now());
        assert_eq!(retry.try_recv(), Ok(installed.clone()));
        assert_eq!(updates.status(), installed);
        assert_eq!(updates.request().unwrap().try_recv(), Ok(installed));
        assert!(!updates.begin());
    }

    #[test]
    fn a_dropped_window_never_holds_up_the_install_or_the_next_check() {
        let updates = Updates::default();
        updates.enable(SystemTime::UNIX_EPOCH);
        assert!(updates.begin());
        for _ in 0..32 {
            drop(updates.request().unwrap());
        }
        let mut current = updates.request().unwrap();
        updates.finish(&Ok(None), SystemTime::UNIX_EPOCH);
        assert_eq!(current.try_recv(), Ok(Ok(None)));
    }
}
