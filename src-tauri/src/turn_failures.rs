//! Turns of Claude Code that ended on an API error, as its `StopFailure` notice hook reports
//! them (ADR 0016): the session shows a short notice with the kind of error until the next prompt
//! or until the person closes it. Pure: `gate.rs` reads the hook's fields into a [`TurnFailure`],
//! `gate_service.rs` keeps one per session and the window reads them; nothing here talks to the
//! network or the window.
//!
//! Measured with Claude Code 2.1.337 against a server that answers HTTP 500 or 400
//! (docs/wiki/pages/sources/claude-stopfailure-measurement.md): `error` is `server_error` or
//! `unknown`, `error_details` is absent, and `last_assistant_message` holds Claude Code's line
//! "API Error: <status> <server body>" with the server's own words. Those words are the only
//! text kept: cleaned, cut to [`MAX_DETAIL_CHARS`], in memory only, shown in the main window and
//! never logged or sent anywhere.

use std::borrow::Cow;
use std::collections::BTreeMap;

use serde::Serialize;

use crate::gate::NoticeBody;
use crate::session::SessionId;

/// Longest server text kept for the notice, in characters.
pub const MAX_DETAIL_CHARS: usize = 300;

/// The `error` field of `StopFailure`: what kind of API error ended the turn, as the hooks
/// reference lists them. A value Hangar does not know reads as [`FailureKind::Unknown`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureKind {
    RateLimit,
    AuthenticationFailed,
    OauthOrgNotAllowed,
    AccountOnHold,
    BillingError,
    InvalidRequest,
    ModelNotFound,
    ServerError,
    MaxOutputTokens,
    CloudCredentialError,
    Unknown,
}

impl FailureKind {
    pub fn parse(value: Option<&str>) -> Self {
        match value.unwrap_or_default() {
            "rate_limit" => Self::RateLimit,
            "authentication_failed" => Self::AuthenticationFailed,
            "oauth_org_not_allowed" => Self::OauthOrgNotAllowed,
            "account_on_hold" => Self::AccountOnHold,
            "billing_error" => Self::BillingError,
            "invalid_request" => Self::InvalidRequest,
            "model_not_found" => Self::ModelNotFound,
            "server_error" => Self::ServerError,
            "max_output_tokens" => Self::MaxOutputTokens,
            "cloud_credential_error" => Self::CloudCredentialError,
            _ => Self::Unknown,
        }
    }
}

/// One turn that ended on an API error.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnFailure {
    pub kind: FailureKind,
    /// The server's own words, cleaned and cut ([`clean_detail`]); `None` when the hook named
    /// none.
    pub detail: Option<String>,
    /// The model's chat template in a local server refused the request (LM Studio: "Error
    /// rendering prompt with jinja template", "System message must be at the beginning"): the
    /// same request fails again, so trying again does not help.
    pub template: bool,
}

impl TurnFailure {
    /// Builds the failure from the hook's `error`, `last_assistant_message` and `error_details`.
    /// The template case is looked for in the whole text, before it is cut.
    pub fn from_hook(error: Option<&str>, message: Option<&str>, details: Option<&str>) -> Self {
        let words = message.map(server_words).or(details.map(Cow::Borrowed));
        let words = words.as_deref();
        let template = [words, details]
            .into_iter()
            .flatten()
            .any(is_template_error);
        Self {
            kind: FailureKind::parse(error),
            detail: words.and_then(clean_detail),
            template,
        }
    }
}

/// The server's words inside Claude Code's error line "API Error: <status> <body>": a JSON body's
/// message (`error` as text, `error.message` or `message`), else the text after the status. Any
/// other line comes back whole.
pub fn server_words(message: &str) -> Cow<'_, str> {
    let Some(rest) = message.trim_start().strip_prefix("API Error:") else {
        return Cow::Borrowed(message);
    };
    let rest = rest
        .trim_start()
        .trim_start_matches(|c: char| c.is_ascii_digit())
        .trim_start();
    if rest.starts_with('{') {
        // Only the first JSON value: Claude Code's own advice follows the body.
        let mut values = serde_json::Deserializer::from_str(rest).into_iter::<serde_json::Value>();
        if let Some(Ok(body)) = values.next() {
            if let Some(text) = json_message(&body) {
                return Cow::Owned(text.to_owned());
            }
        }
    }
    Cow::Borrowed(if rest.is_empty() { message } else { rest })
}

