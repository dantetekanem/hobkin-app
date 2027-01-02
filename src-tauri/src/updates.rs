//! Installed QA and release builds use one worker for both the timer and Settings.
//! Only the main webview may ask; it gets no plugin capabilities.

#[cfg(target_os = "macos")]
mod wake;

use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use tauri::async_runtime::{channel, Receiver, Sender};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, Webview};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::browser::{from_main, MAIN};

const FIRST_LOOK: Duration = Duration::from_secs(15);
const EVERY: Duration = Duration::from_secs(2 * 60 * 60);
const DECLINES: &str = "declined-updates.txt";
const DISABLED: &str = "This build does not use release updates.";

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
enum Status {
    #[default]
    Idle,
    Current,
    Offer {
        version: String,
    },
    Installing {
        version: String,
    },
    Ready {
        version: String,
    },
    Failed {
        message: String,
    },
}

/// A revision names one offer, even when a retry returns the same version.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Snapshot {
    revision: u64,
    #[serde(flatten)]
    status: Status,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Choice {
    Update,
    Decline,
}

#[derive(Debug, PartialEq)]
enum Job {
    Check,
    Install(String),
}

#[derive(Default)]
enum Phase {
    #[default]
    Disabled,
    Waiting(SystemTime),
    Checking(Vec<Sender<Snapshot>>),
    Approved,
    Installing,
    Done,
}

#[derive(Default)]
struct State {
    phase: Phase,
    snapshot: Snapshot,
    declined: HashSet<String>,
}

impl State {
    fn publish(&mut self, status: Status) -> Snapshot {
        self.snapshot.revision += 1;
        self.snapshot.status = status;
        self.snapshot.clone()
    }

    /// Only the worker takes a due deadline. A wake alone never starts a check.
    fn next_wait(&mut self, now: SystemTime) -> Option<Duration> {
        let Phase::Waiting(deadline) = self.phase else {
            return None;
        };
        let remaining = deadline.duration_since(now).unwrap_or_default();
        if remaining.is_zero() {
            self.phase = Phase::Checking(Vec::new());
            None
        } else {
            Some(remaining)
        }
    }
}

#[derive(Default)]
pub struct Updates(Mutex<State>, Condvar);

