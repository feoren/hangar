//! Streamed answers over HTTP: the OpenAI-compatible `chat/completions` (server-sent events) of
//! the local servers and OpenRouter, and Ollama's own `/api/chat` (one JSON object per line).
//!
//! Ollama goes its own way for one reason: its OpenAI-compatible route drops the oldest messages of
//! a prompt that does not fit, without a word, and takes no switch against it. `/api/chat` does
//! (`truncate`, `shift`, since 0.12.6), so a note is never cut silently.
//!
//! No redirects; a local server is asked without a proxy. The error text of a provider is read only
//! to tell a prompt that is too long from another refusal, then dropped.

use std::future::Future;
use std::pin::pin;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use zeroize::Zeroizing;

use super::{End, Failure, Message, Role, Run, TICK};
use crate::local_keys::{send_keyed, Keyed};

const CONNECT_TIME: Duration = Duration::from_secs(10);
/// The longest line of a stream; a word is a few hundred bytes.
const MAX_LINE_BYTES: usize = 1024 * 1024;
/// Of an error answer at most this much is read.
const MAX_ERROR_BYTES: usize = 64 * 1024;
/// The answer OpenRouter may write at most. Without it OpenRouter reserves credit for the model's
/// own maximum and refuses small accounts.
pub const OPENROUTER_MAX_TOKENS: u32 = 16_384;

/// Which stream comes back.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wire {
    Openai,
    /// The same with what only OpenRouter knows: account defaults and guardrails.
    Openrouter,
    Ollama,
}

impl Wire {
    /// [`refusal`]; OpenRouter answers 403 for a text its guardrails or moderation block and for a
    /// used-up budget, 401 for a key it does not take.
    fn refusal(self, status: u16, text: &[u8]) -> Failure {
        match (self, status) {
            (Self::Openrouter, 403) => Failure::Rejected,
            _ => refusal(status, text),
        }
    }
}

/// When the key goes along.
pub enum Key {
    /// Only after the server refused the request without one ([`send_keyed`]).
    WhenAsked(Option<Zeroizing<String>>),
    /// With the first request (OpenRouter).
    Always(Zeroizing<String>),
}

#[derive(Serialize)]
struct MessageOut<'a> {
    role: Role,
    content: &'a str,
}

/// A plugin of OpenRouter switched off for one request.
#[derive(Serialize)]
struct Plugin {
    id: &'static str,
    enabled: bool,
}

/// An account can switch these on for every request: the first takes messages out of the middle of
/// a long prompt, the second sends a search made from it to a search engine. Where the account
/// forbids a request to say otherwise ("Prevent overrides"), this changes nothing (ADR 0052).
const PLUGINS_OFF: [Plugin; 2] = [
    Plugin {
        id: "context-compression",
        enabled: false,
    },
    Plugin {
        id: "web",
        enabled: false,
    },
];

#[derive(Serialize)]
struct Body<'a> {
    model: &'a str,
    messages: Vec<MessageOut<'a>>,
    stream: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    truncate: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shift: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    plugins: Option<[Plugin; 2]>,
}

/// The request's body in a wiped buffer.
pub fn body(wire: Wire, model: &str, messages: &[Message]) -> Option<Zeroizing<Vec<u8>>> {
    let refuse = (wire == Wire::Ollama).then_some(false);
    let openrouter = wire == Wire::Openrouter;
    crate::hangar_channel::json_wiped(&Body {
        model,
        messages: messages
            .iter()
            .map(|message| MessageOut {
                role: message.role,
                content: &message.content,
            })
            .collect(),
        stream: true,
        truncate: refuse,
        shift: refuse,
        max_tokens: openrouter.then_some(OPENROUTER_MAX_TOKENS),
        plugins: openrouter.then_some(PLUGINS_OFF),
    })
}

/// A client without redirects. `local`: no proxy, plain HTTP allowed; otherwise HTTPS only.
pub fn client(local: bool) -> Option<reqwest::Client> {
    crate::updates::ensure_crypto_provider();
    let builder = reqwest::Client::builder()
        .user_agent("Hangar")
        .connect_timeout(CONNECT_TIME)
        .redirect(reqwest::redirect::Policy::none());
    if local {
        builder.no_proxy()
    } else {
        builder.https_only(true)
    }
    .build()
    .ok()
}

