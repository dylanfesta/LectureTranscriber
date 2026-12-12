//! HTTP client builder supporting system CA bundles, custom CA env vars, and loopback bypass.

use std::path::{Path, PathBuf};
use std::time::Duration;

const SYSTEM_CA_BUNDLE_PATHS: &[&str] = &[
    "/etc/ssl/certs/ca-certificates.crt",
    "/etc/pki/tls/certs/ca-bundle.crt",
    "/etc/ssl/ca-bundle.pem",
    "/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem",
    "/etc/ssl/cert.pem",
    "/etc/ssl/certs/ca-bundle.crt",
    "/usr/local/etc/openssl/cert.pem",
    "/opt/homebrew/etc/openssl@3/cert.pem",
];

const CA_ENV_VARS: &[&str] = &[
    "LECTURE_TRANSCRIBER_CA_BUNDLE",
    "SSL_CERT_FILE",
    "CURL_CA_BUNDLE",
    "REQUESTS_CA_BUNDLE",
    "HTTPS_CA_BUNDLE",
];

pub fn expand_tilde(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        if let Some(home) = dirs::home_dir() {
            return home;
        }
    } else if let Some(rest) = trimmed.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(trimmed)
}

pub fn build_api_http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs.max(30)))
        .connect_timeout(Duration::from_secs(20))
        .user_agent(format!(
            "LectureTranscriber/{}",
            env!("CARGO_PKG_VERSION")
        ));

    // Load custom/system PEM root certificates when present so corporate/academic proxies work cleanly
    let mut cert_files: Vec<PathBuf> = Vec::new();
    for &var in CA_ENV_VARS {
        if let Ok(val) = std::env::var(var) {
            let p = expand_tilde(&val);
            if p.is_file() {
                cert_files.push(p);
            }
        }
    }
    for &sys in SYSTEM_CA_BUNDLE_PATHS {
        let p = Path::new(sys);
        if p.is_file() {
            cert_files.push(p.to_path_buf());
            break;
        }
    }

    for cert_path in cert_files {
        if let Ok(bytes) = std::fs::read(&cert_path) {
            if let Ok(certs) = reqwest::Certificate::from_pem_bundle(&bytes) {
                for c in certs {
                    builder = builder.add_root_certificate(c);
                }
            }
        }
    }

    // Ensure loopback calls never go through HTTP_PROXY
    builder = builder.no_proxy();
    if let Ok(proxy_url) = std::env::var("HTTPS_PROXY").or_else(|_| std::env::var("https_proxy")) {
        let trimmed = proxy_url.trim();
        if !trimmed.is_empty() {
            if let Ok(mut p) = reqwest::Proxy::https(trimmed) {
                p = p.no_proxy(reqwest::NoProxy::from_string(
                    "127.0.0.1,localhost,::1,[::1]",
                ));
                builder = builder.proxy(p);
            }
        }
    }
    if let Ok(proxy_url) = std::env::var("HTTP_PROXY").or_else(|_| std::env::var("http_proxy")) {
        let trimmed = proxy_url.trim();
        if !trimmed.is_empty() {
            if let Ok(mut p) = reqwest::Proxy::http(trimmed) {
                p = p.no_proxy(reqwest::NoProxy::from_string(
                    "127.0.0.1,localhost,::1,[::1]",
                ));
                builder = builder.proxy(p);
            }
        }
    }

    builder
        .build()
        .map_err(|e| format!("Failed to construct HTTP client: {e}"))
}
