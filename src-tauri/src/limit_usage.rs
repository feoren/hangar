//! Claude Code's usage limits for the limit rescue (ADR 0029). Only the status line command sees
//! them (`rate_limits` on its stdin, [`crate::status_line`]), and it runs as its own short
//! process. So the renderer hands them over through a small file per conversation in Hangar's
//! status line folder ([`store`]), and the app reads them back for the Claude Code sessions it
//! follows ([`snapshot`], command `session_limits`).
//!
//! The file holds numbers only. A file that is too large, not JSON or out of range reads as no
//! limits; nothing is ever logged.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::session::SessionId;
use crate::subagents::{SubAgentKind, Target};

/// Ending of a limits file, after the conversation id.
const EXT: &str = ".limits.json";
/// A limits file read at most; the content is two short objects.
const MAX_BYTES: usize = 4 * 1024;
/// A share above this is no share; Claude Code reports up to 100.
const MAX_PERCENT: f64 = 1000.0;
/// Unix seconds beyond this (year 3000) are no reset time.
const MAX_RESET_SECS: f64 = 32_503_680_000.0;

/// One limit window: the used share in percent and when it resets (Unix seconds).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    pub used: f64,
    #[serde(default)]
    pub resets_at: Option<f64>,
}

/// Both windows of one conversation, as the renderer saw them last.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    #[serde(default)]
    pub five_hour: Option<Window>,
    #[serde(default)]
    pub seven_day: Option<Window>,
}

impl Limits {
    fn is_empty(&self) -> bool {
        self.five_hour.is_none() && self.seven_day.is_none()
    }

    /// Only windows with numbers in range; a reset out of range is dropped, the share kept.
    fn checked(self) -> Self {
        let window = |window: Option<Window>| {
            window
                .filter(|w| w.used.is_finite() && (0.0..=MAX_PERCENT).contains(&w.used))
                .map(|w| Window {
                    used: w.used,
                    resets_at: w
                        .resets_at
                        .filter(|at| at.is_finite() && *at > 0.0 && *at <= MAX_RESET_SECS),
                })
        };
        Self {
            five_hour: window(self.five_hour),
            seven_day: window(self.seven_day),
        }
    }
}

/// The limits of one session, for the window.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionLimits {
    pub session_id: SessionId,
    pub five_hour: Option<Window>,
    pub seven_day: Option<Window>,
}

/// The file of a conversation: only for a UUID, the id Hangar gives Claude Code with
/// `--session-id`, so no input can name another file.
fn file_for(dir: &Path, conversation: &str) -> Option<PathBuf> {
    let id = crate::cli_session::validate(conversation).ok()?;
    Some(dir.join(format!("{id}{EXT}")))
}

/// Writes the limits of `conversation` when there are any and they differ from the file; the
/// renderer calls this on every rendering, so an unchanged file is not written again.
pub fn store(dir: &Path, conversation: &str, limits: Limits) {
    let limits = limits.checked();
    if limits.is_empty() {
        return;
    }
    let Some(file) = file_for(dir, conversation) else {
        return;
    };
    if load_file(&file) == Some(limits) {
        return;
    }
    let Ok(text) = serde_json::to_vec(&limits) else {
        return;
    };
    if std::fs::create_dir_all(dir).is_ok() {
        let _ = crate::persist::write_atomic(&file, &text);
    }
}

fn load_file(file: &Path) -> Option<Limits> {
    let bytes = crate::persist::read_limited(file, MAX_BYTES).ok()??;
    let limits = serde_json::from_slice::<Limits>(&bytes).ok()?.checked();
    (!limits.is_empty()).then_some(limits)
}

/// The limits the renderer left for `conversation`, if any.
pub fn load(dir: &Path, conversation: &str) -> Option<Limits> {
    load_file(&file_for(dir, conversation)?)
}

/// The limits of every Claude Code session in `targets` that has a file.
pub fn snapshot(dir: &Path, targets: &[(SessionId, Target)]) -> Vec<SessionLimits> {
    let mut sessions: Vec<SessionLimits> = targets
        .iter()
        .filter(|(_, target)| target.kind == SubAgentKind::Claude)
        .filter_map(|(id, target)| {
            let limits = load(dir, &target.session)?;
            Some(SessionLimits {
                session_id: *id,
                five_hour: limits.five_hour,
                seven_day: limits.seven_day,
            })
        })
        .collect();
    sessions.sort_by_key(|s| s.session_id);
    sessions
}

/// Where the limits files are: Hangar's status line folder.
pub struct LimitUsage {
    dir: PathBuf,
}

impl LimitUsage {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use crate::test_support::TempDir;

