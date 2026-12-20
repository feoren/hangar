//! HTTP client of the Hangar account API (`account.rs` holds the types and rules).
//!
//! Every request has a total time limit, every answer a size limit, redirects are not followed
//! (a bearer token never travels to another address), and plain http is allowed only when the
//! configured base is a loopback address (which is also never reached through a proxy). Request
//! bodies are JSON (the API accepts flat JSON objects), except the RFC 7009 revocation, which is a
//! form. Errors never carry a token: request URLs hold none, and bodies are not logged.

use std::fmt::Write as _;
use std::time::Duration;

use reqwest::{Method, StatusCode};
use zeroize::Zeroizing;

use crate::account::{
    self, BaseUrl, DeviceAuthorization, Me, OAuthCode, PollResponse, Problem, Project,
    ProjectMember, RelayTicket, TokenSet,
};

pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
/// Revoking on sign-out is best effort; the person should not wait long for it.
pub const REVOKE_TIMEOUT: Duration = Duration::from_secs(5);
/// Far above any real answer (a project list of a few hundred entries).
pub const RESPONSE_LIMIT: usize = 512 * 1024;
/// The sealed copy is at most 1.5 MiB, which base64url turns into 2 MiB.
pub const SYNC_LIMIT: usize = 3 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ApiError {
    #[error("network error: {0}")]
    Network(String),
    #[error("the server took too long")]
    Timeout,
    #[error("the answer is too large")]
    TooLarge,
    /// 401 on an endpoint with a bearer token.
    #[error("the access token was refused")]
    Unauthorized,
    /// An OAuth error of the token endpoint.
    #[error("OAuth error")]
    OAuth(OAuthCode, Option<String>),
    #[error("HTTP {status}")]
    Status {
        status: u16,
        /// Boxed: the error travels through every `Result` of this module.
        problem: Option<Box<Problem>>,
    },
    /// 429 on `/sync`: nothing may be written before this many seconds passed.
    #[error("rate limited")]
    RateLimited(u64),
    #[error("unexpected answer")]
    Malformed,
}

impl ApiError {
    /// For the log: the HTTP status and the problem's machine code, never the server's text
    /// (a problem's `detail` may name the person).
    pub fn summary(&self) -> String {
        match self {
            Self::Status { status, problem } => {
                match problem.as_ref().and_then(|p| p.code.as_deref()) {
                    Some(code) => format!("HTTP {status} ({})", account::clean_text(code)),
                    None => format!("HTTP {status}"),
                }
            }
            Self::OAuth(code, _) => format!("OAuth error {code:?}"),
            other => other.to_string(),
        }
    }

    /// Worth asking again later: network trouble, rate limits, server errors.
    pub fn is_transient(&self) -> bool {
        match self {
            Self::Network(_) | Self::Timeout => true,
            Self::Status { status, .. } => *status == 429 || *status >= 500,
            _ => false,
        }
    }
}

impl From<ApiError> for account::AccountError {
    fn from(error: ApiError) -> Self {
        match error {
            ApiError::Network(text) => Self::Network(text),
            ApiError::Timeout => Self::Network("timeout".to_owned()),
            ApiError::Unauthorized => Self::SessionEnded,
            ApiError::OAuth(_, detail) => Self::Server(detail),
            ApiError::Status { problem, .. } => Self::Server(problem.and_then(|p| p.message())),
            ApiError::RateLimited(seconds) => Self::RateLimited(seconds),
            ApiError::TooLarge | ApiError::Malformed => Self::BadResponse,
        }
    }
}

/// One server's API. Cheap to share behind an `Arc`; replaced when the base changes.
#[derive(Debug)]
pub struct AccountApi {
    client: reqwest::Client,
    base: BaseUrl,
}

enum Body {
    None,
    Json(serde_json::Value),
    /// `application/x-www-form-urlencoded`, already encoded; may hold a token.
    Form(Zeroizing<String>),
}

/// What `GET` of the profile picture gave.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AvatarAnswer {
    /// 304 on `If-None-Match`: the cached picture is current.
    NotModified,
    /// 404: the person has no picture (any more).
    Missing,
    /// The picture, already checked for type and size (`avatar::image_type`).
    Image {
        mime: &'static str,
        bytes: Vec<u8>,
        /// The `ETag` header, when it is a valid etag.
        etag: Option<String>,
    },
}

/// The sealed settings copy of the account (`GET /sync`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncCopy {
    pub revision: u64,
    /// The sealed bundle, base64url.
    pub blob: String,
}

