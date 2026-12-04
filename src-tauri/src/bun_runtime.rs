use std::path::{Path, PathBuf};
use std::process::Command;

/// The Bun the app needs: the one package.json pins as its package manager, `bun@<version>`.
pub fn required() -> &'static str {
    include_str!("../../package.json")
        .lines()
        .find_map(|line| line.trim().strip_prefix("\"packageManager\": \"bun@"))
        .map(|rest| rest.trim_end_matches(',').trim_end_matches('"'))
        .expect("missing Bun version")
}

fn matches(path: &Path) -> bool {
    path.is_file() && Command::new(path).arg("--version").output().is_ok_and(|out| {
        out.status.success() && String::from_utf8_lossy(&out.stdout).trim() == required()
    })
}

/// Release builds never fall through to a different runtime from the user's shell.
pub fn bundled(resources: &Path) -> Option<PathBuf> {
    let bun = resources.join("bun/bin/bun");
    matches(&bun).then_some(bun)
}

pub fn development() -> Option<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path).filter(|dir| dir.is_absolute()).map(|dir| dir.join("bun"))
        .chain(std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".bun/bin/bun")))
        .chain(["/opt/homebrew/bin/bun", "/usr/local/bin/bun"].map(PathBuf::from))
        .find(|bun| matches(bun))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn release_requires_its_own_executable_and_exact_pin() {
        let root = std::env::temp_dir().join(format!("hobkin-bun-test-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let bin = root.join("bun/bin/bun");
        fs::create_dir_all(bin.parent().unwrap()).unwrap();
        assert_eq!(bundled(&root), None);
        fs::write(&bin, "#!/bin/sh\necho 0.0.1\n").unwrap();
        fs::set_permissions(&bin, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(bundled(&root), None);
        fs::write(&bin, format!("#!/bin/sh\necho {}\n", required())).unwrap();
        assert_eq!(bundled(&root), Some(bin));
        fs::remove_dir_all(root).unwrap();
    }
}