    const CONVERSATION: &str = "0F8FAD5B-D9CB-469F-A165-70867728950E";

    fn limits(used: f64, resets_at: Option<f64>) -> Limits {
        Limits {
            five_hour: Some(Window { used, resets_at }),
            seven_day: Some(Window {
                used: 12.0,
                resets_at: None,
            }),
        }
    }

    fn target(kind: SubAgentKind, session: &str) -> Target {
        Target {
            kind,
            session: session.to_owned(),
            cwd: PathBuf::from("."),
            env: BTreeMap::new(),
            home: PathBuf::from("."),
        }
    }

    #[test]
    fn stored_limits_read_back_under_the_lowercase_id() {
        let temp = TempDir::new("limits-round-trip");
        store(
            temp.path(),
            CONVERSATION,
            limits(92.5, Some(1_800_000_000.0)),
        );
        assert!(temp
            .path()
            .join("0f8fad5b-d9cb-469f-a165-70867728950e.limits.json")
            .is_file());
        assert_eq!(
            load(temp.path(), CONVERSATION),
            Some(limits(92.5, Some(1_800_000_000.0)))
        );
    }

    #[test]
    fn an_unchanged_file_is_not_written_again() {
        let temp = TempDir::new("limits-unchanged");
        store(temp.path(), CONVERSATION, limits(50.0, None));
        let file = file_for(temp.path(), CONVERSATION).unwrap();
        // A marker the comparison ignores proves the file was left alone.
        std::fs::write(
            &file,
            br#"{"fiveHour":{"used":50.0},"sevenDay":{"used":12.0},"x":1}"#,
        )
        .unwrap();
        store(temp.path(), CONVERSATION, limits(50.0, None));
        assert!(std::fs::read_to_string(&file).unwrap().contains("\"x\""));
        store(temp.path(), CONVERSATION, limits(51.0, None));
        assert!(!std::fs::read_to_string(&file).unwrap().contains("\"x\""));
    }

    #[test]
    fn ids_that_are_no_uuid_name_no_file() {
        let temp = TempDir::new("limits-names");
        for id in ["abc-123", "../escape", "", "C:\\x"] {
            store(temp.path(), id, limits(10.0, None));
            assert_eq!(load(temp.path(), id), None);
        }
        assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 0);
    }

    #[test]
    fn nothing_is_written_without_a_limit() {
        let temp = TempDir::new("limits-empty");
        store(temp.path(), CONVERSATION, Limits::default());
        store(
            temp.path(),
            CONVERSATION,
            Limits {
                five_hour: Some(Window {
                    used: f64::NAN,
                    resets_at: None,
                }),
                seven_day: None,
            },
        );
        assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 0);
    }

    #[test]
    fn numbers_out_of_range_are_dropped_on_reading() {
        let temp = TempDir::new("limits-range");
        let file = file_for(temp.path(), CONVERSATION).unwrap();
        std::fs::write(
            &file,
            br#"{"fiveHour":{"used":-1},"sevenDay":{"used":100,"resetsAt":1e20}}"#,
        )
        .unwrap();
        assert_eq!(
            load(temp.path(), CONVERSATION),
            Some(Limits {
                five_hour: None,
                seven_day: Some(Window {
                    used: 100.0,
                    resets_at: None
                }),
            })
        );
        std::fs::write(&file, b"not json").unwrap();
        assert_eq!(load(temp.path(), CONVERSATION), None);
        std::fs::write(&file, vec![b' '; MAX_BYTES + 1]).unwrap();
        assert_eq!(load(temp.path(), CONVERSATION), None);
    }

    #[test]
    fn the_snapshot_holds_sessions_with_a_file_only() {
        let temp = TempDir::new("limits-snapshot");
        store(
            temp.path(),
            CONVERSATION,
            limits(95.0, Some(1_800_000_000.0)),
        );
        let targets = [
            (7, target(SubAgentKind::Claude, CONVERSATION)),
            (
                5,
                target(SubAgentKind::Claude, "2c5ea4c0-4067-11e9-8bad-9b1deb4d3b7d"),
            ),
        ];
        let snapshot = snapshot(temp.path(), &targets);
        assert_eq!(snapshot.len(), 1);
        assert_eq!(snapshot[0].session_id, 7);
        assert_eq!(
            snapshot[0].five_hour.map(|w| w.used),
            Some(95.0),
            "the session's own file"
        );
        let json = serde_json::to_value(snapshot[0]).unwrap();
        assert_eq!(json["fiveHour"]["resetsAt"], 1_800_000_000.0);
        assert_eq!(json["sessionId"], 7);
    }
}