impl Updates {
    fn phase(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn enable(&self, now: SystemTime) {
        self.phase().phase = Phase::Waiting(now + FIRST_LOOK);
    }

    // The file contains only versions declined by the user, never an approval.
    fn restore_declines(&self, saved: &str) {
        self.phase()
            .declined
            .extend(saved.lines().map(str::to_owned));
    }

    fn status(&self) -> Result<Snapshot, String> {
        let state = self.phase();
        if matches!(state.phase, Phase::Disabled) {
            return Err(DISABLED.into());
        }
        Ok(state.snapshot.clone())
    }

    fn ready(&self, version: &str) -> bool {
        matches!(&self.phase().snapshot.status, Status::Ready { version: v } if v == version)
    }

    fn request(&self) -> Result<Receiver<Snapshot>, String> {
        let (reply, receive) = channel(1);
        let mut state = self.phase();
        match &mut state.phase {
            Phase::Disabled => return Err(DISABLED.into()),
            Phase::Done => {
                let _ = reply.try_send(state.snapshot.clone());
            }
            Phase::Approved | Phase::Installing => {
                return Err("An update is being installed.".into())
            }
            Phase::Waiting(_) => {
                state.phase = Phase::Checking(vec![reply]);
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

    fn choose(&self, version: &str, revision: u64, choice: Choice) -> Result<Snapshot, String> {
        let mut state = self.phase();
        if !matches!(state.phase, Phase::Waiting(_))
            || state.snapshot.revision != revision
            || !matches!(&state.snapshot.status, Status::Offer { version: v } if v == version)
        {
            return Err("That update offer has expired. Check for updates again.".into());
        }
        let status = match choice {
            Choice::Decline => {
                state.declined.insert(version.into());
                Status::Idle
            }
            Choice::Update => {
                state.phase = Phase::Approved;
                self.1.notify_one();
                Status::Installing {
                    version: version.into(),
                }
            }
        };
        Ok(state.publish(status))
    }

    /// Only the worker calls this. A click can arrive before, during or after the wait.
    fn begin(&self) -> Option<Job> {
        let mut state = self.phase();
        while let Some(remaining) = state.next_wait(SystemTime::now()) {
            (state, _) = self
                .1
                .wait_timeout(state, remaining)
                .unwrap_or_else(PoisonError::into_inner);
        }
        match (&state.phase, &state.snapshot.status) {
            (Phase::Checking(_), _) => Some(Job::Check),
            (Phase::Approved, Status::Installing { version }) => {
                let job = Job::Install(version.clone());
                state.phase = Phase::Installing;
                Some(job)
            }
            _ => None,
        }
    }

    fn finish_check(&self, result: Result<Option<String>, String>, now: SystemTime) -> Snapshot {
        let mut state = self.phase();
        let Phase::Checking(callers) = &mut state.phase else {
            return state.snapshot.clone();
        };
        let callers = std::mem::take(callers);
        let status = match result {
            Ok(Some(version)) if callers.is_empty() && state.declined.contains(&version) => {
                Status::Idle
            }
            Ok(Some(version)) => Status::Offer { version },
            Ok(None) => Status::Current,
            Err(message) => Status::Failed { message },
        };
        state.phase = Phase::Waiting(now + EVERY);
        let snapshot = state.publish(status);
        for reply in callers {
            let _ = reply.try_send(snapshot.clone());
        }
        snapshot
    }

    fn finish_install(&self, result: Result<(), String>, now: SystemTime) -> Snapshot {
        let mut state = self.phase();
        let (Phase::Installing, Status::Installing { version }) =
            (&state.phase, &state.snapshot.status)
        else {
            return state.snapshot.clone();
        };
        let status = match result {
            Ok(()) => Status::Ready {
                version: version.clone(),
            },
            Err(message) => Status::Failed { message },
        };
        state.phase = if matches!(status, Status::Ready { .. }) {
            Phase::Done
        } else {
            Phase::Waiting(now + EVERY)
        };
        state.publish(status)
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
        if let Ok(dir) = app.path().app_config_dir() {
            if let Ok(saved) = fs::read_to_string(dir.join(DECLINES)) {
                updates.restore_declines(&saved);
            }
        }
        // The relative wait may pause during sleep. Recheck the same wall deadline
        // on a Mac wake instead of cutting a two-hour wait into minute-long polls.
        #[cfg(target_os = "macos")]
        let _wake = wake::observe(app.clone());
        // Keep the exact plugin metadata on this worker. Neither the window nor a
        // second look at a moving feed can substitute an archive after approval.
        let mut pending = None;
        while let Some(job) = updates.begin() {
            let snapshot = match job {
                Job::Check => {
                    let result = tauri::async_runtime::block_on(look(&app));
                    pending = None;
                    let version = result.map(|update| {
                        pending = update;
                        pending.as_ref().map(|update| update.version.clone())
                    });
                    updates.finish_check(version, SystemTime::now())
                }
                Job::Install(version) => {
                    let result = match pending.take() {
                        Some(update) if update.version == version => {
                            tauri::async_runtime::block_on(install(&app, update))
                        }
                        _ => Err("That update is no longer available. Check again.".into()),
                    };
                    updates.finish_install(result, SystemTime::now())
                }
            };
            match &snapshot.status {
                Status::Ready { version } => note(
                    &app,
                    &format!("Version {version} is installed and opens with the next restart."),
                ),
                Status::Failed { message } => note(&app, message),
                _ => {}
            }
            let _ = app.emit_to(EventTarget::webview(MAIN), "update-changed", snapshot);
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

async fn look(app: &AppHandle) -> Result<Option<Update>, String> {
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| "Hobkin couldn’t start the updater.")?;
    updater
        .check()
        .await
        .map_err(|error| check_error(error).into())
}

async fn install(app: &AppHandle, mut update: Update) -> Result<(), String> {
    update.timeout = Some(Duration::from_secs(15 * 60));
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|_| "Hobkin couldn’t download or verify the update.")?;
    app.state::<crate::speech_updates::SpeechUpdates>()
        .install(|| update.install(bytes))
        .map_err(|_| "Hobkin couldn’t install the update. Make sure it’s in Applications.")?;
    Ok(())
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
pub fn update_status<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
) -> Result<Snapshot, String> {
    from_main(&webview)?;
    app.state::<Updates>().status()
}

#[tauri::command]
pub async fn update_check<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
) -> Result<Snapshot, String> {
    from_main(&webview)?;
    let mut reply = app.state::<Updates>().request()?;
    reply
        .recv()
        .await
        .ok_or_else(|| "The update check stopped.".into())
}

#[tauri::command]
pub async fn update_choose<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    version: String,
    revision: u64,
    choice: Choice,
) -> Result<Snapshot, String> {
    from_main(&webview)?;
    let snapshot = app.state::<Updates>().choose(&version, revision, choice)?;
    // Only a validated offer can reach this write. If storage fails the in-memory
    // decline still applies for the rest of this launch.
    if matches!(snapshot.status, Status::Idle) {
        if let Ok(dir) = app.path().app_config_dir() {
            let _ = tauri::async_runtime::spawn_blocking(move || -> std::io::Result<()> {
                fs::create_dir_all(&dir)?;
                let mut file = OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(dir.join(DECLINES))?;
                writeln!(file, "{version}")
            })
            .await;
        }
    }
    Ok(snapshot)
}

#[tauri::command]
pub fn update_restart<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    version: String,
) -> Result<(), String> {
    from_main(&webview)?;
    if !app.state::<Updates>().ready(&version) {
        return Err("That update is not ready.".into());
    }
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
        assert_eq!(updates.begin(), None);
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
        assert_eq!(updates.begin(), Some(Job::Check));

        for (end, result) in [(20, Ok(None)), (7240, Err("offline".to_string()))] {
            updates.finish_check(result, at(end));
            assert_eq!(wait(end), Some(Duration::from_secs(7200)));
            assert_eq!(wait(end + 15), Some(Duration::from_secs(7185)));
            assert_eq!(wait(end + 7199), Some(Duration::from_secs(1)));
            assert_eq!(wait(end + 7200), None);
            assert_eq!(updates.begin(), Some(Job::Check));
        }
        updates.finish_check(Ok(Some("1.2.3".into())), at(14500));
        assert_eq!(wait(14500), Some(EVERY));
    }

    #[test]
    fn automatic_discovery_waits_for_consent_and_decline_allows_only_a_fresh_offer() {
        let updates = Updates::default();
        updates.enable(at(0));
        assert_eq!(updates.begin(), Some(Job::Check));
        let version = "1.2.3";
        let offer = updates.finish_check(Ok(Some(version.into())), at(20));
        assert!(matches!(&offer.status, Status::Offer { version: v } if v == version));
        assert_eq!(updates.phase().next_wait(at(20)), Some(EVERY));
        assert!(!updates.ready(version));
        assert!(updates
            .choose("2.0.0", offer.revision, Choice::Update)
            .is_err());
        updates
            .choose(version, offer.revision, Choice::Decline)
            .unwrap();
        assert!(updates
            .choose(version, offer.revision, Choice::Update)
            .is_err());
        assert_eq!(updates.phase().next_wait(at(20)), Some(EVERY));
        assert_eq!(updates.begin(), Some(Job::Check));
        let skipped = updates.finish_check(Ok(Some(version.into())), at(7230));
        assert_eq!(skipped.status, Status::Idle);
        let mut retry = updates.request().unwrap();
        assert_eq!(updates.begin(), Some(Job::Check));
        let fresh = updates.finish_check(Ok(Some(version.into())), at(7240));
        assert_eq!(retry.try_recv(), Ok(fresh.clone()));
        assert!(updates
            .choose(version, offer.revision, Choice::Update)
            .is_err());
        updates
            .choose(version, fresh.revision, Choice::Update)
            .unwrap();
        assert!(updates
            .choose(version, fresh.revision, Choice::Update)
            .is_err());
        assert!(updates.request().is_err());
        assert_eq!(updates.begin(), Some(Job::Install(version.into())));
        assert!(!updates.ready(version));
        updates.finish_install(Ok(()), at(7250));
        assert!(updates.ready(version));
        assert!(!updates.ready("2.0.0"));
        assert_eq!(updates.begin(), None);
    }

    #[test]
    fn remembered_declines_survive_relaunch_but_never_hide_a_different_release() {
        let updates = Updates::default();
        updates.enable(at(0));
        updates.restore_declines("1.0.1\n1.0.2\n");
        for version in ["1.0.2", "1.0.1"] {
            assert_eq!(updates.begin(), Some(Job::Check));
            let skipped = updates.finish_check(Ok(Some(version.into())), at(1));
            assert_eq!(skipped.status, Status::Idle);
        }
        assert_eq!(updates.begin(), Some(Job::Check));
        let next = updates.finish_check(Ok(Some("1.0.3".into())), at(2));
        assert_eq!(
            next.status,
            Status::Offer {
                version: "1.0.3".into()
            }
        );
        assert!(updates
            .choose("1.0.2", next.revision, Choice::Update)
            .is_err());
        assert_eq!(updates.finish_install(Ok(()), at(3)), next);
        assert!(!updates.ready("1.0.3"));
    }

    #[test]
    fn a_click_before_launch_check_replaces_it_and_sleep_skips_missed_intervals() {
        let updates = Updates::default();
        updates.enable(at(0));
        let mut manual = updates.request().unwrap();
        assert_eq!(updates.begin(), Some(Job::Check));
        updates.finish_check(Ok(None), at(1));
        assert_eq!(manual.try_recv().unwrap().status, Status::Current);
        let wait = |seconds| updates.phase().next_wait(at(seconds));
        assert_eq!(wait(15), Some(Duration::from_secs(7186)));
        assert_eq!(wait(86400), None);
        assert_eq!(updates.begin(), Some(Job::Check));
        let mut joined = updates.request().unwrap();
        updates.finish_check(Ok(None), at(86401));
        assert_eq!(joined.try_recv().unwrap().status, Status::Current);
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
                assert_eq!(updates.begin(), Some(Job::Check));
                checks += 1;
                updates.finish_check(Ok(None), at(elapsed));
            }
        }
        assert_eq!((checks, timers), (12, 13)); // the last timer extends into day two
    }

    #[test]
    fn manual_requests_wake_the_worker_and_share_one_result_with_the_timer() {
        let updates = Updates::default();
        updates.enable(SystemTime::UNIX_EPOCH);
        let mut early = updates.request().unwrap();
        assert_eq!(updates.begin(), Some(Job::Check)); // the click preceded the worker's wait
        let mut also = updates.request().unwrap();
        assert_eq!(updates.status().unwrap().status, Status::Idle);
        updates.finish_check(Ok(None), SystemTime::UNIX_EPOCH);
        assert_eq!(early.try_recv().unwrap().status, Status::Current);
        assert_eq!(also.try_recv().unwrap().status, Status::Current);

        assert_eq!(updates.begin(), Some(Job::Check)); // a scheduled check already started
        let mut joined = updates.request().unwrap();
        let failure = updates.finish_check(Err("offline".into()), SystemTime::now());
        assert_eq!(joined.try_recv(), Ok(failure.clone()));
        assert_eq!(updates.status(), Ok(failure));

        let mut retry = updates.request().unwrap();
        assert_eq!(updates.begin(), Some(Job::Check));
        let offer = updates.finish_check(Ok(Some("1.2.3".into())), SystemTime::now());
        assert_eq!(retry.try_recv(), Ok(offer.clone()));
        updates
            .choose("1.2.3", offer.revision, Choice::Update)
            .unwrap();
        assert_eq!(updates.begin(), Some(Job::Install("1.2.3".into())));
        updates.finish_install(Err("bad signature".into()), SystemTime::now());
        assert!(!updates.ready("1.2.3"));
        assert!(updates
            .choose("1.2.3", offer.revision, Choice::Update)
            .is_err());
        assert!(updates.request().is_ok());
        assert_eq!(updates.begin(), Some(Job::Check));
    }

    #[test]
    fn a_dropped_window_never_holds_up_the_install_or_the_next_check() {
        let updates = Updates::default();
        updates.enable(SystemTime::UNIX_EPOCH);
        assert_eq!(updates.begin(), Some(Job::Check));
        for _ in 0..32 {
            drop(updates.request().unwrap());
        }
        let mut current = updates.request().unwrap();
        updates.finish_check(Ok(None), SystemTime::UNIX_EPOCH);
        assert_eq!(current.try_recv().unwrap().status, Status::Current);
    }
}
