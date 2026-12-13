//! Password-based AES-256-GCM encryption store (`secrets.enc`) + session-only API key support.
//! Compatible with RSS-DecisionRanking4Science's PBKDF2-HMAC-SHA256 (600,000 iterations) format.

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use pbkdf2::pbkdf2_hmac;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

#[derive(Debug, Clone)]
pub enum CryptoError {
    ValueError(String),
    NotFound(String),
    DecryptionError(String),
}

impl std::fmt::Display for CryptoError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CryptoError::ValueError(s) => write!(f, "{s}"),
            CryptoError::NotFound(s) => write!(f, "{s}"),
            CryptoError::DecryptionError(s) => write!(f, "{s}"),
        }
    }
}

#[derive(Serialize, Deserialize)]
struct EncryptedPayload {
    version: u32,
    kdf: String,
    iterations: u32,
    salt: String,
    nonce: String,
    ciphertext: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider_nonce: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider_ciphertext: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    stored_providers: Option<Vec<String>>,
}

#[derive(Clone)]
struct VaultKeyMaterial {
    derived_key: [u8; 32],
    salt: Vec<u8>,
    iterations: u32,
}

impl Drop for VaultKeyMaterial {
    fn drop(&mut self) {
        self.derived_key.fill(0);
    }
}

/// Strips harmless accidental wrappers (outer whitespace, matching quotes/backticks,
/// or a leading `Authorization:` / `Bearer ` prefix) and rejects prose, stray quotes,
/// internal whitespace, or non-ASCII/control characters that would break HTTP auth headers.
pub fn sanitize_and_validate_api_key(raw: &str) -> Result<String, CryptoError> {
    let mut s = raw.trim();
    if s.is_empty() {
        return Err(CryptoError::ValueError(
            "API key cannot be empty.".to_string(),
        ));
    }

    fn strip_matching_wrappers(mut v: &str) -> &str {
        loop {
            let trimmed = v.trim();
            let next = if let Some(inner) = trimmed.strip_prefix('"').and_then(|x| x.strip_suffix('"')) {
                inner
            } else if let Some(inner) = trimmed.strip_prefix('\'').and_then(|x| x.strip_suffix('\'')) {
                inner
            } else if let Some(inner) = trimmed.strip_prefix('`').and_then(|x| x.strip_suffix('`')) {
                inner
            } else if let Some(inner) = trimmed.strip_prefix('\u{201c}').and_then(|x| x.strip_suffix('\u{201d}')) {
                inner
            } else if let Some(inner) = trimmed.strip_prefix('\u{2018}').and_then(|x| x.strip_suffix('\u{2019}')) {
                inner
            } else {
                return trimmed;
            };
            if next.len() == trimmed.len() {
                return trimmed;
            }
            v = next;
        }
    }

    s = strip_matching_wrappers(s);

    // Strip optional `Authorization:` header name (byte-slice safe for any UTF-8 input)
    if s.as_bytes()
        .get(..14)
        .is_some_and(|b| b.eq_ignore_ascii_case(b"authorization:"))
    {
        s = s[14..].trim();
    }
    // Strip optional `Bearer ` prefix
    if s.as_bytes()
        .get(..6)
        .is_some_and(|b| b.eq_ignore_ascii_case(b"bearer"))
        && s.as_bytes().get(6).is_some_and(|b| b.is_ascii_whitespace())
    {
        s = s[6..].trim();
    }

    s = strip_matching_wrappers(s);

    if s.is_empty() {
        return Err(CryptoError::ValueError(
            "API key cannot be empty.".to_string(),
        ));
    }
    if s.chars().any(|c| c.is_whitespace()) {
        return Err(CryptoError::ValueError(
            "Invalid API key: contains spaces or extra text. Paste only the raw key (e.g. sk-or-v1-...) without surrounding words, quotes, or backticks.".to_string(),
        ));
    }
    if s.chars().any(|c| matches!(c, '"' | '\'' | '`' | '\u{201c}' | '\u{201d}' | '\u{2018}' | '\u{2019}')) {
        return Err(CryptoError::ValueError(
            "Invalid API key: contains stray quotes or backticks. Paste only the raw key (e.g. sk-or-v1-...).".to_string(),
        ));
    }
    if s.chars().any(|c| !c.is_ascii() || c.is_ascii_control()) {
        return Err(CryptoError::ValueError(
            "Invalid API key: contains unsupported or non-ASCII characters. Paste only the raw key.".to_string(),
        ));
    }

    Ok(s.to_string())
}