/// The message of a JSON error body as servers write it: `{"error": "..."}` (LM Studio),
/// `{"error": {"message": "..."}}` (Anthropic, OpenAI) or `{"message": "..."}`.
fn json_message(body: &serde_json::Value) -> Option<&str> {
    match &body["error"] {
        serde_json::Value::String(text) => Some(text),
        error => error["message"]
            .as_str()
            .or_else(|| body["message"].as_str()),
    }
}

/// Whether the text is a local server's chat template refusing the request.
pub fn is_template_error(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.contains("jinja template") || lower.contains("must be at the beginning")
}

/// The text as the notice shows it: without control and invisible characters (they could hide or
/// reorder what is shown), runs of white space as one space, cut to [`MAX_DETAIL_CHARS`] with an
/// ellipsis. `None` when nothing visible is left.
pub fn clean_detail(text: &str) -> Option<String> {
    let visible = crate::text::without_invisible(text);
    let mut out = String::new();
    let mut count = 0;
    let mut space = false;
    for c in visible.chars() {
        if crate::text::is_title_control(c) || c.is_whitespace() {
            space = !out.is_empty();
            continue;
        }
        if count + usize::from(space) >= MAX_DETAIL_CHARS {
            out.push('…');
            return Some(out);
        }
        if space {
            out.push(' ');
            count += 1;
            space = false;
        }
        out.push(c);
        count += 1;
    }
    (!out.is_empty()).then_some(out)
}

/// What one notice says about the session's failure notice.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FailureNotice {
    /// The turn ended on an API error.
    Failed(TurnFailure),
    /// A new prompt (`UserPromptSubmit`), a turn that ended well (`Stop`) or the end of the
    /// session (`SessionEnd`): the notice goes.
    Cleared,
}

/// What a notice on the clear route means for the failure notice; `None` changes nothing. Only
/// the main agent's events count: a sub-agent's turn is not the session's.
pub fn failure_notice(body: &NoticeBody, asks: bool) -> Option<FailureNotice> {
    if asks || body.sub_agent {
        return None;
    }
    match body.event.as_deref()? {
        "StopFailure" => Some(FailureNotice::Failed(body.failure.clone().unwrap_or(
            TurnFailure {
                kind: FailureKind::Unknown,
                detail: None,
                template: false,
            },
        ))),
        "UserPromptSubmit" | "Stop" | "SessionEnd" => Some(FailureNotice::Cleared),
        _ => None,
    }
}

/// A session's failure as the window reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionFailure {
    pub id: SessionId,
    #[serde(flatten)]
    pub failure: TurnFailure,
}

/// The newest failed turn of each session, until its next prompt or the person closes it.
#[derive(Debug, Default)]
pub struct TurnFailures {
    by_session: BTreeMap<SessionId, TurnFailure>,
}

impl TurnFailures {
    /// Applies one notice of `session`; `true` when what the window shows changed.
    pub fn apply(&mut self, session: SessionId, notice: FailureNotice) -> bool {
        match notice {
            FailureNotice::Failed(failure) => {
                self.by_session.insert(session, failure.clone()) != Some(failure)
            }
            FailureNotice::Cleared => self.by_session.remove(&session).is_some(),
        }
    }

    /// The person closed the notice, or the session's process ended; `true` when one stood.
    pub fn clear(&mut self, session: SessionId) -> bool {
        self.by_session.remove(&session).is_some()
    }

