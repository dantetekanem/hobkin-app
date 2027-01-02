//! Revisit the existing deadline when macOS wakes. No repeating timer or power assertion.

use std::ptr::NonNull;

use block2::RcBlock;
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::{AnyObject, NSObjectProtocol, ProtocolObject};
use objc2::{class, msg_send};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSString};
use tauri::{AppHandle, Manager};

use super::Updates;

extern "C" {
    static NSWorkspaceDidWakeNotification: &'static NSString;
}

pub(super) struct Observer {
    center: Retained<NSNotificationCenter>,
    token: Retained<ProtocolObject<dyn NSObjectProtocol>>,
}

impl Drop for Observer {
    fn drop(&mut self) {
        // SAFETY: the token was issued by this center and belongs to this worker.
        unsafe { self.center.removeObserver(self.token.as_ref()) };
    }
}

fn listen(
    center: Retained<NSNotificationCenter>,
    wake: impl Fn() + Send + Sync + 'static,
) -> Observer {
    let block = RcBlock::new(move |_: NonNull<NSNotification>| wake());
    // SAFETY: AppKit supplies the notification name. The center copies the block;
    // a nil queue runs it on the posting thread, so the callback must be thread-safe.
    let token = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(NSWorkspaceDidWakeNotification),
            None,
            None,
            &block,
        )
    };
    Observer { center, token }
}

pub(super) fn observe(app: AppHandle) -> Observer {
    let center = autoreleasepool(|_| unsafe {
        // SAFETY: these are NSWorkspace's shared instance and its own notification
        // center, not the default center. Retain the center outside this pool.
        let workspace: Retained<AnyObject> = msg_send![class!(NSWorkspace), sharedWorkspace];
        msg_send![&workspace, notificationCenter]
    });
    listen(center, move || {
        let updates = app.state::<Updates>();
        // Serialize with the transition from computing a deadline to going to sleep.
        let _phase = updates.phase();
        updates.1.notify_one();
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    #[test]
    fn wake_notifications_stop_with_the_worker() {
        let center = NSNotificationCenter::new();
        let count = Arc::new(AtomicUsize::new(0));
        let seen = count.clone();
        let observer = listen(center.clone(), move || {
            seen.fetch_add(1, Ordering::Relaxed);
        });
        // SAFETY: post only to this test's private center, with no object filter.
        let wake =
            || unsafe { center.postNotificationName_object(NSWorkspaceDidWakeNotification, None) };
        wake();
        assert_eq!(count.load(Ordering::Relaxed), 1);
        drop(observer);
        wake();
        assert_eq!(count.load(Ordering::Relaxed), 1);
    }
}