#[derive(Clone)]
pub struct CryptoStore {
    secret_path: Arc<RwLock<PathBuf>>,
    /// Decrypted provider keys persisted in `secrets.enc` on disk.
    unlocked_disk_keys: Arc<RwLock<HashMap<String, String>>>,
    /// Volatile session-only provider keys (from `session_only: true` or environment variables).
    /// Never written to `secrets.enc` unless the user explicitly promotes session keys via `change_password`.
    session_provider_keys: Arc<RwLock<HashMap<String, String>>>,
    /// Derived AES-256 key material held only while `secrets.enc` is unlocked in memory (zeroed on drop/lock).
    vault_key_material: Arc<RwLock<Option<VaultKeyMaterial>>>,
    /// Serializes disk read-modify-write / password-rotation / delete mutations.
    mutation_lock: Arc<Mutex<()>>,
}

impl CryptoStore {
    pub const KDF_ITERATIONS: u32 = 600_000;
    pub const SALT_BYTES: usize = 16;
    pub const NONCE_BYTES: usize = 12;

    pub fn new(secret_path: impl AsRef<Path>) -> Self {
        let store = Self {
            secret_path: Arc::new(RwLock::new(secret_path.as_ref().to_path_buf())),
            unlocked_disk_keys: Arc::new(RwLock::new(HashMap::new())),
            session_provider_keys: Arc::new(RwLock::new(HashMap::new())),
            vault_key_material: Arc::new(RwLock::new(None)),
            mutation_lock: Arc::new(Mutex::new(())),
        };
        store.preload_env_keys();
        store
    }

    pub fn preload_env_keys(&self) {
        let env_pairs = [
            ("openrouter", "OPENROUTER_API_KEY"),
            ("groq", "GROQ_API_KEY"),
            ("elevenlabs", "ELEVENLABS_API_KEY"),
            ("openai", "OPENAI_API_KEY"),
        ];
        for (provider, env_name) in env_pairs {
            if let Ok(val) = std::env::var(env_name) {
                let clean = val.trim();
                if !clean.is_empty() {
                    let _ = self.set_session_key_for_provider(Some(provider), clean);
                }
            }
        }
    }

    pub fn get_secret_path(&self) -> PathBuf {
        self.secret_path.read().unwrap().clone()
    }

    fn derive_key(password: &str, salt: &[u8], iterations: u32) -> [u8; 32] {
        let mut derived = [0u8; 32];
        pbkdf2_hmac::<Sha256>(password.as_bytes(), salt, iterations, &mut derived);
        derived
    }

    fn effective_unlocked_map(&self) -> HashMap<String, String> {
        let mut merged = self
            .unlocked_disk_keys
            .read()
            .map(|m| m.clone())
            .unwrap_or_default();
        if let Ok(smap) = self.session_provider_keys.read() {
            for (k, v) in smap.iter() {
                if !v.trim().is_empty() {
                    merged.insert(k.clone(), v.clone());
                }
            }
        }
        merged.retain(|k, v| !k.trim().is_empty() && !v.trim().is_empty());
        merged
    }

    fn select_primary_key(map: &HashMap<String, String>) -> Option<String> {
        if map.is_empty() {
            return None;
        }
        if let Some(k) = map.get("openrouter").filter(|s| !s.trim().is_empty()) {
            return Some(k.clone());
        }
        if let Some(k) = map.get("custom").filter(|s| !s.trim().is_empty()) {
            return Some(k.clone());
        }
        let mut keys: Vec<&String> = map.keys().collect();
        keys.sort();
        keys.first().and_then(|pid| map.get(*pid)).cloned()
    }

    pub fn has_saved_key(&self) -> bool {
        self.get_secret_path().is_file()
    }