/// What `GET /sync` gave.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncRead {
    Copy(SyncCopy),
    /// 404 `sync_empty`: the server can do it, nothing is stored yet.
    Empty,
    /// 404 for another reason: this server has no `/sync`.
    Unsupported,
}

/// What `PUT /sync` gave.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncWrite {
    Written {
        revision: u64,
    },
    /// 409 `sync_conflict`: another device wrote first. `revision` is the stored one, `None` for
    /// an empty copy.
    Conflict {
        revision: Option<u64>,
    },
}

struct Answer {
    status: StatusCode,
    /// Token answers carry tokens; wiped when dropped.
    body: Zeroizing<Vec<u8>>,
    /// The `Retry-After` header in seconds, when it holds a plain number.
    retry_after: Option<u64>,
}

/// An answer of any status, for endpoints whose error codes the caller reads itself (the gallery,
/// [`crate::gallery_api`]). A 401 on a request with a bearer token is still
/// [`ApiError::Unauthorized`], so the token refresh applies.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawAnswer {
    pub status: u16,
    pub body: Vec<u8>,
    pub retry_after: Option<u64>,
}

impl AccountApi {
    pub fn new(base: BaseUrl) -> Result<Self, ApiError> {
        crate::updates::ensure_crypto_provider();
        let mut builder = reqwest::Client::builder()
            .user_agent(format!("Hangar/{}", env!("CARGO_PKG_VERSION")))
            .timeout(REQUEST_TIMEOUT)
            .connect_timeout(REQUEST_TIMEOUT)
            .https_only(base.is_https())
            .redirect(reqwest::redirect::Policy::none());
        if base.is_loopback() {
            // A development server on this machine: a system proxy would see the plain-http
            // tokens, or fail to reach it at all.
            builder = builder.no_proxy();
        }
        let client = builder
            .build()
            .map_err(|error| ApiError::Network(error.without_url().to_string()))?;
        Ok(Self { client, base })
    }

    pub fn base(&self) -> &BaseUrl {
        &self.base
    }

    async fn send(
        &self,
        method: Method,
        path: &str,
        bearer: Option<&str>,
        body: Body,
    ) -> Result<Answer, ApiError> {
        self.send_limited(method, path, &[], bearer, body, RESPONSE_LIMIT)
            .await
    }

