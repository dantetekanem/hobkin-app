//! WebKit owns the transfer, including cookies and page-generated data. Never fetch the link again.
use std::io::ErrorKind;
use std::path::Path;

use tauri::{webview::DownloadEvent, Manager, Runtime, Url, Webview};

pub(super) fn allow<R: Runtime>(view: &Webview<R>, event: DownloadEvent<'_>) -> bool {
    let DownloadEvent::Requested { url, destination } = event else {
        return true;
    };
    source_allowed(&url, view.config().build.dev_url.as_ref())
        && view
            .path()
            .download_dir()
            .is_ok_and(|dir| safe_target(&dir, destination))
}

// Wry dispatches an explicit download before its navigation hook. Check web addresses here too,
// including the origin inside a blob URL. A data URL needs no network or filesystem access.
fn source_allowed(url: &Url, own: Option<&Url>) -> bool {
    match url.scheme() {
        "data" => true,
        "blob" => super::navigation::destination(url.path(), own).is_ok(),
        _ => super::navigation::destination(url.as_str(), own).is_ok(),
    }
}

// Wry already numbers duplicate names. Keep that choice, but reject its working-directory
// fallback, paths supplied by a site, and existing entries (including dangling symlinks).
// WKDownload itself requires a nonexistent file when it starts the transfer.
fn safe_target(downloads: &Path, target: &Path) -> bool {
    let Some(name) = target.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    downloads.is_absolute()
        && target.parent() == Some(downloads)
        && !name.starts_with('.')
        && !name.contains(['\\', ':'])
        && !name.chars().any(char::is_control)
        && downloads.symlink_metadata().is_ok_and(|m| m.is_dir())
        && target
            .symlink_metadata()
            .is_err_and(|e| e.kind() == ErrorKind::NotFound)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn allows_attachments_and_page_exports_but_not_app_or_local_file_urls() {
        let own = Url::parse("http://127.0.0.1:9000").unwrap();
        let accepts = |url| source_allowed(&Url::parse(url).unwrap(), Some(&own));
        for url in [
            "https://cdn.example.org/export.fbx?part=1",
            "http://localhost:3000/export",
            "blob:https://example.org/uuid",
            "data:text/plain,hello",
        ] {
            assert!(accepts(url), "{url}");
        }
        for url in [
            "file:///private/file",
            "javascript:void(0)",
            "tauri://localhost/file",
            "about:blank",
            "https://user:pass@example.org/file",
            "http://127.0.0.1:9000/file",
            "http://localhost:4848/file",
            "http://localhost:5187/file",
            "blob:http://127.0.0.1:9000/uuid",
            "blob:http://localhost:4848/uuid",
            "blob:file:///uuid",
        ] {
            assert!(!accepts(url), "{url}");
        }
    }

    #[test]
    fn only_new_files_directly_inside_downloads_are_eligible() {
        let dir = std::env::temp_dir().join(format!("hobkin-download-test-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let accepts = |name: &str| safe_target(&dir, &dir.join(name));
        let existing = dir.join("Breathing Idle.fbx");
        assert!(safe_target(&dir, &existing));
        fs::write(&existing, b"original").unwrap();
        assert!(accepts("Breathing Idle (1).fbx"));
        assert!(!safe_target(&dir, &existing));
        fs::remove_file(&existing).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join("missing"), &existing).unwrap();
            assert!(!safe_target(&dir, &existing));
            fs::remove_file(&existing).unwrap();
        }
        for bad in [
            "",
            "..",
            "../escape",
            "/elsewhere",
            "sub/file",
            ".hidden",
            "a\\b",
            "line\nbreak",
        ] {
            assert!(!accepts(bad), "{bad}");
        }
        fs::remove_dir(&dir).unwrap();
    }
}