    pub fn is_any_unlocked(&self) -> bool {
        !self.effective_unlocked_map().is_empty()
    }

    pub fn is_disk_unlocked(&self) -> bool {
        self.has_saved_key()
            && self
                .vault_key_material
                .read()
                .map(|g| g.is_some())
                .unwrap_or(false)
    }

    pub fn stored_providers_on_disk(&self) -> Vec<String> {
        let secret_path = self.get_secret_path();
        if !secret_path.is_file() {
            return Vec::new();
        }
        if let Ok(raw_text) = fs::read_to_string(&secret_path) {
            if let Ok(payload) = serde_json::from_str::<EncryptedPayload>(&raw_text) {
                if let Some(mut list) = payload.stored_providers {
                    list.retain(|s| !s.trim().is_empty());
                    list.sort();
                    list.dedup();
                    if !list.is_empty() {
                        return list;
                    }
                }
            }
        }
        if self.is_disk_unlocked() {
            if let Ok(dmap) = self.unlocked_disk_keys.read() {
                let mut list: Vec<String> = dmap.keys().cloned().collect();
                list.sort();
                return list;
            }
        }
        Vec::new()
    }

    pub fn is_unlocked_for_provider(&self, provider_id: &str) -> bool {
        self.get_api_key_for_provider(provider_id)
            .map(|k| !k.trim().is_empty())
            .unwrap_or(false)
    }

    pub fn get_api_key(&self) -> Option<String> {
        let map = self.effective_unlocked_map();
        Self::select_primary_key(&map)
    }

    pub fn get_api_key_for_provider(&self, provider_id: &str) -> Option<String> {
        let clean_id = provider_id.trim().to_lowercase();
        let map = self.effective_unlocked_map();
        if let Some(k) = map.get(&clean_id) {
            if !k.is_empty() {
                return Some(sanitize_and_validate_api_key(k).unwrap_or_else(|_| k.clone()));
            }
        }
        // Only fall back to the primary unlocked key for `custom` gateways
        if clean_id == "custom" {
            return Self::select_primary_key(&map)
                .map(|k| sanitize_and_validate_api_key(&k).unwrap_or(k));
        }
        None
    }

    pub fn mask_key_str(key: &str) -> Option<String> {
        if key.is_empty() {
            return None;
        }
        let chars: Vec<char> = key.chars().collect();
        if chars.len() <= 10 {
            return Some("***".to_string());
        }
        let prefix: String = chars[..7].iter().collect();
        let suffix: String = chars[chars.len() - 4..].iter().collect();
        Some(format!("{prefix}...{suffix}"))
    }

    pub fn get_masked_key_for_provider(&self, provider_id: &str) -> Option<String> {
        let key = self.get_api_key_for_provider(provider_id)?;
        Self::mask_key_str(&key)
    }

    pub fn list_unlocked_providers(&self) -> Vec<String> {
        let map = self.effective_unlocked_map();
        let mut keys: Vec<String> = map.keys().cloned().collect();
        keys.sort();
        keys
    }

    pub fn list_session_providers(&self) -> Vec<String> {
        let mut keys: Vec<String> = self
            .session_provider_keys
            .read()
            .map(|m| {
                m.iter()
                    .filter(|(_, v)| !v.trim().is_empty())
                    .map(|(k, _)| k.clone())
                    .collect()
            })
            .unwrap_or_default();
        keys.sort();
        keys
    }

    pub fn list_unlocked_masked_keys(&self) -> Vec<(String, String)> {
        self.list_unlocked_key_entries()
            .into_iter()
            .map(|(pid, mask, _)| (pid, mask))
            .collect()
    }

