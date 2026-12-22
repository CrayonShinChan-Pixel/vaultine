use crate::store::{AppState, KeyInfo, UserInfo};
use crate::util;
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use axum::http::{HeaderMap, Method, StatusCode, Uri};
use axum::response::Response;
use chrono::{DateTime, NaiveDateTime, Utc};
use hmac::{Hmac, Mac};
use rand::RngCore;
use sha2::{Digest, Sha256};
use sqlx::Row;

type HmacSha256 = Hmac<Sha256>;

// ---------- Access-key secret encryption (AES-256-GCM, master key) ----------
// SigV4 verification needs the plaintext secret to recompute signatures, so
// secrets cannot be stored as one-way hashes. They are encrypted at rest
// with a master key from env MASTER_KEY (sha256-derived) or a generated
// DATA_DIR/.master_key file (0600). Stored value: hex(nonce || ciphertext).

pub fn encrypt_secret(master_key: &[u8; 32], secret: &str) -> String {
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(master_key));
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let ct = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), secret.as_bytes())
        .expect("aes-gcm encrypt");
    let mut blob = nonce_bytes.to_vec();
    blob.extend_from_slice(&ct);
    hex::encode(blob)
}

pub fn decrypt_secret(master_key: &[u8; 32], stored: &str) -> Option<String> {
    let blob = hex::decode(stored).ok()?;
    if blob.len() <= 12 {
        return None;
    }
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(master_key));
    let pt = cipher.decrypt(Nonce::from_slice(&blob[..12]), &blob[12..]).ok()?;
    String::from_utf8(pt).ok()
}

// ---------- Admin session tokens (PG sessions table + Redis cache) ----------

pub async fn create_session(state: &AppState, user_id: i32) -> anyhow::Result<String> {
    create_session_ctx(state, user_id, "", "").await
}

pub async fn create_session_ctx(
    state: &AppState,
    user_id: i32,
    ip: &str,
    user_agent: &str,
) -> anyhow::Result<String> {
    let token = util::random_hex(32);
    sqlx::query(
        "INSERT INTO sessions(token,user_id,expires_at,ip,user_agent) \
         VALUES($1,$2,now()+interval '7 days',$3,$4)",
    )
    .bind(&token)
    .bind(user_id)
    .bind(ip)
    .bind(user_agent.chars().take(300).collect::<String>())
    .execute(&state.db)
    .await?;
    Ok(token)
}

/// Validate a session token against PG (no cache: disabling a user or
/// changing their role takes effect on the very next request).
pub async fn validate_session(state: &AppState, token: &str) -> Option<UserInfo> {
    let row = sqlx::query(
        "SELECT u.id,u.username,u.role,u.disabled,u.policy FROM sessions s          JOIN admin_users u ON u.id=s.user_id          WHERE s.token=$1 AND s.expires_at>now() AND NOT u.disabled",
    )
    .bind(token)
    .fetch_optional(&state.db)
    .await
    .ok()??;
    Some(UserInfo {
        id: row.get("id"),
        username: row.get("username"),
        role: row.get("role"),
        disabled: row.get("disabled"),
        policy: row.try_get("policy").ok().flatten(),
    })
}

pub async fn delete_session(state: &AppState, token: &str) {
    let _ = sqlx::query("DELETE FROM sessions WHERE token=$1")
        .bind(token)
        .execute(&state.db)
        .await;
    state.cache_del(&[format!("session:{}", token)]).await;
}

// ---------- S3 errors (XML) ----------

#[derive(Debug)]
pub struct S3Error {
    pub status: StatusCode,
    pub code: String,
    pub message: String,
    pub headers: Vec<(String, String)>,
}

impl S3Error {
    pub fn new(status: u16, code: &str, message: &str) -> Self {
        S3Error {
            status: StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
            code: code.to_string(),
            message: message.to_string(),
            headers: Vec::new(),
        }
    }
    pub fn no_such_bucket(bucket: &str) -> Self {
        Self::new(404, "NoSuchBucket", &format!("The specified bucket does not exist: {}", bucket))
    }
    pub fn no_such_key(key: &str) -> Self {
        Self::new(404, "NoSuchKey", &format!("The specified key does not exist: {}", key))
    }
    pub fn access_denied(msg: &str) -> Self {
        Self::new(403, "AccessDenied", msg)
    }
    pub fn invalid_argument(msg: &str) -> Self {
        Self::new(400, "InvalidArgument", msg)
    }
    pub fn internal(msg: &str) -> Self {
        Self::new(500, "InternalError", msg)
    }
    pub fn with_header(mut self, name: &str, value: &str) -> Self {
        self.headers.push((name.to_string(), value.to_string()));
        self
    }
    pub fn to_response(&self, resource: &str) -> Response {
        let body = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<Error><Code>{}</Code><Message>{}</Message><Resource>{}</Resource><RequestId>{}</RequestId></Error>",
            util::xml_escape(&self.code),
            util::xml_escape(&self.message),
            util::xml_escape(resource),
            util::random_hex(8).to_uppercase()
        );
        let mut builder = Response::builder()
            .status(self.status)
            .header("content-type", "application/xml");
        for (k, v) in &self.headers {
            builder = builder.header(k.as_str(), v.as_str());
        }
        builder.body(axum::body::Body::from(body)).unwrap()
    }
}