/// One request of a run.
pub struct Request<'a> {
    pub client: &'a reqwest::Client,
    pub url: &'a str,
    pub key: Key,
    pub wire: Wire,
    pub body: Zeroizing<Vec<u8>>,
}

/// How [`answer`] ended, and whether the server refused the key it got.
pub struct Outcome {
    pub end: End,
    pub key_refused: bool,
}

/// Sends `request` and streams its answer into `run`. Dropping the request closes its connection,
/// which every one of these servers takes as the end of the work.
pub fn answer(request: Request<'_>, run: &Run) -> Outcome {
    let mut key_refused = false;
    let end =
        tauri::async_runtime::block_on(until_stopped(run, stream(request, run, &mut key_refused)));
    Outcome { end, key_refused }
}

/// `work`, dropped as soon as the run must end.
pub(super) async fn until_stopped(run: &Run, work: impl Future<Output = End>) -> End {
    let watch = async {
        loop {
            tokio::time::sleep(TICK).await;
            if let Some(end) = run.stopped() {
                return end;
            }
        }
    };
    futures_util::future::select(pin!(work), pin!(watch))
        .await
        .factor_first()
        .0
}

async fn stream(request: Request<'_>, run: &Run, key_refused: &mut bool) -> End {
    let stall = run.limits().stall;
    let build = || {
        request
            .client
            .post(request.url)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(request.body.to_vec())
    };
    let sent = async {
        match &request.key {
            Key::WhenAsked(key) => {
                let sent = send_keyed(build, key.as_ref().map(|key| key.as_str())).await;
                *key_refused = matches!(sent, Keyed::Refused) && key.is_some();
                sent
            }
            Key::Always(key) => match build().bearer_auth(key.as_str()).send().await {
                Ok(response) => Keyed::Response(response),
                Err(_) => Keyed::Failed,
            },
        }
    };
    let mut response = match tokio::time::timeout(stall, sent).await {
        Err(_) => return End::Failed(Failure::TimedOut),
        Ok(Keyed::Failed) => return End::Failed(Failure::Unreachable),
        Ok(Keyed::Refused) => return End::Failed(Failure::SignIn),
        Ok(Keyed::Response(response)) => response,
    };
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        let text = start_of(&mut response, MAX_ERROR_BYTES, stall.min(CONNECT_TIME)).await;
        return End::Failed(request.wire.refusal(status, &text));
    }
    let mut lines = Lines::default();
    loop {
        let chunk = match tokio::time::timeout(stall, response.chunk()).await {
            Err(_) => return End::Failed(Failure::TimedOut),
            Ok(Err(_)) => return End::Failed(Failure::Provider),
            Ok(Ok(chunk)) => chunk,
        };
        // Lines without text never reach `Run::push`, which looks too.
        if let Some(end) = run.stopped() {
            return end;
        }
        let last = chunk.is_none();
        match &chunk {
            Some(bytes) => lines.add(bytes),
            // A last line without its line break.
            None => lines.add(b"\n"),
        }
        while let Some(line) = lines.next() {
            let end = match request.wire {
                Wire::Openai | Wire::Openrouter => openai_line(&line, request.wire, run),
                Wire::Ollama => ollama_line(&line, run),
            };
            if let Some(end) = end {
                return end;
            }
        }
        // A line without end, or an answer that broke off before it said it was done.
        if last || lines.too_long() {
            return End::Failed(Failure::Provider);
        }
    }
}

/// At most the first `max` bytes of an answer, read within `limit`.
pub(super) async fn start_of(
    response: &mut reqwest::Response,
    max: usize,
    limit: Duration,
) -> Zeroizing<Vec<u8>> {
    let mut text = Zeroizing::new(Vec::with_capacity(max));
    let read = async {
        while let Ok(Some(chunk)) = response.chunk().await {
            let room = max - text.len();
            text.extend_from_slice(&chunk[..chunk.len().min(room)]);
            if text.len() == max {
                break;
            }
        }
    };
    let _ = tokio::time::timeout(limit, read).await;
    text
}

