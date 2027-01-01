//! Passive app-level status only. The user gesture in setup goes through WebKit like Voice Mode.
use tauri::{Runtime, Webview};

#[cfg(target_os = "macos")]
fn permission(status: isize) -> &'static str {
    // AVAuthorizationStatus. A restricted app cannot request access either.
    match status {
        0 => "prompt",
        1 | 2 => "denied",
        3 => "granted",
        _ => "unknown",
    }
}

#[tauri::command]
pub fn microphone_permission<R: Runtime>(
    webview: Webview<R>,
) -> Result<Option<&'static str>, String> {
    crate::browser::from_main(&webview)?;
    #[cfg(target_os = "macos")]
    {
        use objc2::{msg_send, runtime::AnyClass};
        use objc2_foundation::NSString;
        #[link(name = "AVFoundation", kind = "framework")]
        extern "C" {
            static AVMediaTypeAudio: &'static NSString;
        }
        // A bare process doesn't have the app's microphone usage description or notification identity.
        if !crate::notices::bundled() {
            return Ok(None);
        }
        let Some(device) = AnyClass::get(c"AVCaptureDevice") else {
            return Ok(Some("unknown"));
        };
        // SAFETY: AVFoundation exports this immutable media type; the class method returns NSInteger.
        let status: isize =
            unsafe { msg_send![device, authorizationStatusForMediaType: AVMediaTypeAudio] };
        Ok(Some(permission(status)))
    }
    #[cfg(not(target_os = "macos"))]
    Ok(None)
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn microphone_permission_only_requests_undetermined_access() {
    assert_eq!(permission(0), "prompt");
    for status in [1, 2] {
        assert_eq!(permission(status), "denied");
    }
    assert_eq!(permission(3), "granted");
    assert_eq!(permission(4), "unknown");
}