impl From<sqlx::Error> for S3Error {
    fn from(e: sqlx::Error) -> Self {
        S3Error::internal(&format!("database error: {}", e))
    }
}
impl From<anyhow::Error> for S3Error {
    fn from(e: anyhow::Error) -> Self {
        let msg = format!("{}", e);
        if msg.starts_with("quota exceeded") {
            S3Error::new(403, "QuotaExceeded", &msg)
        } else if msg.starts_with("InvalidObjectState") {
            S3Error::new(403, "InvalidObjectState", &msg)
        } else if msg.starts_with("object locked") {
            S3Error::new(403, "ObjectLocked", &msg)
        } else {
            S3Error::internal(&msg)
        }
    }
}
impl From<std::io::Error> for S3Error {
    fn from(e: std::io::Error) -> Self {
        S3Error::internal(&format!("io error: {}", e))
    }
}

// ---------- SigV4 verification (header + presigned query) ----------

pub fn has_s3_auth(headers: &HeaderMap, uri: &Uri) -> bool {
    if headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .map(|v| v.starts_with("AWS4-HMAC-SHA256") || v.starts_with("AWS "))
        .unwrap_or(false)
    {
        return true;
    }
    uri.query()
        .map(|q| {
            q.contains("X-Amz-Signature=")
                || q.contains("X-Amz-Algorithm=")
                || q.contains("AWSAccessKeyId=")
        })
        .unwrap_or(false)
}

