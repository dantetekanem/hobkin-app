//! Local file resolution, MIME detection, and bounded transfer encoding for Canvas file uploads,
//! drag-and-drop onto dropzones, and file/image clipboard paste.
use std::fs::{self, OpenOptions};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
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

/// Sensitive absolute system roots that must never be uploaded from a browser action.
const SENSITIVE_SYSTEM_ROOTS: &[&str] = &[
    "/etc",
    "/private",
    "/var",
    "/system",
    "/library",
    "/dev",
    "/proc",
    "/sys",
];

/// Sensitive home-relative roots that must never be uploaded from a browser action.
const SENSITIVE_HOME_SUBDIRS: &[&str] = &[
    ".hobkin",
    ".ssh",
    ".aws",
    ".gnupg",
    ".kube",
    "library",
];

fn home_roots() -> (Vec<PathBuf>, Vec<PathBuf>) {
    let mut homes = Vec::new();
    if let Some(home) = std::env::var_os("HOME") {
        let p = PathBuf::from(home);
        if let Ok(canon) = fs::canonicalize(&p) {
            if canon != p {
                homes.push(canon);
            }
        }
        homes.push(p);
    }
    let mut extra_sensitive = Vec::new();
    if let Some(client_home) = std::env::var_os("HOBKIN_CLIENT_HOME") {
        let p = PathBuf::from(client_home);
        if let Ok(canon) = fs::canonicalize(&p) {
            if canon != p {
                extra_sensitive.push(canon);
            }
        }
        extra_sensitive.push(p);
    }
    (homes, extra_sensitive)
}

fn path_starts_with_ci(path: &Path, prefix: &Path) -> bool {
    let mut path_comps = path.components();
    for pref_comp in prefix.components() {
        let Some(p_comp) = path_comps.next() else {
            return false;
        };
        match (pref_comp, p_comp) {
            (Component::RootDir, Component::RootDir) => {}
            (Component::Normal(a), Component::Normal(b)) => {
                if !a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy()) {
                    return false;
                }
            }
            (a, b) if a == b => {}
            _ => return false,
        }
    }
    true
}

/// Returns true if a file name matches a known secret, key, credential, or Hobkin state file.
fn is_sensitive_filename(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with(".env")
        || lower.ends_with(".key")
        || lower.ends_with(".pem")
        || lower.ends_with(".p12")
        || lower.ends_with(".pfx")
        || lower.ends_with(".kdbx")
        || lower.ends_with(".keychain")
        || lower.ends_with(".keychain-db")
        || lower.starts_with("credentials")
        || matches!(
            lower.as_str(),
            "host.json"
                | "voice.json"
                | "remote.json"
                | "auth.json"
                | "id_rsa"
                | "id_ed25519"
                | "id_ecdsa"
                | "id_dsa"
        )
}

fn validate_path_policy(
    path: &Path,
    homes: &[PathBuf],
    extra_sensitive: &[PathBuf],
) -> Result<(), String> {
    for comp in path.components() {
        match comp {
            Component::ParentDir => {
                return Err(format!(
                    "Path traversal (`..`) is not allowed: {}",
                    path.display()
                ));
            }
            Component::Normal(part) => {
                let s = part.to_string_lossy();
                if s.starts_with('.') {
                    return Err(format!(
                        "Hidden dotfiles and dot-directories cannot be uploaded: {}",
                        path.display()
                    ));
                }
            }
            _ => {}
        }
    }
    for root in SENSITIVE_SYSTEM_ROOTS {
        if path_starts_with_ci(path, Path::new(root)) {
            return Err(format!(
                "System directory cannot be uploaded: {}",
                path.display()
            ));
        }
    }
    for sensitive in extra_sensitive {
        if path_starts_with_ci(path, sensitive) {
            return Err(format!(
                "Protected application directory cannot be uploaded: {}",
                path.display()
            ));
        }
    }
    for home in homes {
        for sub in SENSITIVE_HOME_SUBDIRS {
            if path_starts_with_ci(path, &home.join(sub)) {
                return Err(format!(
                    "Protected directory cannot be uploaded: {}",
                    path.display()
                ));
            }
        }
    }
    if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
        if is_sensitive_filename(name) {
            return Err(format!(
                "Sensitive file cannot be uploaded: {}",
                path.display()
            ));
        }
    }
    Ok(())
}