    async fn send_limited(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, &str)],
        bearer: Option<&str>,
        body: Body,
        limit: usize,
    ) -> Result<Answer, ApiError> {
        let mut url = self.base.endpoint(path);
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        let mut request = self
            .client
            .request(method, url)
            .header(reqwest::header::ACCEPT, "application/json");
        if let Some(token) = bearer {
            request = request.bearer_auth(token);
        }
        match body {
            Body::None => {}
            Body::Json(body) => {
                let bytes = serde_json::to_vec(&body).map_err(|_| ApiError::Malformed)?;
                request = request
                    .header(reqwest::header::CONTENT_TYPE, "application/json")
                    .body(bytes);
            }
            Body::Form(form) => {
                request = request
                    .header(
                        reqwest::header::CONTENT_TYPE,
                        "application/x-www-form-urlencoded",
                    )
                    .timeout(REVOKE_TIMEOUT)
                    .body(form.as_bytes().to_vec());
            }
        }
        let mut response = request.send().await.map_err(map_reqwest)?;
        let status = response.status();
        let retry_after = response
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse::<u64>().ok());
        let body = read_limited(&mut response, limit).await?;
        Ok(Answer {
            status,
            body,
            retry_after,
        })
    }

    /// One request to `path` below the base with an optional bearer token and JSON body, answered
    /// whatever the status (except 401 with a token, see [`RawAnswer`]). The token goes only to
    /// the configured base; redirects are never followed.
    pub async fn raw(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, &str)],
        bearer: Option<&str>,
        body: Option<serde_json::Value>,
    ) -> Result<RawAnswer, ApiError> {
        let body = body.map_or(Body::None, Body::Json);
        let answer = self
            .send_limited(method, path, query, bearer, body, RESPONSE_LIMIT)
            .await?;
        if bearer.is_some() && answer.status == StatusCode::UNAUTHORIZED {
            return Err(ApiError::Unauthorized);
        }
        Ok(RawAnswer {
            status: answer.status.as_u16(),
            body: answer.body.to_vec(),
            retry_after: answer.retry_after,
        })
    }

    /// `POST /oauth/device` (RFC 8628 3.1).
    pub async fn device_authorization(
        &self,
        device_name: &str,
        platform: &str,
    ) -> Result<DeviceAuthorization, ApiError> {
        let body = serde_json::json!({
            "client_id": account::CLIENT_ID,
            "scope": account::SCOPE,
            "device_name": device_name,
            "platform": platform,
        });
        let answer = self
            .send(Method::POST, "oauth/device", None, Body::Json(body))
            .await?;
        if !answer.status.is_success() {
            return Err(oauth_error(&answer));
        }
        DeviceAuthorization::parse(&answer.body).ok_or(ApiError::Malformed)
    }

    /// One poll of `POST /oauth/token` with the device code, sorted for the polling rules.
    pub async fn poll_token(&self, device_code: &str) -> PollResponse {
        let body = serde_json::json!({
            "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
            "device_code": device_code,
            "client_id": account::CLIENT_ID,
        });
        let answer = match self
            .send(Method::POST, "oauth/token", None, Body::Json(body))
            .await
        {
            Ok(answer) => answer,
            Err(error) if error.is_transient() => return PollResponse::Transient,
            Err(_) => return PollResponse::Malformed,
        };
        if answer.status.is_success() {
            return TokenSet::parse(&answer.body)
                .map_or(PollResponse::Malformed, PollResponse::Tokens);
        }
        match oauth_error(&answer) {
            ApiError::OAuth(code, detail) => PollResponse::OAuth(code, detail),
            error if error.is_transient() => PollResponse::Transient,
            _ => PollResponse::Malformed,
        }
    }

    /// `POST /oauth/token` with `grant_type=refresh_token`. The server rotates the refresh token
    /// and treats a second use of the old one as theft, so callers serialize this
    /// (`account_service.rs`).
    pub async fn refresh(&self, refresh_token: &str) -> Result<TokenSet, ApiError> {
        let body = serde_json::json!({
            "grant_type": "refresh_token",
            "refresh_token": refresh_token,
            "client_id": account::CLIENT_ID,
        });
        let answer = self
            .send(Method::POST, "oauth/token", None, Body::Json(body))
            .await?;
        if !answer.status.is_success() {
            return Err(oauth_error(&answer));
        }
        TokenSet::parse(&answer.body).ok_or(ApiError::Malformed)
    }

    /// `POST /oauth/revoke` (RFC 7009) with the refresh token, which removes the whole device grant
    /// on the server. A form, as the RFC prescribes; at most [`REVOKE_TIMEOUT`]. The server answers
    /// 200 even for a token it no longer knows.
    pub async fn revoke(&self, refresh_token: &str) -> Result<(), ApiError> {
        let mut form = Zeroizing::new(String::new());
        for (key, value) in [
            ("token", refresh_token),
            ("token_type_hint", "refresh_token"),
            ("client_id", account::CLIENT_ID),
        ] {
            if !form.is_empty() {
                form.push('&');
            }
            form.push_str(key);
            form.push('=');
            form_encode(&mut form, value);
        }
        let answer = self
            .send(Method::POST, "oauth/revoke", None, Body::Form(form))
            .await?;
        if answer.status.is_success() {
            Ok(())
        } else {
            Err(oauth_error(&answer))
        }
    }

    async fn get(&self, path: &str, access: &str) -> Result<Zeroizing<Vec<u8>>, ApiError> {
        let answer = self
            .send(Method::GET, path, Some(access), Body::None)
            .await?;
        checked(answer)
    }

    pub async fn me(&self, access: &str) -> Result<Me, ApiError> {
        let body = self.get("me", access).await?;
        serde_json::from_slice(&body).map_err(|_| ApiError::Malformed)
    }

    /// `GET` of the profile picture `/me` named. `url` must lie on the base's own origin and
    /// below its API path ([`BaseUrl::same_api`]; the token goes nowhere else). A 401 is a plain
    /// status error here: a refused picture must never end the sign-in; `cached` is the etag of the picture already on disk, sent as
    /// `If-None-Match`. At most [`crate::avatar::MAX_BYTES`]; only PNG, JPEG and WebP whose
    /// bytes match the `Content-Type` header.
    pub async fn avatar(
        &self,
        url: &str,
        access: &str,
        cached: Option<&str>,
    ) -> Result<AvatarAnswer, ApiError> {
        let url = self.base.same_api(url).ok_or(ApiError::Malformed)?;
        let mut request = self
            .client
            .get(url)
            .header(reqwest::header::ACCEPT, crate::avatar::ACCEPT)
            .bearer_auth(access);
        if let Some(etag) = cached {
            request = request.header(reqwest::header::IF_NONE_MATCH, format!("\"{etag}\""));
        }
        let mut response = request.send().await.map_err(map_reqwest)?;
        let status = response.status();
        match status {
            StatusCode::NOT_MODIFIED => return Ok(AvatarAnswer::NotModified),
            StatusCode::NOT_FOUND => return Ok(AvatarAnswer::Missing),
            _ => {}
        }
        let header = |name| {
            response
                .headers()
                .get(name)
                .and_then(|value: &reqwest::header::HeaderValue| value.to_str().ok())
                .map(str::to_owned)
        };
        let content_type = header(reqwest::header::CONTENT_TYPE);
        let etag = header(reqwest::header::ETAG)
            .as_deref()
            .and_then(crate::avatar::etag_from_header);
        let limit = if status.is_success() {
            crate::avatar::MAX_BYTES
        } else {
            RESPONSE_LIMIT
        };
        let body = read_limited(&mut response, limit).await?;
        if !status.is_success() {
            return Err(ApiError::Status {
                status: status.as_u16(),
                problem: Problem::parse(&body).map(Box::new),
            });
        }
        let mime =
            crate::avatar::image_type(content_type.as_deref(), &body).ok_or(ApiError::Malformed)?;
        Ok(AvatarAnswer::Image {
            mime,
            bytes: body.to_vec(),
            etag,
        })
    }

    pub async fn projects(&self, access: &str) -> Result<Vec<Project>, ApiError> {
        let body = self.get("projects", access).await?;
        Project::parse_list(&body, &self.base).ok_or(ApiError::Malformed)
    }

    /// `GET /projects/{id}/members`: the project's members and their roles, for a project the
    /// person is a member of. The id is percent-encoded as one path segment.
    pub async fn project_members(
        &self,
        access: &str,
        project_id: &str,
    ) -> Result<Vec<ProjectMember>, ApiError> {
        let body = self.get(&members_path(project_id), access).await?;
        ProjectMember::parse_list(&body).ok_or(ApiError::Malformed)
    }

    /// `GET /sync`: the sealed settings copy of the account.
    pub async fn sync_get(&self, access: &str) -> Result<SyncRead, ApiError> {
        let answer = self
            .send_limited(
                Method::GET,
                "sync",
                &[],
                Some(access),
                Body::None,
                SYNC_LIMIT,
            )
            .await?;
        if answer.status == StatusCode::NOT_FOUND {
            let problem = Problem::parse(&answer.body);
            return Ok(if problem.as_ref().is_some_and(is_sync_empty) {
                SyncRead::Empty
            } else {
                SyncRead::Unsupported
            });
        }
        let body = checked_sync(answer)?;
        let value: serde_json::Value =
            serde_json::from_slice(&body).map_err(|_| ApiError::Malformed)?;
        let revision = value
            .get("revision")
            .and_then(serde_json::Value::as_u64)
            .ok_or(ApiError::Malformed)?;
        let blob = value
            .get("blob")
            .and_then(serde_json::Value::as_str)
            .ok_or(ApiError::Malformed)?;
        Ok(SyncRead::Copy(SyncCopy {
            revision,
            blob: blob.to_owned(),
        }))
    }

    /// `PUT /sync` with the revision the write builds on (`None` only for an empty copy).
    pub async fn sync_put(
        &self,
        access: &str,
        blob: &str,
        base_revision: Option<u64>,
    ) -> Result<SyncWrite, ApiError> {
        let body = serde_json::json!({ "blob": blob, "base_revision": base_revision });
        let answer = self
            .send_limited(
                Method::PUT,
                "sync",
                &[],
                Some(access),
                Body::Json(body),
                SYNC_LIMIT,
            )
            .await?;
        if answer.status == StatusCode::CONFLICT {
            let revision = serde_json::from_slice::<serde_json::Value>(&answer.body)
                .ok()
                .and_then(|value| value.get("revision").and_then(serde_json::Value::as_u64));
            return Ok(SyncWrite::Conflict { revision });
        }
        let body = checked_sync(answer)?;
        let revision = serde_json::from_slice::<serde_json::Value>(&body)
            .ok()
            .and_then(|value| value.get("revision").and_then(serde_json::Value::as_u64))
            .ok_or(ApiError::Malformed)?;
        Ok(SyncWrite::Written { revision })
    }

    /// `DELETE /sync`: removes the stored copy (204, also when there was none).
    pub async fn sync_delete(&self, access: &str) -> Result<(), ApiError> {
        let answer = self
            .send(Method::DELETE, "sync", Some(access), Body::None)
            .await?;
        checked_sync(answer).map(|_| ())
    }

    /// `POST /relay-ticket` for a project the person is a member of (404 otherwise).
    pub async fn relay_ticket(
        &self,
        access: &str,
        project_id: &str,
    ) -> Result<RelayTicket, ApiError> {
        let body = serde_json::json!({ "project_id": project_id });
        let answer = self
            .send(Method::POST, "relay-ticket", Some(access), Body::Json(body))
            .await?;
        let body = checked(answer)?;
        RelayTicket::parse(&body, &self.base).ok_or(ApiError::Malformed)
    }
}

