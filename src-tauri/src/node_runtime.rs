use std::path::{Path, PathBuf};
use std::process::Command;

pub fn required() -> &'static str {
    include_str!("../../.tool-versions").lines().find_map(|line| line.strip_prefix("node ")).expect("missing project Node pin")
}

fn matches(path: &Path) -> bool {
    path.is_file() && Command::new(path).arg("--version").output().is_ok_and(|out| {
        out.status.success() && String::from_utf8_lossy(&out.stdout).trim().strip_prefix('v') == Some(required())
    })
}

/// Prefer the release's own Node, then the terminal's, then the usual Finder locations. Never launch an unverified runtime.
pub fn find(bundled: Option<PathBuf>) -> Option<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    bundled.into_iter().chain(std::env::split_paths(&path).map(|dir| dir.join("node")))
        .chain(["/opt/homebrew/bin/node", "/usr/local/bin/node"].map(PathBuf::from)).find(|node| matches(node))
}