/// Checks that `expanded` itself and its ancestor components are not symlinks before canonicalization.
fn reject_symlinks_in_path(expanded: &Path, homes: &[PathBuf]) -> Result<(), String> {
    // Reject `..` before inspecting ancestors so symlink checks follow lexical components cleanly.
    if expanded
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err(format!(
            "Path traversal (`..`) is not allowed: {}",
            expanded.display()
        ));
    }
    let leaf_meta = fs::symlink_metadata(expanded)
        .map_err(|err| format!("File not found ({}): {err}", expanded.display()))?;
    if leaf_meta.file_type().is_symlink() {
        return Err(format!(
            "Symlinks cannot be uploaded: {}",
            expanded.display()
        ));
    }
    // Check ancestors below `$HOME` (if under `$HOME`, in case `$HOME` itself sits behind a system mount)
    // or all ancestors otherwise.
    let skip_root = homes.iter().find(|h| expanded.starts_with(h));
    let mut prefix = PathBuf::new();
    for comp in expanded.components() {
        prefix.push(comp);
        if matches!(comp, Component::RootDir) {
            continue;
        }
        if let Some(home) = skip_root {
            if home.starts_with(&prefix) {
                continue;
            }
        }
        let meta = fs::symlink_metadata(&prefix)
            .map_err(|err| format!("Could not inspect {}: {err}", prefix.display()))?;
        if meta.file_type().is_symlink() {
            return Err(format!(
                "Symlink paths cannot be uploaded: {}",
                expanded.display()
            ));
        }
    }
    Ok(())
}

/// Expands, checks symlinks, canonicalizes, and enforces the upload path security policy.
fn validate_and_canonicalize(raw: &str) -> Result<(PathBuf, fs::Metadata), String> {
    let expanded = expand_user_path(raw)?;
    let (homes, extra_sensitive) = home_roots();
    validate_path_policy(&expanded, &homes, &extra_sensitive)?;
    reject_symlinks_in_path(&expanded, &homes)?;
    let canonical = fs::canonicalize(&expanded)
        .map_err(|err| format!("File not found ({}): {err}", expanded.display()))?;
    validate_path_policy(&canonical, &homes, &extra_sensitive)?;
    let meta = fs::symlink_metadata(&canonical)
        .map_err(|err| format!("Could not inspect {}: {err}", canonical.display()))?;
    if meta.file_type().is_symlink() {
        return Err(format!(
            "Symlinks cannot be uploaded: {}",
            canonical.display()
        ));
    }
    Ok((canonical, meta))
}

fn validate_directory_tree(
    dir: &Path,
    depth: usize,
    homes: &[PathBuf],
    extra_sensitive: &[PathBuf],
) -> Result<(), String> {
    if depth > MAX_DIR_DEPTH {
        return Err(format!(
            "Directory exceeds maximum upload depth ({MAX_DIR_DEPTH}): {}",
            dir.display()
        ));
    }
    let mut entries = Vec::new();
    for entry in fs::read_dir(dir)
        .map_err(|err| format!("Could not read directory {}: {err}", dir.display()))?
    {
        entries.push(
            entry.map_err(|err| format!("Could not read entry in {}: {err}", dir.display()))?,
        );
    }
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let file_name = entry.file_name();
        let name_str = file_name.to_string_lossy();
        if name_str == ".DS_Store" {
            continue;
        }
        let path = entry.path();
        let meta = fs::symlink_metadata(&path)
            .map_err(|err| format!("Could not inspect {}: {err}", path.display()))?;
        if meta.file_type().is_symlink() {
            return Err(format!(
                "Symlinks cannot be uploaded: {}",
                path.display()
            ));
        }
        if is_sensitive_filename(&name_str) {
            return Err(format!(
                "Sensitive file cannot be uploaded: {}",
                path.display()
            ));
        }
        if name_str.starts_with('.') {
            return Err(format!(
                "Hidden dotfiles and dot-directories cannot be uploaded: {}",
                path.display()
            ));
        }
        validate_path_policy(&path, homes, extra_sensitive)?;
        if meta.is_dir() {
            validate_directory_tree(&path, depth + 1, homes, extra_sensitive)?;
        }
    }
    Ok(())
}

