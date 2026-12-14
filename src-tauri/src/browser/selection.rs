//! The menu over a selection in a page in the canvas's browser (_specs/097-canvas-selection-comments). The window
//! shows a small menu over text the user selects (`SelectionMenu.tsx`), but a native view draws over everything in the
//! window, so that menu cannot show over a page here. The page draws it instead, with `selection.js`, which runs in
//! WebKit's client world: the page's own scripts share its DOM, but they cannot see it or call it, nor reach the
//! handler it speaks to, which the shell gives that world alone.
//!
//! What the page says comes here. A comment goes to the main window's webview as `canvas-browser:comment`, with the
//! words and the page's address, and the keyboard goes there with it, so the window can put the user in the message box
//! the words are for. While the menu shows, an Escape in the page is the menu's, so the window does not hear of it
//! (`escape`): the first Escape hides the menu, the next closes the canvas, as elsewhere in the window.

// Elsewhere a page has no menu of the shell's, and only the rules' tests read them.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};

/// A comment on words in the page, for the main window's webview.
const COMMENT: &str = "canvas-browser:comment";
/// The most of a comment's words that go to the window, in characters. The page cuts them too, but is not trusted to.
const MOST: usize = 20_000;
/// The longest anything the page says may be, in bytes: a comment's words at their most, each at the longest JSON
/// writes one (`\u001f`), and the rest of the message. Anything longer is refused unread.
const LONGEST: usize = 6 * MOST + 64;

/// What the page says, as `selection.js` writes it.
#[derive(Debug, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum Said {
    /// The menu showed, or went.
    Menu { shown: bool },
    /// The user pressed Comment on these words.
    Comment { text: String },
}

/// A comment as the main window's webview hears it: the words, and the address of the page they are on.
#[derive(Debug, Clone, PartialEq, Serialize)]
struct Comment {
    text: String,
    url: String,
}

/// What the page said, by the rules: an object of a known type with nothing else in it, and a comment with words in
/// it, cut to its limit. Nothing for anything else.
fn heard(body: &str) -> Option<Said> {
    // Only an object, as the script writes it: serde would also take a list for a tagged enum (`["menu",true]`).
    if body.len() > LONGEST || !body.trim_start().starts_with('{') {
        return None;
    }
    match serde_json::from_str::<Said>(body).ok()? {
        Said::Comment { text } => {
            let text = cut(&text, MOST);
            (!text.trim().is_empty()).then(|| Said::Comment {
                text: text.to_owned(),
            })
        }
        menu => Some(menu),
    }
}

/// The first `most` characters of `text`, never cutting one in two.
fn cut(text: &str, most: usize) -> &str {
    match text.char_indices().nth(most) {
        Some((end, _)) => &text[..end],
        None => text,
    }
}

/// Whether the page's menu shows, as the page last said.
#[derive(Debug, Default)]
struct Showing(AtomicBool);

impl Showing {
    fn hear(&self, said: &Said) {
        if let Said::Menu { shown } = said {
            self.0.store(*shown, Ordering::Release);
        }
    }

    fn gone(&self) {
        self.0.store(false, Ordering::Release);
    }

    fn now(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }
}

/// The browser's menu: there is one browser at a time.
static MENU: Showing = Showing(AtomicBool::new(false));

/// Whether the menu shows in the browser's page now. While it does, Escape there is the menu's (`escape`).
pub fn menu_shown() -> bool {
    MENU.now()
}

/// The menu is gone with its page: a new page starts to load, or the browser closes. A page that goes cannot be counted
/// on to say so.
pub fn menu_gone() {
    MENU.gone();
}

#[cfg(target_os = "macos")]
mod platform {
    use std::cell::Cell;
    use std::ffi::{c_char, CStr};
    use std::ptr;
    use std::rc::Rc;
    use std::sync::OnceLock;

