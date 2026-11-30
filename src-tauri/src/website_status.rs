//! Whether Hangar's website answers, for the status dot on the website pill in the top bar.
//!
//! One request to exactly [`WEBSITE`]: `HEAD`, and `GET` only when the server refuses `HEAD` with
//! 405. Any 2xx or 3xx answer counts as up (the site may redirect to a language page, which Hangar
//! does not follow); a timeout, no connection (name, refused, TLS) and every 4xx or 5xx count as
//! down. The address is fixed here and never comes from the window. No cookies (reqwest keeps
//! none without its cookie feature), no token, no account data and no version: only the plain
//! user agent `Hangar`, as the opt-in statistics send it, so the site's access log cannot count
//! versions from a check that runs without asking. The body is never read.

use std::time::Duration;

use reqwest::{Method, StatusCode, Url};
use serde::Serialize;

/// The one address this module ever asks.
pub const WEBSITE: &str = "https://hangar.feoren.com/";
/// A website that answers at all does so well within this.
pub const TIMEOUT: Duration = Duration::from_secs(8);

/// What the window shows: a green dot for `Up`, a grey one for `Down`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WebsiteStatus {
    Up,
    Down,
}

/// Why no HTTP status came back; every one of them means down.
#[derive(Debug, thiserror::Error)]
pub enum ProbeError {
    #[error("the website address is invalid")]
    Address,
    #[error("could not build the HTTP client")]
    Client(#[source] reqwest::Error),
    #[error("the website did not answer in time")]
    Timeout,
    #[error("no connection to the website")]
    Connect(#[source] reqwest::Error),
}

/// Up for any 2xx or 3xx answer, down for everything else.
pub fn classify(answer: Result<StatusCode, ProbeError>) -> WebsiteStatus {
    match answer {
        Ok(status) if status.is_success() || status.is_redirection() => WebsiteStatus::Up,
        Ok(_) | Err(_) => WebsiteStatus::Down,
    }
}

/// Asks [`WEBSITE`] within `limit`.
pub async fn check(limit: Duration) -> WebsiteStatus {
    let answer = match Url::parse(WEBSITE) {
        Ok(url) => probe(&url, limit).await,
        Err(_) => Err(ProbeError::Address),
    };
    classify(answer)
}

/// The status `url` answers with: `HEAD`, then `GET` only after a 405. Taking the address as a
/// parameter is the seam the tests use to ask a server on 127.0.0.1; [`check`] passes the fixed
/// one.
async fn probe(url: &Url, limit: Duration) -> Result<StatusCode, ProbeError> {
    let client = client(url, limit)?;
    let status = send(&client, Method::HEAD, url).await?;
    if status == StatusCode::METHOD_NOT_ALLOWED {
        return send(&client, Method::GET, url).await;
    }
    Ok(status)
}

/// Only the status line and headers are awaited; dropping the response closes the connection
/// without reading the body.
async fn send(
    client: &reqwest::Client,
    method: Method,
    url: &Url,
) -> Result<StatusCode, ProbeError> {
    let response = client
        .request(method, url.clone())
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                ProbeError::Timeout
            } else {
                ProbeError::Connect(error)
            }
        })?;
    Ok(response.status())
}

/// No redirects, https only for an https address, the platform's TLS like the other clients; a
/// loopback address (tests only) bypasses any system proxy.
fn client(url: &Url, limit: Duration) -> Result<reqwest::Client, ProbeError> {
    crate::updates::ensure_crypto_provider();
    let loopback = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    let mut builder = reqwest::Client::builder()
        .user_agent("Hangar")
        .timeout(limit)
        .connect_timeout(limit)
        .https_only(url.scheme() == "https")
        .redirect(reqwest::redirect::Policy::none());
    if loopback {
        builder = builder.no_proxy();
    }
    builder.build().map_err(ProbeError::Client)
}

#[cfg(test)]
mod tests {
    use std::io::{Read as _, Write as _};
    use std::net::{TcpListener, TcpStream};
    use std::sync::mpsc;
    use std::thread;

    use super::*;

    const LIMIT: Duration = Duration::from_millis(500);

    fn block<T>(future: impl std::future::Future<Output = T>) -> T {
        tauri::async_runtime::block_on(future)
    }

