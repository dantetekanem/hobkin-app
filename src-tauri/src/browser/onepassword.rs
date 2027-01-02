//! Secret-free 1Password auto sign-in for the native Canvas browser.
//!
//! Credentials are fetched directly in Rust via the local `op` CLI (which triggers macOS Touch ID / Apple Watch
//! approval through the 1Password desktop app) and injected straight into WebKit's private `WKContentWorld`.
//! Passwords and one-time codes never cross IPC, the host WebSocket, React UI state, logs, or LLM transcripts.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::Url;

const OP_TIMEOUT: Duration = Duration::from_secs(45);
/// Non-secret Login URL/title list cache TTL so repeated sign-in checks across pages are instant.
const LIST_CACHE_TTL: Duration = Duration::from_secs(60);
const CANDIDATE_BINS: &[&str] = &["/opt/homebrew/bin/op", "/usr/local/bin/op"];

static LIST_CACHE: Mutex<Option<(Instant, String)>> = Mutex::new(None);

/// Two-label public suffixes (ICANN ccTLD registries + multi-tenant SaaS & cloud hosting domains)
/// where sharing credentials across sibling subdomains would enable cross-tenant phishing.
const MULTI_LABEL_SUFFIXES: &[&str] = &[
    // United Kingdom
    "co.uk", "org.uk", "gov.uk", "ac.uk", "me.uk", "net.uk", "ltd.uk", "plc.uk", "sch.uk", "nhs.uk", "police.uk",
    // Brazil
    "com.br", "org.br", "gov.br", "net.br", "edu.br", "mil.br", "ind.br", "inf.br", "art.br", "blog.br", "dev.br", "app.br", "tec.br",
    // Australia
    "com.au", "net.au", "org.au", "edu.au", "gov.au", "asn.au", "id.au", "oz.au",
    // New Zealand
    "co.nz", "org.nz", "net.nz", "govt.nz", "ac.nz", "school.nz", "gen.nz", "geek.nz", "maori.nz", "iwi.nz", "kiwi.nz",
    // Canada (federal + provincial/territorial)
    "gc.ca", "ab.ca", "bc.ca", "mb.ca", "nb.ca", "nf.ca", "nl.ca", "ns.ca", "nt.ca", "nu.ca", "on.ca", "pe.ca", "qc.ca", "sk.ca", "yk.ca",
    // South Africa
    "co.za", "org.za", "net.za", "gov.za", "ac.za", "edu.za", "mil.za", "web.za", "nom.za", "law.za", "ngo.za",
    // Singapore, Hong Kong, Taiwan
    "com.sg", "org.sg", "net.sg", "gov.sg", "edu.sg", "per.sg",
    "com.hk", "org.hk", "net.hk", "gov.hk", "edu.hk", "idv.hk",
    "com.tw", "org.tw", "net.tw", "gov.tw", "edu.tw", "idv.tw", "club.tw", "ebiz.tw", "game.tw",
    // Israel, Turkey, Argentina, Mexico, Colombia, Peru, Chile, Venezuela, Uruguay, Ecuador
    "co.il", "org.il", "net.il", "gov.il", "ac.il", "muni.il", "idf.il",
    "com.tr", "org.tr", "net.tr", "gov.tr", "edu.tr", "gen.tr", "biz.tr", "info.tr", "web.tr", "av.tr", "dr.tr", "bel.tr", "pol.tr", "tsk.tr", "k12.tr",
    "com.ar", "org.ar", "net.ar", "gov.ar", "gob.ar", "edu.ar", "mil.ar", "int.ar", "tur.ar",
    "com.mx", "org.mx", "net.mx", "gob.mx", "edu.mx",
    "com.co", "org.co", "net.co", "gov.co", "edu.co", "mil.co", "nom.co",
    "com.pe", "org.pe", "net.pe", "gob.pe", "edu.pe", "mil.pe", "nom.pe",
    "com.ve", "org.ve", "net.ve", "gob.ve", "edu.ve", "web.ve", "co.ve",
    "com.uy", "org.uy", "net.uy", "gub.uy", "edu.uy", "mil.uy",
    "com.ec", "org.ec", "net.ec", "gob.ec", "edu.ec", "fin.ec", "med.ec", "pro.ec",
    "com.py", "org.py", "net.py", "gov.py", "edu.py", "coop.py",
    "com.bo", "org.bo", "net.bo", "gob.bo", "edu.bo",
    "co.cr", "or.cr", "ac.cr", "go.cr", "ed.cr", "fi.cr", "sa.cr",
    "com.do", "org.do", "net.do", "gob.do", "gov.do", "edu.do", "web.do",
    "com.gt", "org.gt", "net.gt", "gob.gt", "edu.gt",
    "com.pa", "org.pa", "net.pa", "gob.pa", "edu.pa", "ac.pa",
    "com.sv", "org.sv", "gob.sv", "edu.sv",
    // Japan, South Korea, China, India
    "co.jp", "ne.jp", "or.jp", "go.jp", "ac.jp", "ed.jp", "gr.jp", "lg.jp", "ad.jp",
    "co.kr", "or.kr", "ne.kr", "go.kr", "re.kr", "pe.kr", "ac.kr", "hs.kr", "ms.kr", "es.kr", "sc.kr", "kg.kr", "mil.kr",
    "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn", "ac.cn", "mil.cn",
    "co.in", "net.in", "org.in", "gov.in", "ac.in", "edu.in", "res.in", "gen.in", "firm.in", "ind.in", "nic.in", "mil.in",
    // Southeast & South Asia
    "co.id", "or.id", "ac.id", "go.id", "web.id", "my.id", "biz.id", "sch.id", "mil.id", "net.id", "ponpes.id",
    "co.th", "or.th", "ac.th", "go.th", "in.th", "mi.th", "net.th",
    "com.my", "org.my", "net.my", "gov.my", "edu.my", "mil.my", "name.my",
    "com.ph", "org.ph", "net.ph", "gov.ph", "edu.ph", "mil.ph", "ngo.ph",
    "com.vn", "org.vn", "net.vn", "gov.vn", "edu.vn", "ac.vn", "biz.vn", "info.vn", "pro.vn", "health.vn", "name.vn",
    "com.pk", "org.pk", "net.pk", "gov.pk", "edu.pk", "web.pk", "biz.pk", "fam.pk",
    "com.bd", "org.bd", "net.bd", "gov.bd", "edu.bd", "ac.bd",
    "com.lk", "org.lk", "net.lk", "gov.lk", "edu.lk", "ac.lk",
    "com.np", "org.np", "net.np", "gov.np", "edu.np",
    // Middle East & Africa
    "com.sa", "org.sa", "net.sa", "gov.sa", "edu.sa", "med.sa", "pub.sa", "sch.sa",
    "co.ae", "org.ae", "net.ae", "gov.ae", "ac.ae", "sch.ae", "mil.ae",
    "com.eg", "org.eg", "net.eg", "gov.eg", "edu.eg", "eun.eg", "sci.eg",
    "com.ng", "org.ng", "net.ng", "gov.ng", "edu.ng", "sch.ng", "name.ng", "mobi.ng",
    "co.ke", "or.ke", "ne.ke", "go.ke", "ac.ke", "sc.ke", "me.ke", "mobi.ke", "info.ke",
    "com.gh", "org.gh", "gov.gh", "edu.gh", "mil.gh",
    "co.tz", "or.tz", "go.tz", "ac.tz", "ne.tz", "sc.tz",
    "co.ug", "or.ug", "go.ug", "ac.ug", "ne.ug", "sc.ug",
    "co.zw", "org.zw", "gov.zw", "ac.zw",
    "co.bw", "org.bw", "gov.bw", "ac.bw",
    "co.zm", "org.zm", "gov.zm", "ac.zm", "edu.zm",
    "co.ma", "org.ma", "net.ma", "gov.ma", "ac.ma", "press.ma",
    "com.tn", "org.tn", "net.tn", "gov.tn", "ens.tn", "nat.tn", "ind.tn", "info.tn", "fin.tn",
    "com.jo", "org.jo", "net.jo", "gov.jo", "edu.jo", "mil.jo",
    "com.lb", "org.lb", "net.lb", "gov.lb", "edu.lb",
    "com.kw", "org.kw", "net.kw", "gov.kw", "edu.kw",
    "com.qa", "org.qa", "net.qa", "gov.qa", "edu.qa",
    "com.om", "org.om", "net.om", "gov.om", "edu.om", "co.om",
    "com.bh", "org.bh", "net.bh", "gov.bh", "edu.bh",
    // Europe
    "com.es", "org.es", "nom.es", "gob.es", "edu.es",
    "com.pt", "org.pt", "edu.pt", "gov.pt", "int.pt", "nome.pt", "publ.pt",
    "gouv.fr", "asso.fr", "nom.fr", "prd.fr", "tm.fr", "aeroport.fr", "avocat.fr", "medecin.fr",
    "com.pl", "org.pl", "net.pl", "gov.pl", "edu.pl", "info.pl", "biz.pl", "waw.pl", "krakow.pl",
    "com.ua", "org.ua", "net.ua", "gov.ua", "edu.ua", "in.ua", "kiev.ua", "kyiv.ua",
    "com.gr", "org.gr", "net.gr", "gov.gr", "edu.gr",
    "com.ro", "org.ro", "tm.ro", "nt.ro", "nom.ro", "info.ro", "rec.ro", "arts.ro", "firm.ro", "store.ro", "www.ro",
    "co.hu", "org.hu", "gov.hu", "edu.hu", "info.hu", "priv.hu",
    "co.rs", "org.rs", "edu.rs", "gov.rs", "ac.rs", "in.rs",
    "com.hr", "from.hr", "iz.hr", "name.hr",
    "com.cy", "org.cy", "net.cy", "gov.cy", "ac.cy", "edu.cy", "biz.cy", "ekloges.cy", "ltd.cy", "name.cy", "parliament.cy", "press.cy", "pro.cy", "tm.cy",
    "com.mt", "org.mt", "net.mt", "gov.mt", "edu.mt",
    "com.ru", "org.ru", "net.ru", "pp.ru", "spb.ru", "msk.ru", "gov.ru",
    "co.at", "or.at", "gv.at", "ac.at",
    "co.nl", "co.de", "com.de", "com.se", "eu.org", "us.org",
    "uk.com", "us.com", "de.com", "eu.com", "cn.com", "br.com", "jpn.com", "ru.com", "za.com", "co.com",
    "uk.net", "gb.net", "se.net", "in.net", "jp.net",
    // Multi-tenant SaaS, developer platforms, static/cloud hosting & tunnels
    "github.io", "gitlab.io", "bitbucket.io", "sourceforge.io",
    "vercel.app", "vercel.sh", "now.sh", "netlify.app", "netlify.com",
    "pages.dev", "workers.dev", "r2.dev", "trycloudflare.com",
    "web.app", "firebaseapp.com", "appspot.com", "run.app", "cloudfunctions.net",
    "herokuapp.com", "herokudns.com", "herokuapp.io",
    "amazonaws.com", "cloudfront.net", "amplifyapp.com", "elasticbeanstalk.com",
    "azurewebsites.net", "azurestaticapps.net", "azurecontainer.io", "azureedge.net", "cloudapp.net",
    "fly.dev", "railway.app", "onrender.com", "ondigitalocean.app", "digitaloceanspaces.com",
    "ngrok.io", "ngrok-free.app", "ngrok-free.dev", "ngrok.app", "loca.lt", "serveo.net",
    "myshopify.com", "mybigcommerce.com", "slack.com", "atlassian.net", "zendesk.com",
    "supabase.co", "notion.site", "blogspot.com", "wordpress.com", "tumblr.com",
    "substack.com", "ghost.io", "squarespace.com", "wixsite.com", "webflow.io", "framer.website", "carrd.co",
    "gitbook.io", "readthedocs.io", "readthedocs.org", "statuspage.io", "intercom.help",
    "okta.com", "oktapreview.com", "auth0.com", "onelogin.com",
    "force.com", "salesforce.com", "sharepoint.com", "service-now.com", "freshdesk.com", "freshworks.com",
    "replit.dev", "repl.co", "glitch.me", "surge.sh", "deno.dev", "pythonanywhere.com", "pantheonsite.io",
    "b-cdn.net", "fastly.net", "akamaized.net",
    "tailscale.net", "ts.net", "duckdns.org", "ddns.net", "no-ip.org", "hopto.org", "zapto.org",
];