    use block2::RcBlock;
    use objc2::rc::{Allocated, Retained, Weak};
    use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, ClassBuilder, Sel};
    use objc2::{msg_send, sel};
    use objc2_foundation::NSString;
    use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, Webview};

    use super::{heard, Comment, Said, COMMENT, LONGEST, MENU};
    use crate::browser::MAIN;

    /// The menu, put into each page the browser shows.
    const SCRIPT: &str = include_str!("selection.js");
    /// What the page posts to: `webkit.messageHandlers.hobkinSelection`, in the client world alone.
    const HANDLER: &str = "hobkinSelection";
    /// WKUserScriptInjectionTimeAtDocumentEnd: once the page's document is all there.
    const AT_DOCUMENT_END: isize = 1;

    /// The browser's view while it is open, and how a comment from its page reaches the window.
    struct Kept {
        /// Weak, as `escape` keeps it: it never keeps a closed view alive, and only its own page is heard.
        view: Weak<AnyObject>,
        /// Made where the app is known, since what WebKit calls has only the message.
        tell: Rc<dyn Fn(Comment)>,
    }

    thread_local! {
        /// Only the main thread uses it: WebKit hands over what a page posts there, and Tauri runs `keep` and `let_go`
        /// there, so it needs no lock. A Cell rather than a RefCell, so nothing here can panic inside WebKit's call.
        static KEPT: Cell<Option<Kept>> = const { Cell::new(None) };
    }

    /// The browser's view, held for as long as it is looked at, and how its comments go. None when no browser is open.
    fn kept() -> Option<(Retained<AnyObject>, Rc<dyn Fn(Comment)>)> {
        KEPT.try_with(|kept| {
            let held = kept.take();
            let found = held
                .as_ref()
                .and_then(|held| Some((held.view.load()?, Rc::clone(&held.tell))));
            kept.set(held);
            found
        })
        .ok()
        .flatten()
    }

    /// The class of what WebKit hands each message to, made once (WKScriptMessageHandler). None if it cannot be made.
    fn handler_class() -> Option<&'static AnyClass> {
        static CLASS: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
        *CLASS.get_or_init(|| {
            let mut class =
                ClassBuilder::new(c"HobkinCanvasSelectionHandler", AnyClass::get(c"NSObject")?)?;
            let method: unsafe extern "C-unwind" fn(
                *mut AnyObject,
                Sel,
                *mut AnyObject,
                *mut AnyObject,
            ) = said_in_page;
            // SAFETY: WebKit calls this method with the handler, the user content controller and the script message,
            // all objects, and takes nothing back. The new class has no other method of that name.
            unsafe {
                class.add_method(sel!(userContentController:didReceiveScriptMessage:), method)
            };
            if let Some(protocol) = AnyProtocol::get(c"WKScriptMessageHandler") {
                class.add_protocol(protocol);
            }
            Some(class.register())
        })
    }

    /// Whether the object answers the selector. A message it does not have raises, and nothing here may.
    ///
    /// # Safety
    ///
    /// On the main thread, with a live object.
    unsafe fn answers(object: &AnyObject, selector: Sel) -> bool {
        msg_send![object, respondsToSelector: selector]
    }

    /// What a page in the browser posted. WebKit calls this on the main thread, in the middle of its own work, so it
    /// only reads what the message says and passes a comment on to a task of its own (`tell_window`).
    ///
    /// # Safety
    ///
    /// Called by WebKit, on the main thread, with a live script message or null.
    unsafe extern "C-unwind" fn said_in_page(
        _this: *mut AnyObject,
        _cmd: Sel,
        _controller: *mut AnyObject,
        message: *mut AnyObject,
    ) {
        let Some(message) = message.as_ref() else {
            return;
        };
        let Some((view, tell)) = kept() else { return };
        let Some(said) = said_by_menu(message, &view) else {
            return;
        };
        MENU.hear(&said);
        if let Said::Comment { text } = said {
            tell(Comment {
                text,
                url: address(&view),
            });
        }
    }

    /// What the message says, when it is the menu's: posted in the client world, from the main frame of the browser's
    /// own view, as a string by the rules (`heard`). Each answer is looked at before it is asked anything: a debug
    /// build stops on a message to nil.
    ///
    /// # Safety
    ///
    /// On the main thread, with a live script message and the browser's live view.
    unsafe fn said_by_menu(message: &AnyObject, view: &AnyObject) -> Option<Said> {
        let worlds = AnyClass::get(c"WKContentWorld")?;
        let strings = AnyClass::get(c"NSString")?;
        if !answers(message, sel!(world)) {
            return None;
        }
        let world: *const AnyObject = msg_send![message, world];
        let client: *const AnyObject = msg_send![worlds, defaultClientWorld];
        if world.is_null() || !ptr::eq(world, client) {
            return None;
        }
        let frame: *const AnyObject = msg_send![message, frameInfo];
        let main_frame: bool = match frame.as_ref() {
            Some(frame) => msg_send![frame, isMainFrame],
            None => false,
        };
        let from: *const AnyObject = msg_send![message, webView];
        if !main_frame || !ptr::eq(from, view) {
            return None;
        }
        let body: *const AnyObject = msg_send![message, body];
        let body = body.as_ref()?;
        let is_string: bool = msg_send![body, isKindOfClass: strings];
        if !is_string {
            return None;
        }
        let length: usize = msg_send![body, length];
        if length > LONGEST {
            return None;
        }
        heard(&text_of(body)?)
    }

    /// A string's text, copied out, or nothing where it has no UTF-8 form. `UTF8String` answers nil for a string that
    /// is not whole (a lone surrogate), so it is looked at before it is read.
    ///
    /// # Safety
    ///
    /// On the main thread, with a live NSString.
    unsafe fn text_of(string: &AnyObject) -> Option<String> {
        let utf8: *const c_char = msg_send![string, UTF8String];
        (!utf8.is_null()).then(|| CStr::from_ptr(utf8).to_string_lossy().into_owned())
    }

    /// The view's address now, as WebKit has it, or nothing.
    ///
    /// # Safety
    ///
    /// On the main thread, with the browser's live view.
    unsafe fn address(view: &AnyObject) -> String {
        let url: *const AnyObject = msg_send![view, URL];
        let Some(url) = url.as_ref() else {
            return String::new();
        };
        let text: *const AnyObject = msg_send![url, absoluteString];
        text.as_ref()
            .and_then(|text| text_of(text))
            .unwrap_or_default()
    }

    /// Sends a comment to the main window's webview, from a task of its own, as `report` does, so none of Tauri's work
    /// runs inside WebKit's call. The keyboard goes to that webview first: the window then puts the user in the message
    /// box the words are for, and has the last word on where the keyboard is. `focus_guard` always lets it go there.
    fn tell_window<R: Runtime>(app: &AppHandle<R>, comment: Comment) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Some(main) = app.get_webview(MAIN) {
                let _ = main.set_focus();
            }
            let _ = app.emit_to(EventTarget::webview(MAIN), COMMENT, comment);
        });
    }

    /// Gives the browser's new view the menu: the handler for what its pages say, and the script, for each page from
    /// now on and for the one already there. Tauri runs this on the main thread, where WebKit wants it, and the view is
    /// already there: `add_child` returns once it is made.
    pub fn keep<R: Runtime>(webview: &Webview<R>, app: &AppHandle<R>, fresh: bool) {
        let app = app.clone();
        let _ = webview.with_webview(move |platform| {
            MENU.gone();
            // SAFETY: `inner` is this webview's live WKWebView and `controller` its user content controller, handed
            // over on the main thread.
            let (Some(view), Some(controller)) = (unsafe {
                (
                    (platform.inner() as *const AnyObject).as_ref(),
                    (platform.controller() as *const AnyObject).as_ref(),
                )
            }) else {
                return;
            };
            let tell: Rc<dyn Fn(Comment)> = Rc::new(move |comment| tell_window(&app, comment));
            let _ = KEPT.try_with(|kept| {
                kept.set(Some(Kept {
                    view: Weak::new(view),
                    tell,
                }))
            });
            // A parked view already has the client-world handler and script. Reinstalling
            // them on every switch would keep adding duplicate document-end scripts.
            if fresh {
                // SAFETY: the same live view and controller, on the main thread.
                unsafe { install(view, controller) };
            }
        });
    }

    /// Adds the handler and the script to the view, both in the client world. Before macOS 11 WebKit has no client
    /// world, and its pages have no menu, as before.
    ///
    /// # Safety
    ///
    /// On the main thread, with a live WKWebView and its user content controller.
    unsafe fn install(view: &AnyObject, controller: &AnyObject) {
        let (Some(worlds), Some(scripts), Some(class)) = (
            AnyClass::get(c"WKContentWorld"),
            AnyClass::get(c"WKUserScript"),
            handler_class(),
        ) else {
            return;
        };
        let made_in_world = sel!(initWithSource:injectionTime:forMainFrameOnly:inContentWorld:);
        let makes_scripts: bool = msg_send![scripts, instancesRespondToSelector: made_in_world];
        if !makes_scripts
            || !answers(controller, sel!(addScriptMessageHandler:contentWorld:name:))
            || !answers(
                controller,
                sel!(removeScriptMessageHandlerForName:contentWorld:),
            )
            || !answers(
                view,
                sel!(evaluateJavaScript:inFrame:inContentWorld:completionHandler:),
            )
        {
            return;
        }
        let world: *const AnyObject = msg_send![worlds, defaultClientWorld];
        let Some(world) = world.as_ref() else { return };
        let handler: Option<Retained<AnyObject>> = msg_send![class, new];
        let Some(handler) = handler else { return };
        let name = NSString::from_str(HANDLER);
        // A second handler of the same name in the same world raises, so one already there goes first.
        let _: () =
            msg_send![controller, removeScriptMessageHandlerForName: &*name, contentWorld: world];
        // The controller holds the handler from here on.
        let _: () = msg_send![
            controller,
            addScriptMessageHandler: &*handler,
            contentWorld: world,
            name: &*name
        ];
        let source = NSString::from_str(SCRIPT);
        let script: Allocated<AnyObject> = msg_send![scripts, alloc];
        let script: Option<Retained<AnyObject>> = msg_send![
            script,
            initWithSource: &*source,
            injectionTime: AT_DOCUMENT_END,
            forMainFrameOnly: true,
            inContentWorld: world
        ];
        if let Some(script) = script {
            let _: () = msg_send![controller, addUserScript: &*script];
        }
        // The page already there gets the menu now. The script starts once a document, so a page that gets it both ways
        // runs it once. WebKit copies the block, and what it answers is not needed.
        let done = RcBlock::new(|_value: *mut AnyObject, _error: *mut AnyObject| {});
        let _: () = msg_send![
            view,
            evaluateJavaScript: &*source,
            inFrame: ptr::null_mut::<AnyObject>(),
            inContentWorld: world,
            completionHandler: &*done
        ];
    }

    /// Takes the handler out of the closing view, and lets the view go. Tauri runs this on the main thread before the
    /// close, which is sent after it. A newer browser's view stays.
    pub fn let_go<R: Runtime>(webview: &Webview<R>, park: bool) {
        MENU.gone();
        let _ = webview.with_webview(move |platform| {
            let closing = platform.inner() as *const AnyObject;
            // SAFETY: the closing webview's live user content controller, on the main thread.
            if let Some(controller) =
                unsafe { (platform.controller() as *const AnyObject).as_ref() }
            {
                if !park { unsafe { uninstall(controller) }; }
            }
            let _ = KEPT.try_with(|kept| {
                let held = kept.take();
                if held
                    .as_ref()
                    .and_then(|held| held.view.load())
                    .is_some_and(|view| !ptr::eq(&*view, closing))
                {
                    kept.set(held);
                }
            });
        });
    }

    /// Takes the handler out, so nothing the closing view's page says reaches the app.
    ///
    /// # Safety
    ///
    /// On the main thread, with a live user content controller.
    unsafe fn uninstall(controller: &AnyObject) {
        let Some(worlds) = AnyClass::get(c"WKContentWorld") else {
            return;
        };
        if !answers(
            controller,
            sel!(removeScriptMessageHandlerForName:contentWorld:),
        ) {
            return;
        }
        let world: *const AnyObject = msg_send![worlds, defaultClientWorld];
        let Some(world) = world.as_ref() else { return };
        let name = NSString::from_str(HANDLER);
        let _: () =
            msg_send![controller, removeScriptMessageHandlerForName: &*name, contentWorld: world];
    }
}

