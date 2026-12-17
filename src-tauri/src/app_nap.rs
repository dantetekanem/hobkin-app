//! macOS App Nap suppression for Hobkin's background host/browser dispatcher.
//!
//! When the main window is hidden (`Cmd+W` -> `window.hide()`), minimized, or occluded on another Space,
//! macOS App Nap throttles timers, WebSockets, and offscreen WKWebViews unless the process holds an
//! `NSProcessInfo` activity assertion. Using `NSActivityUserInitiatedAllowingIdleSystemSleep` keeps
//! background Canvas and unattended Routine browser requests responsive without preventing idle Mac sleep.

/// `NSActivityUserInitiatedAllowingIdleSystemSleep` (`NSActivityUserInitiated & ~NSActivityIdleSystemSleepDisabled`).
pub(crate) const ACTIVITY_OPTIONS: u64 = 0x00FF_FFFF & !(1 << 20);

#[cfg(target_os = "macos")]
mod imp {
    use std::sync::{Mutex, PoisonError};

    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2_foundation::NSString;

    use super::ACTIVITY_OPTIONS;

    struct ActivityToken(Retained<AnyObject>);

    // SAFETY: Apple's Foundation documentation specifies that `NSProcessInfo` is thread-safe and the
    // opaque activity token returned by `beginActivityWithOptions:reason:` may be retained and passed
    // to `endActivity:` from any thread.
    unsafe impl Send for ActivityToken {}
    unsafe impl Sync for ActivityToken {}

    pub struct AppNapGuard {
        token: Mutex<Option<ActivityToken>>,
    }

    impl AppNapGuard {
        pub fn begin(reason: &str) -> Self {
            let token = begin_activity(reason).map(ActivityToken);
            Self {
                token: Mutex::new(token),
            }
        }

        pub fn end(&self) {
            let token = self
                .token
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .take();
            if let Some(ActivityToken(token)) = token {
                end_activity(&token);
            }
        }

        #[cfg(test)]
        pub(crate) fn is_active(&self) -> bool {
            self.token
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .is_some()
        }
    }

    impl Drop for AppNapGuard {
        fn drop(&mut self) {
            self.end();
        }
    }

    fn begin_activity(reason: &str) -> Option<Retained<AnyObject>> {
        let cls = AnyClass::get(c"NSProcessInfo")?;
        // SAFETY: `NSProcessInfo.processInfo` returns the process-wide singleton, and
        // `beginActivityWithOptions:reason:` takes `u64` flags and an `NSString` reference and
        // returns an autoreleased opaque `id<NSObject>` token retained into `Retained<AnyObject>`.
        unsafe {
            let info: *mut AnyObject = msg_send![cls, processInfo];
            if info.is_null() {
                return None;
            }
            let ns_reason = NSString::from_str(reason);
            msg_send![info, beginActivityWithOptions: ACTIVITY_OPTIONS, reason: &*ns_reason]
        }
    }

    fn end_activity(token: &AnyObject) {
        let Some(cls) = AnyClass::get(c"NSProcessInfo") else {
            return;
        };
        // SAFETY: `token` is the exact activity token returned by `beginActivityWithOptions:reason:`
        // and `Mutex::take()` guarantees `endActivity:` is called at most once per token.
        unsafe {
            let info: *mut AnyObject = msg_send![cls, processInfo];
            if !info.is_null() {
                let _: () = msg_send![info, endActivity: token];
            }
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    pub struct AppNapGuard;

    impl AppNapGuard {
        pub fn begin(_reason: &str) -> Self {
            Self
        }

        pub fn end(&self) {}
    }
}

pub use imp::AppNapGuard;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn activity_options_match_user_initiated_allowing_idle_system_sleep() {
        assert_eq!(ACTIVITY_OPTIONS, 0x00EF_FFFF);
        assert_eq!(ACTIVITY_OPTIONS & (1 << 20), 0, "idle system sleep stays allowed");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn guard_acquires_and_ends_activity_idempotently() {
        let guard = AppNapGuard::begin("hobkin unit test background browser activity");
        assert!(guard.is_active());
        guard.end();
        assert!(!guard.is_active());
        guard.end();
        assert!(!guard.is_active());

        let dropped_guard = AppNapGuard::begin("hobkin unit test drop cleanup");
        assert!(dropped_guard.is_active());
        drop(dropped_guard);
    }
}