    /// A server on 127.0.0.1 that answers one request per entry of `replies` (`None`: never
    /// answers) and reports each request line it read.
    fn serve(replies: Vec<Option<&'static str>>) -> (Url, mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (sent, seen) = mpsc::channel();
        thread::spawn(move || {
            for reply in replies {
                let Ok((mut stream, _)) = listener.accept() else {
                    return;
                };
                let request = read_request(&mut stream);
                let _ = sent.send(request);
                match reply {
                    Some(status) => {
                        let _ = stream.write_all(
                            format!(
                                "HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                            )
                            .as_bytes(),
                        );
                    }
                    None => thread::sleep(Duration::from_secs(2)),
                }
            }
        });
        let url = Url::parse(&format!("http://127.0.0.1:{port}/")).unwrap();
        (url, seen)
    }

    fn read_request(stream: &mut TcpStream) -> String {
        let mut request = Vec::new();
        let mut byte = [0u8; 1];
        while !request.ends_with(b"\r\n\r\n") {
            match stream.read(&mut byte) {
                Ok(1) => request.push(byte[0]),
                _ => break,
            }
        }
        String::from_utf8_lossy(&request).into_owned()
    }

    fn status_at(url: &Url) -> WebsiteStatus {
        classify(block(probe(url, LIMIT)))
    }

    #[test]
    fn success_and_redirects_are_up_everything_else_down() {
        for code in [200, 204, 301, 302, 304, 308] {
            let status = StatusCode::from_u16(code).unwrap();
            assert_eq!(classify(Ok(status)), WebsiteStatus::Up, "{code}");
        }
        for code in [100, 400, 403, 404, 405, 429, 500, 502, 503] {
            let status = StatusCode::from_u16(code).unwrap();
            assert_eq!(classify(Ok(status)), WebsiteStatus::Down, "{code}");
        }
        assert_eq!(classify(Err(ProbeError::Timeout)), WebsiteStatus::Down);
        assert_eq!(classify(Err(ProbeError::Address)), WebsiteStatus::Down);
    }

    #[test]
    fn the_address_is_the_website_over_https() {
        let url = Url::parse(WEBSITE).unwrap();
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.host_str(), Some("hangar.feoren.com"));
        assert_eq!(url.path(), "/");
    }

    #[test]
    fn a_site_that_answers_head_is_up_after_one_request() {
        let (url, seen) = serve(vec![Some("200 OK")]);
        assert_eq!(status_at(&url), WebsiteStatus::Up);
        let request = seen.recv().unwrap();
        assert!(request.starts_with("HEAD / HTTP/1.1"), "{request}");
        let lower = request.to_ascii_lowercase();
        assert!(lower.contains("user-agent: hangar\r\n"), "{request}");
        assert!(!lower.contains(env!("CARGO_PKG_VERSION")), "{request}");
        assert!(!lower.contains("cookie"), "{request}");
        assert!(!lower.contains("authorization"), "{request}");
    }

    #[test]
    fn a_redirect_is_up_and_not_followed() {
        let (url, seen) = serve(vec![Some("301 Moved Permanently")]);
        assert_eq!(status_at(&url), WebsiteStatus::Up);
        assert!(seen.recv().unwrap().starts_with("HEAD "));
        assert!(seen.try_recv().is_err());
    }

    #[test]
    fn a_refused_head_falls_back_to_get() {
        let (url, seen) = serve(vec![Some("405 Method Not Allowed"), Some("200 OK")]);
        assert_eq!(status_at(&url), WebsiteStatus::Up);
        assert!(seen.recv().unwrap().starts_with("HEAD "));
        assert!(seen.recv().unwrap().starts_with("GET / "));
    }

    #[test]
    fn a_refused_head_and_a_failing_get_are_down() {
        let (url, _seen) = serve(vec![Some("405 Method Not Allowed"), Some("404 Not Found")]);
        assert_eq!(status_at(&url), WebsiteStatus::Down);
    }

    #[test]
    fn errors_of_the_site_are_down_without_a_second_request() {
        for status in [
            "404 Not Found",
            "500 Internal Server Error",
            "503 Service Unavailable",
        ] {
            let (url, seen) = serve(vec![Some(status)]);
            assert_eq!(status_at(&url), WebsiteStatus::Down, "{status}");
            assert!(seen.recv().unwrap().starts_with("HEAD "));
            assert!(seen.try_recv().is_err(), "{status}");
        }
    }

    #[test]
    fn a_silent_site_is_down_after_the_time_limit() {
        let (url, _seen) = serve(vec![None]);
        let answer = block(probe(&url, LIMIT));
        assert!(matches!(answer, Err(ProbeError::Timeout)), "{answer:?}");
        assert_eq!(classify(answer), WebsiteStatus::Down);
    }

    #[test]
    fn no_server_is_down() {
        let closed = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = closed.local_addr().unwrap().port();
        drop(closed);
        let url = Url::parse(&format!("http://127.0.0.1:{port}/")).unwrap();
        assert_eq!(status_at(&url), WebsiteStatus::Down);
    }

    #[test]
    fn the_window_sees_plain_words() {
        assert_eq!(serde_json::to_value(WebsiteStatus::Up).unwrap(), "up");
        assert_eq!(serde_json::to_value(WebsiteStatus::Down).unwrap(), "down");
    }
}