/// Elsewhere a page shows no menu of the shell's.
#[cfg(not(target_os = "macos"))]
mod platform {
    use tauri::{AppHandle, Runtime, Webview};

    pub fn keep<R: Runtime>(_webview: &Webview<R>, _app: &AppHandle<R>, _fresh: bool) {}
    pub fn let_go<R: Runtime>(_webview: &Webview<R>, _park: bool) {}
}

pub use platform::{keep, let_go};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_says_that_the_menu_showed_or_went_and_what_the_user_commented_on() {
        assert_eq!(
            heard(r#"{"type":"menu","shown":true}"#),
            Some(Said::Menu { shown: true })
        );
        assert_eq!(
            heard(r#"{"type":"menu","shown":false}"#),
            Some(Said::Menu { shown: false })
        );
        assert_eq!(
            heard(r#"{"type":"comment","text":"  the words, as selected\n"}"#),
            Some(Said::Comment {
                text: "  the words, as selected\n".into()
            })
        );
    }

    #[test]
    fn anything_else_the_page_says_is_refused() {
        for refused in [
            "",
            "not json",
            "null",
            "[]",
            r#""menu""#,
            r#"["menu",true]"#,
            r#"["comment","words"]"#,
            r#"{"type":"close"}"#,
            r#"{"type":"Menu","shown":true}"#,
            r#"{"shown":true}"#,
            r#"{"type":"menu"}"#,
            r#"{"type":"menu","shown":"yes"}"#,
            r#"{"type":"menu","shown":true,"also":1}"#,
            r#"{"type":"comment"}"#,
            r#"{"type":"comment","text":42}"#,
            r#"{"type":"comment","text":null}"#,
            r#"{"type":"comment","text":["words"]}"#,
            r#"{"type":"comment","text":""}"#,
            r#"{"type":"comment","text":" \n\t  "}"#,
            r#"{"type":"comment","text":"words","url":"https://example.com/"}"#,
            r#"{"type":"comment","text":"words"} and more"#,
        ] {
            assert_eq!(heard(refused), None, "{refused}");
        }
    }

    #[test]
    fn a_long_comment_is_cut_to_its_limit_without_cutting_a_character_in_two() {
        // Two, three and four bytes a character, and one byte before them, so the cut falls inside none of them.
        for long in [
            "é".repeat(MOST + 5),
            "語".repeat(MOST + 1),
            format!("a{}", "🙂".repeat(MOST)),
        ] {
            let message = serde_json::json!({ "type": "comment", "text": long }).to_string();
            let Some(Said::Comment { text }) = heard(&message) else {
                panic!("refused: {:?}", long.chars().next())
            };
            assert_eq!(text.chars().count(), MOST);
            assert!(long.starts_with(&text));
        }
        let exact = "w".repeat(MOST);
        let message = serde_json::json!({ "type": "comment", "text": exact }).to_string();
        assert_eq!(
            heard(&message),
            Some(Said::Comment { text: exact }),
            "words at the limit are not cut"
        );
        assert_eq!(cut("naïve", 3), "naï");
        assert_eq!(cut("naïve", 10), "naïve");
    }

    #[test]
    fn a_message_longer_than_any_comment_can_make_is_refused_unread() {
        let longest = format!(
            r#"{{"type":"comment","text":"{}"}}"#,
            "\\u001f".repeat(MOST)
        );
        assert!(longest.len() <= LONGEST);
        assert!(
            heard(&longest).is_some(),
            "the longest a comment can be written"
        );
        let longer = format!(r#"{{"type":"comment","text":"{}"}}"#, "w".repeat(LONGEST));
        assert_eq!(heard(&longer), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn escape_is_the_menus_while_it_shows_and_the_windows_once_it_goes() {
        use super::super::escape::tells_window;
        const ESCAPE: u16 = 53;
        let said = |message: &str| heard(message).expect(message);
        let menu = Showing::default();
        assert!(
            tells_window(ESCAPE, false, menu.now()),
            "no menu: Escape closes the canvas"
        );
        menu.hear(&said(r#"{"type":"menu","shown":true}"#));
        assert!(
            !tells_window(ESCAPE, false, menu.now()),
            "the menu shows: the page's Escape hides it"
        );
        menu.hear(&said(r#"{"type":"comment","text":"words"}"#));
        assert!(
            !tells_window(ESCAPE, false, menu.now()),
            "a comment says nothing of the menu"
        );
        menu.hear(&said(r#"{"type":"menu","shown":false}"#));
        assert!(
            tells_window(ESCAPE, false, menu.now()),
            "the menu went: the next Escape closes the canvas"
        );
        menu.hear(&said(r#"{"type":"menu","shown":true}"#));
        menu.gone();
        assert!(
            tells_window(ESCAPE, false, menu.now()),
            "a page load or the browser closing takes the menu down"
        );
    }
}
