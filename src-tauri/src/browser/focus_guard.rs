//! Keeps the canvas browser's child `WKWebView` from stealing AppKit `firstResponder` away from the main window's
//! webview (chat composer / durable hobkin talk box / toolbar) during agent-driven browser actions or unsolicited page
//! focus (`autofocus`, `element.focus()`, synthetic clicks/typing).
//!
//! Real human clicks inside the visible canvas browser still focus it normally, and once the user is already focused
//! inside the canvas browser, in-page focus changes continue to work until the user clicks or moves focus back out.

use std::time::{Duration, Instant};

/// How long after a real hardware mouse-down inside the visible canvas browser WebKit's asynchronous
/// click-to-focus IPC (`WebPageProxy::makeFirstResponder`) may move `firstResponder` into the canvas view.
const USER_CLICK_GRACE: Duration = Duration::from_millis(500);

/// Pure focus-transfer policy for the canvas browser child webview.
#[derive(Debug, Default, Clone, Copy)]
struct FocusPolicy {
    user_click_at: Option<Instant>,
    synthetic_depth: u32,
}

impl FocusPolicy {
    fn on_user_mouse_down(&mut self, in_canvas: bool, now: Instant) {
        self.user_click_at = in_canvas.then_some(now);
    }

    fn on_user_key_down(&mut self, first_responder_in_canvas: bool) {
        if !first_responder_in_canvas {
            self.user_click_at = None;
        }
    }

    fn on_canvas_changed(&mut self) {
        self.user_click_at = None;
    }

    fn enter_synthetic(&mut self) {
        self.synthetic_depth = self.synthetic_depth.saturating_add(1);
    }

    fn exit_synthetic(&mut self) {
        self.synthetic_depth = self.synthetic_depth.saturating_sub(1);
    }

