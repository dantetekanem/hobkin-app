use block2::RcBlock;
use objc2::msg_send;
use objc2::rc::Weak;
use objc2::runtime::{AnyClass, AnyObject};
use std::ptr;

// AppKit device-independent modifier flags, minus Caps Lock (which need not be turned off to send).
const MODIFIERS: usize = 0xff_0000 & !(1 << 16);
const SHIFT: usize = 1 << 17;
const CONTROL: usize = 1 << 18;
const COMMAND: usize = 1 << 20;
const RETURN: u16 = 36;
const A: u16 = 0;
const X: u16 = 7;
const V: u16 = 9;
const W: u16 = 13;
const E: u16 = 14;

fn is_agent_key(code: u16, flags: usize, same_window: bool) -> bool {
    matches!(code, X | W) && flags & MODIFIERS == CONTROL && same_window
}

fn is_audio_note_key(code: u16, flags: usize, same_window: bool) -> bool {
    code == A && flags & MODIFIERS == (CONTROL | COMMAND) && same_window
}

fn is_voice_toggle_key(code: u16, flags: usize, same_window: bool) -> bool {
    code == E && flags & MODIFIERS == (CONTROL | COMMAND) && same_window
}

/// Returns `Some(false)` for Control+Command+V (dictation) and `Some(true)` for Shift+Control+Command+V (dictation + screen capture).
fn dictation_key_screen_capture(code: u16, flags: usize, same_window: bool) -> Option<bool> {
    if code != V || !same_window {
        return None;
    }
    let masked = flags & MODIFIERS;
    if masked == (CONTROL | COMMAND) {
        Some(false)
    } else if masked == (SHIFT | CONTROL | COMMAND) {
        Some(true)
    } else {
        None
    }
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
            assert!(!is_agent_key(code, CONTROL | SHIFT, true)); // Shift
        }
        assert!(!is_agent_key(RETURN, CONTROL, true));
    }

    #[test]
    fn agent_voice_supports_plain_and_shift_control_command_v_in_the_main_window() {
        let chord = CONTROL | COMMAND;
        assert_eq!(dictation_key_screen_capture(V, chord, true), Some(false));
        assert_eq!(dictation_key_screen_capture(V, chord | (1 << 16), true), Some(false));
        assert_eq!(dictation_key_screen_capture(V, chord | SHIFT, true), Some(true));
        assert_eq!(dictation_key_screen_capture(V, chord | SHIFT | (1 << 16), true), Some(true));
        assert_eq!(dictation_key_screen_capture(V, chord, false), None);
        assert_eq!(dictation_key_screen_capture(V, chord | SHIFT, false), None);
        assert_eq!(dictation_key_screen_capture(V, CONTROL, true), None);
        assert_eq!(dictation_key_screen_capture(V, COMMAND, true), None);
        assert_eq!(dictation_key_screen_capture(V, chord | (1 << 19), true), None);
        assert_eq!(dictation_key_screen_capture(V, chord | SHIFT | (1 << 19), true), None);
    }

    #[test]
    fn audio_note_requires_control_command_a_in_the_main_window() {
        let chord = CONTROL | COMMAND;
        assert!(is_audio_note_key(0, chord, true));
        assert!(is_audio_note_key(0, chord | (1 << 16), true));
        assert!(!is_audio_note_key(0, chord, false));
        for flags in [CONTROL, COMMAND, chord | SHIFT, chord | (1 << 19)] {
            assert!(!is_audio_note_key(0, flags, true));
        }
        for code in [E, V, RETURN] {
            assert!(!is_audio_note_key(code, chord, true));
        }
    }

    #[test]
    fn voice_toggle_requires_control_command_e_in_the_main_window() {
        assert!(is_voice_toggle_key(E, CONTROL | COMMAND, true));
        assert!(is_voice_toggle_key(E, CONTROL | COMMAND | (1 << 16), true)); // Caps Lock
        assert!(!is_voice_toggle_key(E, CONTROL | COMMAND, false));
        assert!(!is_voice_toggle_key(E, CONTROL, true));
        assert!(!is_voice_toggle_key(E, COMMAND, true));
        assert!(!is_voice_toggle_key(E, CONTROL | COMMAND | SHIFT, true)); // Shift
        assert!(!is_voice_toggle_key(X, CONTROL | COMMAND, true));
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
            let voice_toggle = is_voice_toggle_key(code, flags, true);
            let audio_note = is_audio_note_key(code, flags, true);
            let dictation_screen = dictation_key_screen_capture(code, flags, true);
            let control_chord = matches!(code, RETURN | X | W) && masked == CONTROL;
            if !voice_toggle && !audio_note && dictation_screen.is_none() && !control_chord {
                return event;
            }
            let Some(view) = view.load() else {
                return event;
            };
            let window: *mut AnyObject = msg_send![key, window];
            let Some(window) = window.as_ref() else {
                return event;
            };
            if voice_toggle || audio_note || dictation_screen.is_some() {
                let main_window: *const AnyObject = msg_send![&*view, window];
                if ptr::eq(main_window, window) {
                    let repeat: bool = msg_send![key, isARepeat];
                    if let Some(screen_capture) = dictation_screen {
                        let receiver = crate::AGENT_VOICE_KEY.lock().unwrap().clone();
                        if let Some(receiver) = receiver {
                            if repeat || receiver.send(screen_capture).is_ok() {
                                return ptr::null_mut();
                            }
                        }
                    } else {
                        let channel = if audio_note { &crate::AUDIO_NOTE_KEY } else { &crate::VOICE_TOGGLE_KEY };
                        let receiver = channel.lock().unwrap().clone();
                        if let Some(receiver) = receiver {
                            if repeat || receiver.send(()).is_ok() {
                                return ptr::null_mut();
                            }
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