fn hmac(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = <HmacSha256 as Mac>::new_from_slice(key).expect("hmac key");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

fn parse_query_pairs(query: &str) -> Vec<(String, String)> {
    query
        .split('&')
        .filter(|s| !s.is_empty())
        .map(|pair| match pair.split_once('=') {
            Some((k, v)) => (util::percent_decode(k, true), util::percent_decode(v, true)),
            None => (util::percent_decode(pair, true), String::new()),
        })
        .collect()
}

fn parse_amz_date(s: &str) -> Option<DateTime<Utc>> {
    NaiveDateTime::parse_from_str(s, "%Y%m%dT%H%M%SZ")
        .ok()
        .map(|n| DateTime::<Utc>::from_naive_utc_and_offset(n, Utc))
}

async fn lookup_secret(state: &AppState, access_key: &str) -> Result<(KeyInfo, String), S3Error> {
    let row = sqlx::query(
        "SELECT k.id,k.access_key,k.secret_encrypted,k.user_id,k.permission,k.buckets, \
                k.expires_at,k.ip_allowlist, \
                coalesce(u.username,'') AS username, coalesce(u.role,'user') AS role, \
                coalesce(u.disabled,false) AS disabled, u.policy AS policy \
         FROM access_keys k LEFT JOIN admin_users u ON u.id=k.user_id WHERE k.access_key=$1",
    )
    .bind(access_key)
    .fetch_optional(&state.db)
    .await?;
    let Some(row) = row else {
        return Err(S3Error::new(
            403,
            "InvalidAccessKeyId",
            "The AWS Access Key Id you provided does not exist in our records",
        ));
    };
    let secret_enc: String = row.get("secret_encrypted");
    let secret = decrypt_secret(&state.master_key, &secret_enc)
        .ok_or_else(|| S3Error::internal("failed to decrypt access key secret"))?;
    let buckets_json: Option<serde_json::Value> = row.get("buckets");
    let buckets = buckets_json.map(|v| {
        v.as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(|i| i.as_str().map(|x| x.to_string()))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default()
    });
    let info = KeyInfo {
        id: row.get("id"),
        access_key: row.get("access_key"),
        user_id: row.get("user_id"),
        username: row.get("username"),
        role: row.get("role"),
        disabled: row.get("disabled"),
        permission: row.get("permission"),
        buckets,
        policy: row.try_get("policy").ok().flatten(),
        expires_at: row.try_get("expires_at").ok().flatten(),
        ip_allowlist: row.try_get("ip_allowlist").ok().flatten(),
    };
    Ok((info, secret))
}

fn check_key_usable(info: &KeyInfo) -> Result<(), S3Error> {
    if info.disabled {
        return Err(S3Error::access_denied("The account owning this access key is disabled"));
    }
    if let Some(exp) = info.expires_at {
        if exp <= Utc::now() {
            return Err(S3Error::new(
                403,
                "InvalidAccessKeyId",
                "The access key has expired",
            ));
        }
    }
    Ok(())
}

fn touch_access_key(state: &AppState, key_id: i32) {
    let db = state.db.clone();
    tokio::spawn(async move {
        let _ = sqlx::query(
            "UPDATE access_keys SET last_used_at=now(), request_count=request_count+1 WHERE id=$1",
        )
        .bind(key_id)
        .execute(&db)
        .await;
    });
}

/// Legacy SigV2 (header "AWS AK:sig" and presigned ?AWSAccessKeyId&Signature&Expires),
/// accepted for older clients; SigV4 remains the primary scheme.
async fn verify_sigv2(
    state: &AppState,
    method: &Method,
    uri: &Uri,
    headers: &HeaderMap,
    query_pairs: &[(String, String)],
) -> Result<KeyInfo, S3Error> {
    let qget = |name: &str| {
        query_pairs.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone())
    };
    let (access_key, signature, date_str) =
        if let (Some(ak), Some(sig), Some(expires)) =
            (qget("AWSAccessKeyId"), qget("Signature"), qget("Expires"))
        {
            if let Ok(exp) = expires.parse::<i64>() {
                if Utc::now().timestamp() > exp {
                    return Err(S3Error::access_denied("Request has expired"));
                }
            }
            (ak, sig, expires)
        } else if let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) {
            let rest = auth.strip_prefix("AWS ").unwrap_or("");
            let Some((ak, sig)) = rest.split_once(':') else {
                return Err(S3Error::new(400, "InvalidRequest", "malformed Authorization header"));
            };
            // With x-amz-date present, the Date element of the string-to-sign is empty.
            let date = if headers.contains_key("x-amz-date") {
                String::new()
            } else {
                headers
                    .get("date")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_string()
            };
            (ak.to_string(), sig.to_string(), date)
        } else {
            return Err(S3Error::access_denied("Access Denied"));
        };

    let (key_info, secret) = lookup_secret(state, &access_key).await?;

    let content_md5 = headers.get("content-md5").and_then(|v| v.to_str().ok()).unwrap_or("");
    let content_type = headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    let mut amz_headers: Vec<(String, String)> = headers
        .iter()
        .filter(|(name, _)| name.as_str().starts_with("x-amz-"))
        .map(|(name, value)| {
            (
                name.as_str().to_ascii_lowercase(),
                value.to_str().unwrap_or("").trim().to_string(),
            )
        })
        .collect();
    amz_headers.sort();
    let canonical_amz: String = amz_headers
        .iter()
        .map(|(k, v)| format!("{}:{}\n", k, v))
        .collect();

    const SUBRESOURCES: &[&str] = &[
        "acl", "delete", "lifecycle", "location", "logging", "notification", "partNumber",
        "policy", "requestPayment", "torrent", "uploadId", "uploads", "versionId", "versioning",
        "versions", "website",
    ];
    let mut subs: Vec<(String, String)> = query_pairs
        .iter()
        .filter(|(k, _)| SUBRESOURCES.contains(&k.as_str()) || k.starts_with("response-"))
        .cloned()
        .collect();
    subs.sort();
    let mut resource = if uri.path().is_empty() { "/".to_string() } else { uri.path().to_string() };
    if !subs.is_empty() {
        let joined = subs
            .iter()
            .map(|(k, v)| if v.is_empty() { k.clone() } else { format!("{}={}", k, v) })
            .collect::<Vec<_>>()
            .join("&");
        resource = format!("{}?{}", resource, joined);
    }

    let string_to_sign = format!(
        "{}\n{}\n{}\n{}\n{}{}",
        method.as_str(),
        content_md5,
        content_type,
        date_str,
        canonical_amz,
        resource
    );
    let mut mac = <Hmac<sha1::Sha1> as Mac>::new_from_slice(secret.as_bytes())
        .expect("hmac-sha1 key");
    mac.update(string_to_sign.as_bytes());
    use base64::Engine;
    let expected = base64::engine::general_purpose::STANDARD
        .encode(mac.finalize().into_bytes());
    if !util::constant_time_eq(expected.as_bytes(), signature.as_bytes()) {
        return Err(S3Error::new(
            403,
            "SignatureDoesNotMatch",
            "The request signature we calculated does not match the signature you provided",
        ));
    }
    check_key_usable(&key_info)?;
    touch_access_key(state, key_info.id);
    Ok(key_info)
}