    /// Every standing failure, by session id.
    pub fn all(&self) -> Vec<SessionFailure> {
        self.by_session
            .iter()
            .map(|(&id, failure)| SessionFailure {
                id,
                failure: failure.clone(),
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Claude Code's line for LM Studio's broken template, as measured (HTTP 500, JSON body,
    /// Claude Code's own advice after it).
    const MEASURED_500: &str = "API Error: 500 {\"error\":\"Error rendering prompt with jinja template: \\\"Error: System message must be at the beginning.\\\". This is usually an issue with the model's prompt template.\"}. This is a server-side issue, usually temporary. If it persists, check your inference gateway (127.0.0.1:47811).";
    /// The same server text as HTTP 400 in Anthropic's error shape, as measured.
    const MEASURED_400: &str = "API Error: 400 Error rendering prompt with jinja template: \"Error: System message must be at the beginning.\". This is usually an issue with the model's prompt template.";

    fn event(name: &str) -> NoticeBody {
        NoticeBody {
            event: Some(name.to_owned()),
            ..NoticeBody::default()
        }
    }

    fn failure(kind: FailureKind) -> TurnFailure {
        TurnFailure {
            kind,
            detail: None,
            template: false,
        }
    }

    #[test]
    fn every_documented_error_kind_is_known_and_others_are_unknown() {
        for (text, kind) in [
            ("rate_limit", FailureKind::RateLimit),
            ("authentication_failed", FailureKind::AuthenticationFailed),
            ("oauth_org_not_allowed", FailureKind::OauthOrgNotAllowed),
            ("account_on_hold", FailureKind::AccountOnHold),
            ("billing_error", FailureKind::BillingError),
            ("invalid_request", FailureKind::InvalidRequest),
            ("model_not_found", FailureKind::ModelNotFound),
            ("server_error", FailureKind::ServerError),
            ("max_output_tokens", FailureKind::MaxOutputTokens),
            ("cloud_credential_error", FailureKind::CloudCredentialError),
            ("unknown", FailureKind::Unknown),
        ] {
            assert_eq!(FailureKind::parse(Some(text)), kind, "{text}");
            // The window gets the same name back.
            assert_eq!(serde_json::to_value(kind).unwrap(), serde_json::json!(text));
        }
        for text in [None, Some(""), Some("Server_Error"), Some("something_new")] {
            assert_eq!(FailureKind::parse(text), FailureKind::Unknown, "{text:?}");
        }
    }

    #[test]
    fn the_servers_words_come_out_of_claude_codes_error_line() {
        assert_eq!(
            server_words(MEASURED_500),
            "Error rendering prompt with jinja template: \"Error: System message must be at the beginning.\". This is usually an issue with the model's prompt template."
        );
        assert_eq!(
            server_words(MEASURED_400),
            "Error rendering prompt with jinja template: \"Error: System message must be at the beginning.\". This is usually an issue with the model's prompt template."
        );
        // Anthropic's and OpenAI's shapes and a bare message.
        for (line, words) in [
            (
                r#"API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#,
                "Overloaded",
            ),
            (r#"API Error: 503 {"message":"busy"}"#, "busy"),
            ("API Error: 502 Bad Gateway", "Bad Gateway"),
            // A JSON body without a message, a broken one: the text after the status.
            (r#"API Error: 500 {"code":7}"#, r#"{"code":7}"#),
            (r#"API Error: 500 {"error":"#, r#"{"error":"#),
            // Nothing after the status, or another line: the whole line.
            ("API Error: 500", "API Error: 500"),
            ("Request timed out.", "Request timed out."),
        ] {
            assert_eq!(server_words(line), words, "{line}");
        }
    }

    #[test]
    fn the_template_case_is_recognised_in_any_case() {
        assert!(is_template_error(MEASURED_500));
        assert!(is_template_error("System message MUST be at the beginning"));
        assert!(is_template_error(
            "Error rendering prompt with Jinja template"
        ));
        for text in [
            "Overloaded",
            "template not found",
            "jinja",
            "at the beginning",
        ] {
            assert!(!is_template_error(text), "{text}");
        }
    }

    #[test]
    fn the_detail_is_cleaned_and_cut() {
        assert_eq!(
            clean_detail("  a\r\n\tb\u{1b}[31m  c \u{202E}d\u{200B}e\u{0007}  ").as_deref(),
            Some("a b [31m c de")
        );
        assert_eq!(clean_detail(" \u{0000}\u{2028} \u{200F}"), None);
        let long = "x".repeat(MAX_DETAIL_CHARS + 50);
        let cut = clean_detail(&long).unwrap();
        assert_eq!(cut.chars().count(), MAX_DETAIL_CHARS + 1);
        assert!(cut.ends_with('…'));
        // Exactly at the limit nothing is cut; multi-byte characters count as one.
        let full = "ü".repeat(MAX_DETAIL_CHARS);
        assert_eq!(clean_detail(&full).as_deref(), Some(full.as_str()));
        // A space at the cut is not kept before the ellipsis.
        let spaced = format!("{} y", "x".repeat(MAX_DETAIL_CHARS - 1));
        assert_eq!(
            clean_detail(&spaced).unwrap(),
            format!("{}…", "x".repeat(MAX_DETAIL_CHARS - 1))
        );
    }

    #[test]
    fn a_failure_is_built_from_the_hooks_fields() {
        let measured = TurnFailure::from_hook(Some("server_error"), Some(MEASURED_400), None);
        assert_eq!(measured.kind, FailureKind::ServerError);
        assert!(measured.template);
        assert!(measured
            .detail
            .as_deref()
            .unwrap()
            .starts_with("Error rendering prompt with jinja template"));
        // `error_details` stands in when no message came, and is looked at for the template.
        let details =
            TurnFailure::from_hook(Some("rate_limit"), None, Some("429 Too Many Requests"));
        assert_eq!(details.detail.as_deref(), Some("429 Too Many Requests"));
        assert!(!details.template);
        assert!(
            TurnFailure::from_hook(None, Some("API Error: 500 x"), Some("jinja template")).template
        );
        // The template words beyond the cut still count.
        let late = format!(
            "{} must be at the beginning",
            "x".repeat(MAX_DETAIL_CHARS * 2)
        );
        let late = TurnFailure::from_hook(Some("unknown"), Some(&late), None);
        assert!(late.template);
        assert!(!late.detail.unwrap().contains("beginning"));
        assert_eq!(
            TurnFailure::from_hook(None, None, None),
            failure(FailureKind::Unknown)
        );
    }

    #[test]
    fn stop_failure_sets_the_notice_and_the_next_prompt_clears_it() {
        let body = NoticeBody {
            failure: Some(failure(FailureKind::RateLimit)),
            ..event("StopFailure")
        };
        assert_eq!(
            failure_notice(&body, false),
            Some(FailureNotice::Failed(failure(FailureKind::RateLimit)))
        );
        // A StopFailure whose fields could not be read still shows the general notice.
        assert_eq!(
            failure_notice(&event("StopFailure"), false),
            Some(FailureNotice::Failed(failure(FailureKind::Unknown)))
        );
        for name in ["UserPromptSubmit", "Stop", "SessionEnd"] {
            assert_eq!(
                failure_notice(&event(name), false),
                Some(FailureNotice::Cleared),
                "{name}"
            );
        }
        for name in ["PreToolUse", "PostToolUse", "Notification", "SubagentStop"] {
            assert_eq!(failure_notice(&event(name), false), None, "{name}");
        }
        // Neither the asks route nor a sub-agent's event touches it.
        assert_eq!(failure_notice(&body, true), None);
        let sub = NoticeBody {
            sub_agent: true,
            ..body
        };
        assert_eq!(failure_notice(&sub, false), None);
    }

    #[test]
    fn each_session_keeps_its_newest_failure_until_cleared() {
        let mut failures = TurnFailures::default();
        let rate = FailureNotice::Failed(failure(FailureKind::RateLimit));
        assert!(failures.apply(4, rate.clone()));
        // The same again changes nothing to show; another kind does.
        assert!(!failures.apply(4, rate));
        assert!(failures.apply(4, FailureNotice::Failed(failure(FailureKind::ServerError))));
        assert!(failures.apply(2, FailureNotice::Failed(failure(FailureKind::Unknown))));
        let all = failures.all();
        assert_eq!(
            all.iter()
                .map(|f| (f.id, f.failure.kind))
                .collect::<Vec<_>>(),
            [(2, FailureKind::Unknown), (4, FailureKind::ServerError)]
        );
        assert_eq!(
            serde_json::to_value(&all[1]).unwrap(),
            serde_json::json!({ "id": 4, "kind": "server_error", "detail": null, "template": false })
        );
        assert!(failures.apply(4, FailureNotice::Cleared));
        assert!(!failures.apply(4, FailureNotice::Cleared));
        assert!(failures.clear(2));
        assert!(!failures.clear(2));
        assert!(failures.all().is_empty());
    }
}
