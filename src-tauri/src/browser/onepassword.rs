//! Secret-free 1Password auto sign-in for the native Canvas browser.
//!
//! Credentials are fetched directly in Rust via the local `op` CLI (which triggers macOS Touch ID / Apple Watch
//! approval through the 1Password desktop app) and injected straight into WebKit's private `WKContentWorld`.
//! Passwords and one-time codes never cross IPC, the host WebSocket, React UI state, logs, or LLM transcripts.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::Url;

const OP_TIMEOUT: Duration = Duration::from_secs(45);
const CANDIDATE_BINS: &[&str] = &["/opt/homebrew/bin/op", "/usr/local/bin/op"];

/// Multi-part public suffixes and shared hosting domains where subdomain sharing is unsafe.
const MULTI_LABEL_SUFFIXES: &[&str] = &[
    "co.uk",
    "org.uk",
    "gov.uk",
    "ac.uk",
    "com.br",
    "org.br",
    "gov.br",
    "net.br",
    "com.au",
    "net.au",
    "org.au",
    "co.jp",
    "ne.jp",
    "or.jp",
    "co.nz",
    "co.in",
    "com.mx",
    "com.cn",
    "co.kr",
    "gc.ca",
    "github.io",
    "gitlab.io",
    "vercel.app",
    "netlify.app",
    "pages.dev",
    "web.app",
    "firebaseapp.com",
    "herokuapp.com",
    "appspot.com",
    "amazonaws.com",
    "azurewebsites.net",
    "cloudfront.net",
    "fly.dev",
    "railway.app",
    "onrender.com",
    "workers.dev",
    "ngrok.io",
    "ngrok-free.app",
];

/// Non-secret metadata for a matching 1Password Login item.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LoginCandidate {
    pub id: String,
    pub title: String,
    pub username: String,
    pub vault: String,
    pub url: String,
}

/// Ephemeral credentials kept strictly in Rust memory and zeroed on drop.
pub struct Credentials {
    pub username: String,
    pub password: String,
    pub totp: String,
}

impl Drop for Credentials {
    fn drop(&mut self) {
        zeroize_string(&mut self.username);
        zeroize_string(&mut self.password);
        zeroize_string(&mut self.totp);
    }
}

