//! The gallery's endpoints (ADR 0049) on top of [`AccountApi::raw`]: one function per endpoint,
//! each reading the website's answer and its error codes into a [`GalleryError`].
//!
//! Every function answers `Result<Result<T, GalleryError>, ApiError>`: the outer error is the
//! transport (network, timeout, a refused token: the token refresh of the account service acts on
//! it), the inner one what the website said. [`settle`] joins the two for calls without a token.

use reqwest::Method;
use serde::Serialize;
use serde_json::Value as Json;

use crate::account::{self, AccountError};
use crate::account_api::{AccountApi, ApiError, RawAnswer};
use crate::gallery::{self, Entry, GalleryError, Mine, Page, Query, Status};

/// What the website answers to a submission.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Submitted {
    pub id: String,
    pub status: Status,
}

/// `Ok(Ok(value))` and the two failures as one result, for calls that carry no token.
pub fn settle<T>(answer: Result<Result<T, GalleryError>, ApiError>) -> Result<T, GalleryError> {
    answer.map_err(from_transport)?
}

/// A transport failure as the person sees it.
pub fn from_transport(error: ApiError) -> GalleryError {
    GalleryError::from(AccountError::from(error))
}

/// The same for the result of an authorized call (`AccountService::with_access`).
pub fn settle_access<T>(
    answer: Result<Result<T, GalleryError>, AccountError>,
) -> Result<T, GalleryError> {
    answer.map_err(GalleryError::from)?
}

fn problem_json(raw: &RawAnswer) -> Option<serde_json::Map<String, Json>> {
    match serde_json::from_slice::<Json>(&raw.body).ok()? {
        Json::Object(object) => Some(object),
        _ => None,
    }
}