/// Three-label public / multi-tenant cloud & regional registry suffixes.
const THREE_LABEL_SUFFIXES: &[&str] = &[
    "s3.amazonaws.com",
    "s3-website.amazonaws.com",
    "storage.googleapis.com",
    "commondatastorage.googleapis.com",
    "a.run.app",
    "my.salesforce.com",
    "lightning.force.com",
    "cloudapp.azure.com",
    "nsw.gov.au", "vic.gov.au", "qld.gov.au", "wa.gov.au", "sa.gov.au", "tas.gov.au", "act.gov.au", "nt.gov.au",
    "nsw.edu.au", "vic.edu.au", "qld.edu.au", "wa.edu.au", "sa.edu.au", "tas.edu.au", "act.edu.au", "nt.edu.au",
    "blogspot.co.uk", "blogspot.com.au", "blogspot.com.br", "blogspot.ca", "blogspot.de", "blogspot.fr", "blogspot.jp", "blogspot.in",
];

/// Four-label multi-tenant cloud suffixes (e.g., `<account>.blob.core.windows.net`).
const FOUR_LABEL_SUFFIXES: &[&str] = &[
    "blob.core.windows.net",
    "web.core.windows.net",
    "file.core.windows.net",
    "queue.core.windows.net",
    "table.core.windows.net",
    "dfs.core.windows.net",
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

pub(crate) fn zeroize_string(secret: &mut String) {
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

/// Owned string wrapper that volatile-zeroes its backing buffer on drop.
pub(crate) struct ZeroizingString(String);

impl ZeroizingString {
    pub(crate) fn new(secret: String) -> Self {
        Self(secret)
    }
}

impl AsRef<str> for ZeroizingString {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

impl Drop for ZeroizingString {
    fn drop(&mut self) {
        zeroize_string(&mut self.0);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum MatchRank {
    Exact = 0,
    Site = 1,
}

fn is_loopback_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    lower == "localhost"
        || lower.ends_with(".localhost")
        || lower == "[::1]"
        || lower
            .parse::<std::net::Ipv4Addr>()
            .is_ok_and(|ip| ip.is_loopback())
}

fn is_hobkin_canvas_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower == "/canvas-page"
        || lower.starts_with("/canvas-page/")
        || lower == "/canvas-file"
        || lower.starts_with("/canvas-file/")
}

/// Checks whether a page URL is safe for 1Password autofill (HTTPS, or loopback HTTP for local development).
/// Refuses Hobkin's own `/canvas-page/` and `/canvas-file/` loopback paths and includes `:port` for
/// loopback origins so distinct local services never cross-match.
pub fn eligible_url(url: &Url) -> Result<String, String> {
    let host = url
        .host_str()
        .map(str::to_ascii_lowercase)
        .filter(|h| !h.is_empty())
        .ok_or_else(|| "This page has no web host for 1Password sign-in.".to_string())?;
    if is_loopback_host(&host) {
        if !matches!(url.scheme(), "http" | "https") {
            return Err("1Password auto sign-in only runs on HTTPS pages (or localhost).".into());
        }
        if is_hobkin_canvas_path(url.path()) || matches!(url.port(), Some(5187 | 4848)) {
            return Err("1Password auto sign-in is disabled on Hobkin internal canvas pages.".into());
        }
        let port = url
            .port_or_known_default()
            .unwrap_or(if url.scheme() == "https" { 443 } else { 80 });
        return Ok(format!("{host}:{port}"));
    }
    match url.scheme() {
        "https" => Ok(host),
        _ => Err("1Password auto sign-in only runs on HTTPS pages (or localhost).".into()),
    }
}

fn is_ip_host(host: &str) -> bool {
    host.starts_with('[') || host.chars().all(|c| c.is_ascii_digit() || c == '.')
}

/// Determines how many trailing DNS labels form the public or multi-tenant suffix for `labels`.
fn suffix_label_count(labels: &[&str]) -> usize {
    let n = labels.len();
    if n < 2 {
        return n;
    }
    let tail2 = format!("{}.{}", labels[n - 2], labels[n - 1]);

    // 5-label AWS dualstack S3 suffix: `s3.dualstack.<region>.amazonaws.com`.
    if n >= 5 && tail2 == "amazonaws.com" && labels[n - 5] == "s3" && labels[n - 4] == "dualstack" {
        return 5;
    }

    if n >= 4 {
        let tail4 = format!("{}.{}.{}.{}", labels[n - 4], labels[n - 3], labels[n - 2], labels[n - 1]);
        if FOUR_LABEL_SUFFIXES.contains(&tail4.as_str()) {
            return 4;
        }
        // Regional AWS 4-label service suffixes: `s3.<region>.amazonaws.com`,
        // `s3-website.<region>.amazonaws.com`, `execute-api.<region>.amazonaws.com`,
        // `<region>.elb.amazonaws.com`, `<region>.compute.amazonaws.com`, `<region>.rds.amazonaws.com`.
        if tail2 == "amazonaws.com"
            && (matches!(
                labels[n - 4],
                "s3" | "s3-website" | "s3-control" | "s3-accesspoint" | "execute-api" | "vpce" | "es" | "aoss" | "rds"
            ) || matches!(labels[n - 3], "elb" | "compute" | "rds"))
        {
            return 4;
        }
        let tail3 = format!("{}.{}.{}", labels[n - 3], labels[n - 2], labels[n - 1]);
        // Regional App Engine `<region>.r.appspot.com` and Azure `<svc>.core.windows.net`.
        if tail3 == "r.appspot.com" || tail3 == "core.windows.net" {
            return 4;
        }
    }

    if n >= 3 {
        let tail3 = format!("{}.{}.{}", labels[n - 3], labels[n - 2], labels[n - 1]);
        if THREE_LABEL_SUFFIXES.contains(&tail3.as_str()) {
            return 3;
        }
        // Regional 3-label cloud endpoints: `<service-or-region>.amazonaws.com` (e.g. `s3-us-west-2.amazonaws.com`,
        // `compute-1.amazonaws.com`), `<region>.elasticbeanstalk.com`, `<region>.digitaloceanspaces.com`,
        // `<region>.cloudfunctions.net`, `<region>.auth0.com`, `<shard>.azurestaticapps.net`.
        if matches!(
            tail2.as_str(),
            "amazonaws.com" | "elasticbeanstalk.com" | "digitaloceanspaces.com" | "cloudfunctions.net"
        ) {
            return 3;
        }
        if tail2 == "auth0.com"
            && matches!(labels[n - 3], "us" | "eu" | "au" | "jp" | "uk" | "ca")
        {
            return 3;
        }
        if tail2 == "azurestaticapps.net"
            && labels[n - 3].bytes().all(|b| b.is_ascii_digit())
            && !labels[n - 3].is_empty()
        {
            return 3;
        }
    }

    if MULTI_LABEL_SUFFIXES.contains(&tail2.as_str()) {
        return 2;
    }

    // Generic defense-in-depth for 2-letter ccTLDs with standard organizational second-level registries
    // (prevents collapsing `bank.co.<cc>` or `agency.gov.<cc>` into `co.<cc>` for any unlisted ccTLD).
    if labels[n - 1].len() == 2
        && labels[n - 1].bytes().all(|b| b.is_ascii_alphabetic())
        && matches!(
            labels[n - 2],
            "co" | "com" | "org" | "net" | "gov" | "edu" | "ac" | "mil" | "gob" | "gouv" | "sch"
        )
    {
        return 2;
    }

    1
}

fn site_domain_raw(host: &str) -> Option<String> {
    let trimmed = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if trimmed.is_empty() || is_ip_host(&trimmed) || is_loopback_host(&trimmed) {
        return None;
    }
    let labels: Vec<&str> = trimmed.split('.').collect();
    if labels.len() < 2 || labels.iter().any(|l| l.is_empty()) {
        return None;
    }
    let suffix_len = suffix_label_count(&labels);
    if labels.len() <= suffix_len {
        return None;
    }
    let start = labels.len() - (suffix_len + 1);
    Some(labels[start..].join("."))
}

fn strip_www(host: &str) -> &str {
    if let Some(rest) = host.strip_prefix("www.") {
        // Never strip `www.` if doing so collapses a tenant label onto a bare public/shared suffix
        // (e.g. `www.co.za` or `www.myshopify.com`).
        if site_domain_raw(rest).is_some() {
            return rest;
        }
    }
    host
}

/// Computes the registrable site domain for anti-phishing host matching.
pub fn site_domain(raw_host: &str) -> Option<String> {
    let lower = raw_host.trim().trim_end_matches('.').to_ascii_lowercase();
    let host = strip_www(&lower);
    site_domain_raw(host)
}

fn parse_target_host_port(raw: &str) -> (String, Option<u16>) {
    let trimmed = raw.trim().to_ascii_lowercase();
    if let Some(rest) = trimmed.strip_prefix('[') {
        if let Some((addr, after)) = rest.split_once(']') {
            let host = format!("[{addr}]");
            let port = after.strip_prefix(':').and_then(|p| p.parse::<u16>().ok());
            return (host, port);
        }
    }
    if let Some((host, port_str)) = trimmed.rsplit_once(':') {
        if !host.contains(':') {
            if let Ok(port) = port_str.parse::<u16>() {
                return (host.to_owned(), Some(port));
            }
        }
    }
    (trimmed, None)
}

fn match_host(page_target: &str, item_href: &str) -> Option<MatchRank> {
    let has_scheme = item_href.contains("://");
    let parsed = if has_scheme {
        Url::parse(item_href).ok()?
    } else {
        Url::parse(&format!("https://{item_href}")).ok()?
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let item_host = parsed.host_str()?.to_ascii_lowercase();
    let (page_host, page_port) = parse_target_host_port(page_target);

    if is_loopback_host(&page_host) || is_loopback_host(&item_host) {
        if page_host != item_host {
            return None;
        }
        let item_port = if has_scheme {
            parsed.port_or_known_default()
        } else {
            parsed.port()
        };
        return (page_port == item_port).then_some(MatchRank::Exact);
    }

    let p_norm = strip_www(&page_host);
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

fn run_command_with_timeout(program: &Path, args: &[&str], timeout: Duration) -> Result<(std::process::ExitStatus, Vec<u8>, Vec<u8>), String> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not start {}: {e}", program.display()))?;

    // Drain stdout and stderr concurrently so large outputs (>64 KiB OS pipe buffer) never deadlock `try_wait`.
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stdout_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stdout_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });
    let stderr_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_reader.join();
                    let _ = stderr_reader.join();
                    return Err("1Password timed out waiting for approval (Touch ID or unlock).".into());
                }
                std::thread::sleep(Duration::from_millis(30));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_reader.join();
                let _ = stderr_reader.join();
                return Err(format!("1Password CLI failed: {e}"));
            }
        }
    };

    let stdout = stdout_reader.join().unwrap_or_default();
    let stderr = stderr_reader.join().unwrap_or_default();
    Ok((status, stdout, stderr))
}