    /// Returns `(provider_id, masked_key, storage_kind)` where `storage_kind` is `"disk"` or `"session"`.
    pub fn list_unlocked_key_entries(&self) -> Vec<(String, String, &'static str)> {
        let disk_map = self
            .unlocked_disk_keys
            .read()
            .map(|m| m.clone())
            .unwrap_or_default();
        let session_map = self
            .session_provider_keys
            .read()
            .map(|m| m.clone())
            .unwrap_or_default();

        let mut combined: HashMap<String, (String, &'static str)> = HashMap::new();
        for (pid, key) in disk_map {
            if let Some(mask) = Self::mask_key_str(key.trim()) {
                combined.insert(pid, (mask, "disk"));
            }
        }
        for (pid, key) in session_map {
            if let Some(mask) = Self::mask_key_str(key.trim()) {
                combined.insert(pid, (mask, "session"));
            }
        }

        let mut entries: Vec<(String, String, &'static str)> = combined
            .into_iter()
            .map(|(pid, (mask, kind))| (pid, mask, kind))
            .collect();
        entries.sort_by(|a, b| a.0.cmp(&b.0));
        entries
    }

    /// Sets an API key in memory only for the current session (never written to `secrets.enc`).
    pub fn set_session_key_for_provider(
        &self,
        provider_id: Option<&str>,
        api_key: &str,
    ) -> Result<(), CryptoError> {
        let clean_key = sanitize_and_validate_api_key(api_key)?;
        let pid = provider_id
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "openrouter".to_string());

        if let Ok(mut sguard) = self.session_provider_keys.write() {
            sguard.insert(pid, clean_key);
        }
        Ok(())
    }

    /// Removes a single provider's API key:
    /// - Removes any volatile session-only key for `provider_id`.
    /// - If `secrets.enc` is unlocked on disk and contains `provider_id`, removes it and re-encrypts
    ///   `secrets.enc` (or deletes `secrets.enc` if it was the last stored provider key).
    /// - If `secrets.enc` is locked and `provider_id` is stored inside it, returns `DecryptionError`.
    pub fn remove_provider_key(&self, provider_id: &str) -> Result<(), CryptoError> {
        let _guard = self.mutation_lock.lock().unwrap();
        let clean_id = provider_id.trim().to_lowercase();
        if clean_id.is_empty() {
            return Err(CryptoError::ValueError(
                "Provider ID cannot be empty.".to_string(),
            ));
        }

        let was_in_session = self
            .session_provider_keys
            .write()
            .map(|mut m| m.remove(&clean_id).is_some())
            .unwrap_or(false);

        if !self.has_saved_key() {
            return Ok(());
        }

        let disk_unlocked = self.is_disk_unlocked();
        if disk_unlocked {
            let mut disk_map = self
                .unlocked_disk_keys
                .read()
                .map(|m| m.clone())
                .unwrap_or_default();
            if disk_map.remove(&clean_id).is_some() {
                if disk_map.is_empty() {
                    let secret_path = self.get_secret_path();
                    if secret_path.exists() {
                        let _ = fs::remove_file(&secret_path);
                    }
                    if let Ok(mut dguard) = self.unlocked_disk_keys.write() {
                        dguard.clear();
                    }
                    if let Ok(mut vguard) = self.vault_key_material.write() {
                        *vguard = None;
                    }
                } else {
                    let material = self
                        .vault_key_material
                        .read()
                        .ok()
                        .and_then(|g| g.clone())
                        .ok_or_else(|| {
                            CryptoError::DecryptionError(
                                "Saved keys are currently locked.".to_string(),
                            )
                        })?;
                    self.encrypt_and_write_map_with_material(disk_map, &material)?;
                }
            }
            return Ok(());
        }

        // Disk vault is currently locked: allow removing a pure session-only override,
        // otherwise require unlocking first (or deleting all stored keys).
        if was_in_session && !self.stored_providers_on_disk().contains(&clean_id) {
            return Ok(());
        }

        Err(CryptoError::DecryptionError(
            "Saved keys are currently locked. Unlock first to remove a single provider, or use Delete Stored Keys to delete all stored keys."
                .to_string(),
        ))
    }

    pub fn remove_session_key_for_provider(&self, provider_id: &str) -> Result<(), CryptoError> {
        self.remove_provider_key(provider_id)
    }

    fn decrypt_disk_payload(
        &self,
        password: &str,
    ) -> Result<(String, HashMap<String, String>, VaultKeyMaterial), CryptoError> {
        if !self.has_saved_key() {
            return Err(CryptoError::NotFound(
                "No encrypted API key file found.".to_string(),
            ));
        }
        if password.is_empty() {
            return Err(CryptoError::DecryptionError(
                "Password is required.".to_string(),
            ));
        }

        let secret_path = self.get_secret_path();
        let raw_text = fs::read_to_string(&secret_path).map_err(|_| {
            CryptoError::DecryptionError("Corrupted encrypted key file.".to_string())
        })?;
        let payload: EncryptedPayload = serde_json::from_str(&raw_text).map_err(|_| {
            CryptoError::DecryptionError("Corrupted encrypted key file.".to_string())
        })?;

        let salt = BASE64.decode(&payload.salt).map_err(|_| {
            CryptoError::DecryptionError("Corrupted encrypted key file.".to_string())
        })?;
        let nonce_bytes = BASE64.decode(&payload.nonce).map_err(|_| {
            CryptoError::DecryptionError("Corrupted encrypted key file.".to_string())
        })?;
        let ciphertext = BASE64.decode(&payload.ciphertext).map_err(|_| {
            CryptoError::DecryptionError("Corrupted encrypted key file.".to_string())
        })?;
        if salt.is_empty() || nonce_bytes.len() != Self::NONCE_BYTES {
            return Err(CryptoError::DecryptionError(
                "Corrupted encrypted key file.".to_string(),
            ));
        }

        let iterations = if payload.iterations > 0 {
            payload.iterations
        } else {
            Self::KDF_ITERATIONS
        };
        let derived_key = Self::derive_key(password, &salt, iterations);
        let cipher = Aes256Gcm::new_from_slice(&derived_key)
            .map_err(|_| CryptoError::DecryptionError("Incorrect password.".to_string()))?;
        let nonce = Nonce::from_slice(&nonce_bytes);

        let plaintext = cipher
            .decrypt(nonce, ciphertext.as_ref())
            .map_err(|_| CryptoError::DecryptionError("Incorrect password.".to_string()))?;

        let decoded = String::from_utf8(plaintext).map_err(|_| {
            CryptoError::DecryptionError("Corrupted encrypted key file.".to_string())
        })?;

        let mut provider_map = HashMap::new();
        if let (Some(p_nonce_b64), Some(p_ct_b64)) =
            (&payload.provider_nonce, &payload.provider_ciphertext)
        {
            if let (Ok(p_nonce_bytes), Ok(p_ct)) =
                (BASE64.decode(p_nonce_b64), BASE64.decode(p_ct_b64))
            {
                if p_nonce_bytes.len() == Self::NONCE_BYTES {
                    let p_nonce = Nonce::from_slice(&p_nonce_bytes);
                    if let Ok(p_plain) = cipher.decrypt(p_nonce, p_ct.as_ref()) {
                        if let Ok(m) = serde_json::from_slice::<HashMap<String, String>>(&p_plain) {
                            provider_map = m;
                        }
                    }
                }
            }
        }
        provider_map.retain(|k, v| !k.trim().is_empty() && !v.trim().is_empty());
        if provider_map.is_empty() {
            provider_map.insert("openrouter".to_string(), decoded.clone());
        }

        let primary_key = Self::select_primary_key(&provider_map).unwrap_or(decoded);
        let material = VaultKeyMaterial {
            derived_key,
            salt,
            iterations,
        };

        Ok((primary_key, provider_map, material))
    }

    fn encrypt_and_write_map_with_password(
        &self,
        provider_map: HashMap<String, String>,
        password: &str,
        iterations: u32,
    ) -> Result<(), CryptoError> {
        if password.is_empty() {
            return Err(CryptoError::ValueError(
                "Password cannot be empty.".to_string(),
            ));
        }
        let mut salt = [0u8; Self::SALT_BYTES];
        rand::thread_rng().fill_bytes(&mut salt);
        let kdf_iters = iterations.max(1_000);
        let derived_key = Self::derive_key(password, &salt, kdf_iters);
        let material = VaultKeyMaterial {
            derived_key,
            salt: salt.to_vec(),
            iterations: kdf_iters,
        };
        self.encrypt_and_write_map_with_material(provider_map, &material)
    }

    fn encrypt_and_write_map_with_material(
        &self,
        mut provider_map: HashMap<String, String>,
        material: &VaultKeyMaterial,
    ) -> Result<(), CryptoError> {
        provider_map.retain(|k, v| !k.trim().is_empty() && !v.trim().is_empty());
        if provider_map.is_empty() {
            return Err(CryptoError::ValueError(
                "API key cannot be empty.".to_string(),
            ));
        }

        let mut sorted_providers: Vec<String> = provider_map.keys().cloned().collect();
        sorted_providers.sort();
        let primary_key = Self::select_primary_key(&provider_map).unwrap_or_default();

        let mut nonce_bytes = [0u8; Self::NONCE_BYTES];
        let mut prov_nonce_bytes = [0u8; Self::NONCE_BYTES];
        let mut tmp_rand = [0u8; 6];
        rand::thread_rng().fill_bytes(&mut nonce_bytes);
        rand::thread_rng().fill_bytes(&mut prov_nonce_bytes);
        rand::thread_rng().fill_bytes(&mut tmp_rand);

        let cipher = Aes256Gcm::new_from_slice(&material.derived_key)
            .map_err(|e| CryptoError::ValueError(e.to_string()))?;
        let nonce = Nonce::from_slice(&nonce_bytes);
        let ciphertext = cipher
            .encrypt(nonce, primary_key.as_bytes())
            .map_err(|e| CryptoError::ValueError(format!("Encryption failed: {e}")))?;

        let map_json = serde_json::to_string(&provider_map).unwrap_or_else(|_| "{}".to_string());
        let prov_nonce = Nonce::from_slice(&prov_nonce_bytes);
        let prov_ciphertext = cipher
            .encrypt(prov_nonce, map_json.as_bytes())
            .map_err(|e| CryptoError::ValueError(format!("Encryption failed: {e}")))?;

        let payload = EncryptedPayload {
            version: 1,
            kdf: "PBKDF2-HMAC-SHA256".to_string(),
            iterations: material.iterations,
            salt: BASE64.encode(&material.salt),
            nonce: BASE64.encode(nonce_bytes),
            ciphertext: BASE64.encode(ciphertext),
            provider_nonce: Some(BASE64.encode(prov_nonce_bytes)),
            provider_ciphertext: Some(BASE64.encode(prov_ciphertext)),
            stored_providers: Some(sorted_providers),
        };

        let secret_path = self.get_secret_path();
        if let Some(parent) = secret_path.parent() {
            let _ = fs::create_dir_all(parent);
        }

        let tmp_name = format!(
            ".secrets.{}.{}.tmp",
            std::process::id(),
            hex::encode(tmp_rand)
        );
        let tmp_path = secret_path
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join(tmp_name);
        let json_str = serde_json::to_string_pretty(&payload)
            .map_err(|e| CryptoError::ValueError(e.to_string()))?;
        fs::write(&tmp_path, json_str.as_bytes())
            .map_err(|e| CryptoError::ValueError(format!("Failed to write key file: {e}")))?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
        }

        if let Err(e) = fs::rename(&tmp_path, &secret_path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(CryptoError::ValueError(format!(
                "Failed to finalize key file: {e}"
            )));
        }

        if let Ok(mut dguard) = self.unlocked_disk_keys.write() {
            *dguard = provider_map;
        }
        if let Ok(mut vguard) = self.vault_key_material.write() {
            *vguard = Some(material.clone());
        }
        Ok(())
    }