fn zeroize_string(secret: &mut String) {
    // SAFETY: We zero the initialized bytes of the owned Vec<u8> before clearing.
    unsafe {
        let bytes = secret.as_bytes_mut();
        for byte in bytes.iter_mut() {
            std::ptr::write_volatile(byte, 0);
        }
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
    secret.clear();
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum MatchRank {
    Exact = 0,
    Site = 1,
}

fn is_loopback_host(host: &str) -> bool {
    host == "localhost" || host.ends_with(".localhost") || host == "127.0.0.1" || host == "[::1]"
}

/// Checks whether a page URL is safe for 1Password autofill (HTTPS, or loopback HTTP for local development).
pub fn eligible_url(url: &Url) -> Result<String, String> {
    let host = url
        .host_str()
        .map(str::to_ascii_lowercase)
        .filter(|h| !h.is_empty())
        .ok_or_else(|| "This page has no web host for 1Password sign-in.".to_string())?;
    match url.scheme() {
        "https" => Ok(host),
        "http" if is_loopback_host(&host) => Ok(host),
        _ => Err("1Password auto sign-in only runs on HTTPS pages (or localhost).".into()),
    }
}

fn strip_www(host: &str) -> &str {
    host.strip_prefix("www.").unwrap_or(host)
}

fn is_ip_host(host: &str) -> bool {
    host.starts_with('[') || host.chars().all(|c| c.is_ascii_digit() || c == '.')
}

/// Computes the registrable site domain for anti-phishing host matching.
pub fn site_domain(raw_host: &str) -> Option<String> {
    let host = strip_www(raw_host.trim().trim_end_matches('.'));
    if host.is_empty() || is_ip_host(host) || host == "localhost" {
        return None;
    }
    let labels: Vec<&str> = host.split('.').collect();
    if labels.len() < 2 {
        return None;
    }
    let tail2 = format!("{}.{}", labels[labels.len() - 2], labels[labels.len() - 1]);
    if MULTI_LABEL_SUFFIXES.contains(&tail2.as_str()) {
        if labels.len() < 3 {
            return None;
        }
        return Some(format!(
            "{}.{}.{}",
            labels[labels.len() - 3],
            labels[labels.len() - 2],
            labels[labels.len() - 1]
        ));
    }
    Some(tail2)
}

fn match_host(page_host: &str, item_href: &str) -> Option<MatchRank> {
    let parsed = Url::parse(item_href)
        .or_else(|_| Url::parse(&format!("https://{item_href}")))
        .ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let item_host = parsed.host_str()?.to_ascii_lowercase();
    let p_norm = strip_www(page_host);
    let i_norm = strip_www(&item_host);
    if p_norm == i_norm {
        return Some(MatchRank::Exact);
    }
    if let (Some(p_site), Some(i_site)) = (site_domain(p_norm), site_domain(i_norm)) {
        if p_site == i_site {
            return Some(MatchRank::Site);
        }
    }
    None
}

#[derive(Deserialize)]
struct OpListItem {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    vault: Option<OpVault>,
    #[serde(default)]
    additional_information: Option<String>,
    #[serde(default)]
    urls: Vec<OpUrl>,
}

#[derive(Deserialize)]
struct OpVault {
    #[serde(default)]
    name: String,
}

#[derive(Deserialize)]
struct OpUrl {
    #[serde(default)]
    href: String,
}

#[derive(Deserialize)]
struct OpDetailItem {
    #[serde(default)]
    fields: Vec<OpField>,
}

#[derive(Deserialize)]
struct OpField {
    #[serde(default)]
    id: String,
    #[serde(default, rename = "type")]
    kind: String,
    #[serde(default)]
    purpose: String,
    #[serde(default)]
    label: String,
    #[serde(default)]
    value: Option<String>,
    #[serde(default)]
    totp: Option<String>,
}

/// Parses `op item list --categories Login --format json` output and returns candidates matching `page_host`.
pub fn filter_matching_items(json: &str, page_host: &str) -> Result<Vec<LoginCandidate>, String> {
    let items: Vec<OpListItem> =
        serde_json::from_str(json).map_err(|e| format!("Could not read 1Password item list: {e}"))?;
    let mut ranked: Vec<(MatchRank, LoginCandidate)> = Vec::new();
    for item in items {
        if !valid_item_id(&item.id) {
            continue;
        }
        let mut best: Option<(MatchRank, String)> = None;
        for entry in &item.urls {
            if let Some(rank) = match_host(page_host, &entry.href) {
                if best.as_ref().is_none_or(|(cur, _)| rank < *cur) {
                    best = Some((rank, entry.href.clone()));
                }
            }
        }
        if let Some((rank, matched_url)) = best {
            ranked.push((
                rank,
                LoginCandidate {
                    id: item.id,
                    title: item.title,
                    username: item.additional_information.unwrap_or_default(),
                    vault: item.vault.map(|v| v.name).unwrap_or_default(),
                    url: matched_url,
                },
            ));
        }
    }
    ranked.sort_by(|(ra, a), (rb, b)| ra.cmp(rb).then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase())));
    Ok(ranked.into_iter().map(|(_, c)| c).collect())
}

/// Selects a single candidate given an optional user/agent `item` hint (ID, title, or username).
pub fn select_candidate<'a>(
    candidates: &'a [LoginCandidate],
    hint: Option<&str>,
) -> Vec<&'a LoginCandidate> {
    let Some(raw) = hint.map(str::trim).filter(|s| !s.is_empty()) else {
        return candidates.iter().collect();
    };
    if let Some(exact_id) = candidates.iter().find(|c| c.id == raw) {
        return vec![exact_id];
    }
    let lowered = raw.to_ascii_lowercase();
    let exact: Vec<&LoginCandidate> = candidates
        .iter()
        .filter(|c| c.title.to_ascii_lowercase() == lowered || c.username.to_ascii_lowercase() == lowered)
        .collect();
    if !exact.is_empty() {
        return exact;
    }
    candidates
        .iter()
        .filter(|c| {
            c.title.to_ascii_lowercase().contains(&lowered)
                || c.username.to_ascii_lowercase().contains(&lowered)
        })
        .collect()
}