/// A short list of plain names (`kinds`, `problems`): ASCII letters, digits and `_`, cleaned so
/// the server cannot put text of its own into the window.
fn names(object: &serde_json::Map<String, Json>, key: &str) -> Vec<String> {
    object
        .get(key)
        .and_then(Json::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Json::as_str)
                .filter(|item| {
                    !item.is_empty()
                        && item.len() <= 32
                        && item.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                })
                .take(16)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// The error a failed (non-2xx) answer stands for. A 404 without the code `entry_not_found` is an
/// unknown path: the server has no gallery.
pub fn answer_error(raw: &RawAnswer) -> GalleryError {
    let object = problem_json(raw).unwrap_or_default();
    let text = |key: &str| {
        object
            .get(key)
            .and_then(Json::as_str)
            .map(account::clean_text)
            .filter(|text| !text.is_empty())
    };
    let code = text("code");
    match (raw.status, code.as_deref()) {
        (404, Some("entry_not_found")) => GalleryError::EntryNotFound,
        (404, _) => GalleryError::Unavailable,
        (429, _) => GalleryError::RateLimited(raw.retry_after),
        (400, Some("invalid_request")) => GalleryError::InvalidRequest(text("field")),
        (413, _) => GalleryError::TooLarge,
        (422, Some("secret_found")) => GalleryError::SecretFound(names(&object, "kinds")),
        (422, Some("home_path")) => GalleryError::HomePath,
        (422, Some("invalid_content")) => GalleryError::InvalidContent(names(&object, "problems")),
        _ => GalleryError::Server(text("detail").or_else(|| text("title"))),
    }
}

fn entry_path(id: &str, suffix: &str) -> Result<String, GalleryError> {
    if !gallery::valid_id(id) {
        return Err(GalleryError::EntryNotFound);
    }
    Ok(format!("gallery/{id}{suffix}"))
}

fn expect(raw: &RawAnswer, statuses: &[u16]) -> Result<(), GalleryError> {
    if statuses.contains(&raw.status) {
        Ok(())
    } else {
        Err(answer_error(raw))
    }
}

/// `GET /gallery`: one page of approved entries, without a token.
pub async fn list(api: &AccountApi, query: &Query) -> Result<Result<Page, GalleryError>, ApiError> {
    let pairs = query.pairs();
    let pairs: Vec<(&str, &str)> = pairs
        .iter()
        .map(|(key, value)| (*key, value.as_str()))
        .collect();
    let raw = api.raw(Method::GET, "gallery", &pairs, None, None).await?;
    Ok(expect(&raw, &[200]).and_then(|()| Page::parse(&raw.body).ok_or(GalleryError::BadResponse)))
}

/// `GET /gallery/{id}`: the entry with its content, without a token.
pub async fn detail(api: &AccountApi, id: &str) -> Result<Result<Entry, GalleryError>, ApiError> {
    let path = match entry_path(id, "") {
        Ok(path) => path,
        Err(error) => return Ok(Err(error)),
    };
    let raw = api.raw(Method::GET, &path, &[], None, None).await?;
    Ok(
        expect(&raw, &[200])
            .and_then(|()| Entry::parse(&raw.body).ok_or(GalleryError::BadResponse)),
    )
}

/// `POST /gallery/{id}/install`: counts a download; the answer does not matter to the person.
pub async fn count_install(
    api: &AccountApi,
    id: &str,
) -> Result<Result<(), GalleryError>, ApiError> {
    let path = match entry_path(id, "/install") {
        Ok(path) => path,
        Err(error) => return Ok(Err(error)),
    };
    let raw = api.raw(Method::POST, &path, &[], None, None).await?;
    Ok(expect(&raw, &[200, 204]))
}

/// `POST /gallery`: submits an entry (the body comes from [`gallery::Meta::body`]).
pub async fn submit(
    api: &AccountApi,
    token: &str,
    body: &Json,
) -> Result<Result<Submitted, GalleryError>, ApiError> {
    let raw = api
        .raw(
            Method::POST,
            "gallery",
            &[],
            Some(token),
            Some(body.clone()),
        )
        .await?;
    Ok(expect(&raw, &[201, 200]).and_then(|()| {
        let value: Json =
            serde_json::from_slice(&raw.body).map_err(|_| GalleryError::BadResponse)?;
        let id = value
            .get("id")
            .and_then(Json::as_str)
            .filter(|id| gallery::valid_id(id))
            .ok_or(GalleryError::BadResponse)?;
        let status = match value.get("status").and_then(Json::as_str) {
            Some("approved") => Status::Approved,
            _ => Status::Pending,
        };
        Ok(Submitted {
            id: id.to_owned(),
            status,
        })
    }))
}

/// `GET /gallery/mine`: the person's own entries.
pub async fn mine(
    api: &AccountApi,
    token: &str,
) -> Result<Result<Vec<Mine>, GalleryError>, ApiError> {
    let raw = api
        .raw(Method::GET, "gallery/mine", &[], Some(token), None)
        .await?;
    Ok(expect(&raw, &[200])
        .and_then(|()| Mine::parse_list(&raw.body).ok_or(GalleryError::BadResponse)))
}

/// `DELETE /gallery/{id}`: one of the person's own entries.
pub async fn delete(
    api: &AccountApi,
    token: &str,
    id: &str,
) -> Result<Result<(), GalleryError>, ApiError> {
    let path = match entry_path(id, "") {
        Ok(path) => path,
        Err(error) => return Ok(Err(error)),
    };
    let raw = api
        .raw(Method::DELETE, &path, &[], Some(token), None)
        .await?;
    Ok(expect(&raw, &[204, 200]))
}

/// `POST /gallery/{id}/report`: reports an entry with a reason (checked by
/// [`gallery::report_reason`]).
pub async fn report(
    api: &AccountApi,
    token: &str,
    id: &str,
    reason: &str,
) -> Result<Result<(), GalleryError>, ApiError> {
    let path = match entry_path(id, "/report") {
        Ok(path) => path,
        Err(error) => return Ok(Err(error)),
    };
    let body = serde_json::json!({ "reason": reason });
    let raw = api
        .raw(Method::POST, &path, &[], Some(token), Some(body))
        .await?;
    Ok(expect(&raw, &[204, 200]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(status: u16, body: &str, retry_after: Option<u64>) -> RawAnswer {
        RawAnswer {
            status,
            body: body.as_bytes().to_vec(),
            retry_after,
        }
    }

    #[test]
    fn every_documented_code_becomes_its_error() {
        let cases = [
            (
                answer(400, r#"{"code":"invalid_request","field":"tags"}"#, None),
                GalleryError::InvalidRequest(Some("tags".to_owned())),
            ),
            (
                answer(413, r#"{"code":"too_large"}"#, None),
                GalleryError::TooLarge,
            ),
            (
                answer(
                    422,
                    r#"{"code":"secret_found","kinds":["githubToken","x y"]}"#,
                    None,
                ),
                GalleryError::SecretFound(vec!["githubToken".to_owned()]),
            ),
            (
                answer(422, r#"{"code":"home_path"}"#, None),
                GalleryError::HomePath,
            ),
            (
                answer(
                    422,
                    r#"{"code":"invalid_content","problems":["shape","encoding"]}"#,
                    None,
                ),
                GalleryError::InvalidContent(vec!["shape".to_owned(), "encoding".to_owned()]),
            ),
            (
                answer(404, r#"{"code":"entry_not_found"}"#, None),
                GalleryError::EntryNotFound,
            ),
            (answer(404, "", None), GalleryError::Unavailable),
            (
                answer(404, r#"{"code":"not_found"}"#, None),
                GalleryError::Unavailable,
            ),
            (
                answer(429, r#"{"code":"rate_limited"}"#, Some(86_400)),
                GalleryError::RateLimited(Some(86_400)),
            ),
            (
                answer(503, r#"{"detail":"later"}"#, None),
                GalleryError::Server(Some("later".to_owned())),
            ),
        ];
        for (raw, expected) in cases {
            assert_eq!(answer_error(&raw), expected, "{}", raw.status);
        }
    }

    #[test]
    fn an_id_that_is_no_id_never_reaches_a_path() {
        for bad in [
            "",
            "../me",
            "ABC123DEF456",
            "abc123def45",
            "abc123def4567",
            "mine",
        ] {
            assert_eq!(
                entry_path(bad, ""),
                Err(GalleryError::EntryNotFound),
                "{bad}"
            );
        }
        assert_eq!(
            entry_path("abc123def456", "/report").as_deref(),
            Ok("gallery/abc123def456/report")
        );
    }
}
