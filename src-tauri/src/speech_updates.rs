use std::collections::HashSet;
use std::sync::{Condvar, Mutex, PoisonError};
use tauri::{Manager, Runtime, Webview};

#[derive(Default)]
struct State {
    captures: HashSet<String>,
    applying: bool,
}

#[derive(Default)]
pub struct SpeechUpdates(Mutex<State>, Condvar);

impl SpeechUpdates {
    fn capture(&self, id: String, active: bool) -> Result<(), String> {
        let mut state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if active {
            if state.applying || (state.captures.len() >= 2 && !state.captures.contains(&id)) {
                return Err("Hobkin cannot start another capture while changing versions.".into());
            }
            state.captures.insert(id);
        } else if state.captures.remove(&id) {
            self.1.notify_all();
        }
        Ok(())
    }

    pub fn page_changed(&self) -> HashSet<String> {
        let mut state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let captures = std::mem::take(&mut state.captures);
        self.1.notify_all();
        captures
    }

    // Run only on the updater's worker thread. Drop the lock before installing: native installer code may need the UI thread.
    pub fn install<T>(&self, install: impl FnOnce() -> T) -> T {
        let state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let mut state = self
            .1
            .wait_while(state, |s| s.applying || !s.captures.is_empty())
            .unwrap_or_else(PoisonError::into_inner);
        state.applying = true;
        drop(state);
        let _permit = InstallPermit(self);
        install()
    }

    pub fn reserve_restart(&self) -> Result<(), String> {
        let mut state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if state.applying || !state.captures.is_empty() {
            return Err("Hobkin is still recording, transcribing, or finishing an update.".into());
        }
        state.applying = true;
        Ok(())
    }
}

struct InstallPermit<'a>(&'a SpeechUpdates);
impl Drop for InstallPermit<'_> {
    fn drop(&mut self) {
        let mut state = self.0 .0.lock().unwrap_or_else(PoisonError::into_inner);
        state.applying = false;
        self.0 .1.notify_all();
    }
}

#[tauri::command]
pub fn speech_capture<R: Runtime>(
    webview: Webview<R>,
    id: String,
    active: bool,
) -> Result<(), String> {
    crate::browser::from_main(&webview)?;
    if id.len() != 36
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
    {
        return Err("Invalid speech capture ID.".into());
    }
    let state = webview.state::<SpeechUpdates>();
    if active {
        state.capture(id.clone(), true)?;
        if let Err(error) =
            crate::write_host_frame(webview.app_handle(), &format!("speech:begin:{id}\n"))
        {
            state.capture(id, false)?;
            return Err(error);
        }
    } else {
        let written = crate::write_host_frame(webview.app_handle(), &format!("speech:end:{id}\n"));
        state.capture(id, false)?;
        written?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capturing_and_processing_block_install_and_restart() {
        let gate = SpeechUpdates::default();
        gate.capture("dictation".into(), true).unwrap();
        let (started, entered) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            scope.spawn(|| gate.install(|| started.send(()).unwrap()));
            gate.capture("other".into(), false).unwrap();
            assert!(gate.reserve_restart().is_err());
            assert!(entered.try_recv().is_err());
            gate.capture("dictation".into(), false).unwrap();
        });
        entered.try_recv().unwrap();
        gate.reserve_restart().unwrap();
        assert!(gate.capture("voice".into(), true).is_err());
    }
}