/// What an answer other than 2xx means. `text` is only searched, never kept.
pub fn refusal(status: u16, text: &[u8]) -> Failure {
    match status {
        401 | 403 => Failure::SignIn,
        402 => Failure::NoCredit,
        413 => Failure::TooLong,
        429 => Failure::RateLimited,
        _ if about_context(text) => Failure::TooLong,
        408 | 504 => Failure::TimedOut,
        500.. => Failure::Provider,
        _ => Failure::Rejected,
    }
}

/// The servers word it differently (`context_length_exceeded`, `exceed_context_size_error`, "longer
/// than the context length", "context overflow"), always with the context and what is wrong with it.
fn about_context(text: &[u8]) -> bool {
    let text = Zeroizing::new(String::from_utf8_lossy(text).to_ascii_lowercase());
    text.contains("context")
        && ["length", "size", "exceed", "overflow", "window"]
            .iter()
            .any(|word| text.contains(word))
}

/// An error inside a stream, by its number where it has one.
fn stream_error(error: &Value, code: Option<&Value>, wire: Wire) -> End {
    let status = code
        .or_else(|| error.get("code"))
        .and_then(Value::as_u64)
        .and_then(|code| u16::try_from(code).ok())
        .filter(|code| (400..600).contains(code))
        .unwrap_or(500);
    let text = Zeroizing::new(error.to_string());
    End::Failed(wire.refusal(status, text.as_bytes()))
}

/// One line of an OpenAI-compatible stream; `Some` when the answer is over. Comments, event names
/// and a model's separate thinking are skipped.
fn openai_line(line: &[u8], wire: Wire, run: &Run) -> Option<End> {
    let data = line.strip_prefix(b"data:")?.trim_ascii();
    if data == b"[DONE]" {
        return Some(End::Finished);
    }
    let Ok(chunk) = serde_json::from_slice::<Value>(data) else {
        return Some(End::Failed(Failure::Provider));
    };
    if let Some(error) = chunk.get("error").filter(|error| !error.is_null()) {
        return Some(stream_error(error, None, wire));
    }
    let choice = chunk.get("choices")?.get(0)?;
    let text = choice.get("delta").and_then(|delta| delta.get("content"));
    if let Some(Err(end)) = text.and_then(Value::as_str).map(|text| run.push(text)) {
        return Some(end);
    }
    match choice.get("finish_reason")?.as_str()? {
        "length" => Some(End::Length),
        "content_filter" => Some(End::Failed(Failure::Rejected)),
        "error" => Some(End::Failed(Failure::Provider)),
        _ => Some(End::Finished),
    }
}

/// One line of Ollama's `/api/chat`.
fn ollama_line(line: &[u8], run: &Run) -> Option<End> {
    if line.trim_ascii().is_empty() {
        return None;
    }
    let Ok(chunk) = serde_json::from_slice::<Value>(line) else {
        return Some(End::Failed(Failure::Provider));
    };
    if let Some(error) = chunk.get("error").filter(|error| !error.is_null()) {
        return Some(stream_error(error, chunk.get("status"), Wire::Ollama));
    }
    let text = chunk.get("message").and_then(|m| m.get("content"));
    if let Some(Err(end)) = text.and_then(Value::as_str).map(|text| run.push(text)) {
        return Some(end);
    }
    if chunk.get("done").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    match chunk.get("done_reason").and_then(Value::as_str) {
        Some("length") => Some(End::Length),
        _ => Some(End::Finished),
    }
}

/// Cuts a stream into lines, whatever pieces it arrives in.
#[derive(Default)]
struct Lines {
    held: Zeroizing<Vec<u8>>,
    read: usize,
}

impl Lines {
    fn add(&mut self, bytes: &[u8]) {
        self.held.drain(..self.read);
        self.read = 0;
        self.held.extend_from_slice(bytes);
    }

    fn next(&mut self) -> Option<Zeroizing<Vec<u8>>> {
        let rest = &self.held[self.read..];
        let length = rest.iter().position(|byte| *byte == b'\n')?;
        let line = Zeroizing::new(rest[..length].trim_ascii_end().to_vec());
        self.read += length + 1;
        Some(line)
    }

    fn too_long(&self) -> bool {
        self.held.len() - self.read > MAX_LINE_BYTES
    }
}