/// Verify SigV4 (header or presigned); falls back to SigV2 for legacy
/// clients. On success returns the key info (owner, role, permission).
pub async fn verify_sigv4(
    state: &AppState,
    method: &Method,
    uri: &Uri,
    headers: &HeaderMap,
) -> Result<KeyInfo, S3Error> {
    let query_pairs = parse_query_pairs(uri.query().unwrap_or(""));
    let is_sigv2 = query_pairs.iter().any(|(k, _)| k == "AWSAccessKeyId")
        || headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .map(|v| v.starts_with("AWS "))
            .unwrap_or(false);
    if is_sigv2 {
        return verify_sigv2(state, method, uri, headers, &query_pairs).await;
    }
    let qget = |name: &str| {
        query_pairs.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone())
    };

    let (credential, signed_headers, signature, amz_date, presigned) =
        if let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) {
            if !auth.starts_with("AWS4-HMAC-SHA256") {
                return Err(S3Error::new(400, "InvalidRequest", "Unsupported authorization scheme"));
            }
            let mut credential = None;
            let mut signed = None;
            let mut sig = None;
            for part in auth["AWS4-HMAC-SHA256".len()..].split(',') {
                let part = part.trim();
                if let Some(v) = part.strip_prefix("Credential=") {
                    credential = Some(v.to_string());
                } else if let Some(v) = part.strip_prefix("SignedHeaders=") {
                    signed = Some(v.to_string());
                } else if let Some(v) = part.strip_prefix("Signature=") {
                    sig = Some(v.to_string());
                }
            }
            let date = headers
                .get("x-amz-date")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            match (credential, signed, sig, date) {
                (Some(c), Some(s), Some(g), Some(d)) => (c, s, g, d, false),
                _ => {
                    return Err(S3Error::new(
                        400,
                        "AuthorizationHeaderMalformed",
                        "Authorization header is malformed",
                    ))
                }
            }
        } else if let (Some(cred), Some(sig), Some(date)) = (
            qget("X-Amz-Credential"),
            qget("X-Amz-Signature"),
            qget("X-Amz-Date"),
        ) {
            let signed = qget("X-Amz-SignedHeaders").unwrap_or_else(|| "host".to_string());
            // Presigned expiry.
            let expires: i64 = qget("X-Amz-Expires").and_then(|v| v.parse().ok()).unwrap_or(0);
            if let Some(start) = parse_amz_date(&date) {
                let now = Utc::now();
                if now > start + chrono::Duration::seconds(expires) {
                    return Err(S3Error::access_denied("Request has expired"));
                }
            }
            (cred, signed, sig, date, true)
        } else {
            return Err(S3Error::access_denied("Access Denied"));
        };

    // Credential scope: AK/date/region/service/aws4_request
    let scope: Vec<&str> = credential.split('/').collect();
    if scope.len() != 5 || scope[4] != "aws4_request" {
        return Err(S3Error::new(400, "AuthorizationHeaderMalformed", "Bad credential scope"));
    }
    let (access_key, scope_date, region, service) = (scope[0], scope[1], scope[2], scope[3]);
    if service != "s3" {
        return Err(S3Error::new(400, "InvalidRequest", "Service must be s3"));
    }
    if !presigned {
        if let Some(req_time) = parse_amz_date(&amz_date) {
            let skew = (Utc::now() - req_time).num_seconds().abs();
            if skew > 15 * 60 {
                return Err(S3Error::new(
                    403,
                    "RequestTimeTooSkewed",
                    "The difference between the request time and the server time is too large",
                ));
            }
        }
    }

    let (key_info, secret) = lookup_secret(state, access_key).await?;

    // Canonical request.
    let canonical_uri = if uri.path().is_empty() { "/" } else { uri.path() };
    let mut canon_query: Vec<(String, String)> = query_pairs
        .iter()
        .filter(|(k, _)| k != "X-Amz-Signature")
        .map(|(k, v)| (util::aws_uri_encode(k, true), util::aws_uri_encode(v, true)))
        .collect();
    canon_query.sort();
    let canonical_query = canon_query
        .iter()
        .map(|(k, v)| format!("{}={}", k, v))
        .collect::<Vec<_>>()
        .join("&");

    let mut canonical_headers = String::new();
    for name in signed_headers.split(';') {
        let name = name.trim().to_ascii_lowercase();
        let value = headers
            .get(&name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        canonical_headers.push_str(&format!("{}:{}\n", name, value));
    }
    let payload_hash = headers
        .get("x-amz-content-sha256")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("UNSIGNED-PAYLOAD")
        .to_string();

    let canonical_request = format!(
        "{}\n{}\n{}\n{}\n{}\n{}",
        method.as_str(),
        canonical_uri,
        canonical_query,
        canonical_headers,
        signed_headers,
        payload_hash
    );
    let credential_scope = format!("{}/{}/{}/aws4_request", scope_date, region, service);
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{}\n{}\n{}",
        amz_date,
        credential_scope,
        hex::encode(Sha256::digest(canonical_request.as_bytes()))
    );
    let k_date = hmac(format!("AWS4{}", secret).as_bytes(), scope_date.as_bytes());
    let k_region = hmac(&k_date, region.as_bytes());
    let k_service = hmac(&k_region, service.as_bytes());
    let k_signing = hmac(&k_service, b"aws4_request");
    let expected = hex::encode(hmac(&k_signing, string_to_sign.as_bytes()));

    if !util::constant_time_eq(expected.as_bytes(), signature.as_bytes()) {
        return Err(S3Error::new(
            403,
            "SignatureDoesNotMatch",
            "The request signature we calculated does not match the signature you provided",
        ));
    }

    check_key_usable(&key_info)?;
    touch_access_key(state, key_info.id);
    Ok(key_info)
}

