use block2::RcBlock;
use objc2::msg_send;
use objc2::rc::Weak;
use objc2::runtime::{AnyClass, AnyObject};
use std::ptr;

// AppKit device-independent modifier flags, minus Caps Lock (which need not be turned off to send).
const MODIFIERS: usize = 0xff_0000 & !(1 << 16);
const CONTROL: usize = 1 << 18;
const COMMAND: usize = 1 << 20;
const RETURN: u16 = 36;
const X: u16 = 7;
const V: u16 = 9;
const W: u16 = 13;
const E: u16 = 14;

fn is_agent_key(code: u16, flags: usize, same_window: bool) -> bool {
    matches!(code, X | W) && flags & MODIFIERS == CONTROL && same_window
}

fn is_voice_key(code: u16, flags: usize, same_window: bool) -> bool {
    matches!(code, E | V) && flags & MODIFIERS == (CONTROL | COMMAND) && same_window
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn end_requires_control_x_or_w_in_the_agent_window() {
        for code in [7, 13] { // Physical X and W
            assert!(is_agent_key(code, CONTROL, true));
            assert!(is_agent_key(code, CONTROL | (1 << 16), true)); // Caps Lock
            assert!(!is_agent_key(code, CONTROL, false));
            assert!(!is_agent_key(code, CONTROL | (1 << 17), true)); // Shift
        }
        assert!(!is_agent_key(RETURN, CONTROL, true));
    }

    #[test]
    fn agent_voice_requires_physical_control_command_v_in_the_main_window() {
        let chord = CONTROL | COMMAND;
        assert!(is_voice_key(9, chord, true));
        assert!(is_voice_key(9, chord | (1 << 16), true));
        assert!(!is_voice_key(9, chord, false));
        assert!(!is_voice_key(9, CONTROL, true));
        assert!(!is_voice_key(9, COMMAND, true));
        assert!(!is_voice_key(9, chord | (1 << 17), true));
        assert!(!is_voice_key(9, chord | (1 << 19), true));
    }

    #[test]
    fn voice_toggle_requires_control_command_e_in_the_main_window() {
        assert!(is_voice_key(E, CONTROL | COMMAND, true));
        assert!(is_voice_key(E, CONTROL | COMMAND | (1 << 16), true)); // Caps Lock
        assert!(!is_voice_key(E, CONTROL | COMMAND, false));
        assert!(!is_voice_key(E, CONTROL, true));
        assert!(!is_voice_key(E, COMMAND, true));
        assert!(!is_voice_key(E, CONTROL | COMMAND | (1 << 17), true)); // Shift
        assert!(!is_voice_key(X, CONTROL | COMMAND, true));
    }
}

/// Wry's child webviews decline performKeyEquivalent:, including the main view when
/// Tauri multi-webview support is enabled. Offer just Control-Return to WebKit first:
/// the focused composer can preventDefault, or AppKit can show its usual context menu.
///
/// # Safety
/// `view` must be the main WKWebView, on the main thread.
pub unsafe fn install(view: &AnyObject) {
    let (Some(events), Some(webkit)) = (AnyClass::get(c"NSEvent"), AnyClass::get(c"WKWebView"))
    else {
        return;
    };
    let view = Weak::new(view);
    let monitor: RcBlock<dyn Fn(*mut AnyObject) -> *mut AnyObject> =
        crate::browser::focus_guard::user_input_monitor(move |event: *mut AnyObject| {
            let Some(key) = event.as_ref() else {
                return event;
            };
            let code: u16 = msg_send![key, keyCode];
            let flags: usize = msg_send![key, modifierFlags];
            let masked = flags & MODIFIERS;
            let voice_chord = is_voice_key(code, flags, true);
            let control_chord = matches!(code, RETURN | X | W) && masked == CONTROL;
            if !voice_chord && !control_chord {
                return event;
            }
            let Some(view) = view.load() else {
                return event;
            };
            let window: *mut AnyObject = msg_send![key, window];
            let Some(window) = window.as_ref() else {
                return event;
            };
            if voice_chord {
                let main_window: *const AnyObject = msg_send![&*view, window];
                if ptr::eq(main_window, window) {
                    // V has its own receiver, registered only while a single agent is on screen.
                    let channel = if code == V { &crate::AGENT_VOICE_KEY } else { &crate::VOICE_TOGGLE_KEY };
                    let receiver = channel.lock().unwrap().clone();
                    if let Some(receiver) = receiver {
                        let repeat: bool = msg_send![key, isARepeat];
                        if repeat || receiver.send(()).is_ok() {
                            return ptr::null_mut();
                        }
                    }
                }
                return event;
            }
            if code != RETURN {
                let main_window: *const AnyObject = msg_send![&*view, window];
                if is_agent_key(code, flags, ptr::eq(main_window, window)) {
                    let receiver = crate::AGENT_END_KEY.lock().unwrap().clone();
                    if let Some(receiver) = receiver {
                        let repeat: bool = msg_send![key, isARepeat];
                        if repeat || receiver.send(()).is_ok() {
                            // Never deliver this press twice: the DOM handler would confirm the ask.
                            return ptr::null_mut();
                        }
                    }
                }
                return event;
            }
            let responder: *const AnyObject = msg_send![window, firstResponder];
            if !ptr::eq(responder, &*view) {
                return event;
            }
            let accepted: bool = msg_send![super(&*view, webkit), performKeyEquivalent: key];
            if accepted {
                ptr::null_mut()
            } else {
                event
            }
        });
    // NSEventMaskKeyDown only; neither shortcut applies to another window.
    let _: *mut AnyObject =
        msg_send![events, addLocalMonitorForEventsMatchingMask: 1u64 << 10, handler: &*monitor];
}