/// The body, at most `limit` bytes (by the announced length and while reading).
async fn read_limited(
    response: &mut reqwest::Response,
    limit: usize,
) -> Result<Zeroizing<Vec<u8>>, ApiError> {
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err(ApiError::TooLarge);
    }
    let mut body = Zeroizing::new(Vec::new());
    while let Some(chunk) = response.chunk().await.map_err(map_reqwest)? {
        if body.len() + chunk.len() > limit {
            return Err(ApiError::TooLarge);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// Default wait of a 429 without `Retry-After`: the sync's hourly limit.
const DEFAULT_RETRY_AFTER: u64 = 3600;

/// [`checked`], with a 429 as [`ApiError::RateLimited`].
fn checked_sync(answer: Answer) -> Result<Zeroizing<Vec<u8>>, ApiError> {
    if answer.status == StatusCode::TOO_MANY_REQUESTS {
        return Err(ApiError::RateLimited(
            answer.retry_after.unwrap_or(DEFAULT_RETRY_AFTER),
        ));
    }
    checked(answer)
}

fn checked(answer: Answer) -> Result<Zeroizing<Vec<u8>>, ApiError> {
    if answer.status == StatusCode::UNAUTHORIZED {
        return Err(ApiError::Unauthorized);
    }
    if !answer.status.is_success() {
        return Err(ApiError::Status {
            status: answer.status.as_u16(),
            problem: Problem::parse(&answer.body).map(Box::new),
        });
    }
    Ok(answer.body)
}

/// The problem says `sync_empty`, by its machine code or the tail of its type.
fn is_sync_empty(problem: &Problem) -> bool {
    problem.code.as_deref() == Some("sync_empty")
        || problem
            .kind
            .as_deref()
            .is_some_and(|kind| kind.ends_with(":sync_empty"))
}

/// The OAuth error of a failed token or device request; a problem without `error` stays a
/// status error.
fn oauth_error(answer: &Answer) -> ApiError {
    let problem = Problem::parse(&answer.body);
    match problem.as_ref().and_then(|p| p.error.as_deref()) {
        Some(code) if answer.status.is_client_error() => ApiError::OAuth(
            OAuthCode::parse(code),
            problem.as_ref().and_then(Problem::message),
        ),
        _ => ApiError::Status {
            status: answer.status.as_u16(),
            problem: problem.map(Box::new),
        },
    }
}

/// Percent-encodes `value` for a form body: unreserved characters stay, every other byte becomes
/// `%XX` (WHATWG `application/x-www-form-urlencoded`, with `%20` for space, which it accepts).
fn form_encode(out: &mut String, value: &str) {
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'*') {
            out.push(char::from(byte));
        } else {
            // Writing to a String cannot fail.
            let _ = write!(out, "%{byte:02X}");
        }
    }
}

/// `projects/<id>/members`, the id percent-encoded so it stays one segment whatever it holds.
fn members_path(project_id: &str) -> String {
    let mut path = String::from("projects/");
    form_encode(&mut path, project_id);
    path.push_str("/members");
    path
}

fn map_reqwest(error: reqwest::Error) -> ApiError {
    if error.is_timeout() {
        ApiError::Timeout
    } else {
        ApiError::Network(error.without_url().to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn form_values_are_percent_encoded() {
        let mut out = String::new();
        form_encode(&mut out, "hgrt_a-b.c*d~e+f=g&h%i j/\u{e4}");
        assert_eq!(out, "hgrt_a-b.c*d%7Ee%2Bf%3Dg%26h%25i%20j%2F%C3%A4");
    }

    #[test]
    fn a_project_id_stays_one_path_segment() {
        assert_eq!(members_path("42"), "projects/42/members");
        assert_eq!(members_path("../me"), "projects/..%2Fme/members");
    }
}
