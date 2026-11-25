//! Native HTTP for extensions (`api.network.request()` in the SDK).
//!
//! Requests leave from Rust rather than from the WebView, so they are not
//! subject to CORS or to Android's cleartext-traffic policy. In exchange they
//! are restricted to the machine itself, the private LAN and the hostnames an
//! extension declared in its manifest and the user approved:
//!
//! - `localhost`, `127.0.0.0/8`, `::1`
//! - `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` (also as IPv4-mapped IPv6)
//! - `*.local` (mDNS)
//! - approved patterns: `api.example.com` exactly, `*.example.com` for any subdomain
//!
//! Redirects are never followed (a LAN device could otherwise bounce a request
//! anywhere), no proxy is used, and request and response sizes are capped.

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use std::{
    net::{IpAddr, Ipv4Addr},
    time::Duration,
};
use url::{Host, Url};

const MAX_REQUEST_BYTES: usize = 1024 * 1024;
const MAX_RESPONSE_BYTES: u64 = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS: u64 = 10_000;
const MIN_TIMEOUT_MS: u64 = 100;
const MAX_TIMEOUT_MS: u64 = 30_000;
const MAX_HEADERS: usize = 64;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionHttpRequest {
    url: String,
    method: String,
    #[serde(default)]
    headers: Vec<(String, String)>,
    #[serde(default)]
    body_base64: Option<String>,
    #[serde(default)]
    timeout_ms: Option<u64>,
    /// Manifest `network` patterns the user approved for the calling extension.
    #[serde(default)]
    allowed_hosts: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionHttpResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body_base64: String,
}

/// Errors are `"<code>: <message>"`; the SDK turns the code into `NetworkError.code`.
fn fail(code: &str, message: impl std::fmt::Display) -> String {
    format!("{code}: {message}")
}

#[tauri::command]
pub async fn extension_http_request(request: ExtensionHttpRequest) -> Result<ExtensionHttpResponse, String> {
    tauri::async_runtime::spawn_blocking(move || perform(request))
        .await
        .map_err(|error| fail("unreachable", error))?
}

fn perform(request: ExtensionHttpRequest) -> Result<ExtensionHttpResponse, String> {
    let url = Url::parse(&request.url).map_err(|error| fail("invalid", format!("Invalid URL: {error}")))?;
    if !url_allowed(&url, &request.allowed_hosts) {
        return Err(fail("blocked", format!("{} is not on the local network or an approved host.", url.host_str().unwrap_or(""))));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(fail("invalid", "Credentials in the URL are not allowed; use a header."));
    }
    let method = request.method.to_ascii_uppercase();
    if !matches!(method.as_str(), "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS") {
        return Err(fail("invalid", format!("Unsupported method {method}.")));
    }
    if request.headers.len() > MAX_HEADERS {
        return Err(fail("invalid", "Too many headers."));
    }
    let body = match request.body_base64.as_deref() {
        Some(encoded) => {
            if encoded.len() > MAX_REQUEST_BYTES * 4 / 3 + 4 {
                return Err(fail("too-large", "The request body exceeds 1 MiB."));
            }
            STANDARD.decode(encoded).map_err(|error| fail("invalid", error))?
        }
        None => Vec::new(),
    };
    if body.len() > MAX_REQUEST_BYTES {
        return Err(fail("too-large", "The request body exceeds 1 MiB."));
    }
    if !body.is_empty() && matches!(method.as_str(), "GET" | "HEAD") {
        return Err(fail("invalid", "GET and HEAD requests cannot carry a body."));
    }

    let timeout = request.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS).clamp(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_millis(timeout)))
        .http_status_as_error(false)
        .max_redirects(0)
        .max_redirects_will_error(false)
        .proxy(None)
        .user_agent(concat!("Vtuber-Lithing/", env!("CARGO_PKG_VERSION")))
        .build()
        .into();

    let mut builder = ureq::http::Request::builder().method(method.as_str()).uri(url.as_str());
    for (name, value) in &request.headers {
        let lower = name.trim().to_ascii_lowercase();
        if forbidden_header(&lower) {
            return Err(fail("invalid", format!("The {lower} header is set by the host.")));
        }
        builder = builder.header(name.trim(), value);
    }
    let http_request = builder.body(body).map_err(|error| fail("invalid", error))?;
    let mut response = agent.run(http_request).map_err(map_error)?;

    let status = response.status().as_u16();
    let mut headers: Vec<(String, String)> = Vec::new();
    for (name, value) in response.headers() {
        let value = String::from_utf8_lossy(value.as_bytes()).into_owned();
        match headers.iter_mut().find(|(existing, _)| existing == name.as_str()) {
            Some((_, joined)) => {
                joined.push_str(", ");
                joined.push_str(&value);
            }
            None => headers.push((name.as_str().to_owned(), value)),
        }
    }
    let bytes = if method == "HEAD" {
        Vec::new()
    } else {
        response
            .body_mut()
            .with_config()
            .limit(MAX_RESPONSE_BYTES)
            .read_to_vec()
            .map_err(map_error)?
    };
    Ok(ExtensionHttpResponse {
        status,
        headers,
        body_base64: STANDARD.encode(bytes),
    })
}

fn map_error(error: ureq::Error) -> String {
    match error {
        ureq::Error::Timeout(_) => fail("timeout", "The request timed out."),
        ureq::Error::BodyExceedsLimit(_) => fail("too-large", "The response exceeds 8 MiB."),
        ureq::Error::BadUri(message) => fail("invalid", message),
        ureq::Error::Http(error) => fail("invalid", error),
        other => fail("unreachable", other),
    }
}

fn forbidden_header(name: &str) -> bool {
    matches!(
        name,
        "host" | "content-length" | "connection" | "transfer-encoding" | "upgrade" | "te" | "trailer" | "keep-alive" | "expect"
    ) || name.starts_with("proxy-")
        || name.is_empty()
}

