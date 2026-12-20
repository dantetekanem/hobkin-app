//! Local file resolution, MIME detection, and bounded transfer encoding for Canvas file uploads,
//! drag-and-drop onto dropzones, and file/image clipboard paste.
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

/// Maximum number of files accepted in a single upload, drop, or paste operation.
pub const MAX_UPLOAD_FILES: usize = 50;
/// Maximum total raw bytes encoded for JS `DataTransfer` injection (32 MiB).
/// Native `WKUIDelegate` file-panel overrides stream directly from disk via `NSURL` with no copy limit.
pub const MAX_TRANSFER_BYTES: u64 = 32 * 1024 * 1024;
/// Maximum directory recursion depth when expanding a folder upload (`directory: true`).
const MAX_DIR_DEPTH: usize = 8;

/// A validated local file ready for native WebKit file selection or JS `DataTransfer` injection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedFile {
    pub path: PathBuf,
    pub name: String,
    pub relative_path: Option<String>,
    pub mime: &'static str,
    pub size: u64,
    pub last_modified_ms: u64,
}

/// JSON-serializable file descriptor passed into fixed page-world transfer helpers.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PreparedFile {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relative_path: Option<String>,
    pub mime: String,
    pub size: u64,
    pub last_modified_ms: u64,
    pub base64: String,
}

/// Expands a leading `~/` or `~` using `$HOME` and requires an absolute path.
pub fn expand_user_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("File path is empty.".into());
    }
    if trimmed.contains('\0') {
        return Err("File path contains an invalid NUL byte.".into());
    }
    let expanded = if trimmed == "~" {
        let home = std::env::var_os("HOME").ok_or_else(|| "HOME directory is not set.".to_string())?;
        PathBuf::from(home)
    } else if let Some(rest) = trimmed.strip_prefix("~/") {
        let home = std::env::var_os("HOME").ok_or_else(|| "HOME directory is not set.".to_string())?;
        PathBuf::from(home).join(rest)
    } else {
        PathBuf::from(trimmed)
    };
    if !expanded.is_absolute() {
        return Err(format!(
            "Give an absolute file path (or start with ~/): {trimmed}"
        ));
    }
    Ok(expanded)
}

/// Infers a standard MIME type from a file's extension.
pub fn mime_type_for_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    match ext.as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("avif") => "image/avif",
        Some("bmp") => "image/bmp",
        Some("ico") => "image/x-icon",
        Some("heic") => "image/heic",
        Some("heif") => "image/heif",
        Some("tiff" | "tif") => "image/tiff",
        Some("pdf") => "application/pdf",
        Some("txt" | "log") => "text/plain",
        Some("md" | "markdown") => "text/markdown",
        Some("html" | "htm") => "text/html",
        Some("css") => "text/css",
        Some("js" | "mjs" | "cjs") => "text/javascript",
        Some("ts" | "tsx") => "text/typescript",
        Some("json") => "application/json",
        Some("xml") => "application/xml",
        Some("csv") => "text/csv",
        Some("yaml" | "yml") => "application/yaml",
        Some("rtf") => "application/rtf",
        Some("doc") => "application/msword",
        Some("docx") => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        Some("xls") => "application/vnd.ms-excel",
        Some("xlsx") => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        Some("ppt") => "application/vnd.ms-powerpoint",
        Some("pptx") => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        Some("zip") => "application/zip",
        Some("gz" | "gzip") => "application/gzip",
        Some("tar") => "application/x-tar",
        Some("7z") => "application/x-7z-compressed",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("ogg") => "audio/ogg",
        Some("m4a") => "audio/mp4",
        Some("flac") => "audio/flac",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mov") => "video/quicktime",
        Some("glb") => "model/gltf-binary",
        Some("gltf") => "model/gltf+json",
        Some("obj") => "model/obj",
        Some("stl") => "model/stl",
        Some("usdz") => "model/vnd.usdz+zip",
        Some("fbx") => "application/octet-stream",
        _ => "application/octet-stream",
    }
}