    pub fn save_api_key_for_provider(
        &self,
        provider_id: Option<&str>,
        api_key: &str,
        password: &str,
    ) -> Result<(), CryptoError> {
        self.save_api_key_with_options(provider_id, api_key, password, false, Self::KDF_ITERATIONS)
    }

    pub fn save_api_key_with_iterations(
        &self,
        provider_id: Option<&str>,
        api_key: &str,
        password: &str,
        iterations: u32,
    ) -> Result<(), CryptoError> {
        self.save_api_key_with_options(provider_id, api_key, password, false, iterations)
    }

    pub fn save_api_key_with_options(
        &self,
        provider_id: Option<&str>,
        api_key: &str,
        password: &str,
        overwrite_existing: bool,
        iterations: u32,
    ) -> Result<(), CryptoError> {
        let _guard = self.mutation_lock.lock().unwrap();
        let clean_key = sanitize_and_validate_api_key(api_key)?;

        let pid = provider_id
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "openrouter".to_string());

        if self.has_saved_key() && !overwrite_existing {
            if password.is_empty() && self.is_disk_unlocked() {
                // Vault is already unlocked in this session: add/update directly without re-prompting for password
                // and without sweeping volatile session-only keys of other providers onto disk.
                let mut disk_map = self
                    .unlocked_disk_keys
                    .read()
                    .map(|m| m.clone())
                    .unwrap_or_default();
                let material = self
                    .vault_key_material
                    .read()
                    .ok()
                    .and_then(|g| g.clone())
                    .ok_or_else(|| {
                        CryptoError::ValueError("Password cannot be empty.".to_string())
                    })?;
                disk_map.insert(pid.clone(), clean_key.to_string());
                self.encrypt_and_write_map_with_material(disk_map, &material)?;
                if let Ok(mut sguard) = self.session_provider_keys.write() {
                    sguard.remove(&pid);
                }
                return Ok(());
            }

            if password.is_empty() {
                return Err(CryptoError::ValueError(
                    "Password cannot be empty.".to_string(),
                ));
            }

            let (_, mut disk_map, _) = self.decrypt_disk_payload(password).map_err(|e| match e {
                CryptoError::DecryptionError(msg) if msg == "Incorrect password." => {
                    CryptoError::DecryptionError(
                        "Incorrect password for existing saved keys. Enter your current password, or use Reset Password to replace stored keys.".to_string(),
                    )
                }
                other => other,
            })?;
            disk_map.insert(pid.clone(), clean_key.to_string());
            self.encrypt_and_write_map_with_password(disk_map, password, iterations)?;
            if let Ok(mut sguard) = self.session_provider_keys.write() {
                sguard.remove(&pid);
            }
            return Ok(());
        }