/// Extracts username, password, and TOTP (if already computed) from `op item get --format json --reveal`.
pub fn parse_item_credentials(json: &str) -> Result<(Credentials, bool), String> {
    let item: OpDetailItem =
        serde_json::from_str(json).map_err(|e| format!("Could not read 1Password item details: {e}"))?;
    let mut username = String::new();
    let mut password = String::new();
    let mut totp = String::new();
    let mut has_otp_field = false;

    for field in &item.fields {
        let value = field.value.as_deref().unwrap_or("").trim();
        let purpose = field.purpose.to_ascii_uppercase();
        let kind = field.kind.to_ascii_uppercase();
        let id_low = field.id.to_ascii_lowercase();
        let label_low = field.label.to_ascii_lowercase();

        if purpose == "USERNAME" && !value.is_empty() {
            username = value.to_owned();
        } else if purpose == "PASSWORD" && !value.is_empty() {
            password = value.to_owned();
        } else if kind == "OTP" {
            has_otp_field = true;
            if let Some(code) = field.totp.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
                totp = code.to_owned();
            }
        } else if username.is_empty()
            && kind != "CONCEALED"
            && !value.is_empty()
            && (id_low == "username"
                || id_low == "email"
                || label_low == "username"
                || label_low == "email"
                || label_low.contains("e-mail"))
        {
            username = value.to_owned();
        } else if password.is_empty()
            && kind == "CONCEALED"
            && !value.is_empty()
            && (id_low == "password" || label_low.contains("password"))
        {
            password = value.to_owned();
        }
    }

    Ok((
        Credentials {
            username,
            password,
            totp,
        },
        has_otp_field,
    ))
}

fn valid_item_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && !id.starts_with('-')
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
}

fn find_op_binary() -> Result<PathBuf, String> {
    for candidate in CANDIDATE_BINS {
        let path = Path::new(candidate);
        if path.is_file() {
            return Ok(path.to_path_buf());
        }
    }
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let candidate = dir.join("op");
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }
    Err("1Password CLI (`op`) is not installed. Install it (`brew install 1password-cli`) and enable 1Password desktop app integration.".into())
}