fn file_record(path: PathBuf, relative_path: Option<String>) -> Result<ResolvedFile, String> {
    let meta = fs::metadata(&path)
        .map_err(|err| format!("Could not read {}: {err}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("{} is not a regular file.", path.display()));
    }
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .ok_or_else(|| format!("Invalid file name: {}", path.display()))?
        .to_owned();
    let last_modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let mime = mime_type_for_path(&path);
    Ok(ResolvedFile {
        path,
        name,
        relative_path,
        mime,
        size: meta.len(),
        last_modified_ms,
    })
}

fn collect_directory_files(
    dir: &Path,
    rel_prefix: &str,
    depth: usize,
    out: &mut Vec<ResolvedFile>,
) -> Result<(), String> {
    if depth > MAX_DIR_DEPTH {
        return Ok(());
    }
    let mut entries: Vec<_> = fs::read_dir(dir)
        .map_err(|err| format!("Could not read directory {}: {err}", dir.display()))?
        .filter_map(Result::ok)
        .collect();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        if out.len() >= MAX_UPLOAD_FILES {
            return Err(format!(
                "Too many files in directory (limit is {MAX_UPLOAD_FILES})."
            ));
        }
        let file_name = entry.file_name();
        let name_str = file_name.to_string_lossy();
        if name_str == ".DS_Store" {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        let rel = format!("{rel_prefix}/{name_str}");
        if meta.is_dir() {
            collect_directory_files(&path, &rel, depth + 1, out)?;
        } else if meta.is_file() {
            let canonical = fs::canonicalize(&path).unwrap_or(path);
            out.push(file_record(canonical, Some(rel))?);
        }
    }
    Ok(())
}

/// Validates and canonicalizes file paths for native `WKUIDelegate` (`NSOpenPanel`) selection.
/// When `allow_dirs` is true, directories are preserved as directory URLs (for `<input webkitdirectory>`).
pub fn resolve_native_paths(raw_paths: &[String], allow_dirs: bool) -> Result<Vec<PathBuf>, String> {
    if raw_paths.is_empty() {
        return Err("Provide at least one file path.".into());
    }
    if raw_paths.len() > MAX_UPLOAD_FILES {
        return Err(format!(
            "At most {MAX_UPLOAD_FILES} files can be selected at once."
        ));
    }
    let mut out = Vec::with_capacity(raw_paths.len());
    for raw in raw_paths {
        let expanded = expand_user_path(raw)?;
        let canonical = fs::canonicalize(&expanded)
            .map_err(|err| format!("File not found ({}): {err}", expanded.display()))?;
        let meta = fs::metadata(&canonical)
            .map_err(|err| format!("Could not inspect {}: {err}", canonical.display()))?;
        if meta.is_dir() {
            if !allow_dirs {
                return Err(format!(
                    "{} is a directory. Pass directory: true to upload a folder, or specify files.",
                    canonical.display()
                ));
            }
        } else if !meta.is_file() {
            return Err(format!("{} is not a regular file.", canonical.display()));
        }
        out.push(canonical);
    }
    Ok(out)
}

/// Resolves files (optionally expanding directories) for JS `DataTransfer` injection.
pub fn resolve_files(raw_paths: &[String], expand_dirs: bool) -> Result<Vec<ResolvedFile>, String> {
    if raw_paths.is_empty() {
        return Err("Provide at least one file path.".into());
    }
    let mut out = Vec::new();
    for raw in raw_paths {
        if out.len() >= MAX_UPLOAD_FILES {
            return Err(format!(
                "At most {MAX_UPLOAD_FILES} files can be attached at once."
            ));
        }
        let expanded = expand_user_path(raw)?;
        let canonical = fs::canonicalize(&expanded)
            .map_err(|err| format!("File not found ({}): {err}", expanded.display()))?;
        let meta = fs::metadata(&canonical)
            .map_err(|err| format!("Could not inspect {}: {err}", canonical.display()))?;
        if meta.is_dir() {
            if !expand_dirs {
                return Err(format!(
                    "{} is a directory. Pass directory: true to upload a folder, or specify files.",
                    canonical.display()
                ));
            }
            let root_name = canonical
                .file_name()
                .and_then(|n| n.to_str())
                .filter(|n| !n.is_empty())
                .unwrap_or("folder")
                .to_owned();
            collect_directory_files(&canonical, &root_name, 0, &mut out)?;
        } else {
            out.push(file_record(canonical, None)?);
        }
    }
    if out.is_empty() {
        return Err("No files found to attach.".into());
    }
    Ok(out)
}

/// Reads and base64-encodes validated files for page-world `DataTransfer` / `ClipboardEvent` transfer.
pub fn prepare_for_transfer(
    raw_paths: &[String],
    expand_dirs: bool,
) -> Result<Vec<PreparedFile>, String> {
    let resolved = resolve_files(raw_paths, expand_dirs)?;
    let total: u64 = resolved.iter().map(|f| f.size).sum();
    if total > MAX_TRANSFER_BYTES {
        return Err(format!(
            "Selected files total {:.1} MiB, exceeding the {:.0} MiB in-page transfer limit.",
            total as f64 / (1024.0 * 1024.0),
            MAX_TRANSFER_BYTES as f64 / (1024.0 * 1024.0),
        ));
    }
    let mut out = Vec::with_capacity(resolved.len());
    for file in resolved {
        let bytes = fs::read(&file.path)
            .map_err(|err| format!("Could not read {}: {err}", file.path.display()))?;
        out.push(PreparedFile {
            name: file.name,
            relative_path: file.relative_path,
            mime: file.mime.to_owned(),
            size: bytes.len() as u64,
            last_modified_ms: file.last_modified_ms,
            base64: encode_base64(&bytes),
        });
    }
    Ok(out)
}

/// RFC 4648 standard base64 encoder with zero external dependencies.
pub fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_rfc_4648_vectors() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(encode_base64(&[0x00, 0xff, 0x80]), "AP+A");
    }

    #[test]
    fn mime_detection_covers_common_web_and_document_types() {
        assert_eq!(mime_type_for_path(Path::new("photo.PNG")), "image/png");
        assert_eq!(mime_type_for_path(Path::new("resume.pdf")), "application/pdf");
        assert_eq!(mime_type_for_path(Path::new("data.json")), "application/json");
        assert_eq!(mime_type_for_path(Path::new("mesh.glb")), "model/gltf-binary");
        assert_eq!(mime_type_for_path(Path::new("unknown.xyz")), "application/octet-stream");
    }

    #[test]
    fn resolve_and_prepare_validate_paths_and_expand_directories() {
        let dir = std::env::temp_dir().join(format!("hobkin-files-test-{}", std::process::id()));
        let sub = dir.join("nested");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&sub).unwrap();
        let f1 = dir.join("hello.txt");
        let f2 = sub.join("pic.png");
        fs::write(&f1, b"hello").unwrap();
        fs::write(&f2, b"\x89PNG").unwrap();
        fs::write(dir.join(".DS_Store"), b"ignored").unwrap();

        assert!(resolve_files(&["relative/path.txt".into()], false).is_err());
        assert!(resolve_files(&[dir.to_string_lossy().into()], false).is_err());

        let single = prepare_for_transfer(&[f1.to_string_lossy().into()], false).unwrap();
        assert_eq!(single.len(), 1);
        assert_eq!(single[0].name, "hello.txt");
        assert_eq!(single[0].mime, "text/plain");
        assert_eq!(single[0].base64, "aGVsbG8=");

        let expanded = prepare_for_transfer(&[dir.to_string_lossy().into()], true).unwrap();
        assert_eq!(expanded.len(), 2);
        assert!(expanded.iter().any(|f| f.name == "hello.txt" && f.relative_path.as_deref().is_some_and(|p| p.ends_with("/hello.txt"))));
        assert!(expanded.iter().any(|f| f.name == "pic.png" && f.mime == "image/png"));

        let native_dir = resolve_native_paths(&[dir.to_string_lossy().into()], true).unwrap();
        assert_eq!(native_dir.len(), 1);
        assert!(native_dir[0].is_dir());

        let _ = fs::remove_dir_all(&dir);
    }
}