// ---------- TOTP (RFC 6238, HMAC-SHA1, 30s step, 6 digits) ----------

const BASE32: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

pub fn base32_encode(data: &[u8]) -> String {
    let mut out = String::new();
    for chunk in data.chunks(5) {
        let mut buf = [0u8; 5];
        buf[..chunk.len()].copy_from_slice(chunk);
        let n = u64::from_be_bytes([0, 0, 0, buf[0], buf[1], buf[2], buf[3], buf[4]]);
        let chars = match chunk.len() {
            1 => 2,
            2 => 4,
            3 => 5,
            4 => 7,
            _ => 8,
        };
        for i in 0..chars {
            let shift = 35 - 5 * i;
            out.push(BASE32[((n >> shift) & 31) as usize] as char);
        }
    }
    out
}

pub fn base32_decode(s: &str) -> Option<Vec<u8>> {
    let mut bits: u32 = 0;
    let mut bitlen = 0u32;
    let mut out = Vec::new();
    for c in s.trim().trim_end_matches('=').chars() {
        let v = BASE32.iter().position(|&b| b as char == c.to_ascii_uppercase())? as u32;
        bits = (bits << 5) | v;
        bitlen += 5;
        if bitlen >= 8 {
            bitlen -= 8;
            out.push((bits >> bitlen) as u8);
        }
    }
    Some(out)
}

pub fn totp_code(secret_b32: &str, unix_secs: i64) -> Option<String> {
    use hmac::Mac;
    let key = base32_decode(secret_b32)?;
    let counter = (unix_secs / 30) as u64;
    let mut mac = <hmac::Hmac::<sha1::Sha1> as hmac::Mac>::new_from_slice(&key).ok()?;
    mac.update(&counter.to_be_bytes());
    let digest = mac.finalize().into_bytes();
    let offset = (digest[19] & 0x0f) as usize;
    let code = ((digest[offset] as u32 & 0x7f) << 24)
        | ((digest[offset + 1] as u32) << 16)
        | ((digest[offset + 2] as u32) << 8)
        | (digest[offset + 3] as u32);
    Some(format!("{:06}", code % 1_000_000))
}

pub fn totp_verify(secret_b32: &str, code: &str) -> bool {
    totp_verify_step(secret_b32, code, None).is_some()
}

/// Verify a TOTP code and return its 30s time step; rejects replay of a
/// step already consumed (`last_step`).
pub fn totp_verify_step(secret_b32: &str, code: &str, last_step: Option<i64>) -> Option<i64> {
    let code = code.trim();
    if code.len() != 6 || !code.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let now = Utc::now().timestamp();
    let now_step = now.div_euclid(30);
    for delta in [0i64, -1, 1] {
        let step = now_step + delta;
        if last_step.map(|last| step <= last).unwrap_or(false) {
            continue;
        }
        let ts = step * 30;
        if totp_code(secret_b32, ts)
            .map(|expected| util::constant_time_eq(expected.as_bytes(), code.as_bytes()))
            .unwrap_or(false)
        {
            return Some(step);
        }
    }
    None
}

pub fn new_totp_secret() -> String {
    let mut bytes = [0u8; 20];
    rand::thread_rng().fill_bytes(&mut bytes);
    base32_encode(&bytes)
}