fn run_op(args: &[&str]) -> Result<String, String> {
    let op = find_op_binary()?;
    let mut child = Command::new(&op)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not start 1Password CLI: {e}"))?;

    let deadline = Instant::now() + OP_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("1Password timed out waiting for approval (Touch ID or unlock).".into());
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => {
                let _ = child.kill();
                return Err(format!("1Password CLI failed: {e}"));
            }
        }
    }

    let output = child
        .wait_with_output()
        .map_err(|e| format!("Could not read 1Password output: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        if stderr.to_ascii_lowercase().contains("cancel")
            || stderr.to_ascii_lowercase().contains("biometric")
            || stderr.to_ascii_lowercase().contains("not signed in")
        {
            return Err(format!("1Password authorization was not completed: {stderr}"));
        }
        return Err(if stderr.is_empty() {
            format!("1Password CLI exited with status {}.", output.status)
        } else {
            format!("1Password CLI error: {}", stderr.chars().take(300).collect::<String>())
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Lists all 1Password Login items matching the given page URL (returns non-secret metadata only).
pub fn list_matching(url: &Url) -> Result<Vec<LoginCandidate>, String> {
    let host = eligible_url(url)?;
    let stdout = run_op(&["item", "list", "--categories", "Login", "--format", "json"])?;
    filter_matching_items(&stdout, &host)
}

/// Fetches credentials for a single validated 1Password item ID.
pub fn fetch_credentials(item_id: &str) -> Result<Credentials, String> {
    if !valid_item_id(item_id) {
        return Err("Invalid 1Password item identifier.".into());
    }
    let stdout = run_op(&["item", "get", item_id, "--format", "json", "--reveal"])?;
    let (mut creds, has_otp_field) = parse_item_credentials(&stdout)?;
    if has_otp_field && creds.totp.is_empty() {
        if let Ok(code) = run_op(&["item", "get", item_id, "--otp"]) {
            let trimmed = code.trim();
            if !trimmed.is_empty() {
                creds.totp = trimmed.to_owned();
            }
        }
    }
    Ok(creds)
}

/// Formats a non-secret disambiguation message when multiple 1Password logins match a site.
pub fn format_multiple_matches(host: &str, matches: &[&LoginCandidate]) -> String {
    let mut lines = vec![format!(
        "Multiple 1Password logins match {host}. Retry with `item` set to the title or id:"
    )];
    for candidate in matches.iter().take(8) {
        let who = if candidate.username.is_empty() {
            String::new()
        } else {
            format!(" — {}", candidate.username)
        };
        let vault = if candidate.vault.is_empty() {
            String::new()
        } else {
            format!(" [{}]", candidate.vault)
        };
        lines.push(format!("- {}{who}{vault} (id: {})", candidate.title, candidate.id));
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn domain_matching_allows_subdomains_and_blocks_shared_hosting_cross_tenant() {
        assert_eq!(
            match_host("accounts.google.com", "https://google.com/login"),
            Some(MatchRank::Site)
        );
        assert_eq!(
            match_host("www.github.com", "https://github.com/session"),
            Some(MatchRank::Exact)
        );
        assert_eq!(
            match_host("app.company.co.uk", "https://company.co.uk"),
            Some(MatchRank::Site)
        );
        assert_eq!(
            match_host("evil.github.io", "https://victim.github.io"),
            None
        );
        assert_eq!(
            match_host("phish.vercel.app", "https://real.vercel.app"),
            None
        );
        assert_eq!(
            match_host("example.com", "https://evil-example.com"),
            None
        );
    }

    #[test]
    fn eligible_url_requires_https_except_loopback() {
        assert!(eligible_url(&Url::parse("https://github.com/login").unwrap()).is_ok());
        assert!(eligible_url(&Url::parse("http://localhost:3000/login").unwrap()).is_ok());
        assert!(eligible_url(&Url::parse("http://127.0.0.1:8080/login").unwrap()).is_ok());
        assert!(eligible_url(&Url::parse("http://github.com/login").unwrap()).is_err());
        assert!(eligible_url(&Url::parse("file:///etc/passwd").unwrap()).is_err());
    }

    #[test]
    fn filter_and_select_rank_exact_host_above_site_match() {
        let raw = r#"[
            {"id":"id1","title":"Main","additional_information":"me@work.com","vault":{"name":"Work"},"urls":[{"href":"https://example.com"}]},
            {"id":"id2","title":"Admin","additional_information":"admin@work.com","vault":{"name":"Work"},"urls":[{"href":"https://admin.example.com/login"}]},
            {"id":"id3","title":"Other","urls":[{"href":"https://unrelated.org"}]}
        ]"#;
        let list = filter_matching_items(raw, "admin.example.com").unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].id, "id2");
        assert_eq!(list[1].id, "id1");

        let by_id = select_candidate(&list, Some("id1"));
        assert_eq!(by_id.len(), 1);
        assert_eq!(by_id[0].title, "Main");

        let by_user = select_candidate(&list, Some("admin@work.com"));
        assert_eq!(by_user.len(), 1);
        assert_eq!(by_user[0].id, "id2");
    }

    #[test]
    fn parse_item_credentials_extracts_username_password_and_totp() {
        let raw = r#"{
            "fields": [
                {"id":"username","type":"STRING","purpose":"USERNAME","label":"username","value":"alice@example.com"},
                {"id":"password","type":"CONCEALED","purpose":"PASSWORD","label":"password","value":"s3cr3t"},
                {"id":"totp","type":"OTP","label":"one-time password","totp":"654321"}
            ]
        }"#;
        let (creds, has_otp) = parse_item_credentials(raw).unwrap();
        assert_eq!(creds.username, "alice@example.com");
        assert_eq!(creds.password, "s3cr3t");
        assert_eq!(creds.totp, "654321");
        assert!(has_otp);
    }

    #[test]
    fn valid_item_id_rejects_flag_injection() {
        assert!(valid_item_id("abc123_XYZ-9"));
        assert!(!valid_item_id("--vault=Private"));
        assert!(!valid_item_id("bad id with spaces"));
        assert!(!valid_item_id(""));
    }
}