    /// Whether `-[NSWindow makeFirstResponder:]` should be allowed to proceed.
    fn decide_make_first_responder(
        &mut self,
        target_in_canvas: bool,
        current_in_canvas: bool,
        now: Instant,
    ) -> bool {
        if !target_in_canvas {
            // Focus is moving to (or staying in) the main webview or window chrome: always allow
            // and revoke any earlier user click grant in the canvas browser.
            self.user_click_at = None;
            return true;
        }
        if current_in_canvas {
            // The user is already interacting inside the canvas browser.
            return true;
        }
        if self.synthetic_depth > 0 {
            return false;
        }
        match self.user_click_at {
            Some(at) if now.saturating_duration_since(at) <= USER_CLICK_GRACE => true,
            _ => {
                self.user_click_at = None;
                false
            }
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::cell::Cell;
    use std::ffi::c_void;
    use std::ptr;
    use std::sync::atomic::{AtomicBool, AtomicPtr, Ordering};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    use block2::RcBlock;
    use objc2::rc::{Retained, Weak};
    use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
    use objc2::{ffi, msg_send, sel};
    use objc2_foundation::NSPoint;
    use tauri::{Runtime, Webview, WebviewWindow};

    use super::FocusPolicy;

    const LEFT_MOUSE_DOWN: usize = 1;
    const RIGHT_MOUSE_DOWN: usize = 3;
    const KEY_DOWN: usize = 10;
    const OTHER_MOUSE_DOWN: usize = 25;
    const MONITOR_MASK: u64 =
        (1 << LEFT_MOUSE_DOWN) | (1 << RIGHT_MOUSE_DOWN) | (1 << OTHER_MOUSE_DOWN) | (1 << KEY_DOWN);

    type MakeFirstResponderImp =
        unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> Bool;

    static INSTALLED: AtomicBool = AtomicBool::new(false);
    static ORIG_MAKE_FIRST_RESPONDER: AtomicPtr<c_void> = AtomicPtr::new(ptr::null_mut());

    struct GuardState {
        /// Pointer to the main `NSWindow`, used only for identity comparisons (`ptr::eq`).
        window: *const AnyObject,
        /// Weak reference to the live canvas browser child `WKWebView`, if one is open.
        canvas_view: Option<Weak<AnyObject>>,
        policy: FocusPolicy,
    }

    impl Default for GuardState {
        fn default() -> Self {
            Self {
                window: ptr::null(),
                canvas_view: None,
                policy: FocusPolicy::default(),
            }
        }
    }

    thread_local! {
        /// Main-thread-only state. `Cell` avoids re-entrant borrow panics inside AppKit callbacks.
        static STATE: Cell<GuardState> = Cell::new(GuardState::default());
    }

    fn with_state<R>(f: impl FnOnce(&mut GuardState) -> R) -> Option<R> {
        STATE
            .try_with(|cell| {
                let mut state = cell.take();
                let result = f(&mut state);
                cell.set(state);
                result
            })
            .ok()
    }

    // WebKit's WebViewImpl::doneWithKeyEvent resends the same unhandled key-down via
    // NSApp.sendEvent, potentially long after SyntheticInputGuard has gone out of scope.
    static CANVAS_KEY: u8 = 0;

    pub fn mark_canvas_key(event: &AnyObject) {
        let event = ptr::from_ref(event).cast_mut();
        // SAFETY: The association is a non-retaining reference to the event itself, so it
        // lives exactly as long as the event. No key codes, timing windows or shared queue.
        unsafe {
            ffi::objc_setAssociatedObject(
                event,
                ptr::addr_of!(CANVAS_KEY).cast(),
                event,
                ffi::OBJC_ASSOCIATION_ASSIGN,
            );
        }
    }

    /// Filter every local monitor, since any of them may see a replay first. Returning nil
    /// stops AppKit before it can forward the key to the window's current first responder.
    ///
    /// # Safety
    /// Only call the returned block with live AppKit events valid for `handle`.
    pub unsafe fn user_input_monitor(
        handle: impl Fn(*mut AnyObject) -> *mut AnyObject + 'static,
    ) -> RcBlock<dyn Fn(*mut AnyObject) -> *mut AnyObject> {
        RcBlock::new(move |event: *mut AnyObject| {
            if event.is_null()
                || !ffi::objc_getAssociatedObject(event, ptr::addr_of!(CANVAS_KEY).cast()).is_null()
            {
                return ptr::null_mut();
            }
            handle(event)
        })
    }

    #[test]
    fn replayed_canvas_key_never_reaches_the_focused_input_or_app_shortcuts() {
        use objc2_foundation::NSString;
        use std::rc::Rc;

        objc2::rc::autoreleasepool(|_| {
            let events = AnyClass::get(c"NSEvent").expect("AppKit");
            let g = NSString::from_str("g");
            // Two otherwise identical events. Only the one sent directly to WebKit belongs to Canvas.
            let key_down = || {
                // SAFETY: A windowless NSEvent, kept alive by the surrounding autorelease pool.
                let event: *mut AnyObject = unsafe {
                    msg_send![events, keyEventWithType: KEY_DOWN, location: NSPoint::new(0., 0.),
                        modifierFlags: 0usize, timestamp: 0.0f64, windowNumber: 0isize,
                        context: ptr::null_mut::<AnyObject>(), characters: &*g,
                        charactersIgnoringModifiers: &*g, isARepeat: false, keyCode: 5u16]
                };
                assert!(!event.is_null());
                event
            };
            let canvas = key_down();
            let user = key_down();
            let seen = Rc::new(Cell::new(0));
            let calls = seen.clone();
            // SAFETY: Both events live through the monitor calls below.
            let monitor = unsafe {
                user_input_monitor(move |event| {
                    calls.set(calls.get() + 1);
                    event
                })
            };
            {
                let _guard = SyntheticInputGuard::new();
                // SAFETY: The event is non-null and still in the autorelease pool.
                mark_canvas_key(unsafe { &*canvas });
                assert_eq!(monitor.call((user,)), user);
            }
            // WebKit can resend an unhandled key after the synchronous dispatch guard is gone.
            assert!(monitor.call((canvas,)).is_null());
            assert_eq!(monitor.call((user,)), user);
            assert_eq!(seen.get(), 2);
        });
    }

    /// RAII guard held on the main thread while `native_input` dispatches synthetic pointer/key events.
    pub struct SyntheticInputGuard {
        _private: (),
    }

    impl SyntheticInputGuard {
        pub fn new() -> Self {
            let _ = with_state(|state| state.policy.enter_synthetic());
            Self { _private: () }
        }
    }

    impl Drop for SyntheticInputGuard {
        fn drop(&mut self) {
            let _ = with_state(|state| state.policy.exit_synthetic());
        }
    }

    /// Returns whether `responder` is `canvas_view` itself or an `NSView` descendant of it.
    ///
    /// # Safety
    /// Must run on the AppKit main thread with valid pointers (or null for `responder`).
    unsafe fn is_in_canvas(responder: *mut AnyObject, canvas_view: &AnyObject) -> bool {
        let Some(resp) = responder.as_ref() else {
            return false;
        };
        if ptr::eq(resp, canvas_view) {
            return true;
        }
        let Some(view_cls) = AnyClass::get(c"NSView") else {
            return false;
        };
        let is_view: bool = msg_send![resp, isKindOfClass: view_cls];
        if !is_view {
            return false;
        }
        msg_send![resp, isDescendantOf: canvas_view]
    }

    /// Returns whether a real mouse-down `NSEvent`'s window location hits the visible `canvas_view`.
    ///
    /// # Safety
    /// Must run on the AppKit main thread with a live `NSEvent` and `canvas_view`.
    unsafe fn event_hits_canvas(event: &AnyObject, canvas_view: &AnyObject) -> bool {
        let superview: *mut AnyObject = msg_send![canvas_view, superview];
        let Some(superview) = superview.as_ref() else {
            return false;
        };
        let location: NSPoint = msg_send![event, locationInWindow];
        let local: NSPoint =
            msg_send![superview, convertPoint: location, fromView: ptr::null::<AnyObject>()];
        let hit: *mut AnyObject = msg_send![canvas_view, hitTest: local];
        !hit.is_null()
    }

    /// Swizzled `-[NSWindow makeFirstResponder:]` installed on the main window's class (`TaoWindow`).
    /// Never panics across the Objective-C FFI boundary.
    unsafe extern "C-unwind" fn guarded_make_first_responder(
        this: *mut AnyObject,
        sel: Sel,
        responder: *mut AnyObject,
    ) -> Bool {
        let orig_ptr = ORIG_MAKE_FIRST_RESPONDER.load(Ordering::Acquire);
        if orig_ptr.is_null() {
            return Bool::NO;
        }
        // SAFETY: `orig_ptr` was stored from `method_getImplementation` / `class_replaceMethod`
        // for `-[NSWindow makeFirstResponder:]` before this IMP was installed.
        let orig: MakeFirstResponderImp = std::mem::transmute(orig_ptr);

        let allow = with_state(|state| {
            if !ptr::eq(this.cast_const(), state.window) {
                return true;
            }
            let Some(canvas_view): Option<Retained<AnyObject>> =
                state.canvas_view.as_ref().and_then(Weak::load)
            else {
                return true;
            };
            let target_in_canvas = is_in_canvas(responder, &canvas_view);
            let current_in_canvas = match this.as_ref() {
                Some(win) => {
                    let current: *mut AnyObject = msg_send![win, firstResponder];
                    is_in_canvas(current, &canvas_view)
                }
                None => false,
            };
            state.policy.decide_make_first_responder(
                target_in_canvas,
                current_in_canvas,
                Instant::now(),
            )
        })
        .unwrap_or(true);

        if allow {
            orig(this, sel, responder)
        } else {
            Bool::NO
        }
    }

    /// Installs the `makeFirstResponder:` guard and real-user input monitor once on the main thread.
    ///
    /// # Safety
    /// Must run on the AppKit main thread with a live `NSWindow` pointer.
    unsafe fn ensure_installed(window_ptr: *mut AnyObject) {
        let Some(window) = window_ptr.as_ref() else {
            return;
        };
        let _ = with_state(|state| {
            state.window = window_ptr.cast_const();
        });

        if INSTALLED.load(Ordering::Acquire) {
            return;
        }

        // Use `[window class]` rather than `object_getClass` so KVO dynamic subclasses are skipped.
        let cls: *const AnyClass = msg_send![window, class];
        if cls.is_null() {
            return;
        }
        let sel = sel!(makeFirstResponder:);
        let method = ffi::class_getInstanceMethod(cls, sel);
        if method.is_null() {
            return;
        }
        let Some(orig_imp) = ffi::method_getImplementation(method) else {
            return;
        };
        let types = ffi::method_getTypeEncoding(method);
        if types.is_null() {
            return;
        }

        // Store the original IMP with Release ordering before exposing `guarded_make_first_responder`.
        ORIG_MAKE_FIRST_RESPONDER.store(orig_imp as *mut c_void, Ordering::Release);
        let new_imp: Imp =
            std::mem::transmute::<MakeFirstResponderImp, Imp>(guarded_make_first_responder);
        let added = ffi::class_addMethod(cls.cast_mut(), sel, new_imp, types);
        if !added.as_bool() {
            if let Some(prev) = ffi::class_replaceMethod(cls.cast_mut(), sel, new_imp, types) {
                ORIG_MAKE_FIRST_RESPONDER.store(prev as *mut c_void, Ordering::Release);
            }
        }
        INSTALLED.store(true, Ordering::Release);

        // Only genuine user clicks and typing should change the canvas focus grant.
        let Some(events_cls) = AnyClass::get(c"NSEvent") else {
            return;
        };
        let monitor: RcBlock<dyn Fn(*mut AnyObject) -> *mut AnyObject> =
            user_input_monitor(move |event_ptr: *mut AnyObject| {
                if let Some(event) = event_ptr.as_ref() {
                    let kind: usize = msg_send![event, type];
                    let event_window: *mut AnyObject = msg_send![event, window];
                    let _ = with_state(|state| {
                        if !ptr::eq(event_window.cast_const(), state.window) {
                            return;
                        }
                        let Some(canvas_view) = state.canvas_view.as_ref().and_then(Weak::load) else {
                            return;
                        };
                        match kind {
                            LEFT_MOUSE_DOWN | RIGHT_MOUSE_DOWN | OTHER_MOUSE_DOWN => {
                                let in_canvas = event_hits_canvas(event, &canvas_view);
                                state.policy.on_user_mouse_down(in_canvas, Instant::now());
                            }
                            KEY_DOWN => {
                                let in_canvas = match event_window.as_ref() {
                                    Some(win) => {
                                        let responder: *mut AnyObject =
                                            msg_send![win, firstResponder];
                                        is_in_canvas(responder, &canvas_view)
                                    }
                                    None => false,
                                };
                                state.policy.on_user_key_down(in_canvas);
                            }
                            _ => {}
                        }
                    });
                }
                event_ptr
            });
        let _: *mut AnyObject = msg_send![
            events_cls,
            addLocalMonitorForEventsMatchingMask: MONITOR_MASK,
            handler: &*monitor
        ];
    }

    /// Installs the focus guard on the main window during app setup.
    pub fn install<R: Runtime>(window: &WebviewWindow<R>) {
        let _ = window.with_webview(|platform| {
            // SAFETY: Tauri executes `with_webview` on the AppKit main thread with a live NSWindow.
            unsafe { ensure_installed(platform.ns_window().cast::<AnyObject>()) };
        });
    }

    /// Registers a newly opened canvas browser child webview synchronously on the main thread so
    /// even an immediate page load with `autofocus` cannot steal focus from the chat input.
    pub fn keep<R: Runtime>(webview: &Webview<R>) {
        let (tx, rx) = mpsc::channel();
        if webview
            .with_webview(move |platform| {
                let window_ptr = platform.ns_window().cast::<AnyObject>();
                // SAFETY: `with_webview` runs on the AppKit main thread with live `ns_window` and `WKWebView`.
                unsafe {
                    ensure_installed(window_ptr);
                    if let Some(view) = (platform.inner() as *const AnyObject).as_ref() {
                        let _ = with_state(|state| {
                            state.window = window_ptr.cast_const();
                            state.canvas_view = Some(Weak::new(view));
                            state.policy.on_canvas_changed();
                        });
                    }
                }
                let _ = tx.send(());
            })
            .is_ok()
        {
            let _ = rx.recv_timeout(Duration::from_secs(2));
        }
    }

    /// Releases the tracked canvas browser view when it closes, preserving any newer replacement view.
    pub fn let_go<R: Runtime>(webview: &Webview<R>) {
        let _ = webview.with_webview(|platform| {
            let closing = platform.inner() as *const AnyObject;
            let _ = with_state(|state| {
                let same = state
                    .canvas_view
                    .as_ref()
                    .and_then(Weak::load)
                    .is_some_and(|view| ptr::eq(&*view, closing));
                if same {
                    state.canvas_view = None;
                    state.policy.on_canvas_changed();
                }
            });
        });
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use tauri::{Runtime, Webview, WebviewWindow};

    pub struct SyntheticInputGuard;

    impl SyntheticInputGuard {
        pub fn new() -> Self {
            Self
        }
    }

    pub fn install<R: Runtime>(_window: &WebviewWindow<R>) {}
    pub fn keep<R: Runtime>(_webview: &Webview<R>) {}
    pub fn let_go<R: Runtime>(_webview: &Webview<R>) {}
}

pub use platform::{install, keep, let_go, SyntheticInputGuard};
#[cfg(target_os = "macos")]
pub(crate) use platform::{mark_canvas_key, user_input_monitor};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_unsolicited_canvas_focus_while_main_webview_holds_focus() {
        let mut policy = FocusPolicy::default();
        let t0 = Instant::now();
        assert!(!policy.decide_make_first_responder(true, false, t0));
    }

    #[test]
    fn allows_in_canvas_focus_when_user_is_already_in_canvas() {
        let mut policy = FocusPolicy::default();
        let t0 = Instant::now();
        assert!(policy.decide_make_first_responder(true, true, t0));
    }

    #[test]
    fn allows_focus_after_real_user_click_inside_canvas_within_grace_window() {
        let mut policy = FocusPolicy::default();
        let t0 = Instant::now();
        policy.on_user_mouse_down(true, t0);
        assert!(policy.decide_make_first_responder(true, false, t0 + Duration::from_millis(80)));
        assert!(!policy.decide_make_first_responder(
            true,
            false,
            t0 + USER_CLICK_GRACE + Duration::from_millis(1),
        ));
    }

    #[test]
    fn revokes_canvas_click_grant_when_user_clicks_or_types_in_main_webview() {
        let mut policy = FocusPolicy::default();
        let t0 = Instant::now();

        policy.on_user_mouse_down(true, t0);
        policy.on_user_mouse_down(false, t0 + Duration::from_millis(20));
        assert!(!policy.decide_make_first_responder(true, false, t0 + Duration::from_millis(30)));

        policy.on_user_mouse_down(true, t0);
        policy.on_user_key_down(false);
        assert!(!policy.decide_make_first_responder(true, false, t0 + Duration::from_millis(30)));

        policy.on_user_mouse_down(true, t0);
        assert!(policy.decide_make_first_responder(false, true, t0 + Duration::from_millis(20)));
        assert!(!policy.decide_make_first_responder(true, false, t0 + Duration::from_millis(30)));
    }

    #[test]
    fn synthetic_input_never_steals_focus_even_during_click_grace_and_nests_safely() {
        let mut policy = FocusPolicy::default();
        let t0 = Instant::now();
        policy.on_user_mouse_down(true, t0);

        policy.enter_synthetic();
        policy.enter_synthetic();
        assert!(!policy.decide_make_first_responder(true, false, t0 + Duration::from_millis(10)));
        policy.exit_synthetic();
        assert!(!policy.decide_make_first_responder(true, false, t0 + Duration::from_millis(20)));
        policy.exit_synthetic();
        assert!(policy.decide_make_first_responder(true, false, t0 + Duration::from_millis(30)));
    }

    #[test]
    fn canvas_lifecycle_change_clears_stale_user_click_grant() {
        let mut policy = FocusPolicy::default();
        let t0 = Instant::now();
        policy.on_user_mouse_down(true, t0);
        policy.on_canvas_changed();
        assert!(!policy.decide_make_first_responder(true, false, t0 + Duration::from_millis(10)));
    }
}