fn run_op(args: &[&str]) -> Result<String, String> {
    let op = find_op_binary()?;
    let (status, mut stdout, stderr) = run_command_with_timeout(&op, args, OP_TIMEOUT)?;
    if !status.success() {
        for byte in stdout.iter_mut() {
            // SAFETY: Volatile zeroing prevents partial secret output from lingering on error.
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
        std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
        let err_text = String::from_utf8_lossy(&stderr).trim().to_owned();
        if err_text.to_ascii_lowercase().contains("cancel")
            || err_text.to_ascii_lowercase().contains("biometric")
            || err_text.to_ascii_lowercase().contains("not signed in")
        {
            return Err(format!("1Password authorization was not completed: {err_text}"));
        }
        return Err(if err_text.is_empty() {
            format!("1Password CLI exited with status {status}.")
        } else {
            format!("1Password CLI error: {}", err_text.chars().take(300).collect::<String>())
        });
    }
    match String::from_utf8(stdout) {
        Ok(s) => Ok(s),
        Err(err) => {
            let mut bytes = err.into_bytes();
            let lossy = String::from_utf8_lossy(&bytes).into_owned();
            for byte in bytes.iter_mut() {
                unsafe { std::ptr::write_volatile(byte, 0) };
            }
            std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
            Ok(lossy)
        }
    }
}

/// Lists all 1Password Login items matching the given page URL (returns non-secret metadata only).
pub fn list_matching(url: &Url) -> Result<Vec<LoginCandidate>, String> {
    let host = eligible_url(url)?;
    // Reuse recent non-secret metadata list when warm; refresh immediately if cold or if nothing matched.
    let cached = {
        let guard = LIST_CACHE.lock().unwrap_or_else(PoisonError::into_inner);
        guard
            .as_ref()
            .filter(|(at, _)| at.elapsed() < LIST_CACHE_TTL)
            .map(|(_, json)| json.clone())
    };
    if let Some(json) = cached {
        let found = filter_matching_items(&json, &host)?;
        if !found.is_empty() {
            return Ok(found);
        }
    }
    let stdout = run_op(&["item", "list", "--categories", "Login", "--format", "json"])?;
    let found = filter_matching_items(&stdout, &host)?;
    *LIST_CACHE.lock().unwrap_or_else(PoisonError::into_inner) = Some((Instant::now(), stdout));
    Ok(found)
}

/// Fetches credentials for a single validated 1Password item ID.
pub fn fetch_credentials(item_id: &str) -> Result<Credentials, String> {
    if !valid_item_id(item_id) {
        return Err("Invalid 1Password item identifier.".into());
    }
    let mut stdout = run_op(&["item", "get", item_id, "--format", "json", "--reveal"])?;
    let parsed = parse_item_credentials(&stdout);
    zeroize_string(&mut stdout);
    let (mut creds, has_otp_field) = parsed?;
    if has_otp_field && creds.totp.is_empty() {
        if let Ok(mut code) = run_op(&["item", "get", item_id, "--otp"]) {
            let trimmed = code.trim();
            if !trimmed.is_empty() {
                creds.totp = trimmed.to_owned();
            }
            zeroize_string(&mut code);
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

        // Major 2-label ccTLD registries must never collapse onto their public suffix.
        for (a, b) in [
            ("attacker.co.za", "https://bank.co.za/login"),
            ("attacker.com.sg", "https://bank.com.sg/login"),
            ("attacker.com.hk", "https://bank.com.hk/login"),
            ("attacker.co.il", "https://bank.co.il/login"),
            ("attacker.com.tr", "https://bank.com.tr/login"),
            ("attacker.com.ar", "https://bank.com.ar/login"),
            ("attacker.com.tw", "https://bank.com.tw/login"),
            ("attacker.co.id", "https://bank.co.id/login"),
            ("attacker.co.th", "https://bank.co.th/login"),
            ("attacker.org.nz", "https://charity.org.nz/login"),
            ("attacker.edu.au", "https://uni.edu.au/login"),
            ("attacker.qc.ca", "https://service.qc.ca/login"),
            ("attacker.co.zz", "https://bank.co.zz/login"),
        ] {
            assert_eq!(match_host(a, b), None, "{a} must not match {b}");
        }
        assert_eq!(
            match_host("login.bank.co.za", "https://bank.co.za/"),
            Some(MatchRank::Site)
        );
        assert_eq!(site_domain("bank.co.za"), Some("bank.co.za".into()));
        assert_eq!(site_domain("co.za"), None);

        // Multi-tenant SaaS and 3-/4-label cloud hosting domains must isolate sibling tenants.
        for (a, b) in [
            ("attacker.s3.amazonaws.com", "https://victim.s3.amazonaws.com/app"),
            ("attacker.s3.us-east-1.amazonaws.com", "https://victim.s3.us-east-1.amazonaws.com/app"),
            ("attacker.s3-us-west-2.amazonaws.com", "https://victim.s3-us-west-2.amazonaws.com/app"),
            ("attacker.storage.googleapis.com", "https://victim.storage.googleapis.com/app"),
            ("attacker.blob.core.windows.net", "https://victim.blob.core.windows.net/app"),
            ("evil-shop.myshopify.com", "https://victim-shop.myshopify.com/admin"),
            ("evil.slack.com", "https://victim.slack.com"),
            ("evil.atlassian.net", "https://victim.atlassian.net"),
            ("evil.zendesk.com", "https://victim.zendesk.com"),
            ("evil.supabase.co", "https://victim.supabase.co"),
            ("evil.notion.site", "https://victim.notion.site"),
            ("evil.trycloudflare.com", "https://victim.trycloudflare.com"),
            ("evil.blogspot.com", "https://victim.blogspot.com"),
            ("evil.wordpress.com", "https://victim.wordpress.com"),
            ("evil.cloudfront.net", "https://victim.cloudfront.net"),
            ("evil.azurewebsites.net", "https://victim.azurewebsites.net"),
            ("evil.herokuapp.com", "https://victim.herokuapp.com"),
            ("evil.firebaseapp.com", "https://victim.firebaseapp.com"),
            ("evil.web.app", "https://victim.web.app"),
            ("evil.workers.dev", "https://victim.workers.dev"),
            ("evil.pages.dev", "https://victim.pages.dev"),
            ("evil.netlify.app", "https://victim.netlify.app"),
            ("evil.gitlab.io", "https://victim.gitlab.io"),
            ("evil.onrender.com", "https://victim.onrender.com"),
            ("evil.fly.dev", "https://victim.fly.dev"),
            ("evil.railway.app", "https://victim.railway.app"),
        ] {
            assert_eq!(match_host(a, b), None, "{a} must not match {b}");
        }
        assert_eq!(
            site_domain("victim.s3.amazonaws.com"),
            Some("victim.s3.amazonaws.com".into())
        );
        assert_eq!(site_domain("s3.amazonaws.com"), None);
        assert_eq!(
            site_domain("victim.myshopify.com"),
            Some("victim.myshopify.com".into())
        );
        assert_eq!(site_domain("myshopify.com"), None);
        assert_eq!(
            match_host("checkout.victim.myshopify.com", "https://victim.myshopify.com/admin"),
            Some(MatchRank::Site)
        );
    }

    #[test]
    fn eligible_url_requires_https_except_loopback_and_blocks_canvas_paths() {
        assert_eq!(
            eligible_url(&Url::parse("https://github.com/login").unwrap()).unwrap(),
            "github.com"
        );
        assert_eq!(
            eligible_url(&Url::parse("http://localhost:3000/login").unwrap()).unwrap(),
            "localhost:3000"
        );
        assert_eq!(
            eligible_url(&Url::parse("http://127.0.0.1:8080/login").unwrap()).unwrap(),
            "127.0.0.1:8080"
        );
        assert_eq!(
            eligible_url(&Url::parse("http://[::1]:3000/login").unwrap()).unwrap(),
            "[::1]:3000"
        );
        assert!(eligible_url(&Url::parse("http://github.com/login").unwrap()).is_err());
        assert!(eligible_url(&Url::parse("file:///etc/passwd").unwrap()).is_err());

        // Hobkin internal canvas preview paths and app ports must be refused.
        for refused in [
            "http://127.0.0.1:12345/canvas-page/preview.html",
            "http://127.0.0.1:12345/canvas-file/doc.html",
            "http://localhost:3000/canvas-page/a",
            "http://[::1]:9000/canvas-file/b",
            "http://127.0.0.1:5187/login",
            "http://localhost:4848/login",
        ] {
            assert!(
                eligible_url(&Url::parse(refused).unwrap()).is_err(),
                "expected refusal for {refused}"
            );
        }
    }

    #[test]
    fn loopback_matching_requires_exact_host_and_port() {
        let target = eligible_url(&Url::parse("http://127.0.0.1:3000/login").unwrap()).unwrap();
        assert_eq!(
            match_host(&target, "http://127.0.0.1:3000/signin"),
            Some(MatchRank::Exact)
        );
        assert_eq!(match_host(&target, "http://127.0.0.1:8080/signin"), None);
        assert_eq!(match_host(&target, "http://127.0.0.1/signin"), None);
        assert_eq!(match_host(&target, "http://localhost:3000/signin"), None);
        assert_eq!(match_host(&target, "http://[::1]:3000/signin"), None);

        let v6_target = eligible_url(&Url::parse("http://[::1]:4000/login").unwrap()).unwrap();
        assert_eq!(
            match_host(&v6_target, "http://[::1]:4000/login"),
            Some(MatchRank::Exact)
        );
        assert_eq!(match_host(&v6_target, "http://[::1]:4001/login"), None);
    }

    #[test]
    fn zeroizing_string_wipes_buffer_on_drop() {
        let mut s = String::from("super-secret-password-123");
        let len = s.len();
        zeroize_string(&mut s);
        assert!(s.is_empty());
        assert_eq!(s.len(), 0);
        // Verify wrapper compiles and drops cleanly.
        let wrapped = ZeroizingString::new("a".repeat(len));
        assert_eq!(wrapped.as_ref().len(), len);
        drop(wrapped);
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

    #[test]
    fn large_stdout_past_os_pipe_buffer_drains_without_deadlocking() {
        // Produce ~256 KiB (> 64 KiB macOS pipe buffer) and verify completion well under timeout.
        let (status, stdout, _) = run_command_with_timeout(
            Path::new("/bin/sh"),
            &["-c", "head -c 262144 /dev/zero | tr '\\0' 'x'"],
            Duration::from_secs(5),
        )
        .expect("large stdout should drain cleanly without deadlocking");
        assert!(status.success());
        assert_eq!(stdout.len(), 262_144);
    }
}