        if password.is_empty() {
            return Err(CryptoError::ValueError(
                "Password cannot be empty.".to_string(),
            ));
        }

        let mut disk_map = if overwrite_existing && self.has_saved_key() && !self.is_disk_unlocked()
        {
            HashMap::new()
        } else {
            self.unlocked_disk_keys
                .read()
                .map(|m| m.clone())
                .unwrap_or_default()
        };
        disk_map.insert(pid.clone(), clean_key.to_string());
        self.encrypt_and_write_map_with_password(disk_map, password, iterations)?;
        if let Ok(mut sguard) = self.session_provider_keys.write() {
            sguard.remove(&pid);
        }
        Ok(())
    }

    pub fn change_password(
        &self,
        current_password: Option<&str>,
        new_password: &str,
    ) -> Result<(), CryptoError> {
        self.change_password_with_iterations(current_password, new_password, Self::KDF_ITERATIONS)
    }

    pub fn change_password_with_iterations(
        &self,
        current_password: Option<&str>,
        new_password: &str,
        iterations: u32,
    ) -> Result<(), CryptoError> {
        let _guard = self.mutation_lock.lock().unwrap();
        if new_password.is_empty() {
            return Err(CryptoError::ValueError(
                "New password cannot be empty.".to_string(),
            ));
        }

        if self.has_saved_key() {
            let cur_pw = current_password.unwrap_or("");
            if cur_pw.is_empty() {
                return Err(CryptoError::DecryptionError(
                    "Current password is required to change your encryption password.".to_string(),
                ));
            }
            let (_, disk_map, _) = self.decrypt_disk_payload(cur_pw).map_err(|e| match e {
                CryptoError::DecryptionError(msg) if msg == "Incorrect password." => {
                    CryptoError::DecryptionError("Incorrect current password.".to_string())
                }
                other => other,
            })?;
            return self.encrypt_and_write_map_with_password(disk_map, new_password, iterations);
        }

        // No secrets.enc on disk yet: explicit user action to encrypt active session keys onto disk
        let session_map = self
            .session_provider_keys
            .read()
            .map(|m| m.clone())
            .unwrap_or_default();
        if !session_map.is_empty() {
            self.encrypt_and_write_map_with_password(session_map, new_password, iterations)?;
            if let Ok(mut sguard) = self.session_provider_keys.write() {
                sguard.clear();
            }
            return Ok(());
        }

        Err(CryptoError::NotFound(
            "No API keys are stored or unlocked yet. Please add an API key first.".to_string(),
        ))
    }

    pub fn unlock_api_key(&self, password: &str) -> Result<String, CryptoError> {
        let _guard = self.mutation_lock.lock().unwrap();
        let (primary_key, provider_map, material) = self.decrypt_disk_payload(password)?;

        if let Ok(mut sguard) = self.session_provider_keys.write() {
            for k in provider_map.keys() {
                sguard.remove(k);
            }
        }
        if let Ok(mut dguard) = self.unlocked_disk_keys.write() {
            *dguard = provider_map;
        }
        if let Ok(mut vguard) = self.vault_key_material.write() {
            *vguard = Some(material);
        }
        Ok(primary_key)
    }

    pub fn lock(&self) {
        let _guard = self.mutation_lock.lock().unwrap();
        if let Ok(mut dguard) = self.unlocked_disk_keys.write() {
            dguard.clear();
        }
        if let Ok(mut sguard) = self.session_provider_keys.write() {
            sguard.clear();
        }
        if let Ok(mut vguard) = self.vault_key_material.write() {
            *vguard = None;
        }
    }

    pub fn delete_saved_key(&self) {
        let _guard = self.mutation_lock.lock().unwrap();
        if let Ok(mut dguard) = self.unlocked_disk_keys.write() {
            dguard.clear();
        }
        if let Ok(mut sguard) = self.session_provider_keys.write() {
            sguard.clear();
        }
        if let Ok(mut vguard) = self.vault_key_material.write() {
            *vguard = None;
        }
        let secret_path = self.get_secret_path();
        if secret_path.exists() {
            let _ = fs::remove_file(secret_path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sanitize_and_validate_api_key_cleans_wrappers_and_rejects_prose() {
        // Safe auto-cleanup cases
        assert_eq!(
            sanitize_and_validate_api_key("  sk-or-v1-abc123 \n").unwrap(),
            "sk-or-v1-abc123"
        );
        assert_eq!(
            sanitize_and_validate_api_key("\"sk-or-v1-abc123\"").unwrap(),
            "sk-or-v1-abc123"
        );
        assert_eq!(
            sanitize_and_validate_api_key("'sk-or-v1-abc123'").unwrap(),
            "sk-or-v1-abc123"
        );
        assert_eq!(
            sanitize_and_validate_api_key("`sk-or-v1-abc123`").unwrap(),
            "sk-or-v1-abc123"
        );
        assert_eq!(
            sanitize_and_validate_api_key("\u{201c}sk-or-v1-abc123\u{201d}").unwrap(),
            "sk-or-v1-abc123"
        );
        assert_eq!(
            sanitize_and_validate_api_key("Bearer sk-or-v1-abc123").unwrap(),
            "sk-or-v1-abc123"
        );
        assert_eq!(
            sanitize_and_validate_api_key("Authorization: Bearer \"sk-or-v1-abc123\"").unwrap(),
            "sk-or-v1-abc123"
        );

        // Rejected cases: prose / extra words, stray quotes, non-ASCII, empty
        assert!(sanitize_and_validate_api_key("").is_err());
        assert!(sanitize_and_validate_api_key("\"\"").is_err());
        assert!(sanitize_and_validate_api_key("my key is sk-or-v1-abc123").is_err());
        assert!(sanitize_and_validate_api_key("my key is `sk-or-v1-abc123`").is_err());
        assert!(sanitize_and_validate_api_key("sk-or-v1-\"abc123").is_err());
        assert!(sanitize_and_validate_api_key("sk-or-v1-abc\u{2026}123").is_err());
    }
}
