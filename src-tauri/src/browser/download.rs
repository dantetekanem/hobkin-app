//! WebKit owns the transfer, including cookies and page-generated data. Never fetch the link again.
//! Tracks requested and completed downloads per canvas webview so callers can inspect saved paths
//! and wait for active transfers without guessing in `~/Downloads`.
use std::collections::HashMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{webview::DownloadEvent, Manager, Runtime, Url, Webview};

const MAX_RECORDS_PER_VIEW: usize = 50;

static NEXT_DOWNLOAD_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DownloadStatus {
    InProgress,
    Completed,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRecord {
    pub id: u64,
    pub url: String,
    pub filename: String,
    pub path: String,
    pub status: DownloadStatus,
    pub bytes: Option<u64>,
    pub started_at_ms: u64,
    pub finished_at_ms: Option<u64>,
}

#[derive(Default)]
struct DownloadStore {
    by_view: HashMap<String, Vec<DownloadRecord>>,
}

impl DownloadStore {
    fn record_requested(&mut self, label: &str, url: &str, destination: &Path) -> u64 {
        let id = NEXT_DOWNLOAD_ID.fetch_add(1, Ordering::Relaxed);
        let filename = destination
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("download")
            .to_owned();
        let entry = DownloadRecord {
            id,
            url: url.to_owned(),
            filename,
            path: destination.display().to_string(),
            status: DownloadStatus::InProgress,
            bytes: None,
            started_at_ms: now_ms(),
            finished_at_ms: None,
        };
        let list = self.by_view.entry(label.to_owned()).or_default();
        list.push(entry);
        if list.len() > MAX_RECORDS_PER_VIEW {
            let drain = list.len() - MAX_RECORDS_PER_VIEW;
            list.drain(0..drain);
        }
        id
    }

    fn record_finished(
        &mut self,
        label: &str,
        url: &str,
        path: Option<&Path>,
        success: bool,
    ) {
        let Some(list) = self.by_view.get_mut(label) else {
            return;
        };
        // Match the oldest in-progress download for this URL (macOS `DownloadEvent::Finished` leaves `path: None`).
        let path_str = path.map(|p| p.display().to_string());
        let matched_idx = list
            .iter()
            .position(|rec| rec.status == DownloadStatus::InProgress && rec.url == url)
            .or_else(|| {
                path_str.as_deref().and_then(|ps| {
                    list.iter()
                        .position(|rec| rec.status == DownloadStatus::InProgress && rec.path == ps)
                })
            })
            .or_else(|| {
                list.iter()
                    .rposition(|rec| rec.status == DownloadStatus::InProgress)
            });

        if let Some(rec) = matched_idx.and_then(|idx| list.get_mut(idx)) {
            if let Some(explicit) = path {
                rec.path = explicit.display().to_string();
                if let Some(name) = explicit.file_name().and_then(|n| n.to_str()) {
                    rec.filename = name.to_owned();
                }
            }
            rec.status = if success {
                DownloadStatus::Completed
            } else {
                DownloadStatus::Failed
            };
            rec.finished_at_ms = Some(now_ms());
            if success {
                rec.bytes = fs::metadata(PathBuf::from(&rec.path)).ok().map(|m| m.len());
            }
        }
    }

    fn list(&self, label: &str) -> Vec<DownloadRecord> {
        self.by_view.get(label).cloned().unwrap_or_default()
    }

    fn has_in_progress(&self, label: &str) -> bool {
        self.by_view
            .get(label)
            .is_some_and(|list| list.iter().any(|r| r.status == DownloadStatus::InProgress))
    }

    fn clear(&mut self, label: &str) {
        self.by_view.remove(label);
    }
}

fn store() -> &'static Mutex<DownloadStore> {
    static STORE: OnceLock<Mutex<DownloadStore>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(DownloadStore::default()))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub(super) fn allow<R: Runtime>(view: &Webview<R>, event: DownloadEvent<'_>) -> bool {
    match event {
        DownloadEvent::Requested { url, destination } => {
            let allowed = source_allowed(&url, view.config().build.dev_url.as_ref())
                && view
                    .path()
                    .download_dir()
                    .is_ok_and(|dir| safe_target(&dir, destination));
            if allowed {
                let mut guard = store().lock().unwrap_or_else(PoisonError::into_inner);
                guard.record_requested(view.label(), url.as_str(), destination);
            }
            allowed
        }
        DownloadEvent::Finished { url, path, success } => {
            let mut guard = store().lock().unwrap_or_else(PoisonError::into_inner);
            guard.record_finished(view.label(), url.as_str(), path.as_deref(), success);
            true
        }
        _ => true,
    }
}

/// Lists tracked downloads for a canvas webview label.
pub fn list(label: &str) -> Vec<DownloadRecord> {
    store()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .list(label)
}

/// Clears tracked download records when a canvas webview closes.
pub fn clear(label: &str) {
    store()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clear(label);
}

/// Waits until all currently in-progress downloads for `label` finish (or `timeout` elapses),
/// then returns the current download list.
pub fn wait_for_downloads(label: &str, timeout: Duration) -> Vec<DownloadRecord> {
    let deadline = Instant::now() + timeout;
    loop {
        let guard = store().lock().unwrap_or_else(PoisonError::into_inner);
        let pending = guard.has_in_progress(label);
        if !pending || Instant::now() >= deadline {
            return guard.list(label);
        }
        drop(guard);
        std::thread::sleep(Duration::from_millis(60));
    }
}

/// Formats download records into a concise, actionable text report.
pub fn format_downloads(records: &[DownloadRecord]) -> String {
    if records.is_empty() {
        return "No downloads recorded for this canvas.".into();
    }
    let mut lines = Vec::with_capacity(records.len() + 1);
    lines.push(format!("Downloads ({}):", records.len()));
    for rec in records {
        let status = match rec.status {
            DownloadStatus::InProgress => "in_progress",
            DownloadStatus::Completed => "completed",
            DownloadStatus::Failed => "failed",
        };
        let size = rec
            .bytes
            .map(|b| format!(" ({b} bytes)"))
            .unwrap_or_default();
        lines.push(format!(
            "- [{}] {}{} -> {}",
            status, rec.filename, size, rec.path
        ));
    }
    lines.join("\n")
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
        let _ = fs::remove_dir_all(&dir);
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

    #[test]
    fn download_store_tracks_requested_finished_and_sizes_even_when_macos_omits_finished_path() {
        let dir = std::env::temp_dir().join(format!("hobkin-dl-track-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir(&dir).unwrap();
        let file = dir.join("report.pdf");
        fs::write(&file, b"pdf-bytes").unwrap();

        let mut s = DownloadStore::default();
        s.record_requested("canvas-browser-1", "https://example.org/report.pdf", &file);
        assert!(s.has_in_progress("canvas-browser-1"));
        s.record_finished("canvas-browser-1", "https://example.org/report.pdf", None, true);
        assert!(!s.has_in_progress("canvas-browser-1"));

        let list = s.list("canvas-browser-1");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].status, DownloadStatus::Completed);
        assert_eq!(list[0].bytes, Some(9));
        assert_eq!(list[0].path, file.display().to_string());
        assert!(format_downloads(&list).contains("[completed] report.pdf (9 bytes)"));

        s.clear("canvas-browser-1");
        assert!(s.list("canvas-browser-1").is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