fn file_record(path: PathBuf, relative_path: Option<String>) -> Result<ResolvedFile, String> {
    let meta = fs::symlink_metadata(&path)
        .map_err(|err| format!("Could not read {}: {err}", path.display()))?;
    if meta.file_type().is_symlink() {
        return Err(format!("Symlinks cannot be uploaded: {}", path.display()));
    }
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
    homes: &[PathBuf],
    extra_sensitive: &[PathBuf],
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
        let meta = fs::symlink_metadata(&path)
            .map_err(|err| format!("Could not inspect {}: {err}", path.display()))?;
        if meta.file_type().is_symlink() {
            return Err(format!(
                "Symlinks cannot be uploaded: {}",
                path.display()
            ));
        }
        if is_sensitive_filename(&name_str) {
            return Err(format!(
                "Sensitive file cannot be uploaded: {}",
                path.display()
            ));
        }
        if name_str.starts_with('.') {
            continue;
        }
        let rel = format!("{rel_prefix}/{name_str}");
        if meta.is_dir() {
            validate_path_policy(&path, homes, extra_sensitive)?;
            collect_directory_files(&path, &rel, depth + 1, homes, extra_sensitive, out)?;
        } else if meta.is_file() {
            let canonical = fs::canonicalize(&path)
                .map_err(|err| format!("Could not inspect {}: {err}", path.display()))?;
            validate_path_policy(&canonical, homes, extra_sensitive)?;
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
    let (homes, extra_sensitive) = home_roots();
    let mut out = Vec::with_capacity(raw_paths.len());
    for raw in raw_paths {
        let (canonical, meta) = validate_and_canonicalize(raw)?;
        if meta.is_dir() {
            if !allow_dirs {
                return Err(format!(
                    "{} is a directory. Pass directory: true to upload a folder, or specify files.",
                    canonical.display()
                ));
            }
            validate_directory_tree(&canonical, 0, &homes, &extra_sensitive)?;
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
    let (homes, extra_sensitive) = home_roots();
    let mut out = Vec::new();
    for raw in raw_paths {
        if out.len() >= MAX_UPLOAD_FILES {
            return Err(format!(
                "At most {MAX_UPLOAD_FILES} files can be attached at once."
            ));
        }
        let (canonical, meta) = validate_and_canonicalize(raw)?;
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
            collect_directory_files(&canonical, &root_name, 0, &homes, &extra_sensitive, &mut out)?;
        } else {
            out.push(file_record(canonical, None)?);
        }
    }
    if out.is_empty() {
        return Err("No files found to attach.".into());
    }
    Ok(out)
}

fn read_regular_no_follow(path: &Path) -> Result<Vec<u8>, String> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // O_NOFOLLOW on macOS (sys/fcntl.h) prevents TOCTOU symlink swaps between validation and read.
        const O_NOFOLLOW: i32 = 0x0100;
        opts.custom_flags(O_NOFOLLOW);
    }
    let mut file = opts
        .open(path)
        .map_err(|err| format!("Could not read {}: {err}", path.display()))?;
    let meta = file
        .metadata()
        .map_err(|err| format!("Could not inspect {}: {err}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("{} is not a regular file.", path.display()));
    }
    if meta.len() > MAX_TRANSFER_BYTES {
        return Err(format!(
            "{} exceeds the {:.0} MiB in-page transfer limit.",
            path.display(),
            MAX_TRANSFER_BYTES as f64 / (1024.0 * 1024.0),
        ));
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.read_to_end(&mut bytes)
        .map_err(|err| format!("Could not read {}: {err}", path.display()))?;
    Ok(bytes)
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
        let bytes = read_regular_no_follow(&file.path)?;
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

    fn test_sandbox_dir(tag: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("hobkin-files-test-{tag}-{}", std::process::id()))
    }

    #[test]
    fn resolve_and_prepare_validate_paths_and_expand_directories() {
        let dir = test_sandbox_dir("basic");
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

    #[test]
    fn rejects_sensitive_roots_dotfiles_and_secret_filenames() {
        let homes = vec![PathBuf::from("/Users/alice")];
        let extra = vec![PathBuf::from("/Users/alice/custom-hobkin-home")];
        for blocked in [
            "/Users/alice/.hobkin/client/host.json",
            "/Users/alice/.ssh/id_rsa",
            "/Users/alice/.aws/credentials",
            "/Users/alice/.gnupg/private-keys-v1.d/key",
            "/Users/alice/.kube/config",
            "/Users/alice/Library/Keychains/login.keychain-db",
            "/Users/alice/library/Preferences/com.apple.plist",
            "/Users/alice/custom-hobkin-home/client/host.json",
            "/etc/passwd",
            "/private/etc/passwd",
            "/var/db/dslocal/nodes/Default/users/root.plist",
            "/System/Library/CoreServices/SystemVersion.plist",
            "/Users/alice/project/.env",
            "/Users/alice/project/.env.production",
            "/Users/alice/project/.git/config",
            "/Users/alice/project/tls.key",
            "/Users/alice/project/cert.pem",
            "/Users/alice/project/host.json",
            "/Users/alice/project/voice.json",
            "/Users/alice/project/remote.json",
            "/Users/alice/project/auth.json",
            "/Users/alice/project/credentials.json",
            "/Users/alice/project/../secret.txt",
        ] {
            assert!(
                validate_path_policy(Path::new(blocked), &homes, &extra).is_err(),
                "expected rejection for {blocked}"
            );
        }

        // Also check end-to-end ~ expansion rejects ~/.hobkin/client/host.json and ~/.ssh/id_rsa.
        assert!(resolve_files(&["~/.hobkin/client/host.json".into()], false).is_err());
        assert!(resolve_files(&["~/.ssh/id_rsa".into()], false).is_err());
        assert!(resolve_native_paths(&["~/.hobkin/client/host.json".into()], false).is_err());
        assert!(resolve_native_paths(&["~/.ssh/id_rsa".into()], false).is_err());
        assert!(resolve_files(&["/etc/hosts".into()], false).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_direct_and_recursive_symlinks_and_sensitive_files_in_dirs() {
        let dir = test_sandbox_dir("symlinks");
        let _ = fs::remove_dir_all(&dir);
        let sub = dir.join("folder");
        fs::create_dir_all(&sub).unwrap();
        let target = dir.join("real.txt");
        fs::write(&target, b"real").unwrap();

        // Direct symlink to a regular file must be rejected.
        let link = dir.join("link.txt");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(resolve_files(&[link.to_string_lossy().into()], false).is_err());
        assert!(resolve_native_paths(&[link.to_string_lossy().into()], false).is_err());

        // Symlink inside an uploaded directory must be rejected during recursive traversal.
        let nested_link = sub.join("nested-link.txt");
        std::os::unix::fs::symlink(&target, &nested_link).unwrap();
        assert!(resolve_files(&[sub.to_string_lossy().into()], true).is_err());
        assert!(resolve_native_paths(&[sub.to_string_lossy().into()], true).is_err());
        fs::remove_file(&nested_link).unwrap();

        // Directory symlink as an ancestor of a file must be rejected.
        let dir_link = dir.join("dir-link");
        std::os::unix::fs::symlink(&sub, &dir_link).unwrap();
        fs::write(sub.join("ok.txt"), b"ok").unwrap();
        assert!(resolve_files(&[dir_link.join("ok.txt").to_string_lossy().into()], false).is_err());

        // Sensitive filename inside a directory must be rejected.
        fs::write(sub.join("host.json"), b"{\"token\":\"x\"}").unwrap();
        assert!(resolve_files(&[sub.to_string_lossy().into()], true).is_err());
        assert!(resolve_native_paths(&[sub.to_string_lossy().into()], true).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_directory_exceeding_max_upload_depth() {
        let dir = test_sandbox_dir("max-depth");
        let _ = fs::remove_dir_all(&dir);

        // Build exactly MAX_DIR_DEPTH nested subdirectories: allowed.
        let mut cursor = dir.clone();
        for level in 1..=MAX_DIR_DEPTH {
            cursor = cursor.join(format!("d{level}"));
        }
        fs::create_dir_all(&cursor).unwrap();
        fs::write(cursor.join("ok.txt"), b"ok").unwrap();
        assert!(resolve_native_paths(&[dir.to_string_lossy().into()], true).is_ok());

        // Adding one more nested directory (depth == MAX_DIR_DEPTH + 1) must be rejected
        // so WKOpenPanel cannot upload unvalidated deep symlinks or secrets.
        let too_deep = cursor.join("too_deep");
        fs::create_dir_all(&too_deep).unwrap();
        fs::write(too_deep.join("hidden.txt"), b"deep").unwrap();
        let err = resolve_native_paths(&[dir.to_string_lossy().into()], true).unwrap_err();
        assert!(
            err.contains("maximum upload depth"),
            "unexpected error for too-deep directory: {err}"
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