/// The single source of truth for what extensions may reach. Mirrored for
/// `api.network.isAllowed()` in `src/app/extension-network.ts`.
pub fn url_allowed(url: &Url, approved: &[String]) -> bool {
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    match url.host() {
        Some(Host::Ipv4(address)) => private_ipv4(address),
        Some(Host::Ipv6(address)) => {
            address.is_loopback() || address.to_ipv4_mapped().is_some_and(private_ipv4)
        }
        Some(Host::Domain(domain)) => {
            let domain = domain.trim_end_matches('.').to_ascii_lowercase();
            if let Ok(address) = domain.parse::<IpAddr>() {
                return match address {
                    IpAddr::V4(address) => private_ipv4(address),
                    IpAddr::V6(address) => address.is_loopback(),
                };
            }
            domain == "localhost"
                || (domain.ends_with(".local") && domain.len() > ".local".len())
                || approved.iter().any(|pattern| host_matches(&domain, pattern))
        }
        None => false,
    }
}

fn private_ipv4(address: Ipv4Addr) -> bool {
    address.is_loopback() || address.is_private()
}

/// `example.com` matches only itself; `*.example.com` matches any subdomain but not `example.com`.
fn host_matches(host: &str, pattern: &str) -> bool {
    let pattern = pattern.trim().to_ascii_lowercase();
    if !valid_host_pattern(&pattern) {
        return false;
    }
    match pattern.strip_prefix("*.") {
        Some(suffix) => host.len() > suffix.len() + 1 && host.ends_with(suffix) && host[..host.len() - suffix.len()].ends_with('.'),
        None => host == pattern,
    }
}

/// Manifest `network` entries: a hostname with at least two labels, optionally
/// prefixed with `*.`; a wildcard needs at least two labels after it.
pub fn valid_host_pattern(pattern: &str) -> bool {
    let host = pattern.strip_prefix("*.").unwrap_or(pattern);
    let labels: Vec<&str> = host.split('.').collect();
    host.len() <= 253
        && labels.len() >= 2
        && labels.iter().all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.chars().all(|character| character.is_ascii_lowercase() || character.is_ascii_digit() || character == '-')
        })
        && host.parse::<IpAddr>().is_err()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn allowed(url: &str, approved: &[&str]) -> bool {
        let approved: Vec<String> = approved.iter().map(|value| value.to_string()).collect();
        url_allowed(&Url::parse(url).unwrap(), &approved)
    }

    #[test]
    fn local_network_rules() {
        assert!(allowed("http://localhost:30010/command", &[]));
        assert!(allowed("http://127.0.0.1:20010/", &[]));
        assert!(allowed("http://127.8.9.1/", &[]));
        assert!(allowed("http://[::1]:8080/", &[]));
        assert!(allowed("http://10.1.2.3/", &[]));
        assert!(allowed("http://172.16.0.1/", &[]));
        assert!(allowed("http://172.31.255.255/", &[]));
        assert!(!allowed("http://172.32.0.1/", &[]));
        assert!(allowed("https://192.168.1.44:30010/command", &[]));
        assert!(allowed("http://[::ffff:192.168.1.2]/", &[]));
        assert!(allowed("http://printer.local/", &[]));
        assert!(!allowed("http://local/", &[]));
        assert!(!allowed("http://8.8.8.8/", &[]));
        assert!(!allowed("http://[2001:db8::1]/", &[]));
        assert!(!allowed("http://example.com/", &[]));
        assert!(!allowed("ftp://127.0.0.1/", &[]));
        assert!(!allowed("http://169.254.169.254/", &[]));
    }

    #[test]
    fn approved_patterns() {
        assert!(allowed("https://192-168-1-44.lovense.club:30010/command", &["*.lovense.club"]));
        assert!(!allowed("https://lovense.club/", &["*.lovense.club"]));
        assert!(!allowed("https://evil-lovense.club/", &["*.lovense.club"]));
        assert!(allowed("https://api.example.com/v1", &["api.example.com"]));
        assert!(!allowed("https://www.api.example.com/v1", &["api.example.com"]));
        assert!(!allowed("https://example.com/", &["*"]));
        assert!(!allowed("https://example.com/", &["*.com"]));
    }

    #[test]
    fn pattern_validation() {
        assert!(valid_host_pattern("*.lovense.club"));
        assert!(valid_host_pattern("api.example.com"));
        assert!(!valid_host_pattern("*"));
        assert!(!valid_host_pattern("*.com"));
        assert!(!valid_host_pattern("localhost"));
        assert!(!valid_host_pattern("10.0.0.1"));
        assert!(!valid_host_pattern("Api.Example.com"));
        assert!(!valid_host_pattern("*.*.example.com"));
    }
}

/// The website's list of showcased extensions and their latest versions. The
/// update check reads it to tell the user when an installed extension has a
/// newer version; it is the only URL this command can fetch.
const EXTENSION_CATALOG_URL: &str = "https://vtuber-lithing.happyuky7.com/extensions.json";
const MAX_CATALOG_BYTES: u64 = 512 * 1024;

#[tauri::command]
pub async fn extension_catalog() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_millis(DEFAULT_TIMEOUT_MS)))
            .proxy(None)
            .user_agent(concat!("Vtuber-Lithing/", env!("CARGO_PKG_VERSION")))
            .build()
            .into();
        let mut response = agent.get(EXTENSION_CATALOG_URL).call().map_err(map_error)?;
        response
            .body_mut()
            .with_config()
            .limit(MAX_CATALOG_BYTES)
            .read_to_string()
            .map_err(map_error)
    })
    .await
    .map_err(|error| fail("unreachable", error))?
}
